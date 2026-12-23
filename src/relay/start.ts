/** relay/start —— 软探测 webServer 并挂三条回环路由；服务启动恢复上次开关状态。 */
import { browserRoute } from '../platform/route-auth.js'
import { relayHandlers } from './routes.js'
import { createRelayService, type RelayService } from './service.js'
import type { RelayLogger, RelayStatus } from './types.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?: (names: string[], callback: (...args: unknown[]) => void) => unknown
}

export interface RelayStartInput {
  dshHome: string
  log?: RelayLogger
  proxyPort?: number
  upstreamPort?: number
  upstreamHost?: string
  service?: RelayService
}

export interface RelayHandle {
  probe: Record<string, string>
  service: RelayService
  stop(): void
}

export function startRelay(ctx: LooseContext, input: RelayStartInput): RelayHandle {
  const probe: Record<string, string> = {}
  const log: RelayLogger = input.log ?? (() => undefined)
  const service =
    input.service ??
    createRelayService({
      dshHome: input.dshHome,
      log,
      proxyPort: input.proxyPort,
      upstreamPort: input.upstreamPort,
      upstreamHost: input.upstreamHost,
    })
  let stopped = false
  let routesReady = false
  const disposers: Array<() => void> = []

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
      const handlers = relayHandlers({ service })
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
      probe.routes = 'ok:' + String(handlers.length)
      return true
    } catch (error) {
      probe.routes = 'register threw: ' + String(error instanceof Error ? error.message : error).slice(0, 120)
      return false
    }
  }

  try {
    const direct = ctx.get?.('webServer', true)
    if (direct && wireRoutes({ webServer: direct })) {
      /* mounted */
    } else if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (...args: unknown[]) => {
        for (const candidate of [...args, ctx]) {
          if (wireRoutes(candidate)) return
        }
      })
    }
  } catch (error) {
    probe.routes = 'wire threw: ' + String(error instanceof Error ? error.message : error).slice(0, 120)
    log('中转工具路由没挂上（其它功能不受影响）', { message: probe.routes })
  }

  probe.service = 'starting'
  void service
    .start()
    .then(() => {
      probe.service = 'started'
    })
    .catch((error: unknown) => {
      probe.service = 'error: ' + String(error instanceof Error ? error.message : error).slice(0, 120)
      log('中转工具启动失败（开关/设置仍可用）', { message: probe.service })
    })

  return {
    probe,
    service,
    stop(): void {
      if (stopped) return
      stopped = true
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* ignore */
        }
      }
      disposers.length = 0
      void service.stop().catch(() => undefined)
    },
  }
}
