import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRelayProxy, type RelayProxy } from './proxy.js'
import { normalizeList, loadRelayConfig, saveRelayConfig } from './store.js'
import { createWindowsSystemProxy, type SystemProxyController } from './system-proxy.js'
import type { RelayConfig, RelayLogger, RelayStatus, RelaySystemProxySnapshot } from './types.js'
import { createSshUpstream, type RelayUpstream } from './upstream.js'

export interface RelayPatch {
  enabled?: boolean
  apps?: unknown
  domains?: unknown
}

export interface RelayService {
  start(): Promise<void>
  stop(): Promise<void>
  getStatus(): Promise<RelayStatus>
  updateConfig(patch: RelayPatch): Promise<RelayStatus>
  toggle(enabled?: boolean): Promise<RelayStatus>
}

export interface RelayServiceDeps {
  dshHome: string
  log?: RelayLogger
  proxyPort?: number
  upstreamPort?: number
  upstreamHost?: string
  systemProxy?: SystemProxyController
  upstream?: RelayUpstream
  lookupProcess?: (clientPort: number) => Promise<string>
}

interface ProxyBackup {
  previous: RelaySystemProxySnapshot
  pacBase: string
}

export function createRelayService(deps: RelayServiceDeps): RelayService {
  const dshHome = deps.dshHome
  const log: RelayLogger = deps.log ?? (() => undefined)
  const proxyPort = deps.proxyPort ?? 17891
  const upstreamPort = deps.upstreamPort ?? 17890
  const system = deps.systemProxy ?? createWindowsSystemProxy()
  const upstream = deps.upstream ?? createSshUpstream({ port: upstreamPort, log })
  const backupFile = path.join(dshHome, 'storages', 'dsh-remote-dafeiyu', 'relay-system-proxy.json')

  let config: RelayConfig = loadRelayConfig(dshHome)
  let proxy: RelayProxy | undefined
  let systemApplied = false
  let systemError = ''
  let lastError = ''
  let upstreamReady = false
  let queue: Promise<unknown> = Promise.resolve()

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn)
    queue = next.catch(() => undefined)
    return next
  }

  const readBackup = (): ProxyBackup | undefined => {
    try {
      const raw = JSON.parse(readFileSync(backupFile, 'utf8')) as Partial<ProxyBackup>
      if (raw.previous && typeof raw.pacBase === 'string') return { previous: raw.previous, pacBase: raw.pacBase }
    } catch {
      /* no backup */
    }
    return undefined
  }

  const writeBackup = (backup: ProxyBackup): void => {
    mkdirSync(path.dirname(backupFile), { recursive: true })
    writeFileSync(backupFile, JSON.stringify(backup, null, 2) + '\n', 'utf8')
  }

  const clearBackup = (): void => {
    try {
      if (existsSync(backupFile)) unlinkSync(backupFile)
    } catch {
      /* ignore */
    }
  }

  const applySystemProxy = async (port: number): Promise<void> => {
    systemError = ''
    if (!system.supported()) {
      systemApplied = false
      systemError = '当前系统不是 Windows，未修改系统代理；可手动把应用代理指向 http://127.0.0.1:' + String(port)
      return
    }
    try {
      const pacBase = 'http://127.0.0.1:' + String(port) + '/proxy.pac'
      const existing = readBackup()
      if (!existing || existing.pacBase !== pacBase) {
        const previous = await system.read()
        writeBackup({ previous, pacBase })
      }
      await system.applyPac(pacBase + '?v=' + String(Date.now()))
      systemApplied = true
    } catch (error) {
      systemApplied = false
      systemError = '系统代理设置失败：' + String(error instanceof Error ? error.message : error)
      log('中转工具系统代理设置失败', { error: systemError })
    }
  }

  const cleanupSystemProxy = async (): Promise<void> => {
    const backup = readBackup()
    if (!backup) {
      systemApplied = false
      return
    }
    if (system.supported()) {
      try {
        const current = await system.read()
        const cur = String(current.AutoConfigURL ?? '')
        if (cur === '' || cur.startsWith(backup.pacBase)) await system.restore(backup.previous)
      } catch (error) {
        log('中转工具恢复系统代理失败', { error: String(error instanceof Error ? error.message : error) })
      }
    }
    clearBackup()
    systemApplied = false
  }

  const applyEnabled = async (): Promise<void> => {
    lastError = ''
    if (!proxy) {
      const candidate = createRelayProxy({
        port: proxyPort,
        upstreamPort,
        upstreamHost: deps.upstreamHost,
        getConfig: () => config,
        lookupProcess: deps.lookupProcess,
      })
      try {
        await candidate.start()
        proxy = candidate
      } catch (error) {
        lastError = '本机代理启动失败：' + String(error instanceof Error ? error.message : error)
        systemApplied = false
        return
      }
    }
    await applySystemProxy(proxy.port)
    const up = await upstream.ensure()
    upstreamReady = up.ready
    if (!up.ready) {
      const msg = up.error ?? 'SSH 上游未就绪'
      if (lastError === '') lastError = 'SSH 上游未就绪：' + msg
    }
  }

  const disableRuntime = async (): Promise<void> => {
    if (proxy) {
      const p = proxy
      proxy = undefined
      try {
        await p.stop()
      } catch {
        /* ignore */
      }
    }
    try {
      upstream.stop()
    } catch {
      /* ignore */
    }
    upstreamReady = false
    await cleanupSystemProxy()
  }

  const getStatus = async (): Promise<RelayStatus> => {
    const running = proxy !== undefined
    const actualPort = proxy?.port ?? proxyPort
    const proxyBase = 'http://127.0.0.1:' + String(actualPort)
    let ready = false
    try {
      ready = await upstream.ready()
    } catch {
      ready = false
    }
    if (ready) upstreamReady = true
    const view = upstream.view()
    const note = lastError !== '' ? lastError : undefined
    return {
      ok: true,
      enabled: config.enabled,
      running,
      proxyPort: actualPort,
      proxyUrl: proxyBase,
      pacUrl: proxyBase + '/proxy.pac',
      apps: [...config.apps],
      domains: [...config.domains],
      upstream: { ...view, ready: ready || upstreamReady },
      systemProxy: {
        supported: system.supported(),
        applied: systemApplied,
        ...(systemError !== '' ? { error: systemError } : {}),
      },
      ...(note !== undefined ? { note } : {}),
    }
  }

  const updateConfig = (patch: RelayPatch): Promise<RelayStatus> =>
    enqueue(async () => {
      const next: RelayConfig = { ...config, apps: [...config.apps], domains: [...config.domains] }
      if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
      if (patch.apps !== undefined) next.apps = normalizeList(patch.apps, 'apps')
      if (patch.domains !== undefined) next.domains = normalizeList(patch.domains, 'domains')
      saveRelayConfig(dshHome, next)
      config = next
      lastError = ''
      if (config.enabled) await applyEnabled()
      else await disableRuntime()
      return getStatus()
    })

  return {
    start(): Promise<void> {
      return enqueue(async () => {
        if (config.enabled) await applyEnabled()
        else await cleanupSystemProxy()
      })
    },
    stop(): Promise<void> {
      return enqueue(async () => {
        await disableRuntime()
      })
    },
    getStatus,
    updateConfig,
    toggle(enabled?: boolean): Promise<RelayStatus> {
      return updateConfig({ enabled: typeof enabled === 'boolean' ? enabled : !config.enabled })
    },
  }
}
