/**
 * codex-transport.test —— 合并投递 + 叫停（2026-12-08 用户修正②③）。
 *
 * 钉的是：
 * · 修正②：codex 投递对无冷却、消息合并绝不吞——运行中连发 3 条 → 只一次 steer 且三条都在；
 *   turn/completed 触发 flush；空闲连发合并不超过窗口；flush 失败原样留桶重试（无 drop 路径）。
 * · 修正③：interrupt 直接 turn/interrupt（无确认门槛）+ 跑飞命令 command/exec/terminate。
 * 全程假连接 + 假时钟，不起进程、不真等 30s。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CodexTransport } from '../src/codex/transport.js'
import { CODEX_QUEUE_LOCKED_TEXT, type CodexConnectionLike } from '../src/codex/types.js'

function fakeClock() {
  let now = 0
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = ++seq
      timers.set(id, { at: now + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    cancel: (h: ReturnType<typeof setTimeout>): void => { timers.delete(h as unknown as number) },
    advance: (ms: number): void => {
      const target = now + ms
      for (;;) {
        let next: { id: number; at: number; fn: () => void } | undefined
        for (const [id, t] of timers) if (t.at <= target && (next === undefined || t.at < next.at)) next = { id, ...t }
        if (next === undefined) break
        timers.delete(next.id)
        now = next.at
        next.fn()
      }
      now = target
    },
    pending: () => timers.size,
  }
}

function fakeConn(over: { failFirstSteer?: boolean } = {}) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  let notif: (method: string, params: Record<string, unknown>) => void = () => {}
  let connected = true
  let failSteer = over.failFirstSteer === true
  const conn: CodexConnectionLike = {
    request: async (method, params) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      if (method === 'turn/steer' && failSteer) { failSteer = false; throw new Error('no active turn to steer') }
      if (method === 'thread/start') return { thread: { id: 'th-new' } }
      return {}
    },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: (h) => { notif = h },
    get connected() { return connected },
    stop: () => { connected = false },
  }
  return {
    conn,
    requests,
    emit: (method: string, params: Record<string, unknown>) => notif(method, params),
    setConnected: (v: boolean) => { connected = v },
    of: (method: string) => requests.filter((r) => r.method === method),
  }
}

function setup(over: { maxWaitMs?: number; idleBatchMs?: number; failFirstSteer?: boolean } = {}) {
  const clock = fakeClock()
  const fc = fakeConn(over)
  const errors: Array<{ key: string; message: string }> = []
  const items: Array<{ threadId: string; type: string }> = []
  const turns: string[] = []
  const transport = new CodexTransport({
    connection: fc.conn,
    maxWaitMs: over.maxWaitMs ?? 30_000,
    idleBatchMs: over.idleBatchMs ?? 400,
    schedule: clock.schedule,
    cancel: clock.cancel,
    log: () => {},
    onError: (key, message) => errors.push({ key, message }),
    onItem: (threadId, item) => items.push({ threadId, type: String(item.type) }),
    onTurnCompleted: (_threadId, turn) => turns.push(String(turn.status)),
  })
  transport.registerThread('th-1', 'D:/proj')
  return { clock, fc, transport, errors, items, turns }
}

test('修正②：turn 运行中连发 3 条 → 最长等待到点只一次 steer，三条内容都在', async () => {
  const { clock, fc, transport } = setup({ maxWaitMs: 30_000 })
  fc.emit('turn/started', { threadId: 'th-1', turn: { id: 'turn-A' } })
  transport.deliver('g|codex-th-1', 'th-1', '第一条')
  transport.deliver('g|codex-th-1', 'th-1', '第二条')
  transport.deliver('g|codex-th-1', 'th-1', '第三条')
  assert.equal(fc.of('turn/steer').length, 0, '运行中先累积，不立刻投')
  clock.advance(30_000)
  await Promise.resolve()
  const steers = fc.of('turn/steer')
  assert.equal(steers.length, 1, '只合并成一条 steer')
  const text = String((steers[0]!.params.input as Array<{ text: string }>)[0]!.text)
  assert.ok(text.includes('第一条') && text.includes('第二条') && text.includes('第三条'), '三条内容一条都不能少')
  assert.equal(steers[0]!.params.expectedTurnId, 'turn-A')
})

test('修正②：turn/completed 立刻触发 flush（降级 turn/start），累积消息不丢', async () => {
  const { clock, fc, transport } = setup()
  fc.emit('turn/started', { threadId: 'th-1', turn: { id: 'turn-B' } })
  transport.deliver('g|codex-th-1', 'th-1', '甲')
  transport.deliver('g|codex-th-1', 'th-1', '乙')
  fc.emit('turn/completed', { threadId: 'th-1', turn: { id: 'turn-B', status: 'completed', items: [] } })
  await Promise.resolve(); await Promise.resolve()
  clock.advance(0)
  await Promise.resolve()
  const starts = fc.of('turn/start')
  assert.ok(starts.length >= 1, '回合结束后要投出')
  const text = String((starts[starts.length - 1]!.params.input as Array<{ text: string }>)[0]!.text)
  assert.ok(text.includes('甲') && text.includes('乙'))
})

test('修正②：空闲连发 → 合批窗口内合并成一次 turn/start，延迟不超过窗口', async () => {
  const { clock, fc, transport } = setup({ idleBatchMs: 400 })
  transport.deliver('g|codex-th-1', 'th-1', 'A')
  transport.deliver('g|codex-th-1', 'th-1', 'B')
  assert.equal(fc.of('turn/start').length, 0, '窗口内先不投')
  clock.advance(400)
  await Promise.resolve()
  const starts = fc.of('turn/start')
  assert.equal(starts.length, 1, '空闲连发合并成一次')
  const text = String((starts[0]!.params.input as Array<{ text: string }>)[0]!.text)
  assert.ok(text.includes('A') && text.includes('B'))
})

test('修正②：flush 失败（steer 撞上 turn 结束）降级 turn/start，消息不丢', async () => {
  const { clock, fc, transport } = setup({ failFirstSteer: true })
  fc.emit('turn/started', { threadId: 'th-1', turn: { id: 'turn-C' } })
  transport.deliver('g|codex-th-1', 'th-1', '不丢我')
  clock.advance(30_000)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  const starts = fc.of('turn/start')
  assert.ok(starts.length >= 1, 'steer 失败要降级 turn/start')
  const text = String((starts[starts.length - 1]!.params.input as Array<{ text: string }>)[0]!.text)
  assert.ok(text.includes('不丢我'), '降级后消息仍在')
})

test('修正②：连接断开时投递保留在桶里（ok+queued+中文提示），重连后 flush 不丢', async () => {
  const { clock, fc, transport, errors } = setup({ idleBatchMs: 400 })
  fc.setConnected(false)
  const r = transport.deliver('g|codex-th-1', 'th-1', '断线消息')
  assert.equal(r.ok, true, '断线也入桶不拒收')
  assert.equal(r.queued, true)
  assert.ok(String(r.message).includes('断开') && String(r.message).includes('不丢弃'))
  // flush 时连接仍断 → request 抛错 → 留桶 + onError
  fc.setConnected(true)
  clock.advance(400)
  await Promise.resolve(); await Promise.resolve()
  const starts = fc.of('turn/start')
  assert.ok(starts.length >= 1, '重连后补投')
  assert.ok(String((starts[starts.length - 1]!.params.input as Array<{ text: string }>)[0]!.text).includes('断线消息'))
  assert.equal(errors.length, 0, '这条最终投出去了，不该报错')
})

test('修正③：interrupt 直接 turn/interrupt + 跑飞命令 terminate，无确认门槛', async () => {
  const { fc, transport } = setup()
  fc.emit('turn/started', { threadId: 'th-1', turn: { id: 'turn-D' } })
  fc.emit('item/started', { threadId: 'th-1', item: { type: 'commandExecution', processId: 'proc-1', command: 'sleep 999' } })
  const r = await transport.interrupt('th-1')
  assert.equal(r.ok, true)
  assert.equal(r.interrupted, true)
  assert.deepEqual(r.terminated, ['proc-1'])
  assert.equal(fc.of('turn/interrupt').length, 1)
  assert.equal(fc.of('turn/interrupt')[0]!.params.turnId, 'turn-D')
  assert.equal(fc.of('command/exec/terminate').length, 1)
  assert.equal(fc.of('command/exec/terminate')[0]!.params.processId, 'proc-1')
})

test('interrupt：无运行中回合时只 terminate 跑飞命令，不报 turn/interrupt', async () => {
  const { fc, transport } = setup()
  fc.emit('item/started', { threadId: 'th-1', item: { type: 'commandExecution', processId: 'proc-2', command: 'x' } })
  const r = await transport.interrupt('th-1')
  assert.equal(r.ok, true)
  assert.equal(r.interrupted, false)
  assert.deepEqual(r.terminated, ['proc-2'])
  assert.equal(fc.of('turn/interrupt').length, 0)
})

test('item/completed 命令结束 → 从跑飞追踪里摘掉（interrupt 不再 terminate 它）', async () => {
  const { fc, transport } = setup()
  fc.emit('item/started', { threadId: 'th-1', item: { type: 'commandExecution', processId: 'proc-3', command: 'x' } })
  fc.emit('item/completed', { threadId: 'th-1', item: { type: 'commandExecution', processId: 'proc-3', status: 'completed' } })
  const r = await transport.interrupt('th-1')
  assert.deepEqual(r.terminated, [], '已完成的命令不该再 terminate')
})

test('stop 幂等：连调两次不抛，桶计时器清干净', () => {
  const { clock, transport } = setup()
  transport.deliver('g|codex-th-1', 'th-1', 'x')
  assert.ok(clock.pending() > 0)
  transport.stop()
  transport.stop()
  assert.equal(clock.pending(), 0, '停机要清掉所有计时器')
})

/* ── queue 只递话模式（2026-12-08 用户拍板 4）───────────────────────── */

