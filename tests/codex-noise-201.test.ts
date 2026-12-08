/**
 * codex-noise-201.test —— 群记录降噪（2026-12-08，201，用户真机投诉「命令大字报刷屏」）。
 *
 * 钉的是用户拍板的判据（默认 turn 档）：
 * · **正常命令 0 进群**（exit 0 / status completed 一律不进 system 记录）；
 * · **失败 1 条短摘要**：命令首行 ≤120 字 + 退出码 + 输出末 3 行 ≤300 字，不落盘；
 * · **回合 1 条**且带失败计数；
 * · **fileChange 一行**（前 5 个路径＋…等）；
 * · 切 `level='item'` 恢复 199 旧全量（命令进群、截断 2000、溢出落盘），切档写 system 记录且**历史不清**；
 * · 看账（thread/items/list）与档位无关——**全量细节不丢**。
 * 真群 + 假连接，不起进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGroups, readGroup } from '../src/groups/service.js'
import { CodexTransport } from '../src/codex/transport.js'
import { CodexService } from '../src/codex/service.js'
import { buildGroupTools, type CodexBridge } from '../src/groups/tools.js'
import { groupsHandlers, GROUPS_CODEX_OBSERVE_ROUTE } from '../src/groups/routes.js'
import type { CodexConnectionLike } from '../src/codex/types.js'
import { CODEX_OUTPUT_LIMIT } from '../src/codex/types.js'

function fakeConn(over: { startThreadId?: string } = {}) {
  let reqHandler: (method: string, params: Record<string, unknown>) => unknown = () => ({})
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn = {
    request: async (method: string, params?: unknown) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      if (method === 'thread/start' && over.startThreadId !== undefined) return { thread: { id: over.startThreadId } }
      if (method === 'thread/items/list') return { data: [{ item: { type: 'commandExecution', command: 'ls', exitCode: 0 } }], nextCursor: 'c1' }
      return {}
    },
    notify: () => {},
    setRequestHandler: (h: typeof reqHandler) => { reqHandler = h },
    setNotificationHandler: () => {},
    setConnectionHandler: () => {},
    connected: true,
    stop: () => {},
  } as unknown as CodexConnectionLike
  return { conn, requests, fireApproval: (method: string, params: Record<string, unknown>) => reqHandler(method, params) }
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-noise-'))
  const overflowDir = path.join(dir, 'overflow')
  const sent: Array<{ sessionId: string; text: string }> = []
  const groups = createGroups({
    dir,
    deliver: async (sessionId, text) => { sent.push({ sessionId, text }); return { ok: true } },
    deliverCodex: async () => ({ ok: true, queued: true }),
    log: () => {},
  })
  const fc = fakeConn()
  const transport = new CodexTransport({ connection: fc.conn, log: () => {}, schedule: (fn, ms) => setTimeout(fn, ms), cancel: (h) => clearTimeout(h) })
  const service = new CodexService({ connection: fc.conn, transport, getGroups: () => groups, overflowDir, log: () => {} })
  const id = groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  const systems = () => groups.read({ id }).messages!.filter((m) => m.kind === 'system')
  return { dir, overflowDir, sent, groups, service, id, systems }
}

const sleep = () => new Promise((resolve) => setTimeout(resolve, 10))

test('默认 turn：正常命令 0 进群（exit 0 / completed 都不写 system 记录）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    assert.equal(readGroup(s.dir, s.id)?.codexObserve, undefined, '默认不落字段 = turn')
    s.sent.length = 0 // 入群须知是 invite 发的，跟观测无关
    s.service.onItem('th1', { type: 'commandExecution', id: 'c1', command: 'ls', exitCode: 0, status: 'completed', aggregatedOutput: 'a.ts' })
    s.service.onItem('th1', { type: 'commandExecution', id: 'c2', command: 'git status', exitCode: 0, status: 'completed', aggregatedOutput: 'clean' })
    await sleep()
    assert.equal(s.systems().filter((m) => m.text.includes('Codex 观测·命令')).length, 0, '正常命令一条都不许进群')
    assert.equal(s.sent.length, 0, '观测不唤醒任何人')
    assert.equal(existsSync(path.join(s.overflowDir, s.id)), false, 'turn 档不落溢出文件')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('默认 turn：失败命令 1 条短摘要（首行≤120 字 + 退出码 + 输出末 3 行 ≤300 字，不落盘）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    const command = 'npm run build \u2014 很长的第一行 ' + 'x'.repeat(200) + '\n第二行不该出现在摘要里'
    const output = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8', 'line9', 'line10'].join('\n')
    s.service.onItem('th1', { type: 'commandExecution', id: 'f1', command, exitCode: 1, status: 'failed', aggregatedOutput: output })
    await sleep()
    const rows = s.systems().filter((m) => m.text.includes('Codex 观测·命令'))
    assert.equal(rows.length, 1, '失败例外只写一条')
    const text = rows[0]!.text
    assert.ok(text.startsWith('【Codex 观测·命令失败】'), '失败摘要单独占一个标记，便于面板/判据分流')
    assert.ok(text.includes('退出码：1'))
    assert.ok(!text.includes('第二行不该出现在摘要里'), '只取命令首行')
    const firstLine = text.split('\n').find((line) => line.startsWith('命令：'))!.slice('命令：'.length)
    assert.ok(firstLine.length <= 121, '命令首行 ≤120 字（含省略号）：' + firstLine.length)
    assert.ok(firstLine.endsWith('…'), '被截断要带省略号')
    const tail = text.split('输出末 3 行：\n')[1]!
    assert.equal(tail, 'line8\nline9\nline10', '只要末 3 行')
    assert.equal(existsSync(path.join(s.overflowDir, s.id)), false, '失败摘要不落盘（全量在看账里）')
    // 尾巴超 300 字要截断（只留最后 300 字 + 省略号）
    s.service.onItem('th1', { type: 'commandExecution', id: 'f1b', command: 'cat big', exitCode: 1, status: 'failed', aggregatedOutput: 'y'.repeat(5000) })
    await sleep()
    const longTail = s.systems().filter((m) => m.text.includes('Codex 观测·命令失败')).pop()!.text.split('输出末 3 行：\n')[1]!
    assert.ok(longTail.length <= 301, '输出尾巴 ≤300 字：' + longTail.length)
    assert.ok(longTail.startsWith('…'), '截断要标省略号')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('默认 turn：status=failed 无退出码也算失败（一条短摘要）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    s.service.onItem('th1', { type: 'commandExecution', id: 'f2', command: 'pnpm lint', status: 'declined' })
    await sleep()
    const rows = s.systems().filter((m) => m.text.includes('Codex 观测·命令失败'))
    assert.equal(rows.length, 1)
    assert.ok(rows[0]!.text.includes('状态：declined'))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('默认 turn：agentMessage 全文照旧代投群主（降噪不动发言）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    s.sent.length = 0
    s.service.onItem('th1', { type: 'agentMessage', text: '这段完整发言必须到群主手里' })
    await sleep()
    assert.ok(s.sent.some((row) => row.sessionId === 'session-lead' && row.text.includes('这段完整发言必须到群主手里')))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('默认 turn：fileChange 压一行（前 5 个＋…等），round 回合摘要带失败计数', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    const changes = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts'].map((p) => ({ path: p, kind: 'update' }))
    s.service.onItem('th1', { type: 'fileChange', changes })
    s.service.onTurnCompleted('th1', {
      status: 'completed',
      durationMs: 2100,
      items: [
        { type: 'agentMessage' },
        { type: 'commandExecution', command: 'ls', exitCode: 0, status: 'completed' },
        { type: 'commandExecution', command: 'npm test', exitCode: 1, status: 'failed' },
      ],
    })
    await sleep()
    const file = s.systems().filter((m) => m.text.includes('Codex 观测·文件'))
    assert.equal(file.length, 1)
    assert.ok(!file[0]!.text.includes('\n'), '文件变更只占一行')
    assert.ok(file[0]!.text.includes('文件变更（7 个）'), '要带总数')
    assert.ok(file[0]!.text.includes('a.ts') && file[0]!.text.includes('e.ts'), '前 5 个都要列')
    assert.ok(!file[0]!.text.includes('f.ts'), '第 6 个起压成省略')
    assert.ok(file[0]!.text.includes('…等'), '要有"…等"')
    const turn = s.systems().filter((m) => m.text.includes('Codex 观测·回合'))
    assert.equal(turn.length, 1, '一个回合一条摘要')
    assert.ok(turn[0]!.text.includes('completed') && turn[0]!.text.includes('2.1s'))
    assert.ok(turn[0]!.text.includes('commandExecution×2') && turn[0]!.text.includes('agentMessage×1'))
    assert.ok(turn[0]!.text.includes('失败 1'), '失败计数要进回合摘要：' + turn[0]!.text)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('切 level=item：正常命令恢复旧全量（2000 字截断＋溢出落盘），历史一条不清', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    s.service.onItem('th1', { type: 'commandExecution', id: 'n0', command: 'ls', exitCode: 0, status: 'completed', aggregatedOutput: 'ok' })
    await sleep()
    const before = s.systems().length
    const switched = await s.service.setObserveLevel({ groupId: s.id, level: 'item' })
    assert.equal(switched.ok, true)
    assert.equal(readGroup(s.dir, s.id)?.codexObserve, 'item', '档位落群 meta')
    const long = 'z'.repeat(CODEX_OUTPUT_LIMIT + 300)
    s.service.onItem('th1', { type: 'commandExecution', id: 'n1', command: 'cat big', exitCode: 0, status: 'completed', aggregatedOutput: long })
    await sleep()
    const rows = s.systems().filter((m) => m.text.includes('Codex 观测·命令】'))
    assert.equal(rows.length, 1, 'item 档正常命令照旧进群')
    assert.ok(rows[0]!.text.includes('截断 ' + CODEX_OUTPUT_LIMIT + '/' + long.length))
    const overflowFiles = readdirSync(path.join(s.overflowDir, s.id))
    assert.equal(overflowFiles.length, 1, 'item 档溢出全文落盘')
    assert.equal(readFileSync(path.join(s.overflowDir, s.id, overflowFiles[0]!), 'utf8'), long)
    assert.ok(s.systems().length > before, '切档不删历史：旧记录还在，新记录更多')
    assert.ok(s.systems().some((m) => m.text.includes('观测档位')), '切档要留 system 审计痕')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('切回 turn：命令重新不进群；读回默认（无字段）= turn', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    await s.service.setObserveLevel({ groupId: s.id, level: 'item' })
    s.service.onItem('th1', { type: 'commandExecution', id: 'n2', command: 'ls', exitCode: 0, status: 'completed', aggregatedOutput: 'ok' })
    await sleep()
    assert.equal(s.systems().filter((m) => m.text.includes('Codex 观测·命令】')).length, 1, 'item 档正常命令进群')
    await s.service.setObserveLevel({ groupId: s.id, level: 'turn' })
    s.service.onItem('th1', { type: 'commandExecution', id: 'n3', command: 'ls', exitCode: 0, status: 'completed', aggregatedOutput: 'ok' })
    await sleep()
    assert.equal(s.systems().filter((m) => m.text.includes('Codex 观测·命令】')).length, 1, '切回 turn 后新命令不再进群（历史那一条保留）')
    assert.equal(readGroup(s.dir, s.id)?.codexObserve, 'turn')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('看账（listThreadItems）与档位无关：全量细节照旧可看', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    const listed = await s.service.listThreadItems('th1', 5)
    assert.equal(listed.items.length, 1)
    assert.equal((listed.items[0]!.item as { command?: string }).command, 'ls', '看账拿到的是原始 item')
    await s.service.setObserveLevel({ groupId: s.id, level: 'item' })
    await s.service.setObserveLevel({ groupId: s.id, level: 'turn' })
    const again = await s.service.listThreadItems('th1', 5)
    assert.equal((again.items[0]!.item as { command?: string }).command, 'ls', '切档不影响看账')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

/* ── 开关入口：工具 + 路由（2026-12-08，201） ───────────────────────── */

