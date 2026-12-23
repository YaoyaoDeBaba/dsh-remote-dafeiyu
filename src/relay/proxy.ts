/**
 * relay/proxy —— 本机 HTTP 代理 + 域名/应用白名单判定 + SSH SOCKS5 上游转发。
 *
 * 判定口径：
 *   - 域名白名单匹配（含子域，支持 *.example.com 与 * 全部）；
 *   - 应用白名单匹配客户端进程名（按本地连接端口反查 PID→进程名，支持 * 全部）；
 *   - 只有「开关开启 && 域名命中 && 应用命中」才经首尔 SOCKS5 上游，其它连接一律直连。
 * 系统 PAC 只会把域名白名单命中的域名指到本代理，因此非白名单域名不会经过这里。
 */
import { execFile } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { promisify } from 'node:util'
import type { RelayConfig } from './types.js'

const execFileAsync = promisify(execFile) as unknown as (
  file: string,
  args: string[],
  options: { windowsHide?: boolean; maxBuffer?: number; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

/** 域名规则：google.com / *.google.com 都匹配自身及任意子域；* 匹配全部。 */
export function matchesDomain(host: string, rules: readonly string[]): boolean {
  const h = normalizeHost(host)
  if (h === '') return false
  for (const raw of rules) {
    let r = raw.trim().toLowerCase().replace(/^\./, '*.').replace(/\.$/, '')
    if (r === '') continue
    if (r === '*') return true
    if (r.startsWith('*.')) r = r.slice(2)
    if (h === r || h.endsWith('.' + r)) return true
  }
  return false
}

/** 应用规则：进程名不区分大小写，带不带 .exe 都认；* 匹配全部。 */
export function matchesApp(processName: string, rules: readonly string[]): boolean {
  const name = processName.trim().toLowerCase().replace(/^.*[\\/]/, '')
  if (name === '') return false
  for (const raw of rules) {
    const r = raw.trim().toLowerCase().replace(/^.*[\\/]/, '')
    if (r === '') continue
    if (r === '*') return true
    const base = r.replace(/\.exe$/, '')
    const pbase = name.replace(/\.exe$/, '')
    if (pbase === base) return true
  }
  return false
}

/** 动态 PAC：仅域名白名单命中时走本机代理，其余 DIRECT。 */
export function buildPac(port: number, domains: readonly string[]): string {
  const rules: string[] = []
  for (const raw of domains) {
    let r = raw.trim().toLowerCase().replace(/^\./, '*.').replace(/\.$/, '')
    if (r === '' || rules.includes(r)) continue
    if (r.startsWith('*.')) r = r.slice(2)
    if (r === '') continue
    rules.push(r)
  }
  const any = domains.some((d) => d.trim() === '*')
  return [
    'function FindProxyForURL(url, host) {',
    '  host = String(host).toLowerCase();',
    '  var proxy = "PROXY 127.0.0.1:' + String(port) + '; DIRECT";',
    any ? '  return proxy;' : '  var rules = ' + JSON.stringify(rules) + ';',
    '  for (var i = 0; i < rules.length; i++) {',
    '    var r = rules[i];',
    '    if (host === r || host.slice(-(r.length + 1)) === "." + r) return proxy;',
    '  }',
    '  return "DIRECT";',
    '}',
    '',
  ].join('\n')
}

function portOf(endpoint: string): number {
  const i = endpoint.lastIndexOf(':')
  if (i < 0) return 0
  const n = Number(endpoint.slice(i + 1))
  return Number.isFinite(n) ? n : 0
}

export function parseNetstatTcpTable(text: string, proxyPort: number): Map<number, number> {
  const map = new Map<number, number>()
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5) continue
    if (parts[0] !== 'TCP') continue
    const localPort = portOf(parts[1] ?? '')
    const foreignPort = portOf(parts[2] ?? '')
    const pid = Number(parts[4])
    if (localPort > 0 && foreignPort === proxyPort && Number.isInteger(pid) && pid > 0) map.set(localPort, pid)
  }
  return map
}

/** Windows：用 netstat 的本地端口→PID 表反查连接所属进程名（短缓存）。 */
export function createProcessLookup(proxyPort: number): (clientPort: number) => Promise<string> {
  let table = new Map<number, number>()
  let lastRefresh = 0
  let pending: Promise<void> | undefined
  const names = new Map<number, string>()
  const refresh = async (force = false): Promise<void> => {
    if (!force && Date.now() - lastRefresh < 400) return
    if (pending) return pending
    pending = (async () => {
      try {
        if (process.platform !== 'win32') return
        const out = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 4000 })
        table = parseNetstatTcpTable(String(out.stdout), proxyPort)
        lastRefresh = Date.now()
      } catch {
        /* 查不到就按不匹配处理（走直连） */
      } finally {
        pending = undefined
      }
    })()
    return pending
  }
  return async (clientPort: number): Promise<string> => {
    if (process.platform !== 'win32') return ''
    await refresh()
    let pid = table.get(clientPort)
    if (pid === undefined) {
      await refresh(true)
      pid = table.get(clientPort)
    }
    if (pid === undefined) return ''
    const cached = names.get(pid)
    if (cached !== undefined) return cached
    let name = ''
    try {
      const out = await execFileAsync('tasklist.exe', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 4000 })
      const m = /^"([^"]+)"/m.exec(String(out.stdout))
      if (m) name = m[1] ?? ''
    } catch {
      name = ''
    }
    names.set(pid, name)
    return name
  }
}

