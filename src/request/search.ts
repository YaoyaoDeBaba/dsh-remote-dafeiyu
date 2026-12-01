/**
 * request/search —— 检索预算 + 结果解析 + 逐段跑。
 *
 * 三件必须写死的事：
 * 1. **总量 ≤20 次**（规格 §2），超了直接降级，不许悄悄多搜；
 * 2. 同一 query 不重复；
 * 3. 解析失败不编数据——空就是空，让段闸去标 degraded。
 */
import { gateStage, isNoiseUrl, queriesFor, type StageDef } from './stages.js'
import type { SearchHit, StageResult } from './types.js'

export const MAX_SEARCHES = 20

export interface SearchBudget {
  used: number
  readonly max: number
}

export function createBudget(max = MAX_SEARCHES): SearchBudget {
  return { used: 0, max }
}

/** 检索端口：入参 query，返回工具原样的纯文本（由 start.ts 接到 web_search_fy）。 */
export type SearchPort = (query: string) => Promise<string>

/**
 * 把 web_search_fy 的纯文本拆成命中项。
 *
 * 真实格式是「标题 — 摘要」一行 + URL 一行（见 websearch/tools.ts 的 formatSearch），
 * 不同引擎会多个序号前缀，所以这里只认两件事：以 http 开头的行是 URL，
 * 它上面那条非空行是标题/摘要。解析不出来就当没命中。
 */
export function parseSearchText(text: string): SearchHit[] {
  const lines = String(text ?? '').split(/\r?\n/)
  const hits: SearchHit[] = []
  let previous = ''
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') continue
    if (/^https?:\/\//i.test(line)) {
      if (previous === '') continue
      const stripped = previous.replace(/^\d+[.、)]\s*/, '')
      const cut = stripped.search(/\s+—\s+|\s+-\s+/)
      const title = cut === -1 ? stripped : stripped.slice(0, cut).trim()
      const snippet = cut === -1 ? '' : stripped.slice(cut).replace(/^\s*—\s*|^\s*-\s*/, '').trim()
      hits.push({ title: title.slice(0, 120), url: line, snippet: snippet.slice(0, 200) })
      previous = ''
      continue
    }
    previous = line
  }
  return hits
}

export interface StageDeps {
  search: SearchPort
  budget: SearchBudget
  /** 已搜过的 query（去重，跨段共享）。 */
  seen: Set<string>
  log?: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

/** 跑一段：判据只有一条——过了预算就停，没覆盖到的段带 degraded 原因。 */
export async function runStage(
  stage: StageDef,
  requirement: string,
  refs: string[],
  deps: StageDeps,
  explicit?: string[],
): Promise<StageResult> {
  const queries = queriesFor(stage, requirement, refs, explicit).slice(0, stage.maxQueries)
  const hits: SearchHit[] = []
  const ran: string[] = []
  let degraded = ''
  for (const query of queries) {
    /*
     * 去重放在**段内**，不是跨段。
     * 跨段去重会让显式 queries 被第一段吃光：agent 传 2 条词，reality 用完就把它们记进
     * seen，domain / frontier 拿到空数组 → 一条来源都搜不到 → 整份 plan 直接 blocked。
     * 2026-12-01 用真实需求跑 e2e 时就是这么炸的。
     */
    if (ran.includes(query)) continue
    if (deps.budget.used >= deps.budget.max) {
      degraded = '检索预算用光（≤' + deps.budget.max + ' 次），这一段没跑完'
      break
    }
    deps.seen.add(query) // 只记账（日志/诊断用），不拿它跨段拦截：显式 queries 必须每段都能用
    deps.budget.used += 1
    ran.push(query)
    try {
      const text = await deps.search(query)
      const parsed = parseSearchText(text)
      for (const hit of parsed) {
        // 噪声域名直接丢（百科字义/天气），它们连 citations 都不该进
        if (isNoiseUrl(hit.url)) continue
        if (hits.some((existing) => existing.url === hit.url)) continue
        hits.push(hit)
      }
    } catch (error) {
      degraded = '检索失败：' + String((error as Error)?.message ?? error).slice(0, 120)
    }
  }
  const gate = gateStage(hits)
  if (!gate.ok && degraded === '') degraded = gate.reason
  const result: StageResult = { id: stage.id, title: stage.title, queries: ran, hits, gate }
  if (degraded !== '') result.degraded = degraded
  return result
}
