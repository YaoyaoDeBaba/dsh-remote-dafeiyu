/**
 * toolbox/start —— 「本对话可用工具」的宿主侧接线（主插件自己的域）。
 *
 * 三块互相隔离：
 * - webServer：两条回环路由（state / toggle），权限照 burn 路由；
 * - agent 生命周期：agent/created + agents.list() 给每个会话挂/换遮罩，
 *   agent/ctx.tools.restrict({ deny }) 隐藏已注册工具，技能用同名影子，
 *   systemPrompt.context 告知模型；状态按会话存，取消即撤销遮罩；
 * - tools/result：只观察最终结果，记「本次用了几次」到内存（不写会话日志）。
 *
 * 工具本体在 dev-kit / vision 兄弟包里，本域只认工具名，不 import 它们。
 */
import { browserRoute } from '../platform/route-auth.js'
import { groupForTool, skillsForDisabledGroups, TOOLBOX_GROUPS, toolsForDisabledGroups } from './catalog.js'
import { toolboxHandlers } from './routes.js'
import { disabledGroupsOf } from './store.js'
import { ToolboxUsage } from './usage.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?(names: string[], callback: (...args: unknown[]) => void): unknown
  on?(name: string, listener: (...args: any[]) => unknown): unknown
  effect?(fn: () => (() => unknown) | void): unknown
}

interface AgentLike {
  id?: unknown
  session?: { header?: { id?: unknown; cwd?: unknown } }
  ctx?: {
    get?: (name: string, optional?: boolean) => unknown
    tools?: unknown
    [key: string]: unknown
  }
}

interface ToolboxBinding {
  agent: AgentLike
  sessionId: string
  toolsDispose?: () => void
  skillDispose: Map<string, () => void>
  promptDispose?: () => void
  promptTried: boolean
}

