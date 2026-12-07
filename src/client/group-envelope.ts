/**
 * group-envelope — 群消息的**显示层**清理规则（2026-12-07 用户拍板，197）。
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
 * 软探测纪律：老宿主没有 ctx.uiConversation.userText.register 就整个跳过，不抛——
 * 这一半抛异常会让整页 web boot 失败（main.ts 顶部三条纪律）。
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

/**
 * 把规则挂上宿主的 userText 注册表。返回幂等 cleanup（main.ts 卸载时调）；
 * 有 ctx.effect 时同时交给 cordis 作用域兜底（先例：message-quotes 的 ctx.effect 注册）。
 * 拿不到扩展点（老宿主代际）返回 undefined，不抛、不留 error。
 */
export function mountGroupEnvelopeRule(ctx: EnvelopeContext): (() => void) | undefined {
  let register: ((rule: typeof groupEnvelopeRule) => unknown) | undefined
  const pick = (value: unknown): void => {
    const userText = (value as { userText?: { register?: unknown } } | undefined)?.userText
    if (userText && typeof userText.register === 'function') {
      register = (rule) => (userText.register as (candidate: unknown) => unknown).call(userText, rule)
    }
  }
  // 先按属性读（cordis 声明过才有，未声明会抛），再走 ctx.get(name, true) 软探测。
  try {
    pick((ctx as Record<string, unknown>).uiConversation)
  } catch {
    /* 未声明的服务：属性访问会抛 */
  }
  if (register === undefined) {
    try {
      pick(ctx.get?.('uiConversation', true))
    } catch {
      /* 老宿主没有这一面 */
    }
  }
  if (register === undefined) return undefined
  let inner: (() => void) | undefined
  let done = false
  const cleanup = (): void => {
    if (done) return
    done = true
    try {
      inner?.()
    } catch {
      /* 注销不许抛 */
    }
  }
  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => {
        const off = register!(groupEnvelopeRule)
        if (typeof off === 'function') inner = off as () => void
        return cleanup
      })
    } else {
      const off = register(groupEnvelopeRule)
      if (typeof off === 'function') inner = off as () => void
    }
  } catch {
    return undefined
  }
  return cleanup
}
