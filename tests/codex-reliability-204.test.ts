/**
 * codex-reliability-204.test —— 外部 codex 成员可靠性四病（2026-12-09，204）。
 *
 * 钉的是：
 * · 失败分类一处判据：永久（thread not found / archived / deleted / member removed|invalid）
 *   → 停重试＋清桶＋delivery-dead＋审计一条；active writer → 停重试＋blocked-desktop＋建议 queue；
 *   暂时（网络/超时）→ 有界重试 3 次（5s/15s/45s），超限转永久；
 * · 退群即清队列：groups.remove/leave 调 codex 清桶钩子，后续投递跳过已退群成员（双保险）；
 * · 防烧闸自动恢复：暂停落群 meta，30min（可配）到点恢复＋清零＋审计一条；重启按 meta 恢复；
 * · 审计合并：同成员同原因 60s 窗口只写一条 system 记录，其它只更新计数（不刷屏）。
 * 全程假连接 + 假时钟，不起进程、不真等 30 分钟。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CodexTransport, classifyDeliveryError } from '../src/codex/transport.js'
import type { CodexConnectionLike } from '../src/codex/types.js'
import { buildGroupTools, type CodexBridge } from '../src/groups/tools.js'
import {
  createGroups,
  readGroup,
  CODEX_DELIVERY_AUDIT_WINDOW_MS,
  CODEX_PAUSE_TTL_DEFAULT,
  CODEX_RETRY_MAX_DEFAULT,
  type GroupMember,
} from '../src/groups/service.js'

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function fakeClock() {
  let now = 0
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = ++seq
      timers.set(id, { at: now + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    cancel: (handle: ReturnType<typeof setTimeout>): void => { timers.delete(handle as unknown as number) },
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
    pending: () => timers.size,
  }
}

function fakeConn() {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  let notif: (method: string, params: Record<string, unknown>) => void = () => {}
  const conn: CodexConnectionLike = {
    request: async (method, params) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      return {}
    },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: (handler) => { notif = handler },
    connected: true,
    stop: () => {},
  }
  return { conn, requests, emit: (method: string, params: Record<string, unknown>) => notif(method, params) }
}

function transportHarness(over: { retryMax?: number; retryBackoffMs?: number } = {}) {
  const clock = fakeClock()
  const fc = fakeConn()
  const errors: string[] = []
  const states: Array<{ state: string; reason: string; dropped?: number; attempts?: number }> = []
  let fail: (() => unknown) | undefined
  const conn: CodexConnectionLike = {
    ...fc.conn,
    request: async (method, params) => {
      const result = await fc.conn.request(method, params)
      const failure = fail?.()
      if (failure !== undefined && method === 'turn/start') throw failure
      return result
    },
  }
  const transport = new CodexTransport({
    connection: conn,
    idleBatchMs: 400,
    schedule: clock.schedule,
    cancel: clock.cancel,
    log: () => {},
    onError: (_key, message) => errors.push(message),
    onDeliveryState: (_key, event) => states.push({ state: event.state, reason: event.reason, ...(event.dropped === undefined ? {} : { dropped: event.dropped }), ...(event.attempts === undefined ? {} : { attempts: event.attempts }) }),
    ...(over.retryMax === undefined ? {} : { retryMax: over.retryMax }),
    ...(over.retryBackoffMs === undefined ? {} : { retryBackoffMs: over.retryBackoffMs }),
  })
  transport.registerThread('th-1', 'D:/proj')
  return { clock, fc, transport, errors, states, fail: (fn: (() => unknown) | undefined) => { fail = fn } }
}

/* ── 1. 一处判据：分类 ─────────────────────────────────────────── */

