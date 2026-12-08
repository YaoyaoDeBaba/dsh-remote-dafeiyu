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
import type { CodexConnectionLike, CodexMemberConfig, CodexThreadItem, CodexTurnSummary } from './types.js'
import { CODEX_IDLE_BATCH_MS, CODEX_MAX_WAIT_MS, CODEX_QUEUE_LOCKED_TEXT, DEFAULT_CODEX_POLICY } from './types.js'
import type { QueueResult } from './queue.js'

export type TimerHandle = ReturnType<typeof setTimeout>

export interface TransportOptions {
  connection: CodexConnectionLike
  maxWaitMs?: number
  idleBatchMs?: number
  schedule?: (fn: () => void, ms: number) => TimerHandle
  cancel?: (handle: TimerHandle) => void
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** flush 失败（断线等）：消息保留在桶里，这里报中文错（service 写 system 记录）。 */
  onError?: (bucketKey: string, message: string) => void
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
  flushing: boolean
}

export interface DeliverOutcome {
  ok: boolean
  queued?: boolean
  message?: string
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
  private stopped = false

  constructor(options: TransportOptions) {
    this.opts = options
    this.conn = options.connection
    this.maxWaitMs = options.maxWaitMs ?? CODEX_MAX_WAIT_MS
    this.idleBatchMs = options.idleBatchMs ?? CODEX_IDLE_BATCH_MS
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms))
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle))
    this.conn.setNotificationHandler((method, params) => this.onNotification(method, params))
  }

  /** 登记线程（resume/start/queue 接入成功后调；幂等）。缺省 mode=live（老记录兼容）。 */
  registerThread(threadId: string, cwd: string, mode: 'live' | 'queue' = 'live'): void {
    if (!this.threads.has(threadId)) this.threads.set(threadId, { cwd, mode, runningCommands: new Map() })
  }

  /**
   * 预声明策略接入线程（修正③）：resume 时带 approvalPolicy=never + sandbox=workspace-write + cwd。
   * 桌面占用（active writer）时报中文错，不静默。
   */
  async resumeThread(config: CodexMemberConfig): Promise<{ ok: boolean; message?: string }> {
    try {
      await this.conn.request('thread/resume', {
        threadId: config.threadId,
        excludeTurns: true,
        cwd: config.cwd,
        approvalPolicy: DEFAULT_CODEX_POLICY.approvalPolicy,
        sandbox: DEFAULT_CODEX_POLICY.sandbox,
      }, 60_000)
      this.registerThread(config.threadId, config.cwd)
      return { ok: true }
    } catch (error) {
      const message = String((error as Error)?.message ?? error)
      if (/active writer/i.test(message)) {
        return { ok: false, message: '桌面 Codex 正占用这个线程（active writer）：改用 mode=queue 只递话，或在桌面关掉该会话，或新建线程（推荐，工作流 C）。' }
      }
      return { ok: false, message: '接入 Codex 线程失败：' + message.slice(0, 160) }
    }
  }

  /** 新建线程（预声明策略同上）。返回 threadId。 */
  async startThread(cwd: string): Promise<{ ok: boolean; threadId?: string; message?: string }> {
    try {
      const result = (await this.conn.request('thread/start', {
        cwd,
        approvalPolicy: DEFAULT_CODEX_POLICY.approvalPolicy,
        sandbox: DEFAULT_CODEX_POLICY.sandbox,
      }, 60_000)) as { thread?: { id?: string } }
      const threadId = String(result?.thread?.id ?? '')
      if (threadId === '') return { ok: false, message: 'Codex 没回 threadId（thread/start 返回异常）。' }
      this.registerThread(threadId, cwd)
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
  deliver(bucketKey: string, threadId: string, text: string, options?: { maxWaitMs?: number }): DeliverOutcome {
    if (this.stopped) return { ok: false, message: 'Codex 接入已停止。' }
    const bucket = this.buckets.get(bucketKey) ?? { threadId, items: [], flushing: false }
    bucket.threadId = threadId
    // 203：合并最长等待按群 meta 传进来（缺省沿用构造参数）；覆盖即从这一条起生效
    if (options?.maxWaitMs !== undefined) bucket.maxWaitMs = Math.max(0, Math.round(options.maxWaitMs))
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

  /** 合并 flush：运行中 → 一条 turn/steer；空闲 → turn/start。失败留桶重试，绝不吞。 */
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
            await this.conn.request('turn/start', { threadId: bucket.threadId, input: [{ type: 'text', text }] }, 60_000)
          } else throw error
        }
      } else {
        await this.conn.request('turn/start', { threadId: bucket.threadId, input: [{ type: 'text', text }] }, 60_000)
      }
      bucket.flushing = false
      // flush 期间又来消息：补一轮
      if (bucket.items.length > 0) void this.flush(bucketKey)
      return { ok: true }
    } catch (error) {
      // 绝不吞：原样放回桶首，重试；中文错经 onError 上报
      bucket.items.unshift(...items)
      bucket.flushing = false
      const message = 'Codex 合并投递失败（消息已保留，稍后重试）：' + String((error as Error)?.message ?? error).slice(0, 160)
      this.opts.onError?.(bucketKey, message)
      if (bucket.timer === undefined && !this.stopped) {
        bucket.timer = this.schedule(() => { bucket.timer = undefined; void this.flush(bucketKey) }, 2_000)
      }
      return { ok: false, message }
    }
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
  }

  /** 测试/面板观测用。 */
  snapshot(): { threads: Array<{ threadId: string; mode: 'live' | 'queue'; runningTurnId?: string; runningCommands: number }>; buckets: Array<{ key: string; pending: number }> } {
    return {
      threads: [...this.threads.entries()].map(([threadId, state]) => ({
        threadId,
        mode: state.mode,
        ...(state.runningTurnId === undefined ? {} : { runningTurnId: state.runningTurnId }),
        runningCommands: state.runningCommands.size,
      })),
      buckets: [...this.buckets.entries()].map(([key, bucket]) => ({ key, pending: bucket.items.length })),
    }
  }
}
