/**
 * websearch/web/routes —— 「网页版（免 key）：白嫖豆包 / Gemini」的三条回环路由（2026-12-17 从识图插件迁来）。
 *
 * - GET  /api/dsh-remote-dafeiyu/websearch/web/status?site=doubao|gemini|both[&fresh=1]
 * - POST /api/dsh-remote-dafeiyu/websearch/web/login   {site, waitMs?}  → 弹有头窗口等用户登录
 * - POST /api/dsh-remote-dafeiyu/websearch/web/ask     {prompt, site?, timeoutMs?} → 豆包/Gemini 纯文本问答
 *
 * 守卫与其它面板路由同一套：Host 回环 + Origin 只认宿主 + CORS/preflight。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyCors, hostIsLoopback, originIsLoopbackOrAbsent, preflight } from '../../pill/routes.js'
import type { WebSiteId } from './sites.js'

export const WEBSEARCH_WEB_STATUS_ROUTE = '/api/dsh-remote-dafeiyu/websearch/web/status'
export const WEBSEARCH_WEB_LOGIN_ROUTE = '/api/dsh-remote-dafeiyu/websearch/web/login'
export const WEBSEARCH_WEB_ASK_ROUTE = '/api/dsh-remote-dafeiyu/websearch/web/ask'

/** 登录态缓存：探一次要起浏览器（几秒），设置页会频繁刷，别每次都真跑。 */
const statusCache = new Map<string, { at: number; value: Record<string, unknown> }>()
const STATUS_TTL_MS = 60_000

const WEB_SITES = ['doubao', 'gemini'] as const
type WebSite = (typeof WEB_SITES)[number]

function parseWebSite(value: unknown): WebSite | undefined {
  return typeof value === 'string' && (WEB_SITES as readonly string[]).includes(value) ? (value as WebSite) : undefined
}

const MAX_BODY_BYTES = 256 * 1024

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

function readBody(request: IncomingMessage): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (value: { ok: true; text: string } | { ok: false; status: number; error: string }): void => {
      if (done) return
      done = true
      resolve(value)
    }
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > MAX_BODY_BYTES) { finish({ ok: false, status: 413, error: '请求体太大' }); return }
      chunks.push(chunk)
    })
    request.on('end', () => finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') }))
    request.on('error', () => finish({ ok: false, status: 400, error: '读请求体失败' }))
  })
}

export interface WebRoutesDeps {
  webStatus(site: WebSiteId): Promise<Record<string, unknown>>
  webAsk(site: WebSiteId, input: { prompt: string; timeoutMs: number }): Promise<{ text: string; elapsedMs: number; truncated?: boolean }>
  webLogin(site: WebSiteId, waitMs?: number): Promise<{ loggedIn: boolean; waitedMs: number }>
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

/** 网页版登录态：`GET /websearch/web/status?site=doubao|gemini|both[&fresh=1]`。 */
export function websearchWebStatusHandler(deps: WebRoutesDeps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const denied = rejected(request)
    if (denied) { json(response, 403, { ok: false, error: denied }); return }
    if (request.method !== 'GET' && request.method !== 'POST') {
      json(response, 405, { ok: false, error: '只支持 GET / POST' })
      return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const raw = (url.searchParams.get('site') ?? 'both').toLowerCase()
    const fresh = url.searchParams.get('fresh') === '1'
    const sites: WebSite[] = raw === 'both' ? [...WEB_SITES] : (() => {
      const one = parseWebSite(raw)
      return one ? [one] : []
    })()
    if (sites.length === 0) {
      json(response, 400, { ok: false, error: `site 只能是 ${WEB_SITES.join(' / ')} / both` })
      return
    }
    const results: Array<Record<string, unknown>> = []
    for (const site of sites) {
      const cached = statusCache.get(site)
      if (!fresh && cached && Date.now() - cached.at < STATUS_TTL_MS) {
        results.push({ ...cached.value, cached: true })
        continue
      }
      try {
        const value = (await deps.webStatus(site)) as Record<string, unknown>
        statusCache.set(site, { at: Date.now(), value })
        results.push({ ...value, cached: false })
      } catch (error) {
        results.push({ site, label: site, loggedIn: false, error: String((error as Error)?.message ?? error) })
      }
    }
    json(response, 200, { ok: true, sites: results })
  }
}

/** 网页版登录：`POST /websearch/web/login {site, waitMs?}`。会弹有头窗口。 */
export function websearchWebLoginHandler(deps: WebRoutesDeps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const denied = rejected(request)
    if (denied) { json(response, 403, { ok: false, error: denied }); return }
    if (request.method !== 'POST') { json(response, 405, { ok: false, error: '只支持 POST' }); return }
    const body = await readBody(request)
    if (!body.ok) { json(response, body.status, { ok: false, error: body.error }); return }
    let parsed: { site?: unknown; waitMs?: unknown } = {}
    try {
      parsed = (body.text === '' ? {} : JSON.parse(body.text)) as typeof parsed
    } catch {
      json(response, 400, { ok: false, error: '请求体不是合法 JSON' })
      return
    }
    const site = parseWebSite(parsed.site)
    if (!site) { json(response, 400, { ok: false, error: `site 必须是 ${WEB_SITES.join(' / ')}` }); return }
    const waitMs = typeof parsed.waitMs === 'number' && Number.isFinite(parsed.waitMs)
      ? Math.min(Math.max(Math.round(parsed.waitMs), 30_000), 300_000)
      : 150_000
    try {
      deps.log('打开网页版登录窗口', { site, waitMs })
      const result = await deps.webLogin(site, waitMs)
      statusCache.delete(site)
      deps.log('网页版登录结果', { site, loggedIn: result.loggedIn })
      json(response, 200, { ok: true, site, ...result })
    } catch (error) {
      json(response, 500, { ok: false, site, error: String((error as Error)?.message ?? error) })
    }
  }
}

/** 豆包 / Gemini 纯文本问答：`POST /websearch/web/ask {prompt, site?, timeoutMs?}` → 原样返回整段回答。 */
export function websearchWebAskHandler(deps: WebRoutesDeps) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const denied = rejected(request)
    if (denied) { json(response, 403, { ok: false, error: denied }); return }
    if (request.method !== 'POST') { json(response, 405, { ok: false, error: '只支持 POST' }); return }
    const body = await readBody(request)
    if (!body.ok) { json(response, body.status, { ok: false, error: body.error }); return }
    let parsed: Record<string, unknown> = {}
    try {
      const j = body.text === '' ? {} : JSON.parse(body.text)
      if (j !== null && typeof j === 'object') parsed = j as Record<string, unknown>
    } catch {
      json(response, 400, { ok: false, error: 'body 不是合法 JSON' })
      return
    }
    const prompt = String(parsed.prompt ?? '').trim()
    if (prompt === '') { json(response, 400, { ok: false, error: '缺 prompt' }); return }
    const rawSite = String(parsed.site ?? 'doubao').toLowerCase()
    const site = parseWebSite(rawSite)
    if (!site) { json(response, 400, { ok: false, error: 'site 只能是 ' + WEB_SITES.join(' / ') }); return }
    const timeoutMs = Number.isFinite(Number(parsed.timeoutMs)) ? Number(parsed.timeoutMs) : 180_000
    try {
      const result = await deps.webAsk(site, { prompt, timeoutMs })
      json(response, 200, { ok: true, site, ...result })
    } catch (error) {
      const message = String((error as Error)?.message ?? error)
      json(response, 502, { ok: false, site, error: message.slice(0, 600) })
    }
  }
}