test('classifyDeliveryError：永久四类 + active writer + 暂时，判据钉死', () => {
  const cases: Array<{ input: string; kind: string; code?: string }> = [
    { input: 'thread not found', kind: 'permanent', code: 'thread-not-found' },
    { input: 'Thread is archived', kind: 'permanent', code: 'thread-archived' },
    { input: 'thread deleted by desktop', kind: 'permanent', code: 'thread-deleted' },
    { input: 'member removed from group', kind: 'permanent', code: 'member-removed' },
    { input: 'invalid member session', kind: 'permanent', code: 'member-invalid' },
    { input: 'active writer: thread locked by desktop', kind: 'blocked' },
    { input: 'Error: connect ECONNREFUSED 127.0.0.1:1', kind: 'transient' },
    { input: 'request timed out after 60000ms', kind: 'transient' },
    { input: 'something odd happened', kind: 'transient' },
  ]
  for (const one of cases) {
    const result = classifyDeliveryError(new Error(one.input))
    assert.equal(result.kind, one.kind, one.input + ' 分类不对：' + result.kind)
    if (one.code !== undefined) assert.equal(result.code, one.code, one.input + ' 分类码不对：' + result.code)
  }
  // 错误码也算判据（JSON-RPC 错误可能没有 message 关键词）
  const byCode = classifyDeliveryError({ code: 'thread_not_found', message: '' })
  assert.equal(byCode.kind, 'permanent')
  const blocked = classifyDeliveryError({ code: 'active_writer', message: '' })
  assert.equal(blocked.kind, 'blocked')
})

/* ── 2. 永久：停重试 + 清桶 + 标记 + 审计一条 ───────────────────── */

test('永久失败（thread not found）：一次就停、桶清空、后续 deliver 直接拒', async () => {
  const h = transportHarness()
  h.fail(() => new Error('thread not found'))
  h.transport.deliver('g|codex-th-1', 'th-1', '发不出去')
  h.clock.advance(400)
  await settle()
  assert.equal(h.fc.requests.filter((r) => r.method === 'turn/start').length, 1, '永久错误不重试（只投一次）')
  assert.equal(h.clock.pending(), 0, '不许留重试计时器')
  assert.deepEqual(h.transport.snapshot().buckets, [], '桶已清空')
  assert.equal(h.transport.snapshot().closed[0]?.state, 'delivery-dead', '标记 delivery-dead')
  const dead = h.states.find((row) => row.state === 'delivery-dead')
  assert.ok(dead !== undefined, '要报最终状态给 service 写审计')
  assert.equal(dead!.dropped, 1, '审计要带清掉几条')
  // 后续再投直接拒（不再发起 request）
  const again = h.transport.deliver('g|codex-th-1', 'th-1', '又一条')
  assert.equal(again.ok, false)
  assert.ok(String(again.message).includes('投递已停用'))
  assert.equal(h.fc.requests.filter((r) => r.method === 'turn/start').length, 1, '停用后不许再投')
})

/* ── 3. 桌面占用：停自动重试 + 建议 queue ──────────────────────── */

test('active writer：停自动重试、消息保留、状态 blocked-desktop 并给 queue 建议', async () => {
  const h = transportHarness()
  h.fail(() => new Error('active writer: desktop holds this thread'))
  h.transport.deliver('g|codex-th-1', 'th-1', '留着')
  h.clock.advance(400)
  await settle()
  const blocked = h.states.find((row) => row.state === 'blocked-desktop')
  assert.ok(blocked !== undefined, '要报 blocked-desktop')
  assert.ok(blocked!.reason.includes('mode=queue'), '要给改 queue 的建议：' + blocked!.reason)
  assert.equal(h.clock.pending(), 0, '不留自动重试计时器')
  assert.equal(h.transport.snapshot().buckets[0]?.pending, 1, '消息保留（绝不吞）')
  assert.equal(h.transport.snapshot().buckets[0]?.blocked, true)
  // 等 10 分钟也不会自己重试
  h.clock.advance(600_000)
  await settle()
  assert.equal(h.fc.requests.filter((r) => r.method === 'turn/start').length, 1, '桌面占用不许盲重试')
})

/* ── 4. 暂时：3 次退避（5s/15s/45s）后转永久 ──────────────────── */

