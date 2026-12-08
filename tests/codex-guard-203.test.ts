/**
 * codex-guard-203.test —— 防烧闸放宽（2026-12-09 用户拍板：往返闸上限可配、默认 20；合并最长等待可配、默认 30000）。
 *
 * 钉的是：
 * · 默认值：群 meta 没写 ⇒ 往返 20 腿、合并等待 30000ms（旧值 6 / 30s 只改上限口径，30s 保持）；
 * · meta 覆盖：group_codex_guard / groups.setCodexGuard 写群 meta，往返闸与合并等待都按群值走；
 * · 范围校验：roundCap 1~200、mergeWaitMs 0~120000，非法值中文错且**不写盘**；
 * · 审计：改值写一条 system 记录（旧 → 新），值没变不刷记录；
 * · 合并绝不吞语义不变：运行中连发 3 条 → 一次 steer 且 3 条都在（maxWait 只改"等多久"，不丢消息）。
 * 全程假连接 + 假时钟，不起进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createGroups,
  readGroup,
  CODEX_ROUNDTRIP_CAP_DEFAULT,
  CODEX_MERGE_WAIT_DEFAULT,
  type GroupMember,
} from '../src/groups/service.js'
import { CodexTransport } from '../src/codex/transport.js'
import { CodexService } from '../src/codex/service.js'
import { buildGroupTools, type CodexBridge } from '../src/groups/tools.js'
import type { CodexConnectionLike } from '../src/codex/types.js'

interface Captured {
  groupId: string
  sessionId: string
  text: string
  mergeWaitMs?: number
}

function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-guard-203-'))
  const codexSent: Captured[] = []
  const groups = createGroups({
    dir,
    cooldownMs: 60_000,
    batchMs: 0,
    deliver: async () => ({ ok: true }),
    deliverCodex: async (groupId, member: GroupMember, text, options) => {
      codexSent.push({ groupId, sessionId: member.sessionId, text, ...(options === undefined ? {} : { mergeWaitMs: options.mergeWaitMs }) })
      return { ok: true, queued: true }
    },
    log: () => {},
  })
  return { dir, groups, codexSent }
}

async function seed(h: ReturnType<typeof harness>) {
  const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
  h.codexSent.length = 0
  return id
}

const systems = (h: ReturnType<typeof harness>, id: string) =>
  h.groups.read({ id }).messages!.filter((m) => m.kind === 'system')

test('默认值：群 meta 没写 ⇒ 往返 20（默认）与合并等待 30000ms（保持）', async () => {
  assert.equal(CODEX_ROUNDTRIP_CAP_DEFAULT, 20, '默认上限是 20（原写死 6 太早）')
  assert.equal(CODEX_MERGE_WAIT_DEFAULT, 30_000, '合并最长等待默认仍是 30s')
  const h = harness()
  try {
    const id = await seed(h)
    assert.equal(readGroup(h.dir, id)?.codexRoundCap, undefined, '默认不落字段（读时按 20）')
    assert.equal(readGroup(h.dir, id)?.codexMergeWaitMs, undefined, '默认不落字段（读时按 30000）')
    await h.groups.post({ id, from: 'session-lead', text: '派活', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent[0]?.mergeWaitMs, 30_000, '投递时把默认合并等待透传给 codex 桶')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('meta 覆盖：setCodexGuard 写盘 + system 审计（旧 → 新），投递按新值', async () => {
  const h = harness()
  try {
    const id = await seed(h)
    const r = h.groups.setCodexGuard({ id, roundCap: 30, mergeWaitMs: 5_000 })
    assert.equal(r.ok, true)
    assert.equal(r.roundCap, 30)
    assert.equal(r.mergeWaitMs, 5_000)
    assert.equal(readGroup(h.dir, id)?.codexRoundCap, 30, '往返上限落群 meta')
    assert.equal(readGroup(h.dir, id)?.codexMergeWaitMs, 5_000, '合并等待落群 meta')
    const audit = systems(h, id).filter((m) => m.text.includes('Codex 防烧闸'))
    assert.equal(audit.length, 1, '改值写一条 system 审计')
    assert.ok(audit[0]!.text.includes('往返上限：20 → 30'), '审计要写旧值 → 新值：' + audit[0]!.text)
    assert.ok(audit[0]!.text.includes('30000ms → 5000ms'), '合并等待也写旧 → 新：' + audit[0]!.text)
    // 新投递透传 meta 值
    await h.groups.post({ id, from: 'session-lead', text: '派活', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent[0]?.mergeWaitMs, 5_000, '投递用群 meta 的合并等待')
    // 值没变不刷审计
    h.groups.setCodexGuard({ id, roundCap: 30 })
    assert.equal(systems(h, id).filter((m) => m.text.includes('Codex 防烧闸')).length, 1, '同值重复调用不写记录')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('范围校验：roundCap 1~200、mergeWaitMs 0~120000，非法值中文错且不写盘', async () => {
  const h = harness()
  try {
    const id = await seed(h)
    const cases: Array<{ input: { roundCap?: number; mergeWaitMs?: number }; needle: string }> = [
      { input: { roundCap: 0 }, needle: 'roundCap' },
      { input: { roundCap: 201 }, needle: 'roundCap' },
      { input: { roundCap: Number.NaN }, needle: 'roundCap' },
      { input: { mergeWaitMs: -1 }, needle: 'mergeWaitMs' },
      { input: { mergeWaitMs: 120_001 }, needle: 'mergeWaitMs' },
      { input: {}, needle: '至少给一个' },
    ]
    for (const one of cases) {
      const r = h.groups.setCodexGuard({ id, ...one.input })
      assert.equal(r.ok, false, '非法输入必须拒：' + JSON.stringify(one.input))
      assert.ok(String(r.message).includes(one.needle), '中文错点出参数名：' + r.message)
    }
    assert.equal(readGroup(h.dir, id)?.codexRoundCap, undefined, '被拦下不许写盘')
    assert.equal(readGroup(h.dir, id)?.codexMergeWaitMs, undefined, '被拦下不许写盘')
    // 边界值合法
    assert.equal(h.groups.setCodexGuard({ id, roundCap: 1 }).ok, true)
    assert.equal(h.groups.setCodexGuard({ id, roundCap: 200 }).ok, true)
    assert.equal(h.groups.setCodexGuard({ id, mergeWaitMs: 0 }).ok, true)
    assert.equal(h.groups.setCodexGuard({ id, mergeWaitMs: 120_000 }).ok, true)
    assert.equal(readGroup(h.dir, id)?.codexRoundCap, 200)
    assert.equal(readGroup(h.dir, id)?.codexMergeWaitMs, 120_000)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('读盘兜底：坏 meta（越界/非数字）按缺省处理，不把坏值当上限', async () => {
  const h = harness()
  try {
    const id = await seed(h)
    // 直接改盘上 json（模拟手改/旧版本写坏）
    const file = path.join(h.dir, id + '.json')
    const fs = await import('node:fs')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    raw.codexRoundCap = 999
    raw.codexMergeWaitMs = -3
    fs.writeFileSync(file, JSON.stringify(raw, null, 2))
    const group = readGroup(h.dir, id)
    assert.equal(group?.codexRoundCap, undefined, '越界 roundCap 当没写过')
    assert.equal(group?.codexMergeWaitMs, undefined, '负的 mergeWaitMs 当没写过')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('codex 域 setGuard：桥到 groups 写盘；没有群时报中文错', async () => {
  const h = harness()
  const fakeConn = {
    request: async () => ({}),
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: () => {},
    setConnectionHandler: () => {},
    connected: true,
    stop: () => {},
  } as unknown as CodexConnectionLike
  try {
    const transport = new CodexTransport({ connection: fakeConn, schedule: (fn, ms) => setTimeout(fn, ms), cancel: (h2) => clearTimeout(h2), log: () => {} })
    const service = new CodexService({ connection: fakeConn, transport, getGroups: () => h.groups, overflowDir: path.join(h.dir, 'overflow'), log: () => {} })
    const id = await seed(h)
    const ok = await service.setGuard({ groupId: id, roundCap: 12 })
    assert.equal(ok.ok, true)
    assert.equal(ok.roundCap, 12)
    assert.equal(readGroup(h.dir, id)?.codexRoundCap, 12)
    const missing = await service.setGuard({ groupId: 'g-nope', roundCap: 12 })
    assert.equal(missing.ok, false)
    assert.ok(String(missing.message).includes('没有这个群'))
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('工具 group_codex_guard：参数透传桥；非法值中文错；老桥报「旧版本」', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-guard-tool-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const calls: Array<{ groupId: string; roundCap?: number; mergeWaitMs?: number }> = []
    const bridge: CodexBridge = {
      inviteExternal: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      listThreads: async () => [],
      setCodexGuard: async (input) => { calls.push(input); return { ok: true, ...(input.roundCap === undefined ? {} : { roundCap: input.roundCap }) } },
    }
    const tools = buildGroupTools({ groups, guideBody: () => 'g', log: () => {}, codex: bridge })
    const tool = tools.find((row) => row.name === 'group_codex_guard') as { parameters: any; execute: (args: unknown) => Promise<string> }
    assert.ok(tool !== undefined, '要有 group_codex_guard')
    assert.deepEqual(tool.parameters.required, ['groupId'])
    assert.equal(tool.parameters.properties.roundCap.minimum, 1)
    assert.equal(tool.parameters.properties.roundCap.maximum, 200)
    assert.equal(tool.parameters.properties.mergeWaitMs.minimum, 0)
    assert.equal(tool.parameters.properties.mergeWaitMs.maximum, 120000)
    const ok = JSON.parse(await tool.execute({ groupId: 'g1', roundCap: 25, mergeWaitMs: 8000 }))
    assert.equal(ok.ok, true)
    assert.deepEqual(calls, [{ groupId: 'g1', roundCap: 25, mergeWaitMs: 8000 }])
    const tooBig = JSON.parse(await tool.execute({ groupId: 'g1', roundCap: 500 }))
    assert.equal(tooBig.ok, false)
    assert.ok(String(tooBig.message).includes('1~200'))
    const none = JSON.parse(await tool.execute({ groupId: 'g1' }))
    assert.equal(none.ok, false)
    assert.ok(String(none.message).includes('至少给一个'))
    const oldBridge: CodexBridge = { inviteExternal: async () => ({ ok: true }), interrupt: async () => ({ ok: true }), listThreads: async () => [] }
    const oldTool = buildGroupTools({ groups, guideBody: () => 'g', log: () => {}, codex: oldBridge })
      .find((row) => row.name === 'group_codex_guard') as { execute: (args: unknown) => Promise<string> }
    const old = JSON.parse(await oldTool.execute({ groupId: 'g1', roundCap: 10 }))
    assert.equal(old.ok, false)
    assert.ok(String(old.message).includes('旧版本'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── transport：合并等待按调用覆盖，绝不吞语义不变 ─────────────────── */

