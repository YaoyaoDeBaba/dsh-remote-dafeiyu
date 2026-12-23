/** relay/routes —— 中转工具设置栏与头像菜单开关的三条回环路由。 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyCors, hostIsLoopback, originIsLoopbackOrAbsent, preflight } from '../pill/routes.js'
import { normalizeList } from './store.js'
import type { RelayPatch, RelayService } from './service.js'

export const RELAY_STATUS_ROUTE = '/api/dsh-remote-dafeiyu/relay/status'
export const RELAY_CONFIG_ROUTE = '/api/dsh-remote-dafeiyu/relay/config'
export const RELAY_TOGGLE_ROUTE = '/api/dsh-remote-dafeiyu/relay/toggle'

export interface RelayRouteDeps {
  service: RelayService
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

export function parseRelayPatch(body: Record<string, unknown>): { patch?: RelayPatch; error?: string } {
  const patch: RelayPatch = {}
  let any = false
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') return { error: 'enabled 必须是布尔值' }
    patch.enabled = body.enabled
    any = true
  }
  if ('apps' in body) {
    if (typeof body.apps !== 'string' && !Array.isArray(body.apps)) return { error: 'apps 必须是字符串或字符串数组' }
    patch.apps = normalizeList(body.apps, 'apps')
    any = true
  }
  if ('domains' in body) {
    if (typeof body.domains !== 'string' && !Array.isArray(body.domains)) return { error: 'domains 必须是字符串或字符串数组' }
    patch.domains = normalizeList(body.domains, 'domains')
    any = true
  }
  if (!any) return { error: '没有可更新的字段（enabled / apps / domains）' }
  return { patch }
}

export function relayHandlers(deps: RelayRouteDeps): Array<{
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
  const readJsonBody = async (request: IncomingMessage, response: ServerResponse): Promise<Record<string, unknown> | undefined> => {
    if (request.method !== 'POST') {
      json(response, 405, { ok: false, error: 'method not allowed' })
      return undefined
    }
    if (String(request.headers['x-drc-pair'] ?? '') === '') {
      json(response, 403, { ok: false, error: 'missing x-drc-pair' })
      return undefined
    }
    try {
      const raw = await readBody(request)
      const parsed = raw.trim() === '' ? {} : (JSON.parse(raw) as unknown)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        json(response, 400, { ok: false, error: 'body 必须是 JSON 对象' })
        return undefined
      }
      return parsed as Record<string, unknown>
    } catch {
      json(response, 400, { ok: false, error: 'body 不是合法 JSON' })
      return undefined
    }
  }

  const statusHandler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!guard(request, response)) return
    try {
      json(response, 200, await deps.service.getStatus())
    } catch (error) {
      json(response, 500, { ok: false, error: String(error instanceof Error ? error.message : error) })
    }
  }

  const configHandler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!guard(request, response)) return
    const body = await readJsonBody(request, response)
    if (body === undefined) return
    const parsed = parseRelayPatch(body)
    if (parsed.patch === undefined) {
      json(response, 400, { ok: false, error: parsed.error ?? '参数不合法' })
      return
    }
    try {
      json(response, 200, await deps.service.updateConfig(parsed.patch))
    } catch (error) {
      json(response, 500, { ok: false, error: String(error instanceof Error ? error.message : error) })
    }
  }

  const toggleHandler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!guard(request, response)) return
    const body = await readJsonBody(request, response)
    if (body === undefined) return
    if ('enabled' in body && typeof body.enabled !== 'boolean') {
      json(response, 400, { ok: false, error: 'enabled 必须是布尔值' })
      return
    }
    const desired = typeof body.enabled === 'boolean' ? body.enabled : undefined
    try {
      json(response, 200, await deps.service.toggle(desired))
    } catch (error) {
      json(response, 500, { ok: false, error: String(error instanceof Error ? error.message : error) })
    }
  }

  return [
    { path: RELAY_STATUS_ROUTE, handler: statusHandler },
    { path: RELAY_CONFIG_ROUTE, handler: configHandler },
    { path: RELAY_TOGGLE_ROUTE, handler: toggleHandler },
  ]
}
