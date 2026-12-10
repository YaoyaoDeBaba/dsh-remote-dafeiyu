/**
 * codebuddy/transport —— CodeBuddy CLI 的 argv 与 JSON 解析（2026-12-10，207）。
 *
 * 冻结契约 207 的 argv（顺序不能改，判据钉着）：
 *   codebuddy -p --output-format json --permission-mode bypassPermissions [--model <model>] [--session-id <key>]
 * stdin = 任务正文；结果取 stdout 末行 JSON。
 *
 * 输出形状（CodeBuddy 的 --output-format json 与 Claude Code 同族：one final result）：
 *   {"type":"result","subtype":"success","is_error":false,"result":"…","session_id":"…", …}
 * 实测限制（2026-12-10，本机未登录）：print 模式 exit 0、只打一行纯文本
 *   "Authentication required. Please use /login command to sign in to your account"，
 * 没有 JSON —— 这条走 runner 的 classifyCliFailure（AUTH_RE ⇒ unauthenticated），不是 bad-json。
 * 登录后必须再跑一次真机确认 session_id / result 字段名（见交付遗留项）。
 */
import type { CliAdapter, CliInvocationInput, CliParseResult } from '../cliagent/types.js'
import { lastJsonObject, modelNameOf } from '../cliagent/types.js'
import {
  CODEBUDDY_AGENT,
  CODEBUDDY_DEFAULT_EFFORT,
  CODEBUDDY_DEFAULT_MODEL,
  CODEBUDDY_EFFORTS,
  CODEBUDDY_INSTALL_HINT,
  CODEBUDDY_LABEL,
  CODEBUDDY_LOGIN_HINT,
  CODEBUDDY_MODELS,
} from './types.js'

export function codebuddyInvocation(input: CliInvocationInput): { argv: string[]; input: string } {
  const model = String(input.model ?? '').trim()
  const sessionKey = String(input.sessionKey ?? '').trim()
  return {
    argv: [
      '-p',
      '--output-format',
      'json',
      '--permission-mode',
      'bypassPermissions',
      ...(model === '' ? [] : ['--model', model]),
      ...(sessionKey === '' ? [] : ['--session-id', sessionKey]),
    ],
    input: input.prompt,
  }
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  return JSON.stringify(value)
}

/** 解析 CodeBuddy 的末行 JSON：result 正文 + session_id 续接键 + is_error/subtype 判失败。 */
export function parseCodebuddyResult(stdout: string): CliParseResult | undefined {
  // 2026-12-10 真机实测：--output-format json 吐的是**数组**（file-history-snapshot / message / result），
  // 不是"末行单对象"。整体 parse 数组，取最后一个 type==='result' 的项；单对象形状保留兜底。
  const trimmed = stdout.trim()
  let json: any = undefined
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const whole = JSON.parse(trimmed)
      if (Array.isArray(whole)) {
        for (let i = whole.length - 1; i >= 0; i -= 1) {
          const it = whole[i]
          if (it && typeof it === 'object' && (it as any).type === 'result') { json = it; break }
        }
        if (json === undefined && whole.length > 0 && typeof whole[whole.length - 1] === 'object') json = whole[whole.length - 1]
      } else if (whole && typeof whole === 'object') {
        json = whole
      }
    } catch { /* 落到单对象兜底 */ }
  }
  if (json === undefined) json = lastJsonObject(stdout)
  if (json === undefined) return undefined
  const hasShape =
    json.type === 'result' || json.result !== undefined || json.session_id !== undefined ||
    json.sessionId !== undefined || json.subtype !== undefined || json.is_error !== undefined
  if (!hasShape) return undefined
  const subtype = String(json.subtype ?? '')
  const failed =
    json.is_error === true || subtype.startsWith('error') || json.status === 'error' || json.status === 'failed'
  const sessionRaw = json.session_id ?? json.sessionId
  const output = textOf(json.result ?? json.answer ?? json.response ?? '')
  const errorRaw = json.error ?? json.error_message ?? (failed ? (json.result ?? subtype) : undefined)
  return {
    status: failed ? 'failed' : 'completed',
    output,
    ...(typeof sessionRaw === 'string' && sessionRaw !== '' ? { sessionId: sessionRaw } : {}),
    ...(modelNameOf(json.model) === undefined ? {} : { servedModel: modelNameOf(json.model) }),
    ...(errorRaw === undefined || errorRaw === null ? {} : { error: textOf(errorRaw).slice(0, 300) }),
    raw: json,
  }
}

export const codebuddyAdapter: CliAdapter = {
  id: CODEBUDDY_AGENT,
  label: CODEBUDDY_LABEL,
  exeNames: ['codebuddy', 'cbc'],
  defaultModel: CODEBUDDY_DEFAULT_MODEL,
  models: CODEBUDDY_MODELS,
  defaultEffort: CODEBUDDY_DEFAULT_EFFORT,
  efforts: CODEBUDDY_EFFORTS,
  supportsEffort: true,
  installHint: CODEBUDDY_INSTALL_HINT,
  loginHint: CODEBUDDY_LOGIN_HINT,
  /* 登录态探针（207）：最小 print。未登录 → 一行 Authentication required（⇒ required）；
   * 已登录 → 一行 JSON result（⇒ ok）。加 --max-turns 1 把已登录时的成本压到最小。 */
  authProbeArgv: ['-p', '--output-format', 'json', '--max-turns', '1', 'ok'],
  transport: 'cli',
  capabilities: { policy: true, interrupt: true, observe: false },
  buildInvocation: codebuddyInvocation,
  parseResult: parseCodebuddyResult,
}
