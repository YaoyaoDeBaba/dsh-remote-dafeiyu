/**
 * request/types —— 「肥鱼写需求」的工具层与 service 层共用形状。
 *
 * 为什么集中在这里：sprite 那次真实缺陷就是 schema 说支持某参数、service 没转给页面
 * （见 skill dafeiyu-plugin-dev §1），所以九节 id、阶段 id、返回形状只留一份真源。
 */

/** 需求书固定九节。键名是契约：工具参数 sections 必须用这九个键。 */
export const SECTION_IDS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'] as const

export type SectionId = (typeof SECTION_IDS)[number]

export interface SectionDef {
  id: SectionId
  title: string
  /** 给模型看的「这节写什么」，也是渲染时的占位提示。 */
  hint: string
}

export const SECTIONS: ReadonlyArray<SectionDef> = [
  { id: 's1', title: '目标', hint: '一句话说清做成什么样；不写手段。' },
  { id: 's2', title: '成功标准', hint: '自动判据（谁量、用什么命令量）+ 人判判据各一组；自动判据必须绑 onScreen 观察面。' },
  { id: 's3', title: '范围', hint: '这次做什么、落在哪些文件/模块；边界写清。' },
  { id: 's4', title: '非目标', hint: '≤5 条。写「这次不做」，防需求膨胀。' },
  { id: 's5', title: '约束与冻结项', hint: '不能动的东西、版本/离线/预算限制。' },
  { id: 's6', title: '技术路线', hint: '主路线 + 备选 + 取舍理由；参数给区间不给假精确值。' },
  { id: 's7', title: '里程碑', hint: '每层可独立验证：做完能看什么、能测什么。' },
  { id: 's8', title: '风险与未决', hint: '需要用户拍板的、假设、不可验证项，单列。' },
  { id: 's9', title: '参考索引', hint: '每条结论带 URL 或 文件:行；≥3 条。' },
]

export type StageId = 'reality' | 'domain' | 'frontier' | 'env'

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

export interface StageGate {
  ok: boolean
  sources: number
  primary: number
  reason: string
}

export interface StageResult {
  id: StageId
  title: string
  queries: string[]
  hits: SearchHit[]
  gate: StageGate
  degraded?: string
}

/** needs_input 的一问：必须带默认值，用户不回也能往下走。 */
export interface Question {
  id: string
  q: string
  def: string
  why: string
}

export type SectionMap = Partial<Record<SectionId, string>>

export interface SearchBudget {
  used: number
  max: number
}
