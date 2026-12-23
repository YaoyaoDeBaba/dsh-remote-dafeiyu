/** relay/upstream —— 与首尔服务器建立本地 SSH SOCKS5 隧道（127.0.0.1:17890）。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { RelayLogger, RelayUpstreamView } from './types.js'

export interface RelayUpstream {
  ensure(): Promise<{ ready: boolean; error?: string }>
  ready(): Promise<boolean>
  stop(): void
  view(): RelayUpstreamView
}

export interface SshUpstreamOptions {
  port?: number
  host?: string
  user?: string
  keyPath?: string
  sshPath?: string
  log?: RelayLogger
}

function probePort(port: number, timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve(false)
    }, timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function createSshUpstream(options: SshUpstreamOptions = {}): RelayUpstream {
  const port = options.port ?? 17890
  const host = options.host ?? '43.155.215.3'
  const user = options.user ?? 'ubuntu'
  const keyPath = options.keyPath ?? path.join(os.homedir(), '.ssh', 'dsh_seoul')
  const defaultSsh = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
  const sshPath = options.sshPath ?? (existsSync(defaultSsh) ? defaultSsh : 'ssh')
  let child: ChildProcess | undefined
  let starting: Promise<{ ready: boolean; error?: string }> | undefined
  let lastError = ''

  const ensure = async (): Promise<{ ready: boolean; error?: string }> => {
    if (await probePort(port)) {
      lastError = ''
      return { ready: true }
    }
    if (starting) return starting
    if (!existsSync(keyPath)) {
      lastError = '缺少 SSH 私钥：' + keyPath
      return { ready: false, error: lastError }
    }
    starting = (async () => {
      if (!child || child.exitCode !== null) {
        try {
          const c = spawn(
            sshPath,
            [
              '-i', keyPath, '-N', '-D', '127.0.0.1:' + String(port),
              '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
              '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
              '-o', 'StrictHostKeyChecking=accept-new',
              user + '@' + host,
            ],
            { windowsHide: true, stdio: 'ignore' },
          )
          child = c
          c.once('error', (error) => {
            lastError = 'SSH 启动失败：' + error.message
            if (child === c) child = undefined
          })
          c.once('exit', () => {
            if (child === c) child = undefined
          })
        } catch (error) {
          lastError = 'SSH 启动失败：' + String(error instanceof Error ? error.message : error)
          return { ready: false, error: lastError }
        }
      }
      for (let i = 0; i < 50; i += 1) {
        if (await probePort(port)) {
          lastError = ''
          return { ready: true }
        }
        await wait(200)
      }
      if (child) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        child = undefined
      }
      if (lastError === '') lastError = 'SSH SOCKS 上游未在 10 秒内监听 127.0.0.1:' + String(port)
      return { ready: false, error: lastError }
    })().finally(() => {
      starting = undefined
    })
    return starting
  }

  return {
    ensure,
    ready: () => probePort(port),
    stop(): void {
      if (child) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        child = undefined
      }
    },
    view(): RelayUpstreamView {
      return { ready: false, host, port, keyFile: keyPath, ...(lastError ? { error: lastError } : {}) }
    },
  }
}
