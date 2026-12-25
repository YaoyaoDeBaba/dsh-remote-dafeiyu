/**
 * ext-agents-codebuddy-207.test —— 第四个外部 agent（CodeBuddy / codebuddy / cbc）全链（2026-12-10，207）。
 *
 * 钉的是：
 * · argv 形状：-p --output-format json --permission-mode bypassPermissions [--model] [--session-id]，stdin=任务正文；
 * · 末行 JSON 解析（type:result / is_error / session_id）；
 * · 失败分类新增 **unauthenticated** 档（永久）：命中即停重试 + delivery-dead + 一条审计带登录指引；
 *   老永久/暂时两档一字不动；qoder 的未登录也归这一档（对齐）；
 * · AgentInfo：agent='codebuddy'、models 来自 --help 支持列表、efforts=[]、defaultModel='default-model'，
 *   新增可选字段 auth（探针缓存；老 agent 不出这个字段 = 零回归）；
 * · 工具/路由：group_agents / group_invite_agent / group_agent_interrupt / group_agent_policy 的 agent 枚举加 codebuddy；
 * · 面板：拉人弹层四 tab（Codex / MiniMax / Qoder / CodeBuddy），auth='required' 显示「需登录」+ 登录指引且仍可点。
 *
 * 全程假件：零真实 codebuddy 调用（不 print、不 turn），进程只出现在假 spawn 里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  createGroups,
  EXTERNAL_AGENT_IDS,
  CODEBUDDY_ROSTER_TAG,
  externalAgentOf,
  externalRosterTag,
  type GroupMember,
} from '../src/groups/service.js'
import { buildGroupTools, type AgentBridge } from '../src/groups/tools.js'
import { groupsHandlers, GROUPS_AGENT_INVITE_ROUTE } from '../src/groups/routes.js'
import { CliAgentsService, type CliAgentServiceOptions } from '../src/cliagent/service.js'
import { CLI_AGENT_IDS, type CliAdapter, type CliKillTrace, type CliRunInput, type CliRunOutcome, type CliRunner } from '../src/cliagent/types.js'
import { ProcessCliRunner, classifyCliFailure, type SpawnLike } from '../src/cliagent/runner.js'
import { codebuddyAdapter, codebuddyInvocation, parseCodebuddyResult } from '../src/codebuddy/transport.js'
import { CODEBUDDY_DEFAULT_MODEL, CODEBUDDY_MODELS } from '../src/codebuddy/types.js'
import { minimaxAdapter } from '../src/minimax/transport.js'
import { qoderAdapter } from '../src/qoder/transport.js'

/* ── 1. argv / JSON 解析 ─────────────────────────────────────────── */

test('codebuddy argv：-p --output-format json --permission-mode bypassPermissions [--model] [--session-id]；stdin=正文', () => {
  const full = codebuddyInvocation({
    prompt: '干活',
    cwd: 'D:/proj',
    model: 'default-model',
    effort: '',
    sessionKey: 'cb-sess-1',
    timeoutSec: 600,
    maxSteps: 60,
  })
  assert.deepEqual(full.argv, [
    '-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions',
    '--model', 'default-model', '--session-id', 'cb-sess-1',
  ])
  assert.equal(full.input, '干活', '任务正文走 stdin，不进 argv（长文本/中文安全）')

  const fresh = codebuddyInvocation({ prompt: 'x', cwd: 'D:/p', model: '', effort: '', timeoutSec: 5, maxSteps: 60 })
  assert.deepEqual(fresh.argv, ['-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions'], '没给 model/sessionKey 就不带这两个旗标')
  assert.equal(fresh.argv.includes('--effort'), false, '207 不传 --effort')
})

