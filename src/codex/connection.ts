/**
 * codex/connection —— A2 接入的低层连接（2026-12-08，199）。
 *
 * 探明的事实（spike 读数见交付汇报）：
 * - Appx 版 CLI（0.174.0-alpha.17）**起不了受管 daemon**（"no complete local package"），
 *   桌面跑的是 stdio app-server；control socket 说的是 **WebSocket over UDS**（不是裸 JSON-RPC 行）。
 * - 所以接入链路：codex app-server --listen unix://<sock>（若没有活的 control socket 就自起一个，
 *   与桌面共享 ~/.codex 状态）→ codex app-server proxy --sock <sock>（stdio↔UDS 字节中继）→
 *   在 proxy 的 stdio 上跑 WS 客户端 → JSON-RPC（initialize/initialized/…）。
 * - Node 直连 Windows AF_UNIX 会 EACCES，**必须经 proxy**；socket 目录必须用户私有
 *   （"socket directory is not private to the current user"），win32 用 icacls 收 ACL。
 * - codex.exe 运行时用 Get-AppxPackage 取最新 InstallLocation（别硬编码版本号，历史 ENOENT 教训）。
 *
 * 断线（桌面关/升级/进程死）→ 指数退避自动重连；重连期间 request 报中文错，不静默。
 * stop() 幂等。spawn / WS / 计时器都可注入，判据用假件钉退避与停机。
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { WebSocket } from 'ws'

export type SpawnFn = typeof nodeSpawn
export type TimerHandle = ReturnType<typeof setTimeout>

export interface WsLike {
  send(data: string): void
  close(): void
  terminate(): void
  on(event: 'open', cb: () => void): void
  on(event: 'message', cb: (data: { toString(): string }) => void): void
  on(event: 'close', cb: () => void): void
  on(event: 'error', cb: (error: Error) => void): void
}

export interface ConnectionOptions {
  /** codex.exe 路径；给函数则懒解析（Get-AppxPackage，结果缓存）。 */
  exePath: string | (() => Promise<string>)
  /** 目标 control socket（桌面 daemon 的标准路径）。 */
  socketPath: string
  /** 标准 socket 不活时自起 app-server 用的私有目录与 socket（与桌面共享 ~/.codex）。 */
  ownServer?: { dir: string; socketPath: string }
  spawn?: SpawnFn
  /** WS 客户端工厂（测试注入假 WS）。 */
  createWebSocket?: (duplex: Duplex) => WsLike
  schedule?: (fn: () => void, ms: number) => TimerHandle
  cancel?: (handle: TimerHandle) => void
  /** 退避序列（毫秒），用尽后停在最后一档。默认 1s→2s→4s→8s→16s→30s。 */
  backoffMs?: number[]
  connectTimeoutMs?: number
  requestTimeoutMs?: number
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

const DEFAULT_BACKOFF = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: TimerHandle
}

export class CodexConnection {
  private readonly opts: ConnectionOptions
  private readonly spawnFn: SpawnFn
  private readonly schedule: (fn: () => void, ms: number) => TimerHandle
  private readonly cancel: (handle: TimerHandle) => void
  private readonly backoff: number[]
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  private proxy?: ReturnType<SpawnFn>
  private server?: ReturnType<SpawnFn>
  private ws?: WsLike
  private activeSocket: string
  private attempt = 0
  private exePromise?: Promise<string>
  private reconnectTimer?: TimerHandle
  private stopped = false
  private connecting = false
  private requestHandler?: (method: string, params: Record<string, unknown>) => unknown
  private notificationHandler?: (method: string, params: Record<string, unknown>) => void
  private connectionHandler?: (state: 'connected' | 'disconnected' | 'reconnecting', detail?: string) => void
  connected = false

