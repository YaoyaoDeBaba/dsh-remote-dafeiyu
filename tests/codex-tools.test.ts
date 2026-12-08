/**
 * codex-tools.test —— 外部成员工具形状（2026-12-08，199，修正③）。
 *
 * 钉的是：group_interrupt **无 confirm 参数门槛**（手机远程够不到确认面），直达 bridge.interrupt；
 * group_invite_codex / group_codex_threads 参数原样转给桥；桥缺失时四个 codex 工具不注册（可选扩展）。
 * 空壳桥只记录调用，不起进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGroups } from '../src/groups/service.js'
import { buildGroupTools, type CodexBridge } from '../src/groups/tools.js'

function stubBridge() {
  const calls: Array<{ fn: string; args: unknown }> = []
  const bridge: CodexBridge = {
    inviteExternal: async (input) => { calls.push({ fn: 'inviteExternal', args: input }); return { ok: true, sessionId: 'codex-th1', threadId: 'th1' } },
    interrupt: async (groupId, memberId) => { calls.push({ fn: 'interrupt', args: { groupId, memberId } }); return { ok: true, interrupted: true, terminated: [] } },
    listThreads: async (limit) => { calls.push({ fn: 'listThreads', args: limit }); return [{ id: 'th1', title: 't' }] },
    listThreadItems: async (threadId, limit) => { calls.push({ fn: 'listThreadItems', args: { threadId, limit } }); return { items: [{ item: { type: 'agentMessage', text: '账目' } }], nextCursor: 'c1' } },
  }
  return { bridge, calls }
}

function makeTools(withBridge = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-tools-'))
  const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
  const { bridge, calls } = stubBridge()
  const tools = buildGroupTools({ groups, guideBody: () => 'guide', log: () => {}, ...(withBridge ? { codex: bridge } : {}) })
  const byName = (name: string) => tools.find((t) => t.name === name) as { parameters: { properties: Record<string, unknown>; required?: string[] }; execute: (args: unknown, exec?: unknown) => Promise<string> } | undefined
  return { dir, byName, calls }
}

test('group_interrupt：参数里**没有 confirm**，required 只有 groupId/memberId（修正③）', () => {
  const { dir, byName } = makeTools()
  try {
    const tool = byName('group_interrupt')!
    assert.ok(tool, '要有 group_interrupt')
    assert.equal(tool.parameters.properties.confirm, undefined, '不许有 confirm 门槛')
    assert.deepEqual(tool.parameters.required, ['groupId', 'memberId'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_interrupt：execute 直达 bridge.interrupt，传 confirm 也不设门槛', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    const tool = byName('group_interrupt')!
    const out = JSON.parse(await tool.execute({ groupId: 'g1', memberId: 'codex-th1', confirm: false }))
    assert.equal(out.ok, true)
    assert.equal(out.interrupted, true)
    assert.deepEqual(calls.find((c) => c.fn === 'interrupt')!.args, { groupId: 'g1', memberId: 'codex-th1' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_invite_codex：cwd/threadId/label/role 原样转给桥', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    const tool = byName('group_invite_codex')!
    assert.deepEqual(tool.parameters.required, ['groupId', 'cwd'])
    const out = JSON.parse(await tool.execute({ groupId: 'g1', cwd: 'D:/proj', threadId: 'th1', label: '外援', role: '前端' }))
    assert.equal(out.ok, true)
    assert.deepEqual(calls.find((c) => c.fn === 'inviteExternal')!.args, { groupId: 'g1', cwd: 'D:/proj', threadId: 'th1', label: '外援', role: '前端' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_invite_codex：不给 threadId 时桥收到无 threadId（新建线程）', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    await byName('group_invite_codex')!.execute({ groupId: 'g1', cwd: 'D:/proj' })
    const args = calls.find((c) => c.fn === 'inviteExternal')!.args as Record<string, unknown>
    assert.equal(args.threadId, undefined)
    assert.equal(args.cwd, 'D:/proj')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_codex_threads：limit 转给桥，返回线程列表', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    const out = JSON.parse(await byName('group_codex_threads')!.execute({ limit: 10 }))
    assert.equal(out.ok, true)
    assert.equal(calls.find((c) => c.fn === 'listThreads')!.args, 10)
    assert.deepEqual(out.threads, [{ id: 'th1', title: 't' }])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('桥缺失：codex 四个工具不注册（核心 14 个不动，不静默靠状态快照与面板路由的中文错）', async () => {
  // 199 定：codex 是可选扩展，桥接不上就**不出现**在工具表里——注册了却只会中文报错，
  // 等于把"域没起来"变成模型每轮都要试一次的死路；groups-guardrails 仍钉着"没有 codex 时
  // 恰好 14 个 group_*"，两条判据是同一件事的两面。域没起来这件事由状态快照 codex 段
  // 与 groups 域四条 codex 面板路由（回"Codex 接入域没起来"）负责说话，不靠工具空转。
  const { dir, byName } = makeTools(false)
  try {
    for (const name of ['group_invite_codex', 'group_interrupt', 'group_codex_threads', 'group_codex_items']) {
      assert.equal(byName(name), undefined, name + ' 桥缺失时不该注册')
    }
    assert.ok(byName('groups_guide'), '核心群工具照旧在')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ── mode 参数 + 看账工具（2026-12-08 用户拍板 4/5）──────────────────── */