test('暂时失败：按 5s/15s/45s 有界重试，第 4 次失败转永久处置', async () => {
  const h = transportHarness()
  h.fail(() => new Error('connect ECONNREFUSED'))
  h.transport.deliver('g|codex-th-1', 'th-1', '网络抖')
  const starts = (): number => h.fc.requests.filter((r) => r.method === 'turn/start').length
  h.clock.advance(400)
  await settle()
  assert.equal(starts(), 1)
  assert.equal(h.states.filter((row) => row.state === 'retrying').length, 1)
  h.clock.advance(4_999); await settle()
  assert.equal(starts(), 1, '5s 前不重试')
  h.clock.advance(1); await settle()
  assert.equal(starts(), 2, '第 1 次重试（5s）')
  h.clock.advance(15_000); await settle()
  assert.equal(starts(), 3, '第 2 次重试（15s）')
  h.clock.advance(45_000); await settle()
  assert.equal(starts(), 4, '第 3 次重试（45s）')
  assert.equal(h.states.filter((row) => row.state === 'retrying').length, 3, '只重试 3 次')
  const dead = h.states.find((row) => row.state === 'delivery-dead')
  assert.ok(dead !== undefined, '超限要转永久处置')
  assert.ok(dead!.reason.includes('重试 3 次仍失败'), dead!.reason)
  assert.equal(h.clock.pending(), 0, '转永久后不许再有计时器')
  assert.equal(h.transport.snapshot().closed[0]?.state, 'delivery-dead')
})

test('暂时失败后恢复：重试成功即清零、不写永久状态', async () => {
  const h = transportHarness()
  let failures = 1
  h.fail(() => (failures-- > 0 ? new Error('socket hang up') : undefined))
  h.transport.deliver('g|codex-th-1', 'th-1', '会成功')
  h.clock.advance(400); await settle()
  h.clock.advance(5_000); await settle()
  assert.equal(h.transport.snapshot().buckets[0]?.pending ?? 0, 0, '成功即出桶')
  assert.equal(h.transport.snapshot().closed.length, 0, '不标永久')
  assert.equal(h.states.filter((row) => row.state === 'delivery-dead').length, 0)
})

/* ── 5. 退群即清队列（transport + groups 双保险）───────────────── */

test('clearMember：清待投 + 取消计时器 + 标记 removed，后续投递被拒', async () => {
  const h = transportHarness()
  h.fail(() => new Error('connect ETIMEDOUT'))
  h.transport.deliver('g|codex-th-1', 'th-1', '待投一')
  h.transport.deliver('g|codex-th-1', 'th-1', '待投二')
  const cleared = h.transport.clearMember('g|codex-th-1', '成员已退群，待投消息已清空')
  assert.equal(cleared.dropped, 2, '清掉 2 条')
  assert.equal(h.clock.pending(), 0, '重试/合批计时器都要清')
  assert.equal(h.transport.snapshot().buckets.length, 0)
  assert.equal(h.transport.snapshot().closed[0]?.state, 'removed')
  const rejected = h.transport.deliver('g|codex-th-1', 'th-1', '退群后')
  assert.equal(rejected.ok, false)
  assert.ok(String(rejected.message).includes('已停用'))
})

