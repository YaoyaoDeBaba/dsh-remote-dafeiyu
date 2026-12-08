/**
 * wechatide-probe/tools —— 两个工具：`wechatide_probe`（七动作）+ `wechatide_probe_guide`。
 *
 * 取向与 contract 一致：
 * 1. **全返 JSON 字符串**：成功是 probe.mjs 的字段原样 + `ok/action`，失败是
 *    `{ok:false, errorKind, message, hint?}`。模型读 errorKind 决定下一步，人读 message。
 * 2. **description 是唯一的说明书**：七动作各自要哪个参数、默认工程目录是什么、
 *    哪些动作慢/什么时候别调，全写进去（不让调用方去读 320 行 probe.mjs 逆推）。
 * 3. **guide 不自己写文案**：`deps.guideBody()` 读 assets 里那份与
 *    `_文档/规范/wechatide-probe-用法.md` 逐字节相同的正文（单一真源）。
 * 4. **传了但没认的键进 `ignored[]`**：这个工具的 7 个参数按动作生效，多传的键
 *    静默吞掉正是 `.57` 那次"高级档参数失效"的形状。
 */
import type { WechatIdeService } from './service.js'
import { WECHATIDE_ACTIONS } from './types.js'
import { parseProbeArgs } from './classify.js'

export interface WechatIdeToolDeps {
  service: WechatIdeService
  /** skill 正文（单一真源：assets/wechatide-probe/用法.md）。 */
  guideBody: () => string
}

const OUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: unknown): unknown[] => [{ type: 'text', text: String(value) }],
}

const DESCRIPTION = [
  '微信开发者工具「运行时读写」：在 wxgame 运行时直接读变量、改变量、看模拟器 console、截图、采样像素，不用改代码出包。',
  '底层封的是 E:/2-3本地服/_work/tools/probe.mjs，七个动作一一对应，回包一律 JSON 字符串。',
  '',
  'action 必填，七选一（其余参数只对该动作生效）：',
  "· open：确保 IDE 窗口在 + 绑 automation + 自检 evaluate('1+1')；automation 已可用时不会重启 IDE。慢（最多约 2 分钟），只在怀疑窗口/automation 有问题时调。",
  '· enter：只做可达性检查（本工具不带 --dungeon，不会真的进出副本）；要进出副本用 eval 调 this.__labDungeonToggle()。',
  '· eval：需要 expr。在 game 作用域执行，this = GameGlobal.__gameContextWindow（上面有 VfxConfig / LabUnits / LabConfig / LabScene / __labDungeonToggle 等）；表达式与语句块都行（语句块要 return）。',
  "· set：需要 path，形如 '<a.b.c>=<值>'；叶子必须已存在（不会新建），值先按 JSON 解析、解析不了当字符串。**只改运行时，刷新即失效**，回包带 note。",
  '· log：需要 pattern（grep -E 正则）。轮询模拟器 console 最多 20 秒，命中即返回；缓冲会滚动，先让现象发生再调。',
  '· shot：需要 out（png 路径，相对路径以 E:/2-3本地服 为基）。回包给绝对路径与字节数。',
  '· pixels：需要 box（x,y,w,h），out 可选（采样结果 JSON 落盘）。回平均 RGB/HSV/亮度，A/B 对比用。',
  '',
  'project 默认 E:/2-3本地服/wxgame，只有看别的工程才传。',
  '',
  '失败一定回 ok:false + errorKind，别自己猜：window-not-open（窗口没起）/ automation-unbound（automation 没绑上）/',
  'game-scope-unreachable（game 作用域不可达，页面没 boot 完）/ log-no-match（20s 内没命中）/ leaf-missing（set 的叶子不存在）/',
  'failed（其余：用法错、脚本没跑起来、box 越界…）。hint 写着下一步该做什么。',
  '',
  '什么时候别调：只在排查「跑起来才看得见」的问题（Boss 隐形、白闪、镜头抖动、颜色发灰、特效参数不生效、运行时 A/B）时用；',
  '要落到产品里的值必须走代码 + 交付包，set 改的东西刷新就没了；也不要拿它当 IDE 的通用遥控器（开窗-动作-关窗-清理请用 _work/tools/wxide.mjs）。',
].join('\n')

const PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [...WECHATIDE_ACTIONS],
      description: '要做的动作；决定其余哪些参数生效（open/enter 不需要别的参数）',
    },
    project: {
      type: 'string',
      description: '微信开发者工具工程目录的绝对路径，默认 E:/2-3本地服/wxgame',
    },
    expr: {
      type: 'string',
      description: '仅 eval：JS 表达式或语句块，this = GameGlobal.__gameContextWindow（语句块要 return）',
    },
    path: {
      type: 'string',
      description: "仅 set：'<a.b.c>=<值>'；叶子必须已存在，值先按 JSON 解析（解析不了当字符串），只改运行时",
    },
    pattern: {
      type: 'string',
      description: '仅 log：grep -E 正则（例 boss|invisible|alpha），在模拟器 console 里轮询，最多 20 秒',
    },
    box: {
      type: 'string',
      description: '仅 pixels：采样区域 x,y,w,h（模拟器像素坐标）',
    },
    out: {
      type: 'string',
      description: '仅 shot/pixels：截图 png 或采样 JSON 的落盘路径（相对路径以 E:/2-3本地服 为基）',
    },
  },
  required: ['action'],
} as const

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function buildWechatIdeProbeTools(deps: WechatIdeToolDeps): Array<Record<string, unknown>> {
  return [
    {
      name: 'wechatide_probe',
      description: DESCRIPTION,
      parameters: PARAMETERS,
      output: OUT,
      // 慢的那几步：open 最多 60s 开窗 + 40s 等 automation，shot 给到 180s，留足余量。
      timeoutMs: 240_000,
      async execute(args: Record<string, unknown> | undefined): Promise<string> {
        const raw = asRecord(args)
        const parsed = parseProbeArgs(raw)
        if (!parsed.ok || parsed.request === undefined) {
          return JSON.stringify({
            ok: false,
            action: raw.action ?? null,
            errorKind: 'failed',
            usage: true,
            message: parsed.message ?? '入参不合法',
            ...(parsed.hint === undefined ? {} : { hint: parsed.hint }),
            ...(parsed.ignored.length === 0 ? {} : { ignored: parsed.ignored }),
          })
        }
        const response = await deps.service.run(parsed.request)
        if (parsed.ignored.length > 0) response.ignored = parsed.ignored
        return JSON.stringify(response)
      },
    },
    {
      name: 'wechatide_probe_guide',
      description:
        'wechatide_probe 的完整用法（七动作口径、作用域说明、五类失败的处置、与 wxide.mjs 的分工、一条典型排查串）。' +
        '没读过 wechatide-probe 的说明、或者不确定某个 action 该传什么参数时先调它；正文与 E:/2-3本地服/_文档/规范/wechatide-probe-用法.md 同一份。',
      parameters: { type: 'object', properties: {} },
      output: OUT,
      timeoutMs: 15_000,
      async execute(): Promise<string> {
        return deps.guideBody()
      },
    },
  ]
}
