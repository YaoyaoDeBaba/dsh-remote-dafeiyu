import test from 'node:test'
import assert from 'node:assert/strict'
import { codebuddyAdapter, codebuddyInvocation } from '../src/codebuddy/transport.js'

const ARRAY_STDOUT = JSON.stringify([
  { type: 'file-history-snapshot', messageId: 'x' },
  { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] },
  { type: 'result', subtype: 'success', is_error: false, result: 'OK', session_id: '01a25e2e-43fc-7986-b640-c6d5e5680afb', num_turns: 2, usage: { input_tokens: 1, output_tokens: 2 } },
], null, 2)

test('数组输出取末个 result（实测形状，208）', () => {
  const r = codebuddyAdapter.parseResult(ARRAY_STDOUT)
  assert.ok(r)
  assert.equal(r.status, 'completed')
  assert.equal(r.output, 'OK')
  assert.equal(r.sessionId, '01a25e2e-43fc-7986-b640-c6d5e5680afb')
})

test('is_error=true 判失败（208）', () => {
  const out = JSON.stringify([{ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'boom', session_id: 's1' }])
  const r = codebuddyAdapter.parseResult(out)
  assert.ok(r)
  assert.equal(r.status, 'failed')
})

test('缺省不传 --model（走 CLI 自定义模型默认，208）', () => {
  assert.equal(codebuddyAdapter.defaultModel, '')
  const argv = codebuddyInvocation({ prompt: 'x', model: '', sessionKey: '', cwd: '.', effort: '', timeoutSec: 60, maxSteps: 60 }).argv
  assert.ok(!argv.includes('--model'))
})

test('显式 model 才传 --model 与 --session-id（208）', () => {
  const argv = codebuddyInvocation({ prompt: 'x', model: 'custom-local:deepseek-v4-flash', sessionKey: 's1', cwd: '.', effort: '', timeoutSec: 60, maxSteps: 60 }).argv
  const i = argv.indexOf('--model')
  assert.ok(i >= 0)
  assert.equal(argv[i + 1], 'custom-local:deepseek-v4-flash')
  const j = argv.indexOf('--session-id')
  assert.ok(j >= 0)
  assert.equal(argv[j + 1], 's1')
})

test('自定义模型进 models 且支持 effort（208）', () => {
  const ids = codebuddyAdapter.models.map((m) => m.id)
  assert.ok(ids.includes('custom-local:deepseek-v4-flash'))
  assert.equal(codebuddyAdapter.supportsEffort, true)
  assert.ok(codebuddyAdapter.efforts.includes('max'))
})

test('纯文本 Authentication required 不算合法结果（交给失败分类，208）', () => {
  assert.equal(codebuddyAdapter.parseResult('Authentication required. Please use /login command to sign in to your account'), undefined)
})

test('minimax 成功状态 succeeded + output 字段（208 联调修复）', async () => {
  const { parseMinimaxResult } = await import('../src/minimax/transport.js')
  const out = JSON.stringify({ schemaVersion: 1, type: 'exec.result', sessionId: 'mvs_1', status: 'succeeded', output: 'OK', model: { providerId: 'minimax', modelId: 'MiniMax-M4' } })
  const r = parseMinimaxResult(out)
  assert.ok(r)
  assert.equal(r.status, 'completed')
  assert.equal(r.output, 'OK')
  assert.equal(r.sessionId, 'mvs_1')
})

test('minimax failed 仍判失败（208）', async () => {
  const { parseMinimaxResult } = await import('../src/minimax/transport.js')
  const r = parseMinimaxResult(JSON.stringify({ type: 'exec.result', status: 'failed', error: 'boom' }))
  assert.ok(r)
  assert.equal(r.status, 'failed')
})

test('噪声容错：数组前有日志行仍能取 result（210）', () => {
  const out = '[info] starting\n[debug] tool use\n' + ARRAY_STDOUT
  const r = codebuddyAdapter.parseResult(out)
  assert.ok(r)
  assert.equal(r.output, 'OK')
})

test('噪声容错：ndjson 逐行（最后一行是 result）（210）', () => {
  const nd = [
    JSON.stringify({ type: 'message', role: 'user', content: [] }),
    JSON.stringify({ type: 'message', role: 'assistant', content: [] }),
    JSON.stringify({ type: 'result', is_error: false, result: 'OK', session_id: 's9' }),
  ].join('\n')
  const r = codebuddyAdapter.parseResult(nd)
  assert.ok(r)
  assert.equal(r.output, 'OK')
  assert.equal(r.sessionId, 's9')
})

test('截断的数组不返回伪结果（210）', () => {
  const broken = ARRAY_STDOUT.slice(0, 40)
  const r = codebuddyAdapter.parseResult(broken)
  assert.equal(r, undefined)
})
