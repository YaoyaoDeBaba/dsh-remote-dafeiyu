/**
 * codex-restart-revive-219.test —— DSH 重启后已绑定 codex 成员被永久停用（缺陷 2026-12-14）的判据。
 *
 * 钉住三件事：
 * 1. F1：连接首次就绪时对已绑定成员**批量补 resume**（queue 成员跳过）；
 * 2. F2：投递报「线程不存在」时先查 thread/list —— 在就转可重试并自动 resume，不在才判永久；
 * 3. threadLiveness 的三态（present / absent / unknown），查不了宁可当可重试。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexTransport } from '../src/codex/transport.js'
import type { CodexConnectionLike } from '../src/codex/types.js'

function fakeConn(script: {
  onRequest?: (method: string, params: Record<string, unknown>) => unknown
  connected?: boolean
} = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn: CodexConnectionLike = {
    request: async (method, params) => {
      calls.push({ method, params: (params ?? {}) as Record<string, unknown> })
      return script.onRequest?.(method, (params ?? {}) as Record<string, unknown>) ?? {}
    },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: () => {},
    connected: script.connected !== false,
    stop: () => {},
  }
  return { conn, calls, of: (m: string) => calls.filter((c) => c.method === m) }
}

function makeTransport(conn: CodexConnectionLike): CodexTransport {
  return new CodexTransport({
    connection: conn,
    schedule: (fn: () => void) => setTimeout(fn, 0) as unknown as ReturnType<typeof setTimeout>,
    cancel: (h: ReturnType<typeof setTimeout>) => clearTimeout(h),
    log: () => {},
  })
}

test('F1：resumeBoundThreads 对 live 成员逐个 thread/resume，queue 成员跳过', async () => {
  const { conn, of } = fakeConn()
  const transport = makeTransport(conn)
  const result = await transport.resumeBoundThreads([
    { threadId: 'th-a', cwd: 'D:/p', mode: 'live', policy: { model: 'gpt-6.2-sol' } },
    { threadId: 'th-b', cwd: 'D:/p', mode: 'live' },
    { threadId: 'th-q', cwd: 'D:/p', mode: 'queue' },
  ])
  assert.equal(result.ok, 2)
  assert.equal(result.skipped, 1, 'queue 成员不 resume（桌面持锁）')
  assert.equal(result.failed.length, 0)
  assert.deepEqual(of('thread/resume').map((c) => c.params.threadId).sort(), ['th-a', 'th-b'])
})

test('F1：单个 resume 失败不中断其余（active writer 是合法占用）', async () => {
  const { conn } = fakeConn({
    onRequest: (method) => {
      if (method === 'thread/resume') throw new Error('active writer holds this thread')
      return {}
    },
  })
  const transport = makeTransport(conn)
  const result = await transport.resumeBoundThreads([
    { threadId: 'th-a', cwd: 'D:/p' },
    { threadId: 'th-b', cwd: 'D:/p' },
  ])
  assert.equal(result.ok, 0)
  assert.equal(result.failed.length, 2)
  assert.ok(result.failed[0]!.message.includes('active writer'))
})

test('F1 回归（220）：CLI 外部成员（grok 等）的 kind 也是 codex，但不许被当线程补 resume', async () => {
  // 真机教训：把 grok-xxxx 当线程 id 传 thread/resume ⇒ invalid session id，还写一条吓人的群记录。
  const { externalAgentOf } = await import('../src/groups/service.js')
  const cliMember = { kind: 'codex' as const, codex: { agent: 'grok' as const, threadId: 'grok-b0c032322b', cwd: 'D:/p' } }
  const realMember = { kind: 'codex' as const, codex: undefined }
  assert.equal(externalAgentOf(cliMember), 'grok')
  assert.equal(externalAgentOf(realMember), 'codex', '没有 codex 记录 ⇒ 真 codex')
  // service 的筛选条件等价于这个断言：只有 externalAgentOf === 'codex' 才进 bound
})

test('F2：threadLiveness 三态——在/不在/查不了', async () => {
  const present = makeTransport(fakeConn({ onRequest: () => ({ data: [{ id: 'th-a' }] }) }).conn)
  assert.equal(await present.threadLiveness('th-a'), 'present')
  const absent = makeTransport(fakeConn({ onRequest: () => ({ data: [{ id: 'th-x' }] }) }).conn)
  assert.equal(await absent.threadLiveness('th-a'), 'absent')
  const broken = makeTransport(fakeConn({ onRequest: () => { throw new Error('socket closed') } }).conn)
  assert.equal(await broken.threadLiveness('th-a'), 'unknown', '查不了不许当不存在')
})

test('F2：投递报 thread not found 但线程健在 ⇒ 不写死停用，转重试并自动 resume', async () => {
  let turnStarts = 0
  const { conn, of } = fakeConn({
    onRequest: (method) => {
      if (method === 'thread/list') return { data: [{ id: 'th-live' }] }
      if (method === 'thread/resume') return {}
      if (method === 'turn/start') {
        turnStarts += 1
        throw new Error('thread not found: th-live is not attached to this connection')
      }
      return {}
    },
  })
  const transport = makeTransport(conn)
  transport.registerThread('th-live', 'D:/p', 'live')
  transport.deliver('g1|m1', 'th-live', 'hello')
  const outcome = await transport.flush('g1|m1')
  assert.equal(outcome.ok, true, '线程还在 ⇒ 不能当永久失败')
  assert.equal(turnStarts, 1)
  assert.equal(of('thread/list').length >= 1, true, '必须先查线程存活')
  assert.equal(of('thread/resume').length >= 1, true, '并立刻补一次 resume')
  // 再投一条不应被「已停用」挡住
  const again = transport.deliver('g1|m1', 'th-live', 'again')
  assert.equal(again.ok, true, '不该被写成 delivery-dead')
})

test('F2：线程真不在（thread/list 没有）⇒ 仍判永久，但文案带证据', async () => {
  const { conn } = fakeConn({
    onRequest: (method) => {
      if (method === 'thread/list') return { data: [] }
      if (method === 'turn/start') throw new Error('thread not found')
      return {}
    },
  })
  const transport = makeTransport(conn)
  transport.registerThread('th-gone', 'D:/p', 'live')
  transport.deliver('g2|m2', 'th-gone', 'hello')
  const outcome = await transport.flush('g2|m2')
  assert.equal(outcome.ok, false)
  assert.ok(String(outcome.message).includes('确认为真不存在'), String(outcome.message))
  const blocked = transport.deliver('g2|m2', 'th-gone', 'again')
  assert.equal(blocked.ok, false, '真没了就该停用')
  assert.ok(String(blocked.message).includes('停用'))
})