function queueSetup(over: { failFirst?: boolean; idleBatchMs?: number; noSendQueue?: boolean } = {}) {
  const clock = fakeClock()
  const fc = fakeConn()
  const errors: Array<{ key: string; message: string }> = []
  const queueCalls: Array<{ threadId: string; text: string }> = []
  let fail = over.failFirst === true
  const transport = new CodexTransport({
    connection: fc.conn,
    idleBatchMs: over.idleBatchMs ?? 400,
    schedule: clock.schedule,
    cancel: clock.cancel,
    log: () => {},
    onError: (key, message) => errors.push({ key, message }),
    ...(over.noSendQueue === true ? {} : {
      sendQueue: async (threadId: string, text: string) => {
        queueCalls.push({ threadId, text })
        // 204：用**暂时性**失败（EPIPE）验「留桶重试」；thread locked 属桌面占用，已按阻塞分类不重试
        if (fail) { fail = false; return { ok: false, message: 'codex queue 失败（exit 1）：EPIPE' } }
        return { ok: true, queueId: 'q-1' }
      },
    }),
  })
  transport.registerThread('th-q', 'D:/proj', 'queue')
  return { clock, fc, transport, errors, queueCalls }
}

test('queue：连发 3 条 → 合批窗口后**一条** queue 消息（三条都在），不走 turn/start·steer', async () => {
  const { clock, fc, transport, queueCalls } = queueSetup()
  fc.emit('turn/started', { threadId: 'th-q', turn: { id: 'turn-X' } }) // 桌面线程的 turn 状态不该影响 queue 分流
  transport.deliver('g|codex-th-q', 'th-q', '一')
  transport.deliver('g|codex-th-q', 'th-q', '二')
  transport.deliver('g|codex-th-q', 'th-q', '三')
  assert.equal(queueCalls.length, 0, '窗口内先攒着')
  clock.advance(400)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(queueCalls.length, 1, '只合并成一条 queue 消息')
  assert.ok(queueCalls[0]!.text.includes('一') && queueCalls[0]!.text.includes('二') && queueCalls[0]!.text.includes('三'))
  assert.equal(fc.of('turn/start').length, 0, 'queue 不许走 turn/start')
  assert.equal(fc.of('turn/steer').length, 0, 'queue 不许走 turn/steer')
})

