/**
 * codex-policy-205.test —— 外部 Codex 成员的策略（2026-12-09，205）。
 *
 * 用户 2026-12-09 11:2x 拍板（覆盖 199 的"写死 workspace-write + 不传 model"）：
 * · model 缺省 gpt-6.2-sol，收别名 sol / astra；effort 缺省 medium，start 与每 turn 都带；
 * · sandbox 缺省 danger-full-access（standing 授权：默认全开，除非要求限制）；**没有 confirm 闸**；
 *   限制档只在显式指定时生效，可写根仅 workspace-write 有意义；
 * · turn/start 每 turn 带 model + sandboxPolicy + approvalPolicy + effort —— 中途改策略**下一 turn 生效**；
 * · 所有实际变更写一条审计（old→new + 授权来源）。
 *
 * 全程假连接 + 假时钟，不起进程、不碰生产线程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createGroups } from '../src/groups/service.js'
import { buildGroupTools, GROUP_CODEX_APPROVAL_POLICIES, GROUP_CODEX_SANDBOX_MODES, type CodexBridge } from '../src/groups/tools.js'
import { CodexTransport } from '../src/codex/transport.js'
import { CodexService } from '../src/codex/service.js'
import { autoApproval, pathWithinAny } from '../src/codex/policy.js'
import { effectivePolicy, resolveCodexPolicy, sandboxPolicyPayload, validateWritableRoots, workspaceWriteConfig } from '../src/codex/config.js'
import {
  CODEX_APPROVAL_POLICIES,
  CODEX_FULL_ACCESS_AUTHORIZATION,
  CODEX_SANDBOX_MODES,
  DEFAULT_CODEX_EFFORT,
  DEFAULT_CODEX_MODEL,
  type CodexConnectionLike,
} from '../src/codex/types.js'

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

type Models = Array<{ id: string; model: string; displayName?: string }>
const MODELS: Models = [
  { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: '6.2 Sol' },
  { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: '6.2 Astra' },
]

function fakeConn(over: { models?: Models; failModelList?: string; startThreadId?: string } = {}) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn: CodexConnectionLike = {
    request: async (method, params) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      if (method === 'model/list') {
        if (over.failModelList !== undefined) throw new Error(over.failModelList)
        return { data: over.models ?? MODELS }
      }
      if (method === 'thread/start') return { thread: { id: over.startThreadId ?? 'th-new' } }
      return {}
    },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: () => {},
    connected: true,
    stop: () => {},
  }
  return { conn, requests, of: (method: string) => requests.filter((row) => row.method === method) }
}

function setup(over: { models?: Models; failModelList?: string; startThreadId?: string } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-policy-205-'))
  const clock = fakeClock()
  const groups = createGroups({
    dir,
    deliver: async () => ({ ok: true }),
    deliverCodex: async () => ({ ok: true, queued: true }),
    log: () => {},
  })
  const fc = fakeConn(over)
  const transport = new CodexTransport({
    connection: fc.conn,
    schedule: clock.schedule,
    cancel: clock.cancel,
    log: () => {},
  })
  const service = new CodexService({ connection: fc.conn, transport, getGroups: () => groups, overflowDir: path.join(dir, 'overflow'), log: () => {} })
  const id = groups.create({ name: '策略群', me: 'session-lead', members: ['session-a'] }).group!.id
  return { dir, clock, groups, service, transport, fc, id }
}

/** 投递一条并推完合批窗口（turn/start 落地）。 */
async function deliverOnce(s: ReturnType<typeof setup>, memberSessionId: string, text: string): Promise<void> {
  const member = s.groups.get(s.id)!.members.find((row) => row.sessionId === memberSessionId)!
  const r = await s.service.deliver(s.id, member, text)
  assert.equal(r.ok, true)
  s.clock.advance(400)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
}

/* ── 1. 默认值与别名（纯函数）────────────────────────────── */

test('默认值（用户 2026-12-09 拍板）：model=gpt-6.2-sol · effort=medium · sandbox=danger-full-access · approval=never', () => {
  const policy = resolveCodexPolicy({})
  assert.equal(policy.model, DEFAULT_CODEX_MODEL)
  assert.equal(policy.model, 'gpt-6.2-sol')
  assert.equal(policy.effort, 'medium')
  assert.equal(policy.sandbox, 'danger-full-access')
  assert.equal(policy.approvalPolicy, 'never')
  assert.equal(DEFAULT_CODEX_EFFORT, 'medium')
  const effective = effectivePolicy(undefined)
  assert.equal(effective.model, 'gpt-6.2-sol')
  assert.equal(effective.sandbox, 'danger-full-access')
  assert.deepEqual(effective.writableRoots, [])
})

