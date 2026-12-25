/**
 * client/ext-agents —— 「外部成员」的分页模型：Codex / MiniMax / Qoder / CodeBuddy / Grok（2026-12-10，206/207；2026-12-14，216 加 Grok）。
 *
 * ## 为什么单独成文件
 *
 * 面板（groups-panel.ts）是 1700 行的 DOM 大件，Node 侧测不到像素。这里只放**纯逻辑**：
 * 数据源归一化（GET /groups/agents）、tab 的可选/跳过态、徽标文案、三条请求体。
 * 判据走 esbuild + node:vm 直接把本文件打成 IIFE（同 extensions-panel.test.ts 的路子），
 * 面板只负责把这里算出来的东西摆到 DOM 上——文案与判定就都能被钉住。
 *
 * ## 冻结契约（2026-12-10，两个 agent 共用，谁都不许改）
 *
 * - 成员仍是 kind:'codex'（=「外部成员」语义），codex.agent:'codex'|'minimax'|'qoder'|'codebuddy'|'grok'（缺省 codex）；
 * - 新路由见下面四条常量（与 src/groups/routes.ts 同值，判据钉 parity）；
 * - 观测行统一【<label> 观测·回合】…，label = Codex / MiniMax / Qoder / CodeBuddy / Grok；
 * - 徽标统一 ⚡外部 · <模型短名> · <sandbox 短名>，五 agent 同格式。
 */

/** 五个外部 agent 的固定顺序（tab 顺序、缺省补位都按它）。 */
export const EXT_AGENT_ORDER = ['codex', 'minimax', 'qoder', 'codebuddy', 'grok', 'kimiwork'] as const
export type ExtAgent = (typeof EXT_AGENT_ORDER)[number]

export const AGENTS_ROUTE = '/api/dsh-remote-dafeiyu/groups/agents'
export const AGENT_INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/invite'
export const AGENT_INTERRUPT_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/interrupt'
export const AGENT_POLICY_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/policy'

/** 观测行标签（2026-12-10 契约 4）：五 agent 同一种句式，只有 label 不同。 */
export const AGENT_LABELS: Record<ExtAgent, string> = {
  codex: 'Codex',
  minimax: 'MiniMax',
  qoder: 'Qoder',
  codebuddy: 'CodeBuddy',
  grok: 'Grok',
  kimiwork: 'KimiWork',
}

/** 观测行的统一句式；label 由 AGENT_LABELS 取（Codex / MiniMax / Qoder）。 */
export function observeLine(label: string, detail: string): string {
  return '【' + label + ' 观测·回合】' + detail
}

/** 沙箱中文标签（值仍是协议枚举；这里只做显示，面板/徽标共用一份防漂）。 */
export const SANDBOX_LABELS: Record<string, string> = {
  'read-only': '只读',
  'workspace-write': '限可写根',
  'danger-full-access': '全开',
}

/** 未给 model 时的短名（成员记录里老数据可能没有 model）。 */
const DEFAULT_MODEL_SHORT: Record<ExtAgent, string> = { codex: 'sol', minimax: 'minimax', qoder: 'qoder', codebuddy: 'default', grok: 'grok', kimiwork: 'kimiwork' }

export function asAgent(value: unknown): ExtAgent | undefined {
  return value === 'codex' || value === 'minimax' || value === 'qoder' || value === 'codebuddy' || value === 'grok' || value === 'kimiwork'
    ? value
    : undefined
}

export function agentLabelOf(agent: ExtAgent): string {
  return AGENT_LABELS[agent] ?? 'Codex'
}

export function sandboxShort(sandbox: string | undefined): string {
  const key = String(sandbox ?? '').trim()
  return SANDBOX_LABELS[key === '' ? 'danger-full-access' : key] ?? (key === '' ? '全开' : key)
}

/** 模型短名：gpt-6.2-sol → sol；没给就按 agent 缺省（codex=sol）。 */
export function shortModel(model: string | undefined, agent: ExtAgent = 'codex'): string {
  const text = String(model ?? '').trim()
  if (text === '') return DEFAULT_MODEL_SHORT[agent] ?? 'sol'
  return text.replace(/^gpt-[0-9]+([.][0-9]+)?-/i, '')
}

