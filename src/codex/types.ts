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
  /** 成员策略（205）：邀请时定下（缺省值见 CodexPolicy），group_codex_policy 可整单替换。 */
  model?: string
  effort?: string
  sandbox?: CodexSandboxMode
  approvalPolicy?: CodexApprovalPolicy
  writableRoots?: string[]
}

/** queue 模式叫停/直播被拒的口径（界面置灰标原因）。 */
export const CODEX_QUEUE_LOCKED_TEXT = '桌面持有线程，外部不可控（queue 只递话模式）'

/**
 * 预声明策略（2026-12-08 用户修正③；2026-12-09 205 起可配）：
 * 加入外部成员时定下默认，运行中可经 group_codex_policy **整单替换**（下一 turn 生效）；
 * 运行中**不交互式问用户**（用户在手机远程指挥，够不到确认面）——审批仍按边界自动答。
 *
 * 默认值（205，**用户 2026-12-09 11:2x 拍板覆盖旧口径**）：
 * - model = gpt-6.2-sol（别名 sol/astra → gpt-6.2-sol / gpt-6.2-astra；astra63 → gpt-6.3-astra，2026-12-14 用户加收）；
 * - effort = medium（中档；start 与每 turn 都带，允许显式覆盖）；
 * - sandbox = danger-full-access（standing 授权：用户拍板「默认全开，除非要求限制」；
 *   限制档 read-only / workspace-write 只在用户显式指定时生效）；
 * - approvalPolicy = never（保持 199/修正③ 口径）。
 * 为什么改：原实现把 sandbox 写死 workspace-write、不传 model，群线程比桌面更紧 ⇒ 经常被沙箱挡住。
 */
export interface CodexPolicy {
  /** 线程模型（thread/start 的 model；每 turn 也带）。 */
  model?: string
  /** 推理档位（TurnStartParams.effort；schema 是"模型自报的非空字符串"，本插件不硬编码枚举）。 */
  effort?: string
  sandbox: CodexSandboxMode
  approvalPolicy: CodexApprovalPolicy
  /**
   * 额外可写根（绝对路径）：**仅限制档 workspace-write 有意义** —— 与 member.cwd 一起写进
   * config.sandbox_workspace_write.writable_roots 与每 turn 的 sandboxPolicy.writableRoots。
   * 解决跨盘 / 写 ~/.dsh 被挡，不必为此全开。
   */
  writableRoots?: string[]
}

/** 默认模型（用户 2026-12-09 拍板：默认 6.2sol，指定时选 6.2astra）。 */
export const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol'
export const DEFAULT_CODEX_EFFORT = 'medium'
/**
 * 用户手填短名 → 全名（invite/policy 都收；model/list 校验按全名；大小写在 resolveModelAlias 里归一）。
 *
 * 216（2026-12-14，用户点名「拉 codex 会话支持 Astra 6.3」）：新增 astra63 → gpt-6.3-astra。
 * 注意 `astra` 仍指 6.2 —— 6.3 是独立条目，不改老别名（历史判据与已落库成员的 model 值都不许被改写）。
 */
export const CODEX_MODEL_ALIASES: Record<string, string> = {
  sol: 'gpt-6.2-sol',
  astra: 'gpt-6.2-astra',
  astra63: 'gpt-6.3-astra',
  'astra-6.3': 'gpt-6.3-astra',
  '6.3': 'gpt-6.3-astra',
}
/** 面板/文档用的模型目录（InviteInfo.models 与 codex AgentInfo 同源，别处不许另写一套）。 */
export const CODEX_MODEL_CATALOG: Array<{ id: string; label: string }> = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
]
/** 全开的授权来源（审计/回执/注释同源，别处不许另写一套）。 */
export const CODEX_FULL_ACCESS_AUTHORIZATION = '用户 2026-12-09 拍板：群外部成员默认全开（danger-full-access），除非显式指定限制档'

export const DEFAULT_CODEX_POLICY: CodexPolicy = { sandbox: 'danger-full-access', approvalPolicy: 'never' }

/** 沙箱模式（schema v2 ThreadStartParams.SandboxMode，三态一字不差）。 */
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export const CODEX_SANDBOX_MODES: CodexSandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']

/** 审批策略（schema v2 AskForApproval 的字符串枚举；granular 对象形态不支持，不暴露给用户）。 */
export type CodexApprovalPolicy = 'untrusted' | 'on-request' | 'never'
export const CODEX_APPROVAL_POLICIES: CodexApprovalPolicy[] = ['untrusted', 'on-request', 'never']

/** 成员生效策略（tool/service 回执用）。 */
export interface CodexEffectivePolicy {
  model: string
  effort: string
  sandbox: CodexSandboxMode
  approvalPolicy: CodexApprovalPolicy
  writableRoots: string[]
}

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