function connectDirect(host: string, port: number, timeoutMs = 15000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('直连超时'))
    }, timeoutMs)
    const onError = (error: Error): void => {
      clearTimeout(timer)
      reject(error)
    }
    socket.once('error', onError)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.removeListener('error', onError)
      resolve(socket)
    })
  })
}

/** 最小 SOCKS5（无认证，域名由代理解析）握手。 */
export function connectViaSocks(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  targetPort: number,
  timeoutMs = 15000,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxyHost, port: proxyPort })
    let buffer = Buffer.alloc(0)
    let phase: 'greeting' | 'request' = 'greeting'
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    }
    const timer = setTimeout(() => fail(new Error('SOCKS 上游连接超时')), timeoutMs)
    const onError = (error: Error): void => fail(error)
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      if (phase === 'greeting') {
        if (buffer.length < 2) return
        if (buffer[0] !== 5 || buffer[1] !== 0) return fail(new Error('SOCKS 上游拒绝无认证握手'))
        buffer = buffer.subarray(2)
        phase = 'request'
        const hostBuf = Buffer.from(targetHost, 'utf8')
        if (hostBuf.length > 255) return fail(new Error('目标域名过长'))
        const portBuf = Buffer.alloc(2)
        portBuf.writeUInt16BE(targetPort)
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hostBuf.length]), hostBuf, portBuf]))
      }
      if (phase === 'request') {
        if (buffer.length < 4) return
        if (buffer[0] !== 5 || buffer[1] !== 0) return fail(new Error('SOCKS 上游连接失败 code=' + String(buffer[1] ?? 0)))
        const atyp = buffer[3]
        let need = 0
        if (atyp === 1) need = 4 + 4 + 2
        else if (atyp === 3) {
          if (buffer.length < 5) return
          need = 4 + 1 + (buffer[4] ?? 0) + 2
        } else if (atyp === 4) need = 4 + 16 + 2
        else return fail(new Error('SOCKS 上游返回未知地址类型'))
        if (buffer.length < need) return
        const rest = buffer.subarray(need)
        settled = true
        clearTimeout(timer)
        socket.removeListener('data', onData)
        socket.removeListener('error', onError)
        if (rest.length > 0) socket.unshift(rest)
        resolve(socket)
      }
    }
    socket.once('connect', () => {
      socket.write(Buffer.from([5, 1, 0]))
    })
    socket.on('data', onData)
    socket.once('error', onError)
  })
}

export interface RelayProxyOptions {
  host?: string
  port?: number
  upstreamHost?: string
  upstreamPort: number
  getConfig: () => RelayConfig
  lookupProcess?: (clientPort: number) => Promise<string>
  log?: (message: string) => void
}

export interface RelayProxy {
  readonly port: number
  start(): Promise<void>
  stop(): Promise<void>
  pac(): string
}