/** 服务端 AgentInfo（字段全可选：面板是旧 client + 新后端混搭也要不炸）。 */
export interface AgentInfo {
  agent?: string
  label?: string
  available?: boolean
  version?: string
  exe?: string
  defaultModel?: string
  models?: Array<{ id?: string; label?: string; displayName?: string }>
  defaultEffort?: string
  efforts?: string[]
  installHint?: string
  transport?: string
  capabilities?: { policy?: boolean; interrupt?: boolean; observe?: boolean }
  /**
   * 登录态（207，可选）：服务端只对**有探针**的 agent 出这个字段（目前是 codebuddy 与 grok）。
   * 缺字段 = unknown：老后端/老 agent 一律当「不提示」处理，不许据此拦人。
   */
  auth?: string
  /** 面板内部标记：服务端清单里根本没有这个 agent（不是「有但没装」）。 */
  registered?: boolean
}

export interface AgentModelOption {
  id: string
  label: string
}

/** 把服务端 models（带 displayName/label/纯 id 三种写法）归一成下拉项。 */
export function modelOptionsOf(info: AgentInfo | undefined): AgentModelOption[] {
  const rows = Array.isArray(info?.models) ? info!.models! : []
  const seen = new Set<string>()
  const out: AgentModelOption[] = []
  for (const row of rows) {
    const id = String(row?.id ?? '').trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const raw = typeof row?.label === 'string' && row.label.trim() !== '' ? row.label.trim()
      : typeof row?.displayName === 'string' && row.displayName.trim() !== '' ? row.displayName.trim()
        : ''
    out.push({ id, label: raw === '' || raw === id ? id : raw + '（' + id + '）' })
  }
  return out
}

/** 下拉里的 effort 项：服务端 efforts 优先，没有就 low/medium/high 兜底（codex 的老口径）。 */
export function effortsOf(info: AgentInfo | undefined): string[] {
  const rows = Array.isArray(info?.efforts) ? info!.efforts! : []
  const out = rows.map((row) => String(row ?? '').trim()).filter((row) => row !== '')
  return out.length > 0 ? Array.from(new Set(out)) : ['low', 'medium', 'high']
}

/** 读 GET /groups/agents 的答复；missing = 路由不存在（旧后端 404）⇒ 面板回落旧单页。 */
export function readAgentsAnswer(
  answer: Record<string, unknown> | null | undefined,
  status?: number,
): { missing: boolean; agents: AgentInfo[]; message: string } {
  const body = answer ?? {}
  const rows = Array.isArray(body.agents) ? (body.agents as AgentInfo[]) : []
  const message = String(body.message ?? '')
  const httpMissing = status === 404 || status === 0
  // 判据只看「答复里有没有 agents 数组」：旧宿主回 ok:true 但不带清单，同样算没有（否则会画三个假跳过 tab）。
  // ok:true + agents:[] = 路由在、只是什么都检测不到（这时按跳过态画，不回落）。
  const missing = !Array.isArray(body.agents)
  return { missing, agents: normalizeAgents(rows), message: httpMissing && message === '' ? '路由不存在' : message }
}

/** 四个 agent 一个不少：服务端没登记的就补成「没检测到」（面板按跳过态画，不可选）。 */
export function normalizeAgents(rows: unknown): AgentInfo[] {
  const list = Array.isArray(rows) ? (rows as AgentInfo[]) : []
  const byAgent = new Map<ExtAgent, AgentInfo>()
  for (const row of list) {
    const agent = asAgent(row?.agent)
    if (agent !== undefined) byAgent.set(agent, { ...row, agent, registered: true })
  }
  return EXT_AGENT_ORDER.map((agent) => byAgent.get(agent) ?? {
    agent,
    label: agentLabelOf(agent),
    available: false,
    version: '',
    installHint: '',
    models: [],
    efforts: [],
    registered: false,
  })
}

