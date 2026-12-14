/**
 * grok-216 —— xAI 官方 Grok CLI 接入的判据（2026-12-14，216）。
 *
 * 钉住：argv 冻结顺序、execEnv 兜底、未登录 error 事件归 unauthenticated、成功 result 的 session_id 续接、
 * groups 域一等外部 agent（标签 / roster / CLI 集合 parity）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { grokAdapter, grokEnv, grokInvocation, parseGrokResult } from '../src/grok/transport.js'
import { GROK_DEFAULT_MODEL, GROK_LOGIN_HINT } from '../src/grok/types.js'
import { CLI_AGENT_IDS } from '../src/cliagent/types.js'
import { classifyCliFailure } from '../src/cliagent/runner.js'
import {
  CLI_EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_LABELS,
  GROK_ROSTER_TAG,
  externalAgentOf,
  externalAgentLabel,
  externalRosterTag,
  isCliExternalAgent,
} from '../src/groups/service.js'

const baseInput = {
  prompt: '把这句话翻译成英文：你好',
  cwd: 'D:\\work\\proj',
  model: GROK_DEFAULT_MODEL,
  effort: '',
  timeoutSec: 600,
  maxSteps: 60,
}

test('216#1 argv：冻结顺序 + 只有给了 sessionKey 才带 --session-id', () => {
  const fresh = grokInvocation(baseInput)
  assert.deepEqual(fresh.argv, [
    '-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions',
    '--model', GROK_DEFAULT_MODEL, '--cwd', baseInput.cwd, baseInput.prompt,
  ])
  const resumed = grokInvocation({ ...baseInput, sessionKey: 'sess-9' })
  assert.deepEqual(resumed.argv.slice(7, 11), ['--session-id', 'sess-9', '--cwd', baseInput.cwd], '续接键在 --cwd 之前')
  assert.equal(fresh.input, '', 'prompt 走 argv（grok -p 是位置参数），不写 stdin')
  assert.equal(grokAdapter.id, 'grok')
  assert.equal(grokAdapter.exeNames.join(','), 'grok')
  assert.equal(grokAdapter.supportsEffort, false, '216 不开推理档位')
  assert.deepEqual(grokAdapter.efforts, [])
  assert.equal(grokAdapter.defaultModel, 'grok-4.6')
})

test('216#2 execEnv 兜底 HOME/USERPROFILE（登录态在 ~/.grok）', () => {
  const out = grokEnv({ PATH: 'x' } as NodeJS.ProcessEnv)
  assert.ok(typeof out.USERPROFILE === 'string' && out.USERPROFILE !== '')
  assert.ok(typeof out.HOME === 'string' && out.HOME !== '')
  assert.equal(out.PATH, 'x', '其余环境原样透传')
})

test('216#3 解析：未登录 error 事件 ⇒ failed，并经失败分类归 unauthenticated', () => {
  const notLogged = JSON.stringify({ type: 'error', message: 'Not signed in. To authenticate without a browser, run:\\n  grok login --device-code' }) + '\\nError: Not signed in.\\n'
  const parsed = parseGrokResult(notLogged)!
  assert.equal(parsed.status, 'failed')
  assert.ok(String(parsed.error).includes('Not signed in'))
  const cls = classifyCliFailure(String(parsed.error), 1, GROK_LOGIN_HINT)
  assert.equal(cls.kind, 'unauthenticated', '未登录 = 永久失败子档，不重试')
  assert.equal(cls.loginHint, GROK_LOGIN_HINT)
  // 登录态探针 `grok models` 未登录时的真实文案（2026-12-14 实测）也必须命中，否则面板会显示「已检测到」而不是「需登录」。
  const probeLine = 'You are not authenticated.\n\nDefault model: grok-4.6'
  assert.equal(classifyCliFailure(probeLine, 0, GROK_LOGIN_HINT).kind, 'unauthenticated', 'probeAuth 文案要归 unauthenticated')
})

test('216#4 解析：成功 result（带噪声/事件流）⇒ completed + session_id 续接键', () => {
  const noisy = [
    'some progress log',
    JSON.stringify({ type: 'message', text: 'thinking' }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '你好 = Hello', session_id: 'sess-abc', model: 'grok-4.6' }),
  ].join('\\n')
  const parsed = parseGrokResult(noisy)!
  assert.equal(parsed.status, 'completed')
  assert.equal(parsed.output, '你好 = Hello')
  assert.equal(parsed.sessionId, 'sess-abc')
  assert.equal(parseGrokResult('not json at all'), undefined, '没有 JSON 返回 undefined（交给失败分类）')
})

test('216#5 groups 域：grok 是一等外部 agent（标签 / roster / CLI 集合 parity）', () => {
  assert.equal(externalAgentOf({ kind: 'codex', codex: { agent: 'grok' } }), 'grok')
  assert.equal(externalAgentLabel({ kind: 'codex', codex: { agent: 'grok' } }), 'Grok')
  assert.equal(externalRosterTag({ kind: 'codex', codex: { agent: 'grok' } }), GROK_ROSTER_TAG)
  assert.ok(EXTERNAL_AGENT_IDS.includes('grok'))
  assert.equal(EXTERNAL_AGENT_LABELS.grok, 'Grok')
  assert.equal(isCliExternalAgent('grok'), true)
  assert.deepEqual([...CLI_EXTERNAL_AGENT_IDS].sort(), [...CLI_AGENT_IDS].sort(), 'groups 与 cliagent 的 CLI agent 集合必须同一组值')
})