export function createRelayProxy(options: RelayProxyOptions): RelayProxy {
  const host = options.host ?? '127.0.0.1'
  const upstreamHost = options.upstreamHost ?? '127.0.0.1'
  let actualPort = options.port ?? 17891
  let server: http.Server | undefined
  let running = false
  const sockets = new Set<net.Socket>()
  const track = (socket: net.Socket): void => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  }
  const getLookup = (): ((clientPort: number) => Promise<string>) => options.lookupProcess ?? createProcessLookup(actualPort)

  const shouldRelay = async (targetHost: string, clientPort: number): Promise<boolean> => {
    const cfg = options.getConfig()
    if (!cfg.enabled) return false
    if (!matchesDomain(targetHost, cfg.domains)) return false
    if (cfg.apps.length === 0) return false
    let name = ''
    try {
      name = await getLookup()(clientPort)
    } catch {
      name = ''
    }
    return matchesApp(name, cfg.apps)
  }

  const connectTarget = (useUpstream: boolean, targetHost: string, targetPort: number): Promise<net.Socket> =>
    useUpstream
      ? connectViaSocks(upstreamHost, options.upstreamPort, targetHost, targetPort)
      : connectDirect(targetHost, targetPort)

  const handleHttp = async (req: http.IncomingMessage, res: http.ServerResponse, target: URL): Promise<void> => {
    const targetHost = target.hostname
    const targetPort = target.port !== '' ? Number(target.port) : 80
    const clientPort = req.socket.remotePort ?? 0
    const useUpstream = await shouldRelay(targetHost, clientPort)
    const agent = new http.Agent({ keepAlive: false })
    ;(agent as unknown as { createConnection: unknown }).createConnection = (
      _opts: unknown,
      callback: (error: Error | null, socket?: net.Socket) => void,
    ): void => {
      connectTarget(useUpstream, targetHost, targetPort).then(
        (socket) => {
          track(socket)
          callback(null, socket)
        },
        (error: unknown) => callback(error instanceof Error ? error : new Error(String(error))),
      )
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: target.host }
    delete headers['proxy-connection']
    const upstreamReq = http.request(
      {
        host: targetHost,
        port: targetPort,
        method: req.method,
        path: target.pathname + target.search,
        headers,
        agent,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      },
    )
    upstreamReq.on('error', (error: Error) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('relay proxy error: ' + error.message)
    })
    req.on('error', () => upstreamReq.destroy())
    req.pipe(upstreamReq)
  }

  const handleConnect = async (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): Promise<void> => {
    const raw = String(req.url ?? '')
    const colon = raw.lastIndexOf(':')
    if (colon < 0) {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    const targetHost = raw.slice(0, colon).replace(/^\[|\]$/g, '')
    const targetPort = Number(raw.slice(colon + 1)) || 443
    const useUpstream = await shouldRelay(targetHost, clientSocket.remotePort ?? 0).catch(() => false)
    let upstreamSocket: net.Socket
    try {
      upstreamSocket = await connectTarget(useUpstream, targetHost, targetPort)
    } catch {
      try {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      } catch {
        /* ignore */
      }
      return
    }
    track(upstreamSocket)
    const closeBoth = (): void => {
      clientSocket.destroy()
      upstreamSocket.destroy()
    }
    upstreamSocket.on('error', closeBoth)
    clientSocket.on('error', closeBoth)
    clientSocket.on('close', () => upstreamSocket.destroy())
    upstreamSocket.on('close', () => clientSocket.destroy())
    try {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstreamSocket.write(head)
      upstreamSocket.pipe(clientSocket)
      clientSocket.pipe(upstreamSocket)
    } catch {
      closeBoth()
    }
  }

  const pac = (): string => buildPac(actualPort, options.getConfig().domains)

  return {
    get port(): number {
      return actualPort
    },
    pac,
    start(): Promise<void> {
      if (running && server) return Promise.resolve()
      return new Promise((resolve, reject) => {
        const s = http.createServer((req, res) => {
          const rawUrl = String(req.url ?? '')
          if (rawUrl === '/proxy.pac' || rawUrl.startsWith('/proxy.pac?')) {
            const body = pac()
            res.writeHead(200, {
              'content-type': 'application/x-ns-proxy-autoconfig; charset=utf-8',
              'cache-control': 'no-store',
              'content-length': Buffer.byteLength(body),
            })
            res.end(body)
            return
          }
          if (rawUrl === '/healthz') {
            const body = JSON.stringify({ ok: true })
            res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
            res.end(body)
            return
          }
          let target: URL
          try {
            target =
              rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
                ? new URL(rawUrl)
                : new URL('http://' + String(req.headers.host ?? '') + rawUrl)
          } catch {
            res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('bad proxy request')
            return
          }
          if (target.protocol !== 'http:') {
            res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('https requires CONNECT')
            return
          }
          void handleHttp(req, res, target).catch((error: unknown) => {
            if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('relay proxy error: ' + String(error instanceof Error ? error.message : error))
          })
        })
        s.on('connection', track)
        s.on('connect', (req, clientSocket, head) => {
          void handleConnect(req, clientSocket as unknown as net.Socket, head).catch(() => {
            try {
              clientSocket.destroy()
            } catch {
              /* ignore */
            }
          })
        })
        s.on('clientError', (_error, socket) => {
          try {
            socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
          } catch {
            /* ignore */
          }
        })
        s.once('error', reject)
        s.listen(options.port ?? 17891, host, () => {
          server = s
          running = true
          const addr = s.address()
          if (addr !== null && typeof addr === 'object') actualPort = addr.port
          resolve()
        })
      })
    },
    stop(): Promise<void> {
      return new Promise((resolve) => {
        const s = server
        server = undefined
        running = false
        if (!s) {
          resolve()
          return
        }
        for (const socket of sockets) {
          try {
            socket.destroy()
          } catch {
            /* ignore */
          }
        }
        sockets.clear()
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          resolve()
        }
        try {
          s.close(finish)
        } catch {
          finish()
        }
        const timer = setTimeout(finish, 500)
        timer.unref?.()
      })
    },
  }
}
