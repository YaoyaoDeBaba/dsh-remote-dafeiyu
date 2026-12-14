/**
 * grok/types —— xAI 官方 Grok Build CLI（命令 grok，npm 包 @xai-official/grok）外部成员的常量（2026-12-14，216）。
 *
 * 冻结契约 216#1：成员仍是 kind:'codex' + codex.agent:'grok'；
 * 默认模型 grok-4.7（2026-12-14 登录后 `grok models` 实测的 default；未登录时曾报 grok-4.6），不支持推理档位（efforts=[]，不传 --reasoning-effort）。
 *
 * models 来源：`grok models` 输出（未登录也给 default + Available models 列表）。
 * 未登录时 `grok -p` exit 1 + JSON {type:'error', message:'Not signed in…'}，归 unauthenticated（永久 + 登录指引）。
 */

export const GROK_AGENT = 'grok' as const
export const GROK_LABEL = 'Grok'
export const GROK_DEFAULT_MODEL = 'grok-4.7'
/** 216 冻结契约：不启用推理档位（--reasoning-effort 等真机联调后再开）。 */
export const GROK_DEFAULT_EFFORT = ''
export const GROK_EFFORTS: string[] = []
/**
 * 2026-12-14 登录后实测 `grok models`（grok 1.0.112）：default grok-4.7，另有 grok-4.7-build-fast / grok-4.6 / grok-4.5。
 * 未登录时只报 grok-4.6/4.5 —— 模型清单**随登录态变化**，所以这里的 defaultModel 只是兜底，
 * 别名归一认 catalog（小写精确 + 数字形如 4.7），新模型上线时改这一处即可。
 */
export const GROK_MODELS: Array<{ id: string; label?: string }> = [
  { id: 'grok-4.7', label: 'Grok 4.7（CLI 默认）' },
  { id: 'grok-4.7-build-fast', label: 'Grok 4.7 Build Fast' },
  { id: 'grok-4.6', label: 'Grok 4.6' },
  { id: 'grok-4.5', label: 'Grok 4.5' },
]
export const GROK_INSTALL_HINT =
  '安装：npm i -g @xai-official/grok（命令 grok；官方脚本 irm https://x.ai/cli/unified/install.ps1 | iex）；登录：grok login（SSH/无浏览器用 grok login --device-auth），或设 XAI_API_KEY'
/** 未登录时给用户的照做指引（216 unauthenticated 档的审计文案）。 */
export const GROK_LOGIN_HINT =
  '在终端跑 grok login（远程机用 grok login --device-auth，或先 export XAI_API_KEY="xai-..."）；登录成功后重投那条消息'