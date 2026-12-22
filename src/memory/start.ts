/**
 * memory/start — 记忆库的宿主侧接线：挂读写路由、provide 服务、注册五个工具
 * （record / read / forget / merge / audit；v2 = 196 移植）。
 *
 * 纪律与识图那边同款：
 * 1. 不写 `inject:` 闸门；起不来只是少一块功能。
 * 2. `stop()` 幂等，注销抛错只吞不抛。
 * 3. 工具拿不到「当前人设」时落到 `default` 一档：宁可记到默认名下，也不许静默丢。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { registerMemoryRoutes } from './routes.js'
import { createMemoryService, DEFAULT_MEMORY_BUDGET, memWsKeyOf, type MemoryService } from './service.js'
// cwdOf 与人设宿主共用同一份（读 exec.agent.session.header.cwd）：
// record_memory 靠它给条目打工作区标，别在这里再抄一份会漂的实现。
import { cwdOf } from '../persona/host.js'
import { type WebAuthPolicy } from '../platform/route-auth.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?(names: string[], callback: (scoped: unknown) => void): unknown
  provide?(name: string, value: unknown): unknown
}

interface Registerable {
  register(route: {
    kind: 'exact'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => unknown
    auth: WebAuthPolicy
  }): () => void
}

export interface MemoryHandle {
  stop(): void
  readonly probe: Record<string, string>
  readonly available: boolean
  readonly service: MemoryService
}

export const MEMORY_SERVICE_NAME = 'dafeiyuMemory'

/** 「当前人设」问询：优先人设宿主提供的 `dafeiyuPersona`，没有就 default。 */
function resolvePersonaId(ctx: LooseContext): string {
  try {
    const provider = ctx.get?.('dafeiyuPersona', true) as { lastPersonaId?: () => unknown } | undefined
    const id = provider?.lastPersonaId?.()
    if (typeof id === 'string' && id !== '') return id
  } catch {
    /* 这一代宿主没有人设服务 */
  }
  return 'default'
}

