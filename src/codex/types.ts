/**
 * codex/types —— 外部 codex 成员的形状（2026-12-08，199）。
 *
 * 工具层 / service 层 / transport 层共用这一份（skill §1：types 先行）。
 * 成员模型挂在 groups 的 GroupMember 上：kind:'codex' + codex:{threadId,cwd,transport:'daemon'}。
 */

/** 外部成员的接入配置（成员模型里 codex 字段的形状）。 */
export interface CodexMemberConfig {
  /** codex 线程 id（thread/start 或 thread/list 选来的）。 */
  threadId: string
  /** 该成员的工作目录：审批边界（sandbox=workspace-write 限定在这里）。 */
  cwd: string
  /** 接入方式：A2 = 桌面 app-server daemon（control socket + proxy）。 */
  transport: 'daemon'
  /**
   * 控制模式（2026-12-08 用户拍板 A+C）：
   * - 'live'（默认，群派新线程）：自起 app-server 持有该线程，turn/start·steer·interrupt 全可控，审批桥适用；
   * - 'queue'（桌面持锁旧线程）：投递走 codex queue --thread 只递话，观测靠 thread/items/list 事后看账，
   *   叫停/直播不可用（桌面持有线程，外部不可控），审批由桌面自己管（桥不适用）。
   */
  mode: 'live' | 'queue'
}

/** queue 模式叫停/直播被拒的口径（界面置灰标原因）。 */
export const CODEX_QUEUE_LOCKED_TEXT = '桌面持有线程，外部不可控（queue 只递话模式）'

/**
 * 预声明策略（2026-12-08 用户修正③）：加入外部成员时就定死，
 * 运行中**不交互式问用户**（用户在手机远程指挥，够不到确认面）。
 */
export interface CodexPolicy {
  sandbox: 'workspace-write'
  approvalPolicy: 'never'
}

export const DEFAULT_CODEX_POLICY: CodexPolicy = { sandbox: 'workspace-write', approvalPolicy: 'never' }

/** 观测聚合（规则 5）：commandExecution 输出进群的上限，溢出落盘（只在 item 档生效）。 */
export const CODEX_OUTPUT_LIMIT = 2000

/**
 * 观测档位（2026-12-08，201 降噪）：群 meta 的 `codexObserve` 决定 item 进群口径。
 *
 * - `'turn'`（默认，推荐档）：群记录只留三类——① agentMessage 全文 ② 回合摘要（含失败计数）
 *   ③ 失败例外（命令退出码≠0 / status failed|declined → 一条短摘要）。**正常命令一律不进群**；
 * - `'item'`（199 旧全量档，可回退）：命令/文件逐条进群（命令摘要截断 2000 字、溢出落盘）。
 *
 * 切换走 `group_codex_observe`（面板右键同一套）；核心 14 个 group_* 工具与 guardrails 一字不动。
 */
export type CodexObserveLevel = 'turn' | 'item'
export const CODEX_OBSERVE_DEFAULT: CodexObserveLevel = 'turn'

/** 失败例外短摘要的口径（201）：命令首行 ≤120 字、输出末 3 行 ≤300 字。 */
export const CODEX_FAILURE_COMMAND_CHARS = 120
export const CODEX_FAILURE_TAIL_LINES = 3
export const CODEX_FAILURE_TAIL_CHARS = 300

/**
 * 往返闸（规则 2；203 上限改可配）：同一群同一 codex 成员，连续 agent↔agent 投递达本群
 * `codexRoundCap` 次且期间无 user 消息 → 暂停。缺省 20（原写死 6）；改值走 group_codex_guard。
 * 与 src/groups/service.ts 的同名缺省**一字不差**（groups 不 import codex 域，判据钉 parity）。
 */
export const CODEX_ROUNDTRIP_CAP_DEFAULT = 20

/** 合并投递（修正②）：turn 运行中累积，最长等待 30s（203 起按群 meta codexMergeWaitMs 可配）；空闲合批窗口默认 400ms。 */
export const CODEX_MAX_WAIT_MS = 30_000
export const CODEX_IDLE_BATCH_MS = 400

/**
 * 有界重试（2026-12-09，204 治「无限重试刷屏」）：
 * 暂时性失败（网络/超时/进程未起）最多重试 codexRetryMax 次，退避 codexRetryBackoffMs × 3^n
 * （缺省 5000ms ⇒ 5s / 15s / 45s）；超限转永久处置（停重试 + 清桶 + 标记 delivery-dead）。
 * 群 meta 同名覆盖（group_codex_guard 可调）；与 src/groups/service.ts 的缺省一字不差（判据钉 parity）。
 */
export const CODEX_RETRY_MAX_DEFAULT = 3
export const CODEX_RETRY_MAX_MIN = 0
export const CODEX_RETRY_MAX_MAX = 10
export const CODEX_RETRY_BACKOFF_DEFAULT = 5_000
export const CODEX_RETRY_BACKOFF_MIN = 1_000
export const CODEX_RETRY_BACKOFF_MAX = 600_000

/** transport 对上层（service）的事件回调。 */
export interface CodexTransportEvents {
  /** item/completed 聚合后的群记录素材（service 负责 post 进群）。 */
  onItem?: (threadId: string, item: CodexThreadItem) => void
  /** turn/completed 回合摘要。 */
  onTurnCompleted?: (threadId: string, turn: CodexTurnSummary) => void
  /** 连接状态变化（断线/重连成功），service 据此写 system 记录。 */
  onConnection?: (state: 'connected' | 'disconnected' | 'reconnecting', detail?: string) => void
}

/** item/completed 里我们关心的三类 item（其余类型不进群）。 */
export interface CodexThreadItem {
  id?: string
  type: string
  text?: string
  command?: string
  cwd?: string
  processId?: string
  exitCode?: number | null
  aggregatedOutput?: string | null
  status?: string
  changes?: Array<{ path?: string; kind?: string }>
  [key: string]: unknown
}

export interface CodexTurnSummary {
  id?: string
  status?: string
  durationMs?: number | null
  items?: CodexThreadItem[]
  error?: unknown
}

/** 低层连接的最小形状（测试用假连接实现同一接口）。 */
export interface CodexConnectionLike {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  notify(method: string, params?: unknown): void
  /** 服务端反向请求（审批）：handler 返回 result 对象。 */
  setRequestHandler(handler: (method: string, params: Record<string, unknown>) => unknown): void
  setNotificationHandler(handler: (method: string, params: Record<string, unknown>) => void): void
  readonly connected: boolean
  stop(): void
}
