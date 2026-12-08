/**
 * wechatide-probe/guide —— `wechatide_probe_guide` 工具读的正文（**单一真源**）。
 *
 * ## 真源是哪一份、为什么在这
 *
 * 正文就一份：`E:/2-3本地服/_文档/规范/wechatide-probe-用法.md`。插件包里存一份**逐字节
 * 相同**的 `assets/wechatide-probe/用法.md`，工具读它（那份文档在别的机器上没有，
 * 而工具必须在任何机器上都能回一段可用说明）。
 *
 * ⚠️ **不许放在 `assets/skills/` 下**：`src/skills/install.ts` 会扫
 * `assets/skills/<name>/SKILL.md` 并把它铺成 <dshHome>/skills 的外层 skill。这个域显式
 * 不要外层 skill（技能正文改由工具按需加载），所以目录名不带 SKILL.md，也不进 assets/skills。
 * 判据：`tests/wechatide-probe-guide.test.ts` 用真 assets/skills 跑一次安装器，
 * 断言它**不会**铺出 wechatide-probe。
 *
 * 读不到时退回下面这段短兜底（绝不让工具抛）：兜底**刻意不复刻整篇**——两份长文案必漂。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** 相对插件包根的正文路径。 */
export const WECHATIDE_PROBE_GUIDE_RELATIVE = path.join('assets', 'wechatide-probe', '用法.md')

/** 兜底正文：只在资产缺失/读空时用（打包漏了、目录没铺开）。 */
export const WECHATIDE_PROBE_GUIDE_FALLBACK = [
  '# wechatide-probe（兜底说明）',
  '',
  '七个动作：open（确保窗口 + 绑 automation + 自检）/ enter（可达性检查）/ eval（读值）/ set（运行时改值）/',
  'log（轮询 console）/ shot（截图）/ pixels（采样区域平均 RGB/HSV）。',
  '',
  '口径：eval 与 set 的 this 是 GameGlobal.__gameContextWindow；set 只改运行时，刷新即失效。',
  '五类失败各有 errorKind：window-not-open / automation-unbound / game-scope-unreachable / log-no-match / leaf-missing。',
  '',
  '完整文档：E:/2-3本地服/_文档/规范/wechatide-probe-用法.md（包里同名副本 assets/wechatide-probe/用法.md）。',
].join('\n')

/** 读正文；文件缺失或为空时退回兜底（不像 websearch 那样原样返回空串——模型拿到空正文等于没说明）。 */
export function readWechatIdeGuideBody(assetsRoot: string): string {
  try {
    const file = path.join(assetsRoot, WECHATIDE_PROBE_GUIDE_RELATIVE)
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8')
      if (text.trim() !== '') return text
    }
  } catch {
    /* 走兜底 */
  }
  return WECHATIDE_PROBE_GUIDE_FALLBACK
}