test('codebuddy JSON 解析：末行 result 形状 / is_error 失败 / 非 JSON 返回 undefined', () => {
  const ok = parseCodebuddyResult('日志一行\n{"type":"result","subtype":"success","is_error":false,"result":"答案","session_id":"s-9","num_turns":2}\n')
  assert.equal(ok?.status, 'completed')
  assert.equal(ok?.output, '答案')
  assert.equal(ok?.sessionId, 's-9')

  const bad = parseCodebuddyResult('{"type":"result","subtype":"error_during_execution","is_error":true,"result":"模型拒绝","session_id":"s-10"}')
  assert.equal(bad?.status, 'failed')
  assert.equal(bad?.sessionId, 's-10')
  assert.ok(String(bad?.error).length > 0, '失败要带错误文本')

  assert.equal(parseCodebuddyResult('Authentication required. Please use /login command to sign in to your account'), undefined, '未登录只有纯文本，不是 JSON ⇒ 交给失败分类')
  assert.equal(parseCodebuddyResult(''), undefined)
  const withModel = parseCodebuddyResult('{"type":"result","result":"ok","model":"gpt-5.6-sol"}')
  assert.equal(withModel?.servedModel, 'gpt-5.6-sol')
})

/* ── 2. 失败分类：unauthenticated 新档 ───────────────────────────── */

test('失败分类：Authentication required ⇒ unauthenticated（永久 + 登录指引）；老两档不变', () => {
  const auth = classifyCliFailure('Authentication required. Please use /login command to sign in to your account', 0, '跑 codebuddy 后 /login')
  assert.equal(auth.kind, 'unauthenticated')
  assert.equal(auth.code, 'unauthenticated')
  assert.equal(auth.loginHint, '跑 codebuddy 后 /login')

  const qoder = classifyCliFailure('Error: not logged in. Run qoder login first.', 1)
  assert.equal(qoder.kind, 'unauthenticated', 'qoder 未登录也归这一档（对齐 207）')

  const missing = classifyCliFailure("'codebuddy' is not recognized as an internal or external command", 1)
  assert.equal(missing.kind, 'permanent')
  assert.equal(missing.code, 'cli-missing')

  const flaky = classifyCliFailure('Error: ECONNRESET', 1)
  assert.equal(flaky.kind, 'transient')
})

/* ── 3. runner：未登录不走 bad-json 重试 ─────────────────────────── */

class FakeChild extends EventEmitter {
  pid = 5150
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  written: string[] = []
  stdin = {
    write: (chunk: string): void => { this.written.push(String(chunk)) },
    end: (): void => {
      setImmediate(() => this.finish())
    },
  }
  out = ''
  err = ''
  code: number | null = 0
  private exited = false

  constructor(script: { out?: string; err?: string; code?: number | null }) {
    super()
    this.out = script.out ?? ''
    this.err = script.err ?? ''
    this.code = script.code === undefined ? 0 : script.code
    // probeAuth 走 exec()：不写 stdin，只能靠自动退出（真 CLI 也不需要 stdin 就会退出）
    setTimeout(() => this.finish(), 5)
  }

  private finish(): void {
    if (this.exited) return
    this.exited = true
    if (this.out !== '') this.stdout.emit('data', this.out)
    if (this.err !== '') this.stderr.emit('data', this.err)
    this.emit('exit', this.code)
  }
}

function runnerWith(exeDir: string, child: FakeChild): ProcessCliRunner {
  let made: FakeChild | undefined
  const spawnFn: SpawnLike = () => {
    made = child
    return child as never
  }
  const runner = new ProcessCliRunner({ spawnFn, platform: 'linux', env: { PATH: exeDir }, versionTimeoutMs: 1_000 })
  void made
  return runner
}

