/**
 * toolbox/routes —— 「本对话可用工具」面板的两条回环路由。
 *
 * - GET  /api/dsh-remote-dafeiyu/toolbox/state?sessionId=   某会话的分组、关闭清单、本次使用计数
 * - POST /api/dsh-remote-dafeiyu/toolbox/toggle              单组开关 {sessionId, groupId, enabled}
 *                                                            或整表覆盖 {sessionId, disabled: string[]}
 *
 * 守卫照 burn/routes.ts：回环 host + Origin 只认宿主 + CORS；写路由另要 x-drc-pair。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyCors, hostIsLoopback, originIsLoopbackOrAbsent, preflight } from '../pill/routes.js'
import { normalizeDisabled, TOOLBOX_GROUPS, toolboxGroup } from './catalog.js'
import { disabledGroupsOf, setDisabledGroups, setGroupEnabled } from './store.js'
import type { ToolboxUsage } from './usage.js'

export const TOOLBOX_STATE_ROUTE = '/api/dsh-remote-dafeiyu/toolbox/state'
export const TOOLBOX_TOGGLE_ROUTE = '/api/dsh-remote-dafeiyu/toolbox/toggle'

const MAX_BODY_BYTES = 64 * 1024

export interface ToolboxRouteDeps {
  dshHome: string
  usage?: ToolboxUsage
  /** 状态确实写入后通知宿主侧把新遮罩同步到活着的 agent（异步也接受）。 */
  onChange?: (sessionId: string) => void | Promise<void>
}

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
    request.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.byteLength
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体太大'))
        request.destroy()
        return
      }
      chunks.push(buf)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function statePayload(deps: ToolboxRouteDeps, sessionId: string): Record<string, unknown> {
  return {
    ok: true,
    sessionId,
    groups: TOOLBOX_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      description: group.description,
      icon: group.icon,
      gate: group.gate,
      badge: group.badge ?? '',
      toolCount: group.tools.length,
      skillCount: group.skills.length,
    })),
    disabled: disabledGroupsOf(deps.dshHome, sessionId),
    usage: deps.usage?.snapshot(sessionId) ?? {},
  }
}

export function toolboxHandlers(deps: ToolboxRouteDeps): Array<{
  path: string
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void> | void
}> {
  const guard = (request: IncomingMessage, response: ServerResponse): boolean => {
    applyCors(request, response)
    if (preflight(request, response)) return false
    const why = denied(request)
    if (why !== undefined) {
      json(response, 403, { ok: false, error: why })
      return false
    }
    return true
  }

  const stateHandler = (request: IncomingMessage, response: ServerResponse): void => {
    if (!guard(request, response)) return
    const url = new URL(String(request.url ?? ''), 'http://127.0.0.1')
    const sid = url.searchParams.get('sessionId') ?? ''
    json(response, 200, statePayload(deps, sid))
  }

  const toggleHandler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!guard(request, response)) return
    if (request.method !== 'POST') {
      json(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    if (String(request.headers['x-drc-pair'] ?? '') === '') {
      json(response, 403, { ok: false, error: 'missing x-drc-pair' })
      return
    }
    let body: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(await readBody(request)) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
        body = parsed as Record<string, unknown>
      else throw new Error('not object')
    } catch {
      json(response, 400, { ok: false, error: 'body 不是合法 JSON' })
      return
    }
    const sid = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    if (sid === '') {
      json(response, 400, { ok: false, error: '缺 sessionId' })
      return
    }
    let ok = false
    if (Array.isArray(body.disabled)) {
      const raw = body.disabled
      const unknown = raw.filter((id): id is string => typeof id === 'string' && toolboxGroup(id) === undefined)
      if (raw.some((id) => typeof id !== 'string') || unknown.length > 0) {
        json(response, 400, { ok: false, error: '含未知分组：' + unknown.join(', ') })
        return
      }
      ok = setDisabledGroups(deps.dshHome, sid, normalizeDisabled(raw))
    } else if (typeof body.groupId === 'string' && typeof body.enabled === 'boolean') {
      if (toolboxGroup(body.groupId) === undefined) {
        json(response, 400, { ok: false, error: '未知分组：' + body.groupId })
        return
      }
      ok = setGroupEnabled(deps.dshHome, sid, body.groupId, body.enabled)
    } else {
      json(response, 400, { ok: false, error: '要 {groupId, enabled} 或 {disabled: []}' })
      return
    }
    if (!ok) {
      json(response, 500, { ok: false, error: '状态没写进去' })
      return
    }
    try {
      await deps.onChange?.(sid)
    } catch {
      /* 写入已成功；生效侧下次 agent/created 或同步时兜底，不把 500 误报成没存下来 */
    }
    json(response, 200, statePayload(deps, sid))
  }

  return [
    { path: TOOLBOX_STATE_ROUTE, handler: stateHandler },
    { path: TOOLBOX_TOGGLE_ROUTE, handler: toggleHandler },
  ]
}
