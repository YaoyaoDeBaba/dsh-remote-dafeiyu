/**
 * request/render —— 九节校验 + Markdown 渲染 + 存档路径。
 *
 * 校验放在这里而不是工具层：它要能被单测直接钉住（缺一节、非目标 6 条、
 * 没人判判据、参考索引不到 3 条，四种都要红）。
 */
import { SECTIONS, type SearchHit, type SectionMap } from './types.js'

export interface ValidationResult {
  ok: boolean
  violations: string[]
}

/**
 * 一节至少这么多字才算写了（防「见上」「TODO」这种占位）。
 *
 * 非目标（s4）与约束（s5）是清单，天然短，只要求「有内容」；
 * 其余七节按 20 字卡，短于它基本就是占位或没写透。
 */
const MIN_SECTION_CHARS = 20
const SHORT_SECTIONS: Record<string, number> = { s4: 2, s5: 2 }
const FENCE = '```'

export function validateSections(sections: SectionMap): ValidationResult {
  const violations: string[] = []
  for (const def of SECTIONS) {
    const body = String(sections[def.id] ?? '').trim()
    if (body === '') {
      violations.push('缺第 ' + def.id.slice(1) + ' 节「' + def.title + '」')
      continue
    }
    const minChars = SHORT_SECTIONS[def.id] ?? MIN_SECTION_CHARS
    if (body.length < minChars) {
      violations.push('第 ' + def.id.slice(1) + ' 节「' + def.title + '」太短（' + body.length + ' 字），像是占位')
    }
  }

  const nonGoals = String(sections.s4 ?? '').split(/\r?\n/).filter((line) => /^\s*[-*]\s+/.test(line))
  if (nonGoals.length > 5) violations.push('非目标 ' + nonGoals.length + ' 条，上限 5 条（超了就是需求膨胀）')

  const success = String(sections.s2 ?? '')
  if (success.trim() !== '' && !/(人判|人眼|目视|肉眼|人工判|整体看)/.test(success)) {
    violations.push('第 2 节没有人工/人眼判据：自动指标全绿但观感死是头号失败模式，必须留一条人判')
  }

  const refs = String(sections.s9 ?? '')
  const citations = refs.match(/https?:\/\/[^\s)]+/g)?.length ?? 0
  const localRefs = refs.match(/[\w./\\-]+\.\w+:\d+/g)?.length ?? 0
  if (refs.trim() !== '' && citations + localRefs < 3) {
    violations.push('第 9 节参考索引只有 ' + (citations + localRefs) + ' 条（URL 或 文件:行），至少 3 条')
  }

  return { ok: violations.length === 0, violations }
}

export interface RenderInput {
  requirement: string
  refs: string[]
  sections: SectionMap
  citations: SearchHit[]
  createdAt: number
  /** 段闸摘要，写进文末的调研记录（可选）。 */
  gateNote?: string
}

export function renderBook(input: RenderInput): string {
  const title = input.requirement.trim().replace(/\s+/g, ' ').slice(0, 40) || '未命名需求'
  const stamp = new Date(input.createdAt).toISOString().slice(0, 16).replace('T', ' ')
  const lines: string[] = []
  lines.push('# 需求书 · ' + title)
  lines.push('')
  lines.push('> 生成于 ' + stamp + '（本地时区）· 由「肥鱼写需求」按四段调研整理')
  if (input.refs.length > 0) lines.push('> 参考物：' + input.refs.join('、'))
  lines.push('')
  lines.push('## 原话（原样保留，不许 paraphrase）')
  lines.push('')
  lines.push(FENCE + 'text')
  lines.push(input.requirement.trim())
  lines.push(FENCE)
  lines.push('')

  for (const def of SECTIONS) {
    lines.push('## ' + def.id.slice(1) + '. ' + def.title)
    lines.push('')
    lines.push(String(input.sections[def.id] ?? '').trim())
    lines.push('')
  }

  if (input.citations.length > 0) {
    lines.push('## 附：调研来源（工具自动收集）')
    lines.push('')
    for (const hit of input.citations.slice(0, 30)) {
      lines.push('- [' + hit.title + '](' + hit.url + ')' + (hit.snippet === '' ? '' : ' — ' + hit.snippet))
    }
    lines.push('')
  }

  if (input.gateNote !== undefined && input.gateNote !== '') {
    lines.push('---')
    lines.push('')
    lines.push('调研记录：' + input.gateNote)
    lines.push('')
  }
  return lines.join('\n')
}

/** 存档路径：<root>/_需求/<slug>-<YYYYMMDD-HHmmss>.md */
export function archiveFilePath(rootDir: string, requirement: string, at: number): string {
  const slug = requirement
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'request'
  const date = new Date(at)
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  const stamp =
    date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
  const separator = rootDir.endsWith('/') || rootDir.endsWith('\\') ? '' : '/'
  return rootDir + separator + '_需求/' + slug + '-' + stamp + '.md'
}
