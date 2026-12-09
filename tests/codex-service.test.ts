/**
 * codex-service.test —— 观测聚合进群 + 审批审计留痕（2026-12-08，199，规则5 + 修正③）。
 *
 * 钉的是：agentMessage 全文**代投群主**（kind=agent，走 hub 改写）；commandExecution 摘要
 * 截断 2000 + 溢出落盘 + 只入 system 记录不唤醒；turn/completed 回合摘要；审批自动决策
 * **每次写 system 审计记录**（界内 allow / 越界 deny）。真群 + 假连接，不起进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGroups } from '../src/groups/service.js'
import { CodexTransport } from '../src/codex/transport.js'
import { CodexService } from '../src/codex/service.js'
import type { CodexConnectionLike } from '../src/codex/types.js'
import { CODEX_OUTPUT_LIMIT, CODEX_QUEUE_LOCKED_TEXT } from '../src/codex/types.js'

function fakeConn(over: { startThreadId?: string; failResume?: string } = {}) {
  let reqHandler: (method: string, params: Record<string, unknown>) => unknown = () => ({})
  let connHandler: (state: 'connected' | 'disconnected' | 'reconnecting', detail?: string) => void = () => {}
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn = {
    request: async (method: string, params?: unknown) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      if (method === 'thread/start' && over.startThreadId !== undefined) return { thread: { id: over.startThreadId } }
      if (method === 'thread/resume' && over.failResume !== undefined) throw new Error(over.failResume)
      return {}
    },
    notify: () => {},
    setRequestHandler: (h: typeof reqHandler) => { reqHandler = h },
    setNotificationHandler: () => {},
    setConnectionHandler: (h: typeof connHandler) => { connHandler = h },
    connected: true,
    stop: () => {},
  } as unknown as CodexConnectionLike & { setConnectionHandler: (h: typeof connHandler) => void }
  return { conn, requests, fireApproval: (method: string, params: Record<string, unknown>) => reqHandler(method, params), fireConn: (s: 'connected' | 'disconnected' | 'reconnecting', d?: string) => connHandler(s, d) }
}

function setup(over: { startThreadId?: string; failResume?: string } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-svc-'))
  const overflowDir = path.join(dir, 'overflow')
  const sent: Array<{ sessionId: string; text: string }> = []
  const codexSent: Array<{ sessionId: string; text: string }> = []
  const groups = createGroups({
    dir,
    deliver: async (sessionId, text) => { sent.push({ sessionId, text }); return { ok: true } },
    deliverCodex: async (_gid, member, text) => { codexSent.push({ sessionId: member.sessionId, text }); return { ok: true, queued: true } },
    log: () => {},
  })
  const fc = fakeConn(over)
  const transport = new CodexTransport({ connection: fc.conn, log: () => {}, schedule: (fn, ms) => setTimeout(fn, ms), cancel: (h) => clearTimeout(h) })
  const service = new CodexService({ connection: fc.conn, transport, getGroups: () => groups, overflowDir, log: () => {} })
  const id = groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  return { dir, overflowDir, sent, codexSent, groups, service, transport, fc, id }
}

test('规则5：agentMessage 全文代投群主（kind=agent → hub 改投 owner）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    s.sent.length = 0
    s.service.onItem('th1', { type: 'agentMessage', text: '这是 codex 的完整回复' })
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(s.sent.some((x) => x.sessionId === 'session-lead' && x.text.includes('这是 codex 的完整回复')), 'agentMessage 全文要投给群主')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('规则5：commandExecution 摘要只入 system 记录（不唤醒群主），超 2000 字溢出落盘（201 起是 item 档口径）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    // 201 降噪后默认 turn 档正常命令不进群；这条判据钉的是 item 档（切回去的旧全量口径）
    assert.equal(s.groups.setCodexObserve({ id: s.id, level: 'item' }).ok, true)
    s.sent.length = 0
    const long = 'z'.repeat(CODEX_OUTPUT_LIMIT + 300)
    s.service.onItem('th1', { type: 'commandExecution', id: 'cmd1', command: 'cat big', exitCode: 0, aggregatedOutput: long, status: 'completed' })
    await new Promise((r) => setTimeout(r, 10))
    // 不唤醒群主（观测只入记录）
    assert.equal(s.sent.filter((x) => x.sessionId === 'session-lead').length, 0, '命令观测不该唤醒群主')
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system' && m.text.includes('Codex 观测·命令'))
    assert.equal(sys.length, 1)
    assert.ok(sys[0]!.text.includes('cat big') && sys[0]!.text.includes('退出码：0'))
    // 溢出落盘
    const { readdirSync } = await import('node:fs')
    const overflowFiles = readdirSync(path.join(s.overflowDir, s.id))
    assert.equal(overflowFiles.length, 1, '溢出全文要落一个文件')
    const content = readFileSync(path.join(s.overflowDir, s.id, overflowFiles[0]!), 'utf8')
    assert.equal(content, long, '落盘的是全文')
    assert.ok(sys[0]!.text.includes(overflowFiles[0]!), '摘要要带落盘文件名')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('规则5：fileChange 文件列表 + turn/completed 回合摘要都入 system 记录', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    s.service.onItem('th1', { type: 'fileChange', changes: [{ path: 'a.ts', kind: 'update' }] })
    s.service.onTurnCompleted('th1', { status: 'completed', durationMs: 2000, items: [{ type: 'agentMessage' }] })
    await new Promise((r) => setTimeout(r, 10))
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system')
    assert.ok(sys.some((m) => m.text.includes('Codex 观测·文件') && m.text.includes('a.ts')))
    assert.ok(sys.some((m) => m.text.includes('Codex 观测·回合') && m.text.includes('completed') && m.text.includes('2.0s')))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('修正③：审批界内自动 accept + 写 system 审计记录', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    const resp = s.fc.fireApproval('item/commandExecution/requestApproval', { threadId: 'th1', command: 'ls', cwd: 'D:/proj/src' }) as { decision: string }
    assert.equal(resp.decision, 'accept')
    await new Promise((r) => setTimeout(r, 10))
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system' && m.text.includes('审批自动决策'))
    assert.ok(sys.some((m) => m.text.includes('允许')), '界内决策要留「允许」审计痕')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('修正③：审批越界自动 decline + 写 system 审计记录（反向判据）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    const resp = s.fc.fireApproval('item/commandExecution/requestApproval', { threadId: 'th1', command: 'rm', cwd: 'D:/elsewhere' }) as { decision: string }
    assert.equal(resp.decision, 'decline')
    await new Promise((r) => setTimeout(r, 10))
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system' && m.text.includes('审批自动决策'))
    assert.ok(sys.some((m) => m.text.includes('拒绝')), '越界决策要留「拒绝」审计痕')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('修正③：连接断开/恢复写 system 记录（消息保留不丢的告知）', async () => {
  const s = setup()
  try {
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    s.fc.fireConn('disconnected', '桌面关闭')
    s.fc.fireConn('connected')
    await new Promise((r) => setTimeout(r, 10))
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system')
    assert.ok(sys.some((m) => m.text.includes('连接断开') && m.text.includes('不丢弃')))
    assert.ok(sys.some((m) => m.text.includes('连接已恢复')))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

/* ── 工作流 C + queue 只递话（2026-12-08 用户拍板 4/5）────────────────── */

