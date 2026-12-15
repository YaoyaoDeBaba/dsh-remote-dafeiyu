/**
 * codex/transport —— 线程管理 + 合并投递 + 叫停（2026-12-08，199）。
 *
 * 用户修正②（覆盖初版 60s 冷却方案）：codex 投递对**取消冷却、消息合并、绝不吞**——
 * 每 (群, codex成员) 一个出站桶：
 * - turn 空闲 → 短合批窗口（默认 400ms，可配）后合并成一次 turn/start；
 * - turn 运行中 → 累积，turn/completed 时或最长等待 maxWaitMs（默认 30s，可配）时
 *   合并成**一条 turn/steer** 投出（turn 恰好结束则降级 turn/start）；
 * - 任何消息不得丢弃：flush 失败（断线等）原样留在桶里重试，并经 onError 报中文错。
 *
 * 叫停（修正③）：**无二次确认**——interrupt 直接 turn/interrupt；
 * 有跑飞命令（item/started 里带 processId 的 commandExecution）时顺手 command/exec/terminate。
 *
 * 连接用 CodexConnectionLike（测试注入假连接）；计时器可注入，判据不真等 30s。
 */
import type { CodexConnectionLike, CodexMemberConfig, CodexPolicy, CodexThreadItem, CodexTurnSummary } from './types.js'
import {
  CODEX_IDLE_BATCH_MS,
  CODEX_MAX_WAIT_MS,
  CODEX_QUEUE_LOCKED_TEXT,
  CODEX_RETRY_BACKOFF_DEFAULT,
  CODEX_RETRY_MAX_DEFAULT,
  DEFAULT_CODEX_EFFORT,
  DEFAULT_CODEX_POLICY,
} from './types.js'
import { sandboxPolicyPayload, workspaceWriteConfig } from './config.js'
import type { QueueResult } from './queue.js'

export type TimerHandle = ReturnType<typeof setTimeout>

export interface TransportOptions {
  connection: CodexConnectionLike
  maxWaitMs?: number
  idleBatchMs?: number
  /** 暂时失败重试上限/退避基数（204 缺省 3 / 5000ms；群 meta 可在 deliver 时按桶覆盖）。 */
  retryMax?: number
  retryBackoffMs?: number
  schedule?: (fn: () => void, ms: number) => TimerHandle
  cancel?: (handle: TimerHandle) => void
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** flush 失败（每次尝试）：消息保留在桶里，这里报中文错（service 只记日志，审计走 onDeliveryState 合并）。 */
  onError?: (bucketKey: string, message: string) => void
  /**
   * 投递健康度事件（204）：重试 / 桌面占用 / 永久停用 / 恢复。
   * service 据此写**合并后**的 system 审计（同成员同原因 60s 窗口一条）并标记成员状态。
   */
  onDeliveryState?: (bucketKey: string, event: DeliveryStateEvent) => void
  onItem?: (threadId: string, item: CodexThreadItem) => void
  onTurnCompleted?: (threadId: string, turn: CodexTurnSummary) => void
  /**
   * queue 只递话通道（2026-12-08 用户拍板 4）：start.ts 用 codex queue --thread 接上。
   * 缺失时 queue 线程 flush 报中文错、消息留桶（绝不吞）。
   */
  sendQueue?: (threadId: string, text: string) => Promise<QueueResult>
}

/** thread/items/list 的一条账目（item 平铺 + 生命周期时间，schema：ThreadItemEntry）。 */
export interface CodexItemEntry {
  item: CodexThreadItem
  turnId?: string
  startedAtMs?: number | null
  completedAtMs?: number | null
}

interface ThreadState {
  cwd: string
  /** 控制模式：live 全可控；queue 桌面持锁只递话（叫停/直播/审批桥不适用）。 */
  mode: 'live' | 'queue'
  /**
   * 成员策略（205）：每 turn 的 model / sandboxPolicy / approvalPolicy 都从这里取；
   * group_codex_policy 改策略后调 setThreadPolicy —— **下一 turn 生效**，活跃 turn 不受影响。
   */
  policy: Partial<CodexPolicy>
  runningTurnId?: string
  /** 跑飞命令追踪：processId → 命令（interrupt 时 terminate 用）。 */
  runningCommands: Map<string, string>
}

interface Bucket {
  threadId: string
  items: string[]
  timer?: TimerHandle
  /** 运行中累积的最长等待计时器（first item 入桶时上弦）。 */
  maxWaitTimer?: TimerHandle
  /**
   * 本桶的最长等待（203 按群 meta codexMergeWaitMs 可配）：每次 deliver 用最新值覆盖；
   * 定时器已上弦的那一轮仍按上弦时的毫秒数走（改值从下一条消息起生效，不重排已在跑的计时器）。
   */
  maxWaitMs?: number
  /** 暂时性失败已重试次数（204；成功即清零）。 */
  attempts: number
  /** 本桶重试上限/退避基数（204 群 meta codexRetryMax / codexRetryBackoffMs 覆盖）。 */
  retryMax?: number
  retryBackoffMs?: number
  /** 桌面占用（active writer）停重试中：消息保留，等人工处置后新消息再试。 */
  blocked?: boolean
  flushing: boolean
}

export interface DeliverOutcome {
  ok: boolean
  queued?: boolean
  message?: string
}

/** 投递失败分类（204）。 */
export type DeliveryFailureKind = 'permanent' | 'blocked' | 'transient'

export interface DeliveryClassification {
  kind: DeliveryFailureKind
  /** 稳定分类码：thread-not-found / thread-archived / thread-deleted / member-removed / member-invalid / active-writer / transient */
  code: string
  /** 中文处置建议（直接进群记录与工具回执）。 */
  reason: string
}

