/**
 * ext-agents-206.test —— 三 agent 外部成员（codex / minimax / qoder）服务端全链（2026-12-10，206）。
 *
 * 钉的是冻结契约：
 * · 成员模型 kind:'codex' + codex.agent（缺省 codex 老形状一字不动）、externalAgentOf / roster tag；
 * · 新工具 group_agents / group_invite_agent / group_agent_interrupt / group_agent_policy 与新路由；
 * · CLI 投递：argv 形状（mcode/qoder）、stdin、末行 JSON、sessionKey 续接；
 * · 失败分类：CLI 不存在/未登录=永久；非零退出/坏 JSON=暂时（有界 3 次）；超时=blocked + 树杀留痕；
 * · 观测行格式与 model_fallback 警告；AgentInfo --version 探测缓存 5 分钟；
 * · 叫停复用同一条树杀；移出清队列；旧 codex 工具零回归。
 *
 * 全程假 runner（零真实外部 turn、零真实进程）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createGroups,
  externalAgentOf,
  externalRosterTag,
  rosterLine,
  MINIMAX_ROSTER_TAG,
  QODER_ROSTER_TAG,
  CODEX_ROSTER_TAG,
  type GroupMember,
} from '../src/groups/service.js'
import { buildGroupTools, type AgentBridge, type CodexBridge } from '../src/groups/tools.js'
import { groupsHandlers, GROUPS_AGENTS_ROUTE, GROUPS_AGENT_INVITE_ROUTE } from '../src/groups/routes.js'
import { CliAgentsService, type CliAgentServiceOptions } from '../src/cliagent/service.js'
import { createExternalAgentBridge, type CodexAgentSource } from '../src/cliagent/bridge.js'
import type { CliAdapter, CliKillTrace, CliRunInput, CliRunOutcome, CliRunner } from '../src/cliagent/types.js'
import { minimaxAdapter, minimaxInvocation } from '../src/minimax/transport.js'
import { qoderAdapter, qoderInvocation } from '../src/qoder/transport.js'

/* ── 假运行器：零进程，按脚本返回 outcome ─────────────────────────── */

class FakeRunner implements CliRunner {
  calls: Array<{ agent: string; input: CliRunInput }> = []
  probes = new Map<string, number>()
  killCalls: Array<{ pid: number; at: number }> = []
  script: (adapter: CliAdapter, input: CliRunInput) => CliRunOutcome | Promise<CliRunOutcome> =
    () => completed('')
  hold: (() => { promise: Promise<CliRunOutcome>; resolve: (outcome: CliRunOutcome) => void }) | undefined

  async probe(adapter: CliAdapter) {
    this.probes.set(adapter.id, (this.probes.get(adapter.id) ?? 0) + 1)
    return { available: adapter.id === 'minimax', version: adapter.id === 'minimax' ? '0.8.6' : '', exe: adapter.id === 'minimax' ? 'C:/bin/mcode.cmd' : '' }
  }

  async run(adapter: CliAdapter, input: CliRunInput): Promise<CliRunOutcome> {
    this.calls.push({ agent: adapter.id, input })
    input.onSpawn?.(4242)
    if (this.hold !== undefined) {
      const held = this.hold()
      return await held.promise
    }
    return await this.script(adapter, input)
  }

  async killTree(pid: number): Promise<CliKillTrace> {
    this.killCalls.push({ pid, at: Date.now() })
    return { signal: 'SIGKILL', action: 'taskkill /PID ' + pid + ' /T /F', wallMs: 2 }
  }
}

function completed(output: string, extra: Partial<CliRunOutcome> = {}): CliRunOutcome {
  return { status: 'completed', ok: true, output, durationMs: 3600, ...extra }
}

function failed(kind: 'permanent' | 'transient' | 'blocked', reason: string, extra: Partial<CliRunOutcome> = {}): CliRunOutcome {
  return {
    status: kind === 'blocked' ? 'blocked' : 'failed',
    ok: false,
    output: '',
    durationMs: 1200,
    error: reason,
    failure: { kind, code: kind, reason },
    ...extra,
  }
}

/* ── 装置：真 groups + 真 CliAgentsService + 假 runner ────────────── */