test('工作流 C：不给 threadId 默认群派新线程——thread/start 带 cwd＋策略（205：缺省全开/medium/sol），成员缺省 live', async () => {
  const s = setup({ startThreadId: 'th-new' })
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    assert.equal(r.ok, true)
    assert.equal(r.threadId, 'th-new')
    assert.equal(r.mode, 'live')
    const starts = s.fc.requests.filter((x) => x.method === 'thread/start')
    assert.equal(starts.length, 1)
    assert.equal(starts[0]!.params.cwd, 'D:/proj')
    assert.equal(starts[0]!.params.approvalPolicy, 'never', '预声明 approvalPolicy=never')
    // 205（用户 2026-12-09 拍板）：默认全开，不再写死 workspace-write
    assert.equal(starts[0]!.params.sandbox, 'danger-full-access', '缺省 sandbox=danger-full-access（standing 授权）')
    assert.equal(starts[0]!.params.model, 'gpt-6.2-sol', '缺省 model=gpt-6.2-sol')
    assert.equal(starts[0]!.params.effort, 'medium', '缺省 effort=medium')
    assert.equal(s.fc.requests.filter((x) => x.method === 'thread/resume').length, 0, '新建线程不走 resume')
    const m = s.groups.get(s.id)!.members.find((x) => x.sessionId === 'codex-th-new')!
    assert.deepEqual(m.codex, {
      threadId: 'th-new',
      cwd: 'D:/proj',
      transport: 'daemon',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
    }, 'live 缺省不落 mode；策略按缺省解析后落盘（205）')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('queue 邀请：不 resume（桌面持锁），成员落 mode=queue，本人须知带只递话口径', async () => {
  const s = setup()
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', threadId: 'th-q', mode: 'queue' })
    assert.equal(r.ok, true)
    assert.equal(r.mode, 'queue')
    assert.equal(s.fc.requests.filter((x) => x.method === 'thread/resume').length, 0, 'queue 不许 resume（会撞 active writer）')
    const m = s.groups.get(s.id)!.members.find((x) => x.sessionId === 'codex-th-q')!
    assert.equal(m.codex?.mode, 'queue')
    assert.ok(s.codexSent.some((x) => x.text.includes('只递话') && x.text.includes(CODEX_QUEUE_LOCKED_TEXT)), 'queue 版入群须知要带置灰口径')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('queue 邀请不给 threadId → 中文错（新建线程请用默认 live）', async () => {
  const s = setup()
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', mode: 'queue' })
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('queue') && String(r.message).includes('live'))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('queue 叫停被拒：口径=桌面持有线程外部不可控，留 system 审计痕', async () => {
  const s = setup()
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', threadId: 'th-q', mode: 'queue' })
    const r = await s.service.interrupt(s.id, 'codex-th-q')
    assert.equal(r.ok, false)
    assert.equal(r.message, CODEX_QUEUE_LOCKED_TEXT)
    await new Promise((r2) => setTimeout(r2, 10))
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system')
    assert.ok(sys.some((m) => m.text.includes('叫停被拒') && m.text.includes(CODEX_QUEUE_LOCKED_TEXT)))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('queue 审批桥不适用：自动 decline＋审计带置灰口径（反向判据：界内 cwd 也不放行）', async () => {
  const s = setup()
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', threadId: 'th-q', mode: 'queue' })
    const resp = s.fc.fireApproval('item/commandExecution/requestApproval', { threadId: 'th-q', command: 'ls', cwd: 'D:/proj' }) as { decision: string }
    assert.equal(resp.decision, 'decline', 'queue 线程审批由桌面自管，外部桥一律拒')
    await new Promise((r2) => setTimeout(r2, 10))
    const sys = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system')
    assert.ok(sys.some((m) => m.text.includes(CODEX_QUEUE_LOCKED_TEXT)))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('live resume 撞 active writer：中文错引导 mode=queue / 新建线程（工作流 C）', async () => {
  const s = setup({ failResume: 'thread has an active writer' })
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', threadId: 'th-busy' })
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('active writer'))
    assert.ok(String(r.message).includes('mode=queue'), '要引导 queue 只递话')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('deliver 按 mode 分流：queue 成员提示只递话口径，live 成员走合并桶 steer/start 口径', async () => {
  const s = setup()
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', threadId: 'th-q', mode: 'queue' })
    await s.groups.inviteCodex({ id: s.id, threadId: 'th1', cwd: 'D:/proj' })
    const g = s.groups.get(s.id)!
    const qm = g.members.find((x) => x.sessionId === 'codex-th-q')!
    const lm = g.members.find((x) => x.sessionId === 'codex-th1')!
    const rq = await s.service.deliver(s.id, qm, '递话')
    assert.equal(rq.ok, true)
    assert.ok(String(rq.message).includes('queue 只递话'), 'queue 分流提示')
    const rl = await s.service.deliver(s.id, lm, '派活')
    assert.equal(rl.ok, true)
    assert.ok(!String(rl.message).includes('queue 只递话'), 'live 不走 queue 口径')
    assert.ok(String(rl.message).includes('合并桶'))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})
