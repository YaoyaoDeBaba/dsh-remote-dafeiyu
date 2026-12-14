/**
 * request/start —— 肥鱼写需求的接线（2026-12-01，release 189 / 190）。
 *
 * 三块各自软探测，一块挂了其它照常：
 * - `tools`：draft_requirement / request_guide 注册（晚到服务，500ms × 60 拍）；
 * - `webServer`：设置页「肥鱼写需求」栏与对话框入口的两条路由；
 * - `agents`：启用入口把一条用户消息投进会话（没有它时入口按钮回明确原因）。
 *
 * 检索复用 websearch 域的 web_search_fy——那边已经是"Bing 主、Sogou 退"的成熟实现，
 * 这里只把纯文本拆成命中项（不重写解析器）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildWebsearchTools } from '../websearch/tools.js'
import { buildRequestTools, type RequestToolDeps } from './tools.js'
import { readRequestSkillBody } from './skill.js'
import { requestHandlers, launchText } from './routes.js'
import { loadRequestConfig, requestConfigFile, saveRequestConfig, type RequestConfig } from './store.js'
import type { SearchPort } from './search.js'
import { browserRoute, type WebAuthPolicy } from '../platform/route-auth.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
}

interface Registerable {
  register(route: {
    kind: 'exact'
    path: string
    handler: (request: unknown, response: unknown) => unknown
    auth: WebAuthPolicy
  }): () => void
}

interface LiveAgent {
  id?: string
  followup?: (message: unknown) => unknown
  steer?: (message: unknown) => unknown
  inject?: (message: unknown) => unknown
}

export interface RequestHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export interface RequestStartInput {
  packageRoot: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** dshHome：配置落 `storages/dsh-remote-dafeiyu/request-config.json`；不给就没有路由。 */
  dshHome?: string
  cwd?: () => string
  now?: () => number
}

function messageId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  return crypto?.randomUUID?.() ?? 'msg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10)
}

