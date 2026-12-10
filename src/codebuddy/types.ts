/**
 * codebuddy/types —— CodeBuddy（腾讯 codebuddy / cbc CLI，v2.190.0）外部成员的常量（2026-12-10，207）。
 *
 * 冻结契约 207#1：成员仍是 kind:'codex' + codex.agent:'codebuddy'；
 * 默认模型 'default-model'（CLI 自己的自动档），不支持推理档位（efforts=[]，不传 --effort）。
 *
 * models 来源：`codebuddy --help` 里 --model 那行的
 * "Currently supported: (default-model, fast-model, …, custom-local:glm-5.2)"（2026-12-10 实测 v2.190.0）。
 * 它是 CLI 自己的别名表，不是真实 model id —— 所以原样透传、不做归一。
 */

export const CODEBUDDY_AGENT = 'codebuddy' as const
export const CODEBUDDY_LABEL = 'CodeBuddy'
// 2026-12-10 真机实测：**不传 --model** 时 CLI 用 ~/.codebuddy/chat-model-preferences.json 的 lastModelId
// （用户自定义模型 custom-local:deepseek-v4-flash）；而传 --model default-model 反而报 Authentication required。
// ⇒ 缺省不传 --model，走 CLI 默认；只有显式配置 model 时才透传。
export const CODEBUDDY_DEFAULT_MODEL = ''
/** CodeBuddy 有 --effort，但 207 冻结契约不启用它（efforts=[]、不传）：先跑通主链，档位后续再加。 */
// 2026-12-10 实测 --help：--effort <minimal|low|medium|high|xhigh|max>；缺省不传（走 CLI 默认档）。
export const CODEBUDDY_DEFAULT_EFFORT = ''
export const CODEBUDDY_EFFORTS: string[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const CODEBUDDY_MODELS: Array<{ id: string; label?: string }> = [
  { id: 'custom-local:deepseek-v4-flash', label: '自定义 deepseek-v4-flash（当前默认）' },
  { id: 'custom-local:glm-5.2', label: '自定义 glm-5.2' },
  { id: 'default-model', label: 'Default（自动档）' },
  { id: 'fast-model', label: 'Fast' },
  { id: 'balanced-model', label: 'Balanced' },
  { id: 'primary-model', label: 'Primary' },
  { id: 'deep-model', label: 'Deep' },
  { id: 'hy4-preview' },
  { id: 'hy3' },
  { id: 'deepseek-v4.1-flash' },
  { id: 'gpt-6-astra' },
  { id: 'gpt-5.6-sol' },
  { id: 'gpt-5.6-terra' },
  { id: 'gpt-5.6-luna' },
  { id: 'gpt-5.5' },
  { id: 'gpt-5.4' },
  { id: 'gemini-3.5-flash' },
  { id: 'glm-5.3-flash' },
  { id: 'glm-5.3' },
  { id: 'glm-5.2' },
  { id: 'kimi-k3' },
  { id: 'kimi-k2.6' },
  { id: 'kimi-k2.8-preview' },
  { id: 'custom-local:glm-5.2' },
]
export const CODEBUDDY_INSTALL_HINT =
  '安装：npm i -g @tencent-ai/codebuddy-code（命令 codebuddy / cbc）；登录：终端跑 codebuddy 后在 TUI 里 /login（无 login 子命令；未登录时投递报永久失败，不重试）'
/** 未登录时给用户的照做指引（207 unauthenticated 档的审计文案）。 */
export const CODEBUDDY_LOGIN_HINT = '在终端跑 codebuddy 打开 TUI，执行 /login 完成登录（CodeBuddy 没有 login 子命令）；登录成功后重投那条消息'
