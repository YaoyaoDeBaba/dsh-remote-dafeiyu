/**
 * burn/routes —— 燃烧模式（原闭环模式）的 4 条回环路由。
 *
 * - GET  /api/dsh-remote-dafeiyu/burn/state?sessionId=   某会话开没开
 * - POST /api/dsh-remote-dafeiyu/burn/toggle              改开关（{sessionId, enabled}）
 * - GET  /api/dsh-remote-dafeiyu/burn/status[?sessionId=]  当前 run 的进度（给悬浮窗/设置栏）
 *   2026-12-17 多会话并发燃烧：带 sessionId 时优先读按会话分开的 active-runs/<sessionId>.json，
 *   不再被另一会话覆盖的单指针 active-run.json 搅得时有时无；不带 sessionId 仍读最新单指针（设置栏用）。
 * - GET  /api/dsh-remote-dafeiyu/burn/runs                最近几条 run 的摘要（设置栏历史）
 *
 * 守卫照 request/routes.ts 那一套：回环 host + Origin 只认宿主 + 写路由多要一道 x-drc-pair。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { applyCors, hostIsLoopback, originIsLoopbackOrAbsent, preflight } from '../pill/routes.js'
import { burnRunsRoot } from './prompt.js'
import { isBurnEnabled, setBurnEnabled } from './store.js'

export const BURN_STATE_ROUTE = '/api/dsh-remote-dafeiyu/burn/state'
export const BURN_TOGGLE_ROUTE = '/api/dsh-remote-dafeiyu/burn/toggle'
export const BURN_STATUS_ROUTE = '/api/dsh-remote-dafeiyu/burn/status'
export const BURN_RUNS_ROUTE = '/api/dsh-remote-dafeiyu/burn/runs'

export interface BurnRouteDeps {
  dshHome: string
  selfloopHome: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

/** 多久没动过就算「不是当前在跑的 run」。指针会一直留着，不设这条旧 run 会常驻。 */
const STALE_MS = 6 * 60 * 60 * 1000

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

function activeRunFile(dshHome: string): string {
  return path.join(dshHome, 'dsh-selfloop', 'active-run.json')
}

function activeRunsDir(dshHome: string): string {
  return path.join(dshHome, 'dsh-selfloop', 'active-runs')
}

/** 会话 id → 文件名的安全字符（与 selfloop pipeline.mjs 的写法一致）。 */
function sessionKey(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, '_')
}

interface ActiveRun {
  runDir: string
  at: string
  stale: boolean
  sessionId: string
}

function entryFrom(file: string): ActiveRun | undefined {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const dir = typeof j.runDir === 'string' ? j.runDir : ''
    if (dir === '') return undefined
    const at = typeof j.at === 'string' ? j.at : ''
    const sessionId = typeof j.sessionId === 'string' ? j.sessionId : ''
    const atMs = at === '' ? 0 : Date.parse(at)
    const stale = !Number.isFinite(atMs) || Date.now() - atMs > STALE_MS
    return { runDir: dir, at, stale, sessionId }
  } catch {
    return undefined
  }
}

/**
 * 取「这个会话」当前该显示的 run（2026-12-17 多会话并发燃烧修复）：
 *   - 带 sessionId：先读按会话分开的 active-runs/<sessionId>.json（selfloop 每次 step/done 覆盖写自己那份，
 *     两个会话各写各的互不覆盖）；没有才退回老单指针 active-run.json（仅当它属于本会话、或它没带 sessionId 的老数据）。
 *   - 不带 sessionId（设置页「燃烧冲程」卡）：仍旧读最新单指针。
 * 修复前只有一个单指针，A/B 两会话各自 step 时互相覆盖 → A 的悬浮窗看到 B 的 sessionId 就隐藏 → 时有时无。
 */
function readActiveRun(dshHome: string, sessionId = ''): ActiveRun | undefined {
  if (sessionId !== '') {
    const per = entryFrom(path.join(activeRunsDir(dshHome), sessionKey(sessionId) + '.json'))
    if (per && (per.sessionId === '' || per.sessionId === sessionId)) return per
  }
  const legacy = entryFrom(activeRunFile(dshHome))
  if (!legacy) return undefined
  // 老单指针若是别的会话的（sessionId 非空且对不上）→ 不属于本会话，不能拿来显示
  if (sessionId !== '' && legacy.sessionId !== '' && legacy.sessionId !== sessionId) return undefined
  return legacy
}