/** 投递健康度事件（204）：transport → service 的唯一状态口。 */
export interface DeliveryStateEvent {
  state: 'retrying' | 'blocked-desktop' | 'delivery-dead' | 'recovered' | 'removed'
  kind: DeliveryFailureKind | 'recovered' | 'removed'
  reason: string
  /** 原始错误串（截断 160，审计可追）。 */
  raw?: string
  attempts?: number
  retryMax?: number
  /** 本次被清空的待投消息条数（永久处置/退群）。 */
  dropped?: number
}

/**
 * 失败分类（204，一处判据）：错误串 + 错误码集中在这里，别处不许再正则猜。
 *
 * - permanent：线程不存在 / 已归档 / 已删除 / 成员已退群 / 成员失效 ⇒ 停重试 + 清桶 + delivery-dead；
 * - blocked：active writer（桌面占用）⇒ 停自动重试 + blocked-desktop + 建议改 mode=queue（不自动切）；
 * - transient：网络/超时/进程未起 ⇒ 有界重试（默认 3 次，5s/15s/45s），超限转 permanent。
 */
const PERMANENT_RULES: Array<{ code: string; reason: string; re: RegExp }> = [
  { code: 'thread-not-found', reason: '线程不存在（thread not found）', re: /thread[\s_-]*(?:not[\s_-]*found|does[\s_-]*not[\s_-]*exist|not[\s_-]*exist)|no[\s_-]+such[\s_-]+thread|thread[\s_-]*not[\s_-]*found/i },
  { code: 'thread-archived', reason: '线程已归档（archived）', re: /thread[\s\S]{0,24}archiv|archived[\s\S]{0,24}thread/i },
  { code: 'thread-deleted', reason: '线程已删除（deleted）', re: /thread[\s\S]{0,24}delet|deleted[\s\S]{0,24}thread/i },
  { code: 'member-removed', reason: '成员已退群（不再可用）', re: /member[\s\S]{0,30}(?:removed|left|gone|missing)|not[\s\S]{0,8}a?[\s\S]{0,8}member|no[\s\S]{0,10}longer[\s\S]{0,10}in[\s\S]{0,10}group|已?被?移出|已退群/i },
  { code: 'member-invalid', reason: '成员失效（invalid/expired/disabled）', re: /invalid[\s\S]{0,12}member|member[\s\S]{0,16}(?:invalid|expired|disabled)|unknown[\s\S]{0,8}member/i },
]
const BLOCKED_RE = /active[\s_-]*writer|writer[\s_-]*conflict|thread[\s_-]*(?:locked|busy)|locked[\s_-]*by[\s_-]*(?:desktop|writer)/i
const TRANSIENT_HINT = /econnrefused|econnreset|etimedout|epipe|enotfound|eai_again|econnaborted|socket|timed?[\s_-]?out|timeout|disconnect|network|fetch[\s_-]*failed|connection[\s_-]*(?:closed|reset|refused|error)|not[\s_-]*running|process[\s_-]*not|app[\s_-]*server|spawn|unavailable|queue[\s_-]*locked|temporar/i

export function classifyDeliveryError(error: unknown): DeliveryClassification {
  const record = (error ?? {}) as { message?: unknown; code?: unknown }
  const raw = String(record.message ?? error ?? '')
  const code = typeof record.code === 'string' ? record.code : ''
  const hay = raw + ' ' + code
  for (const rule of PERMANENT_RULES) {
    if (rule.re.test(hay)) return { kind: 'permanent', code: rule.code, reason: rule.reason }
  }
  if (BLOCKED_RE.test(hay) || /active_writer|thread_busy/i.test(code)) {
    return {
      kind: 'blocked',
      code: 'active-writer',
      reason: '桌面 Codex 正占用该线程（active writer）：建议该成员改 mode=queue 只递话（不自动切），或桌面关掉该会话',
    }
  }
  // 其余都按暂时处理（网络/超时/进程未起）——有界重试兜底，别把未知错误当永久
  if (TRANSIENT_HINT.test(hay)) return { kind: 'transient', code: 'transient', reason: '网络/连接/进程暂时不可用（可重试）' }
  return { kind: 'transient', code: 'transient', reason: '投递暂时失败（' + raw.slice(0, 80) + '）' }
}

export class CodexTransport {
  private readonly conn: CodexConnectionLike
  private readonly maxWaitMs: number
  private readonly idleBatchMs: number
  private readonly schedule: (fn: () => void, ms: number) => TimerHandle
  private readonly cancel: (handle: TimerHandle) => void
  private readonly opts: TransportOptions
  private readonly threads = new Map<string, ThreadState>()
  private readonly buckets = new Map<string, Bucket>()
  /** 已停用的桶（永久失败 / 成员退群）：后续 deliver 直接拒，不再重试。 */
  private readonly closed = new Map<string, { state: 'delivery-dead' | 'removed'; reason: string; at: number }>()
  private readonly retryMax: number
  private readonly retryBackoffMs: number
  private stopped = false

