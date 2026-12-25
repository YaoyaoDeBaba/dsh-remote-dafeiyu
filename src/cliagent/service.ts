/**
 * cliagent/service —— CLI 外部成员（minimax / qoder）的投递与观测（2026-12-10，206）。
 *
 * 与 codex 的差别只有一处：**没有 turn 通道可 steer**——一回合 = 一个 CLI 进程。
 * 所以每个成员一个出站桶：
 * - 空闲 ⇒ 合并窗口（默认 400ms）后起一个进程，stdin 写整段；
 * - 运行中 ⇒ 继续累积；进程结束后立刻把待投内容合并成下一回合（绝不吞）；
 * - 超时 ⇒ 杀进程树 + 消息留在桶里 + 标记 blocked（不自动重试，等下一条消息或人工）；
 * - CLI 不存在/未登录 ⇒ 永久（停重试 + 标记 delivery-dead + 一条审计）；
 * - 非零退出/坏 JSON ⇒ 暂时（有界退避，缺省 3 次，5s/15s/45s），超限转永久。
 *
 * 观测行格式（冻结契约 206#4）：
 * 【MiniMax 观测·回合】回合结束：completed · 3.6s · 失败 0
 * 模型回退（served != requested）与超时杀树留痕都追加在同一行里。
 */
import path from 'node:path'
import { shortId, externalAgentOf, type AgentInfo, type Groups, type GroupMember, type GroupRecord } from '../groups/service.js'
import type { CliAdapter, CliAuthState, CliFailure, CliProbeResult, CliRunOutcome, CliRunner } from './types.js'
import { isPermanentFailureKind, sameModel } from './types.js'

const PROBE_TTL_MS = 5 * 60_000
/**
 * 登录态缓存（207）：比 --version 长得多（30 分钟）——print 探针虽然只发一个最小串，
 * 但它是一个真回合（已登录时），面板每次刷新都探一遍等于白烧额度。
 */
const AUTH_TTL_MS = 30 * 60_000
const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const
const APPROVAL_POLICIES = ['untrusted', 'on-request', 'never'] as const

export type CliSandboxMode = (typeof SANDBOX_MODES)[number]
export type CliApprovalPolicy = (typeof APPROVAL_POLICIES)[number]

export interface CliEffectivePolicy {
  model: string
  effort: string
  sandbox: CliSandboxMode
  approvalPolicy: CliApprovalPolicy
  writableRoots: string[]
}

export interface CliAgentServiceOptions {
  getGroups: () => Groups | undefined
  adapters: ReadonlyArray<CliAdapter>
  runner: CliRunner
  /** 合并窗口（毫秒）：同一窗口内多条群消息合并成一次 CLI 运行。 */
  idleBatchMs?: number
  retryMax?: number
  retryBackoffMs?: number
  /** CLI 自己的超时（秒，minimax --timeout；qoder 无此参数但仍是墙钟基准）。 */
  timeoutSec?: number
  maxSteps?: number
  schedule?: (fn: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
  now?: () => number
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

interface MemberState {
  groupId: string
  sessionId: string
  pending: string[]
  running: boolean
  /** 超时/blocked 后置 true：不自动重试，等下一条消息或人工。 */
  blocked: boolean
  /** 人工叫停：当前回合的结果要丢弃，且不自动重试。 */
  interrupted: boolean
  attempts: number
  pid?: number
  timer?: unknown
  retryMax: number
  retryBackoffMs: number
}

export interface CliDeliverOptions {
  /** 与 codex 同形（群 meta 可调）；CLI 只用到 retryMax/retryBackoffMs。 */
  mergeWaitMs?: number
  retryMax?: number
  retryBackoffMs?: number
}

export interface CliInviteInput {
  groupId: string
  agent: 'minimax' | 'qoder' | 'codebuddy' | 'grok' | 'kimiwork'
  cwd: string
  name?: string
  label?: string
  role?: string
  model?: string
  effort?: string
  sandbox?: string
  approvalPolicy?: string
  writableRoots?: string[]
  resumeKey?: string
}

export interface CliPolicyInput {
  groupId: string
  memberId: string
  model?: string
  effort?: string
  sandbox?: string
  approvalPolicy?: string
  writableRoots?: string[]
}

function randomId(): string {
  const uuid = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.()
  return (uuid ?? String(Date.now()) + Math.random().toString(36).slice(2, 8)).replace(/-/g, '').slice(0, 10)
}

function cleanRoots(roots: ReadonlyArray<string> | undefined): string[] {
  const out: string[] = []
  for (const raw of roots ?? []) {
    const one = String(raw ?? '').trim()
    if (one !== '' && !out.some((row) => row.toLowerCase() === one.toLowerCase())) out.push(one)
  }
  return out
}

/** 把长回答切成 ≤4000 字的群消息（groups.post 的上限；不切就等于把后半段丢掉）。 */
export function chunkText(text: string, limit = 3_800): string[] {
  const raw = String(text ?? '')
  if (raw.length <= limit) return raw.trim() === '' ? [] : [raw]
  const out: string[] = []
  let rest = raw
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit)
    if (cut < limit / 2) cut = limit
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim() !== '') out.push(rest)
  return out
}