test('queue：投递不依赖本连接活着（CLI 直投），提示带只递话口径', async () => {
  const { clock, fc, transport, queueCalls } = queueSetup()
  fc.setConnected(false)
  const r = transport.deliver('g|codex-th-q', 'th-q', '断线也递')
  assert.equal(r.ok, true)
  assert.equal(r.queued, true)
  assert.ok(String(r.message).includes('queue 只递话'))
  clock.advance(400)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(queueCalls.length, 1, '连接断开不影响 queue CLI 投递')
  assert.ok(queueCalls[0]!.text.includes('断线也递'))
})

test('queue：失败中文错经 onError 上报＋消息留桶重试，绝不吞', async () => {
  const { clock, transport, errors, queueCalls } = queueSetup({ failFirst: true })
  transport.deliver('g|codex-th-q', 'th-q', '不丢我')
  clock.advance(400)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(errors.length, 1)
  assert.ok(errors[0]!.message.includes('合并投递失败') && errors[0]!.message.includes('codex queue 失败'), '失败要中文错不静默')
  assert.equal(transport.snapshot().buckets[0]!.pending, 1, '失败消息留桶')
  // 204：退避基数缺省 5000ms（原写死 2s 重试是「无限重试刷屏」的来源）
  clock.advance(5_000)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(queueCalls.length, 2, '重试投出')
  assert.ok(queueCalls[1]!.text.includes('不丢我'), '重试的还是原文')
})