export interface ToolboxHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export interface ToolboxStartInput {
  dshHome: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

function sessionIdOf(agent: AgentLike | undefined): string {
  if (!agent) return ''
  if (typeof agent.id === 'string' && agent.id !== '') return agent.id
  const id = agent.session?.header?.id
  return typeof id === 'string' ? id : ''
}

function agentService(agent: AgentLike, name: string): unknown {
  const c = agent.ctx
  if (!c) return undefined
  if (typeof c.get === 'function') {
    try {
      return c.get(name)
    } catch {
      /* 换下一代服务名时退回属性读法 */
    }
  }
  try {
    return c[name]
  } catch {
    return undefined
  }
}

function disabledPromptText(disabled: readonly string[]): string {
  if (disabled.length === 0) return ''
  const off = new Set(disabled)
  const labels = TOOLBOX_GROUPS.filter((group) => off.has(group.id)).map((group) => group.label)
  const lines = [
    '用户已在「本对话可用工具」面板关闭了以下工具组：' +
      labels.join('、') +
      '。用户重新勾选前，不要调用这些组里的工具或技能；确需使用时先请用户打开。',
  ]
  if (off.has('blender-bob')) {
    lines.push(
      '「3D建模（Blender/Bob）」已关闭：不要主动调用 Blender 或 Bob（bob.cmd / WSL bob）命令，除非用户明确要求。',
    )
  }
  return lines.join('\n')
}

export function startToolbox(ctx: LooseContext, input: ToolboxStartInput): ToolboxHandle {
  const probe: Record<string, string> = {}
  const dshHome = input.dshHome
  const log = input.log
  const usage = new ToolboxUsage()
  const disposers: Array<() => void> = []
  const bindings = new Map<string, ToolboxBinding>()
  const queues = new Map<string, Promise<void>>()
  let stopped = false

  const disposeBinding = (binding: ToolboxBinding): void => {
    if (binding.toolsDispose) {
      try {
        binding.toolsDispose()
      } catch {
        /* 已卸载 */
      }
      binding.toolsDispose = undefined
    }
    for (const [, dispose] of binding.skillDispose) {
      try {
        dispose()
      } catch {
        /* 已卸载 */
      }
    }
    binding.skillDispose.clear()
    if (binding.promptDispose) {
      try {
        binding.promptDispose()
      } catch {
        /* 已卸载 */
      }
      binding.promptDispose = undefined
    }
  }

  const syncAgent = async (agent: AgentLike): Promise<void> => {
    if (stopped) return
    const sid = sessionIdOf(agent)
    if (sid === '') return
    let binding = bindings.get(sid)
    if (binding === undefined || binding.agent !== agent) {
      if (binding !== undefined) disposeBinding(binding)
      binding = { agent, sessionId: sid, skillDispose: new Map(), promptTried: false }
      bindings.set(sid, binding)
    }
    const disabled = disabledGroupsOf(dshHome, sid)

    // 1) 给该 agent 挂一段动态提示（只在有组被关时返回正文，始终读最新存储）
    if (!binding.promptTried) {
      binding.promptTried = true
      const sp = agentService(agent, 'systemPrompt') as
        { context?: (def: Record<string, unknown>) => unknown } | undefined
      if (sp && typeof sp.context === 'function') {
        try {
          const dispose = sp.context({
            name: 'toolbox:disabled-groups',
            order: 950,
            text: () => disabledPromptText(disabledGroupsOf(dshHome, sid)),
          })
          if (typeof dispose === 'function') binding.promptDispose = dispose as () => void
          probe.prompt = 'ok'
        } catch (error) {
          probe.prompt = 'threw: ' + String((error as Error)?.message ?? error).slice(0, 100)
        }
      } else {
        probe.prompt = 'no scoped systemPrompt'
      }
    }

    // 2) 已注册工具：先撤旧遮罩，再按当前关闭组重新挂（deny 未知名字也接受）
    if (binding.toolsDispose) {
      try {
        binding.toolsDispose()
      } catch {
        /* 已卸载 */
      }
      binding.toolsDispose = undefined
    }
    const deny = toolsForDisabledGroups(disabled)
    if (deny.length > 0) {
      const scopedTools = agentService(agent, 'tools') as
        { restrict?: (filter: { deny: string[] }) => unknown } | undefined
      if (scopedTools && typeof scopedTools.restrict === 'function') {
        try {
          const dispose = scopedTools.restrict({ deny })
          binding.toolsDispose = typeof dispose === 'function' ? (dispose as () => void) : () => {}
          probe.restrict = 'ok:' + deny.length
        } catch (error) {
          probe.restrict = 'threw: ' + String((error as Error)?.message ?? error).slice(0, 100)
        }
      } else {
        probe.restrict = 'no scoped tools'
      }
    }

    // 3) 技能：关闭的组把同名技能挂成 modelInvocable:false 的影子，重新勾选时撤销
    const wantSkills = skillsForDisabledGroups(disabled)
    for (const [name, dispose] of [...binding.skillDispose]) {
      if (wantSkills.includes(name)) continue
      try {
        dispose()
      } catch {
        /* 已卸载 */
      }
      binding.skillDispose.delete(name)
    }
    if (wantSkills.length > 0) {
      const scopedSkills = agentService(agent, 'skills') as
        { register?: (definition: Record<string, unknown>) => unknown } | undefined
      const globalSkills = ctx.get?.('skills', true) as
        { get?: (name: string, options?: Record<string, unknown>) => unknown } | undefined
      for (const name of wantSkills) {
        if (binding.skillDispose.has(name)) continue
        if (
          !scopedSkills ||
          typeof scopedSkills.register !== 'function' ||
          !globalSkills ||
          typeof globalSkills.get !== 'function'
        )
          continue
        try {
          const cwd = typeof agent.session?.header?.cwd === 'string' ? agent.session.header.cwd : undefined
          const original = await globalSkills.get(name, { ...(cwd === undefined ? {} : { cwd }), scope: agent })
          if (original === null || typeof original !== 'object') continue
          const orig = original as Record<string, unknown>
          if (typeof orig.name !== 'string' || typeof orig.description !== 'string' || typeof orig.content !== 'string')
            continue
          const shadow: Record<string, unknown> = {
            name: orig.name,
            description: orig.description,
            content: orig.content,
            source: typeof orig.source === 'string' ? orig.source : 'custom',
            provider: typeof orig.provider === 'string' ? orig.provider : 'toolbox',
            ...(orig.resourceBase === undefined ? {} : { resourceBase: orig.resourceBase }),
            ...(typeof orig.path === 'string' ? { path: orig.path } : {}),
            invocation: { modelInvocable: false, userInvocable: true },
          }
          const dispose = scopedSkills.register(shadow)
          binding.skillDispose.set(name, typeof dispose === 'function' ? (dispose as () => void) : () => {})
          probe.skills = 'ok:' + binding.skillDispose.size
        } catch (error) {
          // 同名影子已存在（例如通用能力面板也关了同一技能）：视作已遮住，避免每次同步重试
          binding.skillDispose.set(name, () => {})
          probe.skills = 'skip:' + String((error as Error)?.message ?? error).slice(0, 80)
        }
      }
    }
  }

  const enqueueSync = (agent: AgentLike): Promise<void> => {
    const sid = sessionIdOf(agent)
    if (sid === '') return Promise.resolve()
    const prev = queues.get(sid) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(() => syncAgent(agent))
    queues.set(sid, next)
    return next
  }

  const syncBySession = (sid: string): Promise<void> | undefined => {
    try {
      const agents = ctx.get?.('agents', true) as { get?: (id: string) => unknown } | undefined
      const agent = agents?.get?.(sid) as AgentLike | undefined
      if (!agent) return undefined
      return enqueueSync(agent)
    } catch {
      return undefined
    }
  }

  /* ── 1. 路由 ───────────────────────────────────────── */
  let routesReady = false
  const wireRoutes = (scope: unknown): boolean => {
    if (routesReady || stopped) return true
    const rec = (scope !== null && typeof scope === 'object' ? scope : {}) as Record<string, unknown>
    let web = (rec.webServer ?? undefined) as { register?: (route: unknown) => unknown } | undefined
    if (!web && typeof rec.get === 'function') {
      try {
        web = rec.get('webServer', true) as { register?: (route: unknown) => unknown } | undefined
      } catch {
        web = undefined
      }
    }
    if (!web) web = rec as unknown as { register?: (route: unknown) => unknown }
    if (!web || typeof web.register !== 'function') {
      probe.routes = 'webServer 没有 register()'
      return false
    }
    try {
      const handlers = toolboxHandlers({
        dshHome,
        usage,
        onChange: (sid) => syncBySession(sid),
      })
      for (const route of handlers) {
        const dispose = web.register(
          browserRoute({
            kind: 'exact',
            path: route.path,
            handler: route.handler as (request: unknown, response: unknown) => unknown,
          }),
        )
        if (typeof dispose === 'function') disposers.push(dispose as () => void)
      }
      routesReady = true
      probe.routes = 'ok:' + handlers.length
      return true
    } catch (error) {
      probe.routes = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 100)
      return false
    }
  }

