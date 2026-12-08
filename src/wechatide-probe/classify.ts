/**
 * wechatide-probe/classify —— 入参归一 + 错误分类 + 回包整形（**全是纯函数**）。
 *
 * 为什么把这三件事从 service/tools 里抽出来单独成文件：本域真正会出错的环节是
 * 「probe.mjs 用中文说了一句什么」——那句话到 `errorKind` 的映射必须能被**喂向量**的
 * 判据逐条钉住（用户 2026-12-08 拍板：五类不许一起落 failed）。纯函数才好测，
 * 也才好在别机换成 MCP 通道时原样复用（换的只是端口适配器）。
 *
 * 分类依据是 probe.mjs 的**错误前缀**，不是退出码：它失败时一律 exit 1，退出码里没有
 * 信息量；而 `窗口没起：…` / `automation 没绑上…` / `game 作用域不可达…` /
 * `20s 内 console 缓冲区没命中…` / `叶子不存在：…` 这五个前缀是它自己写死的中文。
 */
import type { WechatIdeRequest, WechatIdeRunResult } from '../ports/index.js'
import {
  DEFAULT_PROJECT,
  WECHATIDE_ACTIONS,
  type WechatIdeAction,
  type WechatIdeErrorKind,
  type WechatIdeResponse,
} from './types.js'

/** 工具层白名单（其它键收进 `ignored[]` 显形——静默吞参数是本仓的老事故）。 */
const KNOWN_KEYS = ['action', 'project', 'expr', 'path', 'pattern', 'box', 'out'] as const

/** 每个动作**必须**带的参数（其余键对该动作无效，schema 里逐条写"仅 …"）。 */
const REQUIRED_PARAMS: Partial<Record<WechatIdeAction, readonly ('expr' | 'path' | 'pattern' | 'box' | 'out')[]>> = {
  open: [],
  enter: [],
  eval: ['expr'],
  set: ['path'],
  log: ['pattern'],
  shot: ['out'],
  pixels: ['box'],
}

/** 用法提示：缺参时直接给一句能照抄的调用。 */
export const WECHATIDE_USAGE: Record<WechatIdeAction, string> = {
  open: "wechatide_probe(action='open')",
  enter: "wechatide_probe(action='enter')",
  eval: "wechatide_probe(action='eval', expr='this.VfxConfig.get(\"effects.FireRayF3.fireRayF3.distM\")')",
  set: "wechatide_probe(action='set', path='VfxConfig._data.effects.X.Y=1.2')",
  log: "wechatide_probe(action='log', pattern='boss|invisible|alpha')",
  shot: "wechatide_probe(action='shot', out='_shots/probe/a.png')",
  pixels: "wechatide_probe(action='pixels', box='40,300,80,80', out='_shots/probe/a.json')",
}

