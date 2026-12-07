/**
 * group-envelope — 群消息的**显示层**清理规则（2026-12-07 用户拍板，197；198 修启动时序竞态）。
 *
 * 口径（与投递正文一字不动的服务端约定配套）：
 * · 会话流里群消息的尾巴三段——成员表一行（成员：/群成员：起）、【群公告】段（含多行全文）、
 *   纪律段（精简一行或全文多行）及其后的用法/协作对象行——在**显示层**整段隐藏；
 * · 保留头部（【群 … · 来自 …】）＋干净正文；
 * · 模型收到的投递正文不受影响（纪律效力不变）——这里只注册宿主 userText 的
 *   `text` 替换节点：data.text 是原文子串、display 为空串 = 显示层隐藏，原文与坐标不动。
 *
 * 宿主契约：dsh-client-ui-conversation/src/client/contract/user-text.ts（forward matcher，
 * 一次只返回一个候选）；先例：@deepseek-ai/dsh-message-quotes 的 quoteRule、
 * dsh-client-ui-reference 的 fileReferenceRule。
 *
 * 软探测纪律：boot 早期 uiConversation 可能尚未 provide（197 真机：热加载晚期生效、重启后
 * 早期挂载拿不到面就静默放弃）。198 起拿不到 register 面每 500ms 重试、总尝试上限 120（≈60s），
 * 最终拿不到也只 warn 一次、不抛——这一半抛异常会让整页 web boot 失败（main.ts 顶部三条纪律）。
 */

/** 规则 id（判据与宿主侧排查都认它）。 */
export const GROUP_ENVELOPE_RULE_ID = 'dafeiyu-group-envelope'

/** text 替换节点的最小形状（宿主 UserTextNode<'text'> 的子集，避免跨代类型依赖）。 */
export interface GroupEnvelopeNode {
  id: 'text'
  start: number
  end: number
  data: { text: string; display: string }
}

/**
 * gate：只认插件投递的信封——以「【群 」开头且含「 · 来自 」。
 * 用户手打文本（哪怕含【群】字样）、入群/成员变动/分工等一次性通知（头部不带「· 来自」）
 * 都不命中，保持原样。
 */
function envelopeTailStart(text: string): number | undefined {
  if (!text.startsWith('【群 ') || !text.includes(' · 来自 ')) return undefined
  const headerEnd = text.indexOf('\n')
  if (headerEnd < 0) return undefined
  // 头部之后第一个 /^(群成员|成员)：/m 的行首 = 尾巴起点（brief 是「成员：」，full 是「群成员：」）。
  const marker = /^(?:群成员|成员)：/m.exec(text.slice(headerEnd + 1))
  if (marker === null) return undefined
  return headerEnd + 1 + marker.index
}

/** forward matcher：一次只返回一个候选；from 越过尾巴起点后不再有候选。 */
export const groupEnvelopeRule = {
  id: GROUP_ENVELOPE_RULE_ID,
  order: 0,
  match(text: string, from: number): GroupEnvelopeNode | undefined {
    if (typeof text !== 'string') return undefined
    const tailStart = envelopeTailStart(text)
    if (tailStart === undefined) return undefined
    if (tailStart < from || tailStart >= text.length) return undefined
    return {
      id: 'text',
      start: tailStart,
      end: text.length,
      data: { text: text.slice(tailStart), display: '' },
    }
  },
}

interface EnvelopeContext {
  get?<T>(name: string, optional?: true): T | undefined
  effect?(execute: () => (() => unknown) | void): unknown
}

/** devtools 排查锚点：globalThis.__dafeiyuEnvelopeState，每次尝试更新。 */
export interface GroupEnvelopeState {
  mounted: boolean
  attempts: number
  lastError?: string
}

/** 重试节拍（198）：500ms 一次；总尝试上限 120（含首次，≈60s）。 */
const RETRY_INTERVAL_MS = 500
const MAX_ATTEMPTS = 120

