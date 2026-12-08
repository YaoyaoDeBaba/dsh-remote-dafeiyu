/**
 * codex-queue.test —— queue 只递话通道（2026-12-08 用户拍板 4）。
 *
 * 钉的是：codex queue --thread <id> --message <合并后整段> 的参数形状；
 * queueId 从 stdout「Queued message <id>」解析（没有就不编造）；
 * 失败（非零退出/spawn 起不来/超时）一律中文错不静默；超时杀子进程。
 * 全程假 spawn，不起真进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { sendQueueMessage } from '../src/codex/queue.js'
import type { SpawnFn } from '../src/codex/connection.js'

interface FakeChild extends EventEmitter {
  stdout: EventEmitter
  stderr: EventEmitter
  kill: () => void
}

function fakeSpawn(script: (child: FakeChild) => void) {
  const calls: Array<{ exe: string; args: string[] }> = []
  let killed = false
  const spawnFn = ((exe: string, args: string[]) => {
    calls.push({ exe, args })
    const child = new EventEmitter() as FakeChild
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { killed = true }
    queueMicrotask(() => script(child))
    return child
  }) as unknown as SpawnFn
  return { spawnFn, calls, wasKilled: () => killed }
}

test('queue 参数形状：queue --thread <id> --message <整段>，exe 原样用', async () => {
  const { spawnFn, calls } = fakeSpawn((child) => {
    child.stdout.emit('data', Buffer.from('Queued message 3f2a9c10-1111-2222-3333-444455556666\n'))
    child.emit('exit', 0)
  })
  const r = await sendQueueMessage('C:/codex/codex.exe', 'th-1', '第一条\n\n第二条', spawnFn)
  assert.equal(r.ok, true)
  assert.deepEqual(calls[0], { exe: 'C:/codex/codex.exe', args: ['queue', '--thread', 'th-1', '--message', '第一条\n\n第二条'] })
})

test('queueId 解析判据：stdout「Queued message <id>」→ queueId；没有该行就不编造', async () => {
  const withId = fakeSpawn((child) => {
    child.stdout.emit('data', Buffer.from('Queued message abc12345-0000-1111-2222-333344445555\n'))
    child.emit('exit', 0)
  })
  const r1 = await sendQueueMessage('codex', 'th-1', 'x', withId.spawnFn)
  assert.equal(r1.ok, true)
  assert.equal(r1.queueId, 'abc12345-0000-1111-2222-333344445555')
  const noId = fakeSpawn((child) => { child.stdout.emit('data', Buffer.from('ok\n')); child.emit('exit', 0) })
  const r2 = await sendQueueMessage('codex', 'th-1', 'x', noId.spawnFn)
  assert.equal(r2.ok, true)
  assert.equal(r2.queueId, undefined, '没有 Queued message 行不许编造 queueId')
})

test('queue 失败中文错：非零退出带 stderr 原文，不静默', async () => {
  const { spawnFn } = fakeSpawn((child) => {
    child.stderr.emit('data', Buffer.from('thread not found'))
    child.emit('exit', 1)
  })
  const r = await sendQueueMessage('codex', 'th-x', 'x', spawnFn)
  assert.equal(r.ok, false)
  assert.ok(String(r.message).includes('codex queue 失败'), '要有中文错前缀')
  assert.ok(String(r.message).includes('thread not found'), '要带失败原文')
})

test('queue 起不来（spawn error）中文错；超时杀子进程＋中文错', async () => {
  const err = fakeSpawn((child) => { child.emit('error', new Error('spawn ENOENT')) })
  const r1 = await sendQueueMessage('codex', 'th-1', 'x', err.spawnFn)
  assert.equal(r1.ok, false)
  assert.ok(String(r1.message).includes('起不来'))
  const hang = fakeSpawn(() => { /* 永不退出 */ })
  const r2 = await sendQueueMessage('codex', 'th-1', 'x', hang.spawnFn, 30)
  assert.equal(r2.ok, false)
  assert.ok(String(r2.message).includes('超时'))
  assert.equal(hang.wasKilled(), true, '超时要杀子进程')
})
