/**
 * burn/start —— 燃烧模式（原闭环模式）的接线（2026-12-16 并入大肥鱼插件）。
 *
 * 两块各自软探测，一块挂了另一块照常：
 * - `webServer`：4 条回环路由（state/toggle/status/runs）；
 * - `systemPrompt`：只有该会话开了燃烧模式时才注入那段「先跑 selfloop」的指令。
 *
 * 并入前这两块住在独立插件 `dsh-closed-loop`（profile 里 file: 依赖）。
 * 停掉那个插件、启用本域，入口就在设置页「燃烧吧肥鱼」栏与聊天框下方的「燃烧模式」。
 */
import { browserRoute } from '../platform/route-auth.js'
import { burnHandlers } from './routes.js'
import { burnInstructionText, burnRunsRoot, BURN_PROMPT_SECTION, defaultSelfloopHome } from './prompt.js'
import { isBurnEnabled } from './store.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?: (names: string[], callback: (...args: unknown[]) => void) => unknown
}

export interface BurnHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export interface BurnStartInput {
  dshHome: string
  /** selfloop 引擎目录；不给就用 DSH_SELFLOOP_HOME 或默认 D:\work\dsh-selfloop。 */
  selfloopHome?: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

/** 会话 id 在 dsh-agent 的组装上下文里：context.agent.session.header.id（与人设插件同一取法）。 */
function sessionIdOf(context: unknown): string {
  const rec = context !== null && typeof context === 'object' ? (context as Record<string, unknown>) : undefined
  const agent = rec && rec.agent !== null && typeof rec.agent === 'object' ? (rec.agent as Record<string, unknown>) : undefined
  const session = agent && agent.session !== null && typeof agent.session === 'object' ? (agent.session as Record<string, unknown>) : undefined
  const header = session && session.header !== null && typeof session.header === 'object' ? (session.header as Record<string, unknown>) : undefined
  const id = header ? header.id : undefined
  return typeof id === 'string' ? id : ''
}

export function startBurn(ctx: LooseContext, input: BurnStartInput): BurnHandle {
  const probe: Record<string, string> = {}
  const dshHome = input.dshHome
  const selfloopHome = input.selfloopHome ?? defaultSelfloopHome()
  let stopped = false
  const disposers: Array<() => void> = []

  const log = input.log

  /* ── 1. 路由 ───────────────────────────────────────── */
  let routesReady = false
  const wireRoutes = (scope: unknown): boolean => {
    if (routesReady || stopped) return true
    const rec = (scope !== null && typeof scope === 'object' ? scope : {}) as Record<string, unknown>
    let web = (rec.webServer ?? undefined) as { register?: (route: unknown) => unknown } | undefined
    if (!web && typeof rec.get === 'function') {
      try { web = rec.get('webServer', true) as { register?: (route: unknown) => unknown } | undefined } catch { web = undefined }
    }
    if (!web) web = rec as unknown as { register?: (route: unknown) => unknown }
    if (!web || typeof web.register !== 'function') {
      probe.routes = 'webServer 没有 register()'
      return false
    }
    try {
      const handlers = burnHandlers({ dshHome, selfloopHome, log })
      for (const route of handlers) {
        const disposer = web.register(
          browserRoute({
            kind: 'exact',
            path: route.path,
            handler: route.handler as (request: unknown, response: unknown) => unknown,
          }),
        )
        if (typeof disposer === 'function') disposers.push(disposer as () => void)
      }
      routesReady = true
      probe.routes = 'ok:' + handlers.length
      return true
    } catch (error) {
      probe.routes = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 120)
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
    probe.routes = 'wire threw: ' + String((error as Error)?.message ?? error).slice(0, 120)
    log('燃烧模式路由没挂上（入口不出现，其它功能不受影响）', { message: probe.routes })
  }

  /* ── 2. 系统提示词段（按会话动态）───────────────────────── */
  let promptReady = false
  const wirePrompt = (scope: unknown): boolean => {
    if (promptReady || stopped) return true
    const rec = (scope !== null && typeof scope === 'object' ? scope : {}) as Record<string, unknown>
    let sp = (rec.systemPrompt ?? undefined) as { section?: (def: Record<string, unknown>) => unknown } | undefined
    if (!sp && typeof rec.get === 'function') {
      try { sp = rec.get('systemPrompt', true) as { section?: (def: Record<string, unknown>) => unknown } | undefined } catch { sp = undefined }
    }
    if (!sp) sp = rec as unknown as { section?: (def: Record<string, unknown>) => unknown }
    if (!sp || typeof sp.section !== 'function') {
      probe.prompt = 'systemPrompt 没有 section()'
      return false
    }
    // 保留 this：sp.section(...) 必须是方法调用（拿 section 函数本身脱离 sp 调用可能丢 this）。
    const target = sp as { section: (def: Record<string, unknown>) => unknown }
    const apply = (): unknown =>
      target.section({
        name: BURN_PROMPT_SECTION,
        // 放在靠后（人设后缀 10200、时钟段 10350 之间）：越靠近请求末尾的指令越不容易被忽略。
        order: 10250,
        interpolate: false,
        text: (context: unknown) => {
          const sid = sessionIdOf(context)
          if (sid === '') return ''
          if (!isBurnEnabled(dshHome, sid)) return ''
          return burnInstructionText(selfloopHome, burnRunsRoot(dshHome))
        },
      })
    try {
      const effect = rec.effect as ((fn: () => unknown, label?: string) => unknown) | undefined
      const disposer = typeof effect === 'function' ? effect(apply, 'dafeiyu: burn prompt') : apply()
      if (typeof disposer === 'function') disposers.push(disposer as () => void)
      promptReady = true
      probe.prompt = 'ok'
      return true
    } catch (error) {
      probe.prompt = 'section threw: ' + String((error as Error)?.message ?? error).slice(0, 120)
      return false
    }
  }

  try {
    const direct = ctx.get?.('systemPrompt', true)
    if (direct && wirePrompt(direct)) {
      /* 已挂上 */
    } else if (typeof ctx.inject === 'function') {
      ctx.inject(['systemPrompt'], (...args: unknown[]) => {
        for (const candidate of [...args, ctx]) {
          if (wirePrompt(candidate)) return
        }
      })
    }
  } catch (error) {
    probe.prompt = 'wire threw: ' + String((error as Error)?.message ?? error).slice(0, 120)
    log('燃烧模式提示词段没挂上（开关照常，但模型不会走进 selfloop）', { message: probe.prompt })
  }

  return {
    probe,
    stop(): void {
      if (stopped) return
      stopped = true
      for (const dispose of disposers) {
        try { dispose() } catch { /* 停机动作不许拖住停机 */ }
      }
      disposers.length = 0
    },
  }
}