/** 跑 status-json.mjs 拿某 run 的结构化进度。Electron 的 process.execPath 需 ELECTRON_RUN_AS_NODE。 */
function readRunStatus(selfloopHome: string, runDir: string): Record<string, unknown> | undefined {
  const script = path.join(selfloopHome, 'harness', 'status-json.mjs')
  if (!existsSync(script) || !existsSync(runDir)) return undefined
  try {
    const out = String(
      execFileSync(process.execPath, [script, '--run', runDir], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }),
    )
    const parsed = JSON.parse(out) as Record<string, unknown>
    return parsed
  } catch {
    return undefined
  }
}

export function burnHandlers(deps: BurnRouteDeps): Array<{ path: string; handler: (request: IncomingMessage, response: ServerResponse) => Promise<void> | void }> {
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
    json(response, 200, { ok: true, sessionId: sid, enabled: isBurnEnabled(deps.dshHome, sid) })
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
      if (parsed !== null && typeof parsed === 'object') body = parsed as Record<string, unknown>
    } catch {
      json(response, 400, { ok: false, error: 'body 不是合法 JSON' })
      return
    }
    const sid = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (sid === '') {
      json(response, 400, { ok: false, error: '缺 sessionId' })
      return
    }
    const on = body.enabled === true
    if (!setBurnEnabled(deps.dshHome, sid, on)) {
      json(response, 500, { ok: false, error: '状态没写进去' })
      return
    }
    json(response, 200, { ok: true, sessionId: sid, enabled: on })
  }

  const statusHandler = (request: IncomingMessage, response: ServerResponse): void => {
    if (!guard(request, response)) return
    const url = new URL(String(request.url ?? ''), 'http://127.0.0.1')
    const sid = url.searchParams.get('sessionId') ?? ''
    const active = readActiveRun(deps.dshHome, sid)
    if (active === undefined) {
      json(response, 200, { ok: true, active: false, reason: '还没跑过 selfloop' })
      return
    }
    if (active.stale) {
      json(response, 200, { ok: true, active: false, runDir: active.runDir, reason: '上次的 run 很久没动了' })
      return
    }
    const parsed = readRunStatus(deps.selfloopHome, active.runDir)
    if (parsed === undefined) {
      json(response, 200, { ok: false, active: true, runDir: active.runDir, error: '读进度失败（status-json）' })
      return
    }
    json(response, 200, { ...parsed, active: true, pointerAt: active.at, sessionId: active.sessionId || '' })
  }

  const runsHandler = (request: IncomingMessage, response: ServerResponse): void => {
    if (!guard(request, response)) return
    const root = burnRunsRoot(deps.dshHome)
    const runs: Array<Record<string, unknown>> = []
    try {
      const entries = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).slice(0, 200)
      const rows = entries
        .map((e) => {
          const dir = path.join(root, e.name)
          let mtime = 0
          try { mtime = statSync(dir).mtimeMs } catch { mtime = 0 }
          return { name: e.name, dir, mtime }
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 8)
      for (const row of rows) {
        const parsed = readRunStatus(deps.selfloopHome, row.dir)
        const counts = parsed && typeof parsed.counts === 'object' && parsed.counts !== null ? (parsed.counts as Record<string, unknown>) : undefined
        const cur = parsed && typeof parsed.current === 'object' && parsed.current !== null ? (parsed.current as Record<string, unknown>) : undefined
        runs.push({
          name: row.name,
          dir: row.dir,
          mtime: new Date(row.mtime).toISOString(),
          ok: !!(parsed && parsed.ok === true),
          current: cur ? { id: String(cur.id ?? ''), title: String(cur.title ?? '') } : null,
          counts: counts ?? null,
        })
      }
    } catch {
      /* 目录不存在等：回空列表 */
    }
    json(response, 200, { ok: true, runs })
  }

  return [
    { path: BURN_STATE_ROUTE, handler: stateHandler },
    { path: BURN_TOGGLE_ROUTE, handler: toggleHandler },
    { path: BURN_STATUS_ROUTE, handler: statusHandler },
    { path: BURN_RUNS_ROUTE, handler: runsHandler },
  ]
}