const HINTS: Record<WechatIdeErrorKind, string> = {
  'window-not-open':
    '跑 E:/2-3本地服/_work/tools/devtools-auto.ps1（它会 open→确认窗口→auto），日志在 _work/devtools-auto.log；或手动开一次开发者工具',
  'automation-unbound': '再跑一次 action=open：它会重绑 automation 并用 evaluate(1+1) 自检',
  'game-scope-unreachable': '页面还没 boot 完：等几秒重试，或先 action=open 自检；本条所有动作都要求 game 作用域可达',
  'log-no-match': '先让现象发生再跑 log：模拟器 console 缓冲会滚动，历史行会被滚掉',
  'leaf-missing': "路径写错了：先用 action='eval' 探结构；set 只改已存在的叶子，不会新建",
  failed: '',
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** 入参归一的结论：要么一份可直接下发的 request，要么一句能照做的用法错。 */
export interface ParsedProbeArgs {
  ok: boolean
  request?: WechatIdeRequest
  message?: string
  hint?: string
  /** 传了但本工具不认的键（必须显形，不许静默吞）。 */
  ignored: string[]
}

/**
 * 把工具入参收敛成 `WechatIdeRequest`。
 *
 * 三条取向：
 * 1. **动作先判**：不认识的动作当场回"可用：…"，不猜；
 * 2. **缺参直接给用法**：让模型下一次调用就能改成对的，而不是反复试；
 * 3. **多余键进 ignored**：`.57` 那次高级档参数被静默滤掉，模型以为生效了。
 */
export function parseProbeArgs(args: Record<string, unknown> | undefined): ParsedProbeArgs {
  const input = asRecord(args)
  const ignored = Object.keys(input).filter((key) => !KNOWN_KEYS.includes(key as (typeof KNOWN_KEYS)[number])).sort()
  const rawAction = asString(input.action).trim()
  if (!WECHATIDE_ACTIONS.includes(rawAction as WechatIdeAction)) {
    return {
      ok: false,
      ignored,
      message: `未知动作：${rawAction === '' ? '（没给 action）' : rawAction}（可用：${WECHATIDE_ACTIONS.join(' / ')}）`,
      hint: 'action 必填，取七动作之一',
    }
  }
  const action = rawAction as WechatIdeAction
  const project = asString(input.project).trim() || DEFAULT_PROJECT
  const request: WechatIdeRequest = {
    action,
    project,
    expr: asString(input.expr),
    path: asString(input.path),
    pattern: asString(input.pattern),
    box: asString(input.box),
    out: asString(input.out),
  }
  const missing = (REQUIRED_PARAMS[action] ?? []).filter((key) => (request[key] ?? '').trim() === '')
  if (missing.length > 0) {
    return {
      ok: false,
      ignored,
      message: `${action} 缺参数：${missing.join(', ')}`,
      hint: '用法：' + WECHATIDE_USAGE[action],
    }
  }
  if (action === 'set' && !String(request.path ?? '').includes('=')) {
    return {
      ok: false,
      ignored,
      message: "set 的 path 必须写成 '<a.b.c>=<值>'（例如 VfxConfig._data.effects.X.Y=1.2）",
      hint: '用法：' + WECHATIDE_USAGE.set,
    }
  }
  return { ok: true, request, ignored }
}

/**
 * request → probe.mjs 的 argv（不含 node 与脚本路径本身）。
 *
 * 参数一律走显式开关（`--fn` / `--kv` / `--pattern` / `--box` / `--out`），不靠位置参数：
 * probe.mjs 里位置参数与 `--project` 的取值是会互相干扰的（`cmdEval` 的过滤逻辑就踩过），
 * 而适配器是把数组原样交给 `spawn` 的，没有 shell 引号问题。
 */
export function buildProbeArgs(request: WechatIdeRequest): string[] {
  const args: string[] = [request.action]
  if (request.action === 'eval' && request.expr !== undefined) args.push('--fn', request.expr)
  if (request.action === 'set' && request.path !== undefined) args.push('--kv', request.path)
  if (request.action === 'log' && request.pattern !== undefined) args.push('--pattern', request.pattern)
  if (request.action === 'pixels' && request.box !== undefined) args.push('--box', request.box)
  if ((request.action === 'shot' || request.action === 'pixels') && (request.out ?? '') !== '') args.push('--out', String(request.out))
  args.push('--project', request.project)
  return args
}

/** probe.mjs 五类错误的**前缀 → errorKind**（顺序无关，前缀互不重叠）。 */
const ERROR_RULES: ReadonlyArray<{ kind: WechatIdeErrorKind; pattern: RegExp }> = [
  { kind: 'window-not-open', pattern: /窗口没起/ },
  { kind: 'automation-unbound', pattern: /automation\s*没绑上/ },
  { kind: 'game-scope-unreachable', pattern: /game\s*作用域不可达/ },
  { kind: 'log-no-match', pattern: /console 缓冲区没命中|20s 内 console/ },
  { kind: 'leaf-missing', pattern: /叶子不存在/ },
]

/**
 * 从一段人话里认出五类显式语义之一；认不出返回 `undefined`（调用方落 `failed` 兜底）。
 *
 * 只是"认得出"——**不许**把认不出的也硬套成某一类：错报比不报更贵（模型会照着错的
 * hint 去开窗/重绑，白转一圈）。
 */
export function errorKindOf(text: string): WechatIdeErrorKind | undefined {
  for (const rule of ERROR_RULES) if (rule.pattern.test(text)) return rule.kind
  return undefined
}

/** 该错误类别的下一步（`failed` 没有通用建议，返回空串）。 */
export function hintOf(kind: WechatIdeErrorKind): string {
  return HINTS[kind]
}

/** 把 stdout 里那段 JSON 抠出来（probe.mjs 用 `console.log(JSON.stringify(res))`）。 */
export function parseProbeJson(stdout: string): Record<string, unknown> | undefined {
  const start = stdout.indexOf('{')
  if (start < 0) return undefined
  const candidates = [stdout.slice(start)]
  const end = stdout.lastIndexOf('}')
  if (end > start) candidates.push(stdout.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      /* 换下一个候选 */
    }
  }
  return undefined
}

