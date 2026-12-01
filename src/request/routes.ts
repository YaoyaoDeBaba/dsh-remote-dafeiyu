/**
 * request/routes —— 设置页「肥鱼写需求」栏与对话框入口的两条回环路由。
 *
 * - GET|POST /api/dsh-remote-dafeiyu/request/config：读/写执行预算（执行者/模型/努力/四段/初版）。
 * - POST      /api/dsh-remote-dafeiyu/request/launch：把一条「肥鱼写需求：<原话>」投进当前会话。
 *
 * 守卫照 groups/routes.ts 那一套：回环 host + Origin 只认宿主 + 写路由多要一道 x-drc-pair。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyCors, hostIsLoopback, originIsLoopbackOrAbsent, preflight } from '../pill/routes.js'
import { normalizeRequestConfig, type RequestConfig } from './store.js'

export const REQUEST_CONFIG_ROUTE = '/api/dsh-remote-dafeiyu/request/config'
export const REQUEST_LAUNCH_ROUTE = '/api/dsh-remote-dafeiyu/request/launch'

export interface RequestRouteDeps {
  readConfig: () => RequestConfig
  writeConfig: (config: RequestConfig) => void
  /** 模型清单：拿不到就给空数组（设置页下拉退化成"用默认"）。 */
  listModels?: () => Promise<Array<{ id: string; label: string }>>
  /** 把一条用户消息投进会话；sessionId 为空时投给"当前唯一在线会话"。 */
  launch: (requirement: string, sessionId?: string) => { ok: boolean; message?: string }
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

const MAX_BODY_BYTES = 64 * 1024

function json(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) })
  response.end(payload)
}

function denied(request: IncomingMessage): string | undefined {
  if (!hostIsLoopback(request.headers.host)) return 'host-not-loopback'
  if (!originIsLoopbackOrAbsent(request.headers.origin)) return 'origin-not-trusted'
  return undefined
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体太大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

async function configView(deps: RequestRouteDeps): Promise<Record<string, unknown>> {
  let models: Array<{ id: string; label: string }> = []
  if (deps.listModels) {
    try {
      models = await deps.listModels()
    } catch {
      models = []
    }
  }
  return { config: deps.readConfig(), models }
}

/** 读配置：GET 回配置 + 模型清单；POST 合并写（只提交改动的键也行）。 */
function configHandler(deps: RequestRouteDeps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const why = denied(request)
    if (why !== undefined) {
      json(response, 403, { ok: false, error: why })
      return
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      json(response, 200, { ok: true, ...(await configView(deps)) })
      return
    }
    if (request.method !== 'POST') {
      json(response, 405, { ok: false, message: '这边只支持 GET / POST' })
      return
    }
    if (String(request.headers['x-drc-pair'] ?? '') === '') {
      json(response, 403, { ok: false, error: 'missing x-drc-pair' })
      return
    }
    let body: unknown
    try {
      body = JSON.parse(await readBody(request))
    } catch (error) {
      json(response, 400, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 200) })
      return
    }
    try {
      const current = deps.readConfig()
      const incoming = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {}
      const merged = normalizeRequestConfig({
        ...current,
        ...incoming,
        // stages 是嵌套对象：整体覆盖会丢掉没提交的段，这里逐键合并。
        stages: { ...current.stages, ...(incoming.stages !== null && typeof incoming.stages === 'object' ? (incoming.stages as object) : {}) },
      })
      deps.writeConfig(merged)
      deps.log('写需求配置已保存', { executor: merged.executor, effort: merged.effort })
      json(response, 200, { ok: true, config: merged })
    } catch (error) {
      json(response, 500, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 200) })
    }
  }
}

/** 启用入口：把「肥鱼写需求：<原话>」投进会话，让 agent 去调工具。 */
function launchHandler(deps: RequestRouteDeps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const why = denied(request)
    if (why !== undefined) {
      json(response, 403, { ok: false, error: why })
      return
    }
    if (request.method !== 'POST') {
      json(response, 405, { ok: false, message: '这边只支持 POST' })
      return
    }
    if (String(request.headers['x-drc-pair'] ?? '') === '') {
      json(response, 403, { ok: false, error: 'missing x-drc-pair' })
      return
    }
    let body: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(await readBody(request))
      body = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch (error) {
      json(response, 400, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 200) })
      return
    }
    const requirement = typeof body.requirement === 'string' ? body.requirement.trim() : ''
    if (requirement === '') {
      json(response, 400, { ok: false, message: '需求不能为空：写一句你想做成什么样' })
      return
    }
    const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() !== '' ? body.sessionId.trim() : undefined
    const result = deps.launch(requirement.slice(0, 4000), sessionId)
    if (!result.ok) {
      json(response, 200, { ok: false, message: result.message ?? '投递失败：没有可投递的会话' })
      return
    }
    deps.log('写需求入口已投递', { chars: requirement.length })
    json(response, 200, { ok: true, delivered: true })
  }
}

export function requestHandlers(deps: RequestRouteDeps): Array<{ path: string; handler: (request: IncomingMessage, response: ServerResponse) => unknown }> {
  return [
    { path: REQUEST_CONFIG_ROUTE, handler: configHandler(deps) },
    { path: REQUEST_LAUNCH_ROUTE, handler: launchHandler(deps) },
  ]
}

/** 投递文本的固定形态：agent 一读就知道该调什么工具、别自己编。 */
export function launchText(requirement: string): string {
  return [
    '肥鱼写需求：' + requirement,
    '',
    '（用户在输入框点了「肥鱼写需求」，这条是插件投递的请求。请调用 draft_requirement，requirement 用上面这句原话，',
    'mode=plan 起步；缺料就按 needs_input 问我，别自己编答案。九节写好后 mode=compose 落盘。）',
  ].join('\n')
}