export interface AgentTab {
  agent: ExtAgent
  label: string
  /** 检测到了（可提交邀请）。 */
  available: boolean
  /** tab 能点进表单：只有可用才 true（用户要求：没检测到就跳过该选项）。 */
  selectable: boolean
  /** tab 上的小字：可用＝版本号 / 「需登录」；不可用＝「跳过」。 */
  stateText: string
  /** 不可用时的整段说明（跳过 + 原因 + 安装地址）；可用时是空串。 */
  skipText: string
  /** 登录态（'ok' | 'required' | 'unknown'；服务端没给＝'unknown'）。 */
  auth: string
  /** 需要登录（auth==='required'）：tab 上显示「需登录」，表单里给登录指引。 */
  needsLogin: boolean
  /** 需登录时的整段指引（登录方式 + 后果：投递会永久失败）；不需要登录时是空串。 */
  loginText: string
  version: string
  installHint: string
  models: AgentModelOption[]
  efforts: string[]
  defaultModel: string
  defaultEffort: string
  transport: string
}

/** tab 视图（面板与判据共用一份判定：可用性、跳过文案都从这里出）。 */
export function tabsOf(agents: AgentInfo[]): AgentTab[] {
  return normalizeAgents(agents).map((info) => {
    const agent = asAgent(info.agent) ?? 'codex'
    const label = typeof info.label === 'string' && info.label.trim() !== '' ? info.label.trim() : agentLabelOf(agent)
    const available = info.available === true
    const version = String(info.version ?? '').trim()
    const installHint = String(info.installHint ?? '').trim()
    const reason = info.registered === false ? '没检测到（后端没登记这个 agent）' : '没检测到'
    const skipText = available
      ? ''
      : '跳过：' + label + ' ' + reason + (installHint === '' ? '' : '（安装：' + installHint + '）')
    const auth = String(info.auth ?? '').trim() === '' ? 'unknown' : String(info.auth).trim()
    const needsLogin = available && auth === 'required'
    /*
     * 「需登录」**不禁用**（207 的判断，理由写在这儿别再讨论一遍）：
     * - 登录只能在 TUI 里做（codebuddy 没有 login 子命令），面板探针还有 30 分钟缓存，
     *   「先拉群、随后去终端登录」是合法顺序；禁掉会让人以为这台机器接不了；
     * - 真投递时后端会给 unauthenticated 永久失败 + 登录指引，不会静默烧重试。
     * 所以 tab 可点、只是把后果与指引摆在表单里。
     */
    const loginText = needsLogin
      ? '需登录：' + label + ' 当前未登录，现在邀请会失败（投递时归「永久失败·未登录」，不重试）。先照这样登录：' +
        (installHint === '' ? '在终端跑 ' + agent + ' 后执行 /login' : installHint)
      : ''
    return {
      agent,
      label,
      available,
      selectable: available,
      stateText: available ? (needsLogin ? '需登录' : version === '' ? '已检测到' : 'v' + version) : '跳过',
      skipText,
      auth,
      needsLogin,
      loginText,
      version,
      installHint,
      models: modelOptionsOf(info),
      efforts: effortsOf(info),
      defaultModel: String(info.defaultModel ?? '').trim(),
      defaultEffort: String(info.defaultEffort ?? '').trim(),
      transport: String(info.transport ?? '').trim(),
    }
  })
}

/** 成员 → agent（缺省 codex；只对外部成员有意义）。 */
export function agentOfMember(member: { kind?: string; codex?: { agent?: string } } | undefined): ExtAgent {
  return asAgent(member?.codex?.agent) ?? 'codex'
}

/** queue 只递话语义**只对 codex**成立（minimax/qoder 没有 queue）。 */
export function isQueueMember(member: { kind?: string; codex?: { agent?: string; mode?: string } } | undefined): boolean {
  return agentOfMember(member) === 'codex' && member?.codex?.mode === 'queue'
}

