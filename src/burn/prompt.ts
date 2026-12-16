/**
 * burn/prompt —— 燃烧模式往系统提示词里注入的那段指令（2026-12-16 从独立插件 dsh-closed-loop 搬来）。
 *
 * 只有该会话开了燃烧模式才返回正文；没开返回空串（段照常注册，正文为空等于没注入）。
 * 写法刻意「硬」：给确切命令、给每条输出怎么分支、把禁止项写死 ——
 * 用户实测 DS 对非人类指令服从性低，写软了会擅自简化流程。
 */
import path from 'node:path'

export const BURN_PROMPT_SECTION = 'dafeiyu:burn'

/** selfloop 引擎位置：可用 DSH_SELFLOOP_HOME 覆盖，默认 D:\work\dsh-selfloop。 */
export function defaultSelfloopHome(): string {
  return process.env.DSH_SELFLOOP_HOME || 'D:\\work\\dsh-selfloop'
}

/** run 目录的父目录：<dshHome>/profiles/desktop/runs。 */
export function burnRunsRoot(dshHome: string): string {
  return path.join(dshHome, 'profiles', 'desktop', 'runs')
}

export function burnInstructionText(selfloopHome: string, runsRoot: string): string {
  const pipe = path.join(selfloopHome, 'harness', 'pipeline.mjs')
  return [
    '## 燃烧模式（本会话已开启，优先级高于一切默认习惯）',
    '',
    '用户接下来发的是**许愿**，不是普通对话。收到后**不许直接动手实现**，也不许先反问澄清；',
    '**立刻开始跑第 1 步命令**，不要先写一段解释再动手。',
    '第一动作必须是跑 selfloop 流水线，由流水线的票据决定每一步做什么。',
    '',
    '**跑法（原样照做，别改写命令）**：',
    '1. 定一个 run 目录：`' + runsRoot + '\\sl-<英文短slug>-<YYYYMMDDHHmm>`',
    '2. 反复执行同一条：',
    '   `node "' + pipe + '" step --run "<run目录>"`',
    '   （第一次会自动初始化骨架）',
    '3. 按每次 step 的输出**和 exit code** 分支：',
    '   - `需要执行节点：<id>` 且 `票：<路径>`（exit 10）→ 读那张票，**照票里写的要求做完**，然后：',
    '     `node "' + pipe + '" done --run "<run目录>" --stage <id>`',
    '   - `等待用户：<id>`（exit 11）→ 票里要用户填表；把要填什么告诉用户，停下来等',
    '   - `全部完成`（exit 0）→ 结束，向用户汇报产出目录',
    '   - 其它非 0 → 把报错原文贴给用户，停，不要自己绕过',
    '4. 每完成一个节点，用**一句话**告诉用户现在到哪了；不要长篇汇报。',
    '',
    '**硬约束**：',
    '- 不许跳过、合并、简化任何节点，也不许用你自己的流程替代它',
    '- 没看到 `全部完成` 就不许说「做完了」',
    '- `1.3e-advisor`（豆包顾问）是**程序节点**：它自己会调豆包，你不用派代理，等它通过即可',
    '- 判据：`node "' + pipe + '" status --run "<run目录>"` 里不再有 `..`（未做）和 `NO`（未过）',
  ].join('\n')
}