test('group_invite_codex：mode 枚举 live/queue，缺省不传给桥（工作流 C 默认 live）', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    const tool = byName('group_invite_codex')!
    assert.deepEqual((tool.parameters.properties.mode as { enum: string[] }).enum, ['live', 'queue'])
    await tool.execute({ groupId: 'g1', cwd: 'D:/proj' })
    const args = calls.find((c) => c.fn === 'inviteExternal')!.args as Record<string, unknown>
    assert.equal(args.mode, undefined, '缺省 live：不加 mode 键（桥/老判据形状不变）')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_invite_codex：mode=queue 原样转给桥；非法 mode 中文错', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    await byName('group_invite_codex')!.execute({ groupId: 'g1', cwd: 'D:/proj', threadId: 'th-q', mode: 'queue' })
    const args = calls.find((c) => c.fn === 'inviteExternal')!.args as Record<string, unknown>
    assert.equal(args.mode, 'queue')
    assert.equal(args.threadId, 'th-q')
    const bad = JSON.parse(await byName('group_invite_codex')!.execute({ groupId: 'g1', cwd: 'D:/proj', mode: 'yolo' }))
    assert.equal(bad.ok, false)
    assert.ok(String(bad.message).includes('mode 只认 live/queue'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_codex_items：threadId/limit 转给桥，items/nextCursor 原样返回（queue 事后看账）', async () => {
  const { dir, byName, calls } = makeTools()
  try {
    const out = JSON.parse(await byName('group_codex_items')!.execute({ threadId: 'th-q', limit: 5 }))
    assert.equal(out.ok, true)
    assert.deepEqual(calls.find((c) => c.fn === 'listThreadItems')!.args, { threadId: 'th-q', limit: 5 })
    assert.equal(out.items[0].item.text, '账目')
    assert.equal(out.nextCursor, 'c1')
    const noThread = JSON.parse(await byName('group_codex_items')!.execute({}))
    assert.equal(noThread.ok, false, '缺 threadId 要报错')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_codex_items：老桥没有 listThreadItems 时中文错，不静默', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-tools-oldbridge-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const { bridge } = stubBridge()
    const oldBridge: CodexBridge = { inviteExternal: bridge.inviteExternal, interrupt: bridge.interrupt, listThreads: bridge.listThreads }
    const tools = buildGroupTools({ groups, guideBody: () => 'guide', log: () => {}, codex: oldBridge })
    const tool = tools.find((t) => t.name === 'group_codex_items') as { execute: (args: unknown) => Promise<string> }
    const out = JSON.parse(await tool.execute({ threadId: 'th1' }))
    assert.equal(out.ok, false)
    assert.ok(String(out.message).includes('看账口'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