test('别名：sol / astra（大小写不敏感）→ 全名；全名原样', () => {
  assert.equal(resolveCodexPolicy({ model: 'sol' }).model, 'gpt-6.2-sol')
  assert.equal(resolveCodexPolicy({ model: 'ASTRA' }).model, 'gpt-6.2-astra')
  assert.equal(resolveCodexPolicy({ model: ' gpt-6.2-astra ' }).model, 'gpt-6.2-astra')
})

test('216：别名 astra63 / astra-6.3 / 6.3（大小写不敏感）→ gpt-6.3-astra；astra 仍是 6.2，不被改写', () => {
  assert.equal(resolveCodexPolicy({ model: 'astra63' }).model, 'gpt-6.3-astra')
  assert.equal(resolveCodexPolicy({ model: 'Astra63' }).model, 'gpt-6.3-astra', '大小写不敏感')
  assert.equal(resolveCodexPolicy({ model: 'astra-6.3' }).model, 'gpt-6.3-astra')
  assert.equal(resolveCodexPolicy({ model: '6.3' }).model, 'gpt-6.3-astra')
  assert.equal(resolveCodexPolicy({ model: ' gpt-6.3-astra ' }).model, 'gpt-6.3-astra', '全名原样')
  assert.equal(resolveCodexPolicy({ model: 'astra' }).model, 'gpt-6.2-astra', '老别名不变（历史成员记录不受影响）')
  assert.equal(resolveCodexPolicy({}).model, DEFAULT_CODEX_MODEL, '缺省仍是 6.2-sol')
})

test('216：邀请 Astra 6.3——model/list 已列出就照拉；没列出则照拉但回执带警告（用户点名要 6.3）', async () => {
  const with63 = setup({ models: [...MODELS, { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: '6.3 Astra' }], startThreadId: 'th-63' })
  try {
    const r = await with63.service.inviteExternal({ groupId: with63.id, cwd: 'D:/proj', model: 'astra63' })
    assert.equal(r.ok, true)
    assert.equal(r.policy?.model, 'gpt-6.3-astra')
    assert.equal(with63.fc.of('thread/start')[0]!.params.model, 'gpt-6.3-astra')
    assert.equal(r.message, undefined, '列表里有 6.3 就不该有警告')
  } finally { rmSync(with63.dir, { recursive: true, force: true }) }
  const pending = setup({ startThreadId: 'th-63b' })
  try {
    const r = await pending.service.inviteExternal({ groupId: pending.id, cwd: 'D:/proj', model: 'astra63' })
    assert.equal(r.ok, true, '没列出也照拉（rollout 期间）')
    assert.ok(String(r.message ?? '').includes('gpt-6.3-astra'), '回执要写明 6.3 没进列表：' + String(r.message ?? ''))
    assert.ok(String(r.message ?? '').includes('rollout'))
    assert.equal(pending.fc.of('thread/start')[0]!.params.model, 'gpt-6.3-astra')
  } finally { rmSync(pending.dir, { recursive: true, force: true }) }
})

