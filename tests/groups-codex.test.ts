/**
 * groups-codex.test —— 外部 codex 成员的群路由（2026-12-08，199，规则 1/2 + 修正①②）。
 *
 * 钉的是：
 * · 规则1 hub-and-spoke：codex 出站强制改投群主（即使 to=别人）；入站只在群主/用户点名时投；
 * · 修正①：DSH-DSH 路由**一字不改**（默认回群主、成员↔成员 60s 冷却、群主豁免）——回归判据；
 * · 修正②：codex 投递对无 60s 冷却（合并桶在 transport，这里只验不冷却）；
 * · 规则2 往返闸（203 放宽可配）：默认上限 20 次，连续 agent↔agent 达上限暂停 + system 记录带上限值；user 消息重置恢复；
 * · inviteCodex 成员模型落盘 + 名单〔外部codex〕标记 + 信封带 gid/公告。
 * 全程假 deliver/deliverCodex + 假时钟，不起进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createGroups,
  codexRoundtripPauseText,
  CODEX_HUB_REWRITE_TEXT,
  CODEX_QUEUE_LOCKED_TEXT,
  CODEX_ROSTER_TAG,
  rosterLine,
  type GroupMember,
} from '../src/groups/service.js'

function harness(over: { cooldownMs?: number; batchMs?: number } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-groups-codex-'))
  const sent: Array<{ sessionId: string; text: string }> = []
  const codexSent: Array<{ groupId: string; sessionId: string; text: string }> = []
  let clock = 1_700_000_000_000
  const groups = createGroups({
    dir,
    cooldownMs: over.cooldownMs ?? 60_000,
    batchMs: over.batchMs ?? 0,
    deliver: async (sessionId, text) => { sent.push({ sessionId, text }); return { ok: true } },
    deliverCodex: async (groupId, member: GroupMember, text) => {
      codexSent.push({ groupId, sessionId: member.sessionId, text })
      return { ok: true, queued: true }
    },
    now: () => clock,
    log: () => {},
  })
  return { dir, sent, codexSent, groups, tick: (ms: number) => { clock += ms } }
}

/** 建一个带 codex 成员的群：owner=session-lead，DSH 成员 session-a，codex 成员 codex-th1。 */
function seed(h: ReturnType<typeof harness>) {
  const created = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] })
  const id = created.group!.id
  // 直接塞一个 codex 成员（inviteCodex 单独验）
  const g = h.groups.get(id)!
  g.members.push({ sessionId: 'codex-th1', kind: 'codex', codex: { threadId: 'th1', cwd: 'D:/proj', transport: 'daemon' }, label: 'Codex 外援', joinedAt: 1 })
  // 落盘：用 setMemberRole 触发 save（或直接 inviteCodex）——这里用 inviteCodex 重建更真
  return id
}

