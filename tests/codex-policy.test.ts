/**
 * codex-policy.test —— 审批预声明策略（2026-12-08 用户修正③）。
 *
 * 钉的是：加入即预声明 sandbox=workspace-write 限定 cwd、approval_policy=never；
 * 残留审批按 cwd 边界自动答（界内 allow / 越界 deny），每次决策留审计文本；
 * **不交互式问用户**（手机远程够不到确认面）。反向判据：越界/穿越路径必须 deny。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { autoApproval, pathWithin } from '../src/codex/policy.js'

const CWD = path.resolve('D:/work/proj')

test('pathWithin：界内/自身/空 target 放行，越界与 .. 穿越拒绝', () => {
  assert.equal(pathWithin(CWD, CWD), true, '自身算界内')
  assert.equal(pathWithin(CWD, path.join(CWD, 'src', 'a.ts')), true)
  assert.equal(pathWithin(CWD, undefined), true, '空 target 视为 base')
  assert.equal(pathWithin(CWD, ''), true)
  assert.equal(pathWithin(CWD, path.resolve('D:/work/other')), false, '兄弟目录越界')
  assert.equal(pathWithin(CWD, path.join(CWD, '..', 'etc')), false, '.. 穿越必须拒')
  assert.equal(pathWithin(CWD, path.resolve('D:/')), false, '父目录越界')
})

test('commandExecution 审批：cwd 界内 accept、越界 decline，都留审计文本', () => {
  const inside = autoApproval('item/commandExecution/requestApproval', { command: 'ls', cwd: path.join(CWD, 'src') }, CWD)
  assert.equal(inside.allow, true)
  assert.deepEqual(inside.response, { decision: 'accept' })
  assert.ok(inside.audit.includes('允许') && inside.audit.includes('命令执行'), '审计要写明决策与类型：' + inside.audit)
  const outside = autoApproval('item/commandExecution/requestApproval', { command: 'rm -rf /', cwd: path.resolve('D:/elsewhere') }, CWD)
  assert.equal(outside.allow, false, '越界必须拒（反向判据）')
  assert.deepEqual(outside.response, { decision: 'decline' })
  assert.ok(outside.audit.includes('拒绝'))
})

test('execCommandApproval（旧协议）用 ReviewDecision 枚举 approved/denied', () => {
  const ok = autoApproval('execCommandApproval', { command: ['ls'], cwd: CWD }, CWD)
  assert.deepEqual(ok.response, { decision: 'approved' })
  const no = autoApproval('execCommandApproval', { command: ['ls'], cwd: path.resolve('D:/no') }, CWD)
  assert.deepEqual(no.response, { decision: 'denied' })
})

test('fileChange 审批：grantRoot 界内 accept、越界 decline', () => {
  const ok = autoApproval('item/fileChange/requestApproval', { grantRoot: path.join(CWD, 'src') }, CWD)
  assert.deepEqual(ok.response, { decision: 'accept' })
  const no = autoApproval('item/fileChange/requestApproval', { grantRoot: path.resolve('D:/no') }, CWD)
  assert.equal(no.allow, false)
  assert.deepEqual(no.response, { decision: 'decline' })
})

test('applyPatch（旧协议）：fileChanges 每个路径都要界内，一个越界就整体拒', () => {
  const ok = autoApproval('applyPatchApproval', { fileChanges: { [path.join(CWD, 'a.ts')]: {}, [path.join(CWD, 'b.ts')]: {} } }, CWD)
  assert.deepEqual(ok.response, { decision: 'approved' })
  const no = autoApproval('applyPatchApproval', { fileChanges: { [path.join(CWD, 'a.ts')]: {}, [path.resolve('D:/evil.ts')]: {} } }, CWD)
  assert.equal(no.allow, false, '只要有一个越界就拒（反向判据）')
  assert.deepEqual(no.response, { decision: 'denied' })
})

test('requestUserInput：回空答案、不交互式问用户，留痕', () => {
  const r = autoApproval('item/tool/requestUserInput', { questions: [{ q: '选哪个?' }] }, CWD)
  assert.deepEqual(r.response, { answers: {} })
  assert.equal(r.allow, false)
  assert.ok(r.audit.includes('不交互式问用户'))
})

test('未知审批请求：默认拒绝（不许默认全放行）', () => {
  const r = autoApproval('some/unknown/approval', { foo: 1 }, CWD)
  assert.equal(r.allow, false)
  assert.ok(r.audit.includes('默认拒绝'))
})
