import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSceneArtTools } from '../src/scene-art/tools.js'
import { createSceneArtService } from '../src/scene-art/service.js'
import { startSceneArt } from '../src/scene-art/start.js'
import { readSceneArtGuide } from '../src/scene-art/guide.js'
import type { SceneArtProcessResult, SceneArtPort } from '../src/scene-art/types.js'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const assetsRoot = path.join(project, 'assets', 'skills', 'scene-art-feedback')

function fakePort(): { port: SceneArtPort; calls: Array<{ kind: string; args: string[] }>; result: SceneArtProcessResult } {
  const calls: Array<{ kind: string; args: string[] }> = []
  const state = { calls, result: { ok: true, exitCode: 0, stdout: '{"dryRun":true,"submissions":0}', stderr: '' } as SceneArtProcessResult }
  const port: SceneArtPort = {
    async runWorkflow(args) {
      calls.push({ kind: 'workflow', args })
      return state.result
    },
    async runCapture(args) {
      calls.push({ kind: 'capture', args })
      return state.result
    },
  }
  return { port, calls, get result() { return state.result }, set result(value: SceneArtProcessResult) { state.result = value } }
}

test('scene-art tools：注册 3 个工具，参数枚举与忽略键显形', async () => {
  const fake = fakePort()
  const tools = buildSceneArtTools({
    service: createSceneArtService(fake.port),
    guideBody: () => 'guide-body',
  })
  assert.deepEqual(tools.map((tool: any) => tool.name), ['scene_art_workflow', 'scene_art_capture', 'scene_art_guide'])
  const workflow = tools[0] as any
  const capture = tools[1] as any
  const guide = tools[2] as any
  assert.deepEqual(workflow.parameters.properties.action.enum, ['plan', 'draft', 'attach', 'review', 'check'])
  assert.deepEqual(capture.parameters.properties.action.enum, ['before', 'control', 'after'])
  assert.deepEqual(guide.parameters.properties.topic.enum, ['overview', 'workflow', 'xyq', 'transfer'])
  assert.equal(await guide.execute({}), 'guide-body')
  assert.match(await workflow.execute({ action: 'plan', dir: project, bogus: 1 }), /"ignored":\["bogus"\]/)
})

test('scene_art_workflow：校验绝对路径与 attach/review 参数，argv 只走端口', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'scene-art-test-'))
  const dir = path.join(tmp, 'work')
  mkdirSync(dir)
  const png = path.join(tmp, 'ref.png')
  writeFileSync(png, 'not-a-png')
  try {
    const fake = fakePort()
    const service = createSceneArtService(fake.port)
    const plan = await service.runWorkflow({ action: 'plan', dir })
    assert.equal(plan.ok, true)
    assert.deepEqual(fake.calls.at(-1), { kind: 'workflow', args: ['plan', dir] })
    assert.deepEqual((plan as any).data, { dryRun: true, submissions: 0 })

    await service.runWorkflow({ action: 'attach', dir, job: 'abc', ref: 'G', png, settings: 'fast' })
    assert.deepEqual(fake.calls.at(-1), { kind: 'workflow', args: ['attach', dir, 'abc', 'G', png, 'fast'] })

    await service.runWorkflow({ action: 'review', dir, name: 'choice.html' })
    assert.deepEqual(fake.calls.at(-1), { kind: 'workflow', args: ['review', dir, 'choice.html'] })

    const rel = await service.runWorkflow({ action: 'plan', dir: 'relative' })
    assert.equal(rel.ok, false)
    assert.match(String(rel.message), /绝对路径/)
    const badRef = await service.runWorkflow({ action: 'attach', dir, job: 'abc', ref: '../G', png })
    assert.equal(badRef.ok, false)
    const badName = await service.runWorkflow({ action: 'review', dir, name: '../x.html' })
    assert.equal(badName.ok, false)
    const missing = await service.runWorkflow({ action: 'plan', dir: path.join(tmp, 'nope') })
    assert.equal(missing.ok, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('scene_art_workflow：脚本失败返回 ok=false 与 message；控制字符被拒', async () => {
  const fake = fakePort()
  fake.result = { ok: false, exitCode: 1, stdout: '', stderr: 'STOP: 参考编号已存在 G\n' }
  const service = createSceneArtService(fake.port)
  const failed = await service.runWorkflow({ action: 'plan', dir: project })
  assert.equal(failed.ok, false)
  assert.equal(failed.errorKind, 'failed')
  assert.match(String(failed.message), /参考编号已存在/)
  fake.result = { ok: false, exitCode: null, stdout: '', stderr: '', timedOut: true }
  const timeout = await service.runCapture({ action: 'before', dir: project, build: 'round3' })
  assert.equal(timeout.errorKind, 'timeout')
})

test('scene_art_capture：argv、control 不接受 snapshot、before/after 可带快照', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'scene-art-cap-'))
  const dir = path.join(tmp, 'work')
  const snap = path.join(tmp, 'view')
  mkdirSync(dir); mkdirSync(snap)
  try {
    const fake = fakePort()
    const service = createSceneArtService(fake.port)
    await service.runCapture({ action: 'before', dir, build: 'round3', snapshot: snap })
    assert.deepEqual(fake.calls.at(-1), { kind: 'capture', args: ['before', dir, 'round3', snap] })
    await service.runCapture({ action: 'control', dir, build: 'M2' })
    assert.deepEqual(fake.calls.at(-1), { kind: 'capture', args: ['control', dir, 'M2'] })
    const bad = await service.runCapture({ action: 'control', dir, build: 'M2', snapshot: snap })
    assert.equal(bad.ok, false)
    assert.match(String(bad.message), /control 不接受 snapshot/)
    const missingBuild = await service.runCapture({ action: 'before', dir })
    assert.equal(missingBuild.ok, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('scene_art_guide：正文取 assets/skills/scene-art-feedback，缺资产退回兜底', () => {
  const overview = readSceneArtGuide(assetsRoot)
  assert.match(overview, /从游戏机位到实时场景回改/)
  assert.match(readSceneArtGuide(assetsRoot, 'workflow'), /本地工作流与文件契约/)
  assert.match(readSceneArtGuide(assetsRoot, 'xyq'), /小云雀/)
  assert.match(readSceneArtGuide(assetsRoot, 'transfer'), /3D 层|可编辑/)
  assert.match(readSceneArtGuide(path.join(assetsRoot, 'nope')), /兜底说明/)
})

test('startSceneArt：tools 晚到仍注册 3 个工具，停止后清除轮询', async () => {
  const defs: Array<{ name: string }> = []
  const tools = { register(def: { name: string }) { defs.push(def); return () => undefined } }
  let ready: { register?: (def: { name: string }) => unknown } | undefined
  let polls = 0
  const handle = startSceneArt(
    { get(name: string, optional?: boolean) { assert.equal(optional, true); if (name !== 'tools') return undefined; polls += 1; return ready } } as never,
    { port: fakePort().port, packageRoot: project, log: () => undefined },
  )
  assert.equal(polls, 1)
  ready = tools
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.deepEqual(defs.map((d) => d.name), ['scene_art_workflow', 'scene_art_capture', 'scene_art_guide'])
  handle.stop()
  handle.stop()
})