function fakeClock() {
  let now = 0
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    schedule: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = ++seq
      timers.set(id, { at: now + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    cancel: (h: ReturnType<typeof setTimeout>): void => { timers.delete(h as unknown as number) },
    advance: (ms: number): void => {
      const target = now + ms
      for (;;) {
        let next: { id: number; at: number; fn: () => void } | undefined
        for (const [id, t] of timers) if (t.at <= target && (next === undefined || t.at < next.at)) next = { id, ...t }
        if (next === undefined) break
        timers.delete(next.id)
        now = next.at
        next.fn()
      }
      now = target
    },
  }
}

test('transport：mergeWaitMs 按调用覆盖上弦，运行中 3 条合并成一次 steer（一条不丢）', async () => {
  const clock = fakeClock()
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  let notif: (method: string, params: Record<string, unknown>) => void = () => {}
  const conn: CodexConnectionLike = {
    request: async (method, params) => { requests.push({ method, params: (params ?? {}) as Record<string, unknown> }); return {} },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: (h) => { notif = h },
    connected: true,
    stop: () => {},
  }
  const transport = new CodexTransport({ connection: conn, maxWaitMs: 30_000, idleBatchMs: 400, schedule: clock.schedule, cancel: clock.cancel, log: () => {} })
  transport.registerThread('th-1', 'D:/proj')
  notif('turn/started', { threadId: 'th-1', turn: { id: 'turn-1' } })
  const first = transport.deliver('g1|codex-th1', 'th-1', '一', { maxWaitMs: 5_000 })
  assert.equal(first.ok, true)
  assert.ok(String(first.message).includes('最长 5s'), '回执按覆盖值说最长等待：' + first.message)
  transport.deliver('g1|codex-th1', 'th-1', '二', { maxWaitMs: 5_000 })
  transport.deliver('g1|codex-th1', 'th-1', '三', { maxWaitMs: 5_000 })
  assert.equal(requests.filter((r) => r.method === 'turn/steer').length, 0, '没到点不投')
  clock.advance(5_000)
  const steers = requests.filter((r) => r.method === 'turn/steer')
  assert.equal(steers.length, 1, '到点合成一次 steer')
  const text = String((steers[0]!.params.input as Array<{ text: string }>)[0]!.text)
  assert.equal(text, '一\n\n二\n\n三', '三条一条不丢（合并绝不吞）')
})
