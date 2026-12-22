/**
 * subagents/start — 宿主侧接线：软探测 `webServer` 挂一条只读路由。
 *
 * 与识图/记忆同一条纪律：**不写 `inject:` 闸门**，这一半挂不上，远控一行都不受影响；
 * `stop()` 幂等；失败写 `probe` + 一行日志，不静默。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  SUBAGENTS_ARCHIVE_ROUTE,
  SUBAGENTS_CONFIG_ROUTE,
  GUIDANCE_PUSH_ROUTE,
  SUBAGENTS_STREAM_ROUTE,
  streamClients,
  subagentsStreamHandler,
  guidancePushHandler,
  SUBAGENTS_ROUTE,
  subagentsArchiveHandler,
  subagentsConfigHandler,
  subagentsHandler,
  type SubagentRouteDeps,
} from './routes.js'
import { readSubagentsConfig, resolveSubagentsConfigFile, writeSubagentsConfig, type SubagentsConfig } from './config.js'
import type { KernelSubagent } from '../ports/index.js'
import { SUBAGENT_GUIDANCE, subagentGuidance } from './guidance.js'
import { createGuidancePusher, type GuidancePushResult } from './pusher.js'
import { resetSubagentBusGate, setSubagentBusGate, subagentBus } from './bus.js'
import { buildSubagentTools } from './tools.js'
import { readXyqFreedom, resolveXyqConfigFile, xyqGuidance } from './xyq-guidance.js'
import { browserRoute, type WebAuthPolicy } from '../platform/route-auth.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?(names: string[], callback: (scoped: unknown) => void): unknown
}

// 派活规范（提示词段）的唯一一份：设置页预览与模型注入同源，避免两处分叉。
const GUIDANCE = SUBAGENT_GUIDANCE

interface Registerable {
  register(route: {
    kind: 'exact'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => unknown
    auth: WebAuthPolicy
  }): () => void
}

export interface SubagentsHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export function startSubagents(
  ctx: LooseContext,
  input: Omit<SubagentRouteDeps, 'log' | 'config'> & {
    dshHome: string
    log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  },
): SubagentsHandle {
  const probe: Record<string, string> = {}
  const configFile = resolveSubagentsConfigFile(input.dshHome)
  let config: SubagentsConfig = readSubagentsConfig(configFile)
  const configFace = {
    read: (): SubagentsConfig => config,
    write: (patch: unknown): SubagentsConfig => {
      config = writeSubagentsConfig(configFile, patch)
      return config
    },
  }
  // 推送：懒取 agents（启动时服务可能还没就绪），每次推送现取一次在线列表。
  const pusher = createGuidancePusher(() => {
    try {
      return (ctx.get?.('agents', true) as unknown) ?? undefined
    } catch {
      return undefined
    }
  })
  /**
   * 往一个**在线**会话塞一句话（自动归档的回执用，见 `routes.ts` 的 `notify`）。
   *
   * 为什么不复用 pusher：pusher 的正文带「以上规范由插件推送」那层壳，那是给提示段用的；
   * 这里要说的是「我刚替你收了 N 个子代理」，壳套错了反而让人看不懂。
   * 拿不到在线 agent（父会话没加载）就是尽力而为：写日志，不抛。
   */
  const notifySession = async (sessionId: string, text: string): Promise<void> => {
    if (sessionId === '' || text === '') return
    let service: unknown
    try {
      service = ctx.get?.('agents', true)
    } catch {
      service = undefined
    }
    const list = service && typeof (service as { list?: unknown }).list === 'function'
      ? ((service as { list: () => unknown[] }).list() ?? [])
      : []
    const agent = (Array.isArray(list) ? list : []).find(
      (one) => typeof (one as { id?: unknown })?.id === 'string' && (one as { id: string }).id === sessionId,
    ) as { inject?: (input: unknown) => unknown } | undefined
    if (!agent || typeof agent.inject !== 'function') {
      probe.notify = probe.notify ?? 'no-live-agent（父会话不在线，自动归档只进了日志）'
      input.log('自动归档回执没送到：父会话此刻没有在线 agent', { sessionId })
      return
    }
    agent.inject({
      id: (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.()
        ?? `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    })
    probe.notify = 'injected'
  }
  // ── 提示段 ──
  const xyqConfigFile = resolveXyqConfigFile(input.dshHome)
  const guidanceTexts: Record<'subagent' | 'xyq', string> = {
    get subagent(): string {
      return subagentGuidance(config.mode)
    },
    get xyq(): string {
      // 只读那份配置里的 `freedom` 一格（文件由 `dsh-vision-dafeiyu` 写）。
      return xyqGuidance(readXyqFreedom(xyqConfigFile))
    },
  }
  const deps: SubagentRouteDeps = {
    ...input,
    config: configFace,
    notify: notifySession,
    guidanceText: () => subagentGuidance(config.mode),
    pushGuidance: async (which: 'subagent' | 'xyq' | 'both', sessionId?: string, mode?: string): Promise<GuidancePushResult> => {
      const merged: GuidancePushResult = { total: 0, pushed: 0, failed: 0, errors: [] }
      const targets: Array<'subagent' | 'xyq'> = which === 'both' ? ['subagent', 'xyq'] : [which]
      for (const target of targets) {
        const text = target === 'subagent' && mode !== undefined
          ? subagentGuidance(mode)
          : guidanceTexts[target]
        const one = await pusher(
          text,
          target === 'subagent' ? '派活规范（子代理监视器）' : '小云雀工具使用说明',
          sessionId,
        )
        merged.total = Math.max(merged.total, one.total)
        merged.pushed += one.pushed
        merged.failed += one.failed
        merged.errors.push(...one.errors)
      }
      return merged
    },
  }
  // ── agent 工具：归档子代理 ──
  // 归档以前只有 HTTP 路由（面板/手机），模型侧没有入口，"主动清点"就只是句空话。
  //
  // 2026-11-13：`list_agents` 显示的是**名字/路径**，模型会把 `agent-1` 当 id 传，
  // 内核回 "hold no such session"（实证：9 个 UUID 成功、7 个名字全灭）。所以工具
  // 还需要一个"名字 → 真 id"的解析器：内核 `subagents.resolveName(agent, name, signal)`。
  // 它同样是**软探测**的（这一代不一定有），拿不到时工具会保持原错误并说清原因。
  const resolveName = async (agent: unknown, name: string, signal?: AbortSignal): Promise<string | undefined> => {
    let service: unknown
    try {
      service = ctx.get?.('subagents', true)
    } catch {
      service = undefined
    }
    const resolve = (service as { resolveName?: unknown } | undefined)?.resolveName
    if (typeof resolve !== 'function') {
      probe.resolver = 'no-resolveName'
      return undefined
    }
    probe.resolver = 'resolveName'
    const out = await (resolve as (...args: unknown[]) => unknown).call(service, agent, name, signal)
    return typeof out === 'string' && out !== '' ? out : undefined
  }
  /*
   * tools 是**晚到服务**（handoff/start.ts 真机探针）：只同步试一次会永远注册不上且无报错。
   * 照 handoff/groups 的拍法：先试一次，再 500ms × 60 拍等它到（unref 不拖住进程）。
   */
  let stopped = false
  let toolRegistered = false
  let toolTimer: ReturnType<typeof setInterval> | undefined
  const tryToolsOnce = (via: string): boolean => {
    if (toolRegistered) return true
    try {
      const tools = ctx.get?.('tools', true) as
        | { register?: (definition: Record<string, unknown>) => unknown }
        | undefined
      if (tools && typeof tools.register === 'function') {
        const definitions = buildSubagentTools({ archive: deps.archive, log: deps.log, resolveName })
        for (const definition of definitions) tools.register(definition)
        toolRegistered = true
        probe.tool = definitions.length > 0 ? 'registered' : 'no-archive'
        // 有解析器才写这一格：没写 = 还没试过；`no-resolveName` = 这一代内核没有（工具会提示"这是名字不是 id"）。
        try {
          const service = ctx.get?.('subagents', true) as { resolveName?: unknown } | undefined
          probe.resolver = typeof service?.resolveName === 'function' ? 'resolveName' : 'no-resolveName'
        } catch {
          probe.resolver = 'no-subagents'
        }
        return true
      }
      if (probe.tool === undefined) probe.tool = 'no-tools'
      return false
    } catch (error) {
      probe.tool = `threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
      return false
    }
  }
  tryToolsOnce('via get')
  if (!toolRegistered) {
    let attempts = 0
    try {
      toolTimer = setInterval(() => {
        attempts += 1
        if (stopped || toolRegistered) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (tryToolsOnce('via poll')) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (attempts >= 60) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          probe.tool = `${probe.tool ?? 'none'} (poll gave up after ${attempts})`
          input.log('子代理归档工具没挂上：等了 30 秒没等到 tools')
        }
      }, 500)
      ;(toolTimer as unknown as { unref?: () => void }).unref?.()
    } catch (error) {
      probe['pollThrew:tools'] = String((error as Error)?.message ?? error).slice(0, 160)
    }
  }

  // 提示词段：插件激活就告诉模型「按 名称｜简述 派活」。拿不到 systemPrompt 只是少一段提示。
  // 配置里 guidance=false 就不注入（改开关要重启宿主才生效，与识图同一条纪律）。
  if (!config.guidance) probe.section = 'disabled-by-config'
  else try {
    const systemPrompt = ctx.get?.('systemPrompt', true) as
      | { section?: (definition: { name: string; order: number; text: string }) => unknown }
      | undefined
    if (systemPrompt && typeof systemPrompt.section === 'function') {
      // 动态取文本：mode 改了下一轮重新装配时就能生效，不需要重启。
    systemPrompt.section({
      name: 'dafeiyu:subagents',
      order: 10090,
      // 宿主类型写的是 string，但 assemble 时会调用函数（见 dsh-system-prompt 的 section.text 分支）。
      text: (() => subagentGuidance(config.mode)) as unknown as string,
    })
      probe.section = 'registered'
    } else {
      probe.section = 'no-systemPrompt'
    }
  } catch (error) {
    probe.section = `threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
  }
  let web: Registerable | undefined
  let unregister: (() => void) | undefined
  let started = false

  const tryStart = (): void => {
    if (started || stopped || !web) return
    started = true
    const disposers: Array<() => void> = []
    try {
      disposers.push(
        web.register(browserRoute({ kind: 'exact', path: SUBAGENTS_ROUTE, handler: subagentsHandler(deps) })),
      )
      disposers.push(
        web.register(
          browserRoute({ kind: 'exact', path: SUBAGENTS_ARCHIVE_ROUTE, handler: subagentsArchiveHandler(deps) }),
        ),
      )
      disposers.push(
        web.register(
          browserRoute({ kind: 'exact', path: SUBAGENTS_CONFIG_ROUTE, handler: subagentsConfigHandler(deps) }),
        ),
      )
      disposers.push(
        web.register(browserRoute({ kind: 'exact', path: GUIDANCE_PUSH_ROUTE, handler: guidancePushHandler(deps) })),
      )
      disposers.push(
        web.register(browserRoute({ kind: 'exact', path: SUBAGENTS_STREAM_ROUTE, handler: subagentsStreamHandler() })),
      )
      unregister = () => {
        for (const dispose of disposers) dispose()
      }
      probe.routes = 'registered'
      deps.log('子代理监视器路由已挂上')
    } catch (error) {
      probe.routes = `register threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
      started = false
      // 挂上一半就抛：已经挂上的那几条必须还能收回（停机/卸载时统一走 unregister）
      if (disposers.length > 0) {
        const registered = disposers.splice(0)
        unregister = () => {
          for (const dispose of registered) dispose()
        }
      }
      deps.log('子代理监视器路由注册失败（远控不受影响）', {
        message: String((error as Error)?.message ?? error).slice(0, 200),
      })
    }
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

  // 与识图/记忆同一个探测顺序（⚠️ 直接读 `ctx.webServer` 在 cordis 未声明时会**抛**，
  // 0.9.0-dafeiyu.6 就是栽在这一步：异常冒到外层 try，两条路由一条都没挂上，
  // 表现是 /api/.../subagents 回 401 unauthorized）。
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
        probe.webServer = `${probe.webServer ?? 'none'} (inject fired, empty)`
      } catch (error) {
        probe['injectThrew:webServer'] = String((error as Error)?.message ?? error).slice(0, 160)
      }
    }) as never)
  } catch (error) {
    probe['injectThrew:webServer'] = String((error as Error)?.message ?? error).slice(0, 160)
  }

  /**
   * 事件总线 → SSE 的桥。
   *
   * 2026-11-11 之前这座桥是**断的**：`emitSubagentChange()` 在内核事件里被调用，
   * 但没有任何地方订阅它，`streamClients` 也就永远收不到数据。表现是面板的 EventSource
   * 连上了却不刷新（连上就不会触发退化轮询），"事件驱动"名存实亡。
   * 总线本身 400ms 合并一次（窗口内只保留最后一次），这里只负责写给订阅者；
   * 写失败（客户端已断）就把它摘掉。
   *
   * 2026-11-12：帧体从固定的 `change` 改成**总线递过来的载荷**。以前的帧不带任何数据，
   * 客户端收到就必须再发一次 `GET /subagents` 才知道发生了什么——一条在跑的子代理
   * 稳态就是 2.5 次/秒的「推送→全量拉取」循环。现在帧里带轻量快照，面板关着时
   * 只用它更新徽标，一次请求都不发。
   */
  const onBusChange = (payload?: string): void => {
    const frame = `data: ${payload ?? 'change'}\n\n`
    for (const client of streamClients) {
      try {
        client.write(frame)
      } catch {
        streamClients.delete(client)
      }
    }
  }
  try {
    subagentBus.on('change', onBusChange)
    // 闸门接上 SSE 客户端集合：一条连接都没有时，总线连 400ms 的定时器都不排。
    // 光订阅总线是不够的——只要插件活着，`listenerCount` 就恒 > 0，闸门形同虚设。
    setSubagentBusGate(() => streamClients.size > 0)
    probe.bus = 'subscribed'
  } catch (error) {
    probe.bus = `subscribe threw: ${String((error as Error)?.message ?? error).slice(0, 80)}`
  }

  return {
    probe,
    stop(): void {
      if (stopped) return
      stopped = true
      if (toolTimer !== undefined) {
        clearInterval(toolTimer)
        toolTimer = undefined
      }
      try {
        subagentBus.removeListener('change', onBusChange)
      } catch {
        /* 退不掉也不许拖住停机 */
      }
      // 闸门也要收回去：否则停机后它还指着这个实例的 streamClients。
      try {
        resetSubagentBusGate()
      } catch {
        /* ignore */
      }
      try {
        unregister?.()
      } catch {
        /* 注销失败不许拖住停机 */
      }
    },
  }
}