function fakeExe(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-cb-exe-'))
  writeFileSync(path.join(dir, 'codebuddy'), '')
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('runner：未登录文本（exit 0、无 JSON）⇒ unauthenticated，不再当 bad-json 重试', async () => {
  const exe = fakeExe()
  try {
    const child = new FakeChild({ out: 'Authentication required. Please use /login command to sign in to your account\n', code: 0 })
    const runner = runnerWith(exe.dir, child)
    const outcome = await runner.run(codebuddyAdapter, {
      prompt: '干活', cwd: exe.dir, model: 'default-model', effort: '', timeoutSec: 5, maxSteps: 60, timeoutMs: 20_000,
    })
    assert.equal(outcome.status, 'failed')
    assert.equal(outcome.failure?.kind, 'unauthenticated')
    assert.equal(outcome.failure?.code, 'unauthenticated')
    assert.ok(String(outcome.failure?.loginHint).includes('/login'), '永久失败要能告诉用户怎么登录')
    assert.equal(child.written.join(''), '干活', '任务正文确实写进了 stdin')
  } finally { exe.cleanup() }
})

test('runner：普通坏 JSON（非未登录）仍是 bad-json 暂时失败（老行为不变）', async () => {
  const exe = fakeExe()
  try {
    const runner = runnerWith(exe.dir, new FakeChild({ out: 'some progress line\n', code: 0 }))
    const outcome = await runner.run(codebuddyAdapter, {
      prompt: '干活', cwd: exe.dir, model: '', effort: '', timeoutSec: 5, maxSteps: 60, timeoutMs: 20_000,
    })
    assert.equal(outcome.failure?.kind, 'transient')
    assert.equal(outcome.failure?.code, 'bad-json')
  } finally { exe.cleanup() }
})

test('runner.probeAuth：未登录 ⇒ required；没探针的 adapter ⇒ unknown 且不起进程', async () => {
  const exe = fakeExe()
  try {
    const runner = runnerWith(exe.dir, new FakeChild({ out: 'Authentication required. Please use /login command to sign in\n', code: 0 }))
    assert.equal(await runner.probeAuth(codebuddyAdapter), 'required')
    const okRunner = runnerWith(exe.dir, new FakeChild({ out: '{"type":"result","result":"ok"}\n', code: 0 }))
    assert.equal(await okRunner.probeAuth(codebuddyAdapter), 'ok')
    let spawned = 0
    const quiet = new ProcessCliRunner({ spawnFn: (() => { spawned += 1; return new FakeChild({}) as never }) as SpawnLike, platform: 'linux', env: { PATH: exe.dir } })
    assert.equal(await quiet.probeAuth(qoderAdapter), 'unknown', 'qoder 没有 authProbeArgv ⇒ unknown')
    assert.equal(spawned, 0, '没有探针就一个进程都不许起')
  } finally { exe.cleanup() }
})

/* ── 4. service：AgentInfo.auth + 停重试 ─────────────────────────── */

class FakeRunner implements CliRunner {
  calls: Array<{ agent: string; input: CliRunInput }> = []
  probes = new Map<string, number>()
  authProbes = new Map<string, number>()
  killCalls: number[] = []
  auth: 'ok' | 'required' | 'unknown' = 'required'
  script: (adapter: CliAdapter, input: CliRunInput) => CliRunOutcome = () => ({ status: 'completed', ok: true, output: '', durationMs: 10 })

  async probe(adapter: CliAdapter) {
    this.probes.set(adapter.id, (this.probes.get(adapter.id) ?? 0) + 1)
    return { available: true, version: '2.190.0', exe: 'C:/bin/codebuddy.cmd' }
  }
  async probeAuth(): Promise<'ok' | 'required' | 'unknown'> {
    const key = 'codebuddy'
    this.authProbes.set(key, (this.authProbes.get(key) ?? 0) + 1)
    return this.auth
  }
  async run(adapter: CliAdapter, input: CliRunInput): Promise<CliRunOutcome> {
    this.calls.push({ agent: adapter.id, input })
    return this.script(adapter, input)
  }
  async killTree(pid: number): Promise<CliKillTrace> {
    this.killCalls.push(pid)
    return { signal: 'SIGKILL', action: 'taskkill /PID ' + pid + '/T /F', wallMs: 1 }
  }
}

function harness(over: { adapters?: CliAdapter[]; auth?: 'ok' | 'required' | 'unknown' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-ext-207-'))
  const runner = new FakeRunner()
  if (over.auth !== undefined) runner.auth = over.auth
  const timers: Array<{ fn: () => void; ms: number }> = []
  let service: CliAgentsService
  const groups = createGroups({
    dir,
    batchMs: 0,
    deliver: async () => ({ ok: true }),
    deliverCodex: async (groupId, member, text, options) => {
      if (externalAgentOf(member) === 'codex') return { ok: true, queued: true }
      return service.deliver(groupId, member, text, options)
    },
    codexMemberRemoved: (groupId, member) => (externalAgentOf(member) === 'codex' ? { dropped: 0 } : service.onMemberRemoved(groupId, member)),
    now: () => 1_700_000_000_000,
    log: () => {},
  })
  const options: CliAgentServiceOptions = {
    getGroups: () => groups,
    adapters: over.adapters ?? [minimaxAdapter, qoderAdapter, codebuddyAdapter],
    runner,
    idleBatchMs: 0,
    retryMax: 3,
    retryBackoffMs: 5_000,
    timeoutSec: 5,
    maxSteps: 60,
    schedule: (fn, ms) => {
      const handle = { fn, ms }
      timers.push(handle)
      return handle
    },
    cancel: () => undefined,
    now: () => 1_700_000_000_000,
    log: () => {},
  }
  service = new CliAgentsService(options)
  return { dir, groups, service, runner, timers }
}

function memberOf(h: ReturnType<typeof harness>, groupId: string, sessionId: string): GroupMember {
  return h.groups.get(groupId)!.members.find((row) => row.sessionId === sessionId)!
}

function systemTexts(h: ReturnType<typeof harness>, groupId: string): string[] {
  return (h.groups.read({ id: groupId, limit: 100 }).messages ?? []).filter((row) => row.kind === 'system').map((row) => row.text)
}

test('AgentInfo：codebuddy 注册四要素（label/transport/models/efforts/default）+ auth 探针 30 分钟缓存', async () => {
  const h = harness({ auth: 'required' })
  try {
    const first = await h.service.listAgents()
    const second = await h.service.listAgents()
    const cb = first.find((row) => row.agent === 'codebuddy')!
    assert.ok(cb !== undefined, 'AgentInfo 里必须有 codebuddy')
    assert.equal(cb.label, 'CodeBuddy')
    assert.equal(cb.transport, 'cli')
    assert.equal(cb.available, true)
    assert.equal(cb.version, '2.190.0')
    assert.equal(cb.defaultModel, CODEBUDDY_DEFAULT_MODEL)
    assert.equal(cb.defaultModel, '')  // 208：缺省不传 --model，走 CLI 自定义模型默认
    assert.equal(cb.defaultEffort, '')
    assert.ok(cb.efforts.includes('max'), '208：启用 --effort（minimal..max）')
    assert.ok(cb.models.some((row) => row.id === 'default-model'))
    assert.ok(cb.models.some((row) => row.id === 'gpt-5.6-sol'), 'models 取自 --help 支持列表')
    assert.equal(cb.auth, 'required', '未登录 ⇒ auth=required（面板据此显示需登录）')
    assert.equal(h.runner.authProbes.get('codebuddy'), 1, 'auth 探针有缓存（30 分钟），第二次读不重探')

    const old = second.find((row) => row.agent === 'minimax')!
    assert.equal('auth' in old, false, '没有探针的老 agent 不出 auth 字段（零回归）')
    assert.equal(old.efforts.length > 0, true)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('投放未登录：永久处置（停重试 + delivery-dead + 一条审计带登录指引），不烧重试', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    const invited = await h.groups.inviteCliAgent({ id, agent: 'codebuddy', sessionId: 'codebuddy-abc', cwd: 'D:/proj', label: 'CB 外援' })
    assert.equal(invited.ok, true)
    const member = memberOf(h, id, 'codebuddy-abc')
    assert.equal(member.codex?.agent, 'codebuddy')
    assert.equal(member.codex?.transport, 'cli')
    assert.equal(externalRosterTag(member), CODEBUDDY_ROSTER_TAG, '名单标记〔外部codebuddy〕')

    h.runner.calls.length = 0
    h.runner.script = () => ({
      status: 'failed',
      ok: false,
      output: '',
      durationMs: 900,
      error: 'CLI 未登录或鉴权失败（先登录再投递；重试没有意义）',
      failure: {
        kind: 'unauthenticated',
        code: 'unauthenticated',
        reason: 'CLI 未登录或鉴权失败（先登录再投递；重试没有意义）',
        loginHint: '在终端跑 codebuddy 打开 TUI，执行 /login 完成登录',
      },
    })
    await h.service.deliver(id, member, '干活')
    const flushed = await h.service.flush(id + '|codebuddy-abc')
    assert.equal(flushed.ok, false)

    const after = memberOf(h, id, 'codebuddy-abc')
    assert.equal(after.deliverState, 'delivery-dead', '未登录 = 停投（永久档）')
    assert.ok(String(after.deliverReason).includes('未登录'))
    const texts = systemTexts(h, id)
    const audit = texts.find((row) => row.includes('投递·未登录'))
    assert.ok(audit !== undefined, '审计一条且能看出是未登录档：' + texts.join(' | '))
    assert.ok(audit!.includes('/login'), '审计必须带登录指引（照做就能修）')
    assert.ok(audit!.includes('CodeBuddy'), '审计要带 agent label')
    assert.equal(h.runner.calls.length, 1, '未登录不重试：只跑一次')
    assert.equal(h.timers.filter((row) => row.ms > 0).length, 0, '不许排重试计时器（只允许 0ms 的合并窗口）')
    assert.equal(h.service.snapshot().members[0]?.pending, 0, '待投已清空')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('老两档零回归：permanent 仍是「永久失败」文案、transient 仍有界重试三次', async () => {
  const h = harness({ adapters: [minimaxAdapter] })
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead' }).group!.id
    await h.groups.inviteCliAgent({ id, agent: 'minimax', sessionId: 'minimax-1', cwd: 'D:/proj', label: 'MM' })
    const member = memberOf(h, id, 'minimax-1')
    h.runner.script = () => ({ status: 'failed', ok: false, output: '', durationMs: 10, failure: { kind: 'permanent', code: 'cli-missing', reason: 'CLI 不存在' } })
    await h.service.deliver(id, member, '干活')
    await h.service.flush(id + '|minimax-1')
    const texts = systemTexts(h, id)
    assert.ok(texts.some((row) => row.includes('投递·永久失败')), '老永久档文案不变')
    assert.equal(memberOf(h, id, 'minimax-1').deliverState, 'delivery-dead')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 5. 工具 / 路由：agent 枚举加 codebuddy，不新增重复工具 ───────── */

function stubBridge(): { bridge: AgentBridge; invited: Array<Record<string, unknown>> } {
  const invited: Array<Record<string, unknown>> = []
  const bridge: AgentBridge = {
    async listAgents() { return [] },
    async inviteAgent(input) { invited.push(input as unknown as Record<string, unknown>); return { ok: true, sessionId: 'codebuddy-x', agent: input.agent } },
    async interrupt() { return { ok: true, interrupted: false } },
    async setPolicy() { return { ok: true } },
  }
  return { bridge, invited }
}

test('工具：group_invite_agent 的 agent 枚举含 codebuddy 并能透传；四个工具各只有一份（不新增重复工具）', async () => {
  const h = harness()
  try {
    const { bridge, invited } = stubBridge()
    const tools = buildGroupTools({ groups: h.groups, guideBody: () => '', log: () => {}, agents: bridge })
    const names = tools.map((row) => String(row.name))
    for (const name of ['group_agents', 'group_invite_agent', 'group_agent_interrupt', 'group_agent_policy']) {
      assert.equal(names.filter((row) => row === name).length, 1, name + ' 只能有一份')
    }
    const invite = tools.find((row) => row.name === 'group_invite_agent')!
    const params = invite.parameters as { properties: { agent: { enum: string[] } } }
    // 216 追加 grok 到枚举尾部（前四个位置不动）。
    assert.deepEqual(params.properties.agent.enum, ['codex', 'minimax', 'qoder', 'codebuddy', 'grok', 'kimiwork'])
    const executed = await (invite.execute as (args: unknown) => Promise<string>)({ groupId: 'g1', agent: 'codebuddy', cwd: 'D:/proj' })
    assert.equal(JSON.parse(executed).ok, true)
    assert.equal(invited[0]?.agent, 'codebuddy', 'codebuddy 原样透传给桥')
    const rejected = await (invite.execute as (args: unknown) => Promise<string>)({ groupId: 'g1', agent: 'claude', cwd: 'D:/proj' })
    assert.ok(String(JSON.parse(rejected).message).includes('codebuddy'), '不认识就报四选一（含 codebuddy）')
    const agentsTool = tools.find((row) => row.name === 'group_agents')!
    assert.ok(String(agentsTool.description).includes('codebuddy'))
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

function invoke(handler: (req: never, res: never) => unknown, method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const listeners = new Map<string, (value?: unknown) => void>()
    const req = {
      method,
      url,
      headers: { host: '127.0.0.1:1234', ...(body === undefined ? {} : { 'x-drc-pair': '1' }) },
      on(event: string, listener: (value?: unknown) => void) {
        listeners.set(event, listener)
        return req
      },
    }
    const res = {
      status: 0,
      setHeader: () => undefined,
      writeHead: (status: number) => { res.status = status },
      end: (payload?: string) => {
        let parsed: unknown
        try { parsed = payload === undefined || payload === '' ? undefined : JSON.parse(payload) } catch { parsed = payload }
        resolve({ status: res.status, body: parsed })
      },
    }
    void handler(req as never, res as never)
    if (body !== undefined) {
      queueMicrotask(() => {
        listeners.get('data')?.(Buffer.from(JSON.stringify(body)))
        listeners.get('end')?.()
      })
    }
  })
}

test('路由：POST /groups/agent/invite 接受 agent=codebuddy（其余照旧拒绝）', async () => {
  const h = harness()
  try {
    const { bridge, invited } = stubBridge()
    const handlers = groupsHandlers({ groups: h.groups, agents: bridge, log: () => {} })
    const invite = handlers.find((row) => row.path === GROUPS_AGENT_INVITE_ROUTE)!
    const posted = await invoke(invite.handler as never, 'POST', GROUPS_AGENT_INVITE_ROUTE, {
      groupId: 'g1', agent: 'codebuddy', cwd: 'D:/proj', name: 'CB', model: 'gpt-5.6-sol', resumeKey: 'cb-sess-1',
    })
    assert.equal(posted.body.ok, true)
    const sent = invited[0]!
    assert.equal(sent.agent, 'codebuddy')
    assert.equal(sent.model, 'gpt-5.6-sol')
    assert.equal(sent.resumeKey, 'cb-sess-1')

    const badAgent = await invoke(invite.handler as never, 'POST', GROUPS_AGENT_INVITE_ROUTE, { groupId: 'g1', agent: 'claude', cwd: 'D:/p' })
    assert.equal(badAgent.body.ok, false)
    assert.ok(String(badAgent.body.message).includes('codebuddy'), '拒绝文案要列出四个 agent')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})
/* ── 6. 面板：四 tab + 需登录态 ──────────────────────────────────── */

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = existsSync(path.join(here, '..', 'package.json')) ? path.resolve(here, '..') : path.resolve(here, '../..')
const EXT_SOURCE = path.join(repoRoot, 'src/client/ext-agents.ts')
const PANEL_SOURCE = path.join(repoRoot, 'src/client/groups-panel.ts')
const PANEL_TEXT = readFileSync(PANEL_SOURCE, 'utf8')

async function bundleTo(entry: string, globalName: string, sandbox: Record<string, unknown>): Promise<Record<string, any>> {
  const esbuild = (await import('esbuild')) as { build: (options: Record<string, unknown>) => Promise<{ outputFiles?: Array<{ text: string }> }> }
  const built = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', globalName, platform: 'neutral', target: 'es2022', logLevel: 'silent' })
  const bundle = built.outputFiles?.[0]?.text ?? ''
  assert.ok(bundle.length > 300, 'esbuild 没产出脚本')
  vm.createContext(sandbox)
  vm.runInContext(bundle, sandbox)
  return sandbox[globalName] as Record<string, any>
}

test('分页模型：tabsOf 四 tab 固定顺序；auth=required ⇒ 「需登录」+ 指引但仍可点', async () => {
  const ext = await bundleTo(EXT_SOURCE, 'ExtAgents', { console: { log: () => undefined, warn: () => undefined, error: () => undefined } })
  const tabs = ext.tabsOf([
    { agent: 'codex', label: 'Codex', available: true, version: '0.9.1', transport: 'app-server' },
    { agent: 'codebuddy', label: 'CodeBuddy', available: true, version: '2.190.0', transport: 'cli', defaultModel: '', models: [{ id: 'default-model' }], efforts: [], auth: 'required', installHint: '终端跑 codebuddy 后 /login' },
  ]) as Array<Record<string, any>>
  assert.deepEqual(Array.from(tabs, (row) => row.agent), ['codex', 'minimax', 'qoder', 'codebuddy', 'grok', 'kimiwork'], '六个 tab 顺序固定（216 加 Grok，2026-12-25 加 KimiWork）')
  const cb = tabs[3]!
  assert.equal(cb.label, 'CodeBuddy')
  assert.equal(cb.stateText, '需登录', 'tab 小字：需登录')
  assert.equal(cb.needsLogin, true)
  assert.equal(cb.auth, 'required')
  assert.equal(cb.selectable, true, '需登录仍可点：登录只能在 TUI 里做，先拉群后登录是合法顺序')
  assert.ok(String(cb.loginText).includes('/login'), '需登录要有照做指引')
  const qoderTab = tabs[2]!
  assert.equal(qoderTab.stateText, '跳过', '没登记的老 agent 仍是跳过态')
  assert.equal(qoderTab.needsLogin, false)
  const okTab = (ext.tabsOf([{ agent: 'codebuddy', available: true, version: '2.190.0', auth: 'ok' }]) as Array<Record<string, any>>)[3]!
  assert.equal(okTab.stateText, 'v2.190.0', 'auth=ok 显示版本，不显示需登录')
  assert.equal(okTab.needsLogin, false)
})

test('分页模型：徽标/观测行认 codebuddy（⚡外部 · default · 全开）', async () => {
  const ext = await bundleTo(EXT_SOURCE, 'ExtAgents2', { console: { log: () => undefined, warn: () => undefined, error: () => undefined } })
  assert.equal(ext.badgeOf({ kind: 'codex', codex: { agent: 'codebuddy', model: 'gpt-5.6-sol', sandbox: 'danger-full-access' } }), ' ⚡外部 · sol · 全开', '模型短名沿用 gpt-x-y 去前缀口径')
  assert.equal(ext.badgeOf({ kind: 'codex', codex: { agent: 'codebuddy' } }), ' ⚡外部 · default · 全开', '没给 model 用 codebuddy 缺省短名')
  assert.equal(ext.EXT_OBSERVE_HEAD.test('【CodeBuddy 观测·命令】cmd'), true, '历史观测折叠正则也认 CodeBuddy')
})

test('面板源码：分区条按 tab.needsLogin 标「需登录」，表单里有登录提示条', () => {
  assert.equal(PANEL_TEXT.includes("group-add-section-agent-' + tab.agent"), true)
  assert.equal(PANEL_TEXT.includes("'（需登录）'"), true, 'tab 上显示需登录')
  assert.equal(PANEL_TEXT.includes("group-agent-login"), true, '表单里有一条需登录提示')
  assert.equal(PANEL_TEXT.includes('CodeBuddy'), true, '弹层说明里点名四 tab')
})

/* ── 7. 契约 parity ─────────────────────────────────────────────── */

test('契约 parity：groups 的 CLI agent 列表 = cliagent 的 CLI_AGENT_IDS（防两边漂）', () => {
  assert.deepEqual(EXTERNAL_AGENT_IDS.filter((row) => row !== 'codex'), CLI_AGENT_IDS)
  assert.ok(EXTERNAL_AGENT_IDS.includes('codebuddy'))
  assert.equal(CODEBUDDY_MODELS[0]!.id, 'custom-local:deepseek-v4-flash', '208：自定义模型排首位')
  assert.equal(qoderAdapter.id, 'qoder')
})
