/**
 * codex-aggregate.test —— item 级观测聚合（规则 5）。
 *
 * 钉的是：commandExecution 输出截断 2000 字、溢出全文交给调用方落盘；
 * agentMessage 全文；fileChange 文件列表；turn/completed 回合摘要；
 * **delta 一律不进群**（isGroupWorthyNotification 只认 item/completed 与 turn/completed）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  commandFailureSummary,
  commandSummary,
  fileChangeSummary,
  isFailureItem,
  isGroupWorthyNotification,
  isWorthyItem,
  turnSummary,
} from '../src/codex/aggregate.js'
import { CODEX_FAILURE_COMMAND_CHARS, CODEX_FAILURE_TAIL_CHARS, CODEX_OUTPUT_LIMIT } from '../src/codex/types.js'

test('commandSummary：短输出全文进群，无溢出', () => {
  const r = commandSummary({ type: 'commandExecution', command: 'echo hi', exitCode: 0, aggregatedOutput: 'hi\n', status: 'completed' })
  assert.ok(r.text.includes('echo hi') && r.text.includes('退出码：0') && r.text.includes('hi'))
  assert.equal(r.overflow, undefined)
})

test('commandSummary：输出超 2000 字截断 + 溢出全文 + 落盘路径写进摘要', () => {
  const long = 'x'.repeat(CODEX_OUTPUT_LIMIT + 500)
  const r = commandSummary({ type: 'commandExecution', command: 'cat big', exitCode: 0, aggregatedOutput: long, status: 'completed' }, '/tmp/overflow.txt')
  assert.equal(r.overflow, long, '溢出全文要原样交给调用方落盘')
  assert.ok(r.text.includes('/tmp/overflow.txt'), '摘要要带落盘路径')
  assert.ok(r.text.includes('截断 2000/' + long.length), '要写明截断比例')
  // 摘要里的输出部分确实被截到 2000
  const outputPart = r.text.split('输出（')[1]!
  assert.ok(outputPart.includes('x'.repeat(CODEX_OUTPUT_LIMIT)))
  assert.ok(!outputPart.includes('x'.repeat(CODEX_OUTPUT_LIMIT + 1)), '不许超过 2000 个 x')
})

test('commandSummary：恰好 2000 字不溢出（边界）', () => {
  const exact = 'y'.repeat(CODEX_OUTPUT_LIMIT)
  const r = commandSummary({ type: 'commandExecution', command: 'c', exitCode: 1, aggregatedOutput: exact, status: 'failed' })
  assert.equal(r.overflow, undefined)
  assert.ok(r.text.includes('退出码：1'))
})

test('fileChangeSummary：列出文件与变更类型', () => {
  const t = fileChangeSummary({ type: 'fileChange', changes: [{ path: 'a.ts', kind: 'update' }, { path: 'b.ts', kind: 'add' }] })
  assert.ok(t.includes('a.ts') && t.includes('b.ts') && t.includes('2 个'))
})

test('fileChangeSummary（201）：压成一行，前 5 个路径＋…等', () => {
  const changes = ['a', 'b', 'c', 'd', 'e', 'f'].map((p) => ({ path: p + '.ts', kind: 'update' }))
  const t = fileChangeSummary({ type: 'fileChange', changes })
  assert.ok(!t.includes('\n'), '只占一行')
  assert.ok(t.includes('文件变更（6 个）：a.ts、b.ts、c.ts、d.ts、e.ts…等'), t)
  assert.equal(fileChangeSummary({ type: 'fileChange', changes: [] }), '文件变更（0 个）')
})

/* ── 201 降噪：失败例外 / 档位分流 / 失败计数 ─────────────────────── */

test('isFailureItem：只认 commandExecution 的退出码≠0 或 status failed/declined（反向判据）', () => {
  assert.equal(isFailureItem({ type: 'commandExecution', exitCode: 0, status: 'completed' }), false)
  assert.equal(isFailureItem({ type: 'commandExecution', exitCode: 1, status: 'completed' }), true)
  assert.equal(isFailureItem({ type: 'commandExecution', exitCode: null, status: 'failed' }), true)
  assert.equal(isFailureItem({ type: 'commandExecution', exitCode: 0, status: 'declined' }), true)
  assert.equal(isFailureItem({ type: 'fileChange', status: 'failed' }), false, '文件变更不走失败例外（只有一行）')
  assert.equal(isFailureItem({ type: 'agentMessage', text: 'hi' }), false)
})

