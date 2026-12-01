/**
 * request-research —— 「检索交回 agent」那条路的证据结构校验（方案 A）。
 *
 * 判据来源：2026-12-01 缺陷报告（工具用整句原话搜回「帮」字释义，三段 primary=0 仍返回 plan）。
 * 这里钉三件事：缺 evidence 不许过、没一手来源不许过、corrects 缺字段不许过。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkResearch, checkStageResearch, isPrimaryEvidence } from '../src/request/research.js'

const goodFinding = { claim: '移动端 460px 固定宽会溢出', evidence: 'L1_BattleLevel.ts:120', action: '改成按视口宽度自适应' }

test('一手证据：文件:行 与白名单域名算，博客/百科不算', () => {
  assert.equal(isPrimaryEvidence('src/ui/Hud.ts:42'), true)
  assert.equal(isPrimaryEvidence('https://arxiv.org/abs/2401.00001'), true)
  assert.equal(isPrimaryEvidence('https://github.com/x/y/blob/main/z.ts'), true)
  assert.equal(isPrimaryEvidence('https://juejin.cn/post/123'), false)
  assert.equal(isPrimaryEvidence('https://baike.baidu.com/item/x'), false)
})

test('结构合格的一段能过闸', () => {
  const check = checkStageResearch({
    stage: 'reality',
    findings: [goodFinding, { claim: 'b', evidence: 'https://github.com/a/b', action: '无需改变' }, { claim: 'c', evidence: 'docs/x.md:8', action: '加断言' }],
    sources: ['L1_BattleLevel.ts:120', 'https://github.com/a/b', 'https://juejin.cn/post/1'],
    corrects: [],
  })
  assert.equal(check.ok, true, check.violations.join('；'))
  assert.equal(check.sources, 3)
  assert.equal(check.primary, 2)
})

test('缺 evidence / 缺 action 必须红（空口断言不算调研）', () => {
  const check = checkStageResearch({
    stage: 'reality',
    findings: [{ claim: 'a', evidence: '', action: '' }, { claim: 'b', evidence: 'x.ts:1', action: 'ok' }, { claim: 'c', evidence: 'y.ts:2', action: 'ok' }],
    sources: ['x.ts:1', 'y.ts:2', 'z.ts:3'],
    corrects: [],
  })
  assert.equal(check.ok, false)
  assert.ok(check.violations.some((v) => v.includes('findings[0]') && v.includes('evidence')))
  assert.ok(check.violations.some((v) => v.includes('findings[0]') && v.includes('action')))
})

test('findings 少于 3 条、sources 少于 3 条、没有一手来源，都要红', () => {
  const few = checkStageResearch({ stage: 'domain', findings: [goodFinding], sources: ['a.ts:1'], corrects: [] })
  assert.equal(few.ok, false)
  assert.ok(few.violations.some((v) => v.includes('findings') && v.includes('3 条')))
  assert.ok(few.violations.some((v) => v.includes('sources') && v.includes('3 条')))
  const blogOnly = checkStageResearch({
    stage: 'domain',
    findings: [goodFinding, goodFinding, goodFinding],
    sources: ['https://juejin.cn/1', 'https://csdn.net/2', 'https://zhihu.com/3'],
    corrects: [],
  })
  assert.equal(blogOnly.primary, 0)
  assert.ok(blogOnly.violations.some((v) => v.includes('一手来源')))
})

test('corrects 缺字段必须红，显式 [] 才算检查过', () => {
  const missing = checkStageResearch({ stage: 'frontier', findings: [goodFinding, goodFinding, goodFinding], sources: ['a.ts:1', 'b.ts:2', 'c.ts:3'] })
  assert.equal(missing.ok, false)
  assert.ok(missing.violations.some((v) => v.includes('corrects')))
})

test('整体校验：按段汇总，stage 名非法也算违规', () => {
  const ok = checkResearch([
    { stage: 'reality', findings: [goodFinding, goodFinding, goodFinding], sources: ['a.ts:1', 'b.ts:2', 'c.ts:3'], corrects: [] },
  ])
  assert.equal(ok.ok, true)
  const bad = checkResearch([{ stage: 'nope', findings: [], sources: [], corrects: [] }])
  assert.equal(bad.ok, false)
  assert.ok((bad.byStage[0]?.violations ?? []).some((v) => v.includes('reality/domain/frontier/env')))
})

test('空 research 不算过闸（没交材料就是没调研）', () => {
  assert.equal(checkResearch([]).ok, false)
  assert.equal(checkResearch(undefined).ok, false)
})
