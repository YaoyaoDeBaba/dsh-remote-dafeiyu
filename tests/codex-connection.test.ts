/**
 * codex-connection.test —— 断线重连退避 + stop 幂等 + 中文错（2026-12-08，199）。
 *
 * 钉的是：连不上时按 1s→2s→4s→8s→16s→30s 退避（用尽停在最后一档）；
 * 未连接时 request 报中文错不静默；stop() 连调两次不抛、清干净。
 * 假 spawn / 假 WS / 假时钟：probeSocket 走「socket 不存在」失败路径，不起真进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CodexConnection, resolveCodexExe } from '../src/codex/connection.js'
import type { SpawnFn } from '../src/codex/connection.js'

function fakeSchedule() {
  let seq = 0
  const calls: Array<{ id: number; ms: number; fn: () => void; cancelled: boolean }> = []
  return {
    calls,
    schedule: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = ++seq
      calls.push({ id, ms, fn, cancelled: false })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    cancel: (h: ReturnType<typeof setTimeout>): void => {
      const c = calls.find((x) => x.id === (h as unknown as number))
      if (c) c.cancelled = true
    },
    /** 手动触发最后一个未取消的定时器（驱动重连）。 */
    fireLast: (): void => {
      const live = calls.filter((c) => !c.cancelled)
      const last = live[live.length - 1]
      if (last) { last.cancelled = true; last.fn() }
    },
  }
}

const stubSpawn: SpawnFn = (() => {
  const child = {
    stdin: { write: (_c: unknown, cb?: (e?: Error | null) => void) => { cb?.(); return true }, end: () => {} },
    stdout: { on: () => {} },
    stderr: { on: () => {} },
    on: () => child,
    kill: () => {},
  }
  return () => child
}) as unknown as SpawnFn

function makeConn(over: { backoffMs?: number[] } = {}) {
  const fs = fakeSchedule()
  const conn = new CodexConnection({
    exePath: 'codex',
    // 不存在的目录 → probeSocket 直接 false（readdirSync 抛 → catch → false）
    socketPath: 'Z:/definitely-not-here-' + Math.random().toString(36).slice(2) + '/app.sock',
    spawn: stubSpawn,
    schedule: fs.schedule,
    cancel: fs.cancel,
    backoffMs: over.backoffMs ?? [1_000, 2_000, 4_000, 8_000, 16_000, 30_000],
    log: () => {},
  })
  return { conn, fs }
}

test('断线重连：退避序列 1s→2s→4s→8s→16s→30s，用尽停在最后一档', async () => {
  const { conn, fs } = makeConn()
  conn.start()
  await new Promise((r) => setTimeout(r, 10))
  // 每次 fireLast 驱动一轮重连（都失败），收集退避 ms
  const delays: number[] = []
  for (let i = 0; i < 8; i++) {
    const live = fs.calls.filter((c) => !c.cancelled)
    const last = live[live.length - 1]
    if (last === undefined) break
    delays.push(last.ms)
    fs.fireLast()
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.deepEqual(delays.slice(0, 7), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000], '退避要按序列且封顶 30s：' + JSON.stringify(delays))
  conn.stop()
})

test('未连接时 request 报中文错，不静默', async () => {
  const { conn } = makeConn()
  await assert.rejects(() => conn.request('thread/list', {}), /Codex 连接未就绪|重连/)
  conn.stop()
})

test('stop 幂等：连调两次不抛，停机后 request 报「已停止」', async () => {
  const { conn } = makeConn()
  conn.start()
  await new Promise((r) => setTimeout(r, 5))
  conn.stop()
  conn.stop()
  await assert.rejects(() => conn.request('thread/list', {}), /已停止/)
})

test('自定义退避序列被尊重（可配）', async () => {
  const { conn, fs } = makeConn({ backoffMs: [50, 100] })
  conn.start()
  await new Promise((r) => setTimeout(r, 10))
  const delays: number[] = []
  for (let i = 0; i < 3; i++) {
    const live = fs.calls.filter((c) => !c.cancelled)
    const last = live[live.length - 1]
    if (last === undefined) break
    delays.push(last.ms)
    fs.fireLast()
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.deepEqual(delays, [50, 100, 100])
  conn.stop()
})

test('自托管 app-server spawn 失败不崩宿主：ENOENT 走重连并刷新旧 exe 路径', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-codex-spawn-'))
  const fs = fakeSchedule()
  const spawned: string[] = []
  let exeResolves = 0
  const spawn = ((cmd: string, args: string[]) => {
    const child = new EventEmitter() as any
    child.stdin = { write: (_c: unknown, cb?: (e?: Error | null) => void) => { cb?.(); return true }, end: () => {} }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    if (cmd === 'icacls') { queueMicrotask(() => child.emit('exit', 0, null)); return child }
    if (Array.isArray(args) && args[0] === 'app-server' && args[1] === '--listen') {
      spawned.push(cmd)
      queueMicrotask(() => {
        const err = Object.assign(new Error('spawn ' + cmd + ' ENOENT'), { code: 'ENOENT', errno: -4058, syscall: 'spawn ' + cmd, path: cmd })
        child.emit('error', err)
      })
      return child
    }
    queueMicrotask(() => child.emit('exit', 0, null))
    return child
  }) as unknown as SpawnFn
  const conn = new CodexConnection({
    exePath: async () => {
      exeResolves += 1
      return exeResolves === 1 ? 'C:/WindowsApps/OpenAI.Codex_old/codex.exe' : 'C:/WindowsApps/OpenAI.Codex_new/codex.exe'
    },
    socketPath: path.join(dir, 'desktop-standard.sock'),
    ownServer: { dir, socketPath: path.join(dir, 'owned.sock') },
    spawn,
    schedule: fs.schedule,
    cancel: fs.cancel,
    backoffMs: [1_000],
    connectTimeoutMs: 50,
    log: () => {},
  })
  try {
    conn.start()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(exeResolves, 1, '首次解析 exe')
    assert.deepEqual(spawned, ['C:/WindowsApps/OpenAI.Codex_old/codex.exe'], '首次用旧路径起 app-server')
    const reconnect = fs.calls.find((c) => !c.cancelled && c.ms === 1_000)
    assert.ok(reconnect, 'spawn error 被接住并安排重连，而不是 uncaughtException 崩宿主')
    fs.fireLast()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(exeResolves, 2, '重连时 exe 缓存已清，重新解析路径')
    assert.deepEqual(spawned, ['C:/WindowsApps/OpenAI.Codex_old/codex.exe', 'C:/WindowsApps/OpenAI.Codex_new/codex.exe'], '重连改用新解析出的 exe 路径')
  } finally {
    conn.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveCodexExe：优先解析 OpenAI.Codex 主包并返回 Appx 输出的新路径', async () => {
  if (process.platform !== 'win32') return
  const seen: Array<{ cmd: string; args: string[] }> = []
  const spawn = ((cmd: string, args: string[]) => {
    seen.push({ cmd, args })
    const child = new EventEmitter() as any
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe\r\n'))
      child.emit('exit', 0, null)
    })
    return child
  }) as unknown as SpawnFn
  const exe = await resolveCodexExe(spawn)
  assert.match(exe, /OpenAI\.Codex_26\.1215\.8310\.0/)
  assert.equal(seen[0]!.cmd, 'pwsh')
  assert.ok(String(seen[0]!.args.at(-1)).includes("$_.Name -eq 'OpenAI.Codex'"), '主包优先于 PrimaryRuntime 等 Codex 包')
})
