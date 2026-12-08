/**
 * codex-rename.test —— 外部成员改名「两边同步」＋ queue 一律按 threadId 递话（2026-12-08，200 拍板①）。
 *
 * 钉的是：
 * · thread/name/set 真被调（参数 threadId/name，去空白、截 40）；
 * · 成功线程名之后 member.label 同步落盘 + 写 system 记录；role 不动；
 * · 邀请时带 name = thread/start（或 resume）之后 name/set，两边一起设；
 * · name/set 失败 → 邀请整单失败、群里查无此人（不许「群里新名、线程旧名」的半同步）；
 * · 改名之后 queue 递话仍按 **threadId**（codex queue --thread <id>），不按名字——旧名失效不影响投递。
 * 全程假连接 + 假 spawn，不起进程、不连 Codex。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGroups } from '../src/groups/service.js'
import { CodexTransport } from '../src/codex/transport.js'
import { CodexService } from '../src/codex/service.js'
import { sendQueueMessage } from '../src/codex/queue.js'
import type { CodexConnectionLike } from '../src/codex/types.js'
import type { SpawnFn } from '../src/codex/connection.js'

function fakeConn(over: { startThreadId?: string; failRename?: string } = {}) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn = {
    request: async (method: string, params?: unknown) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      if (method === 'thread/start' && over.startThreadId !== undefined) return { thread: { id: over.startThreadId } }
      if (method === 'thread/name/set' && over.failRename !== undefined) throw new Error(over.failRename)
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

function setup(over: { startThreadId?: string; failRename?: string } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-rename-'))
  const codexSent: Array<{ sessionId: string; text: string }> = []
  const groups = createGroups({
    dir,
    deliver: async () => ({ ok: true }),
    deliverCodex: async (_gid, member, text) => { codexSent.push({ sessionId: member.sessionId, text }); return { ok: true, queued: true } },
    log: () => {},
  })
  const fc = fakeConn(over)
  const transport = new CodexTransport({ connection: fc.conn, log: () => {}, schedule: (fn, ms) => setTimeout(fn, ms), cancel: (h) => clearTimeout(h) })
  const service = new CodexService({ connection: fc.conn, transport, getGroups: () => groups, overflowDir: path.join(dir, 'overflow'), log: () => {} })
  const id = groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  return { dir, groups, transport, service, requests: fc.requests, codexSent, id, cleanup }
}

test('transport.renameThread：调 thread/name/set（threadId/name），去多余空白、截 40 字', async () => {
  const s = setup()
  try {
    const r = await s.transport.renameThread('th1', '  外部   甲  ')
    assert.equal(r.ok, true)
    const call = s.requests.find((row) => row.method === 'thread/name/set')!
    assert.ok(call, '必须调 thread/name/set')
    assert.deepEqual(call.params, { threadId: 'th1', name: '外部 甲' })
    await s.transport.renameThread('th1', 'x'.repeat(80))
    assert.equal(String(s.requests.filter((row) => row.method === 'thread/name/set').at(-1)!.params.name).length, 40, '名字截 40 字')
  } finally { s.cleanup() }
})

test('transport.renameThread：空名字不发请求，中文错（反向判据）', async () => {
  const s = setup()
  try {
    const r = await s.transport.renameThread('th1', '   ')
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('名字不能为空'))
    assert.equal(s.requests.filter((row) => row.method === 'thread/name/set').length, 0, '空名字不许发请求')
  } finally { s.cleanup() }
})

test('service.renameMember：thread/name/set + member.label 同步 + system 记录；role 不动', async () => {
  const s = setup()
  try {
    await s.service.inviteExternal({ groupId: s.id, threadId: 'th1', cwd: 'D:/proj', name: '旧名', role: '前端' })
    const before = s.groups.get(s.id)!.members.find((m) => m.sessionId === 'codex-th1')!
    assert.equal(before.label, '旧名')
    const r = await s.service.renameMember({ groupId: s.id, memberId: 'codex-th1', name: '新名甲' })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.ok(s.requests.some((row) => row.method === 'thread/name/set' && row.params.threadId === 'th1' && row.params.name === '新名甲'), '线程名要改')
    const after = s.groups.get(s.id)!.members.find((m) => m.sessionId === 'codex-th1')!
    assert.equal(after.label, '新名甲', '群里显示名要同步')
    assert.equal(after.role, '前端', '改名字不动身份备注')
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system' && m.text.includes('改名'))
    assert.ok(sys.some((m) => m.text.includes('新名甲') && m.text.includes('线程名已同步')), 'system 记录要写清线程名已同步')
  } finally { s.cleanup() }
})

test('service.renameMember：DSH 会话成员拒绝改名（中文错，不留痕）', async () => {
  const s = setup()
  try {
    const r = await s.service.renameMember({ groupId: s.id, memberId: 'session-a', name: '乱改' })
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('只有外部 Codex 成员支持改名'))
    assert.equal(s.groups.get(s.id)!.members.find((m) => m.sessionId === 'session-a')!.label, undefined)
  } finally { s.cleanup() }
})

test('邀请带 name：thread/start 之后 name/set，成员 label = name（两边一起设）', async () => {
  const s = setup({ startThreadId: 'th-new' })
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', name: '外援甲' })
    assert.equal(r.ok, true, JSON.stringify(r))
    const order = s.requests.filter((row) => row.method === 'thread/start' || row.method === 'thread/name/set').map((row) => row.method)
    assert.deepEqual(order, ['thread/start', 'thread/name/set'], '先建线程再改名')
    assert.deepEqual(s.requests.find((row) => row.method === 'thread/name/set')!.params, { threadId: 'th-new', name: '外援甲' })
    assert.equal(s.groups.get(s.id)!.members.find((m) => m.sessionId === 'codex-th-new')!.label, '外援甲')
  } finally { s.cleanup() }
})

test('邀请带 name 但 name/set 失败：整单失败、群里查无此人（不许半同步）', async () => {
  const s = setup({ startThreadId: 'th-new', failRename: 'name/set rejected' })
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', name: '外援甲' })
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('改 Codex 线程名失败'))
    assert.equal(s.groups.get(s.id)!.members.some((m) => m.kind === 'codex'), false, '改名失败不该把成员拉进去')
  } finally { s.cleanup() }
})

test('改名后 queue 递话仍按 threadId：spawn 收到 queue --thread <id>（名字失效不影响投递）', async () => {
  const s = setup()
  try {
    // queue 模式接入（桌面持锁旧线程只递话）
    await s.service.inviteExternal({ groupId: s.id, threadId: 'th-q', cwd: 'D:/proj', mode: 'queue', name: '旧名' })
    const calls: Array<{ exe: string; args: string[] }> = []
    const fakeSpawn = ((exe: string, args: string[]) => {
      calls.push({ exe, args })
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void }
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      queueMicrotask(() => { child.stdout.emit('data', Buffer.from('Queued message q-1\n')); child.emit('exit', 0) })
      return child
    }) as unknown as SpawnFn
    // 用真 transport + 真 queue CLI 参数拼装（spawn 假件）
    const transport = new CodexTransport({
      connection: fakeConn().conn,
      log: () => {},
      schedule: () => 0 as unknown as ReturnType<typeof setTimeout>,
      cancel: () => {},
      sendQueue: (threadId, text) => sendQueueMessage('codex.exe', threadId, text, fakeSpawn),
    })
    transport.registerThread('th-q', 'D:/proj', 'queue')
    const renamed = await transport.renameThread('th-q', '新名乙')
    assert.equal(renamed.ok, true)
    transport.deliver('g1|codex-th-q', 'th-q', '第一句')
    await transport.flush('g1|codex-th-q')
    assert.equal(calls.length, 1, 'queue 消息应当只递一条')
    assert.deepEqual(calls[0]!.args, ['queue', '--thread', 'th-q', '--message', '第一句'], 'queue 一律按 threadId，名字不参与')
  } finally { s.cleanup() }
})