test('groups.remove：调 codex 清桶钩子，清掉的条数写进同一条移出记录（不另刷审计）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-204-remove-'))
  try {
    const sent: string[] = []
    const removed: Array<{ groupId: string; member: string }> = []
    const groups = createGroups({
      dir,
      batchMs: 0,
      cooldownMs: 0,
      deliver: async () => ({ ok: true }),
      deliverCodex: async (_groupId, member) => { sent.push(member.sessionId); return { ok: true, queued: true } },
      codexMemberRemoved: (groupId, member) => { removed.push({ groupId, member: member.sessionId }); return { dropped: 2 } },
      log: () => {},
    })
    const id = groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: '外援' })
    sent.length = 0
    const result = await groups.remove({ id, sessionId: 'codex-th1' })
    assert.equal(result.ok, true)
    assert.deepEqual(removed, [{ groupId: id, member: 'codex-th1' }], '退群要清该成员的合并桶')
    assert.equal(groups.get(id)!.members.some((member) => member.kind === 'codex'), false, '成员关系已删')
    const system = groups.read({ id }).messages!.filter((entry) => entry.kind === 'system')
    const removal = system.filter((entry) => entry.text.includes('被移出本群'))
    assert.equal(removal.length, 1, '移出只写一条记录（不另刷审计）')
    assert.ok(removal[0]!.text.includes('待投消息 2 条已清空'), '清队列结果并进同一条：' + removal[0]!.text)
    // 双保险：退群后再点名投递，投递口不该被调
    const after = await groups.post({ id, from: 'session-lead', text: '还投吗', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(after.delivered?.length ?? 0, 0)
    assert.equal(sent.length, 0, '已退群成员不再投递')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── 6. 防烧闸：暂停持久化 + 30min 自动恢复 + 重启恢复 ─────────── */

interface PauseHarness {
  dir: string
  clock: ReturnType<typeof fakeClock>
  groups: ReturnType<typeof createGroups>
  codexSent: string[]
}

function pauseHarness(clock: ReturnType<typeof fakeClock>, dir?: string): PauseHarness {
  const root = dir ?? mkdtempSync(path.join(tmpdir(), 'drc-204-pause-'))
  const codexSent: string[] = []
  const groups = createGroups({
    dir: root,
    batchMs: 0,
    cooldownMs: 0,
    deliver: async () => ({ ok: true }),
    deliverCodex: async (_groupId, member) => { codexSent.push(member.sessionId); return { ok: true, queued: true } },
    codexMemberRemoved: () => ({ dropped: 0 }),
    now: () => clock.now(),
    schedule: clock.schedule,
    cancel: (handle) => clock.cancel(handle as ReturnType<typeof setTimeout>),
    log: () => {},
  })
  return { dir: root, clock, groups, codexSent }
}

async function seedPaused(h: PauseHarness): Promise<string> {
  const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: '外援' })
  h.groups.setCodexGuard({ id, roundCap: 2 })
  h.codexSent.length = 0
  // 2 腿即暂停：owner→codex、codex→owner
  await h.groups.post({ id, from: 'session-lead', text: '派活', targets: ['codex-th1'], kind: 'agent' })
  await h.groups.post({ id, from: 'codex-th1', text: '回报', kind: 'agent' })
  return id
}

