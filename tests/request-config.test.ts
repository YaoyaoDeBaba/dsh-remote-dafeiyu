/**
 * request-config.test —— 设置页「肥鱼写需求」栏的服务端判据。
 *
 * 钉三件事：脏配置不许让设置页打不开（一律退回默认）、四段勾选与检索深度的对应、
 * 启用入口投递的文本必须点名工具（否则 agent 会当成普通聊天）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  DEFAULT_REQUEST_CONFIG,
  depthFromStages,
  loadRequestConfig,
  normalizeRequestConfig,
  requestConfigFile,
  saveRequestConfig,
} from '../src/request/store.js'
import { REQUEST_CONFIG_ROUTE, REQUEST_LAUNCH_ROUTE, launchText, requestHandlers } from '../src/request/routes.js'

test('配置默认值：会话 agent 亲自跑、努力 high、四段全勾、初版关', () => {
  const config = normalizeRequestConfig(undefined)
  assert.equal(config.executor, 'agent')
  assert.equal(config.effort, 'high')
  assert.equal(config.draftAfter, false)
  assert.deepEqual(config.stages, { reality: true, domain: true, frontier: true, env: true })
  assert.equal(config.model, '')
})

test('脏配置一律退回默认，不抛', () => {
  const config = normalizeRequestConfig({ executor: 'nope', effort: 42, stages: 'x', model: 123, draftAfter: 'yes' })
  assert.equal(config.executor, 'agent')
  assert.equal(config.effort, 'high')
  assert.equal(config.model, '')
  assert.equal(config.draftAfter, false)
  assert.deepEqual(config.stages, { reality: true, domain: true, frontier: true, env: true })
})

test('四段勾选 → 检索深度：AB=2、ABC=3、ABCD=4', () => {
  assert.equal(depthFromStages({ reality: true, domain: true, frontier: false, env: false }), 2)
  assert.equal(depthFromStages({ reality: true, domain: true, frontier: true, env: false }), 3)
  assert.equal(depthFromStages({ reality: true, domain: true, frontier: true, env: true }), 4)
  // A 或 B 缺一个就只跑两段（C 依赖 B 挑出的难点，不许跳段）
  assert.equal(depthFromStages({ reality: false, domain: true, frontier: true, env: true }), 2)
})

test('落盘再读回：值不漂，文件是真的写下去了', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-request-'))
  try {
    const file = requestConfigFile(dir)
    const config = normalizeRequestConfig({ executor: 'subagent', model: 'deepseek-account/deepseek-flash', effort: 'max', stages: { frontier: false }, draftAfter: true })
    saveRequestConfig(file, config)
    const text = readFileSync(file, 'utf8')
    assert.match(text, /subagent/)
    assert.deepEqual(loadRequestConfig(file), config)
    // 文件损坏时不许抛，退回默认
    rmSync(file)
    assert.deepEqual(loadRequestConfig(file), DEFAULT_REQUEST_CONFIG)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('两条路由都在，路径固定', () => {
  const handlers = requestHandlers({
    readConfig: () => DEFAULT_REQUEST_CONFIG,
    writeConfig: () => undefined,
    launch: () => ({ ok: true }),
    log: () => undefined,
  })
  assert.deepEqual(handlers.map((item) => item.path), [REQUEST_CONFIG_ROUTE, REQUEST_LAUNCH_ROUTE])
  assert.equal(REQUEST_CONFIG_ROUTE, '/api/dsh-remote-dafeiyu/request/config')
  assert.equal(REQUEST_LAUNCH_ROUTE, '/api/dsh-remote-dafeiyu/request/launch')
})

test('投递文本必须点名 draft_requirement 与 plan 起步', () => {
  const text = launchText('给战斗加个火焰特效')
  assert.match(text, /^肥鱼写需求：给战斗加个火焰特效/)
  assert.match(text, /draft_requirement/)
  assert.match(text, /mode=plan/)
})
