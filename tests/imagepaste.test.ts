/** imagepaste 路由的判据：桌面贴图必须能"图→文本"发出去，且失败要说清原因。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { IMAGE_PASTE_ROUTE, imagePasteHandler } from '../src/imagepaste/routes.js'

const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]).toString('base64')

interface Harness {
  url: string
  close: () => Promise<void>
  sent: Array<{ sessionId: string; text: string }>
}

async function serve(deps: Parameters<typeof imagePasteHandler>[0]): Promise<Harness> {
  const handler = imagePasteHandler(deps)
  const server = http.createServer((request, response) => {
    void handler(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address() as { port: number }
  const sent: Array<{ sessionId: string; text: string }> = []
  return {
    url: 'http://127.0.0.1:' + address.port + IMAGE_PASTE_ROUTE,
    sent,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  }
}

function vision(text = '画面：报错对话框，写着「EACCES: permission denied」') {
  const calls: Array<{ base64: string; mime: string }> = []
  return {
    calls,
    service: {
      enabled: true,
      recognize: (input: { base64: string; mime: string }) => {
        calls.push(input)
        return Promise.resolve(text)
      },
    },
  }
}

type RawResponse = { status: number; json: () => Promise<Record<string, unknown>> }
async function request(url: string, init?: Record<string, unknown>): Promise<RawResponse> {
  return (await fetch(url, init as never)) as unknown as RawResponse
}

async function post(url: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json() }
}

test('贴图 → 识图 → 以「【图片识别】」文本发进会话（正文带原话）', async () => {
  const v = vision()
  const sent: Array<{ sessionId: string; text: string }> = []
  const h = await serve({
    getVision: () => v.service,
    sendText: (sessionId, text) => {
      sent.push({ sessionId, text })
      return Promise.resolve({ ok: true })
    },
    log: () => {},
  })
  try {
    const { status, json } = await post(h.url, {
      sessionId: 'ses_1',
      imageBase64: 'data:image/jpeg;base64,' + TINY_JPEG,
      mime: 'image/jpeg',
      text: '这报错什么意思',
    })
    assert.equal(status, 200, JSON.stringify(json))
    assert.equal(json.ok, true)
    assert.equal(v.calls.length, 1, '必须真的调了识图')
    assert.equal(v.calls[0]?.mime, 'image/jpeg')
    assert.equal(v.calls[0]?.base64, TINY_JPEG, 'data-URI 前缀必须剥掉')
    assert.equal(sent.length, 1, '只投递一次')
    assert.equal(sent[0]?.sessionId, 'ses_1')
    assert.match(sent[0]?.text ?? '', /^【图片识别】/, 'agent 侧规则认这个前缀')
    assert.ok(String(sent[0]?.text).includes('EACCES'), '识图结果要进正文')
    assert.ok(String(sent[0]?.text).endsWith('这报错什么意思'), '用户原话不能丢')
  } finally {
    await h.close()
  }
})

test('识图关着：409 且一次都不投递（别让用户以为发出去了）', async () => {
  const sent: Array<{ sessionId: string; text: string }> = []
  const h = await serve({
    getVision: () => ({ enabled: false, recognize: () => Promise.resolve('不该被调到') }),
    sendText: (sessionId, text) => {
      sent.push({ sessionId, text })
      return Promise.resolve({ ok: true })
    },
    log: () => {},
  })
  try {
    const { status, json } = await post(h.url, { sessionId: 'ses_1', imageBase64: TINY_JPEG, mime: 'image/png' })
    assert.equal(status, 409)
    assert.match(String(json.error), /识图是关着的/)
    assert.equal(sent.length, 0)
  } finally {
    await h.close()
  }
})

test('识图抛错：502 带原文，且不投递', async () => {
  const sent: Array<{ sessionId: string; text: string }> = []
  const h = await serve({
    getVision: () => ({ enabled: true, recognize: () => Promise.reject(new Error('网页版没有登录')) }),
    sendText: (sessionId, text) => {
      sent.push({ sessionId, text })
      return Promise.resolve({ ok: true })
    },
    log: () => {},
  })
  try {
    const { status, json } = await post(h.url, { sessionId: 'ses_1', imageBase64: TINY_JPEG, mime: 'image/png' })
    assert.equal(status, 502)
    assert.match(String(json.error), /没有登录/)
    assert.equal(sent.length, 0)
  } finally {
    await h.close()
  }
})

test('参数不对：缺 sessionId / 坏 base64 / GET 都明确拒绝', async () => {
  const h = await serve({ getVision: () => vision().service, sendText: () => Promise.resolve({ ok: true }), log: () => {} })
  try {
    assert.equal((await post(h.url, { imageBase64: TINY_JPEG })).status, 400)
    assert.equal((await post(h.url, { sessionId: 'ses_1', imageBase64: '不是base64!!' })).status, 400)
    const got = await request(h.url)
    assert.equal(got.status, 405)
  } finally {
    await h.close()
  }
})