function registerTools(ctx: LooseContext, service: MemoryService): boolean {
  const tools = ctx.get?.('tools', true) as { register?: (definition: Record<string, unknown>) => unknown } | undefined
  if (!tools || typeof tools.register !== 'function') return false
  const personaOf = (args: Record<string, unknown>): string =>
    typeof args.persona === 'string' && args.persona.trim() !== '' ? args.persona.trim() : resolvePersonaId(ctx)

  tools.register({
    name: 'record_memory',
    description: '把一条值得长期记住的事写进大肥鱼的记忆库（跨会话有效）：用户的偏好、称呼、约定、重要事实。一次一句、自包含、别记流水账。全局上限 500 条（跨工作区合并计数）；近重复（相似度≥0.85）自动合并进旧条而不新增；自动记录当前工作区来源。',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要记住的一句话' },
        importance: { type: 'integer', minimum: 1, maximum: 3, description: '1 普通 / 2 重要 / 3 关键' },
        persona: { type: 'string', description: '可选：写到哪个人设名下（默认当前人设）' },
      },
      required: ['content'],
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    timeoutMs: 15_000,
    async execute(args: Record<string, unknown>, exec?: unknown): Promise<string> {
      const persona = personaOf(args)
      const workspace = cwdOf(exec) ?? '_global'
      const result = service.add(persona, String(args.content ?? ''), { importance: args.importance, source: 'tool', workspace })
      if (!result.ok) throw new Error(result.error)
      const total = service.list(persona).length
      if (result.merged) return '已合并进近重复旧条（' + persona + '，mergedInto=' + result.mergedInto + '，当前共 ' + total + '/500 条）：' + result.entry.text
      return '已记住（' + persona + '，第 ' + total + '/500 条，工作区 ' + workspace + '）：' + result.entry.text
    },
  })

  tools.register({
    name: 'read_memory',
    description: '读大肥鱼的长期记忆（跨全部工作区合并，按重要度排序）。query 可选：给了词就只返回包含它的条目，不给返回全部。workspace 可选：给了就只返回该工作区（原始 cwd / wsKey / _global）的条目。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选关键词' },
        persona: { type: 'string', description: '可选：读哪个人设的记忆（默认当前人设）' },
        workspace: { type: 'string', description: '可选：按工作区过滤（原始 cwd / wsKey / _global）' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    timeoutMs: 10_000,
    async execute(args: Record<string, unknown>): Promise<string> {
      const persona = personaOf(args)
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      const ws = typeof args.workspace === 'string' ? args.workspace.trim() : ''
      const entries = service.list(persona).filter((entry) => {
        if (query !== '' && !entry.text.includes(query)) return false
        if (ws === '') return true
        const entryWs = typeof entry.workspace === 'string' && entry.workspace !== '' ? entry.workspace : '_global'
        return entryWs === ws || memWsKeyOf(entryWs) === ws
      })
      if (entries.length === 0) return query === '' && ws === '' ? '（还没有记忆）' : '（没有匹配的记忆' + (query !== '' ? '：query「' + query + '」' : '') + (ws !== '' ? ' workspace「' + ws + '」' : '') + '）'
      return entries.map((entry) => {
        const level = entry.importance === 3 ? '关键' : entry.importance === 2 ? '重要' : '普通'
        const wsTag = typeof entry.workspace === 'string' && entry.workspace !== '_global' ? '，ws=' + entry.workspace : ''
        return entry.createdAt.slice(0, 10) + ' [' + level + '] ' + entry.text + '（id=' + entry.id + wsTag + '）'
      }).join('\n')
    },
  })

  tools.register({
    name: 'forget_memory',
    description: '删掉一条记忆（用 read_memory 返回的 id）。用户明确说「忘掉这个」时才用。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '记忆条目的 id' },
        persona: { type: 'string', description: '可选：哪个人设的记忆（默认当前人设）' },
      },
      required: ['id'],
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    timeoutMs: 10_000,
    async execute(args: Record<string, unknown>): Promise<string> {
      const persona = personaOf(args)
      const removed = service.remove(persona, String(args.id ?? ''))
      return removed ? '已删掉那条记忆' : '没有这条记忆（id 可能不对）'
    },
  })

  tools.register({
    name: 'merge_memory',
    description: '把若干条记忆合并进目标条（跨工作区查找）：source 原文快照存进 target.mergedFrom 后删除 source；text 缺省保留 target 原文。用于整理重复/相近记忆，先 audit_memory 看候选再动手。',
    parameters: {
      type: 'object',
      properties: {
        targetId: { type: 'string', description: '合并进哪条（保留的 id）' },
        sourceIds: { type: 'array', items: { type: 'string' }, description: '被合并的条目 id 列表（合并后删除）' },
        text: { type: 'string', description: '可选：合并后的新文本；缺省保留 target 原文' },
        persona: { type: 'string', description: '可选：哪个人设的记忆（默认当前人设）' },
      },
      required: ['targetId', 'sourceIds'],
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    timeoutMs: 15_000,
    async execute(args: Record<string, unknown>): Promise<string> {
      const persona = personaOf(args)
      const result = service.merge(persona, String(args.targetId ?? ''), Array.isArray(args.sourceIds) ? args.sourceIds : [], typeof args.text === 'string' ? args.text : undefined)
      if (!result.ok) throw new Error(result.error)
      return JSON.stringify({ ok: true, persona, entry: result.entry, mergedIds: result.mergedIds, missing: result.missing, total: service.list(persona).length })
    },
  })

  tools.register({
    name: 'audit_memory',
    description: '只读体检记忆库：列出近重复对（相似度≥0.85）与矛盾候选（主题词重叠≥2 且 否定词差/数值不同/日期不同）。只列候选不裁决，合并/取舍由人决定。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：只体检包含该词的条目' },
        persona: { type: 'string', description: '可选：哪个人设的记忆（默认当前人设）' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    timeoutMs: 30_000,
    async execute(args: Record<string, unknown>): Promise<string> {
      const persona = personaOf(args)
      const result = service.audit(persona, typeof args.query === 'string' ? args.query : '')
      return JSON.stringify(result)
    },
  })
  return true
}

