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

/** 观测聚合（规则 5）：commandExecution 输出进群的上限，溢出落盘。 */
export const CODEX_OUTPUT_LIMIT = 2000

/** 往返闸（规则 2）：同一群同一 codex 成员，连续 agent↔agent 投递达 6 次且期间无 user 消息 → 暂停。 */
export const CODEX_ROUNDTRIP_LIMIT = 6
/** 往返闸暂停时写进 system 记录的口径（用户拍板的原文）。 */
export const CODEX_ROUNDTRIP_PAUSE_TEXT = '外部成员往返已暂停（防烧额度），用户再 @ 可恢复'

/** 合并投递（修正②）：turn 运行中累积，最长等待 30s（可配）；空闲合批窗口默认 400ms。 */
export const CODEX_MAX_WAIT_MS = 30_000
export const CODEX_IDLE_BATCH_MS = 400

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
