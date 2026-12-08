/**
 * codex-member-200.test —— 外部成员「退群留线程」＋「加人选择器滤归档」＋改名工具形状（2026-12-08，200 拍板③⑤）。
 *
 * 钉的是：
 * · 移出群对 kind=codex 成员只删群成员关系：不发「本群不再可用」到线程、不 archive/delete、
 *   写一条「线程保留」的 system 记录；其余成员照旧收到离开通知；
 * · 加人选择器：宿主 summary.state==='archived'（主口径）与 archived:true（次口径）都滤掉；
 *   thread/list 请求带 archived:false，且返回行里 archived:true 的再滤一次（双保险）；
 * · group_remove 认 codex 成员短号；group_codex_rename 参数原样转桥、旧桥报中文错；
 *   桥缺失时五个 codex 工具都不注册（核心 14 个 group_* 不动）。
 * 假连接 / 假 spawn / 假响应，不起进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGroups, shortId, type GroupMember } from '../src/groups/service.js'
import { groupsHandlers, GROUPS_SESSIONS_ROUTE, visibleSessions } from '../src/groups/routes.js'
import { buildGroupTools, type CodexBridge } from '../src/groups/tools.js'
import { CodexTransport } from '../src/codex/transport.js'
import type { CodexConnectionLike } from '../src/codex/types.js'

function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-200-'))
  const codexSent: Array<{ sessionId: string; text: string }> = []
  const sent: Array<{ sessionId: string; text: string }> = []
  const groups = createGroups({
    dir,
    deliver: async (sessionId, text) => { sent.push({ sessionId, text }); return { ok: true } },
    deliverCodex: async (_gid, member, text) => { codexSent.push({ sessionId: member.sessionId, text }); return { ok: true, queued: true } },
    log: () => {},
  })
  const id = groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  return { dir, groups, sent, codexSent, id, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function fakeConn(rows: Array<Record<string, unknown>>) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn = {
    request: async (method: string, params?: unknown) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      if (method === 'thread/list') return { data: rows }
      return {}
    },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: () => {},
    connected: true,
    stop: () => {},
  } as unknown as CodexConnectionLike
  return { conn, requests }
}

/* ── ③ 移出群：只删成员关系，线程保留 ───────────────────────────── */

test('移出外部成员：成员没了、线程没被 archive/delete、system 记录写「线程保留」、不往线程塞通知', async () => {
  const h = harness()
  try {
    await h.groups.inviteCodex({ id: h.id, threadId: 'th1', cwd: 'D:/proj', label: '外援甲' })
    h.codexSent.length = 0
    const removed = await h.groups.remove({ id: h.id, sessionId: 'codex-th1' })
    assert.equal(removed.ok, true)
    assert.equal(h.groups.get(h.id)!.members.some((m) => m.sessionId === 'codex-th1'), false, '成员关系要删掉')
    assert.equal(h.codexSent.length, 0, '不该往被移出的 codex 线程塞「本群不再可用」')
    const sys = h.groups.read({ id: h.id }).messages!.filter((m) => m.kind === 'system')
    assert.ok(sys.some((m) => m.text.includes('外援甲') && m.text.includes('线程保留') && m.text.includes('未归档未删除')))
    // 其余成员照旧收到离开通知（DSH 侧行为不变）
    assert.ok(h.sent.some((row) => row.sessionId === 'session-lead'), '剩下的人要收到离开通知')
  } finally { h.cleanup() }
})

test('移出外部成员不触发任何线程删除/归档请求（反向判据：拆的是成员关系）', async () => {
  const h = harness()
  const fc = fakeConn([{ id: 'th1', name: '外援甲' }])
  try {
    await h.groups.inviteCodex({ id: h.id, threadId: 'th1', cwd: 'D:/proj', label: '外援甲' })
    await h.groups.remove({ id: h.id, sessionId: 'codex-th1' })
    assert.equal(fc.requests.filter((row) => /thread\/(delete|archive)/.test(row.method)).length, 0, '移出群不许删/归档线程')
  } finally { h.cleanup() }
})

/* ── ⑤ 归档过滤：会话与线程 ───────────────────────────────────── */

test('visibleSessions：state=archived 与 archived:true 都滤掉，正常会话留着（宿主 summary 形状）', () => {
  const rows = [
    { id: 'a', state: 'idle' },
    { id: 'old', state: 'archived' },
    { id: 'x', archived: true },
    { id: 'b', state: 'running' },
  ]
  assert.deepEqual(visibleSessions(rows).map((row) => row.id), ['a', 'b'])
})

test('GET /groups/sessions：已归档会话不出现在加人选择器（走真路由处理函数）', async () => {
  const h = harness()
  try {
    const rows = [
      { id: 'session-a', title: '在用', state: 'idle' },
      { id: 'session-old', title: '归档了', state: 'archived' },
      { id: 'session-x', title: '次口径归档', archived: true },
    ]
    const handlers = groupsHandlers({ groups: h.groups, listSessions: async () => rows, log: () => {} })
    const handler = handlers.find((row) => row.path === GROUPS_SESSIONS_ROUTE)!
    assert.ok(handler, '要有 /groups/sessions 路由（夹具自检）')
    let body = ''
    const response = {
      writeHead: () => undefined,
      end: (chunk: string) => { body = String(chunk) },
    } as unknown as ServerResponse
    const request = { headers: { host: '127.0.0.1:5000' }, method: 'GET', url: GROUPS_SESSIONS_ROUTE } as unknown as IncomingMessage
    await handler.handler(request, response)
    const parsed = JSON.parse(body) as { ok: boolean; sessions: Array<{ id: string }> }
    assert.equal(parsed.ok, true)
    assert.deepEqual(parsed.sessions.map((row) => row.id), ['session-a'], '归档会话（两种口径）都要滤掉')
  } finally { h.cleanup() }
})