function harness(over: { retryMax?: number; adapters?: CliAdapter[] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-ext-206-'))
  const runner = new FakeRunner()
  const sent: Array<{ sessionId: string; text: string }> = []
  const timers: Array<{ fn: () => void; ms: number }> = []
  let service: CliAgentsService
  const groups = createGroups({
    dir,
    batchMs: 0,
    deliver: async (sessionId, text) => {
      sent.push({ sessionId, text })
      return { ok: true }
    },
    deliverCodex: async (groupId, member, text, options) => {
      // codex 分支用空壳（本文件只验 CLI）；CLI 分支走真 service
      if (externalAgentOf(member) === 'codex') return { ok: true, queued: true }
      return service.deliver(groupId, member, text, options)
    },
    codexMemberRemoved: (groupId, member) => (externalAgentOf(member) === 'codex' ? { dropped: 0 } : service.onMemberRemoved(groupId, member)),
    now: () => 1_700_000_000_000,
    log: () => {},
  })
  const options: CliAgentServiceOptions = {
    getGroups: () => groups,
    adapters: over.adapters ?? [minimaxAdapter, qoderAdapter],
    runner,
    idleBatchMs: 0,
    retryMax: over.retryMax ?? 3,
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
  return { dir, groups, service, runner, sent, timers }
}

async function mkGroup(h: ReturnType<typeof harness>, agent: 'minimax' | 'qoder' = 'minimax', sessionId?: string) {
  const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
  const sid = sessionId ?? (agent === 'minimax' ? 'minimax-abc123' : 'qoder-xyz789')
  const invited = await h.groups.inviteCliAgent({
    id,
    agent,
    sessionId: sid,
    cwd: 'D:/proj',
    label: agent === 'minimax' ? 'MiniMax 外援' : 'Qoder 外援',
    ...(agent === 'minimax' ? { model: 'minimax/MiniMax-M4', effort: 'max' } : {}),
  })
  assert.equal(invited.ok, true)
  h.runner.calls.length = 0
  h.sent.length = 0
  return { id, sid }
}

function keyOf(groupId: string, sessionId: string): string {
  return groupId + '|' + sessionId
}

function systemTexts(h: ReturnType<typeof harness>, groupId: string): string[] {
  return (h.groups.read({ id: groupId, limit: 100 }).messages ?? []).filter((row) => row.kind === 'system').map((row) => row.text)
}

function memberOf(h: ReturnType<typeof harness>, groupId: string, sessionId: string): GroupMember {
  return h.groups.get(groupId)!.members.find((row) => row.sessionId === sessionId)!
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

/* ── 1. argv/解析：两个 CLI 的形状 ─────────────────────────────────── */

test('minimax argv：mcode exec --cwd … --permission full --timeout Ns --max-steps --model --effort --output-format json [--session] --input -', () => {
  const withSession = minimaxInvocation({ prompt: '干活', cwd: 'D:/proj', model: 'minimax/MiniMax-M4', effort: 'max', sessionKey: 'ses_1', timeoutSec: 600, maxSteps: 60 })
  assert.deepEqual(withSession.argv, [
    'exec', '--cwd', 'D:/proj', '--permission', 'full', '--timeout', '600s', '--max-steps', '60',
    '--model', 'minimax/MiniMax-M4', '--effort', 'max', '--output-format', 'json', '--session', 'ses_1', '--input', '-',
  ])
  assert.equal(withSession.input, '干活', '任务正文走 stdin，不进 argv')
  const fresh = minimaxInvocation({ prompt: 'x', cwd: 'D:/p', model: 'm', effort: 'max', timeoutSec: 5, maxSteps: 60 })
  assert.equal(fresh.argv.includes('--session'), false, '没有会话键就不传 --session')
})

test('qoder argv：-p --output-format json [--model] --max-turns 60 [--resume]；解析 result/session', () => {
  const argv = qoderInvocation({ prompt: '干活', cwd: 'D:/proj', model: '', effort: '', sessionKey: 's-1', timeoutSec: 600, maxSteps: 60 })
  assert.deepEqual(argv.argv, ['-p', '--output-format', 'json', '--max-turns', '60', '--resume', 's-1'])
  assert.equal(argv.input, '干活')
  const parsed = qoderAdapter.parseResult('日志\n{"type":"result","result":"答案","session_id":"s-2","is_error":false}\n')
  assert.equal(parsed?.status, 'completed')
  assert.equal(parsed?.output, '答案')
  assert.equal(parsed?.sessionId, 's-2')
  assert.equal(qoderAdapter.supportsEffort, false, 'qoder 不支持 effort：不传、不枚举')
  const m = minimaxAdapter.parseResult('日志\n{"schemaVersion":1,"type":"exec.result","sessionId":"ses_9","status":"completed","answer":"收到","model":{"providerId":"minimax","modelId":"MiniMax-M3"},"durationMs":10}')
  assert.equal(m?.output, '收到')
  assert.equal(m?.sessionId, 'ses_9')
  assert.equal(m?.servedModel, 'minimax/MiniMax-M3')
})

/* ── 2. AgentInfo 探测缓存 ────────────────────────────────────────── */

test('AgentInfo：--version 探测缓存 5 分钟（两次 listAgents 只探一次）；失败=available:false+installHint', async () => {
  const h = harness()
  try {
    const first = await h.service.listAgents()
    const second = await h.service.listAgents()
    assert.equal(h.runner.probes.get('minimax'), 1, '第二次读缓存，不许再起 --version')
    assert.equal(h.runner.probes.get('qoder'), 1)
    const minimax = first.find((row) => row.agent === 'minimax')!
    assert.equal(minimax.available, true)
    assert.equal(minimax.version, '0.8.6')
    assert.equal(minimax.transport, 'cli')
    assert.equal(minimax.defaultModel, 'minimax/MiniMax-M4')
    assert.equal(minimax.defaultEffort, 'max')
    assert.deepEqual(minimax.capabilities, { policy: true, interrupt: true, observe: false })
    const qoder = first.find((row) => row.agent === 'qoder')!
    assert.equal(qoder.available, false)
    assert.ok(qoder.installHint.includes('qoder login'), '不可用要给安装/登录提示')
    assert.equal(second.length, 2)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 3. 三 agent 邀请：成员模型/名单 tag/旧 codex 形状零回归 ──────── */

test('邀请三 agent：minimax/qoder 落 agent+transport:cli，codex 老形状一字不动，名单 tag 分 agent', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    const mini = await h.service.inviteAgent({ groupId: id, agent: 'minimax', cwd: 'D:/proj', name: '鲸' })
    assert.equal(mini.ok, true)
    assert.ok(mini.sessionId?.startsWith('minimax-'))
    const q = await h.service.inviteAgent({ groupId: id, agent: 'qoder', cwd: 'D:/proj' })
    assert.equal(q.ok, true)
    const codexInvite = await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj', label: 'Codex 外援' })
    assert.equal(codexInvite.ok, true)

    const miniMember = memberOf(h, id, mini.sessionId!)
    assert.equal(miniMember.kind, 'codex')
    assert.equal(miniMember.codex?.agent, 'minimax')
    assert.equal(miniMember.codex?.transport, 'cli')
    assert.equal(miniMember.codex?.threadId, mini.sessionId)
    assert.equal(miniMember.codex?.model, 'minimax/MiniMax-M4')
    assert.equal(miniMember.codex?.effort, 'max')
    assert.equal(externalAgentOf(miniMember), 'minimax')

    const qoderMember = memberOf(h, id, q.sessionId!)
    assert.equal(qoderMember.codex?.agent, 'qoder')
    assert.equal(qoderMember.codex?.transport, 'cli')

    const codexMember = memberOf(h, id, 'codex-th1')
    assert.deepEqual(codexMember.codex, { threadId: 'th1', cwd: 'D:/proj', transport: 'daemon' }, '老 codex 成员形状必须一字不动')
    assert.equal(externalAgentOf(codexMember), 'codex')

    const roster = rosterLine(h.groups.get(id)!)
    assert.ok(roster.includes(MINIMAX_ROSTER_TAG), '名单带〔外部minimax〕：' + roster)
    assert.ok(roster.includes(QODER_ROSTER_TAG), '名单带〔外部qoder〕：' + roster)
    assert.ok(roster.includes(CODEX_ROSTER_TAG), 'codex tag 不变')
    assert.equal(externalRosterTag(codexMember), CODEX_ROSTER_TAG)

    // 成员本人收到 CLI 版须知（经 deliverCodex → service.deliver，未 flush 前在桶里）
    const snapshot = h.service.snapshot().members.find((row) => row.sessionId === mini.sessionId)
    assert.ok(snapshot && snapshot.pending >= 1, '入群须知要进 CLI 合并桶（不丢）')

    // CLI 改名：只改群 label（没有外部线程名可同步），投递键不变
    const renamed = await h.service.renameMember({ groupId: id, memberId: mini.sessionId!, name: '鲸娘' })
    assert.equal(renamed.ok, true)
    assert.equal(memberOf(h, id, mini.sessionId!).label, '鲸娘')
    assert.ok(!systemTexts(h, id).some((text) => text.includes('Codex 线程名已同步')), 'CLI 改名不许写 codex 线程同步字样')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 4. 投递：回答代投群主 + 观测行 + sessionKey 续接 ──────────────── */

test('投递完成：stdin 收到信封、回答代投群主、观测行格式精确、sessionKey 写回并用于下一回合', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    h.runner.script = () => completed('答案一号', { sessionId: 'ses_100' })
    const posted = await h.groups.post({ id, from: 'session-lead', text: '做点事', targets: [sid], kind: 'agent' })
    assert.equal(posted.ok, true)
    assert.equal(h.runner.calls.length, 0, 'deliver 只入桶，不许同步起进程')
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls.length, 1)
    assert.ok(h.runner.calls[0]!.input.prompt.includes('做点事'), 'stdin 是群消息正文')
    assert.equal(h.runner.calls[0]!.input.cwd, 'D:/proj')
    assert.equal(h.runner.calls[0]!.input.model, 'minimax/MiniMax-M4')
    // 回答：kind=agent 代投群主（hub-and-spoke 由 groups.post 处理）
    assert.ok(h.sent.some((row) => row.sessionId === 'session-lead' && row.text.includes('答案一号')), '回答要代投群主')
    const obs = systemTexts(h, id).find((text) => text.startsWith('【MiniMax 观测·回合】'))
    assert.ok(obs, '要有回合观测行')
    assert.ok(obs!.startsWith('【MiniMax 观测·回合】回合结束：completed · 3.6s · 失败 0'), '观测行格式必须精确：' + obs)
    assert.equal(memberOf(h, id, sid).codex?.sessionKey, 'ses_100', 'CLI 分配的 sessionId 要写回成员')

    h.runner.script = () => completed('答案二号', { sessionId: 'ses_100' })
    await h.groups.post({ id, from: 'session-lead', text: '继续', targets: [sid], kind: 'agent' })
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls[1]!.input.sessionKey, 'ses_100', '下一回合用写回的 sessionKey 续接')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('model_fallback：served != requested 时观测行带「模型回退 … model_fallback」', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    h.runner.script = () => completed('降级跑完', { servedModel: 'MiniMax-M3' })
    await h.service.deliver(id, memberOf(h, id, sid), '跑')
    await h.service.flush(keyOf(id, sid))
    const obs = systemTexts(h, id).find((text) => text.startsWith('【MiniMax 观测·回合】'))
    assert.ok(obs!.includes('模型回退'), '要记 model_fallback 警告：' + obs)
    assert.ok(obs!.includes('minimax/MiniMax-M4') && obs!.includes('MiniMax-M3'))
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 5. 策略 / 叫停 / 移出 ─────────────────────────────────────────── */

test('策略：model/effort 校验并落成员 + system 审计；非法模型中文错', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    const set = await h.service.setPolicy({ groupId: id, memberId: sid, model: 'minimax/MiniMax-M3', effort: 'high' })
    assert.equal(set.ok, true)
    assert.equal(set.policy?.model, 'minimax/MiniMax-M3')
    assert.equal(memberOf(h, id, sid).codex?.model, 'minimax/MiniMax-M3')
    assert.ok(systemTexts(h, id).some((text) => text.includes('策略变更') && text.includes('MiniMax-M4→minimax/MiniMax-M3')), '要有 old→new 审计')
    const bad = await h.service.setPolicy({ groupId: id, memberId: sid, model: 'gpt-9' })
    assert.equal(bad.ok, false)
    assert.ok(String(bad.message).includes('不在 MiniMax 可用列表里'), '非法模型要给可用列表：' + bad.message)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('叫停：复用同一条树杀（fake taskkill 痕迹进 system），且不自动重试被叫停的回合', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    let resolveHeld: ((outcome: CliRunOutcome) => void) | undefined
    h.runner.hold = () => {
      let resolve!: (outcome: CliRunOutcome) => void
      const promise = new Promise<CliRunOutcome>((done) => { resolve = done })
      resolveHeld = resolve
      return { promise, resolve }
    }
    await h.service.deliver(id, memberOf(h, id, sid), '长任务')
    const running = h.service.flush(keyOf(id, sid))
    await tick()
    assert.equal(h.runner.calls.length, 1)
    const result = await h.service.interrupt(id, sid)
    assert.equal(result.ok, true)
    assert.equal(result.interrupted, true)
    assert.deepEqual(result.terminated, ['4242'])
    assert.ok(h.runner.killCalls.some((row) => row.pid === 4242), '叫停要杀那个 pid 的树')
    assert.ok(systemTexts(h, id).some((text) => text.includes('已叫停') && text.includes('taskkill /PID 4242 /T /F')))
    resolveHeld!(failed('transient', 'killed'))
    await running
    await tick()
    assert.equal(h.runner.calls.length, 1, '被叫停的回合不许自动重试')
    assert.equal(h.service.snapshot().members.find((row) => row.sessionId === sid)?.running, false)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('移出清队列：在跑 + 待投 2 条 ⇒ dropped=2、杀进程、桶消失', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    let resolveHeld: ((outcome: CliRunOutcome) => void) | undefined
    h.runner.hold = () => {
      let resolve!: (outcome: CliRunOutcome) => void
      const promise = new Promise<CliRunOutcome>((done) => { resolve = done })
      resolveHeld = resolve
      return { promise, resolve }
    }
    await h.service.deliver(id, memberOf(h, id, sid), '一')
    const running = h.service.flush(keyOf(id, sid))
    await tick()
    await h.service.deliver(id, memberOf(h, id, sid), '二')
    await h.service.deliver(id, memberOf(h, id, sid), '三')
    const dropped = h.service.onMemberRemoved(id, memberOf(h, id, sid))
    assert.equal(dropped.dropped, 2, '待投 2 条要清掉并报数')
    assert.equal(h.service.snapshot().members.some((row) => row.sessionId === sid), false)
    assert.ok(h.runner.killCalls.some((row) => row.pid === 4242))
    resolveHeld!(failed('transient', 'removed'))
    await running
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 6. 失败分类 / 超时 blocked ────────────────────────────────────── */

test('永久失败：CLI 未登录 ⇒ 停重试 + delivery-dead + 一条审计；再投被拒', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    h.runner.script = () => failed('permanent', 'CLI 未登录或鉴权失败（先登录再投递；重试没有意义）')
    await h.service.deliver(id, memberOf(h, id, sid), '跑')
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls.length, 1, '永久失败只投一次')
    assert.equal(memberOf(h, id, sid).deliverState, 'delivery-dead')
    assert.ok(systemTexts(h, id).some((text) => text.includes('永久失败') && text.includes('未登录')), '要有一条永久失败审计')
    const again = h.service.deliver(id, memberOf(h, id, sid), '再跑')
    assert.equal(again.ok, false)
    assert.ok(String(again.message).includes('投递已停用'))
    assert.equal(h.runner.calls.length, 1)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('暂时失败：有界退避 2 次 ⇒ 第 3 次转永久（尝试次数与退避 5s/15s 都留痕）', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    h.runner.script = () => failed('transient', '网络抽风')
    // 群 meta 的 retryMax 会随 deliver 覆盖成员态（生产走 deliverCodex 钩子）；这里显式给 2
    await h.service.deliver(id, memberOf(h, id, sid), '跑', { retryMax: 2 })
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls.length, 1)
    assert.equal(h.service.snapshot().members.find((row) => row.sessionId === sid)?.attempts, 1)
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls.length, 2)
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls.length, 3, '初始 1 次 + 重试 2 次')
    assert.equal(memberOf(h, id, sid).deliverState, 'delivery-dead', '超限转永久')
    const delays = h.timers.map((row) => row.ms).filter((ms) => ms === 5_000 || ms === 15_000)
    assert.deepEqual(delays, [5_000, 15_000], '退避序列 5s/15s')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

test('超时：观测行带 blocked + taskkill 留痕，消息保留不自动重试；新消息解除 blocked 并合并重投', async () => {
  const h = harness()
  try {
    const { id, sid } = await mkGroup(h)
    h.runner.script = () => ({
      status: 'timeout',
      ok: false,
      output: '',
      durationMs: 6_200,
      error: 'CLI 回合超时，已杀进程树：taskkill /PID 4242 /T /F',
      failure: { kind: 'blocked', code: 'timeout', reason: '回合超时' },
      kill: { signal: 'SIGKILL', action: 'taskkill /PID 4242 /T /F', wallMs: 6_200 },
    })
    await h.service.deliver(id, memberOf(h, id, sid), '第一条')
    await h.service.flush(keyOf(id, sid))
    const obs = systemTexts(h, id).find((text) => text.startsWith('【MiniMax 观测·回合】'))
    assert.ok(obs!.startsWith('【MiniMax 观测·回合】回合结束：blocked'), '超时按 blocked 记：' + obs)
    assert.ok(obs!.includes('taskkill /PID 4242 /T /F') && obs!.includes('墙钟'), '要留树杀命令与墙钟')
    assert.ok(systemTexts(h, id).some((text) => text.includes('投递·超时') && text.includes('消息保留 1 条')))

    const blockedFlush = await h.service.flush(keyOf(id, sid))
    assert.equal(blockedFlush.ok, false, 'blocked 状态不许自动重试')
    assert.equal(h.runner.calls.length, 1)

    h.runner.script = (adapter, input) => completed('补上了：' + (input.prompt.includes('第一条') ? '含旧消息' : '丢旧消息'))
    await h.service.deliver(id, memberOf(h, id, sid), '新消息')
    await h.service.flush(keyOf(id, sid))
    assert.equal(h.runner.calls.length, 2)
    assert.ok(h.runner.calls[1]!.input.prompt.includes('第一条') && h.runner.calls[1]!.input.prompt.includes('新消息'), '保留的旧消息要和新消息合并重投')
    assert.ok(h.sent.some((row) => row.sessionId === 'session-lead' && row.text.includes('含旧消息')))
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 7. 工具层 + 路由层 ──────────────────────────────────────────── */

function stubAgentBridge() {
  const calls: Array<{ fn: string; args: unknown }> = []
  const bridge: AgentBridge = {
    listAgents: async () => [
      { agent: 'codex', label: 'Codex', available: true, version: '', exe: '', defaultModel: 'gpt-6.2-sol', models: [{ id: 'gpt-6.2-sol' }], defaultEffort: 'medium', efforts: ['low', 'medium', 'high'], installHint: 'x', transport: 'app-server', capabilities: { policy: true, interrupt: true, observe: true } },
      { agent: 'minimax', label: 'MiniMax', available: true, version: '0.8.6', exe: 'C:/bin/mcode.cmd', defaultModel: 'minimax/MiniMax-M4', models: [{ id: 'minimax/MiniMax-M4' }], defaultEffort: 'max', efforts: ['low', 'max'], installHint: 'y', transport: 'cli', capabilities: { policy: true, interrupt: true, observe: false } },
    ],
    inviteAgent: async (input) => { calls.push({ fn: 'inviteAgent', args: input }); return { ok: true, sessionId: input.agent + '-1', agent: input.agent } },
    interrupt: async (groupId, memberId) => { calls.push({ fn: 'interrupt', args: { groupId, memberId } }); return { ok: true, interrupted: true, terminated: ['1'] } },
    setPolicy: async (input) => { calls.push({ fn: 'setPolicy', args: input }); return { ok: true, policy: { model: 'm', effort: 'e', sandbox: 'danger-full-access', approvalPolicy: 'never', writableRoots: [] } } },
  }
  return { bridge, calls }
}

function stubCodexBridge(): CodexBridge {
  return {
    inviteExternal: async () => ({ ok: true, sessionId: 'codex-th1', threadId: 'th1' }),
    interrupt: async () => ({ ok: true, interrupted: true, terminated: [] }),
    listThreads: async () => [],
    listItems: async () => ({ items: [] }),
  } as unknown as CodexBridge
}

test('新工具：group_agents / group_invite_agent / group_agent_interrupt / group_agent_policy 只接桥才注册并原样转参', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-ext-tools-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const { bridge, calls } = stubAgentBridge()
    const tools = buildGroupTools({ groups, guideBody: () => 'guide', log: () => {}, agents: bridge })
    const byName = (name: string) => tools.find((row) => row.name === name) as { parameters: { properties: Record<string, unknown>; required?: string[] }; execute: (args: unknown) => Promise<string> } | undefined
    assert.equal(tools.length, 18, '核心 14 + 新 4（没有 codex 桥时）')
    assert.deepEqual(byName('group_invite_agent')!.parameters.required, ['groupId', 'agent', 'cwd'])

    const listed = JSON.parse(await byName('group_agents')!.execute({}))
    assert.equal(listed.ok, true)
    assert.equal(listed.agents.length, 2)

    const invited = JSON.parse(await byName('group_invite_agent')!.execute({
      groupId: 'g1', agent: 'minimax', cwd: 'D:/proj', name: '鲸', model: 'minimax/MiniMax-M4',
      effort: 'max', sandbox: 'workspace-write', approvalPolicy: 'never', writableRoots: ['D:/proj'], resumeKey: 'ses_1',
    }))
    assert.equal(invited.ok, true)
    assert.deepEqual(calls.find((row) => row.fn === 'inviteAgent')!.args, {
      groupId: 'g1', agent: 'minimax', cwd: 'D:/proj', name: '鲸', model: 'minimax/MiniMax-M4',
      effort: 'max', sandbox: 'workspace-write', approvalPolicy: 'never', writableRoots: ['D:/proj'], resumeKey: 'ses_1',
    })

    const interrupted = JSON.parse(await byName('group_agent_interrupt')!.execute({ groupId: 'g1', memberId: 'minimax-1' }))
    assert.equal(interrupted.ok, true)
    assert.deepEqual(calls.find((row) => row.fn === 'interrupt')!.args, { groupId: 'g1', memberId: 'minimax-1' })

    await byName('group_agent_policy')!.execute({ groupId: 'g1', memberId: 'minimax-1', effort: 'high', writableRoots: [] })
    assert.deepEqual(calls.find((row) => row.fn === 'setPolicy')!.args, { groupId: 'g1', memberId: 'minimax-1', effort: 'high', writableRoots: [] })

    const bad = JSON.parse(await byName('group_invite_agent')!.execute({ groupId: 'g1', agent: 'gpt', cwd: 'D:/p' }))
    assert.equal(bad.ok, false)
    assert.ok(bad.message.includes('codex / minimax / qoder'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('旧 codex 工具零回归：只有 codex 桥时 22 个工具、不出现 group_agents；group_invite_codex 照旧', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-ext-tools-codex-'))
  try {
    const groups = createGroups({ dir, deliver: async () => ({ ok: true }), log: () => {} })
    const tools = buildGroupTools({ groups, guideBody: () => 'g', log: () => {}, codex: stubCodexBridge() })
    const names = tools.map((row) => String(row.name))
    assert.equal(tools.length, 22, '14 核心 + 8 codex 旧工具')
    for (const name of ['group_invite_codex', 'group_interrupt', 'group_codex_policy', 'group_codex_guard']) assert.ok(names.includes(name))
    for (const name of ['group_agents', 'group_invite_agent', 'group_agent_interrupt', 'group_agent_policy']) assert.equal(names.includes(name), false, name + ' 没有 agent 桥时不该注册')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})


/* ── 9. 统一桥：新路由对 codex 成员也接（interrupt/policy/deliver 分流） ── */

test('统一桥分流：codex 成员的 interrupt/policy/deliver 走 CodexService；CLI 成员走 CLI 服务', async () => {
  const h = harness()
  try {
    const id = h.groups.create({ name: '联调', me: 'session-lead', members: ['session-a'] }).group!.id
    await h.groups.inviteCodex({ id, threadId: 'th1', cwd: 'D:/proj' })
    const mini = await h.service.inviteAgent({ groupId: id, agent: 'minimax', cwd: 'D:/proj' })
    const calls: Array<{ fn: string; args: unknown }> = []
    const codexSource: CodexAgentSource = {
      agentInfo: () => ({ agent: 'codex', label: 'Codex', available: true, version: '', exe: '', defaultModel: 'gpt-6.2-sol', models: [], defaultEffort: 'medium', efforts: [], installHint: 'x', transport: 'app-server', capabilities: { policy: true, interrupt: true, observe: true } }),
      deliver: async (groupId, member, text) => { calls.push({ fn: 'deliver', args: { groupId, sessionId: member.sessionId, text } }); return { ok: true, queued: true } },
      onMemberRemoved: () => ({ dropped: 0 }),
      inviteExternal: async () => ({ ok: true }),
      interrupt: async (groupId, memberId) => { calls.push({ fn: 'interrupt', args: { groupId, memberId } }); return { ok: true, interrupted: true, terminated: [] } },
      setPolicy: async (input) => { calls.push({ fn: 'setPolicy', args: input }); return { ok: true, policy: { model: 'm', effort: 'e', sandbox: 'danger-full-access', approvalPolicy: 'never', writableRoots: [] } } },
    }
    const bridge = createExternalAgentBridge({ getGroups: () => h.groups, getCodex: () => codexSource, getCli: () => h.service })

    const codexMember = memberOf(h, id, 'codex-th1')
    const cliMember = memberOf(h, id, mini.sessionId!)
    await bridge.interrupt(id, 'codex-th1')
    await bridge.interrupt(id, mini.sessionId!)
    await bridge.setPolicy({ groupId: id, memberId: 'codex-th1', model: 'gpt-6.2-astra' })
    await bridge.setPolicy({ groupId: id, memberId: mini.sessionId!, model: 'minimax/MiniMax-M3' })
    await bridge.deliver(id, codexMember, '给 codex')
    await bridge.deliver(id, cliMember, '给 minimax')

    assert.ok(calls.some((row) => row.fn === 'interrupt' && (row.args as { memberId?: string }).memberId === 'codex-th1'), 'codex 成员叫停走 CodexService')
    assert.ok(calls.some((row) => row.fn === 'setPolicy' && (row.args as { memberId?: string }).memberId === 'codex-th1'), 'codex 成员策略走 CodexService')
    assert.ok(calls.some((row) => row.fn === 'deliver' && (row.args as { sessionId?: string }).sessionId === 'codex-th1'), 'codex 投递走 CodexService')
    assert.equal(memberOf(h, id, mini.sessionId!).codex?.model, 'minimax/MiniMax-M3', 'CLI 成员策略走 CLI 服务并落盘')
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})

/* ── 8. 路由：GET /groups/agents + POST /groups/agent/invite ──────── */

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
      setHeader: () => undefined,
      writeHead: (status: number) => { res.status = status },
      status: 0,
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

test('路由：GET /groups/agents 回 agents[]；POST /groups/agent/invite 原样转桥', async () => {
  const h = harness()
  try {
    const { bridge, calls } = stubAgentBridge()
    const handlers = groupsHandlers({ groups: h.groups, agents: bridge, log: () => {} })
    const list = handlers.find((row) => row.path === GROUPS_AGENTS_ROUTE)!
    const got = await invoke(list.handler as never, 'GET', GROUPS_AGENTS_ROUTE)
    assert.equal(got.status, 200)
    assert.equal(got.body.ok, true)
    assert.equal(got.body.agents.length, 2)
    assert.equal(got.body.agents[1].agent, 'minimax')
    assert.equal(got.body.agents[1].transport, 'cli')

    const invite = handlers.find((row) => row.path === GROUPS_AGENT_INVITE_ROUTE)!
    const posted = await invoke(invite.handler as never, 'POST', GROUPS_AGENT_INVITE_ROUTE, {
      groupId: 'g1', agent: 'qoder', cwd: 'D:/proj', name: 'Q', resumeKey: 's-1',
    })
    assert.equal(posted.body.ok, true)
    const sent = calls.find((row) => row.fn === 'inviteAgent')!.args as Record<string, unknown>
    assert.equal(sent.agent, 'qoder')
    assert.equal(sent.resumeKey, 's-1')

    const badAgent = await invoke(invite.handler as never, 'POST', GROUPS_AGENT_INVITE_ROUTE, { groupId: 'g1', agent: 'x', cwd: 'D:/p' })
    assert.equal(badAgent.body.ok, false)
  } finally { rmSync(h.dir, { recursive: true, force: true }) }
})