  constructor(options: TransportOptions) {
    this.opts = options
    this.conn = options.connection
    this.maxWaitMs = options.maxWaitMs ?? CODEX_MAX_WAIT_MS
    this.idleBatchMs = options.idleBatchMs ?? CODEX_IDLE_BATCH_MS
    this.retryMax = options.retryMax ?? CODEX_RETRY_MAX_DEFAULT
    this.retryBackoffMs = options.retryBackoffMs ?? CODEX_RETRY_BACKOFF_DEFAULT
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms))
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle))
    this.conn.setNotificationHandler((method, params) => this.onNotification(method, params))
  }

  /** 登记线程（resume/start/queue 接入成功后调；幂等）。缺省 mode=live（老记录兼容）。 */
  registerThread(threadId: string, cwd: string, mode: 'live' | 'queue' = 'live', policy?: Partial<CodexPolicy>): void {
    const existing = this.threads.get(threadId)
    if (existing === undefined) {
      this.threads.set(threadId, { cwd, mode, policy: policy ?? {}, runningCommands: new Map() })
      return
    }
    // 已登记：只补/更新策略（重连、重启后按成员模型恢复每 turn 口径）
    if (policy !== undefined) existing.policy = policy
    if (policy !== undefined) existing.cwd = cwd
  }

  /** 改线程策略（205，group_codex_policy 落地后调）：下一 turn 生效，活跃 turn 不动。 */
  setThreadPolicy(threadId: string, policy: Partial<CodexPolicy>): void {
    const state = this.threads.get(threadId)
    if (state === undefined) return
    state.policy = policy
  }

  /** 线程当前策略（调试/回执用）。 */
  threadPolicy(threadId: string): Partial<CodexPolicy> | undefined {
    return this.threads.get(threadId)?.policy
  }

  /**
   * model/list（205）：邀请/改策略时的模型校验口径。只回 id/model/displayName/isDefault，
   * 隐藏模型（hidden）不进下拉、也不算合法值。失败抛中文错由 service 转述。
   */
  async listModels(): Promise<Array<{ id: string; model: string; displayName?: string; isDefault?: boolean }>> {
    const result = (await this.conn.request('model/list', {}, 30_000)) as {
      data?: Array<{ id?: string; model?: string; displayName?: string; isDefault?: boolean; hidden?: boolean }>
    }
    return (result?.data ?? [])
      .filter((row) => row.hidden !== true)
      .map((row) => ({
        id: String(row.id ?? row.model ?? ''),
        model: String(row.model ?? row.id ?? ''),
        ...(row.displayName === undefined ? {} : { displayName: String(row.displayName) }),
        ...(row.isDefault === undefined ? {} : { isDefault: row.isDefault === true }),
      }))
      .filter((row) => row.id !== '' || row.model !== '')
  }

  /**
   * 预声明策略接入线程（修正③；205 起策略可配）：resume 时带成员策略（sandbox / approvalPolicy /
   * model，workspace-write 时 config 覆盖可写根）＋ cwd。桌面占用（active writer）时报中文错，不静默。
   */
  async resumeThread(config: CodexMemberConfig): Promise<{ ok: boolean; message?: string }> {
    const policy: Partial<CodexPolicy> = {
      ...(config.model === undefined ? {} : { model: config.model }),
      ...(config.effort === undefined ? {} : { effort: config.effort }),
      ...(config.sandbox === undefined ? {} : { sandbox: config.sandbox }),
      ...(config.approvalPolicy === undefined ? {} : { approvalPolicy: config.approvalPolicy }),
      ...(config.writableRoots === undefined ? {} : { writableRoots: config.writableRoots }),
    }
    const params: Record<string, unknown> = {
      threadId: config.threadId,
      excludeTurns: true,
      cwd: config.cwd,
      approvalPolicy: policy.approvalPolicy ?? DEFAULT_CODEX_POLICY.approvalPolicy,
      sandbox: policy.sandbox ?? DEFAULT_CODEX_POLICY.sandbox,
      effort: String(policy.effort ?? '').trim() || DEFAULT_CODEX_EFFORT,
    }
    const model = String(policy.model ?? '').trim()
    if (model !== '') params.model = model
    const configOverride = workspaceWriteConfig(config.cwd, policy)
    if (configOverride !== undefined) params.config = configOverride
    try {
      await this.conn.request('thread/resume', params, 60_000)
      this.registerThread(config.threadId, config.cwd, 'live', policy)
      return { ok: true }
    } catch (error) {
      const message = String((error as Error)?.message ?? error)
      if (/active writer/i.test(message)) {
        return { ok: false, message: '桌面 Codex 正占用这个线程（active writer）：改用 mode=queue 只递话，或在桌面关掉该会话，或新建线程（推荐，工作流 C）。' }
      }
      return { ok: false, message: '接入 Codex 线程失败：' + message.slice(0, 160) }
    }
  }

  /**
   * F1（2026-12-14，缺陷：DSH 重启后已绑 codex 成员被永久停用）：**重连后批量补 resume**。
   *
   * 为什么必须有它：`thread/resume` 原来只在邀请路径调用一次，重启后线程表是空的，
   * 投递只登记表、不发 resume ⇒ 宿主那边没有接入态 ⇒ turn/start 报「线程不可用」⇒ 被误判永久停用。
   * 这里在连接就绪时对每个 live 成员补一次 resume，把接入态恢复回来。queue 成员跳过（本就不 resume）。
   *
   * 不抛：单个失败只记下来（active writer 之类的桌面占用是合法情况，交给原来的 blocked 口径）。
   */
  async resumeBoundThreads(
    members: Array<{ threadId: string; cwd: string; mode?: 'live' | 'queue'; policy?: Partial<CodexPolicy> }>,
  ): Promise<{ ok: number; failed: Array<{ threadId: string; message: string }>; skipped: number }> {
    let ok = 0
    let skipped = 0
    const failed: Array<{ threadId: string; message: string }> = []
    for (const member of members) {
      const threadId = String(member.threadId ?? '').trim()
      if (threadId === '') continue
      if (member.mode === 'queue') { skipped += 1; continue }
      const result = await this.resumeThread({
        threadId,
        cwd: member.cwd,
        transport: 'daemon',
        mode: 'live',
        ...(member.policy ?? {}),
      })
      if (result.ok) ok += 1
      else failed.push({ threadId, message: result.message ?? '未接入' })
    }
    return { ok, failed, skipped }
  }

  /**
   * F2（2026-12-14）：判定「线程是真没了，还是只是本连接没接入」。
   *
   * 缺陷单的教训：app-server 在**线程存在但不在本连接**时也可能回形似 thread-not-found 的串，
   * 直接归永久会把可恢复情况写死（还留下误导文案）。所以命中永久档时先查 thread/list：
   *   - 列表里有 ⇒ 是接入态问题，返回 'present'（调用方按可重试处理并触发 resume）；
   *   - 列表里没有 ⇒ 真没了，返回 'absent'；
   *   - 查不了（连接坏）⇒ 'unknown'，**宁可当可重试**，别把不确定当永久。
   */
  async threadLiveness(threadId: string): Promise<'present' | 'absent' | 'unknown'> {
    try {
      const result = (await this.conn.request('thread/list', {}, 30_000)) as {
        data?: Array<{ id?: string; threadId?: string }>
        threads?: Array<{ id?: string; threadId?: string }>
      }
      const rows = result?.data ?? result?.threads ?? []
      if (!Array.isArray(rows)) return 'unknown'
      const hit = rows.some((row) => String(row.id ?? row.threadId ?? '') === threadId)
      return hit ? 'present' : 'absent'
    } catch {
      return 'unknown'
    }
  }

  /**
   * 新建线程（205：策略可配）。返回 threadId。
   * config 覆写走 sandbox_workspace_write.writable_roots = [cwd, ...额外可写根]（默认只有 cwd）。
   */
  async startThread(cwd: string, policy?: Partial<CodexPolicy>): Promise<{ ok: boolean; threadId?: string; message?: string }> {
    const effective: Partial<CodexPolicy> = policy ?? {}
    const params: Record<string, unknown> = {
      cwd,
      approvalPolicy: effective.approvalPolicy ?? DEFAULT_CODEX_POLICY.approvalPolicy,
      sandbox: effective.sandbox ?? DEFAULT_CODEX_POLICY.sandbox,
      effort: String(effective.effort ?? '').trim() || DEFAULT_CODEX_EFFORT,
    }
    const model = String(effective.model ?? '').trim()
    if (model !== '') params.model = model
    const configOverride = workspaceWriteConfig(cwd, effective)
    if (configOverride !== undefined) params.config = configOverride
    try {
      const result = (await this.conn.request('thread/start', params, 60_000)) as { thread?: { id?: string } }
      const threadId = String(result?.thread?.id ?? '')
      if (threadId === '') return { ok: false, message: 'Codex 没回 threadId（thread/start 返回异常）。' }
      this.registerThread(threadId, cwd, 'live', effective)
      return { ok: true, threadId }
    } catch (error) {
      return { ok: false, message: '新建 Codex 线程失败：' + String((error as Error)?.message ?? error).slice(0, 160) }
    }
  }

  /**
   * 改名（2026-12-08，200 用户拍板①）：thread/name/set，**两边同步**的一半——
   * 另一半是 groups 里的 member.label（service.renameMember 负责，两处一起改才算改完）。
   * 名字只是显示；投递/叫停/看账一律用 threadId（queue --thread <id>），改完旧名失效也不影响投递。
   */
  async renameThread(threadId: string, name: string): Promise<{ ok: boolean; message?: string }> {
    const id = String(threadId ?? '').trim()
    const next = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (id === '') return { ok: false, message: '没有 threadId，改不了 Codex 线程名。' }
    if (next === '') return { ok: false, message: '名字不能为空（1~40 字）。' }
    try {
      await this.conn.request('thread/name/set', { threadId: id, name: next }, 30_000)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: '改 Codex 线程名失败：' + String((error as Error)?.message ?? error).slice(0, 160) }
    }
  }

  /**
   * thread/list（面板/工具选线程用）。
   *
   * 过滤已归档（200 用户拍板⑤）：schema 里 thread/list 有 archived 过滤（true=只看归档，
   * false/null=只看非归档），所以显式传 archived:false；**再按行滤一次** archived===true
   * （防上游忽略过滤参数 / 有一天行上真带这个字段），双保险——选择器里不该出现归档线程。
   */
  async listThreads(limit = 30): Promise<Array<{ id: string; title?: string; cwd?: string; updatedAt?: string }>> {
    const result = (await this.conn.request('thread/list', { limit, archived: false }, 30_000)) as {
      data?: Array<{ id: string; name?: string; title?: string; preview?: string; cwd?: string; updatedAt?: string; archived?: boolean }>
    }
    return (result?.data ?? [])
      .filter((row) => row.archived !== true)
      .map((row) => ({
        id: String(row.id),
        ...(row.name ?? row.title ?? row.preview ? { title: String(row.name ?? row.title ?? row.preview).slice(0, 80) } : {}),
        ...(row.cwd ? { cwd: String(row.cwd) } : {}),
        ...(row.updatedAt ? { updatedAt: String(row.updatedAt) } : {}),
      }))
  }

  /**
   * 投递入桶（修正②）。bucketKey = groupId|memberSessionId。
   * 立刻返回入队结果；真正的 flush 异步发生，失败不丢消息。
   */
  deliver(
    bucketKey: string,
    threadId: string,
    text: string,
    options?: { maxWaitMs?: number; retryMax?: number; retryBackoffMs?: number },
  ): DeliverOutcome {
    if (this.stopped) return { ok: false, message: 'Codex 接入已停止。' }
    // 204：已停用（永久失败/成员退群）的成员不再重试，直接给中文原因
    const closed = this.closed.get(bucketKey)
    if (closed !== undefined) {
      return { ok: false, message: '该成员投递已停用（' + closed.reason + '）：重新入群或换线程后再投。' }
    }
    const bucket = this.buckets.get(bucketKey) ?? { threadId, items: [], attempts: 0, flushing: false }
    bucket.threadId = threadId
    // 203：合并最长等待按群 meta 传进来（缺省沿用构造参数）；覆盖即从这一条起生效
    if (options?.maxWaitMs !== undefined) bucket.maxWaitMs = Math.max(0, Math.round(options.maxWaitMs))
    // 204：重试上限/退避基数同样按群 meta 覆盖（每次 deliver 用最新值）
    if (options?.retryMax !== undefined) bucket.retryMax = Math.max(0, Math.round(options.retryMax))
    if (options?.retryBackoffMs !== undefined) bucket.retryBackoffMs = Math.max(0, Math.round(options.retryBackoffMs))
    bucket.items.push(text)
    this.buckets.set(bucketKey, bucket)
    const maxWaitMs = bucket.maxWaitMs ?? this.maxWaitMs
    const state = this.threads.get(threadId)
    const queueMode = state?.mode === 'queue'
    // queue 只递话：桌面持锁，没有 turn 状态可追（通知不会流到我们这条连接），一律走空闲合批窗口
    const running = !queueMode && state?.runningTurnId !== undefined
    if (running) {
      // 运行中：累积；最长等待计时器只在第一条入桶时上弦
      if (bucket.maxWaitTimer === undefined) {
        bucket.maxWaitTimer = this.schedule(() => {
          bucket.maxWaitTimer = undefined
          void this.flush(bucketKey)
        }, maxWaitMs)
      }
    } else if (bucket.timer === undefined && !bucket.flushing) {
      bucket.timer = this.schedule(() => {
        bucket.timer = undefined
        void this.flush(bucketKey)
      }, this.idleBatchMs)
    }
    if (queueMode) {
      // queue 走 CLI 直投，不依赖本连接活着；桌面拾取队列里的消息
      return { ok: true, queued: true, message: '已入合并桶（queue 只递话，' + this.idleBatchMs + 'ms 窗口合并成一条 queue 消息；' + CODEX_QUEUE_LOCKED_TEXT + '）' }
    }
    return this.conn.connected
      ? { ok: true, queued: true, message: running ? 'Codex 回合运行中，消息已入合并桶（回合结束或最长 ' + Math.round(maxWaitMs / 1000) + 's 后一条 steer 投出）' : '已入合并桶（' + this.idleBatchMs + 'ms 窗口）' }
      : { ok: true, queued: true, message: 'Codex 连接断开，消息已保留在合并桶，重连后自动补投（不丢弃）' }
  }

  /**
   * 2026-12-15（用户缺陷：DSH 重启后连不上 codex 成员）：
   * 重启后线程表是空的、宿主那边没有接入态，`turn/start` 会**长时间不返回也不报错**
   * （现场实测：消息投进去了，7~8 分钟没有 turn/started，界面上看起来像连不上）。
   *
   * 这里改成：
   *   1. 先补一次 `thread/resume` 把接入态要回来（失败不阻断，交给 turn/start 自己报）；
   *   2. `turn/start` 用**较短超时**（20s）：超时说明服务端没接话，按「接入态丢了」处理，
   *      再 resume 一次、再开始一次；
   *   3. 两次都超时才算真失败，走原来的错误分类。
   *
   * 为什么不是简单加大超时：慢不等于坏，但**用户看不到进度**才是真问题。短超时 + 自动重连
   * 让它在重启后自愈，而不是干等。
   */
  private async startTurnWithResume(bucketKey: string, bucket: Bucket, state: ThreadState | undefined, text: string): Promise<void> {
    const turnTimeoutMs = 20_000
    const resumeOnce = async (why: string): Promise<boolean> => {
      const current = this.threads.get(bucket.threadId)
      const resumed = await this.resumeThread({
        threadId: bucket.threadId,
        cwd: current?.cwd ?? '',
        transport: 'daemon',
        mode: 'live',
        ...(current?.policy ?? {}),
      }).catch((e: unknown) => ({ ok: false, message: String((e as Error)?.message ?? e) }))
      this.opts.log('Codex 投递前补 resume', { threadId: bucket.threadId, why, ok: resumed.ok, message: String(resumed.message ?? '').slice(0, 100) })
      return resumed.ok
    }
    const start = async (): Promise<void> => {
      await this.conn.request('turn/start', this.turnStartParams(this.threads.get(bucket.threadId) ?? state, bucket.threadId, text), turnTimeoutMs)
    }
    try {
      await start()
      return
    } catch (first) {
      const message = String((first as Error)?.message ?? first)
      /*
       * 只有「**超时/没应答**」才在这里自愈重试。
       * thread-not-found 这类**明确报错**交给外层 F2 的分类逻辑（它已经会查 thread/list 再决定
       * resume 还是判永久），我在这里再 resume 一次会和 F2 重复，把「一次就停」的判据顶掉
       * （2026-12-15 现场：这条改法让 F2 判据的 resume 次数从 1 变 2）。
       */
      const looksStale = /timeout|timed out|ETIMEDOUT|超时|no response|未响应/i.test(message)
      if (!looksStale) throw first
      this.opts.log('Codex turn/start 未就绪，补 resume 后重试', { threadId: bucket.threadId, message: message.slice(0, 120) })
      // 2026-12-15：等待期间**要让群记录里看得见进度**。原来这里一声不响，
      // 重启后用户只能干等 7~8 分钟，体感就是断连。
      this.opts.onDeliveryState?.(bucketKey, {
        state: 'retrying',
        kind: 'transient',
        reason: '重启后接入态丢失，正在重新接入（自动恢复中）',
        attempts: (bucket.attempts ?? 0) + 1,
        retryMax: 1,
      } as never)
      const ok = await resumeOnce('turn 未就绪')
      if (!ok) throw first
      await start()
    }
  }

  /**
   * turn/start 的每 turn 策略载荷（205）：model + sandboxPolicy + approvalPolicy 全带上。
   * 取自 ThreadState.policy —— 改策略后**下一 turn 生效**；正在跑的 turn 不会被改写。
   */
  private turnStartParams(state: ThreadState | undefined, threadId: string, text: string): Record<string, unknown> {
    const policy = state?.policy ?? {}
    const cwd = state?.cwd ?? ''
    const params: Record<string, unknown> = {
      threadId,
      input: [{ type: 'text', text }],
      sandboxPolicy: sandboxPolicyPayload(policy, cwd),
      approvalPolicy: policy.approvalPolicy ?? DEFAULT_CODEX_POLICY.approvalPolicy,
      effort: String(policy.effort ?? '').trim() || DEFAULT_CODEX_EFFORT,
    }
    const model = String(policy.model ?? '').trim()
    if (model !== '') params.model = model
    return params
  }

  /**
   * 合并 flush：运行中 → 一条 turn/steer；空闲 → turn/start。失败按 204 分类处置：
   * 永久 → 停用清桶；桌面占用 → 停自动重试（消息保留）；暂时 → 有界退避重试，超限转永久。
   */
  async flush(bucketKey: string): Promise<DeliverOutcome> {
    const bucket = this.buckets.get(bucketKey)
    if (bucket === undefined || bucket.items.length === 0 || bucket.flushing) return { ok: true }
    bucket.flushing = true
    if (bucket.timer !== undefined) { this.cancel(bucket.timer); bucket.timer = undefined }
    if (bucket.maxWaitTimer !== undefined) { this.cancel(bucket.maxWaitTimer); bucket.maxWaitTimer = undefined }
    const items = bucket.items.splice(0)
    const text = items.join('\n\n')
    const state = this.threads.get(bucket.threadId)
    const runningTurnId = state?.runningTurnId
    try {
      if (state?.mode === 'queue') {
        // queue 只递话（拍板 4）：合并后一条 codex queue --thread；失败中文错留桶重试，绝不吞
        if (this.opts.sendQueue === undefined) throw new Error('queue 投递通道没接上（缺 sendQueue），消息保留在合并桶')
        const queued = await this.opts.sendQueue(bucket.threadId, text)
        if (!queued.ok) throw new Error(queued.message ?? 'codex queue 失败（原因未知）')
        if (queued.queueId !== undefined) this.opts.log('Codex queue 递话成功', { threadId: bucket.threadId, queueId: queued.queueId })
      } else if (runningTurnId !== undefined) {
        try {
          await this.conn.request('turn/steer', { threadId: bucket.threadId, expectedTurnId: runningTurnId, input: [{ type: 'text', text }] }, 60_000)
        } catch (error) {
          // steer 失败（turn 恰好结束/不匹配）→ 降级 turn/start，消息不丢
          const message = String((error as Error)?.message ?? error)
          if (/turn|expected|not.*running|no.*active/i.test(message)) {
            await this.conn.request('turn/start', this.turnStartParams(state, bucket.threadId, text), 60_000)
          } else throw error
        }
      } else {
        await this.startTurnWithResume(bucketKey, bucket, state, text)
      }
      const recovered = bucket.blocked === true
      bucket.blocked = false
      bucket.attempts = 0
      bucket.flushing = false
      if (recovered) {
        this.opts.onDeliveryState?.(bucketKey, { state: 'recovered', kind: 'recovered', reason: '投递成功，桌面占用/连接已恢复' })
      }
      // flush 期间又来消息：补一轮
      if (bucket.items.length > 0) void this.flush(bucketKey)
      return { ok: true }
    } catch (error) {
      bucket.flushing = false
      const cls = classifyDeliveryError(error)
      const raw = String((error as Error)?.message ?? error)
      /*
       * F2（2026-12-14）：命中「线程不存在」这类永久档时，**先看线程在不在**再定罪。
       * 缺陷单的教训：线程健在、只是本连接没接入，也会回形似 thread-not-found 的串；
       * 那属于可恢复情况，判永久会把它写死（还得靠人重拉线程）。
       * 判据：thread/list 里有 ⇒ 转可重试（并立刻补一次 resume）；没有 ⇒ 保持永久。
       */
      if (cls.kind === 'permanent' && (cls.code === 'thread-not-found' || cls.code === 'thread-deleted' || cls.code === 'thread-archived')) {
        const liveness = await this.threadLiveness(bucket.threadId)
        if (liveness !== 'absent') {
          const state = this.threads.get(bucket.threadId)
          const resumed = await this.resumeThread({
            threadId: bucket.threadId,
            cwd: state?.cwd ?? '',
            transport: 'daemon',
            mode: 'live',
            ...(state?.policy ?? {}),
          }).catch((e: unknown) => ({ ok: false, message: String((e as Error)?.message ?? e) }))
          this.opts.log('Codex 投递报线程不存在，但 thread/list 里还在：按接入态丢失处理', {
            threadId: bucket.threadId,
            liveness,
            resumed: resumed.ok ? 'ok' : String(resumed.message ?? '').slice(0, 80),
            raw: raw.slice(0, 120),
          })
          bucket.items.unshift(...items)
          bucket.attempts = 0
          this.opts.onDeliveryState?.(bucketKey, {
            state: 'retrying',
            kind: 'transient',
            reason: '线程在但本连接未接入（已自动 resume，重投一次）',
            raw: raw.slice(0, 160),
            attempts: 0,
            retryMax: 1,
          })
          if (!this.stopped && bucket.timer === undefined) {
            bucket.timer = this.schedule(() => { bucket.timer = undefined; void this.flush(bucketKey) }, Math.min(5_000, Math.max(500, this.retryBackoffMs)))
          }
          return { ok: true, queued: true, message: '线程在但未接入：已自动 resume，消息保留并重投' }
        }
        // 真不在：保住永久判定，但把文案改成有证据的说法
        cls.reason = cls.reason + '（thread/list 未列出，确认为真不存在）'
      }
      return this.failFlush(bucketKey, bucket, items, cls, raw)
    }
  }

  /** 失败处置（204）：永久停用 / 桌面占用停重试 / 暂时有界退避。 */
  private failFlush(bucketKey: string, bucket: Bucket, items: string[], cls: DeliveryClassification, raw: string): DeliverOutcome {
    const truncated = raw.slice(0, 160)
    if (cls.kind === 'permanent') {
      return this.stopBucket(bucketKey, bucket, cls, items.length, truncated)
    }
    if (cls.kind === 'blocked') {
      // 消息原样保留（绝不吞），但**不再自动重试**：等人工改 queue / 关桌面会话，新消息会再试一次
      bucket.items.unshift(...items)
      bucket.blocked = true
      const message = 'Codex 合并投递已停（桌面占用，消息保留）：' + cls.reason
      this.opts.onError?.(bucketKey, message)
      this.opts.onDeliveryState?.(bucketKey, {
        state: 'blocked-desktop',
        kind: 'blocked',
        reason: cls.reason,
        raw: truncated,
        attempts: bucket.attempts,
      })
      return { ok: false, message }
    }
    bucket.attempts += 1
    const retryMax = Math.max(0, bucket.retryMax ?? this.retryMax)
    if (bucket.attempts > retryMax) {
      // 暂时失败超限 ⇒ 按永久处置（停重试 + 清桶 + delivery-dead）
      bucket.items.unshift(...items)
      return this.stopBucket(
        bucketKey,
        bucket,
        { kind: 'permanent', code: cls.code, reason: cls.reason + '（重试 ' + retryMax + ' 次仍失败，转永久处置）' },
        items.length,
        truncated,
      )
    }
    bucket.items.unshift(...items)
    const base = Math.max(0, bucket.retryBackoffMs ?? this.retryBackoffMs)
    const delay = base * Math.pow(3, bucket.attempts - 1)
    const message = 'Codex 合并投递失败（消息已保留，' + Math.round(delay / 1000) + 's 后第 ' + bucket.attempts + '/' + retryMax + ' 次重试）：' + truncated
    this.opts.onError?.(bucketKey, message)
    this.opts.onDeliveryState?.(bucketKey, {
      state: 'retrying',
      kind: 'transient',
      reason: cls.reason,
      raw: truncated,
      attempts: bucket.attempts,
      retryMax,
    })
    if (!this.stopped && bucket.timer === undefined) {
      bucket.timer = this.schedule(() => { bucket.timer = undefined; void this.flush(bucketKey) }, delay)
    }
    return { ok: false, message }
  }

  /** 永久停用：清空桶、取消计时器、记 closed；不会再重试。 */
  private stopBucket(
    bucketKey: string,
    bucket: Bucket,
    cls: DeliveryClassification,
    dropped: number,
    truncated: string,
  ): DeliverOutcome {
    if (bucket.timer !== undefined) { this.cancel(bucket.timer); bucket.timer = undefined }
    if (bucket.maxWaitTimer !== undefined) { this.cancel(bucket.maxWaitTimer); bucket.maxWaitTimer = undefined }
    bucket.items = []
    bucket.blocked = false
    this.buckets.delete(bucketKey)
    this.closed.set(bucketKey, { state: 'delivery-dead', reason: cls.reason, at: Date.now() })
    const message = 'Codex 投递已停用（' + cls.reason + '）：待投 ' + dropped + ' 条已清空，不再重试。'
    this.opts.log('Codex 投递永久失败，已停用', { bucketKey, dropped, reason: cls.reason })
    this.opts.onDeliveryState?.(bucketKey, {
      state: 'delivery-dead',
      kind: 'permanent',
      reason: cls.reason,
      raw: truncated,
      attempts: bucket.attempts,
      dropped,
    })
    return { ok: false, message }
  }

  /**
   * 成员退群：清该成员全部待投消息 + 计时器 + 标记 removed（204 双保险之一；
   * groups.remove 在删成员关系前调，groups 侧还会跳过已退群成员）。
   */
  clearMember(bucketKey: string, reason = '成员已退群，待投消息已清空'): { dropped: number } {
    const bucket = this.buckets.get(bucketKey)
    let dropped = 0
    if (bucket !== undefined) {
      dropped = bucket.items.length
      if (bucket.timer !== undefined) this.cancel(bucket.timer)
      if (bucket.maxWaitTimer !== undefined) this.cancel(bucket.maxWaitTimer)
      this.buckets.delete(bucketKey)
    }
    this.closed.set(bucketKey, { state: 'removed', reason, at: Date.now() })
    this.opts.log('Codex 成员退群，清空合并桶', { bucketKey, dropped })
    return { dropped }
  }

  /** thread/items/list（拍板 4/6：queue 事后看账；live 线程历史也能用）。倒序取最近 limit 条。 */
  async listThreadItems(threadId: string, limit = 20): Promise<{ items: CodexItemEntry[]; nextCursor?: string }> {
    const result = (await this.conn.request('thread/items/list', { threadId, limit, sortDirection: 'desc' }, 30_000)) as {
      data?: Array<{ item?: CodexThreadItem; turnId?: string; startedAtMs?: number | null; completedAtMs?: number | null }>
      nextCursor?: string | null
    }
    const items = (result?.data ?? []).map((row) => ({
      item: (row.item ?? {}) as CodexThreadItem,
      ...(row.turnId === undefined ? {} : { turnId: String(row.turnId) }),
      ...(row.startedAtMs === undefined ? {} : { startedAtMs: row.startedAtMs }),
      ...(row.completedAtMs === undefined ? {} : { completedAtMs: row.completedAtMs }),
    }))
    return { items, ...(typeof result?.nextCursor === 'string' ? { nextCursor: result.nextCursor } : {}) }
  }

  /** 叫停（修正③：无确认门槛）。turn/interrupt + 跑飞命令 terminate。queue 线程拒绝（桌面持锁）。 */
  async interrupt(threadId: string): Promise<{ ok: boolean; interrupted?: boolean; terminated?: string[]; message?: string }> {
    const state = this.threads.get(threadId)
    if (state === undefined) return { ok: false, message: '这个 Codex 线程没在接入状态（先入群/重连）。' }
    if (state.mode === 'queue') return { ok: false, message: CODEX_QUEUE_LOCKED_TEXT }
    const terminated: string[] = []
    let interrupted = false
    try {
      if (state.runningTurnId !== undefined) {
        await this.conn.request('turn/interrupt', { threadId, turnId: state.runningTurnId }, 30_000)
        interrupted = true
      }
      for (const processId of state.runningCommands.keys()) {
        try {
          await this.conn.request('command/exec/terminate', { processId }, 15_000)
          terminated.push(processId)
        } catch (error) {
          this.opts.log('Codex 终止跑飞命令失败', { processId, message: String((error as Error)?.message ?? error).slice(0, 120) })
        }
      }
      return { ok: true, interrupted, terminated }
    } catch (error) {
      return { ok: false, message: '叫停失败：' + String((error as Error)?.message ?? error).slice(0, 160) }
    }
  }

  private onNotification(method: string, params: Record<string, unknown>): void {
    const threadId = String(params.threadId ?? '')
    const state = this.threads.get(threadId)
    if (method === 'turn/started' && state !== undefined) {
      const turn = params.turn as { id?: string } | undefined
      state.runningTurnId = String(turn?.id ?? '')
      return
    }
    if (method === 'turn/completed') {
      if (state !== undefined) state.runningTurnId = undefined
      const turn = (params.turn ?? {}) as CodexTurnSummary
      this.opts.onTurnCompleted?.(threadId, turn)
      // 回合结束：把等着的桶立刻合并投出（修正②的 flush 触发点）
      for (const [key, bucket] of this.buckets) {
        if (bucket.threadId === threadId && bucket.items.length > 0) void this.flush(key)
      }
      return
    }
    if (method === 'item/started' && state !== undefined) {
      const item = params.item as CodexThreadItem | undefined
      if (item?.type === 'commandExecution' && typeof item.processId === 'string' && item.processId !== '') {
        state.runningCommands.set(item.processId, String(item.command ?? ''))
      }
      return
    }
    if (method === 'item/completed') {
      const item = params.item as CodexThreadItem | undefined
      if (item !== undefined && state !== undefined && item.type === 'commandExecution' && typeof item.processId === 'string') {
        state.runningCommands.delete(item.processId)
      }
      if (item !== undefined) this.opts.onItem?.(threadId, item)
      return
    }
    // delta 等其余通知：不进群（规则 5），直播列 P2
  }

  /** 幂等停机：清桶计时器（消息丢弃前由 service 决定去留；停机即不再投递）。 */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const bucket of this.buckets.values()) {
      if (bucket.timer !== undefined) this.cancel(bucket.timer)
      if (bucket.maxWaitTimer !== undefined) this.cancel(bucket.maxWaitTimer)
    }
    this.buckets.clear()
    this.threads.clear()
    this.closed.clear()
  }

  /** 测试/面板观测用。 */
  snapshot(): {
    threads: Array<{ threadId: string; mode: 'live' | 'queue'; runningTurnId?: string; runningCommands: number }>
    buckets: Array<{ key: string; pending: number; attempts: number; blocked: boolean }>
    closed: Array<{ key: string; state: 'delivery-dead' | 'removed'; reason: string }>
  } {
    return {
      threads: [...this.threads.entries()].map(([threadId, state]) => ({
        threadId,
        mode: state.mode,
        ...(state.runningTurnId === undefined ? {} : { runningTurnId: state.runningTurnId }),
        runningCommands: state.runningCommands.size,
      })),
      buckets: [...this.buckets.entries()].map(([key, bucket]) => ({
        key,
        pending: bucket.items.length,
        attempts: bucket.attempts,
        blocked: bucket.blocked === true,
      })),
      closed: [...this.closed.entries()].map(([key, value]) => ({ key, state: value.state, reason: value.reason })),
    }
  }
}
