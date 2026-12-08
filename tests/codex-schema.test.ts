/**
 * codex-schema.test —— 协议 schema 钉桩（2026-12-08，199）。
 *
 * 把 ClientRequest/ServerNotification/ServerRequest 三文件的**方法集快照**钉进 fixture，
 * 并断言本插件用到的每个方法都在快照里（防 Codex 升级悄悄改名/删方法）。
 * Codex 升级后重跑 `codex app-server generate-json-schema` 刷新 fixture 对拍漂移；
 * 本机若存在生成目录（CODEX_SCHEMA_DIR 或默认 design 路径）则现场对拍，不存在就带原因跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixture = JSON.parse(readFileSync(path.join(repoRoot, 'tests', 'fixtures', 'codex-schema-methods.json'), 'utf8')) as {
  'ClientRequest.json': { count: number; methods: string[]; sha256: string }
  'ServerNotification.json': { count: number; methods: string[]; sha256: string }
  'ServerRequest.json': { count: number; methods: string[]; sha256: string }
}

/** 本插件实际用到的方法（transport/service/policy）——必须都在快照里。 */
const USED_CLIENT = ['initialize', 'thread/start', 'thread/resume', 'thread/list', 'thread/items/list', 'turn/start', 'turn/steer', 'turn/interrupt', 'command/exec/terminate']
const USED_NOTIFICATIONS = ['turn/started', 'turn/completed', 'item/started', 'item/completed', 'item/agentMessage/delta', 'item/commandExecution/outputDelta']
const USED_SERVER_REQUESTS = ['item/commandExecution/requestApproval', 'execCommandApproval', 'item/fileChange/requestApproval', 'applyPatchApproval', 'item/tool/requestUserInput']

test('schema 钉桩：三文件方法集快照计数与内容齐全（夹具自检）', () => {
  assert.equal(fixture['ClientRequest.json'].count, 110)
  assert.equal(fixture['ServerNotification.json'].count, 87)
  assert.equal(fixture['ServerRequest.json'].count, 10)
  assert.equal(fixture['ClientRequest.json'].methods.length, fixture['ClientRequest.json'].count)
  assert.equal(fixture['ServerNotification.json'].methods.length, fixture['ServerNotification.json'].count)
  assert.equal(fixture['ServerRequest.json'].methods.length, fixture['ServerRequest.json'].count)
  // 快照必须是排序去重的真清单
  for (const key of ['ClientRequest.json', 'ServerNotification.json', 'ServerRequest.json'] as const) {
    const ms = fixture[key].methods
    assert.deepEqual(ms, [...new Set(ms)].sort(), key + ' 方法集要去重排序')
    assert.match(fixture[key].sha256, /^[0-9a-f]{64}$/, key + ' 要钉源文件 sha256')
  }
})

test('schema 钉桩：插件用到的每个 client 方法都在 ClientRequest 快照里', () => {
  const set = new Set(fixture['ClientRequest.json'].methods)
  for (const m of USED_CLIENT) assert.ok(set.has(m), '缺少 client 方法：' + m)
})

test('schema 钉桩：插件处理/显式忽略的每个通知都在 ServerNotification 快照里', () => {
  const set = new Set(fixture['ServerNotification.json'].methods)
  for (const m of USED_NOTIFICATIONS) assert.ok(set.has(m), '缺少通知：' + m)
})

test('schema 钉桩：插件自动答的每个审批方法都在 ServerRequest 快照里', () => {
  const set = new Set(fixture['ServerRequest.json'].methods)
  for (const m of USED_SERVER_REQUESTS) assert.ok(set.has(m), '缺少审批方法：' + m)
})

test('schema 漂移对拍：本机有生成目录就现场比对方法集（没有则带原因跳过）', (t) => {
  const candidates = [
    process.env.CODEX_SCHEMA_DIR,
    'C:/Users/htsd/Documents/deepseek-harness/default-workspace/design/codex-schema',
  ].filter((x): x is string => typeof x === 'string' && x !== '')
  const dir = candidates.find((c) => existsSync(path.join(c, 'ClientRequest.json')))
  if (dir === undefined) {
    t.skip('本机没有 codex-schema 生成目录（设 CODEX_SCHEMA_DIR 可启用漂移对拍）')
    return
  }
  for (const key of ['ClientRequest.json', 'ServerNotification.json', 'ServerRequest.json'] as const) {
    const j = JSON.parse(readFileSync(path.join(dir, key), 'utf8')) as { oneOf?: Array<{ properties?: { method?: { const?: string; enum?: string[] } } }> }
    const live = (j.oneOf ?? []).map((o) => o.properties?.method?.const ?? o.properties?.method?.enum?.[0]).filter((x): x is string => typeof x === 'string').sort()
    assert.deepEqual(live, fixture[key].methods, key + ' 方法集漂了：重跑 generate-json-schema 刷新 fixture')
  }
})