/**
 * 外部成员徽标（205 格式，三 agent 同格式）：⚡外部 · sol · 全开。
 * codex 的 queue 成员保留「·递话」后缀（199 口径）；minimax/qoder 不会出现 queue。
 */
export function badgeOf(
  member: { kind?: string; codex?: { agent?: string; mode?: string; model?: string; sandbox?: string } } | undefined,
): string {
  const agent = agentOfMember(member)
  const queue = isQueueMember(member) ? '·递话' : ''
  return ' ⚡外部' + queue + ' · ' + shortModel(member?.codex?.model, agent) + ' · ' + sandboxShort(member?.codex?.sandbox)
}

export interface InviteDraft {
  groupId: string
  agent: ExtAgent
  cwd: string
  name?: string
  model?: string
  effort?: string
  sandbox?: string
  approvalPolicy?: string
  writableRoots?: string[]
  /** 接已有会话/线程的键（codex＝线程 id）。 */
  resumeKey?: string
}

/** 提交前先本地拦一次（后端还会再校验）：返回中文原因，没毛病就是 undefined。 */
export function inviteIssueOf(draft: InviteDraft, tab?: AgentTab): string | undefined {
  if (String(draft.groupId ?? '').trim() === '') return '先选一个群'
  if (tab !== undefined && tab.selectable !== true) return tab.skipText === '' ? '这个 agent 没检测到，跳过它' : tab.skipText
  if (String(draft.cwd ?? '').trim() === '') return '填工作目录（绝对路径）'
  return undefined
}

/** POST /groups/agent/invite 的请求体：空值一律不带（缺省值只有后端一处真源）。 */
export function inviteBodyOf(draft: InviteDraft): Record<string, unknown> {
  const body: Record<string, unknown> = { groupId: draft.groupId, agent: draft.agent, cwd: String(draft.cwd ?? '').trim() }
  const name = String(draft.name ?? '').trim()
  if (name !== '') body.name = name
  if (String(draft.model ?? '') !== '') body.model = String(draft.model)
  if (String(draft.effort ?? '') !== '') body.effort = String(draft.effort)
  if (String(draft.sandbox ?? '') !== '') body.sandbox = String(draft.sandbox)
  if (String(draft.approvalPolicy ?? '') !== '') body.approvalPolicy = String(draft.approvalPolicy)
  const roots = (draft.writableRoots ?? []).map((one) => String(one).trim()).filter((one) => one !== '')
  if (roots.length > 0) body.writableRoots = roots
  if (String(draft.resumeKey ?? '').trim() !== '') body.resumeKey = String(draft.resumeKey).trim()
  return body
}

export interface PolicyDraft {
  groupId: string
  memberId: string
  model?: string
  effort?: string
  sandbox?: string
  approvalPolicy?: string
  writableRoots?: string[]
}

/** POST /groups/agent/policy 的请求体（下一 turn 生效；空值不带）。 */
export function policyBodyOf(draft: PolicyDraft): Record<string, unknown> {
  const body: Record<string, unknown> = { groupId: draft.groupId, memberId: draft.memberId }
  if (String(draft.model ?? '') !== '') body.model = String(draft.model)
  if (String(draft.effort ?? '') !== '') body.effort = String(draft.effort)
  if (String(draft.sandbox ?? '') !== '') body.sandbox = String(draft.sandbox)
  if (String(draft.approvalPolicy ?? '') !== '') body.approvalPolicy = String(draft.approvalPolicy)
  const roots = (draft.writableRoots ?? []).map((one) => String(one).trim()).filter((one) => one !== '')
  if (roots.length > 0) body.writableRoots = roots
  return body
}

/** 叫停请求体：{ groupId, memberId }。 */
export function interruptBodyOf(groupId: string, memberId: string): Record<string, unknown> {
  return { groupId, memberId }
}

/** 历史观测折叠用的正则（201 降噪）：五 agent 的 label 都认。 */
export const EXT_OBSERVE_HEAD = /^【(?:Codex|MiniMax|Qoder|CodeBuddy|Grok|KimiWork) 观测·(?:命令|文件)/