test('默认 TTL 是 30 分钟（1800000ms）；暂停落群 meta（pausedAt/reason/members）', async () => {
  assert.equal(CODEX_PAUSE_TTL_DEFAULT, 1_800_000)
  const h = pauseHarness(fakeClock())
  try {
    const id = await seedPaused(h)
    const group = readGroup(h.dir, id)!
    assert.equal(typeof group.codexPausedAt, 'number', '暂停时刻要落盘')
    assert.ok(String(group.codexPauseReason).includes('往返已暂停'), '暂停原因要落盘')
    assert.deepEqual(group.codexPausedMembers, ['codex-th1'])
    // 暂停中：再投被拦（文案带上限）
    const blocked = await h.groups.post({ id, from: 'session-lead', text: '再派', targets: ['codex-th1'], kind: 'agent' })
    assert.ok(blocked.failed?.some((row) => String(row.message).includes('连续 2 次')), '暂停中要拦投递')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('暂停 30 分钟自动恢复：清零计数 + 清 meta + 审计一条，之后照常投递', async () => {
  const h = pauseHarness(fakeClock())
  try {
    const id = await seedPaused(h)
    h.codexSent.length = 0
    h.clock.advance(CODEX_PAUSE_TTL_DEFAULT - 1)
    await settle()
    assert.equal(h.codexSent.length, 0, '未到点不许恢复')
    h.clock.advance(1)
    await settle()
    const group = readGroup(h.dir, id)!
    assert.equal(group.codexPausedAt, undefined, '到点清 meta')
    const resumed = h.groups.read({ id }).messages!.filter((entry) => entry.text.includes('暂停已自动恢复'))
    assert.equal(resumed.length, 1, '自动恢复只写一条审计')
    await h.groups.post({ id, from: 'session-lead', text: '继续', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 1, '恢复后照常投递（计数已清零）')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('pauseTtlMs=0：不自动恢复（暂停一直生效）', async () => {
  const h = pauseHarness(fakeClock())
  try {
    const id = await seedPaused(h)
    h.groups.setCodexGuard({ id, pauseTtlMs: 0 })
    h.clock.advance(86_400_000)
    await settle()
    assert.ok(readGroup(h.dir, id)!.codexPausedAt !== undefined, 'TTL=0 不许自动恢复')
    const blocked = await h.groups.post({ id, from: 'session-lead', text: '再派', targets: ['codex-th1'], kind: 'agent' })
    assert.ok(blocked.failed?.length === 1, '仍然拦投递')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('重启后按群 meta 恢复暂停（不丢暂停）；停机期间过期则自动恢复（不误停）', async () => {
  const clock = fakeClock()
  const first = pauseHarness(clock)
  let dir = first.dir
  try {
    const id = await seedPaused(first)
    // 模拟宿主重启：同目录、同假时钟，新建 groups 实例（内存闸为空）
    const second = pauseHarness(clock, dir)
    const paused = await second.groups.post({ id, from: 'session-lead', text: '重启后', targets: ['codex-th1'], kind: 'agent' })
    assert.ok(paused.failed?.some((row) => String(row.message).includes('连续 2 次')), '重启后不丢暂停')
    // 停机期间过了 TTL：再检一次应自动恢复，而不是继续停
    clock.advance(CODEX_PAUSE_TTL_DEFAULT)
    await settle()
    const resumed = await second.groups.post({ id, from: 'session-lead', text: '过期后', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(resumed.failed?.length ?? 0, 0, '过期暂停要自动恢复')
    assert.equal(readGroup(dir, id)!.codexPausedAt, undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── 7. 审计合并（60s 窗口一条 + 计数）─────────────────────────── */

function auditHarness() {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-204-audit-'))
  let clock = 1_700_000_000_000
  const groups = createGroups({ dir, deliver: async () => ({ ok: true }), now: () => clock, log: () => {} })
  return { dir, groups, tick: (ms: number) => { clock += ms } }
}

test('审计合并：同成员同原因 60s 内只写一条 system，计数字段累加；跨窗口新写一条并带合并数', async () => {
  const h = auditHarness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead' }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: '外援' })
    const count = (needle: string): number =>
      h.groups.read({ id }).messages!.filter((entry) => entry.kind === 'system' && entry.text.includes(needle)).length
    for (let i = 0; i < 3; i++) {
      h.groups.noteMemberDelivery({ id, sessionId: 'codex-th1', state: 'retrying', reason: '网络暂时不可用', text: '【Codex 投递·重试】第 ' + i + ' 次' })
    }
    assert.equal(count('【Codex 投递·重试】'), 1, '窗口内只写一条')
    // 终端状态：窗口内也只一条，但成员 deliverCount 累加
    h.groups.noteMemberDelivery({ id, sessionId: 'codex-th1', state: 'delivery-dead', reason: '线程不存在', text: '【Codex 投递·永久失败】停用' })
    h.groups.noteMemberDelivery({ id, sessionId: 'codex-th1', state: 'delivery-dead', reason: '线程不存在', text: '【Codex 投递·永久失败】停用' })
    assert.equal(count('【Codex 投递·永久失败】'), 1, '同原因窗口内不追加')
    const member = readGroup(h.dir, id)!.members.find((row) => row.sessionId === 'codex-th1')!
    assert.equal(member.deliverState, 'delivery-dead')
    assert.equal(member.deliverCount, 2, '计数字段要累加（看得出实际失败几次）')
    // 跨窗口：再写一条，附「上一个窗口同类失败 N 次已合并」
    h.tick(CODEX_DELIVERY_AUDIT_WINDOW_MS)
    h.groups.noteMemberDelivery({ id, sessionId: 'codex-th1', state: 'delivery-dead', reason: '线程不存在', text: '【Codex 投递·永久失败】停用' })
    const entries = h.groups.read({ id }).messages!.filter((entry) => entry.text.includes('【Codex 投递·永久失败】'))
    assert.equal(entries.length, 2, '跨窗口才追加')
    assert.ok(entries[1]!.text.includes('上一个窗口同类失败 2 次已合并'), entries[1]!.text)
    // 恢复：清状态 + 一条恢复记录（没有终端状态时不写）
    h.groups.noteMemberDelivery({ id, sessionId: 'codex-th1', state: 'recovered', reason: '桌面占用解除', text: '【Codex 投递·恢复】' })
    assert.equal(readGroup(h.dir, id)!.members.find((row) => row.sessionId === 'codex-th1')!.deliverState, undefined)
    assert.equal(count('【Codex 投递·恢复】'), 1)
    h.groups.noteMemberDelivery({ id, sessionId: 'codex-th1', state: 'recovered', reason: '桌面占用解除', text: '【Codex 投递·恢复】' })
    assert.equal(count('【Codex 投递·恢复】'), 1, '没终端状态时恢复不刷记录')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('guard 工具新增 pauseTtl/retryMax：范围校验 + 透传桥', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-204-guard-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const calls: Array<Record<string, unknown>> = []
    const bridge: CodexBridge = {
      inviteExternal: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      listThreads: async () => [],
      setCodexGuard: async (input) => { calls.push(input as unknown as Record<string, unknown>); return { ok: true } },
    }
    const tool = buildGroupTools({ groups, guideBody: () => 'g', log: () => {}, codex: bridge })
      .find((row) => row.name === 'group_codex_guard') as { parameters: any; execute: (args: unknown) => Promise<string> }
    assert.equal(tool.parameters.properties.pauseTtlMs.minimum, 0)
    assert.equal(tool.parameters.properties.pauseTtlMs.maximum, 86400000)
    assert.equal(tool.parameters.properties.retryMax.minimum, 0)
    assert.equal(tool.parameters.properties.retryMax.maximum, 10)
    const ok = JSON.parse(await tool.execute({ groupId: 'g1', pauseTtlMs: 600_000, retryMax: 5 }))
    assert.equal(ok.ok, true)
    assert.deepEqual(calls[0], { groupId: 'g1', pauseTtlMs: 600_000, retryMax: 5 })
    const badTtl = JSON.parse(await tool.execute({ groupId: 'g1', pauseTtlMs: 86_400_001 }))
    assert.equal(badTtl.ok, false)
    assert.ok(String(badTtl.message).includes('pauseTtlMs'))
    const badRetry = JSON.parse(await tool.execute({ groupId: 'g1', retryMax: 11 }))
    assert.equal(badRetry.ok, false)
    assert.ok(String(badRetry.message).includes('retryMax'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('groups.setCodexGuard：pauseTtl/retry 落盘 + 审计；越界不写盘', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-204-guard-meta-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const id = groups.create({ name: '联调', me: 'session-lead' }).group!.id
    const r = groups.setCodexGuard({ id, pauseTtlMs: 600_000, retryMax: 2, retryBackoffMs: 2_000 })
    assert.equal(r.ok, true)
    assert.equal(r.pauseTtlMs, 600_000)
    assert.equal(r.retryMax, 2)
    assert.equal(readGroup(dir, id)?.codexPauseTtlMs, 600_000)
    assert.equal(readGroup(dir, id)?.codexRetryMax, 2)
    assert.ok(groups.read({ id }).messages!.some((entry) => entry.text.includes('暂停自动恢复')))
    assert.equal(CODEX_RETRY_MAX_DEFAULT, 3, '默认重试 3 次')
    const bad = groups.setCodexGuard({ id, retryMax: 99 })
    assert.equal(bad.ok, false)
    assert.equal(readGroup(dir, id)?.codexRetryMax, 2, '越界不写盘')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
