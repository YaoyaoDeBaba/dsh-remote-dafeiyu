/**
 * imagepaste/start —— 宿主侧接线：软探测 webServer，挂一条回环路由。
 *
 * 纪律与识图/转生同款：**不写 inject: 闸门**（挂不上只是少一块功能）、stop() 幂等、
 * 拿不到的服务写进 probe（不静默）。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { IMAGE_PASTE_ROUTE, imagePasteHandler, type ImagePasteDeps } from './routes.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
  inject?(names: string[], callback: (scoped: unknown) => void): unknown
}

interface Registerable {
  register(route: {
    kind: 'exact'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => unknown
  }): () => void
}

export interface ImagePasteHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export function startImagePaste(
  ctx: LooseContext,
  input: ImagePasteDeps,
): ImagePasteHandle {
  const probe: Record<string, string> = {}
  let web: Registerable | undefined
  let unregister: (() => void) | undefined
  let started = false
  let stopped = false

  const tryStart = (): void => {
    if (started || stopped || !web) return
    started = true
    try {
      unregister = web.register({ kind: 'exact', path: IMAGE_PASTE_ROUTE, handler: imagePasteHandler(input) })
      probe.routes = 'registered'
      input.log('桌面贴图路由已挂上', { route: IMAGE_PASTE_ROUTE })
    } catch (error) {
      probe.routes = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      started = false
      input.log('桌面贴图路由注册失败（其它功能不受影响）', {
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

  try {
    const found = ctx.get?.('webServer', true)
    if (found) acceptWeb(found, 'get')
    else probe.webServer = 'none'
  } catch (error) {
    probe.webServer = 'get threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
  }

  try {
    ctx.inject?.(['webServer'], ((...args: unknown[]) => {
      for (const candidate of [args[0], ...args, ctx]) {
        if (acceptWeb(pickFrom(candidate), 'via inject')) return
      }
      probe.webServer = (probe.webServer ?? 'none') + ' (inject fired, empty)'
    }) as never)
  } catch (error) {
    probe['injectThrew:webServer'] = String((error as Error)?.message ?? error).slice(0, 160)
  }

  return {
    stop(): void {
      if (stopped) return
      stopped = true
      try {
        unregister?.()
      } catch {
        /* 宿主可能已经先一步拆了 */
      }
      unregister = undefined
    },
    probe,
  }
}
