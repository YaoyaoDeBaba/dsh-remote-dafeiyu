/**
 * request/start —— 肥鱼写需求的接线（2026-12-01，release 189）。
 *
 * 与其它域同一套纪律：只软探测 tools，起不来 = 模型手上没这两个工具，
 * 远控/搜索/群/转生一行都不受影响；失败写 probe + 一行中文日志；stop 幂等。
 *
 * 检索复用 websearch 域的 web_search_fy（**不重写一遍解析器**）：
 * 那边已经是"Bing 主、Sogou 退"的成熟实现，这里只把纯文本拆成命中项。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildWebsearchTools } from '../websearch/tools.js'
import { buildRequestTools, type RequestToolDeps } from './tools.js'
import { readRequestSkillBody } from './skill.js'
import type { SearchPort } from './search.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
}

export interface RequestHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export interface RequestStartInput {
  /** 包根目录（读 assets/skills/dafeiyu-request/SKILL.md）。 */
  packageRoot: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** 工作区目录（需求书落 _需求/）；默认取 process.cwd() 的当下值。 */
  cwd?: () => string
  now?: () => number
}

export function startRequest(ctx: LooseContext, input: RequestStartInput): RequestHandle {
  const probe: Record<string, string> = {}
  let timer: ReturnType<typeof setInterval> | undefined
  let registered = false
  let stopped = false

  const skillBody = (): string => readRequestSkillBody(input.packageRoot)

  let searchPort: SearchPort | undefined
  let searchFailure = ''
  const makeSearch = (): SearchPort => {
    if (searchPort !== undefined) return searchPort
    if (searchFailure !== '') throw new Error(searchFailure)
    try {
      const tools = buildWebsearchTools({ guideBody: () => '', log: input.log })
      const tool = tools.find((item) => item.name === 'web_search_fy')
      if (tool === undefined || typeof tool.execute !== 'function') {
        searchFailure = '联网搜索没挂上（web_search_fy 不在）：四段里的检索会全部标 degraded，只读核查照常'
        probe.search = 'web_search_fy missing'
        throw new Error(searchFailure)
      }
      const execute = tool.execute as (args: unknown) => Promise<unknown>
      searchPort = async (query: string): Promise<string> => String(await execute({ query, count: 5, engine: 'auto' }))
      probe.search = 'via web_search_fy'
      return searchPort
    } catch (error) {
      probe.search = 'unavailable: ' + String((error as Error)?.message ?? error).slice(0, 80)
      throw new Error(searchFailure === '' ? String((error as Error)?.message ?? error) : searchFailure)
    }
  }

  const save = (filePath: string, content: string): void => {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf8')
  }

  const deps: RequestToolDeps = {
    skillBody,
    log: input.log,
    cwd: input.cwd ?? (() => process.cwd()),
    save,
    now: input.now,
    get search() {
      try {
        return makeSearch()
      } catch {
        return undefined
      }
    },
  }

  const acceptTools = (value: unknown, via: string): boolean => {
    if (registered) return true
    if (!value || typeof value !== 'object') return false
    const host = value as { register?: (definition: Record<string, unknown>) => unknown }
    if (typeof host.register !== 'function') {
      probe.tools = 'object without register()'
      return false
    }
    try {
      const definitions = buildRequestTools(deps)
      for (const definition of definitions) host.register(definition)
      registered = true
      probe.tools = via + ':' + definitions.length
      return true
    } catch (error) {
      probe.tools = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
  }

  const tryOnce = (via: string): boolean => {
    let value: unknown
    try {
      value = ctx.get?.('tools', true)
    } catch (error) {
      probe.tools = 'get threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
    return acceptTools(value, via)
  }

  tryOnce('via get')
  if (!registered && !stopped) {
    let attempts = 0
    timer = setInterval(() => {
      attempts += 1
      if (stopped || registered) {
        if (timer !== undefined) clearInterval(timer)
        return
      }
      if (tryOnce('via timer#' + attempts)) {
        if (timer !== undefined) clearInterval(timer)
      } else if (attempts >= 60) {
        if (timer !== undefined) clearInterval(timer)
      }
    }, 500)
  }

  return {
    probe,
    stop(): void {
      stopped = true
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    },
  }
}