test('216：group_agent_policy 改 astra63 → 成员落盘 gpt-6.3-astra（没列出也照改并带警告）', async () => {
  const s = setup({ startThreadId: 'th-p63' })
  try {
    const inv = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', model: 'sol' })
    assert.equal(inv.ok, true)
    const changed = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-p63', model: 'astra63' })
    assert.equal(changed.ok, true)
    assert.equal(changed.policy?.model, 'gpt-6.3-astra')
    assert.ok(String(changed.message ?? '').includes('gpt-6.3-astra'))
    const member = s.groups.get(s.id)!.members.find((row) => row.sessionId === 'codex-th-p63')!
    assert.equal(member.codex?.model, 'gpt-6.3-astra')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('枚举 parity：groups 的镜像常量与 codex 域一字不差（groups 不 import codex 域）', () => {
  assert.deepEqual([...GROUP_CODEX_SANDBOX_MODES], [...CODEX_SANDBOX_MODES])
  assert.deepEqual([...GROUP_CODEX_APPROVAL_POLICIES], [...CODEX_APPROVAL_POLICIES])
})

/* ── 2. 邀请：model/list 校验 + 别名 + 策略落盘 ───────────── */

test('邀请：别名 sol → gpt-6.2-sol，thread/start 带 model+effort+sandbox+approval，成员落盘策略', async () => {
  const s = setup({ startThreadId: 'th-sol' })
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', model: 'sol' })
    assert.equal(r.ok, true)
    assert.equal(r.policy?.model, 'gpt-6.2-sol')
    const starts = s.fc.of('thread/start')
    assert.equal(starts.length, 1)
    assert.equal(starts[0]!.params.model, 'gpt-6.2-sol')
    assert.equal(starts[0]!.params.effort, 'medium')
    assert.equal(starts[0]!.params.sandbox, 'danger-full-access')
    assert.equal(starts[0]!.params.approvalPolicy, 'never')
    assert.equal(starts[0]!.params.config, undefined, '全开不带 workspace-write 的 config 覆写')
    const member = s.groups.get(s.id)!.members.find((row) => row.sessionId === 'codex-th-sol')!
    assert.equal(member.codex?.model, 'gpt-6.2-sol')
    assert.equal(member.codex?.effort, 'medium')
    assert.equal(member.codex?.sandbox, 'danger-full-access')
    assert.equal(member.codex?.approvalPolicy, 'never')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('邀请：model 不在 model/list → 中文硬错并列出可用模型（成员不入群）', async () => {
  const s = setup()
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', model: 'gpt-9-nope' })
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('不在 Codex 可用列表'), String(r.message ?? ''))
    assert.ok(String(r.message).includes('gpt-6.2-sol') && String(r.message).includes('gpt-6.2-astra'), '要列可用模型：' + r.message)
    assert.equal(s.groups.get(s.id)!.members.filter((row) => row.kind === 'codex').length, 0)
    assert.equal(s.fc.of('thread/start').length, 0, '校验不过不许起线程')
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('邀请：model/list 拉不到（连接坏）→ 中文硬错，不静默放过', async () => {
  const s = setup({ failModelList: 'socket closed' })
  try {
    const r = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    assert.equal(r.ok, false)
    assert.ok(String(r.message).includes('校验模型失败'), String(r.message ?? ''))
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('邀请：显式 workspace-write + 可写根 → thread/start config 带 [cwd, root]；全开默认不需要 confirm', async () => {
  const s = setup()
  try {
    const r = await s.service.inviteExternal({
      groupId: s.id,
      cwd: 'D:/proj',
      sandbox: 'workspace-write',
      writableRoots: ['D:/work/other'],
    })
    assert.equal(r.ok, true)
    const params = s.fc.of('thread/start')[0]!.params
    assert.equal(params.sandbox, 'workspace-write')
    const config = params.config as { sandbox_workspace_write?: { writable_roots?: string[] } }
    assert.deepEqual(config.sandbox_workspace_write?.writable_roots, ['D:/proj', 'D:/work/other'])
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

/* ── 3. 每 turn 带策略 + 中途改下一 turn 生效 ──────────────── */

test('turn/start 每 turn 带 model+sandboxPolicy+approvalPolicy+effort（默认为全开）', async () => {
  const s = setup({ startThreadId: 'th-1' })
  try {
    const invited = await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    assert.equal(invited.ok, true)
    await deliverOnce(s, 'codex-th-1', '第一轮')
    const starts = s.fc.of('turn/start')
    assert.equal(starts.length, 1)
    assert.equal(starts[0]!.params.model, 'gpt-6.2-sol')
    assert.equal(starts[0]!.params.effort, 'medium')
    assert.equal(starts[0]!.params.approvalPolicy, 'never')
    assert.deepEqual(starts[0]!.params.sandboxPolicy, { type: 'dangerFullAccess' })
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('中途改策略：下一 turn 生效，已发出的 turn/start 参数不被改写', async () => {
  const s = setup({ startThreadId: 'th-2' })
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    await deliverOnce(s, 'codex-th-2', '旧策略')
    const before = s.fc.of('turn/start')[0]!.params
    const snapshot = JSON.stringify(before)
    const changed = await s.service.setPolicy({
      groupId: s.id,
      memberId: 'codex-th-2',
      model: 'astra',
      sandbox: 'read-only',
      effort: 'high',
    })
    assert.equal(changed.ok, true)
    assert.equal(changed.policy?.sandbox, 'read-only')
    assert.equal(changed.policy?.model, 'gpt-6.2-astra')
    assert.equal(changed.policy?.effort, 'high')
    assert.ok(String(changed.message).includes('下一 turn 生效'), String(changed.message ?? ''))
    await deliverOnce(s, 'codex-th-2', '新策略')
    const starts = s.fc.of('turn/start')
    assert.equal(starts.length, 2)
    assert.equal(JSON.stringify(before), snapshot, '已发出的 turn 参数不许被回改')
    assert.equal(starts[1]!.params.model, 'gpt-6.2-astra')
    assert.equal(starts[1]!.params.effort, 'high')
    assert.deepEqual(starts[1]!.params.sandboxPolicy, { type: 'readOnly' })
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('中途改到 workspace-write + 可写根：turn 的 sandboxPolicy.writableRoots 带 [cwd, root]', async () => {
  const s = setup({ startThreadId: 'th-3' })
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    const changed = await s.service.setPolicy({
      groupId: s.id,
      memberId: 'codex-th-3',
      sandbox: 'workspace-write',
      writableRoots: ['E:/cross-drive'],
    })
    assert.equal(changed.ok, true)
    await deliverOnce(s, 'codex-th-3', '跨盘写')
    const policy = s.fc.of('turn/start')[0]!.params.sandboxPolicy as { type: string; writableRoots?: string[] }
    assert.equal(policy.type, 'workspaceWrite')
    assert.deepEqual(policy.writableRoots, ['D:/proj', 'E:/cross-drive'])
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('sanboxPolicyPayload / workspaceWriteConfig：全开与只读不带可写根', () => {
  assert.deepEqual(sandboxPolicyPayload({ sandbox: 'danger-full-access', writableRoots: ['D:/x'] }, 'D:/proj'), { type: 'dangerFullAccess' })
  assert.deepEqual(sandboxPolicyPayload({ sandbox: 'read-only' }, 'D:/proj'), { type: 'readOnly' })
  assert.equal(workspaceWriteConfig('D:/proj', { sandbox: 'danger-full-access' }), undefined)
  assert.deepEqual(workspaceWriteConfig('D:/proj', { sandbox: 'workspace-write' }), { sandbox_workspace_write: { writable_roots: ['D:/proj'] } })
})

/* ── 4. 审计：默认全开无需 confirm；每次变更一条 old→new + 来源 ── */

test('策略变更审计：old→new + 授权来源（改全开写 standing 授权，改限制档写显式指定）', async () => {
  const s = setup({ startThreadId: 'th-4' })
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj', sandbox: 'workspace-write', model: 'sol' })
    const full = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-4', sandbox: 'danger-full-access' })
    assert.equal(full.ok, true, '改全开不需要 confirm')
    const back = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-4', sandbox: 'workspace-write' })
    assert.equal(back.ok, true)
    await new Promise((r) => setTimeout(r, 10))
    const audit = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system' && m.text.includes('策略变更'))
    assert.equal(audit.length, 2, '两次实际变更各一条审计')
    assert.ok(audit[0]!.text.includes('workspace-write→danger-full-access'), audit[0]!.text)
    assert.ok(audit[0]!.text.includes(CODEX_FULL_ACCESS_AUTHORIZATION), '改全开要留 standing 授权来源')
    assert.ok(audit[1]!.text.includes('danger-full-access→workspace-write'), audit[1]!.text)
    assert.ok(audit[1]!.text.includes('显式指定限制档'), audit[1]!.text)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('策略值没变：不写盘、不刷审计（重复调同一个数不该刷群记录）', async () => {
  const s = setup({ startThreadId: 'th-5' })
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    const again = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-5', model: 'gpt-6.2-sol', sandbox: 'danger-full-access' })
    assert.equal(again.ok, true)
    await new Promise((r) => setTimeout(r, 10))
    const audit = s.groups.read({ id: s.id }).messages!.filter((m) => m.kind === 'system' && m.text.includes('策略变更'))
    assert.equal(audit.length, 0)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

test('策略校验：非法 sandbox / 相对可写根 / 非法 model 都是中文硬错', async () => {
  const s = setup({ startThreadId: 'th-6' })
  try {
    await s.service.inviteExternal({ groupId: s.id, cwd: 'D:/proj' })
    const badSandbox = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-6', sandbox: 'yolo' as never })
    assert.equal(badSandbox.ok, false)
    assert.ok(String(badSandbox.message).includes('sandbox 只认'), String(badSandbox.message ?? ''))
    const badRoots = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-6', writableRoots: ['relative/dir'] })
    assert.equal(badRoots.ok, false)
    assert.ok(String(badRoots.message).includes('绝对路径'), String(badRoots.message ?? ''))
    const badModel = await s.service.setPolicy({ groupId: s.id, memberId: 'codex-th-6', model: 'gpt-9-nope' })
    assert.equal(badModel.ok, false)
    assert.ok(String(badModel.message).includes('不在 Codex 可用列表'), String(badModel.message ?? ''))
    assert.ok(validateWritableRoots(['D:/ok']).ok)
  } finally { rmSync(s.dir, { recursive: true, force: true }) }
})

/* ── 5. 审批边界：限制档时可写根也算界内 ─────────────────── */

test('审批边界：workspace-write + 可写根时，根内路径 allow、界外仍 deny', () => {
  const cwd = path.resolve('D:/proj')
  const roots = [path.resolve('E:/cross-drive')]
  assert.equal(pathWithinAny([cwd, ...roots], path.join(path.resolve('E:/cross-drive'), 'a.txt')), true)
  const inside = autoApproval('item/commandExecution/requestApproval', { command: 'ls', cwd: path.resolve('E:/cross-drive/x') }, cwd, roots)
  assert.equal(inside.allow, true)
  const outside = autoApproval('item/commandExecution/requestApproval', { command: 'rm', cwd: path.resolve('F:/evil') }, cwd, roots)
  assert.equal(outside.allow, false, '可写根之外仍要拒（反向判据）')
})

/* ── 6. 工具层：group_codex_policy 形状 + 转参；邀请工具策略参数 ── */

function stubBridge() {
  const calls: Array<{ fn: string; args: unknown }> = []
  const bridge: CodexBridge = {
    inviteExternal: async (input) => {
      calls.push({ fn: 'inviteExternal', args: input })
      return { ok: true, sessionId: 'codex-th1', threadId: 'th1', policy: effectivePolicy(undefined) }
    },
    setPolicy: async (input) => {
      calls.push({ fn: 'setPolicy', args: input })
      return { ok: true, threadId: 'th1', policy: effectivePolicy(undefined) }
    },
    interrupt: async () => ({ ok: true }),
    listThreads: async () => [],
  }
  return { bridge, calls }
}

function toolsSetup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-policy-tools-'))
  const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
  const { bridge, calls } = stubBridge()
  const tools = buildGroupTools({ groups, guideBody: () => 'guide', log: () => {}, codex: bridge })
  const byName = (name: string) => tools.find((tool) => tool.name === name) as
    | { parameters: { properties: Record<string, unknown>; required?: string[] }; execute: (args: unknown) => Promise<string> }
    | undefined
  return { dir, byName, calls }
}

test('group_codex_policy：没有 confirm 参数（默认即全开，闸无意义）；枚举收协议值', () => {
  const { dir, byName } = toolsSetup()
  try {
    const tool = byName('group_codex_policy')!
    assert.ok(tool, '要有 group_codex_policy')
    assert.equal(tool.parameters.properties.confirm, undefined, '不许有 confirm 门槛')
    assert.deepEqual(tool.parameters.required, ['groupId', 'memberId'])
    assert.deepEqual((tool.parameters.properties.sandbox as { enum: string[] }).enum, [...CODEX_SANDBOX_MODES])
    assert.deepEqual((tool.parameters.properties.approvalPolicy as { enum: string[] }).enum, [...CODEX_APPROVAL_POLICIES])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_codex_policy：参数原样转桥；非法枚举/空参数中文错', async () => {
  const { dir, byName, calls } = toolsSetup()
  try {
    const out = JSON.parse(await byName('group_codex_policy')!.execute({
      groupId: 'g1',
      memberId: 'codex-th1',
      model: 'astra',
      effort: 'high',
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      writableRoots: ['D:/work/other'],
    }))
    assert.equal(out.ok, true)
    assert.deepEqual(calls.find((row) => row.fn === 'setPolicy')!.args, {
      groupId: 'g1',
      memberId: 'codex-th1',
      model: 'astra',
      effort: 'high',
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      writableRoots: ['D:/work/other'],
    })
    const badSandbox = JSON.parse(await byName('group_codex_policy')!.execute({ groupId: 'g1', memberId: 'codex-th1', sandbox: 'yolo' }))
    assert.equal(badSandbox.ok, false)
    assert.ok(String(badSandbox.message).includes('sandbox 只认'))
    const empty = JSON.parse(await byName('group_codex_policy')!.execute({ groupId: 'g1', memberId: 'codex-th1' }))
    assert.equal(empty.ok, false)
    assert.ok(String(empty.message).includes('至少给一个'))
    // 空数组 = 清空可写根，要原样转出去（不是"没给"）
    await byName('group_codex_policy')!.execute({ groupId: 'g1', memberId: 'codex-th1', writableRoots: [] })
    const last = calls.filter((row) => row.fn === 'setPolicy').pop()!.args as Record<string, unknown>
    assert.deepEqual(last.writableRoots, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('group_invite_codex：策略参数原样转桥；非法 sandbox 中文错', async () => {
  const { dir, byName, calls } = toolsSetup()
  try {
    const tool = byName('group_invite_codex')!
    await tool.execute({
      groupId: 'g1',
      cwd: 'D:/proj',
      model: 'astra',
      effort: 'high',
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
      writableRoots: ['E:/cross-drive'],
    })
    const args = calls.find((row) => row.fn === 'inviteExternal')!.args as Record<string, unknown>
    assert.equal(args.model, 'astra')
    assert.equal(args.effort, 'high')
    assert.equal(args.sandbox, 'workspace-write')
    assert.deepEqual(args.writableRoots, ['E:/cross-drive'])
    const bad = JSON.parse(await tool.execute({ groupId: 'g1', cwd: 'D:/proj', sandbox: 'yolo' }))
    assert.equal(bad.ok, false)
    assert.ok(String(bad.message).includes('sandbox 只认'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
/* ── 7. 面板/路由源码级 parity（面板是 client bundle，Node 测不到像素）── */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string): string => readFileSync(path.join(repoRoot, rel), 'utf8')
const panel = read('src/client/groups-panel.ts')
/** 徽标的 model/sandbox 短名逻辑 206 起在 ext-agents.badgeOf（面板只调它）。 */
const extAgents = read('src/client/ext-agents.ts')
const routes = read('src/groups/routes.ts')

test('面板策略控件：模型/档位/沙箱/可写根四件套 + 改策略小窗 + 徽标显示 model·sandbox', () => {
  for (const role of ['group-codex-model', 'group-codex-effort', 'group-codex-sandbox', 'group-codex-roots']) {
    assert.ok(panel.includes("'" + role + "'"), '邀请表单缺少 ' + role)
  }
  assert.ok(panel.includes('改策略（模型/沙箱/可写根）…'), '右键要有改策略入口')
  assert.ok(panel.includes('group-codex-policy-box'), '改策略小窗')
  assert.ok(extAgents.includes('shortModel(member?.codex?.model'), '徽标要显示当前 model（ext-agents.badgeOf）')
  assert.ok(extAgents.includes('sandboxShort(member?.codex?.sandbox'), '徽标要显示当前 sandbox（ext-agents.badgeOf）')
  assert.ok(panel.includes('badgeOf(member)'), '面板徽标从 badgeOf 出（205 的显示口径不变）')
  assert.ok(panel.includes('默认 gpt-6.2-sol'), '面板空值即后端缺省 6.2sol')
  assert.ok(panel.includes('默认全开'), '面板空值即后端缺省全开')
})

test('策略路由 parity：面板 = routes.ts；invite 透传 model/sandbox/可写根', () => {
  const panelModels = /CODEX_MODELS_ROUTE = '([^']+)'/.exec(panel)?.[1]
  const serverModels = /GROUPS_CODEX_MODELS_ROUTE = '([^']+)'/.exec(routes)?.[1]
  assert.ok(panelModels !== undefined && serverModels !== undefined, '两边都要定义模型路由（夹具自检）')
  assert.equal(panelModels, serverModels, '模型路由漂了')
  const panelPolicy = /CODEX_POLICY_ROUTE = '([^']+)'/.exec(panel)?.[1]
  const serverPolicy = /GROUPS_CODEX_POLICY_ROUTE = '([^']+)'/.exec(routes)?.[1]
  assert.ok(panelPolicy !== undefined && serverPolicy !== undefined, '两边都要定义策略路由（夹具自检）')
  assert.equal(panelPolicy, serverPolicy, '策略路由漂了')
  assert.ok(routes.includes("body.sandbox === 'danger-full-access'"), 'invite/策略路由透传 sandbox')
  assert.ok(routes.includes('body.writableRoots'), '邀请/策略路由透传可写根')
  assert.ok(panel.includes('writableRoots: roots'), '小窗保存要带可写根')
})