test('group_codex_observe：enum 只认 turn/item，透传桥；非法值中文错', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-observe-tool-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const calls: Array<{ groupId: string; level: string }> = []
    const bridge: CodexBridge = {
      inviteExternal: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      listThreads: async () => [],
      setCodexObserve: async (input) => { calls.push(input); return { ok: true, level: input.level } },
    }
    const tools = buildGroupTools({ groups, guideBody: () => 'g', log: () => {}, codex: bridge })
    const tool = tools.find((row) => row.name === 'group_codex_observe') as { parameters: any; execute: (args: unknown) => Promise<string> }
    assert.ok(tool !== undefined, '要有 group_codex_observe')
    assert.deepEqual(tool.parameters.properties.level.enum, ['turn', 'item'])
    assert.deepEqual(tool.parameters.required, ['groupId', 'level'])
    const ok = JSON.parse(await tool.execute({ groupId: 'g1', level: 'item' }))
    assert.equal(ok.ok, true)
    assert.deepEqual(calls, [{ groupId: 'g1', level: 'item' }])
    const bad = JSON.parse(await tool.execute({ groupId: 'g1', level: 'noisy' }))
    assert.equal(bad.ok, false)
    assert.ok(String(bad.message).includes('turn'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_codex_observe：老桥没有 setCodexObserve 时报中文错，不静默', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-observe-old-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const oldBridge: CodexBridge = { inviteExternal: async () => ({ ok: true }), interrupt: async () => ({ ok: true }), listThreads: async () => [] }
    const tools = buildGroupTools({ groups, guideBody: () => 'g', log: () => {}, codex: oldBridge })
    const tool = tools.find((row) => row.name === 'group_codex_observe') as { execute: (args: unknown) => Promise<string> }
    const out = JSON.parse(await tool.execute({ groupId: 'g1', level: 'turn' }))
    assert.equal(out.ok, false)
    assert.ok(String(out.message).includes('旧版本'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('路由 /groups/codex/observe：同回环写路由守卫（没 x-drc-pair 就 403），真桥写盘', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-observe-route-'))
  const request = (body: string, headers: Record<string, string>) => {
    // 每个请求自己一份监听表：共享一份会把上一条请求的 body 重放给下一条（判据会假绿）
    const listeners: Record<string, Array<(chunk?: unknown) => void>> = {}
    const req = {
      method: 'POST',
      url: GROUPS_CODEX_OBSERVE_ROUTE,
      headers,
      on(event: string, callback: (chunk?: unknown) => void) {
        listeners[event] = [...(listeners[event] ?? []), callback]
        return req
      },
      destroy() {},
    }
    setTimeout(() => {
      for (const callback of listeners.data ?? []) callback(Buffer.from(body))
      for (const callback of listeners.end ?? []) callback()
    }, 0)
    return req
  }
  const response = () => {
    const res = {
      statusCode: 0,
      payload: '',
      writeHead(status: number) { res.statusCode = status; return res },
      setHeader() {},
      end(payload?: string) { res.payload = String(payload ?? '') },
    }
    return res
  }
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const id = groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    const bridge = {
      inviteExternal: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      listThreads: async () => [],
      setCodexObserve: async (input: { groupId: string; level: 'turn' | 'item' }) => {
        const r = groups.setCodexObserve({ id: input.groupId, level: input.level })
        return { ok: r.ok, level: input.level, ...(r.message === undefined ? {} : { message: r.message }) }
      },
    } as CodexBridge
    const route = groupsHandlers({ groups, codex: bridge, log: () => {} }).find((row) => row.path === GROUPS_CODEX_OBSERVE_ROUTE)
    assert.ok(route !== undefined, '观测档位路由必须挂上')
    const denied = response()
    await route!.handler(request(JSON.stringify({ groupId: id, level: 'item' }), { host: '127.0.0.1:1' }) as never, denied as never)
    assert.equal(denied.statusCode, 403, '没 x-drc-pair 一律 403')
    assert.equal(readGroup(dir, id)?.codexObserve, undefined, '被拦下不许写盘')
    const ok = response()
    await route!.handler(request(JSON.stringify({ groupId: id, level: 'item' }), { host: '127.0.0.1:1', 'x-drc-pair': '1' }) as never, ok as never)
    assert.equal(ok.statusCode, 200)
    assert.equal(JSON.parse(ok.payload).ok, true)
    assert.equal(readGroup(dir, id)?.codexObserve, 'item')
    const bad = response()
    await route!.handler(request(JSON.stringify({ groupId: id, level: 'loud' }), { host: '127.0.0.1:1', 'x-drc-pair': '1' }) as never, bad as never)
    assert.equal(JSON.parse(bad.payload).ok, false, '非法档位要中文错')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