/** console 不可用（老壳/极端沙箱）时静默跳过，不许挡挂载。 */
function envelopeLog(level: 'info' | 'warn', message: string): void {
  try {
    const c = (globalThis as unknown as { console?: Record<string, unknown> }).console
    const fn = c?.[level]
    if (typeof fn === 'function') (fn as (m: string) => void).call(c, message)
  } catch {
    /* 静默跳过 */
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把规则挂上宿主的 userText 注册表。返回幂等 cleanup（main.ts 卸载时调），
 * cleanup 同时清掉重试定时器；有 ctx.effect 时注册同时交给 cordis 作用域兜底
 * （先例：message-quotes 的 ctx.effect 注册）。
 *
 * 198：boot 早期拿不到 register 面（服务尚未 provide）不再静默放弃——每 500ms 重试，
 * 总尝试上限 120（含首次，≈60s）；拿到即注册并停止重试。挂载成功 console.info 一行；
 * 到上限仍拿不到 console.warn 一次、不抛（老宿主代际）。每次尝试更新
 * globalThis.__dafeiyuEnvelopeState = { mounted, attempts, lastError? }。
 */
export function mountGroupEnvelopeRule(ctx: EnvelopeContext): (() => void) | undefined {
  const state: GroupEnvelopeState = { mounted: false, attempts: 0 }
  try {
    ;(globalThis as { __dafeiyuEnvelopeState?: GroupEnvelopeState }).__dafeiyuEnvelopeState = state
  } catch {
    /* globalThis 不可写也不挡挂载 */
  }
  let register: ((rule: typeof groupEnvelopeRule) => unknown) | undefined
  const pick = (value: unknown): void => {
    const userText = (value as { userText?: { register?: unknown } } | undefined)?.userText
    if (userText && typeof userText.register === 'function') {
      register = (rule) => (userText.register as (candidate: unknown) => unknown).call(userText, rule)
    }
  }
  let inner: (() => void) | undefined
  let done = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const cleanup = (): void => {
    if (done) return
    done = true
    if (timer !== undefined) {
      try {
        clearTimeout(timer)
      } catch {
        /* 卸载不许抛 */
      }
      timer = undefined
    }
    try {
      inner?.()
    } catch {
      /* 注销不许抛 */
    }
  }
  // 一次探测：先按属性读（cordis 声明过才有，未声明会抛），再走 ctx.get(name, true) 软探测。
  const probe = (): boolean => {
    state.attempts += 1
    register = undefined
    try {
      pick((ctx as Record<string, unknown>).uiConversation)
    } catch (error) {
      state.lastError = errorText(error)
    }
    if (register === undefined) {
      try {
        pick(ctx.get?.('uiConversation', true))
      } catch (error) {
        state.lastError = errorText(error)
      }
    }
    return register !== undefined
  }
  const attach = (): void => {
    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => {
          const off = register!(groupEnvelopeRule)
          if (typeof off === 'function') inner = off as () => void
          return cleanup
        })
      } else {
        const off = register!(groupEnvelopeRule)
        if (typeof off === 'function') inner = off as () => void
      }
    } catch (error) {
      // 面在但注册抛：留痕、不重试、不抛（与「拿不到面」是两种病，devtools 看 lastError）。
      state.lastError = errorText(error)
      return
    }
    state.mounted = true
    envelopeLog('info', '[dafeiyu] group envelope rule mounted')
  }
  const attempt = (): void => {
    if (done) return
    if (probe()) {
      attach()
      return
    }
    if (state.attempts >= MAX_ATTEMPTS) {
      envelopeLog('warn', '[dafeiyu] group envelope rule NOT mounted: uiConversation.userText unavailable')
      return
    }
    try {
      timer = setTimeout(attempt, RETRY_INTERVAL_MS)
    } catch (error) {
      state.lastError = errorText(error)
    }
  }
  attempt()
  return cleanup
}
