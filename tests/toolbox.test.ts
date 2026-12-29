/**
 * 工具面板（toolbox）判据：
 * - 目录：6 组、共 45 个已注册工具成员名，OpenBone 并入骨骼动画，scene_art_* 进场景组，Tripo/小云雀不进面板；
 * - 存储：按会话只存关闭清单，默认全开，重新勾上会清掉条目，会话之间互不影响；
 * - 路由：GET state / POST toggle（单组 + 整表覆盖），x-drc-pair 与回环守卫、未知组 400；
 * - 宿主：把关闭组落成 agent.ctx.tools.restrict({ deny }) 遮罩（重新勾选撤销）、
 *   技能同名影子（modelInvocable:false）、提示词告知、tools/result 使用计数、按会话隔离；
 * - 客户端产物：dist/bundle/client.cjs 含 dafeiyu-toolbox 与 toolbox 路由串。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  groupForSkill,
  groupForTool,
  normalizeDisabled,
  skillsForDisabledGroups,
  TOOLBOX_GROUPS,
  toolsForDisabledGroups,
} from '../src/toolbox/catalog.js'
import { TOOLBOX_STATE_ROUTE, TOOLBOX_TOGGLE_ROUTE, toolboxHandlers } from '../src/toolbox/routes.js'
import { disabledGroupsOf, setGroupEnabled, toolboxStateFile } from '../src/toolbox/store.js'
import { startToolbox } from '../src/toolbox/start.js'
import { ToolboxUsage } from '../src/toolbox/usage.js'

type Handler = (request: never, response: never) => unknown

function callRoute(
  handler: Handler,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    let status = 0
    let text = ''
    const res = {
      writeHead(code: number) {
        status = code
        return this
      },
      end(chunk?: unknown) {
        if (chunk !== undefined) text += String(chunk)
        resolve({ status, json: JSON.parse(text) as Record<string, unknown> })
      },
    }
    const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
    const req = Readable.from(payload) as unknown as Record<string, unknown>
    req.method = method
    req.url = url
    req.headers = { host: '127.0.0.1:53947', ...headers }
    void Promise.resolve(handler(req as never, res as never)).catch(reject)
  })
}

test('目录：6 组 / 45 个已注册工具成员；OpenBone 在骨骼组、scene_art_* 在场景组；Tripo 与小云雀不在面板', () => {
  assert.deepEqual(
    TOOLBOX_GROUPS.map((g) => g.id),
    ['skeletal', 'sprite', 'blender-bob', 'scene', 'vision', 'research'],
  )
  assert.equal(toolsForDisabledGroups(['skeletal']).length, 8)
  assert.equal(toolsForDisabledGroups(['sprite']).length, 24)
  assert.equal(toolsForDisabledGroups(['scene']).length, 3)
  assert.equal(toolsForDisabledGroups(['vision']).length, 2)
  assert.equal(toolsForDisabledGroups(['research']).length, 8)
  assert.equal(toolsForDisabledGroups(TOOLBOX_GROUPS.map((g) => g.id)).length, 45)
  assert.equal(groupForTool('scene_art_workflow')?.id, 'scene')
  assert.equal(groupForTool('scene_art_capture')?.id, 'scene')
  assert.equal(groupForTool('scene_art_guide')?.id, 'scene')
  assert.equal(groupForTool('openbone_render')?.id, 'skeletal')
  assert.equal(groupForTool('jyc_motion_run')?.id, 'skeletal')
  assert.equal(groupForTool('sprite_t0143_verify')?.id, 'sprite')
  assert.equal(groupForTool('recognize_image')?.id, 'vision')
  assert.equal(groupForTool('web_ai_login')?.id, 'research')
  assert.equal(groupForTool('generate_image'), undefined)
  assert.equal(groupForTool('tripo_image_to_3d'), undefined)
  assert.deepEqual(skillsForDisabledGroups(['scene', 'sprite', 'blender-bob']), [
    'dafeiyu-sprite',
    'mainline-scene-design',
    'scene-art-feedback',
  ])
  assert.equal(groupForSkill('mainline-scene-design')?.id, 'scene')
  assert.equal(groupForSkill('scene-art-feedback')?.id, 'scene')
  assert.deepEqual(normalizeDisabled(['bogus', 'sprite', 'sprite', 3]), ['sprite'])
})

test('存储：按会话只存关闭组，默认全开，重新勾上清空', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'toolbox-store-'))
  try {
    const dshHome = path.join(root, 'dsh')
    assert.deepEqual(disabledGroupsOf(dshHome, 's1'), [])
    assert.equal(setGroupEnabled(dshHome, 's1', 'sprite', false), true)
    assert.equal(setGroupEnabled(dshHome, 's1', 'scene', false), true)
    assert.deepEqual(disabledGroupsOf(dshHome, 's1'), ['sprite', 'scene'])
    assert.deepEqual(disabledGroupsOf(dshHome, 's2'), [], '另一个会话不受影响')
    const saved = JSON.parse(readFileSync(toolboxStateFile(dshHome), 'utf8')) as {
      sessions: Record<string, { disabled: string[] }>
    }
    assert.deepEqual(saved.sessions.s1!.disabled, ['sprite', 'scene'])
    assert.equal(setGroupEnabled(dshHome, 's1', 'sprite', true), true)
    assert.deepEqual(disabledGroupsOf(dshHome, 's1'), ['scene'])
    assert.equal(setGroupEnabled(dshHome, 's1', 'scene', true), true)
    assert.deepEqual(disabledGroupsOf(dshHome, 's1'), [])
    const after = JSON.parse(readFileSync(toolboxStateFile(dshHome), 'utf8')) as { sessions: Record<string, unknown> }
    assert.equal(after.sessions.s1, undefined, '全开后应删掉会话条目')
    assert.equal(setGroupEnabled(dshHome, '', 'sprite', false), false)
    assert.equal(setGroupEnabled(dshHome, 's1', 'nope', false), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('路由：state/toggle 守卫、单组开关、整表覆盖与 onChange', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'toolbox-routes-'))
  try {
    const dshHome = path.join(root, 'dsh')
    const changes: string[] = []
    const usage = new ToolboxUsage()
    usage.record('s1', 'sprite')
    const handlers = toolboxHandlers({
      dshHome,
      usage,
      onChange: (sid) => {
        changes.push(sid)
      },
    })
    const stateH = handlers.find((h) => h.path === TOOLBOX_STATE_ROUTE)!.handler as unknown as Handler
    const toggleH = handlers.find((h) => h.path === TOOLBOX_TOGGLE_ROUTE)!.handler as unknown as Handler

    const st0 = await callRoute(stateH, 'GET', TOOLBOX_STATE_ROUTE + '?sessionId=s1')
    assert.equal(st0.status, 200)
    assert.equal(st0.json.ok, true)
    assert.equal((st0.json.groups as unknown[]).length, 6)
    assert.deepEqual(st0.json.disabled, [])
    assert.equal((st0.json.usage as Record<string, { count: number }>).sprite!.count, 1)

    const noHeader = await callRoute(toggleH, 'POST', TOOLBOX_TOGGLE_ROUTE, {
      sessionId: 's1',
      groupId: 'sprite',
      enabled: false,
    })
    assert.equal(noHeader.status, 403, '缺 x-drc-pair 必须拒绝')

    const badGroup = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 's1', groupId: 'nope', enabled: false },
      { 'x-drc-pair': '1' },
    )
    assert.equal(badGroup.status, 400)

    const badBulk = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 's1', disabled: ['sprite', 'nope'] },
      { 'x-drc-pair': '1' },
    )
    assert.equal(badBulk.status, 400)

    const off = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 's1', groupId: 'sprite', enabled: false },
      { 'x-drc-pair': '1' },
    )
    assert.equal(off.status, 200)
    assert.deepEqual(off.json.disabled, ['sprite'])
    assert.deepEqual(changes, ['s1'])
    assert.deepEqual(disabledGroupsOf(dshHome, 's1'), ['sprite'])

    const bulk = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 's1', disabled: ['research', 'vision'] },
      { 'x-drc-pair': '1' },
    )
    assert.equal(bulk.status, 200)
    assert.deepEqual(bulk.json.disabled, ['vision', 'research'])
    assert.deepEqual(changes, ['s1', 's1'])

    const on = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 's1', groupId: 'vision', enabled: true },
      { 'x-drc-pair': '1' },
    )
    assert.deepEqual(on.json.disabled, ['research'])

    const wrongMethod = await callRoute(toggleH, 'GET', TOOLBOX_TOGGLE_ROUTE)
    assert.equal(wrongMethod.status, 405)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

interface FakeAgent {
  id: string
  session: { header: { id: string; cwd: string } }
  ctx: { get: (name: string) => unknown }
  calls: {
    restrict: Array<{ deny: string[] }>
    restrictDisposed: number
    shadows: Array<Record<string, unknown>>
    shadowDisposed: number
    prompts: Array<Record<string, unknown>>
    promptDisposed: number
  }
}

function makeAgent(sid: string): FakeAgent {
  const calls: FakeAgent['calls'] = {
    restrict: [],
    restrictDisposed: 0,
    shadows: [],
    shadowDisposed: 0,
    prompts: [],
    promptDisposed: 0,
  }
  const scopedTools = {
    restrict(filter: { deny: string[] }) {
      calls.restrict.push({ deny: [...filter.deny] })
      return () => {
        calls.restrictDisposed += 1
      }
    },
  }
  const scopedSkills = {
    register(def: Record<string, unknown>) {
      calls.shadows.push(def)
      return () => {
        calls.shadowDisposed += 1
      }
    },
  }
  const systemPrompt = {
    context(def: Record<string, unknown>) {
      calls.prompts.push(def)
      return () => {
        calls.promptDisposed += 1
      }
    },
  }
  return {
    id: sid,
    session: { header: { id: sid, cwd: 'C:/fake-cwd' } },
    ctx: {
      get: (name: string) =>
        name === 'tools'
          ? scopedTools
          : name === 'skills'
            ? scopedSkills
            : name === 'systemPrompt'
              ? systemPrompt
              : undefined,
    },
    calls,
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20))
}

test('宿主：关闭组 → restrict 遮罩 / 技能影子 / 提示词；重新勾选撤销；tools/result 计数；按会话隔离', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'toolbox-start-'))
  try {
    const dshHome = path.join(root, 'dsh')
    setGroupEnabled(dshHome, 'session-A', 'skeletal', false)
    setGroupEnabled(dshHome, 'session-A', 'scene', false)
    const agentA = makeAgent('session-A')
    const live = new Map<string, FakeAgent>([['session-A', agentA]])
    const routes: Array<{ path: string; handler: Handler; auth?: string }> = []
    const webRoutes: Array<{ path: string; handler: Handler }> = []
    const webServer = {
      register(route: { path: string; handler: Handler }) {
        routes.push(route)
        webRoutes.push(route)
        return () => undefined
      },
    }
    const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
    const globalSkills = {
      async get(name: string) {
        if (['mainline-scene-design', 'scene-art-feedback', 'dafeiyu-sprite', 'dafeiyu-vision', 'dafeiyu-websearch'].includes(name)) {
          return {
            name,
            description: 'desc-' + name,
            content: 'content-' + name,
            source: 'custom',
            provider: 'filesystem',
          }
        }
        return undefined
      },
    }
    const ctx = {
      get(name: string) {
        if (name === 'agents') return { get: (id: string) => live.get(id), list: () => [...live.values()] }
        if (name === 'skills') return globalSkills
        if (name === 'webServer') return webServer
        return undefined
      },
      on(name: string, listener: (...args: unknown[]) => unknown) {
        const arr = listeners.get(name) ?? []
        arr.push(listener)
        listeners.set(name, arr)
        return () => {
          const cur = listeners.get(name) ?? []
          listeners.set(
            name,
            cur.filter((fn) => fn !== listener),
          )
        }
      },
      inject() {
        /* 不需要晚到注入 */
      },
    }
    const handle = startToolbox(ctx as never, { dshHome, log: () => undefined })
    await flush()
    assert.equal(handle.probe.routes, 'ok:2')
    assert.equal(handle.probe.agents, 'synced:1')
    assert.equal(routes.length, 2)
    assert.ok(
      routes.every((r) => r.auth === 'anonymous'),
      '浏览器路由必须显式 anonymous',
    )

    // A 初始：skeletal 的 8 个 + scene 的 3 个工具 deny；两个场景技能影子；提示词含已关两组
    assert.equal(agentA.calls.restrict.length, 1)
    assert.deepEqual([...agentA.calls.restrict[0]!.deny].sort(), toolsForDisabledGroups(['skeletal', 'scene']).sort())
    assert.equal(agentA.calls.shadows.length, 2)
    assert.deepEqual(agentA.calls.shadows.map((shadow) => shadow.name), ['mainline-scene-design', 'scene-art-feedback'])
    assert.deepEqual(agentA.calls.shadows[0]!.invocation, { modelInvocable: false, userInvocable: true })
    assert.equal(agentA.calls.prompts.length, 1)
    const promptText = String((agentA.calls.prompts[0]!.text as () => string)())
    assert.ok(promptText.includes('骨骼动画制作'))
    assert.ok(promptText.includes('游戏关卡场景制作'))
    assert.ok(!promptText.includes('序列帧制作'))

    const toggleH = webRoutes.find((r) => r.path === TOOLBOX_TOGGLE_ROUTE)!.handler
    const stateH = webRoutes.find((r) => r.path === TOOLBOX_STATE_ROUTE)!.handler

    // 重新勾选骨骼动画：旧遮罩撤销，skeletal 不再 deny；scene 仍关着，重挂 scene_art_* 的遮罩
    const res1 = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 'session-A', groupId: 'skeletal', enabled: true },
      { 'x-drc-pair': '1' },
    )
    assert.equal(res1.status, 200)
    await flush()
    assert.equal(agentA.calls.restrictDisposed, 1)
    assert.equal(agentA.calls.restrict.length, 2, '只剩 scene 时仍应挂 scene_art_* 遮罩')
    assert.deepEqual([...agentA.calls.restrict.at(-1)!.deny].sort(), toolsForDisabledGroups(['scene']).sort())
    assert.ok(!String((agentA.calls.prompts[0]!.text as () => string)()).includes('骨骼动画制作'))

    // 关闭序列帧：新遮罩含 sprite 24 个（不含 openbone），并给 dafeiyu-sprite 挂影子
    const res2 = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 'session-A', groupId: 'sprite', enabled: false },
      { 'x-drc-pair': '1' },
    )
    assert.equal(res2.status, 200)
    await flush()
    assert.equal(agentA.calls.restrict.length, 3)
    const deny2 = agentA.calls.restrict.at(-1)!.deny
    assert.ok(deny2.includes('sprite_prepare'))
    assert.ok(deny2.includes('sprite_t0143_run'))
    assert.ok(deny2.includes('scene_art_workflow'))
    assert.ok(!deny2.includes('openbone_render'))
    assert.ok(agentA.calls.shadows.some((s) => s.name === 'dafeiyu-sprite'))

    // 重新勾选关卡场景：技能影子被撤销
    const res3 = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 'session-A', groupId: 'scene', enabled: true },
      { 'x-drc-pair': '1' },
    )
    assert.equal(res3.status, 200)
    await flush()
    assert.equal(agentA.calls.shadowDisposed, 2)

    // tools/result：只统计真实定义到的调用；按组计数进 state
    const resultListeners = listeners.get('tools/result') ?? []
    assert.ok(resultListeners.length >= 1)
    for (const fn of resultListeners) {
      fn({ name: 'sprite_prepare', definition: {}, agent: agentA }, {})
      fn({ name: 'sprite_export', definition: {}, agent: agentA }, {})
      fn({ name: 'sprite_auto', definition: undefined, agent: agentA }, {}) // 被遮罩/未知：不计数
      fn({ name: 'recognize_image', definition: {}, agent: agentA }, {})
    }
    const stateRes = await callRoute(stateH, 'GET', TOOLBOX_STATE_ROUTE + '?sessionId=session-A')
    const usage = stateRes.json.usage as Record<string, { count: number }>
    assert.equal(usage.sprite?.count, 2)
    assert.equal(usage.vision?.count, 1)

    // 新会话 B：全开 → 不挂遮罩，但有提示词上下文；关闭识图只影响 B
    const agentB = makeAgent('session-B')
    live.set('session-B', agentB)
    for (const fn of listeners.get('agent/created') ?? []) await fn({ agent: agentB })
    await flush()
    assert.equal(agentB.calls.restrict.length, 0)
    assert.equal(agentB.calls.shadows.length, 0)
    assert.equal(agentB.calls.prompts.length, 1)
    const resB = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 'session-B', groupId: 'vision', enabled: false },
      { 'x-drc-pair': '1' },
    )
    assert.equal(resB.status, 200)
    await flush()
    assert.equal(agentB.calls.restrict.length, 1)
    assert.deepEqual(agentB.calls.restrict[0]!.deny, ['recognize_image', 'vision_guide'])
    assert.deepEqual(disabledGroupsOf(dshHome, 'session-A').sort(), ['sprite'])
    assert.ok(agentB.calls.shadows.some((s) => s.name === 'dafeiyu-vision'))

    // 整表覆盖：全开恢复默认
    const resAll = await callRoute(
      toggleH,
      'POST',
      TOOLBOX_TOGGLE_ROUTE,
      { sessionId: 'session-B', disabled: [] },
      { 'x-drc-pair': '1' },
    )
    assert.equal(resAll.status, 200)
    await flush()
    assert.equal(agentB.calls.restrictDisposed, 1)
    assert.equal(agentB.calls.shadowDisposed, 1)

    // stop：遮罩/影子/提示词与监听全部撤掉；幂等
    handle.stop()
    handle.stop()
    assert.equal(agentB.calls.promptDisposed, 1)
    assert.equal(agentA.calls.promptDisposed, 1)
    assert.equal(agentA.calls.restrict.length, 4, 'scene 勾回后序列帧仍关着，会重挂一份 sprite 遮罩')
    assert.equal(agentA.calls.restrictDisposed, 4)
    assert.equal(listeners.get('agent/created')?.length ?? 0, 0)
    assert.equal(listeners.get('agent/disposed')?.length ?? 0, 0)
    assert.equal(listeners.get('tools/result')?.length ?? 0, 0)

    // 缺 tools 服务等软降级不抛
    const bare = startToolbox({ get: () => undefined } as never, { dshHome, log: () => undefined })
    assert.equal(bare.probe.events, undefined)
    bare.stop()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('客户端产物：dist/bundle/client.cjs 含工具面板入口与路由', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const bundle = path.resolve(here, '..', 'bundle', 'client.cjs')
  if (!existsSync(bundle)) return // 只跑单文件测试（未先 build）时跳过；pnpm test 必然有产物
  const text = readFileSync(bundle, 'utf8')
  assert.ok(text.includes('dafeiyu-toolbox'), '客户端产物要注册 dafeiyu-toolbox 槽位条目')
  assert.ok(text.includes('/api/dsh-remote-dafeiyu/toolbox/state'))
  assert.ok(text.includes('/api/dsh-remote-dafeiyu/toolbox/toggle'))
})
