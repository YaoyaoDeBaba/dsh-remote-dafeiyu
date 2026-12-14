/**
 * grok/transport —— xAI Grok Build CLI 的 argv 与 JSON 解析（2026-12-14，216）。
 *
 * 冻结契约 216 的 argv（顺序不能改，判据钉着）：
 *   grok -p --output-format json --permission-mode bypassPermissions [--model <model>] [--resume <key>] --cwd <cwd>
 *     （续接：有 sessionKey ⇒ `--resume <key>`（短别名 -r）；没有 ⇒ 不带，由 CLI 新建，sessionId 从结果 JSON 里捞回。）
 *
 * ⚠️ 218 踩坑（2026-12-14 真机）：`--session-id` 的语义是「用这个 UUID 建**新**会话」，不是续接。
 * 首回合把 CLI 分配的 id 写回成员，次回合拿它当 --session-id 传 ⇒ `Session ID … is already in use` 连续失败。
 * 续接唯一正确的旗标是 --resume。
 * PROMPT 走 argv 而非 stdin：grok -p 的正文是位置参数（`--prompt-file` 只要 JSON content blocks，太重）。
 * 结果取 stdout 里的 JSON（--output-format json，事件流形式）：逐行找 type==='result' 的那条。
 *
 * 输出形状（2026-12-14 实测 grok 1.0.112，未登录）：
 *   {"type":"error","message":"Not signed in. To authenticate without a browser, run:\n  grok login --device-code…"}  + exit 1
 * 登录后的成功形状（同族 Cursor/Claude print 模式）：{type:'result', result:'…', session_id:'…', is_error?:false} ——
 * 新会话首回合是否满足这条形状，联调时要再跑一次真机确认（见交付遗留项）。
 */
import { homedir } from 'node:os'
import type { CliAdapter, CliInvocationInput, CliParseResult } from '../cliagent/types.js'
import { lastJsonObject, modelNameOf } from '../cliagent/types.js'
import {
  GROK_AGENT,
  GROK_DEFAULT_EFFORT,
  GROK_DEFAULT_MODEL,
  GROK_EFFORTS,
  GROK_INSTALL_HINT,
  GROK_LABEL,
  GROK_LOGIN_HINT,
  GROK_MODELS,
} from './types.js'

export function grokInvocation(input: CliInvocationInput): { argv: string[]; input: string } {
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
      ...(sessionKey === '' ? [] : ['--resume', sessionKey]),
      '--cwd',
      input.cwd,
      input.prompt,
    ],
    input: '',
  }
}

/** 括号配平扫描：stdout 里可能夹着日志/进度，逐块找出能解析的 JSON（照 codebuddy 的容错写法）。 */
function balancedJsonBlocks(text: string): unknown[] {
  const out: unknown[] = []
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch !== '[' && ch !== '{') continue
    let depth = 0
    let inStr = false
    let esc = false
    let end = -1
    for (let j = i; j < text.length; j += 1) {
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
    if (end > i) {
      try { out.push(JSON.parse(text.slice(i, end + 1))) ; i = end } catch { /* 不是合法块，继续往后找 */ }
    }
  }
  return out
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  return JSON.stringify(value)
}

interface GrokEvent {
  type?: string
  subtype?: string
  result?: unknown
  session_id?: string
  sessionId?: string
  is_error?: boolean
  error?: unknown
  message?: unknown
  model?: unknown
  /** 2026-12-14 真机实测（登录后）：成功形状是扁平对象 {text, stopReason, sessionId, ...}，不是 type:'result'。 */
  text?: unknown
  stopReason?: unknown
}

/** 从事件里认出 type==='result'（成功）与 type==='error'（失败）；都认不出来返回 undefined。 */
function pickEvent(stdout: string): GrokEvent | undefined {
  const blocks = balancedJsonBlocks(stdout)
  const flat: unknown[] = []
  for (const block of blocks) {
    if (Array.isArray(block)) flat.push(...block)
    else flat.push(block)
  }
  const rows = flat.filter((row): row is GrokEvent => row !== null && typeof row === 'object')
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!
    if (row.type === 'result') return row
  }
  // 真机成功口径（216 联调）：{text, stopReason, sessionId}；stopReason 非 end_turn 视为异常停止。
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!
    if (typeof row.text === 'string' && (row.sessionId !== undefined || row.stopReason !== undefined)) return row
  }
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!
    if (row.type === 'error' || (row.message !== undefined && row.result === undefined && row.session_id === undefined)) return row
  }
  return undefined
}

export function parseGrokResult(stdout: string): CliParseResult | undefined {
  const event = pickEvent(stdout) ?? (lastJsonObject(stdout) as GrokEvent | undefined)
  if (event === undefined) return undefined
  const sessionRaw = event.session_id ?? event.sessionId
  const sessionId = typeof sessionRaw === 'string' && sessionRaw !== '' ? sessionRaw : undefined
  const served = modelNameOf(event.model)
  if (event.type === 'error') {
    const message = textOf(event.message ?? event.error ?? 'grok 回合失败').slice(0, 500)
    return {
      status: 'failed',
      output: '',
      error: message,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(served === undefined ? {} : { servedModel: served }),
      raw: event,
    }
  }
  const subtype = String(event.subtype ?? '')
  const stopReason = String(event.stopReason ?? '')
  // 216：stopReason 不是 end_turn（aborted/max_turns 等）＝这一回合没正常收尾，按 failed 交失败分类，别当成功投给群。
  const failed =
    event.is_error === true || subtype.startsWith('error') || (stopReason !== '' && stopReason !== 'end_turn')
  const isTextShape = typeof event.text === 'string'
  return {
    status: failed ? 'failed' : 'completed',
    output: textOf(isTextShape ? event.text : event.result ?? ''),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(served === undefined ? {} : { servedModel: served }),
    ...(failed ? { error: textOf(event.result ?? subtype).slice(0, 300) } : {}),
    raw: event,
  }
}

/**
 * grok 的 execEnv（216）：登录态落在 ~/.grok（CLI 自己管）；这里只补一条纪律——
 * 未设置 HOME/USERPROFILE 的子进程会把状态落到奇怪的地方，显式兜一层。
 */
export function grokEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = homedir()
  const env: NodeJS.ProcessEnv = { ...base }
  if (env.USERPROFILE === undefined || env.USERPROFILE === '') env.USERPROFILE = home
  if (env.HOME === undefined || env.HOME === '') env.HOME = home
  return env
}

export const grokAdapter: CliAdapter = {
  id: GROK_AGENT,
  label: GROK_LABEL,
  exeNames: ['grok'],
  defaultModel: GROK_DEFAULT_MODEL,
  models: GROK_MODELS,
  defaultEffort: GROK_DEFAULT_EFFORT,
  efforts: GROK_EFFORTS,
  supportsEffort: false,
  installHint: GROK_INSTALL_HINT,
  loginHint: GROK_LOGIN_HINT,
  /* 登录态探针（216）：`grok models` 不需要 turn——未登录打 'You are not authenticated.'（⇒ required），
   * 已登录直接列模型（⇒ ok）。不烧额度，比 print 探针干净。 */
  authProbeArgv: ['models'],
  transport: 'cli',
  capabilities: { policy: true, interrupt: true, observe: false },
  buildInvocation: grokInvocation,
  parseResult: parseGrokResult,
  execEnv: grokEnv,
}