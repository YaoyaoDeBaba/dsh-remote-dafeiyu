/**
 * request/merge —— 冲突裁决优先级 + 引用收集。
 *
 * 冲突必须落表并写 why（规格 §4），不许悄悄选一个：否则事后没人知道
 * 需求书里那个数字是按哪一方的口径定的。
 */
import type { SearchHit, StageResult } from './types.js'

/** 高 → 低。裁决时按位置越靠前越优先。 */
export const CONFLICT_PRIORITY: ReadonlyArray<string> = [
  '确定性/可复现',
  '本机环境可行性',
  '学科/物理保守值',
  '参考物观感',
  '库/工具便利',
]

export const CONFLICT_RULE =
  '冲突按「' + CONFLICT_PRIORITY.join(' > ') + '」裁决；每条例外落「冲突」表并写 why，' +
  '不可验证项单列，假设单列。'

/** 引用去重（同 URL 只留一条），保持出现顺序。 */
export function collectCitations(stages: StageResult[]): SearchHit[] {
  const seen = new Set<string>()
  const out: SearchHit[] = []
  for (const stage of stages) {
    for (const hit of stage.hits) {
      if (seen.has(hit.url)) continue
      seen.add(hit.url)
      out.push(hit)
    }
  }
  return out
}

/** 段闸汇总，给调用方一句话判断：几段达标、几段 degraded。 */
export function summarizeGates(stages: StageResult[]): string {
  const ok = stages.filter((stage) => stage.gate.ok).length
  const bad = stages.filter((stage) => !stage.gate.ok).map((stage) => stage.title)
  return bad.length === 0
    ? ok + '/' + stages.length + ' 段达标'
    : ok + '/' + stages.length + ' 段达标，未过闸：' + bad.join('、')
}