test('queue：缺 sendQueue 通道时报中文错留桶（不静默吞消息）', async () => {
  const { clock, transport, errors } = queueSetup({ noSendQueue: true })
  transport.deliver('g|codex-th-q', 'th-q', 'x')
  clock.advance(400)
  await Promise.resolve(); await Promise.resolve()
  assert.ok(errors.some((e) => e.message.includes('sendQueue')), '缺通道要报中文错')
  assert.equal(transport.snapshot().buckets[0]!.pending, 1)
})

test('queue：interrupt 拒绝（桌面持有线程，外部不可控），不发 turn/interrupt', async () => {
  const { fc, transport } = queueSetup()
  const r = await transport.interrupt('th-q')
  assert.equal(r.ok, false)
  assert.equal(r.message, CODEX_QUEUE_LOCKED_TEXT)
  assert.equal(fc.of('turn/interrupt').length, 0)
})

test('thread/items/list：倒序参数钉桩 + ThreadItemEntry 归一化（queue 事后看账）', async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const conn = {
    request: async (method: string, params?: unknown) => {
      requests.push({ method, params: (params ?? {}) as Record<string, unknown> })
      return { data: [{ item: { id: 'i1', type: 'agentMessage', text: '账目' }, turnId: 't1', startedAtMs: 1, completedAtMs: 2 }], nextCursor: 'c1' }
    },
    notify: () => {},
    setRequestHandler: () => {},
    setNotificationHandler: () => {},
    connected: true,
    stop: () => {},
  } as unknown as CodexConnectionLike
  const transport = new CodexTransport({ connection: conn, log: () => {} })
  const r = await transport.listThreadItems('th-q', 5)
  assert.equal(requests[0]!.method, 'thread/items/list')
  assert.deepEqual(requests[0]!.params, { threadId: 'th-q', limit: 5, sortDirection: 'desc' })
  assert.equal(r.items[0]!.item.text, '账目')
  assert.equal(r.items[0]!.turnId, 't1')
  assert.equal(r.items[0]!.completedAtMs, 2)
  assert.equal(r.nextCursor, 'c1')
})