/**
 * 失败人话的取值优先级：**结构化字段 > stderr 的人话 > stdout 的非 JSON 行**。
 *
 * 为什么不直接回 stderr 原文：probe.mjs 会打两遍（stdout 一份 `{ok:false,error}`、
 * stderr 一份 `[probe] 失败：…`），把两段拼起来给模型，它会在正文里复读两遍。
 */
export function failureTextOf(result: WechatIdeRunResult, parsed: Record<string, unknown> | undefined): string {
  if (parsed) {
    const direct = asString(parsed.error) || asString(parsed.message)
    if (direct.trim() !== '') return direct.trim()
  }
  for (const raw of [result.stderr, result.stdout]) {
    for (const line of String(raw ?? '').split(/\r?\n/)) {
      const cleaned = line.replace(/^\s*\[probe\]\s*(失败|异常)?\s*[：:]?\s*/, '').trim()
      if (cleaned === '' || cleaned.startsWith('{') || cleaned.startsWith('}')) continue
      return cleaned.slice(0, 600)
    }
  }
  return ''
}

/**
 * 一次动作的原始结果 → 回包。
 *
 * 成功：把 probe.mjs 的字段原样带上（old/new/rgb/hsv/out/bytes…），只补 `action` / `ok` / 耗时。
 * `set` 额外保证带 `note`：**"仅运行时，刷新即失效"是这条动作的语义**，不能因为某一版
 * probe.mjs 忘了写就从回包里消失（用户 2026-12-08 明确要求）。
 */
export function classifyRun(request: WechatIdeRequest, result: WechatIdeRunResult): WechatIdeResponse {
  const elapsed = typeof result.durationMs === 'number' ? { elapsedMs: result.durationMs } : {}
  const failure = asString(result.failure).trim()
  if (failure !== '') {
    return {
      ok: false,
      action: request.action,
      errorKind: 'failed',
      message: `probe.mjs 没跑起来：${failure}`,
      hint: '检查脚本路径 E:/2-3本地服/_work/tools/probe.mjs 与本机 node（子进程起不来不是动作失败）',
      ...elapsed,
    }
  }
  const parsed = parseProbeJson(result.stdout)
  if (parsed !== undefined && parsed.ok === true) {
    const body: WechatIdeResponse = { ...parsed, action: request.action, ok: true, ...elapsed }
    if (request.action === 'set') {
      const note = asString(body.note).trim()
      body.note = note === '' ? '仅运行时，刷新即失效' : note
    }
    return body
  }
  const text = failureTextOf(result, parsed === undefined || parsed.ok === true ? undefined : parsed)
  const kind = errorKindOf(text) ?? 'failed'
  const hint = hintOf(kind)
  return {
    ok: false,
    action: request.action,
    errorKind: kind,
    message: text === '' ? '动作失败，但 probe.mjs 没给出原因（stdout / stderr 都空）' : text,
    ...(hint === '' ? {} : { hint }),
    ...elapsed,
  }
}
