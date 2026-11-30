/**
 * imagepaste/routes —— 桌面 GUI 贴图的"图→文本"回环路由。
 *
 * ## 为什么要有这条路由（2026-11-30，第二次尝试）
 *
 * 第一次（185）直接替换内核的 sessionController.commands.prompt，把 PC 端发消息搞挂了
 * （宿主那条 typert 面对被换掉的函数不认 → prompt rejected）。结论：**不碰内核方法**。
 *
 * 这一次把决定权放到客户端：贴图时由我们自己的脚本拦住、把图 POST 到这里，
 * 服务端调识图、再用**普通文本**把「【图片识别】…」发进会话。
 * 模型侧看不到像素（也就不可能"自己看图"），宿主的能力闸也压根不会被触发。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyCors, preflight, hostIsLoopback, originIsLoopbackOrAbsent } from '../pill/routes.js'

export const IMAGE_PASTE_ROUTE = '/api/dsh-remote-dafeiyu/image/paste'

export interface ImagePasteDeps {
  /** 识图服务（dafeiyuVision）：惰性取，vision 包可能晚加载。 */
  getVision: () => Record<string, unknown> | undefined
  /** 把一段文本作为用户消息投进会话（走插件的 carrier，不碰内核方法）。 */
  sendText: (sessionId: string, text: string) => Promise<{ ok: boolean; message?: string }>
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** 请求体上限（base64 之后的字节）。20MB 图 ≈ 27MB base64，留余量。 */
  maxBodyBytes?: number
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) })
  response.end(payload)
}

function rejected(request: IncomingMessage): string | undefined {
  if (!hostIsLoopback(request.headers.host)) return 'host-not-loopback'
  if (!originIsLoopbackOrAbsent(request.headers.origin)) return 'origin-not-trusted'
  return undefined
}

function readBody(request: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > limit) {
        reject(new Error('图片太大（超过 20MB 上限）'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/** 规范 base64：去 data-URI 前缀与空白。 */
function cleanBase64(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const flat = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
  if (flat === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(flat)) return undefined
  return flat
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('超时 ' + ms + 'ms')), ms)
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

export function imagePasteHandler(deps: ImagePasteDeps) {
  const maxBodyBytes = deps.maxBodyBytes ?? 30 * 1024 * 1024
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const denied = rejected(request)
    if (denied) {
      json(response, 403, { ok: false, error: denied })
      return
    }
    if (request.method !== 'POST') {
      json(response, 405, { ok: false, error: '只支持 POST' })
      return
    }
    let payload: { sessionId?: unknown; imageBase64?: unknown; mime?: unknown; text?: unknown }
    try {
      payload = JSON.parse(await readBody(request, maxBodyBytes)) as typeof payload
    } catch (error) {
      json(response, 400, { ok: false, error: String((error as Error)?.message ?? error).slice(0, 160) })
      return
    }
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
    if (sessionId === '') {
      json(response, 400, { ok: false, error: '缺少 sessionId' })
      return
    }
    const base64 = cleanBase64(payload.imageBase64)
    if (!base64) {
      json(response, 400, { ok: false, error: '图片数据不是合法的 base64' })
      return
    }
    const mime = typeof payload.mime === 'string' && payload.mime !== '' ? payload.mime : 'image/png'
    const typed = typeof payload.text === 'string' ? payload.text.trim() : ''

    let vision: Record<string, unknown> | undefined
    try {
      vision = deps.getVision()
    } catch {
      vision = undefined
    }
    if (!vision) {
      json(response, 503, { ok: false, error: '识图插件没挂上（dafeiyuVision 服务不在）' })
      return
    }
    const recognize = (vision as { recognize?: unknown }).recognize
    if (typeof recognize !== 'function') {
      json(response, 503, { ok: false, error: '识图服务没有 recognize()' })
      return
    }
    if ((vision as { enabled?: unknown }).enabled === false) {
      json(response, 409, { ok: false, error: '识图是关着的（设置 → 肥鱼识图）' })
      return
    }

    let described = ''
    try {
      described = String(
        await withTimeout(
          Promise.resolve((recognize as (input: unknown) => unknown).call(vision, { base64, mime })),
          120_000,
        ),
      )
    } catch (error) {
      json(response, 502, { ok: false, error: '识图失败：' + String((error as Error)?.message ?? error).slice(0, 160) })
      return
    }
    if (described.trim() === '') {
      json(response, 502, { ok: false, error: '识图返回了空文本' })
      return
    }

    const body = ['【图片识别】', described.trim()].join('\n') + (typed === '' ? '' : '\n\n' + typed)
    const sent = await deps.sendText(sessionId, body)
    if (!sent.ok) {
      json(response, 502, { ok: false, error: sent.message ?? '发送到会话失败' })
      return
    }
    deps.log('桌面贴图已转文本并发进会话', { sessionId, chars: body.length })
    json(response, 200, { ok: true, chars: body.length, message: '已识别并发到当前会话' })
  }
}
