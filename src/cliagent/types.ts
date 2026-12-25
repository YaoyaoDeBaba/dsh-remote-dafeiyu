/**
 * cliagent/types —— CLI 外部成员（minimax / qoder）的共用形状（2026-12-10，206）。
 *
 * 为什么有这一层：两个 CLI 的「起进程 → 写 stdin → 读 JSON → 超时杀树」完全同构，
 * 差异只在 argv 与输出 JSON 的字段名。共用 runner/service，各自只写 adapter。
 *
 * 成员模型仍挂在 groups.GroupMember 的 kind:'codex' + codex.agent 上（冻结契约 206#1）：
 * groups 不认识 CLI 细节，只经 externalAgentOf() 分流。
 */

/** CLI 外部成员种类（codex 不在这里：它走 app-server，有自己的 transport）。 */
export type CliAgentId = 'minimax' | 'qoder' | 'codebuddy' | 'grok' | 'kimiwork'
export const CLI_AGENT_IDS: CliAgentId[] = ['minimax', 'qoder', 'codebuddy', 'grok', 'kimiwork']

/**
 * 登录态（207）：AgentInfo.auth 的取值。
 * - 'ok'＝探针确认已登录；'required'＝探针明确说未登录（面板显示「需登录」+ 指引）；
 * - 'unknown'＝探不了（没有探针 / 探针超时 / 网络错误）——**不许猜**，猜错比不显示更糟。
 */
export type CliAuthState = 'ok' | 'required' | 'unknown'

/** 模型条目（面板下拉用；id 是传给 CLI --model 的原样值）。 */
export interface CliModelInfo {
  id: string
  label?: string
}

/** 一次 CLI 调用的 argv + stdin 正文。 */
export interface CliInvocationInput {
  /** 任务正文（走 stdin，不进 argv：长文本/中文都安全）。 */
  prompt: string
  cwd: string
  model: string
  effort: string
  /** CLI 侧会话续接键（minimax --session / qoder --resume）。 */
  sessionKey?: string
  /** 交给 CLI 自己的超时（秒，minimax --timeout <N>s）。 */
  timeoutSec: number
  maxSteps: number
}

export interface CliInvocation {
  argv: string[]
  /** 写进 stdin 的正文（通常就是 prompt）。 */
  input: string
  /**
   * 本次回合采用的 CLI 会话键（kimiwork 等需要首回合生成、再由 parseResult 写回成员记录的 CLI 用）。
   * 已有适配器不填，行为不变。
   */
  sessionKey?: string
  /**
   * 可选：跑完要删掉的临时文件（219+，Grok 的多行 prompt 走 --prompt-file）。
   * 为什么需要：Windows 上 runner 用 shell:true 拼命令行，**多行文本在第一个换行处被 cmd 截断**，
   * 群消息（头/正文/名单/公告多行）只能整段塞不进 argv，必须落文件。
   * runner 在进程收场后无条件删除（成功、失败、超时都删）。
   */
  cleanupFiles?: string[]
}

/** 从 stdout 解析出来的一回合结果。 */
export interface CliParseResult {
  status: 'completed' | 'failed' | 'blocked'
  /** 最终回答正文（agentMessage 代投群主用）。 */
  output: string
  /** CLI 分配的会话 id（下一回合续接用）。 */
  sessionId?: string
  /** 实际服务的模型（与请求不同 ⇒ model_fallback 警告）。 */
  servedModel?: string
  error?: string
  /** 原始 JSON（排错/审计用，不直接进群）。 */
  raw?: unknown
}

/**
 * CLI 适配器：argv 与 JSON 解析的唯一差异点。
 * 新增一个 CLI = 新建 src/<agent>/transport.ts 实现这个接口，别改 runner/service。
 */
export interface CliAdapter {
  id: CliAgentId
  /** 观测行与徽标用的显示名：MiniMax / Qoder。 */
  label: string
  /** 可执行文件名（按顺序探测 PATH；含 .cmd 的 npm shim）。 */
  exeNames: string[]
  defaultModel: string
  models: CliModelInfo[]
  defaultEffort: string
  efforts: string[]
  /** false ⇒ 不传 --effort（CLI 不支持推理档位）。 */
  supportsEffort: boolean
  installHint: string
  /**
   * 未登录时的处置指引（207）：unauthenticated 档的审计文案与 AgentInfo 一起带上。
   * 不写就回落到 installHint。
   */
  loginHint?: string
  /**
   * 登录态探针的 argv（207）：<exe> 后面接这一串跑一次，看输出像登录成功还是要求登录。
   * 不给 ⇒ AgentInfo.auth='unknown'（例如 minimax/qoder 没有可靠的免 turn 探针）。
   */
  authProbeArgv?: string[]
  /** 可选：可用性/版本探针的 argv（缺省 ['--version']）。kimiwork 用 status --json，不烧额度。 */
  probeArgv?: string[]
  /** 可选：从探针 stdout 里取版本号（缺省取第一条非空行）。 */
  versionOf?: (stdout: string) => string
  transport: 'cli'
  capabilities: { policy: boolean; interrupt: boolean; observe: boolean }
  buildInvocation(input: CliInvocationInput): CliInvocation
  /**
   * 可选：给这个 CLI 定制子进程环境（216，Grok）。不给就用 runner 自己的 env。
   * 用它的只有"登录态/状态目录依赖 HOME"这一类 CLI；其余 adapter 一字不动。
   */
  execEnv?(base: NodeJS.ProcessEnv, input?: CliInvocationInput, invocation?: CliInvocation): NodeJS.ProcessEnv
  /**
   * 解析 stdout；拿不到合法结果返回 undefined（交给失败分类）。
   * 第二个参数（可选）给需要会话键/调用参数的适配器用（kimiwork 写回 sessionId）；老适配器忽略即可。
   */
  parseResult(stdout: string, context?: { input?: CliInvocationInput; invocation?: CliInvocation }): CliParseResult | undefined
}

