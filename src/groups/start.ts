/**
 * groups/start —— 拉群的接线（2026-11-19 v2）：软探测 tools 与 webServer。
 *
 * 两块各自独立失败：工具挂不上 = agent 侧没有 group_*；路由挂不上 = 面板打不开。
 * 两个都只写 probe + 一行中文日志，不影响远控主链路。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { createGroups, type Groups } from './service.js'
import { buildGroupTools, type AgentBridge, type CodexBridge } from './tools.js'
import { groupsHandlers, type GroupsRouteDeps } from './routes.js'
import { readGroupsSkillBody } from './skill.js'
import { browserRoute, type WebAuthPolicy } from '../platform/route-auth.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?(names: string[], callback: (scoped: unknown) => void): unknown
}

interface Registerable {
  register(route: {
    kind: 'exact'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => unknown
    auth: WebAuthPolicy
  }): () => void
}

export interface GroupsHandle {
  stop(): void
  readonly probe: Record<string, string>
  readonly service: Groups
}

export interface GroupsStartInput {
  dshHome: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** 把一段文本（可带图，2026-11-25 需求⑥）送进某个会话（插件层 sendPrompt）。 */
  deliver: (
    sessionId: string,
    text: string,
    images?: ReadonlyArray<{ data: string; mimeType: string }>,
  ) => Promise<{ ok: boolean; message?: string }>
  /** 会话标题（名单里显示名字用，可选）。 */
  titleOf?: (sessionId: string) => string | undefined
  /** 投递前异步刷新标题缓存（可选；失败保留旧缓存，见 service.deliverEach）。 */
  refreshTitles?: () => Promise<void>
  /** 外部 codex 成员投递口（合并桶在 codex transport；可选）。 */
  deliverCodex?: (groupId: string, member: import('./service.js').GroupMember, text: string, options?: { mergeWaitMs?: number; retryMax?: number; retryBackoffMs?: number }) => Promise<{ ok: boolean; queued?: boolean; message?: string }>
  /** 外部 codex 成员退群清队列钩子（204；codex 域 clearMember）。 */
  codexMemberRemoved?: (groupId: string, member: import('./service.js').GroupMember) => { dropped?: number } | void
  /** 候选会话（面板拉人用，可选）。 */
  listSessions?: () => Promise<Array<{ id: string; title?: string; updatedAt?: string }>>
  /** 包根目录（读 assets/skills/dafeiyu-groups/SKILL.md）。 */
  packageRoot: string
  /** 群聊纪律是否已挂成常驻 system 段（方案 A）：true 时消息尾巴精简成一行。 */
  sectionReady?: () => boolean
  /** 外部 Codex 成员桥（2026-12-08，199；codex 域没起来时不给）。 */
  codex?: CodexBridge
  /** 三 agent 统一桥（2026-12-10，206；CLI 域没起来时不给 → 不注册 group_agents 等工具/路由回中文错）。 */
  agents?: AgentBridge
}

