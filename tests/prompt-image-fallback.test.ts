/** prompt-image-fallback 的判据：桌面 GUI 贴图在"模型不吃图"的主机上必须能发出去。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { installPromptImageFallback } from '../src/platform/prompt-image-fallback.js'

const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]).toString('base64')

function fakeVision(text = '画面：报错对话框，写着「EACCES: permission denied」') {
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

/** 复刻内核能力闸：content 里有 image 块就拒；没有就记下来并返回 accepted。 */
function gateController() {
  type GateRequest = { requestId?: string; sessionId?: string; content: Array<Record<string, unknown>> }
  const calls: GateRequest[] = []
  const commands = {
    prompt: (request: GateRequest) => {
      calls.push(request)
      if (request.content.some((part) => part.type === 'image')) {
        return Promise.reject(new Error('模型不支持图片输入：inputModalities 不含 image'))
      }
      return Promise.resolve({ accepted: true })
    },
  }
  return { calls, controller: { commands } }
}

test('桌面贴图被能力闸拒后：识图转文本 + 换 requestId 重投（图不进模型上下文）', async () => {
  const vision = fakeVision()
  const { calls, controller } = gateController()
  const ok = installPromptImageFallback(controller, { getVision: () => vision.service })
  assert.equal(ok, true, '装不上就等于桌面贴图还是发不出去')

  const result = await controller.commands.prompt({
    requestId: 'req-1',
    sessionId: 'ses_1',
    content: [
      { type: 'image', mediaType: 'image/jpeg', data: TINY_JPEG },
      { type: 'text', text: '这报错什么意思' },
    ],
  })
  assert.deepEqual(result, { accepted: true }, '重投必须把内核的 accepted 原样带回')
  assert.equal(calls.length, 2, '先原生试一次、再转文本投一次')
  assert.equal(vision.calls.length, 1, '被拒之后必须真的去识图')
  assert.equal(vision.calls[0]?.mime, 'image/jpeg', 'mime 取图片块自己声明的类型')

  const retry = calls[1]!
  assert.notEqual(retry.requestId, 'req-1', '复用 requestId 会被内核当成重投静默接受（等于把这条丢了）')
  assert.equal(retry.content.length, 2, '文本块 + 用户原话')
  assert.equal(retry.content[0]?.type, 'text')
  const body = String(retry.content[0]?.text ?? '')
  assert.match(body, /^【图片识别】/, '必须以「【图片识别】」开头：agent 侧规则认这个标记')
  assert.ok(body.includes('EACCES'))
  assert.equal(retry.content[1]?.text, '这报错什么意思', '用户原话必须原样保留')
  assert.ok(!JSON.stringify(retry.content).includes('"type":"image"'), '重投里不许再有 image 块')
})

test('重复 apply 不会叠第二层（热重载会再 apply 一次）', async () => {
  const vision = fakeVision()
  const { calls, controller } = gateController()
  installPromptImageFallback(controller, { getVision: () => vision.service })
  const second = installPromptImageFallback(controller, { getVision: () => vision.service })
  assert.equal(second, false, '已经装过就该拒绝，不然每张图会转两遍、花两次钱')
  await controller.commands.prompt({
    requestId: 'req-2',
    content: [{ type: 'image', mediaType: 'image/jpeg', data: TINY_JPEG }],
  })
  assert.equal(calls.length, 2, '一次原生 + 一次重投，没有第三层')
  assert.equal(vision.calls.length, 1, '只识图一次')
})

test('不带图/不是能力闸的报错：原样抛，不许被"识图兜底"吞掉', async () => {
  const vision = fakeVision()
  const commands = {
    prompt: (..._args: unknown[]) => Promise.reject(new Error('会话没有活的 agent')),
  }
  installPromptImageFallback({ commands }, { getVision: () => vision.service })
  await assert.rejects(
    () => commands.prompt(),
    (error: Error) => error.message === '会话没有活的 agent',
    '别的错被改写会让桌面端真错误查不出来',
  )
  assert.equal(vision.calls.length, 0, '不是能力闸就不要去识图（又慢又白花钱）')
})

test('识图不可用：内核原话 + 识图原因都要给用户', async () => {
  const commands = {
    prompt: (..._args: unknown[]) => Promise.reject(new Error('模型不支持图片输入：inputModalities 不含 image')),
  }
  installPromptImageFallback({ commands }, { getVision: () => undefined })
  await assert.rejects(
    () => commands.prompt({ requestId: 'req-3', content: [{ type: 'image', mediaType: 'image/png', data: TINY_JPEG }] }),
    (error: Error) => {
      assert.match(error.message, /inputModalities/, '内核那条原因不能丢')
      assert.match(error.message, /识图插件没挂上/, '识图那条原因也要有，用户才知道下一步')
      return true
    },
  )
})

test('没有 requestId 的调用也能重投（宿主前端不一定带）', async () => {
  const vision = fakeVision()
  const { calls, controller } = gateController()
  installPromptImageFallback(controller, { getVision: () => vision.service })
  const result = await controller.commands.prompt({
    content: [{ type: 'image', mediaType: 'image/jpeg', data: TINY_JPEG }],
  })
  assert.deepEqual(result, { accepted: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.requestId, undefined, '没有就别硬造一个假 id')
})