  try {
    const direct = ctx.get?.('webServer', true)
    if (direct && wireRoutes({ webServer: direct })) {
      /* 已挂上 */
    } else if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (...args: unknown[]) => {
        for (const candidate of [...args, ctx]) {
          if (wireRoutes(candidate)) return
        }
      })
    }
  } catch (error) {
    probe.routes = 'wire threw: ' + String((error as Error)?.message ?? error).slice(0, 100)
    log('工具面板路由没挂上（入口不出现，其它功能不受影响）', { message: probe.routes })
  }

  /* ── 2. agent 事件 ─────────────────────────────────── */
  const on = (name: string, listener: (...args: any[]) => unknown): void => {
    if (typeof ctx.on !== 'function') return
    try {
      const dispose = ctx.on(name, listener)
      if (typeof dispose === 'function') disposers.push(dispose as () => void)
    } catch (error) {
      probe.events = name + ' subscribe threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
    }
  }
  on('agent/created', (payload: unknown) => {
    const agent = (
      payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>).agent : undefined
    ) as AgentLike | undefined
    if (!agent) return undefined
    try {
      return enqueueSync(agent).catch((error: unknown) => {
        probe.sync = 'sync threw: ' + String((error as Error)?.message ?? error).slice(0, 100)
      })
    } catch (error) {
      probe.sync = 'sync threw: ' + String((error as Error)?.message ?? error).slice(0, 100)
      return undefined
    }
  })
  on('agent/disposed', (payload: unknown) => {
    const agent = (
      payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>).agent : undefined
    ) as AgentLike | undefined
    const sid = sessionIdOf(agent)
    if (sid === '') return undefined
    const binding = bindings.get(sid)
    if (binding !== undefined && (agent === undefined || binding.agent === agent)) {
      disposeBinding(binding)
      bindings.delete(sid)
      queues.delete(sid)
    }
    return undefined
  })
  on('tools/result', (exec: unknown) => {
    const ex = (exec !== null && typeof exec === 'object' ? exec : {}) as Record<string, unknown>
    const name = typeof ex.name === 'string' ? ex.name : ''
    // 只统计真实定义到的调用：被遮罩/未知工具在 dispatch 前就失败，definition 缺失
    if (ex.definition === undefined) return undefined
    const group = groupForTool(name)
    if (!group) return undefined
    const sid = sessionIdOf(ex.agent as AgentLike | undefined)
    if (sid === '') return undefined
    usage.record(sid, group.id)
    return undefined
  })
  if (probe.events === undefined && typeof ctx.on === 'function') probe.events = 'ok'

  /* ── 3. 补挂已有 agent（插件热加载时） + 监听 tools/change 之外的兜底 ── */
  try {
    const agents = ctx.get?.('agents', true) as { list?: () => unknown } | undefined
    if (agents && typeof agents.list === 'function') {
      const live = agents.list()
      if (Array.isArray(live)) {
        for (const agent of live) {
          if (agent && typeof agent === 'object') void enqueueSync(agent as AgentLike).catch(() => undefined)
        }
        probe.agents = 'synced:' + live.length
      }
    } else {
      probe.agents = 'no agents service yet'
    }
  } catch (error) {
    probe.agents = 'list threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
  }
  void log

  return {
    probe,
    stop(): void {
      if (stopped) return
      stopped = true
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* 停机动作不许拖住停机 */
        }
      }
      disposers.length = 0
      for (const [, binding] of bindings) disposeBinding(binding)
      bindings.clear()
      queues.clear()
      usage.clear()
    },
  }
}