export class CliAgentsService {
  private readonly opts: CliAgentServiceOptions
  private readonly adapters = new Map<string, CliAdapter>()
  private readonly states = new Map<string, MemberState>()
  private readonly probeCache = new Map<string, { at: number; probe: CliProbeResult }>()
  /** 登录态缓存（207）：只在 adapter 有 authProbeArgv 时才写。 */
  private readonly authCache = new Map<string, { at: number; state: CliAuthState }>()
  private readonly schedule: (fn: () => void, ms: number) => unknown
  private readonly cancel: (handle: unknown) => void
  private stopped = false

  constructor(options: CliAgentServiceOptions) {
    this.opts = options
    for (const adapter of options.adapters) this.adapters.set(adapter.id, adapter)
    this.schedule = options.schedule ?? ((fn, ms) => {
      const handle = setTimeout(fn, Math.max(0, ms))
      try {
        ;(handle as { unref?: () => void }).unref?.()
      } catch {
        /* 环境没有 unref 就算了 */
      }
      return handle
    })
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  agentIds(): string[] {
    return [...this.adapters.keys()]
  }

  hasAgent(agent: string): boolean {
    return this.adapters.has(agent)
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  private adapterFor(agent: string): CliAdapter | undefined {
    return this.adapters.get(agent)
  }

  private groups(): Groups | undefined {
    return this.opts.getGroups()
  }

  private memberOf(groupId: string, sessionId: string): { group: GroupRecord; member: GroupMember } | undefined {
    const group = this.groups()?.get(groupId)
    if (group === undefined) return undefined
    const member = group.members.find((row) => row.sessionId === sessionId)
    return member === undefined ? undefined : { group, member }
  }

  /** 按全 id / 短号 / 显示名定位成员（与 codex service 同一套口径）。 */
  findMember(groupId: string, memberId: string): { group: GroupRecord; member: GroupMember } | undefined {
    const group = this.groups()?.get(groupId)
    if (group === undefined) return undefined
    const want = String(memberId ?? '').trim()
    const member =
      group.members.find((row) => row.sessionId === want) ??
      group.members.find((row) => shortId(row.sessionId) === want) ??
      group.members.find((row) => row.label === want)
    return member === undefined ? undefined : { group, member }
  }

  /** 这个成员属于哪个外部 agent（给 bridge 分流用；DSH 成员返回 undefined）。 */
  agentOfMember(groupId: string, memberId: string): 'codex' | 'minimax' | 'qoder' | 'codebuddy' | 'grok' | 'kimiwork' | undefined {
    const found = this.findMember(groupId, memberId)
    return found === undefined ? undefined : externalAgentOf(found.member)
  }

  effectivePolicy(member: GroupMember, adapter: CliAdapter): CliEffectivePolicy {
    const cfg: { model?: string; effort?: string; sandbox?: string; approvalPolicy?: string; writableRoots?: string[] } =
      member.codex ?? {}
    return {
      model: String(cfg.model ?? '').trim() || adapter.defaultModel,
      effort: String(cfg.effort ?? '').trim() || adapter.defaultEffort,
      sandbox: (cfg.sandbox ?? 'danger-full-access') as CliSandboxMode,
      approvalPolicy: (cfg.approvalPolicy ?? 'never') as CliApprovalPolicy,
      writableRoots: cleanRoots(cfg.writableRoots),
    }
  }

  /** AgentInfo：available/version 用 --version 探；缓存 5 分钟（失败也缓存，别每轮都探）。 */
  async listAgents(): Promise<AgentInfo[]> {
    return await Promise.all([...this.adapters.values()].map(async (adapter) => await this.agentInfo(adapter)))
  }

  /**
   * 登录态（207）：adapter 没给 authProbeArgv 就**不探也不出字段**（老 agent 的 AgentInfo 一字不动）；
   * 给了就缓存 30 分钟——print 探针已登录时是一个真回合，别让面板刷新把它刷成烧额度。
   */
  private async authStateOf(adapter: CliAdapter): Promise<CliAuthState | undefined> {
    if (adapter.authProbeArgv === undefined || adapter.authProbeArgv.length === 0) return undefined
    const cached = this.authCache.get(adapter.id)
    if (cached !== undefined && this.now() - cached.at < AUTH_TTL_MS) return cached.state
    let state: CliAuthState = 'unknown'
    try {
      state = (await this.opts.runner.probeAuth?.(adapter)) ?? 'unknown'
    } catch {
      state = 'unknown'
    }
    this.authCache.set(adapter.id, { at: this.now(), state })
    return state
  }

  async agentInfo(adapter: CliAdapter): Promise<AgentInfo> {
    let probe = this.probeCache.get(adapter.id)
    if (probe === undefined || this.now() - probe.at >= PROBE_TTL_MS) {
      let result: CliProbeResult
      try {
        result = await this.opts.runner.probe(adapter)
      } catch {
        result = { available: false, version: '', exe: '' }
      }
      probe = { at: this.now(), probe: result }
      this.probeCache.set(adapter.id, probe)
    }
    const auth = await this.authStateOf(adapter)
    return {
      agent: adapter.id,
      label: adapter.label,
      available: probe.probe.available,
      version: probe.probe.version,
      exe: probe.probe.exe,
      defaultModel: adapter.defaultModel,
      models: adapter.models.map((row) => ({ ...row })),
      defaultEffort: adapter.defaultEffort,
      efforts: [...adapter.efforts],
      installHint: adapter.installHint,
      transport: 'cli',
      capabilities: { ...adapter.capabilities },
      ...(auth === undefined ? {} : { auth }),
    }
  }

  /**
   * 群 → CLI：入桶并立刻返回（真正的进程异步起，绝不阻塞群投递）。
   * blocked（上次超时）后来新消息 ⇒ 解除 blocked 并把保留的消息一起投。
   */
  deliver(groupId: string, member: GroupMember, text: string, options?: CliDeliverOptions): { ok: boolean; queued?: boolean; message?: string } {
    if (this.stopped) return { ok: false, message: 'CLI 外部成员接入已停止。' }
    if (member.kind !== 'codex' || member.codex === undefined) {
      return { ok: false, message: '这个成员不是外部成员。' }
    }
    const agent = externalAgentOf(member)
    const adapter = this.adapterFor(agent)
    if (adapter === undefined) return { ok: false, message: '这个外部成员不是 CLI 成员（' + agent + '），走 codex 通道。' }
    if (member.deliverState === 'delivery-dead') {
      return { ok: false, message: '该外部成员投递已停用（' + (member.deliverReason ?? '永久失败') + '）：重新入群或换会话后再投。' }
    }
    const state = this.stateOf(groupId, member.sessionId)
    if (options?.retryMax !== undefined) state.retryMax = Math.max(0, Math.round(options.retryMax))
    if (options?.retryBackoffMs !== undefined) state.retryBackoffMs = Math.max(0, Math.round(options.retryBackoffMs))
    if (state.blocked) {
      state.blocked = false
      state.attempts = 0
    }
    state.pending.push(text)
    if (!state.running && state.timer === undefined) this.scheduleFlush(state, this.opts.idleBatchMs ?? 400)
    const inFlight = state.running
    return {
      ok: true,
      queued: true,
      message: inFlight
        ? adapter.label + ' 回合运行中：消息已入合并桶（回合结束后合并成下一回合，绝不丢）'
        : '已入 ' + adapter.label + ' 合并桶（' + (this.opts.idleBatchMs ?? 400) + 'ms 窗口）',
    }
  }

  private stateOf(groupId: string, sessionId: string): MemberState {
    const key = groupId + '|' + sessionId
    let state = this.states.get(key)
    if (state === undefined) {
      state = {
        groupId,
        sessionId,
        pending: [],
        running: false,
        blocked: false,
        interrupted: false,
        attempts: 0,
        retryMax: this.opts.retryMax ?? 3,
        retryBackoffMs: this.opts.retryBackoffMs ?? 5_000,
      }
      this.states.set(key, state)
    }
    return state
  }

  private scheduleFlush(state: MemberState, delayMs: number): void {
    if (this.stopped) return
    if (state.timer !== undefined) {
      this.cancel(state.timer)
      state.timer = undefined
    }
    state.timer = this.schedule(() => {
      state.timer = undefined
      void this.flush(state.groupId + '|' + state.sessionId)
    }, Math.max(0, delayMs))
  }

  /** 合并投递的一回合（测试可直接 await；正常由定时器触发）。 */
  async flush(key: string): Promise<{ ok: boolean; message?: string }> {
    const state = this.states.get(key)
    if (state === undefined || state.running || state.pending.length === 0) return { ok: true }
    if (state.blocked) return { ok: false, message: 'CLI 外部成员处于 blocked（上次超时/等待输入）：发新消息或人工重试。' }
    const found = this.memberOf(state.groupId, state.sessionId)
    if (found === undefined) {
      state.pending = []
      return { ok: false, message: '成员已不在群里，待投消息已清空。' }
    }
    const { group, member } = found
    const adapter = this.adapterFor(externalAgentOf(member))
    if (adapter === undefined) {
      state.pending = []
      return { ok: false, message: '成员的 agent 类型不认识，待投消息已清空。' }
    }
    state.running = true
    if (state.timer !== undefined) {
      this.cancel(state.timer)
      state.timer = undefined
    }
    const text = state.pending.splice(0).join('\n\n')
    const policy = this.effectivePolicy(member, adapter)
    const timeoutSec = Math.max(1, Math.round(Number(this.opts.timeoutSec ?? 600)))
    const maxSteps = Math.max(1, Math.round(Number(this.opts.maxSteps ?? 60)))
    let outcome: CliRunOutcome
    try {
      outcome = await this.opts.runner.run(adapter, {
        prompt: text,
        cwd: member.codex?.cwd ?? '',
        model: policy.model,
        effort: policy.effort,
        ...(member.codex?.sessionKey === undefined ? {} : { sessionKey: member.codex.sessionKey }),
        timeoutSec,
        maxSteps,
        timeoutMs: (timeoutSec + 15) * 1_000,
        onSpawn: (pid) => {
          state.pid = pid
        },
      })
    } catch (error) {
      outcome = {
        status: 'failed',
        ok: false,
        output: '',
        durationMs: 0,
        error: String((error as Error)?.message ?? error).slice(0, 200),
        failure: { kind: 'transient', code: 'runner-crashed', reason: '运行器异常：' + String((error as Error)?.message ?? error).slice(0, 160) },
      }
    }
    state.pid = undefined
    state.running = false

    // 会话续接键写回（首回合 CLI 才会分配 sessionId）
    if (outcome.sessionId !== undefined && outcome.sessionId.trim() !== '' && outcome.sessionId !== member.codex?.sessionKey) {
      this.groups()?.setExternalSession({ id: state.groupId, sessionId: state.sessionId, sessionKey: outcome.sessionId })
    }

    if (state.interrupted) {
      state.interrupted = false
      this.postObservation(group.id, member, adapter, outcome, policy.model, '已被用户叫停')
      return { ok: false, message: '回合已被叫停。' }
    }

    if (outcome.status === 'timeout') {
      // blocked 处置：消息保留、不自动重试；下一条消息会解除并连同保留内容重投
      state.pending.unshift(text)
      state.blocked = true
      state.attempts = 0
      this.postObservation(group.id, member, adapter, outcome, policy.model)
      this.postSystem(
        group.id,
        member,
        '【' + adapter.label + ' 投递·超时】外部成员「' + this.nameOf(member) + '」一回合超时，已杀进程树（' +
          (outcome.kill?.action ?? '无杀进程留痕') + '）；消息保留 ' + state.pending.length + ' 条，发新消息或重新 @ 后再试。',
      )
      return { ok: false, message: outcome.error ?? 'CLI 回合超时' }
    }

    if (outcome.status === 'completed') {
      state.attempts = 0
      const answer = String(outcome.output ?? '')
      if (answer.trim() !== '') this.postAnswer(group.id, member, answer)
      this.postObservation(group.id, member, adapter, outcome, policy.model)
      if (state.pending.length > 0) this.scheduleFlush(state, 0)
      return { ok: true }
    }

    // failed / blocked
    const failure: CliFailure = outcome.failure ?? { kind: 'transient', code: 'run-failed', reason: outcome.error ?? 'CLI 回合失败' }
    if (failure.kind === 'blocked') {
      state.pending.unshift(text)
      state.blocked = true
      this.postObservation(group.id, member, adapter, outcome, policy.model)
      this.postSystem(
        group.id,
        member,
        '【' + adapter.label + ' 投递·等待】外部成员「' + this.nameOf(member) + '」回合停在等待输入（blocked）：消息保留 ' +
          state.pending.length + ' 条，发新消息或人工处理后重试。',
      )
      return { ok: false, message: failure.reason }
    }

    this.postObservation(group.id, member, adapter, outcome, policy.model)
    /* 未登录（207）：和 permanent 一样停重投，但必须把「怎么登录」写进审计——
     * 用户能自己修好，一句笼统的「永久失败」等于让人去猜。 */
    if (failure.kind === 'unauthenticated') {
      const hint = failure.loginHint ?? adapter.loginHint ?? adapter.installHint
      this.markDead(group.id, member, adapter, failure.reason, state.pending.length + 1, hint)
      state.pending = []
      state.attempts = 0
      return { ok: false, message: failure.reason + '（' + hint + '）' }
    }
    if (failure.kind === 'permanent') {
      this.markDead(group.id, member, adapter, failure.reason, state.pending.length + 1)
      state.pending = []
      state.attempts = 0
      return { ok: false, message: failure.reason }
    }

    // transient：有界退避
    state.attempts += 1
    if (state.attempts > state.retryMax) {
      const reason = failure.reason + '（重试 ' + state.retryMax + ' 次仍失败，转永久处置）'
      this.markDead(group.id, member, adapter, reason, state.pending.length + 1)
      state.pending = []
      state.attempts = 0
      return { ok: false, message: reason }
    }
    state.pending.unshift(text)
    const delay = Math.max(0, state.retryBackoffMs) * Math.pow(3, state.attempts - 1)
    this.groups()?.noteMemberDelivery({
      id: group.id,
      sessionId: member.sessionId,
      state: 'retrying',
      reason: failure.reason,
      text:
        '【' + adapter.label + ' 投递·重试】外部成员「' + this.nameOf(member) + '」第 ' + state.attempts + '/' + state.retryMax +
        ' 次失败（' + failure.reason + '），消息保留，' + Math.round(delay / 1000) + 's 后重试。',
    })
    this.scheduleFlush(state, delay)
    return { ok: false, message: failure.reason }
  }

  private nameOf(member: GroupMember): string {
    return member.label?.trim() || shortId(member.sessionId)
  }

  private postSystem(groupId: string, member: GroupMember, text: string): void {
    void this.groups()?.post({ id: groupId, from: member.sessionId, text, kind: 'system' })
  }

  /** 回答（agentMessage）代投群主：hub-and-spoke 与往返闸都由 groups.post 统一处理。 */
  private postAnswer(groupId: string, member: GroupMember, answer: string): void {
    const groups = this.groups()
    if (groups === undefined) return
    const chunks = chunkText(answer)
    void (async () => {
      for (const chunk of chunks) {
        const posted = await groups.post({ id: groupId, from: member.sessionId, text: chunk, kind: 'agent' })
        if (!posted.ok) {
          this.opts.log('CLI 成员回答没投出去', { groupId, sessionId: member.sessionId, message: String(posted.message ?? '').slice(0, 160) })
          break
        }
      }
    })()
  }

  private postObservation(
    groupId: string,
    member: GroupMember,
    adapter: CliAdapter,
    outcome: CliRunOutcome,
    requestedModel: string,
    override?: string,
  ): void {
    const seconds = ((outcome.durationMs || 0) / 1000).toFixed(1)
    const status = outcome.status === 'completed' ? 'completed' : outcome.status === 'failed' ? 'failed' : 'blocked'
    const failed = status === 'completed' ? 0 : 1
    let line = '【' + adapter.label + ' 观测·回合】回合结束：' + status + ' · ' + seconds + 's · 失败 ' + failed
    if (!sameModel(requestedModel, outcome.servedModel)) {
      line += ' · 模型回退 请求 ' + requestedModel + ' → 实跑 ' + String(outcome.servedModel) + '（model_fallback）'
    }
    if (outcome.status === 'timeout' || outcome.status === 'blocked') {
      line += outcome.kill !== undefined
        ? ' · 超时已杀进程树（' + outcome.kill.action + ' · 墙钟 ' + seconds + 's）'
        : ' · ' + (override ?? outcome.error ?? '回合停在 blocked')
    } else if (status === 'failed') {
      line += ' · ' + String(override ?? outcome.error ?? outcome.failure?.reason ?? '未知失败').slice(0, 160)
    }
    this.postSystem(groupId, member, line)
  }

  private markDead(
    groupId: string,
    member: GroupMember,
    adapter: CliAdapter,
    reason: string,
    dropped: number,
    loginHint?: string,
  ): void {
    const tail =
      loginHint === undefined || loginHint.trim() === ''
        ? '。已清空待投 ' + dropped + ' 条；用 group_invite_agent 重新入群或换会话后再投。'
        : '。已清空待投 ' + dropped + ' 条；**怎么修**：' + loginHint.trim() + '——登录成功后把这条消息重投一次即可（或 group_invite_agent 重新入群）。'
    this.groups()?.noteMemberDelivery({
      id: groupId,
      sessionId: member.sessionId,
      state: 'delivery-dead',
      reason,
      dropped,
      text:
        '【' + adapter.label + ' 投递·' + (loginHint === undefined || loginHint.trim() === '' ? '永久失败' : '未登录') +
        '】外部成员「' + this.nameOf(member) + '」投递已停用，不再重试：' + reason + tail,
    })
  }

  /**
   * 改名（206，CLI 版）：CLI 没有外部线程名可同步，只改群里的显示名（groups.setMemberLabel 落盘+审计）。
   * 与 codex 的「两边同步」不同：这里 threadId = member.sessionId，改名不影响投递/续接。
   */
  async renameMember(input: { groupId: string; memberId: string; name: string }): Promise<{
    ok: boolean
    threadId?: string
    name?: string
    message?: string
  }> {
    const groups = this.groups()
    if (groups === undefined) return { ok: false, message: '群服务没起来，改不了外部成员名。' }
    const found = this.findMember(input.groupId, input.memberId)
    if (found === undefined) return { ok: false, message: '这个成员不在群里。' }
    const { group, member } = found
    if (this.adapterFor(externalAgentOf(member)) === undefined) {
      return { ok: false, message: '这个成员不是 CLI 外部成员（codex 走 group_codex_rename）。' }
    }
    const name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (name === '') return { ok: false, message: '名字不能为空（1~40 字）。' }
    const synced = groups.setMemberLabel({ id: group.id, sessionId: member.sessionId, label: name })
    if (!synced.ok) return { ok: false, message: synced.message ?? '群里的显示名没写进去。' }
    return { ok: true, threadId: member.sessionId, name }
  }

  /** 叫停：无二次确认；复用同一条树杀。 */
  async interrupt(groupId: string, memberId: string): Promise<{ ok: boolean; interrupted?: boolean; terminated?: string[]; message?: string }> {
    const found = this.findMember(groupId, memberId)
    if (found === undefined) return { ok: false, message: '这个成员不在群里。' }
    const { group, member } = found
    const adapter = this.adapterFor(externalAgentOf(member))
    if (adapter === undefined) return { ok: false, message: '这个成员不是 CLI 外部成员。' }
    const state = this.states.get(group.id + '|' + member.sessionId)
    if (state === undefined || (!state.running && state.pid === undefined)) {
      this.postSystem(group.id, member, '已叫停外部成员 ' + this.nameOf(member) + '：当前无运行中回合（无需中断）。')
      return { ok: true, interrupted: false, terminated: [] }
    }
    state.interrupted = true
    if (state.timer !== undefined) {
      this.cancel(state.timer)
      state.timer = undefined
    }
    const pid = state.pid
    if (pid === undefined) {
      this.postSystem(group.id, member, '已叫停外部成员 ' + this.nameOf(member) + '：回合已中断（进程 pid 尚未拿到）。')
      return { ok: true, interrupted: true, terminated: [] }
    }
    let action = 'taskkill /PID ' + pid + ' /T /F'
    try {
      const trace = await this.opts.runner.killTree(pid)
      action = trace.action
    } catch (error) {
      action = '杀进程树失败：' + String((error as Error)?.message ?? error).slice(0, 120)
    }
    this.postSystem(group.id, member, '已叫停外部成员 ' + this.nameOf(member) + '：回合已中断（' + action + '）。')
    return { ok: true, interrupted: true, terminated: [String(pid)] }
  }

  /** 成员退群/被移出：清桶 + 杀在跑进程；返回被清空的待投条数。 */
  onMemberRemoved(groupId: string, member: GroupMember): { dropped: number } {
    const key = groupId + '|' + member.sessionId
    const state = this.states.get(key)
    if (state === undefined) return { dropped: 0 }
    const dropped = state.pending.length
    if (state.timer !== undefined) {
      this.cancel(state.timer)
      state.timer = undefined
    }
    if (state.pid !== undefined) {
      void this.opts.runner.killTree(state.pid).catch(() => undefined)
    }
    this.states.delete(key)
    this.opts.log('CLI 外部成员退群，清空合并桶', { groupId, sessionId: member.sessionId, dropped })
    return { dropped }
  }

  /** 邀请 CLI 成员（校验 cwd/model/effort/策略 → 落成员模型 → 入群须知由 groups 发）。 */
  async inviteAgent(input: CliInviteInput): Promise<{
    ok: boolean
    sessionId?: string
    threadId?: string
    agent?: string
    mode?: 'live' | 'queue'
    policy?: CliEffectivePolicy
    message?: string
  }> {
    const groups = this.groups()
    if (groups === undefined) return { ok: false, message: '群服务没起来，拉不了外部成员。' }
    const adapter = this.adapterFor(input.agent)
    if (adapter === undefined) return { ok: false, message: '不认识的 CLI agent：' + String(input.agent) }
    const cwd = String(input.cwd ?? '').trim()
    if (cwd === '' || !path.isAbsolute(cwd)) return { ok: false, message: 'cwd 必须是绝对路径（外部成员的工作目录 = 执行边界）。' }
    const checked = this.validatePolicy(adapter, input)
    if (checked.ok !== true || checked.policy === undefined) return { ok: false, message: checked.message ?? '策略校验失败。' }
    const policy = checked.policy
    const label = String(input.name ?? input.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || adapter.label + ' 外援'
    let sessionId = input.agent + '-' + randomId()
    for (let i = 0; i < 5 && groups.get(input.groupId)?.members.some((row) => row.sessionId === sessionId) === true; i += 1) {
      sessionId = input.agent + '-' + randomId()
    }
    const invited = await groups.inviteCliAgent({
      id: input.groupId,
      agent: input.agent,
      sessionId,
      sessionKey: String(input.resumeKey ?? '').trim(),
      cwd,
      label,
      ...(input.role === undefined ? {} : { role: input.role }),
      model: policy.model,
      effort: policy.effort,
      sandbox: policy.sandbox,
      approvalPolicy: policy.approvalPolicy,
      ...(policy.writableRoots.length === 0 ? {} : { writableRoots: policy.writableRoots }),
    })
    if (!invited.ok || invited.sessionId === undefined) return { ok: false, message: invited.message ?? '入群失败。' }
    return { ok: true, sessionId: invited.sessionId, threadId: invited.sessionId, agent: input.agent, mode: 'live', policy }
  }

  /** 改策略：只写给了的字段（与 codex 205 同口径），运行时下一回合读新值。 */
  async setPolicy(input: CliPolicyInput): Promise<{
    ok: boolean
    threadId?: string
    policy?: CliEffectivePolicy
    message?: string
  }> {
    const groups = this.groups()
    if (groups === undefined) return { ok: false, message: '群服务没起来，改不了策略。' }
    const found = this.findMember(input.groupId, input.memberId)
    if (found === undefined) return { ok: false, message: '这个成员不在群里。' }
    const { group, member } = found
    const adapter = this.adapterFor(externalAgentOf(member))
    if (adapter === undefined) return { ok: false, message: '这个成员不是 CLI 外部成员。' }
    const hasAny =
      input.model !== undefined || input.effort !== undefined || input.sandbox !== undefined ||
      input.approvalPolicy !== undefined || input.writableRoots !== undefined
    if (!hasAny) return { ok: false, message: '至少给一个：model / effort / sandbox / approvalPolicy / writableRoots。' }
    const current = this.effectivePolicy(member, adapter)
    const merged = {
      ...current,
      ...(input.model === undefined ? {} : { model: String(input.model).trim() }),
      ...(input.effort === undefined ? {} : { effort: String(input.effort).trim() }),
      ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox as CliSandboxMode }),
      ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy as CliApprovalPolicy }),
      ...(input.writableRoots === undefined ? {} : { writableRoots: cleanRoots(input.writableRoots) }),
    }
    const checked = this.normalizePolicy(adapter, merged)
    if (checked.ok !== true || checked.policy === undefined) return { ok: false, message: checked.message ?? '策略校验失败。' }
    const policy = checked.policy
    const authorization =
      policy.sandbox === 'danger-full-access'
        ? '用户 standing 授权：CLI 外部成员默认全开（--permission full），除非显式指定限制档'
        : '用户经 group_agent_policy 显式指定限制档（' + policy.sandbox + '；CLI 进程权限仍按 --permission full）'
    const updated = groups.setCodexPolicy({
      id: group.id,
      sessionId: member.sessionId,
      ...(input.model === undefined ? {} : { model: policy.model }),
      ...(input.effort === undefined ? {} : { effort: policy.effort }),
      ...(input.sandbox === undefined ? {} : { sandbox: policy.sandbox }),
      ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: policy.approvalPolicy }),
      ...(input.writableRoots === undefined ? {} : { writableRoots: policy.writableRoots }),
      authorization,
    })
    if (!updated.ok) return { ok: false, message: updated.message }
    const fresh = groups.get(group.id)?.members.find((row) => row.sessionId === member.sessionId)
    const effective = this.effectivePolicy(fresh ?? member, adapter)
    const notes = [
      adapter.supportsEffort ? '' : '（' + adapter.label + ' 不支持推理档位：effort 只记录不传）',
      '（sandbox/approvalPolicy 只落在群记录与徽标；CLI 进程权限按固定 --permission full）',
    ].filter((one) => one !== '')
    return {
      ok: true,
      threadId: member.sessionId,
      policy: effective,
      message:
        '策略已更新：model=' + effective.model + ' · effort=' + effective.effort + ' · sandbox=' + effective.sandbox +
        ' · approvalPolicy=' + effective.approvalPolicy +
        (effective.writableRoots.length === 0 ? '' : ' · 可写根 ' + effective.writableRoots.join(', ')) +
        notes.join('') + '（下一回合生效）',
    }
  }

  private validatePolicy(
    adapter: CliAdapter,
    input: { model?: string; effort?: string; sandbox?: string; approvalPolicy?: string; writableRoots?: string[] },
  ): { ok: boolean; policy?: CliEffectivePolicy; message?: string } {
    const merged: CliEffectivePolicy = {
      model: String(input.model ?? '').trim() || adapter.defaultModel,
      effort: String(input.effort ?? '').trim() || adapter.defaultEffort,
      sandbox: (input.sandbox ?? 'danger-full-access') as CliSandboxMode,
      approvalPolicy: (input.approvalPolicy ?? 'never') as CliApprovalPolicy,
      writableRoots: cleanRoots(input.writableRoots),
    }
    return this.normalizePolicy(adapter, merged)
  }

  private normalizePolicy(
    adapter: CliAdapter,
    policy: CliEffectivePolicy,
  ): { ok: boolean; policy?: CliEffectivePolicy; message?: string } {
    if (!(SANDBOX_MODES as readonly string[]).includes(policy.sandbox)) {
      return { ok: false, message: 'sandbox 只认 read-only / workspace-write / danger-full-access（缺省 danger-full-access＝全开）。' }
    }
    if (!(APPROVAL_POLICIES as readonly string[]).includes(policy.approvalPolicy)) {
      return { ok: false, message: 'approvalPolicy 只认 untrusted / on-request / never（缺省 never）。' }
    }
    for (const root of policy.writableRoots) {
      if (!path.isAbsolute(root)) return { ok: false, message: '可写根要绝对路径（例如 D:\\work\\proj），收到的是「' + root + '」。' }
    }
    const models = adapter.models
    let model = policy.model
    // 208：空模型＝「走 CLI 自己的默认」（CodeBuddy 就是这样，不传 --model 才有自定义模型）。
    // 只要 adapter 的 defaultModel 也是空串，就允许留空，别再拿空串去列表里撞。
    if (model === '' && adapter.defaultModel === '') {
      // 留空合法：buildInvocation 不会追加 --model
    } else if (models.length > 0) {
      const hit =
        models.find((row) => row.id === model) ??
        models.find((row) => row.id.toLowerCase() === model.toLowerCase()) ??
        models.find((row) => (row.id.split('/').pop() ?? '').toLowerCase() === (model.split('/').pop() ?? '').toLowerCase())
      if (hit === undefined) {
        return { ok: false, message: '模型「' + model + '」不在 ' + adapter.label + ' 可用列表里。可用：' + models.map((row) => row.id).join(' / ') }
      }
      model = hit.id
    }
    let effort = policy.effort
    // 208：同理——空 effort＝不传 --effort（走 CLI 默认档）。
    if (effort === '' && adapter.defaultEffort === '') {
      // 留空合法
    } else if (adapter.supportsEffort && adapter.efforts.length > 0) {
      const hit = adapter.efforts.find((one) => one.toLowerCase() === effort.toLowerCase())
      if (hit === undefined) {
        return { ok: false, message: 'effort「' + effort + '」不在 ' + adapter.label + ' 可选档位里。可用：' + adapter.efforts.join(' / ') }
      }
      effort = hit
    }
    return { ok: true, policy: { ...policy, model, effort } }
  }

  /** 测试/面板观测用。 */
  snapshot(): { members: Array<{ groupId: string; sessionId: string; pending: number; running: boolean; blocked: boolean; attempts: number; pid?: number }> } {
    return {
      members: [...this.states.values()].map((state) => ({
        groupId: state.groupId,
        sessionId: state.sessionId,
        pending: state.pending.length,
        running: state.running,
        blocked: state.blocked,
        attempts: state.attempts,
        ...(state.pid === undefined ? {} : { pid: state.pid }),
      })),
    }
  }

  /** 幂等停机：清计时器 + 杀在跑进程（别留孤儿 CLI）。 */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const state of this.states.values()) {
      if (state.timer !== undefined) {
        try {
          this.cancel(state.timer)
        } catch {
          /* 停机不许抛 */
        }
      }
      if (state.pid !== undefined) void this.opts.runner.killTree(state.pid).catch(() => undefined)
    }
    this.states.clear()
  }
}