/** --version 探测结果（缓存 5 分钟在 service 层）。 */
export interface CliProbeResult {
  available: boolean
  version: string
  exe: string
}

/**
 * 失败分类（对齐 204 语义，207 补一档）：
 * - permanent 停重试、transient 有界重试、blocked 保留消息等人工/新消息；
 * - **unauthenticated**（207）：永久失败的一个**子档**——同样停重试 + 标记 delivery-dead，
 *   但要额外给「怎么登录」的指引（用户能自己修好，所以文案必须能照做）。
 */
export type CliFailureKind = 'permanent' | 'transient' | 'blocked' | 'unauthenticated'

/** 这个失败档是不是永久（unauthenticated 也算永久：重试只会再撞一次墙）。 */
export function isPermanentFailureKind(kind: CliFailureKind): boolean {
  return kind === 'permanent' || kind === 'unauthenticated'
}

export interface CliFailure {
  kind: CliFailureKind
  /** 稳定分类码：cli-missing / unauthenticated / not-logged-in / bad-json / run-failed / timeout / interrupted */
  code: string
  reason: string
  /** 未登录时给用户的照做指引（unauthenticated 才有）。 */
  loginHint?: string
}

export interface CliKillTrace {
  signal: string
  /** 实际执行的杀进程命令（进观测行，留痕）。 */
  action: string
  wallMs: number
}

/** 一回合的最终结果。 */
export interface CliRunOutcome {
  status: 'completed' | 'failed' | 'blocked' | 'timeout'
  ok: boolean
  output: string
  /** 原始 JSON（排错/审计用，不直接进群）。 */
  raw?: unknown
  sessionId?: string
  servedModel?: string
  error?: string
  exitCode?: number | null
  durationMs: number
  failure?: CliFailure
  kill?: CliKillTrace
}

export interface CliRunInput extends CliInvocationInput {
  /** 墙钟硬上限（毫秒）：到点杀整棵进程树（比 CLI 自己的 --timeout 稍宽）。 */
  timeoutMs: number
  /** 子进程起来后回调 pid（成员态存它供人工叫停）。 */
  onSpawn?: (pid: number) => void
}

/**
 * 运行器接口（测试注入假件；真实实现见 runner.ts）。
 * killTree 独立暴露：超时与人工叫停复用同一条树杀。
 */
export interface CliRunner {
  probe(adapter: CliAdapter): Promise<CliProbeResult>
  run(adapter: CliAdapter, input: CliRunInput): Promise<CliRunOutcome>
  killTree(pid: number): Promise<CliKillTrace>
  /**
   * 登录态探针（207）：adapter 没给 authProbeArgv 就回 'unknown'（零进程）。
   * **探针不许起真实 turn**：argv 里的 prompt 是最小串（ok），且只在缓存过期时跑。
   */
  probeAuth?(adapter: CliAdapter, timeoutMs?: number): Promise<CliAuthState>
  dispose?(): void
}

/** 从 stdout 里取最后一个 JSON 对象行（CLI 会在前面打日志/进度，末行才是结果）。 */
export function lastJsonObject(stdout: string): Record<string, unknown> | undefined {
  const lines = String(stdout ?? '').split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim()
    if (!line.startsWith('{')) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* 不是 JSON 行，继续往前找 */
    }
  }
  return undefined
}

/** 模型名归一：字符串原样；对象取 providerId/modelId 等已知字段（mcode 的 model 是对象）。 */
export function modelNameOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim()
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const id = [record.id, record.modelId, record.model, record.name].find((one) => typeof one === 'string' && one.trim() !== '')
  if (typeof id === 'string') {
    const provider = typeof record.providerId === 'string' ? record.providerId.trim() : ''
    return provider !== '' && !id.includes('/') ? provider + '/' + id.trim() : id.trim()
  }
  return undefined
}

/** 比较请求模型与实跑模型：只比最后一段（minimax/MiniMax-M4 ≈ MiniMax-M4），大小写不敏感。 */
export function sameModel(requested: string, served: string | undefined): boolean {
  if (served === undefined || served.trim() === '') return true
  const tail = (value: string): string => value.trim().toLowerCase().split('/').pop() ?? value.trim().toLowerCase()
  return tail(requested) === tail(served)
}