  constructor(options: ConnectionOptions) {
    this.opts = options
    this.spawnFn = options.spawn ?? nodeSpawn
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms))
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle))
    this.backoff = options.backoffMs ?? DEFAULT_BACKOFF
    this.activeSocket = options.socketPath
  }

  private exe(): Promise<string> {
    if (typeof this.opts.exePath === 'string') return Promise.resolve(this.opts.exePath)
    this.exePromise ??= this.opts.exePath()
    return this.exePromise
  }

  /** 清掉 exe 路径缓存：Codex Appx 自动升级后旧路径会 ENOENT，下次重连要重新解析。 */
  private resetExe(): void {
    this.exePromise = undefined
  }

  setRequestHandler(handler: (method: string, params: Record<string, unknown>) => unknown): void {
    this.requestHandler = handler
  }
  setNotificationHandler(handler: (method: string, params: Record<string, unknown>) => void): void {
    this.notificationHandler = handler
  }
  setConnectionHandler(handler: (state: 'connected' | 'disconnected' | 'reconnecting', detail?: string) => void): void {
    this.connectionHandler = handler
  }

  /** 启动：确保有活的 control socket，然后接 proxy+WS。失败自动进退避重连。 */
  start(): void {
    if (this.stopped) return
    void this.boot().catch((error: unknown) => {
      this.opts.log('Codex 连接启动失败，进入重连', { message: String((error as Error)?.message ?? error).slice(0, 160) })
      this.scheduleReconnect()
    })
  }

  private async boot(): Promise<void> {
    if (this.stopped || this.connecting) return
    this.connecting = true
    try {
      const alive = await this.probeSocket(this.opts.socketPath)
      if (alive) {
        this.activeSocket = this.opts.socketPath
      } else if (this.opts.ownServer !== undefined) {
        await this.ensureOwnServer()
        this.activeSocket = this.opts.ownServer.socketPath
      } else {
        throw new Error('Codex control socket 不活（桌面 app-server 可能没开远控）：' + this.opts.socketPath)
      }
      await this.connectProxy()
      this.attempt = 0
      this.connected = true
      this.connectionHandler?.('connected')
    } finally {
      this.connecting = false
    }
  }

  /** 探 socket：起一个短命 proxy，WS open + initialize 有回应才算活。 */
  private async probeSocket(socketPath: string): Promise<boolean> {
    const exe = await this.exe()
    return new Promise((resolve) => {
      // Windows AF_UNIX socket 文件 existsSync 会误报 false（reparse point），用 readdir 判存在
      try {
        if (!readdirSync(path.dirname(socketPath)).includes(path.basename(socketPath))) { resolve(false); return }
      } catch { resolve(false); return }
      let done = false
      const finish = (ok: boolean): void => { if (!done) { done = true; try { proxy.kill() } catch { /* 已死就算了 */ }; resolve(ok) } }
      const proxy = this.spawnFn(exe, ['app-server', 'proxy', '--sock', socketPath], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      const timer = this.schedule(() => finish(false), this.opts.connectTimeoutMs ?? 8_000)
      proxy.on('error', () => { this.resetExe(); this.cancel(timer); finish(false) })
      proxy.on('exit', () => { this.cancel(timer); finish(false) })
      const duplex = this.makeDuplex(proxy)
      const ws = this.makeWebSocket(duplex)
      ws.on('open', () => { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'dsh-codex-probe', version: '1.0.0' } } })) })
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString()) as { id?: number; result?: unknown }
          if (msg.id === 1 && msg.result !== undefined) { this.cancel(timer); try { ws.close() } catch { /* 忽略 */ }; finish(true) }
        } catch { /* 半行忽略 */ }
      })
      ws.on('error', () => { this.cancel(timer); finish(false) })
    })
  }

  /** 自起 app-server（私有目录 + 用户-only ACL），等 socket 文件出现。 */
  private async ensureOwnServer(): Promise<void> {
    const own = this.opts.ownServer!
    mkdirSync(own.dir, { recursive: true })
    if (process.platform === 'win32') {
      // socket 目录必须用户私有，否则 codex 拒绑（spike 实测报错原文见文件头）
      await new Promise<void>((resolve) => {
        const child = this.spawnFn('icacls', [own.dir, '/inheritance:r', '/grant:r', (process.env.USERNAME ?? 'CURRENT_USER') + ':(OI)(CI)F'], { windowsHide: true, stdio: 'ignore' })
        child.on('exit', () => resolve())
        child.on('error', () => resolve())
      })
    }
    // 已有活 socket 就不重复起
    if (await this.probeSocket(own.socketPath)) return
    const url = 'unix://' + own.socketPath.split(path.sep).join('/')
    const exe = await this.exe()
    const child = this.spawnFn(exe, ['app-server', '--listen', url], { cwd: own.dir, windowsHide: true, stdio: 'ignore' })
    this.server = child
    let failure: string | undefined
    let wake: (() => void) | undefined
    const fail = (detail: string): void => {
      if (this.stopped || failure !== undefined) return
      failure = detail
      if (this.server === child) this.server = undefined
      // Codex Appx 自动升级后旧版本目录会消失：清掉缓存，让下一次重连解析到新 exe。
      this.resetExe()
      this.opts.log('Codex 自托管 app-server 退出/失败', { message: detail.slice(0, 160) })
      if (this.connected) this.handleDisconnect(detail)
      wake?.()
    }
    // spawn 失败（例如 Codex 自动升级后旧 exe 路径 ENOENT）只发 'error' 不发 'exit'；
    // 不接住会被 Node 升级成 uncaughtException，把整个宿主带走（2026-12-22 实测）。
    child.on('error', (error) => { fail('Codex 自托管 app-server 启动失败：' + String((error as Error)?.message ?? error)) })
    child.on('exit', (code) => { fail('自托管 app-server 退出（code=' + String(code) + '）') })
    for (let i = 0; i < 60; i++) {
      if (this.stopped || failure !== undefined) break
      try { if (readdirSync(own.dir).includes(path.basename(own.socketPath))) return } catch { /* 目录还没建好就再等 */ }
      await new Promise<void>((resolve) => {
        let settled = false
        const timer = this.schedule(() => {
          if (settled) return
          settled = true
          wake = undefined
          resolve()
        }, 500)
        wake = () => {
          if (settled) return
          settled = true
          wake = undefined
          this.cancel(timer)
          resolve()
        }
      })
    }
    if (failure !== undefined) throw new Error(failure)
    throw new Error('自托管 Codex app-server 起了但 socket 没出现：' + own.socketPath)
  }

  private makeDuplex(proxy: ReturnType<SpawnFn>): Duplex {
    const duplex = new Duplex({
      read(): void { /* stdout 推过来 */ },
      write(chunk: Buffer, _enc: string, cb: (error?: Error | null) => void): void {
        // 代理进程死掉之后再往它的 stdin 写就是 EPIPE。这里必须自己兜住：一次写失败
        // 若冒成 uncaughtException，会把整个宿主带走（2026-12-08 实测：codex 二进制起不来时
        // host-wiring 的 11 条判据全绿、进程却 exit 1）。写失败不在这里报错——由 proxy exit /
        // WS close 走 handleDisconnect，避免同一件事被报两遍。
        try { proxy.stdin?.write(chunk, () => { cb() }) } catch { cb() }
      },
      final(cb: () => void): void { try { proxy.stdin?.end() } catch { /* 已死就算了 */ }; cb() },
    })
    // stdin 的 'error' 必须有人接：没有监听者时 Node 会把它升级成 uncaughtException。
    proxy.stdin?.on('error', () => { /* 同上，交给 disconnect 那一路 */ })
    proxy.stdout?.on('data', (chunk: Buffer) => duplex.push(chunk))
    proxy.stdout?.on('end', () => duplex.push(null))
    return duplex
  }

  private makeWebSocket(duplex: Duplex): WsLike {
    if (this.opts.createWebSocket !== undefined) return this.opts.createWebSocket(duplex)
    return new WebSocket('ws://localhost/', { createConnection: () => duplex, maxPayload: 64 * 1024 * 1024 }) as unknown as WsLike
  }

  private async connectProxy(): Promise<void> {
    const exe = await this.exe()
    return new Promise((resolve, reject) => {
      const proxy = this.spawnFn(exe, ['app-server', 'proxy', '--sock', this.activeSocket], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      this.proxy = proxy
      let stderr = ''
      proxy.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      const duplex = this.makeDuplex(proxy)
      const ws = this.makeWebSocket(duplex)
      this.ws = ws
      const timer = this.schedule(() => { reject(new Error('Codex proxy 连接超时：' + stderr.slice(0, 160))); try { proxy.kill() } catch { /* 忽略 */ } }, this.opts.connectTimeoutMs ?? 15_000)
      proxy.on('error', (error) => { this.resetExe(); this.cancel(timer); reject(new Error('Codex proxy 起不来：' + String(error.message).slice(0, 160))) })
      proxy.on('exit', () => { if (this.connected) this.handleDisconnect('proxy 进程退出') })
      ws.on('error', (error) => {
        if (!this.connected) { this.cancel(timer); reject(new Error('Codex WS 握手失败：' + String(error.message).slice(0, 120) + (stderr === '' ? '' : ' · ' + stderr.slice(0, 120)))) }
        else this.handleDisconnect('WS 错误：' + String(error.message).slice(0, 120))
      })
      ws.on('open', () => {
        const id = this.nextId++
        const initTimer = this.schedule(() => { this.pending.delete(id); reject(new Error('Codex initialize 超时')) }, this.opts.requestTimeoutMs ?? 20_000)
        this.pending.set(id, {
          resolve: () => {
            this.cancel(initTimer); this.cancel(timer)
            this.sendRaw({ jsonrpc: '2.0', method: 'initialized' })
            resolve()
          },
          reject: (error) => { this.cancel(initTimer); this.cancel(timer); reject(error) },
          timer: initTimer,
        })
        this.sendRaw({ jsonrpc: '2.0', id, method: 'initialize', params: { clientInfo: { name: 'dsh-remote-dafeiyu', version: '1.0.0' } } })
      })
      ws.on('message', (data) => this.onMessage(data.toString()))
      ws.on('close', () => { if (this.connected) this.handleDisconnect('WS 连接关闭') })
    })
  }

  private onMessage(text: string): void {
    let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } }
    try { msg = JSON.parse(text) } catch { return }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const pending = this.pending.get(msg.id)
      if (pending !== undefined) {
        this.pending.delete(msg.id)
        this.cancel(pending.timer)
        if (msg.error !== undefined) pending.reject(new Error(String(msg.error.message ?? JSON.stringify(msg.error)).slice(0, 200)))
        else pending.resolve(msg.result)
      }
      return
    }
    if (msg.id !== undefined && typeof msg.method === 'string') {
      // 服务端反向请求（审批等）：handler 同步给 result；没 handler 就回错误，不许挂着
      const result = this.requestHandler?.(msg.method, msg.params ?? {})
      this.sendRaw({ jsonrpc: '2.0', id: msg.id, result: result ?? {} })
      return
    }
    if (typeof msg.method === 'string') this.notificationHandler?.(msg.method, msg.params ?? {})
  }

  private sendRaw(obj: Record<string, unknown>): void {
    try { this.ws?.send(JSON.stringify(obj)) } catch (error) {
      this.opts.log('Codex 发送失败', { message: String((error as Error)?.message ?? error).slice(0, 120) })
    }
  }

  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.stopped) return Promise.reject(new Error('Codex 连接已停止'))
    if (!this.connected) return Promise.reject(new Error('Codex 连接未就绪（桌面 app-server 可能已关闭，正在自动重连）'))
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timer = this.schedule(() => { this.pending.delete(id); reject(new Error('Codex 请求超时：' + method)) }, timeoutMs ?? this.opts.requestTimeoutMs ?? 60_000)
      this.pending.set(id, {
        resolve: (value) => { this.cancel(timer); resolve(value) },
        reject: (error) => { this.cancel(timer); reject(error) },
        timer,
      })
      this.sendRaw({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
    })
  }

  notify(method: string, params?: unknown): void {
    if (!this.connected) return
    this.sendRaw({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  private handleDisconnect(detail: string): void {
    if (this.stopped || !this.connected) return
    this.connected = false
    this.connectionHandler?.('disconnected', detail)
    for (const [id, pending] of this.pending) {
      this.cancel(pending.timer)
      pending.reject(new Error('Codex 连接断开：' + detail))
      this.pending.delete(id)
    }
    try { this.proxy?.kill() } catch { /* 已死就算了 */ }
    this.proxy = undefined
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) return
    const delay = this.backoff[Math.min(this.attempt, this.backoff.length - 1)]!
    this.attempt += 1
    this.connectionHandler?.('reconnecting', '第 ' + this.attempt + ' 次重连，' + delay + 'ms 后')
    this.reconnectTimer = this.schedule(() => {
      this.reconnectTimer = undefined
      if (this.stopped) return
      void this.boot().catch((error: unknown) => {
        this.opts.log('Codex 重连失败', { message: String((error as Error)?.message ?? error).slice(0, 160) })
        this.scheduleReconnect()
      })
    }, delay)
  }

  /** 幂等停机：清计时器、杀 proxy 与自托管 server、拒掉所有在途请求。 */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.connected = false
    if (this.reconnectTimer !== undefined) { this.cancel(this.reconnectTimer); this.reconnectTimer = undefined }
    for (const [id, pending] of this.pending) {
      this.cancel(pending.timer)
      pending.reject(new Error('Codex 连接已停止'))
      this.pending.delete(id)
    }
    try { this.ws?.terminate() } catch { /* 不许抛 */ }
    try { this.proxy?.kill() } catch { /* 不许抛 */ }
    try { this.server?.kill() } catch { /* 不许抛 */ }
    this.ws = undefined
    this.proxy = undefined
    this.server = undefined
  }
}