export function startMemory(
  ctx: LooseContext,
  deps: { dshHome: string; log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void },
): MemoryHandle {
  const service = createMemoryService(deps.dshHome, DEFAULT_MEMORY_BUDGET)
  // 启动即做一次幂等迁移（旧扁平 → _global/，带备份与校验）；失败不拦接线。
  try {
    service.ensureLayout()
  } catch {
    /* memEnsureLayout 内部已逐条容错，这里只防极端形状 */
  }
  const probe: Record<string, string> = {}
  let web: Registerable | undefined
  let unregister: (() => void) | undefined
  let started = false
  let stopped = false

  const tryStart = (): void => {
    if (started || stopped || !web) return
    started = true
    try {
      unregister = registerMemoryRoutes(web, { service, log: deps.log })
      probe.routes = 'registered'
    } catch (error) {
      probe.routes = `register threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
      started = false
      return
    }
    deps.log('记忆路由已挂上', { dir: service.dir })
  }

  const acceptWeb = (value: unknown, via: string): boolean => {
    if (!value || typeof value !== 'object') return false
    if (typeof (value as Registerable).register !== 'function') {
      probe.webServer = 'object without register()'
      return false
    }
    web = value as Registerable
    probe.webServer = via
    tryStart()
    return true
  }

  const pickFrom = (source: unknown): unknown => {
    if (!source || typeof source !== 'object') return undefined
    const asContext = source as { get?: (n: string, optional: true) => unknown }
    if (typeof asContext.get === 'function') {
      try {
        const got = asContext.get('webServer', true)
        if (got) return got
      } catch {
        /* 这个候选没有该服务 */
      }
    }
    try {
      return (source as Record<string, unknown>)['webServer']
    } catch {
      return undefined
    }
  }

  try {
    const found = ctx.get?.('webServer', true)
    if (found) acceptWeb(found, 'via get')
    else probe.webServer = 'none'
  } catch (error) {
    probe.webServer = `get threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
  }
  try {
    ctx.inject?.(['webServer'], ((...args: unknown[]) => {
      try {
        for (const candidate of [args[0], ...args, ctx]) {
          if (acceptWeb(pickFrom(candidate), 'via inject')) return
        }
      } catch {
        /* 晚到回调里的异常不许穿出去 */
      }
    }) as never)
  } catch {
    /* inject 本身不可用 */
  }

  try {
    ctx.provide?.(MEMORY_SERVICE_NAME, {
      get dir() {
        return service.dir
      },
      list: (persona: string) => service.list(persona),
      counts: () => service.counts(),
      textFor: (persona: string, budget?: number) => service.textFor(persona, budget),
    })
    probe.provide = 'ok'
  } catch (error) {
    probe.provide = `threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
  }

  /*
   * tools 是**晚到服务**（handoff/start.ts 真机探针：apply 期间 ctx.get('tools') 是 undefined，
   * 到内核装载后段才变成对象）。只同步试一次的结果是五工具永远注册不上、还不报错；
   * 这里照 handoff/groups 那套：先试一次，再 500ms × 60 拍等它到（unref 不拖住进程）。
   */
  let toolsRegistered = false
  let toolTimer: ReturnType<typeof setInterval> | undefined
  const tryToolsOnce = (via: 'get' | 'poll'): boolean => {
    if (toolsRegistered) return true
    try {
      if (registerTools(ctx, service)) {
        toolsRegistered = true
        probe.tools = via === 'get' ? 'registered' : 'poll:registered'
        return true
      }
      if (probe.tools === undefined) probe.tools = 'no-tools'
      return false
    } catch (error) {
      probe.tools = `threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
      return false
    }
  }
  tryToolsOnce('get')
  if (!toolsRegistered) {
    let attempts = 0
    try {
      toolTimer = setInterval(() => {
        attempts += 1
        if (stopped || toolsRegistered) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (tryToolsOnce('poll')) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (attempts >= 60) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          probe.tools = `${probe.tools ?? 'none'} (poll gave up after ${attempts})`
          deps.log('记忆工具没挂上：等了 30 秒没等到 tools', { probe: probe.tools })
        }
      }, 500)
      ;(toolTimer as unknown as { unref?: () => void }).unref?.()
    } catch (error) {
      probe.tools = `poll threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
    }
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    if (toolTimer !== undefined) {
      clearInterval(toolTimer)
      toolTimer = undefined
    }
    const off = unregister
    unregister = undefined
    try {
      off?.()
    } catch {
      /* 宿主可能已经先一步把 webServer 拆了 */
    }
    if (started) deps.log('记忆路由已停')
  }

  return {
    stop,
    probe,
    service,
    get available() {
      return !stopped && started && probe.routes === 'registered'
    },
  }
}
