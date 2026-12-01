/**
 * request/research —— 调用方（agent）自己检索后交回来的证据结构，以及它的强校验。
 *
 * 为什么要有这条路（2026-12-01 缺陷报告方案 A）：
 * 工具替人拼 query 一定拼错——实测拿整句原话去搜，回来的是「帮」字释义与天气预报。
 * 检索本来就该由 agent 做（它知道该用什么术语），工具的价值是**强制证据结构**：
 * 没有可解析的 evidence 就不算调研过，没有 corrects 就等于没检查过上一条结论。
 * 口径照搬 selfloop 的 `validateResearch`（research.mjs:145-151 是 ref 必须存在的那条）。
 */
import { isPrimarySource } from './stages.js'
import type { StageId } from './types.js'

/** 一条结论要带的三样东西：说了什么、凭什么、因此改什么动作。 */
export interface Finding {
  claim: string
  /** URL、`文件:行`、或命令输出——必须可回查，空口断言不算。 */
  evidence: string
  /** 这条结论**改变了做法的动作**；写「无需改变」也行，但不许空着。 */
  action: string
}

export interface StageResearch {
  stage: StageId
  findings: Finding[]
  /** 来源清单：URL 或 `文件:行`。至少一条一手来源。 */
  sources: string[]
  /** 修正了上一段的哪些判断；没有就显式写 `[]`——缺字段等于没检查过。 */
  corrects: string[]
}

export interface ResearchCheck {
  ok: boolean
  violations: string[]
  sources: number
  primary: number
}

const STAGE_IDS: readonly string[] = ['reality', 'domain', 'frontier', 'env']

/** `文件:行` 也算一手证据：本机源码是最高优先级的事实来源。 */
const LOCAL_REF = /^[^\s]+:\d+(?:-\d+)?$/

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 这条来源算不算一手：URL 形态走白名单，`文件:行` 一律算（本机源码）。 */
export function isPrimaryEvidence(source: string): boolean {
  return LOCAL_REF.test(source) || isPrimarySource(source)
}

/**
 * 校验一段调研。规则（任一不满足即不过闸）：
 * - `findings` ≥3 条，每条 claim / evidence / action 都非空；
 * - `sources` ≥3 条且 ≥1 条一手；
 * - `corrects` 必须存在且是数组（可以是空数组，但不能缺）。
 */
export function checkStageResearch(raw: unknown): ResearchCheck {
  const input = (raw ?? {}) as Record<string, unknown>
  const violations: string[] = []
  const findings = list(input.findings)
  const sources = list(input.sources).map(text).filter((item) => item !== '')
  const primary = sources.filter(isPrimaryEvidence).length

  if (findings.length < 3) violations.push('findings 只有 ' + findings.length + ' 条，至少要 3 条')
  findings.forEach((item, index) => {
    const finding = (item ?? {}) as Record<string, unknown>
    const claim = text(finding.claim)
    const evidence = text(finding.evidence)
    const action = text(finding.action)
    if (claim === '') violations.push('findings[' + index + '] 缺 claim（结论是什么）')
    if (evidence === '') violations.push('findings[' + index + '] 缺 evidence（URL 或 文件:行，空口断言不算证据）')
    if (action === '') violations.push('findings[' + index + '] 缺 action（这条结论让做法改了什么；没有就写「无需改变」）')
  })
  if (sources.length < 3) violations.push('sources 只有 ' + sources.length + ' 条，至少要 3 条')
  if (primary < 1) violations.push('sources 里没有一手来源（论文/官方文档/源码/文件:行）')
  if (!Array.isArray(input.corrects)) violations.push('缺 corrects：修正了上一段哪些判断；没有就显式写 []')

  return { ok: violations.length === 0, violations, sources: sources.length, primary }
}

/** 整体校验：返回按段拆开的违规，方便调用方一次看全。 */
export function checkResearch(raw: unknown): { ok: boolean; byStage: Array<{ stage: string; violations: string[]; sources: number; primary: number }> } {
  const stages = list(raw)
  const byStage = stages.map((item, index) => {
    const stage = (item ?? {}) as Record<string, unknown>
    const id = text(stage.stage)
    const check = checkStageResearch(stage)
    if (id === '' || !STAGE_IDS.includes(id)) {
      return { stage: id === '' ? '#' + index : id, violations: [...check.violations, 'stage 必须是 reality/domain/frontier/env 之一'], sources: check.sources, primary: check.primary }
    }
    return { stage: id, violations: check.violations, sources: check.sources, primary: check.primary }
  })
  return { ok: byStage.length > 0 && byStage.every((item) => item.violations.length === 0), byStage }
}