test('thread/list：请求带 archived:false；返回行里 archived:true 的再滤一次；名字优先取 name（改名后可见）', async () => {
  const fc = fakeConn([
    { id: 'th1', name: '新名字', preview: '旧预览', cwd: 'D:/p' },
    { id: 'th2', title: '标题', updatedAt: '2026-12-08T00:00:00Z' },
    { id: 'th-dead', name: '归档线程', archived: true },
  ])
  const transport = new CodexTransport({ connection: fc.conn, log: () => {}, schedule: (fn) => setTimeout(fn, 0), cancel: (h) => clearTimeout(h) })
  const threads = await transport.listThreads(10)
  const call = fc.requests.find((row) => row.method === 'thread/list')!
  assert.equal(call.params.archived, false, 'thread/list 要显式 archived:false')
  assert.equal(call.params.limit, 10)
  assert.deepEqual(threads.map((row) => row.id), ['th1', 'th2'], '归档线程不许出现在选择器里')
  assert.equal(threads[0]!.title, '新名字', '改名后的 name 优先于 preview')
})

/* ── 工具层：group_remove 认 codex id；group_codex_rename 形状 ───────── */

function stubBridge() {
  const calls: Array<{ fn: string; args: unknown }> = []
  const bridge: CodexBridge = {
    inviteExternal: async (input) => { calls.push({ fn: 'inviteExternal', args: input }); return { ok: true } },
    interrupt: async (groupId, memberId) => { calls.push({ fn: 'interrupt', args: { groupId, memberId } }); return { ok: true } },
    listThreads: async () => [],
    renameMember: async (input) => { calls.push({ fn: 'renameMember', args: input }); return { ok: true, threadId: 'th1', name: input.name } },
  }
  return { bridge, calls }
}

test('group_remove：用 codex 成员短号也能移出（面板右键走同一个 sessionId 口径）', async () => {
  const h = harness()
  try {
    await h.groups.inviteCodex({ id: h.id, threadId: 'th1', cwd: 'D:/proj', label: '外援甲' })
    const { bridge } = stubBridge()
    const tools = buildGroupTools({ groups: h.groups, guideBody: () => 'g', log: () => {}, codex: bridge })
    const tool = tools.find((row) => row.name === 'group_remove') as { execute: (args: unknown) => Promise<string> }
    const out = JSON.parse(await tool.execute({ groupId: h.id, sessionId: shortId('codex-th1') }))
    assert.equal(out.ok, true)
    assert.equal(h.groups.get(h.id)!.members.some((m) => m.kind === 'codex'), false)
  } finally { h.cleanup() }
})

test('group_codex_rename：groupId/memberId/name 原样转桥；老桥（无改名口）中文错', async () => {
  const h = harness()
  try {
    const { bridge, calls } = stubBridge()
    const tools = buildGroupTools({ groups: h.groups, guideBody: () => 'g', log: () => {}, codex: bridge })
    const tool = tools.find((row) => row.name === 'group_codex_rename') as {
      parameters: { required?: string[] }
      execute: (args: unknown) => Promise<string>
    }
    assert.ok(tool, '要有 group_codex_rename')
    assert.deepEqual(tool.parameters.required, ['groupId', 'memberId', 'name'])
    const out = JSON.parse(await tool.execute({ groupId: 'g1', memberId: 'codex-th1', name: '新名' }))
    assert.equal(out.ok, true)
    assert.deepEqual(calls.find((row) => row.fn === 'renameMember')!.args, { groupId: 'g1', memberId: 'codex-th1', name: '新名' })
    const old: CodexBridge = { inviteExternal: bridge.inviteExternal, interrupt: bridge.interrupt, listThreads: bridge.listThreads }
    const oldTools = buildGroupTools({ groups: h.groups, guideBody: () => 'g', log: () => {}, codex: old })
    const oldTool = oldTools.find((row) => row.name === 'group_codex_rename') as { execute: (args: unknown) => Promise<string> }
    const bad = JSON.parse(await oldTool.execute({ groupId: 'g1', memberId: 'codex-th1', name: 'x' }))
    assert.equal(bad.ok, false)
    assert.ok(String(bad.message).includes('改名口'))
  } finally { h.cleanup() }
})

test('桥缺失：五个 codex 工具一个都不注册（核心 14 个 group_* 不动）', () => {
  const h = harness()
  try {
    const tools = buildGroupTools({ groups: h.groups, guideBody: () => 'g', log: () => {} })
    const names = new Set(tools.map((row) => row.name))
    for (const name of ['group_invite_codex', 'group_interrupt', 'group_codex_threads', 'group_codex_items', 'group_codex_rename']) {
      assert.equal(names.has(name), false, name + ' 桥缺失时不该注册')
    }
    assert.equal(tools.length, 14, '核心 14 个 group_* 一个不少')
  } finally { h.cleanup() }
})