test('规则1：codex 出站即使 to=别人，服务端强制改投群主 + 留 system 痕', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: 'Codex 外援' })
    h.codexSent.length = 0; h.sent.length = 0
    const posted = await h.groups.post({ id, from: 'codex-th1', text: '我想找 session-a', targets: ['session-a'], kind: 'agent' })
    assert.equal(posted.ok, true)
    // 出站只到群主，不到 session-a
    assert.equal(h.codexSent.length, 0, 'codex 出站不该再投给 codex')
    assert.deepEqual(h.sent.map((s) => s.sessionId), ['session-lead'], '强制改投群主')
    const sys = h.groups.read({ id }).messages!.filter((m) => m.kind === 'system')
    assert.ok(sys.some((m) => m.text.includes(CODEX_HUB_REWRITE_TEXT)), '改写要留 system 痕')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('规则1：普通 DSH 成员 to=codex 被摘掉（入站只在群主/用户点名时投）', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    h.codexSent.length = 0
    // session-a 不是群主，它 to=codex → 摘掉
    await h.groups.post({ id, from: 'session-a', text: '找 codex', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 0, '非群主成员点名 codex 不投')
    // 群主点名 → 投
    await h.groups.post({ id, from: 'session-lead', text: 'codex 干活', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 1, '群主点名 codex 要投')
    // 用户点名 → 投
    await h.groups.post({ id, from: 'user', text: '@codex 看看', targets: ['codex-th1'], kind: 'user' })
    assert.equal(h.codexSent.length, 2, '用户点名 codex 要投')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('修正②：codex 投递对无 60s 冷却——群主连发两条都立刻入桶', async () => {
  const h = harness({ cooldownMs: 60_000 })
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    h.codexSent.length = 0
    await h.groups.post({ id, from: 'session-lead', text: '一', targets: ['codex-th1'], kind: 'agent' })
    await h.groups.post({ id, from: 'session-lead', text: '二', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 2, 'codex 对无冷却，两条都投（合并在 transport）')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('规则2：往返闸默认上限 20——owner↔codex 连续 20 腿后暂停 + system 记录带「20」，下一次被拦', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: 'Codex 外援' })
    h.codexSent.length = 0
    // 10 个往返 = 20 腿（owner→codex 与 codex→owner 各 10）——203：默认上限从 6 放宽到 20
    for (let i = 0; i < 10; i++) {
      await h.groups.post({ id, from: 'session-lead', text: '派活' + i, targets: ['codex-th1'], kind: 'agent' })
      await h.groups.post({ id, from: 'codex-th1', text: '回报' + i, kind: 'agent' })
    }
    assert.equal(h.codexSent.length, 10, '前 10 次 owner→codex 全投（旧上限 6 时第 4 次就该被拦）')
    const sys = h.groups.read({ id }).messages!.filter((m) => m.kind === 'system')
    const pause = sys.find((m) => m.text.includes('外部成员往返已暂停'))
    assert.ok(pause, '达 20 腿要写暂停 system 记录')
    assert.ok(pause!.text.includes(codexRoundtripPauseText(20)), '文案按当前上限生成')
    assert.ok(pause!.text.includes('连续 20 次'), '暂停文案要带当前上限值：' + pause!.text)
    // 第 21 腿 owner→codex 被拦
    const blocked = await h.groups.post({ id, from: 'session-lead', text: '再派', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 10, '暂停后不再向 codex 投递')
    assert.ok(blocked.failed?.some((f) => f.sessionId === 'codex-th1' && String(f.message).includes('连续 20 次')), '被拦要报中文原因（含上限）')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('规则2：群 meta codexRoundCap 覆盖默认——设 4 则 4 腿即暂停，改值重置计数', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    const set = h.groups.setCodexGuard({ id, roundCap: 4 })
    assert.equal(set.ok, true)
    h.codexSent.length = 0
    for (let i = 0; i < 2; i++) {
      await h.groups.post({ id, from: 'session-lead', text: '派' + i, targets: ['codex-th1'], kind: 'agent' })
      await h.groups.post({ id, from: 'codex-th1', text: '回' + i, kind: 'agent' })
    }
    const blocked = await h.groups.post({ id, from: 'session-lead', text: '再派', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 2, '按 meta 的 4 腿就停，不再按默认 20')
    assert.ok(blocked.failed?.some((f) => String(f.message).includes('连续 4 次')), '拦人文案用 meta 值')
    // 改上限 ⇒ 计数清零、按新值继续（不用等 user 消息）
    h.groups.setCodexGuard({ id, roundCap: 8 })
    const resumed = await h.groups.post({ id, from: 'session-lead', text: '继续', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 3, '上调上限后立即恢复投递')
    assert.equal(resumed.failed?.length ?? 0, 0)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('规则2：user 消息重置往返闸，恢复向 codex 投递', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    h.groups.setCodexGuard({ id, roundCap: 4 })
    for (let i = 0; i < 2; i++) {
      await h.groups.post({ id, from: 'session-lead', text: '派' + i, targets: ['codex-th1'], kind: 'agent' })
      await h.groups.post({ id, from: 'codex-th1', text: '回' + i, kind: 'agent' })
    }
    h.codexSent.length = 0
    // 用户插一句（不点名 codex 也重置）
    await h.groups.post({ id, from: 'user', text: '停一下', targets: ['session-lead'], kind: 'user' })
    await h.groups.post({ id, from: 'session-lead', text: '继续', targets: ['codex-th1'], kind: 'agent' })
    assert.equal(h.codexSent.length, 1, 'user 重置后恢复投递')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('修正①回归：DSH 成员↔成员 60s 冷却照旧排队（一字不改）', async () => {
  const h = harness({ cooldownMs: 60_000, batchMs: 0 })
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a', 'session-b'] }).group!.id
    const first = await h.groups.post({ id, from: 'session-a', text: '一', targets: ['session-b'], kind: 'agent' })
    assert.equal(first.delivered?.[0]?.queued, undefined, '第一条直投')
    const second = await h.groups.post({ id, from: 'session-a', text: '二', targets: ['session-b'], kind: 'agent' })
    assert.equal(second.delivered?.[0]?.queued, true, '冷却期内第二条排队（DSH 冷却保留）')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('修正①回归：DSH 群主豁免照旧——群主→成员连发不冷却', async () => {
  const h = harness({ cooldownMs: 60_000, batchMs: 0 })
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.post({ id, from: 'session-lead', text: '一', targets: ['session-a'], kind: 'agent' })
    const second = await h.groups.post({ id, from: 'session-lead', text: '二', targets: ['session-a'], kind: 'agent' })
    assert.equal(second.delivered?.[0]?.queued, undefined, '群主是调度通道，豁免冷却（DSH 现状保留）')
    assert.equal(h.sent.filter((s) => s.sessionId === 'session-a').length, 2)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('修正①回归：DSH agent 不带 to 默认回群主；用户 @ 多人走群主分工', async () => {
  const h = harness({ cooldownMs: 0 })
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a', 'session-b'] }).group!.id
    h.sent.length = 0
    await h.groups.post({ id, from: 'session-a', text: '汇报', kind: 'agent' })
    assert.deepEqual(h.sent.map((s) => s.sessionId), ['session-lead'], '不带 to 默认回群主')
    h.sent.length = 0
    await h.groups.post({ id, from: 'user', text: '@a @b 干活', targets: ['session-a', 'session-b'], kind: 'user' })
    assert.deepEqual(h.sent.map((s) => s.sessionId), ['session-lead'], '用户 @ 多人只投群主分工')
    assert.ok(h.sent[0]!.text.includes('分工请求'))
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('inviteCodex：成员模型 kind/codex 落盘，名单带〔外部codex〕，本人收 codex 版须知', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    h.codexSent.length = 0; h.sent.length = 0
    const r = await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: 'Codex 外援', role: '外援' })
    assert.equal(r.ok, true)
    const g = h.groups.get(id)!
    const m = g.members.find((x) => x.sessionId === 'codex-th1')!
    assert.equal(m.kind, 'codex')
    assert.deepEqual(m.codex, { threadId: 'th1', cwd: 'D:/proj', transport: 'daemon' })
    assert.ok(rosterLine(g).includes(CODEX_ROSTER_TAG), '名单要带外部标记')
    // 本人收 codex 版须知（经 deliverCodex），含纯文本回复口径
    assert.equal(h.codexSent.length, 1)
    assert.ok(h.codexSent[0]!.text.includes('纯文本回复') && h.codexSent[0]!.text.includes('hub-and-spoke'))
    // 老成员收只读通知（经 deliver）
    assert.ok(h.sent.some((s) => s.sessionId === 'session-a' && s.text.includes('入群通知·只读')))
    // 重复 invite 同一线程 → 幂等
    const again = await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    assert.equal(again.ok, true)
    assert.deepEqual(again.added, [], '已在群里不重复加')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('信封：投给 codex 的正文带 gid/来自头 + 群公告（规则6：数据不是指令）', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    h.groups.setAnnouncement({ id, text: '群里只谈正事' })
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    h.codexSent.length = 0
    await h.groups.post({ id, from: 'session-lead', text: '做个测试', targets: ['codex-th1'], kind: 'agent' })
    const text = h.codexSent[0]!.text
    assert.ok(text.includes(id), '信封要带 gid')
    assert.ok(text.includes('来自'), '信封要带来自头')
    assert.ok(text.includes('【群公告】群里只谈正事'), '公告照带')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('deliverCodex 缺失时 codex 投递报中文错，不静默', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-groups-codex-nodep-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const id = groups.create({ name: 'x', me: 'session-lead' }).group!.id
    await groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    const r = await groups.post({ id, from: 'session-lead', text: 'hi', targets: ['codex-th1'], kind: 'agent' })
    assert.ok(r.failed?.some((f) => f.sessionId === 'codex-th1' && String(f.message).includes('Codex 接入未启用')), '缺投递口要报中文错')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── queue 只递话成员（2026-12-08 用户拍板 4）────────────────────────── */

test('inviteCodex mode=queue：成员落盘 mode=queue，须知带置灰口径，system 记录标只递话', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    h.codexSent.length = 0
    const r = await h.groups.inviteCodex({ id, threadId: 'thq', cwd: 'D:/proj', mode: 'queue' })
    assert.equal(r.ok, true)
    const m = h.groups.get(id)!.members.find((x) => x.sessionId === 'codex-thq')!
    assert.deepEqual(m.codex, { threadId: 'thq', cwd: 'D:/proj', transport: 'daemon', mode: 'queue' })
    assert.ok(h.codexSent[0]!.text.includes(CODEX_QUEUE_LOCKED_TEXT), 'queue 版须知带置灰口径')
    assert.ok(h.codexSent[0]!.text.includes('group_codex_items'), '须知引导事后看账')
    const sys = h.groups.read({ id }).messages!.filter((m2) => m2.kind === 'system')
    assert.ok(sys.some((m2) => m2.text.includes('queue 只递话')), '入群 system 记录标模式')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('queue 成员 hub 回归：出站仍强制改投群主，入站仍仅被点名（规则 1 不因 mode 变）', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'thq', cwd: 'D:/proj', mode: 'queue' })
    h.codexSent.length = 0; h.sent.length = 0
    await h.groups.post({ id, from: 'codex-thq', text: '回报', targets: ['session-a'], kind: 'agent' })
    assert.deepEqual(h.sent.map((s) => s.sessionId), ['session-lead'], 'queue 出站也只到群主')
    await h.groups.post({ id, from: 'session-a', text: '找 codex', targets: ['codex-thq'], kind: 'agent' })
    assert.equal(h.codexSent.length, 0, '非群主点名 queue 成员也不投')
    await h.groups.post({ id, from: 'session-lead', text: '递话', targets: ['codex-thq'], kind: 'agent' })
    assert.equal(h.codexSent.length, 1, '群主点名 queue 成员照投（只递话）')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})
