/**
 * codex/config —— 策略归一 + 协议载荷（2026-12-09，205）。
 *
 * 治「群线程比桌面更紧 ⇒ 经常被沙箱挡住」：原实现把 sandbox 写死 workspace-write、不传 model。
 * 205 默认值按**用户 2026-12-09 11:2x 拍板**：
 * - model = gpt-6.2-sol（别名 sol / astra / astra63 → gpt-6.2-sol / gpt-6.2-astra / gpt-6.3-astra）；
 * - effort = medium（中档；start 与每 turn 都带，允许显式覆盖）；
 * - sandbox = danger-full-access（standing 授权：「默认全开，除非要求限制」）；
 *   限制档 read-only / workspace-write 只在显式指定时生效，可写根仅限制档有意义；
 * - approvalPolicy = never（保持 199/修正③ 口径）。
 *
 * 本文件只做纯函数（判据直接喂向量），不读真机文件。
 */
import path from 'node:path'
import {
  CODEX_MODEL_ALIASES,
  DEFAULT_CODEX_EFFORT,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_POLICY,
  type CodexEffectivePolicy,
  type CodexPolicy,
} from './types.js'

/** 别名归一：sol/astra（大小写不敏感）→ 全名；全名原样；其它原样（校验交给 model/list）。 */
export function resolveModelAlias(raw: string | undefined): string {
  const text = String(raw ?? '').trim()
  if (text === '') return DEFAULT_CODEX_MODEL
  const alias = CODEX_MODEL_ALIASES[text.toLowerCase()]
  return alias ?? text
}

/** 可写根归一：去空白、去重（大小写不敏感，win32 口径）、保持顺序。 */
export function normalizeRoots(roots: ReadonlyArray<string> | undefined): string[] {
  const out: string[] = []
  for (const root of roots ?? []) {
    const one = String(root ?? '').trim()
    if (one === '') continue
    if (!out.some((row) => row.toLowerCase() === one.toLowerCase())) out.push(one)
  }
  return out
}

/**
 * 可写根校验：只收绝对路径（相对路径在限制档里没有任何意义，早报错比被沙箱挡住好）。
 * 返回中文错 + 归一后的列表。
 */
export function validateWritableRoots(roots: ReadonlyArray<string> | undefined): { ok: boolean; roots: string[]; message?: string } {
  const list = normalizeRoots(roots)
  for (const root of list) {
    if (!path.isAbsolute(root)) return { ok: false, roots: list, message: '可写根要绝对路径（例 D:\\work\\dsh-remote-dafeiyu），收到的是「' + root + '」。' }
  }
  return { ok: true, roots: list }
}

/**
 * 策略归一：显式值 > 内置默认（model gpt-6.2-sol / effort medium / danger-full-access / never）。
 * model 收别名；effort 只 trim（schema 是模型自报的自由字符串，不硬编码枚举）。
 */
export function resolveCodexPolicy(input: Partial<CodexPolicy>): CodexPolicy {
  const policy: CodexPolicy = {
    model: resolveModelAlias(input.model),
    effort: String(input.effort ?? '').trim() || DEFAULT_CODEX_EFFORT,
    sandbox: input.sandbox ?? DEFAULT_CODEX_POLICY.sandbox,
    approvalPolicy: input.approvalPolicy ?? DEFAULT_CODEX_POLICY.approvalPolicy,
  }
  const roots = normalizeRoots(input.writableRoots)
  if (roots.length > 0) policy.writableRoots = roots
  return policy
}

/** 成员生效策略（回执/面板/徽标用；恒有 model/effort/sandbox/approvalPolicy）。 */
export function effectivePolicy(policy: Partial<CodexPolicy> | undefined): CodexEffectivePolicy {
  const merged = policy ?? {}
  return {
    model: resolveModelAlias(merged.model),
    effort: String(merged.effort ?? '').trim() || DEFAULT_CODEX_EFFORT,
    sandbox: merged.sandbox ?? DEFAULT_CODEX_POLICY.sandbox,
    approvalPolicy: merged.approvalPolicy ?? DEFAULT_CODEX_POLICY.approvalPolicy,
    writableRoots: normalizeRoots(merged.writableRoots),
  }
}

/**
 * turn/start 的 sandboxPolicy 载荷（schema v2 TurnStartParams.sandboxPolicy = SandboxPolicy）。
 * - danger-full-access → { type: 'dangerFullAccess' }（默认档，standing 授权）；
 * - read-only → { type: 'readOnly' }；
 * - workspace-write → { type: 'workspaceWrite', writableRoots: [cwd, ...额外可写根] }（cwd 恒在首位）。
 */
export function sandboxPolicyPayload(policy: Partial<CodexPolicy>, cwd: string): Record<string, unknown> {
  const sandbox = policy.sandbox ?? DEFAULT_CODEX_POLICY.sandbox
  if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' }
  if (sandbox === 'read-only') return { type: 'readOnly' }
  const roots: string[] = [cwd]
  for (const root of normalizeRoots(policy.writableRoots)) {
    if (!roots.some((one) => one.toLowerCase() === root.toLowerCase())) roots.push(root)
  }
  return { type: 'workspaceWrite', writableRoots: roots }
}

/** thread/start·resume 的 config 覆写（toml 形状）：仅 workspace-write 时给 writable_roots。 */
export function workspaceWriteConfig(cwd: string, policy: Partial<CodexPolicy>): Record<string, unknown> | undefined {
  if ((policy.sandbox ?? DEFAULT_CODEX_POLICY.sandbox) !== 'workspace-write') return undefined
  const roots: string[] = [cwd]
  for (const root of normalizeRoots(policy.writableRoots)) {
    if (!roots.some((one) => one.toLowerCase() === root.toLowerCase())) roots.push(root)
  }
  return { sandbox_workspace_write: { writable_roots: roots } }
}
