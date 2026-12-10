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
/* 2026-12-10 联调第二轮：CodeBuddy 在做带工具调用的任务时，stdout 里除 JSON 数组还会有噪声，
 * 旧的 lastJsonObject 会从中间某个 '{' 开始截，截出非法片段。这里改成括号配平扫描：
 * 从第一个 '[' 或 '{' 起按字符串感知的配平找完整块，逐块尝试解析，取最后一个能解析出
 * type==='result' 的项。 */
function balancedJsonBlocks(text: string): unknown[] {
  const out: unknown[] = []
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch !== '[' && ch !== '{') continue
    const start = i
    let depth = 0
    let inStr = false
    let esc = false
    let end = -1
    for (let j = start; j < text.length; j += 1) {
      const c = text[j]
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === '"') inStr = false
        continue
      }
      if (c === '"') { inStr = true; continue }
      if (c === '[' || c === '{') depth += 1
      else if (c === ']' || c === '}') { depth -= 1; if (depth === 0) { end = j; break } }
    }
    if (end > start) {
      try { out.push(JSON.parse(text.slice(start, end + 1))) ; i = end } catch { /* 不是合法块，继续往后找 */ }
    }
  }
  return out
}
export function parseCodebuddyResult(stdout: string): CliParseResult | undefined {
  // 2026-12-10 真机实测：--output-format json 吐的是**数组**（file-history-snapshot / message / result），
  // 不是"末行单对象"。整体 parse 数组，取最后一个 type==='result' 的项；单对象形状保留兜底。
  const trimmed = stdout.trim()
  let json: any = undefined
  // 先整体试一次（快路径）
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
  if (json === undefined) {
    // 噪声容错：括号配平扫描，取最后一个含 type==='result' 的块（数组里再挑 result 项）
    const blocks = balancedJsonBlocks(stdout)
    for (let b = blocks.length - 1; b >= 0 && json === undefined; b -= 1) {
      const blk: any = blocks[b]
      if (Array.isArray(blk)) {
        for (let i = blk.length - 1; i >= 0; i -= 1) { if (blk[i] && blk[i].type === 'result') { json = blk[i]; break } }
        if (json === undefined && blk.length > 0 && blk[blk.length - 1] && typeof blk[blk.length - 1] === 'object') json = blk[blk.length - 1]
      } else if (blk && typeof blk === 'object' && (blk.type === 'result' || blk.result !== undefined || blk.session_id !== undefined)) {
        json = blk
      }
    }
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
