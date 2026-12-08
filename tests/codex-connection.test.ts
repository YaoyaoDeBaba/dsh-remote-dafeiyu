/**
 * codex-connection.test —— 断线重连退避 + stop 幂等 + 中文错（2026-12-08，199）。
 *
 * 钉的是：连不上时按 1s→2s→4s→8s→16s→30s 退避（用尽停在最后一档）；
 * 未连接时 request 报中文错不静默；stop() 连调两次不抛、清干净。
 * 假 spawn / 假 WS / 假时钟：probeSocket 走「socket 不存在」失败路径，不起真进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CodexConnection } from '../src/codex/connection.js'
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