export function startRequest(ctx: LooseContext, input: RequestStartInput): RequestHandle {
  const probe: Record<string, string> = {}
  let timer: ReturnType<typeof setInterval> | undefined
  let routeTimer: ReturnType<typeof setInterval> | undefined
  let registered = false
  let routesRegistered = false
  let stopped = false

  const skillBody = (): string => readRequestSkillBody(input.packageRoot)

  // ── 配置 ──────────────────────────────────────────────
  const home = String(input.dshHome ?? '').trim()
  const configFile = home === '' ? '' : requestConfigFile(home)
  let cached: RequestConfig | undefined
  const readConfig = (): RequestConfig => {
    if (configFile === '') return loadRequestConfig('')
    if (cached === undefined) cached = loadRequestConfig(configFile)
    return cached
  }
  const writeConfig = (config: RequestConfig): void => {
    cached = config
    if (configFile !== '') saveRequestConfig(configFile, config)
  }
  probe.config = configFile === '' ? 'no dshHome（配置不落盘，用默认值）' : 'ready'

  // ── 检索（复用 web_search_fy）──────────────────────────
  let searchPort: SearchPort | undefined
  let searchFailure = ''
  const makeSearch = (): SearchPort => {
    if (searchPort !== undefined) return searchPort
    if (searchFailure !== '') throw new Error(searchFailure)
    try {
      const tools = buildWebsearchTools({ guideBody: () => '', log: input.log })
      const tool = tools.find((item) => item.name === 'web_search_fy')
      if (tool === undefined || typeof tool.execute !== 'function') {
        searchFailure = '联网搜索没挂上（web_search_fy 不在）：四段里的检索会全部标 degraded'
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

  /** 参考物里的本地文件：读前 120 行 / 4000 字进 plan，别只回显路径（现状必须进需求）。 */
  const readRef = (filePath: string): string => {
    try {
      const text = readFileSync(filePath, 'utf8')
      return text.split(/\r?\n/).slice(0, 120).join('\n').slice(0, 4000)
    } catch (error) {
      return '（读不到：' + String((error as Error)?.message ?? error).slice(0, 80) + '）'
    }
  }

  /**
   * plan → compose 的桥：同一个 cwd + 同一句需求原文，6 小时内算同一次。
   * 只放内存不落盘——它是"这一轮调研的引用"，会话重启后重跑一次 plan 就有。
   */
  const remembered = new Map<string, { citations: Array<{ title: string; url: string; snippet: string }>; gates: string; at: number }>()
  const remember = (key: string, value: { citations: Array<{ title: string; url: string; snippet: string }>; gates: string; at: number }): void => {
    if (remembered.size > 64) remembered.clear()
    remembered.set(key, value)
  }

  /**
   * 派子代理（设置页「执行者=子代理」）。
   *
   * 宿主面是 `ctx.subagents.startActivation({ provider, prompt, parent, signal, delivery })`
   * （取证：@deepseek-ai/dsh-tool-subagent/lib/index.js:469）。这里逐项软探测：
   * 少任何一项都返回「为什么派不出去」，绝不抛——工具报错会把整轮对话带崩。
   */
  const spawnSubagent = async (
    task: { label: string; prompt: string },
    exec?: unknown,
  ): Promise<{ ok: boolean; name?: string; message?: string }> => {
    const holder = (exec ?? {}) as { agent?: unknown; signal?: unknown }
    if (holder.agent === undefined) return { ok: false, message: '拿不到调用方 agent，无法继承模型路由（换成手动 subagent 工具）' }
    let service: unknown
    try {
      service = ctx.get?.<unknown>('subagents', true)
    } catch {
      service = undefined
    }
    const svc = service as { startActivation?: (spec: Record<string, unknown>) => Promise<{ name?: string }>; providers?: Map<string, unknown> } | undefined
    if (svc === undefined || typeof svc.startActivation !== 'function') {
      probe.spawn = 'subagents service missing'
      return { ok: false, message: '宿主没有 subagents 服务' }
    }
    let names: string[] = []
    try {
      names = svc.providers !== undefined ? [...svc.providers.keys()] : []
    } catch {
      names = []
    }
    const provider = names.find((name) => /in-?process/i.test(name)) ?? names[0]
    if (provider === undefined) {
      probe.spawn = 'no provider'
      return { ok: false, message: '宿主没有注册任何 subagent provider' }
    }
    try {
      const started = await svc.startActivation({
        provider,
        label: task.label,
        prompt: [{ type: 'text', text: task.prompt }],
        parent: holder.agent,
        ...(holder.signal === undefined ? {} : { signal: holder.signal }),
        delivery: 'parent',
      })
      probe.spawn = 'via ' + provider
      return { ok: true, name: started?.name }
    } catch (error) {
      const message = String((error as Error)?.message ?? error).slice(0, 160)
      probe.spawn = 'failed: ' + message
      return { ok: false, message }
    }
  }

  const deps: RequestToolDeps = {
    skillBody,
    readRef,
    spawnSubagent,
    exists: (filePath: string) => {
      try {
        return existsSync(filePath)
      } catch {
        return false
      }
    },
    remember,
    recall: (key: string) => remembered.get(key),
    log: input.log,
    cwd: input.cwd ?? (() => process.cwd()),
    save,
    now: input.now,
    readConfig,
    get search() {
      try {
        return makeSearch()
      } catch {
        return undefined
      }
    },
  }

  // ── 工具 ──────────────────────────────────────────────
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
      // 2026-12-03 热修（196 移植回源码）：需求两件工具只留内部链路，不进模型工具表。
      // 投递文本仍点名 draft_requirement（routes 那条），但模型侧不再看到这两个入口。
      const HIDDEN_DEMAND_TOOLS = new Set(['draft_requirement', 'request_guide'])
      let shownCount = 0
      for (const definition of definitions) {
        if (HIDDEN_DEMAND_TOOLS.has(definition.name as string)) continue
        host.register(definition)
        shownCount++
      }
      registered = true
      probe.tools = via + ':' + shownCount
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

  // ── 模型清单（设置页下拉）──────────────────────────────
  type CatalogModel = { id?: string; name?: string }
  type CatalogGroup = { provider?: string; models?: CatalogModel[] }
  const listModels = async (): Promise<Array<{ id: string; label: string }>> => {
    try {
      const controller = ctx.get?.<{ modelCatalog?: () => Promise<{ groups?: CatalogGroup[] }> }>('sessionController', true)
      if (!controller || typeof controller.modelCatalog !== 'function') return []
      const catalog = await controller.modelCatalog()
      const groups = Array.isArray(catalog?.groups) ? catalog.groups : []
      const out: Array<{ id: string; label: string }> = []
      for (const group of groups) {
        const provider = String(group?.provider ?? '')
        for (const model of Array.isArray(group?.models) ? group.models : []) {
          const id = String(model?.id ?? '')
          if (id === '') continue
          out.push({ id: provider === '' ? id : provider + '/' + id, label: (provider === '' ? '' : provider + ' · ') + String(model?.name ?? id) })
        }
      }
      return out
    } catch {
      return []
    }
  }

  // ── 启用入口：投递一条用户消息 ─────────────────────────
  const launch = (requirement: string, sessionId?: string): { ok: boolean; message?: string } => {
    let agents: LiveAgent[] = []
    try {
      const service = ctx.get?.<{ list?: () => unknown }>('agents', true)
      const list = service && typeof service.list === 'function' ? service.list() : []
      agents = Array.isArray(list) ? (list as LiveAgent[]) : []
    } catch (error) {
      return { ok: false, message: '读不到会话列表：' + String((error as Error)?.message ?? error).slice(0, 120) }
    }
    // 只在“恰好一个会话”时才敢猜；多会话必须让调用方给 sessionId，投错人比失败更糟。
    const target = sessionId !== undefined
      ? agents.find((agent) => agent?.id === sessionId)
      : agents.length === 1
        ? agents[0]
        : undefined
    if (!target) {
      return {
        ok: false,
        message: sessionId === undefined
          ? '现在有 ' + agents.length + ' 个在线会话，没法确定投给哪一个：请在入口里带上会话 id'
          : '找不到这个会话（可能已归档）',
      }
    }
    const message = { id: messageId(), role: 'user', content: [{ type: 'text', text: launchText(requirement) }], source: { kind: 'user' } }
    const errors: string[] = []
    for (const method of ['followup', 'steer', 'inject'] as const) {
      const fn = target[method]
      if (typeof fn !== 'function') continue
      try {
        fn.call(target, message)
        probe.launch = method
        return { ok: true }
      } catch (error) {
        errors.push(method + ': ' + String((error as Error)?.message ?? error).slice(0, 80))
      }
    }
    probe.launch = 'failed'
    return { ok: false, message: '这条会话没有可用的投递通道（' + (errors.join('；') || 'followup/steer/inject 都没有') + '）' }
  }

  // ── 路由 ──────────────────────────────────────────────
  const registerRoutes = (value: unknown, via: string): boolean => {
    if (routesRegistered) return true
    if (configFile === '') {
      probe.routes = 'no dshHome'
      return false
    }
    if (!value || typeof value !== 'object') return false
    const webServer = value as Registerable
    if (typeof webServer.register !== 'function') {
      probe.routes = 'object without register()'
      return false
    }
    try {
      const handlers = requestHandlers({
        readConfig,
        writeConfig,
        listModels,
        launch,
        log: input.log,
      })
      for (const route of handlers) {
        webServer.register(
          browserRoute({
            kind: 'exact',
            path: route.path,
            handler: route.handler as (request: unknown, response: unknown) => unknown,
          }),
        )
      }
      routesRegistered = true
      probe.routes = via + ':' + handlers.length
      return true
    } catch (error) {
      probe.routes = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
  }

  const tryRoutes = (via: string): boolean => {
    let value: unknown
    try {
      value = ctx.get?.('webServer', true)
    } catch (error) {
      probe.routes = 'get threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
    return registerRoutes(value, via)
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
      if (tryOnce('via timer#' + attempts) || attempts >= 60) {
        if (timer !== undefined) clearInterval(timer)
      }
    }, 500)
  }

  tryRoutes('via get')
  if (!routesRegistered && !stopped && configFile !== '') {
    let attempts = 0
    routeTimer = setInterval(() => {
      attempts += 1
      if (stopped || routesRegistered) {
        if (routeTimer !== undefined) clearInterval(routeTimer)
        return
      }
      if (tryRoutes('via timer#' + attempts) || attempts >= 60) {
        if (routeTimer !== undefined) clearInterval(routeTimer)
      }
    }, 500)
  }

  return {
    probe,
    stop(): void {
      stopped = true
      for (const handle of [timer, routeTimer]) {
        if (handle !== undefined) clearInterval(handle)
      }
      timer = undefined
      routeTimer = undefined
    },
  }
}