test('commandFailureSummary：命令首行 ≤120 字 + 退出码 + 输出末 3 行 ≤300 字', () => {
  const command = 'first line ' + 'x'.repeat(400) + '\nsecond line'
  const output = ['1', '2', '3', '4', '5', 'tail'].join('\n')
  const text = commandFailureSummary({ type: 'commandExecution', command, exitCode: 2, status: 'failed', aggregatedOutput: output })
  const firstLine = text.split('\n').find((line) => line.startsWith('命令：'))!.slice(3)
  assert.equal(firstLine.length, CODEX_FAILURE_COMMAND_CHARS + 1, '截到 120 字 + 省略号')
  assert.ok(firstLine.endsWith('…'))
  assert.ok(text.includes('状态：failed') && text.includes('退出码：2'))
  const tail = text.split('输出末 3 行：\n')[1]!
  assert.equal(tail, '4\n5\ntail', '只要末 3 行')
  const longTail = commandFailureSummary({ type: 'commandExecution', command: 'c', exitCode: 1, aggregatedOutput: 'y'.repeat(5000) })
  assert.ok(longTail.split('输出末 3 行：\n')[1]!.length <= CODEX_FAILURE_TAIL_CHARS + 1, '尾巴 ≤300 字')
})

test('turnSummary（201）：回合摘要带失败计数', () => {
  const t = turnSummary({
    status: 'completed',
    durationMs: 1000,
    items: [
      { type: 'commandExecution', exitCode: 0, status: 'completed' },
      { type: 'commandExecution', exitCode: 1, status: 'failed' },
      { type: 'agentMessage' },
    ],
  })
  assert.ok(t.includes('completed') && t.includes('1.0s') && t.includes('失败 1'), t)
  assert.ok(turnSummary({ status: 'completed' }).includes('失败 0'))
})

test('isWorthyItem：turn 档正常命令不进群、失败/发言/文件进；item 档命令全进（反向判据）', () => {
  const ok = { type: 'commandExecution', exitCode: 0, status: 'completed' }
  const bad = { type: 'commandExecution', exitCode: 1, status: 'failed' }
  assert.equal(isWorthyItem(ok, 'turn'), false, 'turn 档正常命令 0 进群')
  assert.equal(isWorthyItem(bad, 'turn'), true, 'turn 档失败例外要进')
  assert.equal(isWorthyItem(ok, 'item'), true, 'item 档恢复旧全量')
  assert.equal(isWorthyItem({ type: 'agentMessage', text: 'hi' }, 'turn'), true)
  assert.equal(isWorthyItem({ type: 'fileChange' }, 'turn'), true)
  assert.equal(isWorthyItem({ type: 'reasoning' }, 'item'), false)
})

test('isGroupWorthyNotification（201）：带 item 时按档位分流，delta 永不进群', () => {
  assert.equal(isGroupWorthyNotification('item/completed', 'turn', { type: 'commandExecution', exitCode: 0 }), false)
  assert.equal(isGroupWorthyNotification('item/completed', 'item', { type: 'commandExecution', exitCode: 0 }), true)
  assert.equal(isGroupWorthyNotification('turn/completed', 'turn'), true)
  assert.equal(isGroupWorthyNotification('item/agentMessage/delta', 'item'), false)
})

test('turnSummary：status + 时长 + item 计数', () => {
  const t = turnSummary({ status: 'completed', durationMs: 1648, items: [{ type: 'agentMessage' }, { type: 'commandExecution' }, { type: 'commandExecution' }] })
  assert.ok(t.includes('completed') && t.includes('1.6s') && t.includes('commandExecution×2') && t.includes('agentMessage×1'))
})

test('isGroupWorthyNotification：delta 不进群，只认 item/completed 与 turn/completed（反向判据）', () => {
  assert.equal(isGroupWorthyNotification('item/completed'), true)
  assert.equal(isGroupWorthyNotification('turn/completed'), true)
  assert.equal(isGroupWorthyNotification('item/agentMessage/delta'), false, 'delta 绝不进群')
  assert.equal(isGroupWorthyNotification('item/commandExecution/outputDelta'), false)
  assert.equal(isGroupWorthyNotification('turn/started'), false)
})
