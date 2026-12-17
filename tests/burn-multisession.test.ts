/**
 * 2026-12-17：两个会话同时跑燃烧模式时悬浮窗时有时无 —— 根因是 active-run.json 单指针被双方 step/done 互相覆盖。
 * 判据：/burn/status?sessionId=A 要拿回 A 自己的 run（按会话的 active-runs/<id>.json），B 拿回 B 的；
 *       老单指针只在属于本会话（或没带 sessionId 的老数据）时才兜底；不带 sessionId 仍读最新单指针（设置页卡片）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { burnHandlers, BURN_STATUS_ROUTE } from '../src/burn/routes.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SELFLOOP_CANDIDATE = process.env.DSH_SELFLOOP_HOME || path.resolve(HERE, '..', '..', '..', 'dsh-selfloop')

type Handler = (request: never, response: never) => unknown

function callStatus(handler: Handler, url: string): { status: number; json: Record<string, unknown> } {
  let status = 0
  let body = ''
  const res = {
    writeHead(code: number) { status = code; return this },
    end(chunk?: unknown) { if (chunk !== undefined) body += String(chunk) },
  }
  const req = { method: 'GET', url, headers: { host: '127.0.0.1:53947' } }
  handler(req as never, res as never)
  return { status, json: JSON.parse(body) as Record<string, unknown> }
}

function pick(body: Record<string, unknown>): string {
  return String(body.dir ?? body.runDir ?? '')
}

test('多会话并发燃烧：/burn/status?sessionId= 各拿回自己的 run，不再被单指针互相覆盖', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'burn-multi-'))
  try {
    const dshHome = path.join(root, 'dsh')
    const stateDir = path.join(dshHome, 'dsh-selfloop')
    const perDir = path.join(stateDir, 'active-runs')
    mkdirSync(perDir, { recursive: true })
    const runA = path.join(root, 'run-a')
    const runB = path.join(root, 'run-b')
    mkdirSync(runA); mkdirSync(runB)
    const at = new Date().toISOString()
    // 双会话并发：A、B 各写各的按会话指针；单指针最后被 B 的 step 覆盖
    writeFileSync(path.join(perDir, 'session-A.json'), JSON.stringify({ runDir: runA, at, cmd: 'step', sessionId: 'session-A' }))
    writeFileSync(path.join(perDir, 'session-B.json'), JSON.stringify({ runDir: runB, at, cmd: 'step', sessionId: 'session-B' }))
    writeFileSync(path.join(stateDir, 'active-run.json'), JSON.stringify({ runDir: runB, at, cmd: 'step', sessionId: 'session-B' }))
    const found = burnHandlers({ dshHome, selfloopHome: existsSync(SELFLOOP_CANDIDATE) ? SELFLOOP_CANDIDATE : path.join(root, 'no-selfloop'), log: () => undefined }).find((h) => h.path === BURN_STATUS_ROUTE)
    assert.ok(found, '要有 burn/status 路由')
    const handler = found.handler as unknown as Handler
    // 两个会话各自拿到自己的 run（这是修复前时有时无的点：A 轮询时曾被单指针 B 顶掉）
    const a = callStatus(handler, BURN_STATUS_ROUTE + '?sessionId=session-A')
    assert.equal(a.status, 200)
    assert.equal(a.json.active, true)
    assert.equal(a.json.sessionId, 'session-A')
    assert.equal(pick(a.json), runA, 'A 必须拿回 A 自己的 run')
    const b = callStatus(handler, BURN_STATUS_ROUTE + '?sessionId=session-B')
    assert.equal(pick(b.json), runB)
    // 不带 sessionId（设置页「燃烧冲程」卡）：仍旧读最新单指针 → B
    const latest = callStatus(handler, BURN_STATUS_ROUTE)
    assert.equal(pick(latest.json), runB)
    // 老数据只有单指针：属于本会话的照常给
    rmSync(path.join(perDir, 'session-B.json'))
    const legacyB = callStatus(handler, BURN_STATUS_ROUTE + '?sessionId=session-B')
    assert.equal(legacyB.json.active, true)
    assert.equal(pick(legacyB.json), runB)
    // 别的会话的老单指针不能拿来显示（这是原来会显示错 run / 隐藏的根因）
    rmSync(path.join(perDir, 'session-A.json'))
    const other = callStatus(handler, BURN_STATUS_ROUTE + '?sessionId=session-C')
    assert.equal(other.json.active, false, '别的会话的指针不当成本会话的 run')
    // 更老的指针没带 sessionId：按老语义兜底（本会话开了燃烧才显示的分支交给客户端/state）
    writeFileSync(path.join(stateDir, 'active-run.json'), JSON.stringify({ runDir: runA, at, cmd: 'status' }))
    const bare = callStatus(handler, BURN_STATUS_ROUTE + '?sessionId=session-C')
    assert.equal(bare.json.active, true)
    assert.equal(pick(bare.json), runA)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
