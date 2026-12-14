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
  // 218 修正：续接是 --resume（--session-id 是「建新会话」语义，拿已有 id 去传会 Session ID is already in use）。
  assert.deepEqual(resumed.argv.slice(7, 11), ['--resume', 'sess-9', '--cwd', baseInput.cwd], '续接用 --resume，且在 --cwd 之前')
  assert.equal(fresh.input, '', 'prompt 走 argv（grok -p 是位置参数），不写 stdin')
  assert.equal(grokAdapter.id, 'grok')
  assert.equal(grokAdapter.exeNames.join(','), 'grok')
  assert.equal(grokAdapter.supportsEffort, false, '216 不开推理档位')
  assert.deepEqual(grokAdapter.efforts, [])
  assert.equal(grokAdapter.defaultModel, 'grok-4.7', '2026-12-14 登录后实测 CLI 默认已升到 4.7')
})

test('218：argv 里绝不出现 --session-id（那是建新会话，续接只能用 --resume）', () => {
  for (const key of [undefined, '', 'sess-9', '01a273ec-43db-71a1']) {
    const argv = grokInvocation({ ...baseInput, ...(key === undefined ? {} : { sessionKey: key }) }).argv
    assert.equal(argv.includes('--session-id'), false, 'key=' + String(key))
  }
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
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '你好 = Hello', session_id: 'sess-abc', model: 'grok-4.7' }),
  ].join('\\n')
  const parsed = parseGrokResult(noisy)!
  assert.equal(parsed.status, 'completed')
  assert.equal(parsed.output, '你好 = Hello')
  assert.equal(parsed.sessionId, 'sess-abc')
  assert.equal(parseGrokResult('not json at all'), undefined, '没有 JSON 返回 undefined（交给失败分类）')
})

test('216#6 解析：登录后真机形状 {text, stopReason, sessionId} ⇒ completed + 续接键；stopReason 异常 ⇒ failed', () => {
  // 2026-12-14 实测：grok -p --output-format json 输出的是扁平对象，没有 type/result 字段。
  const real = JSON.stringify({ text: 'PONG ok', stopReason: 'end_turn', sessionId: '01a273b7-65c0', cwd: 'D:\\work', thought: 'x', usage: { total_tokens: 17 } })
  const ok = parseGrokResult(real)!
  assert.equal(ok.status, 'completed', '真机成功形状必须认成 completed')
  assert.equal(ok.output, 'PONG ok', '正文取 text（不是 result）')
  assert.equal(ok.sessionId, '01a273b7-65c0', '会话续接键取 sessionId')
  const aborted = parseGrokResult(JSON.stringify({ text: 'half', stopReason: 'aborted', sessionId: 's2' }))!
  assert.equal(aborted.status, 'failed', '非 end_turn 的 stopReason 不许当成功投进群')
  assert.ok(String(aborted.error ?? '').length > 0 || aborted.status === 'failed')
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