export function startGroups(ctx: LooseContext, input: GroupsStartInput): GroupsHandle {
  const probe: Record<string, string> = {}
  const skillDir = path.join(input.packageRoot, 'assets', 'skills', 'dafeiyu-groups')
  const groups = createGroups({
    dir: path.join(input.dshHome, 'storages', 'dsh-remote-dafeiyu', 'groups'),
    // 合批窗口 400ms：连发几条只唤醒一次（省唤醒、省 token，也和缓存更友好）
    batchMs: 400,
    deliver: async (sessionId, text) => input.deliver(sessionId, text),
    ...(input.deliverCodex === undefined ? {} : { deliverCodex: input.deliverCodex }),
    ...(input.codexMemberRemoved === undefined ? {} : { codexMemberRemoved: input.codexMemberRemoved }),
    ...(input.titleOf === undefined ? {} : { titleOf: input.titleOf }),
    ...(input.refreshTitles === undefined ? {} : { refreshTitles: input.refreshTitles }),
    ...(input.sectionReady === undefined ? {} : { sectionReady: input.sectionReady }),
    log: input.log,
  })

  let toolsRegistered = false
  let stopped = false
  let toolTimer: ReturnType<typeof setInterval> | undefined
  const disposers: Array<() => void> = []

  const acceptTools = (value: unknown, via: string): boolean => {
    if (toolsRegistered) return true
    if (!value || typeof value !== 'object') return false
    const host = value as { register?: (definition: Record<string, unknown>) => unknown }
    if (typeof host.register !== 'function') {
      probe.tools = 'object without register()'
      return false
    }
    try {
      const definitions = buildGroupTools({
        groups,
        guideBody: () => readGroupsSkillBody(skillDir),
        log: input.log,
        ...(input.codex === undefined ? {} : { codex: input.codex }),
        ...(input.agents === undefined ? {} : { agents: input.agents }),
      })
      for (const definition of definitions) host.register(definition)
      toolsRegistered = true
      probe.tools = via + ':' + definitions.length
      return true
    } catch (error) {
      probe.tools = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
  }

  // tools 是晚到服务：先试一次，再 500ms × 60 拍
  const tryToolsOnce = (via: string): boolean => {
    let value: unknown
    try {
      value = ctx.get?.('tools', true)
    } catch (error) {
      probe.tools = 'get threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
    return acceptTools(value, via)
  }
  tryToolsOnce('via get')
  if (!toolsRegistered) {
    let attempts = 0
    try {
      toolTimer = setInterval(() => {
        attempts += 1
        if (stopped || toolsRegistered) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (tryToolsOnce('via poll')) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (attempts >= 60) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          probe.tools = (probe.tools ?? 'none') + ' (poll gave up after ' + attempts + ')'
          input.log('拉群工具没挂上：等了 30 秒没等到 tools（远控不受影响）')
        }
      }, 500)
    } catch (error) {
      probe.tools = 'poll threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
    }
  }

  // webServer：面板路由（软探测 + inject 等它）
  let web: Registerable | undefined
  let routesOn = false
  const routeDeps: GroupsRouteDeps = {
    groups,
    ...(input.listSessions === undefined ? {} : { listSessions: input.listSessions }),
    ...(input.codex === undefined ? {} : { codex: input.codex }),
    ...(input.agents === undefined ? {} : { agents: input.agents }),
    log: input.log,
  }
  const tryRoutes = (): void => {
    if (routesOn || stopped || !web) return
    routesOn = true
    try {
      for (const route of groupsHandlers(routeDeps)) {
        disposers.push(web.register(browserRoute({ kind: 'exact', path: route.path, handler: route.handler })))
      }
      probe.routes = 'registered'
    } catch (error) {
      probe.routes = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      routesOn = false
      input.log('拉群路由挂不上（远控不受影响）', { message: probe.routes })
    }
  }
  const acceptWeb = (value: unknown, via: string): void => {
    if (!value || typeof value !== 'object') return
    if (typeof (value as Registerable).register !== 'function') {
      probe.webServer = 'object without register()'
      return
    }
    web = value as Registerable
    probe.webServer = via
    tryRoutes()
  }
  try {
    const found = ctx.get?.('webServer', true)
    if (found) acceptWeb(found, 'via get')
    else probe.webServer = 'none'
  } catch (error) {
    probe.webServer = 'get threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
  }
  try {
    ctx.inject?.(['webServer'], ((...args: unknown[]) => {
      /*
       * 回调给的东西**不保证是服务本身**（有的宿主把 ctx 传回来，有的一个参数都不给）。
       * 所以逐个候选试：显式参数 → 参数里的 ctx → 我们自己手里的 ctx。
       * 2026-11-19：漏了这条候选，`webServer` 晚到的场景下群面板一条路由都挂不上。
       */
      try {
        for (const candidate of [...args, ctx]) {
          const fromGet = (candidate as { get?: (name: string, optional: true) => unknown })?.get?.('webServer', true)
          if (fromGet) {
            acceptWeb(fromGet, 'via inject')
            if (routesOn) return
          }
          acceptWeb(candidate, 'via inject')
          if (routesOn) return
        }
      } catch {
        /* inject 回调里的异常不许冒 */
      }
    }) as never)
  } catch {
    /* 没有 inject 就算了：probe 里已经有 webServer 的状态 */
  }

  return {
    probe,
    service: groups,
    stop(): void {
      stopped = true
      try {
        if (toolTimer !== undefined) clearInterval(toolTimer)
      } catch {
        /* 停机不许抛 */
      }
      try {
        groups.stop()
      } catch {
        /* 停机不许抛 */
      }
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          /* 注销不许抛 */
        }
      }
    },
  }
}
