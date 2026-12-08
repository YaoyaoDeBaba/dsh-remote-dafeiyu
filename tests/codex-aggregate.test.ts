/**
 * codex-aggregate.test —— item 级观测聚合（规则 5）。
 *
 * 钉的是：commandExecution 输出截断 2000 字、溢出全文交给调用方落盘；
 * agentMessage 全文；fileChange 文件列表；turn/completed 回合摘要；
 * **delta 一律不进群**（isGroupWorthyNotification 只认 item/completed 与 turn/completed）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandSummary, fileChangeSummary, turnSummary, isGroupWorthyNotification } from '../src/codex/aggregate.js'
import { CODEX_OUTPUT_LIMIT } from '../src/codex/types.js'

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
