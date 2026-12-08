/**
 * wechatide-probe/types —— 这个域的**唯一形状**：动作枚举、错误分类枚举、默认工程目录。
 *
 * 为什么单独有这一层：工具层的 JSON Schema（enum）、service 的分支、判据里的向量都从这里取。
 * 三处各写一份的时候，迟早出现"schema 说支持、实现不认"——那正是 `.57` 那次高级档参数
 * 静默失效的形状（`src/sprite/scan.ts` 的注释记着它）。
 *
 * 端口形状（`WechatIdePort` / `WechatIdeRequest` / `WechatIdeRunResult`）的真源在
 * `../ports/index.js`，这里只**转出**给本域用：跨域契约不能有第二份定义。
 */
export type { WechatIdePort, WechatIdeRequest, WechatIdeRunResult } from '../ports/index.js'

/** 七个动作（与 `_work/tools/probe.mjs` 的 `MAP` 一一对应）。 */
export type WechatIdeAction = 'open' | 'enter' | 'eval' | 'set' | 'log' | 'shot' | 'pixels'

export const WECHATIDE_ACTIONS: readonly WechatIdeAction[] = ['open', 'enter', 'eval', 'set', 'log', 'shot', 'pixels']

/**
 * 失败语义：**五类必须分开说**，不许一起落进 `failed`。
 *
 * 为什么要分到这么细（用户 2026-12-08 拍板）：这五类对应五种完全不同的处置——
 * 窗口没起要去开窗、automation 没绑上要重绑、game 作用域没到要等 boot、log 没命中说明
 * 现象还没发生、叶子不存在是路径写错了。合成一句"失败了"，模型只能猜、只能原地重试。
 *
 * `failed` 是**兜底**（未知原因 / probe.mjs 没跑起来 / 用法错），不是那五类的另一种说法。
 */
export type WechatIdeErrorKind =
  | 'window-not-open'
  | 'automation-unbound'
  | 'game-scope-unreachable'
  | 'log-no-match'
  | 'leaf-missing'
  | 'failed'

/** 五类显式语义（顺序即文档顺序；`failed` 不在其中，它是兜底不是分类）。 */
export const WECHATIDE_ERROR_KINDS: readonly WechatIdeErrorKind[] = [
  'window-not-open',
  'automation-unbound',
  'game-scope-unreachable',
  'log-no-match',
  'leaf-missing',
  'failed',
]

/**
 * 默认工程目录：与 probe.mjs 的 `--project` 默认值**同一个字符串**。
 * 两边漂了的表现是"工具说打开了、实际看的是另一个工程"。
 */
export const DEFAULT_PROJECT = 'E:/2-3本地服/wxgame'

/** 回包形状（归一后的成交通路 + 失败通路共用一份）。 */
export interface WechatIdeResponse {
  ok: boolean
  action: WechatIdeAction | string
  /** 仅失败时有；值取自 `WechatIdeErrorKind`。 */
  errorKind?: WechatIdeErrorKind
  /** 中文人话（成功时一般不带，失败时必有）。 */
  message?: string
  /** 下一步该干什么（按 errorKind 给，失败时尽量带上）。 */
  hint?: string
  [key: string]: unknown
}