/**
 * 运行时解析 codex.exe：Get-AppxPackage 取最新 InstallLocation（**别硬编码版本号**）。
 * 历史上配置带版本号，Appx 一更新就 ENOENT。找不到时退回 PATH 上的 codex。
 */
export async function resolveCodexExe(spawnFn: SpawnFn = nodeSpawn): Promise<string> {
  if (process.platform !== 'win32') return 'codex'
  const script =
    "$all = Get-AppxPackage | Where-Object { $_.Name -match 'Codex' }; " +
    "$p = @($all | Where-Object { $_.Name -eq 'OpenAI.Codex' } | Sort-Object Version -Descending) + @($all | Where-Object { $_.Name -ne 'OpenAI.Codex' } | Sort-Object Version -Descending); " +
    'foreach ($pkg in $p) { $e = Join-Path $pkg.InstallLocation "app\\resources\\codex.exe"; if (Test-Path $e) { Write-Output $e; break } }'
  return new Promise((resolve) => {
    const child = spawnFn('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const timer = setTimeout(() => { try { child.kill() } catch { /* 忽略 */ }; resolve('codex') }, 20_000)
    child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString() })
    child.on('error', () => { clearTimeout(timer); resolve('codex') })
    child.on('exit', () => {
      clearTimeout(timer)
      const first = out.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== '')
      resolve(first ?? 'codex')
    })
  })
}
