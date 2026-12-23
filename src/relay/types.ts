/** relay 域共享类型：配置、系统代理快照、状态视图。 */

export interface RelayConfig {
  enabled: boolean
  /** 应用白名单：进程名（如 codex.exe / node.exe / msedge.exe），支持 *。 */
  apps: string[]
  /** 域名白名单：精确/后缀（google.com 含子域）或通配（*.google.com），支持 *。 */
  domains: string[]
}

export interface RelaySystemProxySnapshot {
  AutoConfigURL?: string
  ProxyEnable?: number
  ProxyServer?: string
  ProxyOverride?: string
}

export interface RelayUpstreamView {
  ready: boolean
  host: string
  port: number
  keyFile: string
  error?: string
}

export interface RelayStatus {
  ok: true
  enabled: boolean
  running: boolean
  proxyPort: number
  proxyUrl: string
  pacUrl: string
  apps: string[]
  domains: string[]
  upstream: RelayUpstreamView
  systemProxy: {
    supported: boolean
    applied: boolean
    error?: string
  }
  note?: string
}

export type RelayLogger = (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
