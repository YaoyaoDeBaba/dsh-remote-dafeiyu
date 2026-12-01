/**
 * request/stages —— 四段的定义、query 构造、段闸。
 *
 * 全部纯函数：段闸是这条流水线唯一的硬规矩，必须能用单测钉住，
 * 不能靠模型自觉（"findings≥3 且带 action、≥1 一手来源"）。
 */
import type { Question, SearchHit, StageGate, StageId } from './types.js'

export interface StageDef {
  id: StageId
  title: string
  /** 至少要跑到第几段（depth=2 → 只跑 A/B）。 */
  depth: number
  /** 每段最多几条 query。 */
  maxQueries: number
}

export const STAGES: ReadonlyArray<StageDef> = [
  { id: 'reality', title: 'A 现实知识', depth: 2, maxQueries: 2 },
  { id: 'domain', title: 'B 专业知识', depth: 2, maxQueries: 2 },
  { id: 'frontier', title: 'C 前沿知识', depth: 3, maxQueries: 2 },
  { id: 'env', title: 'D 环境知识', depth: 4, maxQueries: 0 },
]

/** 一次需求最多问 3 个（问多了用户直接不理）。 */
export const MAX_QUESTIONS = 3

/**
 * 一手来源：论文 / 官方文档 / 源码 / 百科。
 * 只认这些，是因为纯博客/营销页抄来的"最佳实践"不改变做法（见规格 §2）。
 */
const PRIMARY_URL = /(^|\/\/)([\w-]+\.)*(arxiv\.org|doi\.org|github\.com|wikipedia\.org|developer\.mozilla\.org|docs?\.|readthedocs\.io|khronos\.org|w3\.org)|(\.edu|\.gov)(\/|$)/i

export function isPrimarySource(url: string): boolean {
  return PRIMARY_URL.test(url)
}

/**
 * 缺料三问。规则来自规格 §1：参考物 / 成功标准 / 冻结项与预算。
 *
 * 只在**确实看不出来**时问（有数字或判定词就不算缺）；answers 里已经答过的条目不再问。
 */
export function questionsFor(requirement: string, refs: string[], answers?: Record<string, string>): Question[] {
  const answered = (id: string): boolean => String(answers?.[id] ?? '').trim() !== ''
  const text = requirement.trim()
  const questions: Question[] = []

  if (refs.length === 0 && !answered('refs')) {
    questions.push({
      id: 'refs',
      q: '有没有参考物？（图 / 链接 / 产品名 / 现状截图）',
      def: '没有参考物就用一句话描述「像什么」，我按描述落 3~5 个可测锚点',
      why: '参考物口头化是头号失败模式（"黑烟""高级感"直接进需求书，最后没法验收）',
    })
  }

  const measurable = /(\d|毫秒|ms\b|秒|帧|fps|像素|px|%|通过|不报错|不崩|降到|提升)/i.test(text)
  if (!measurable && !answered('success')) {
    questions.push({
      id: 'success',
      q: '做成什么样算成？要一句能判定的话（比如「帧率 ≥55」或「肉眼看不出接缝」）',
      def: '按「能启动 + 明显比现状好 + 不引入报错」先定，之后可改',
      why: '没有可判定标准，写出来的判据只能靠人签认，验收时会变成扯皮',
    })
  }

  const frozen = /(不能动|不许动|冻结|不改|保持|预算|几天|本周|离线|不联网)/.test(text)
  if (!frozen && !answered('frozen')) {
    questions.push({
      id: 'frozen',
      q: '哪些不能动？时间/轮次/预算是什么量级？',
      def: '默认不动数据结构与已有交互，单轮内交付；性能本单不计',
      why: '要达标却必须动冻结项时，方案会整段作废（规格 §5.5）',
    })
  }
  return questions.slice(0, MAX_QUESTIONS)
}

/** 每段的 query：术语化、短，别用整句自然语言（整句搜回来全是博客）。 */
export function queriesFor(stage: StageDef, requirement: string, refs: string[]): string[] {
  const topic = requirement.trim().slice(0, 40)
  if (topic === '') return []
  switch (stage.id) {
    case 'reality':
      return [topic + ' 效果 参考 对比', topic + ' 实际 案例']
    case 'domain':
      return [topic + ' 标准做法', topic + ' 参数 尺度']
    case 'frontier':
      return [topic + ' arXiv', topic + ' github 实现']
    case 'env':
      return []
  }
  return []
}

/**
 * 段闸：≥3 条来源、≥1 条一手来源。
 *
 * 不过闸时**不拦整条链路**——标 degraded 并把原因带出去（规格 §4：
 * 来源不可用要记，别把「没搜到」写成「不存在」）。
 */
export function gateStage(hits: SearchHit[]): StageGate {
  const sources = hits.length
  const primary = hits.filter((hit) => isPrimarySource(hit.url)).length
  if (sources === 0) return { ok: false, sources, primary, reason: '一条来源都没有' }
  if (sources < 3) return { ok: false, sources, primary, reason: '来源少于 3 条' }
  if (primary < 1) return { ok: false, sources, primary, reason: '没有一手来源（论文/官方文档/源码）' }
  return { ok: true, sources, primary, reason: '' }
}
