/**
 * request/skill —— skill 正文的单一真源读取。
 *
 * 工具里的 request_guide 与磁盘上的 dafeiyu-request/SKILL.md 必须是同一份正文，
 * 两份文案必漂（skill dafeiyu-plugin-dev §1 第 6 条）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

export const SKILL_DIR_NAME = 'dafeiyu-request'

const FALLBACK = [
  '# 肥鱼写需求',
  '',
  'skill 正文没读到（打包时漏了 assets/skills/' + SKILL_DIR_NAME + '）。',
  '工具仍然可用：mode=plan 先做四段调研并返回 needs_input/段闸结果；mode=compose 交九节并落盘。',
  '九节键名固定 s1..s9；非目标 ≤5 条；第 2 节必须留一条人判判据；第 9 节 ≥3 条 URL 或 文件:行。',
].join('\n')

export function readRequestSkillBody(packageRoot: string): string {
  try {
    const file = path.join(packageRoot, 'assets', 'skills', SKILL_DIR_NAME, 'SKILL.md')
    const text = readFileSync(file, 'utf8').trim()
    return text === '' ? FALLBACK : text
  } catch {
    return FALLBACK
  }
}
