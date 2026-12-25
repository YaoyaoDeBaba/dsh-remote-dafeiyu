/**
 * kimiwork.test —— Kimi Work（Daimon CLI）外部成员适配器纯逻辑测试（2026-12-25）。
 * 零真实外部 turn：只测 argv/config 派生/日志过滤/版本探针/注册表 + 群成员上限 25。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  kimiWorkEnv,
  kimiWorkInvocation,
  kimiWorkVersionOf,
  kimiworkAdapter,
  parseKimiWorkResult,
  prepareKimiWorkConfig,
} from '../src/kimiwork/transport.js'
import { KIMIWORK_AGENT, KIMIWORK_LABEL, KIMIWORK_MODELS } from '../src/kimiwork/types.js'
import {
  CLI_EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_LABELS,
  MAX_MEMBERS,
  externalAgentOf,
  externalAgentLabel,
  externalRosterTag,
  KIMIWORK_ROSTER_TAG,
} from '../src/groups/service.js'
import { CLI_AGENT_IDS } from '../src/cliagent/types.js'

test('kimiwork 注册进 CLI_AGENT_IDS / 外部成员表 / 名单标记，且上限为 25', () => {
  assert.equal(KIMIWORK_AGENT, 'kimiwork')
  assert.equal(KIMIWORK_LABEL, 'KimiWork')
  assert.equal(CLI_AGENT_IDS.includes('kimiwork'), true)
  assert.equal(CLI_EXTERNAL_AGENT_IDS.includes('kimiwork'), true)
  assert.equal(EXTERNAL_AGENT_IDS.includes('kimiwork'), true)
  assert.deepEqual(CLI_EXTERNAL_AGENT_IDS, CLI_AGENT_IDS)
  assert.equal(EXTERNAL_AGENT_LABELS.kimiwork, 'KimiWork')
  assert.equal(MAX_MEMBERS, 25, '群成员上限扩到 25')
  const member = { kind: 'codex' as const, codex: { agent: 'kimiwork' as const } }
  assert.equal(externalAgentOf(member), 'kimiwork')
  assert.equal(externalAgentLabel(member), 'KimiWork')
  assert.equal(externalRosterTag(member), KIMIWORK_ROSTER_TAG)
})

test('适配器元数据：CLI transport、可改策略/叫停、推理档位 low/high/max、探针不烧额度', () => {
  assert.equal(kimiworkAdapter.id, 'kimiwork')
  assert.equal(kimiworkAdapter.label, 'KimiWork')
  assert.equal(kimiworkAdapter.transport, 'cli')
  assert.equal(kimiworkAdapter.defaultModel, 'k3d2-flash')
  assert.deepEqual(kimiworkAdapter.efforts, ['low', 'high', 'max'])
  assert.equal(kimiworkAdapter.defaultEffort, 'high')
  assert.equal(kimiworkAdapter.capabilities.policy, true)
  assert.equal(kimiworkAdapter.capabilities.interrupt, true)
  assert.equal(kimiworkAdapter.capabilities.observe, false)
  assert.equal(kimiworkAdapter.supportsEffort, true)
  assert.ok(kimiworkAdapter.exeNames.some((one) => one.toLowerCase().includes('kimi-daimon.cmd')))
  assert.ok(kimiworkAdapter.probeArgv !== undefined && kimiworkAdapter.probeArgv.includes('status') && kimiworkAdapter.probeArgv.includes('--json'))
  assert.ok(kimiworkAdapter.models.some((row) => row.id === 'k3d2-flash'))
  assert.ok(KIMIWORK_MODELS.length >= 4)
})

test('隔离派生 config：只留 main entry，agentDir/workDir 指向成员自己的 share（不抢桌面端锁）', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kimiwork-test-'))
  const oldShare = process.env.KIMIWORK_SHARE_DIR
  const oldBase = process.env.KIMIWORK_BASE_CONFIG
  try {
    const baseConfig = path.join(root, 'desktop', 'daimon', 'config.json')
    mkdirSync(path.dirname(baseConfig), { recursive: true })
    writeFileSync(baseConfig, JSON.stringify({
      credentials: { kimiCode: { apiKey: 'sk-test' } },
      agents: {
        default: 'main',
        entries: {
          main: { workDir: 'D:/desktop-workspace', agentDir: 'D:/desktop/daimon/agents/main/agent', sessionNamespace: 'daimon' },
          extra: { workDir: 'D:/extra', agentDir: 'D:/desktop/daimon/agents/extra/agent' },
        },
      },
    }), 'utf8')
    process.env.KIMIWORK_SHARE_DIR = path.join(root, 'group-share')
    process.env.KIMIWORK_BASE_CONFIG = baseConfig
    const shareDir = path.join(root, 'group-share', 'member-a')
    const cfgPath = prepareKimiWorkConfig(shareDir, 'C:/work/group-cwd')
    assert.equal(cfgPath, path.join(shareDir, 'daimon', 'config.json'))
    const derived = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      credentials?: { kimiCode?: { apiKey?: string } }
      agents?: { default?: string; entries?: Record<string, { agentDir?: string; workDir?: string; sessionNamespace?: string }> }
    }
    assert.equal(derived.credentials?.kimiCode?.apiKey, 'sk-test', '凭据从桌面端 config 动态克隆')
    assert.equal(derived.agents?.default, 'main')
    assert.deepEqual(Object.keys(derived.agents?.entries ?? {}), ['main'], '只保留 main entry，避免把桌面端其他 agent 的锁也拉进来')
    assert.equal(derived.agents?.entries?.main?.agentDir, path.join(shareDir, 'daimon', 'agents', 'main', 'agent'))
    assert.equal(derived.agents?.entries?.main?.workDir, 'C:/work/group-cwd')
    assert.equal(derived.agents?.entries?.main?.sessionNamespace, 'main')
  } finally {
    if (oldShare === undefined) delete process.env.KIMIWORK_SHARE_DIR; else process.env.KIMIWORK_SHARE_DIR = oldShare
    if (oldBase === undefined) delete process.env.KIMIWORK_BASE_CONFIG; else process.env.KIMIWORK_BASE_CONFIG = oldBase
    rmSync(root, { recursive: true, force: true })
  }
})

test('kimiWorkInvocation：--prompt-file 保住多行正文；模型/档位/会话键都透传；首回合生成并回传 sessionKey', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kimiwork-inv-'))
  const oldShare = process.env.KIMIWORK_SHARE_DIR
  const oldBase = process.env.KIMIWORK_BASE_CONFIG
  try {
    const baseConfig = path.join(root, 'base', 'daimon', 'config.json')
    mkdirSync(path.dirname(baseConfig), { recursive: true })
    writeFileSync(baseConfig, JSON.stringify({
      credentials: { kimiCode: { apiKey: 'sk-test' } },
      agents: { default: 'main', entries: { main: { workDir: 'D:/old', agentDir: 'D:/old/agent' } } },
    }), 'utf8')
    process.env.KIMIWORK_SHARE_DIR = path.join(root, 'share-root')
    process.env.KIMIWORK_BASE_CONFIG = baseConfig
    const prompt = '第一行：请只回复 OK\n第二行：多行正文不能丢'
    const invocation = kimiWorkInvocation({
      prompt,
      cwd: root,
      model: 'k3d2-flash',
      effort: 'max',
      timeoutSec: 60,
      maxSteps: 60,
    })
    assert.ok(invocation.argv.includes('run'))
    assert.ok(invocation.argv.includes('--node'))
    assert.ok(invocation.argv.includes('--config'))
    assert.ok(invocation.argv.includes('--prompt-file'))
    assert.ok(invocation.argv.includes('--model'))
    assert.equal(invocation.argv[invocation.argv.indexOf('--model') + 1], 'k3d2-flash')
    assert.ok(invocation.argv.includes('--thinking'))
    assert.equal(invocation.argv[invocation.argv.indexOf('--thinking') + 1], 'max')
    assert.equal(invocation.argv.includes('--session'), false, 'Daimon --session 只收 conversationKey，不能传稳定 sessionKey')
    assert.equal(invocation.argv.includes('--continue'), false, '首回合不带 --continue')
    assert.match(String(invocation.sessionKey ?? ''), /^dsh-kimiwork-/)
    const promptFile = invocation.argv[invocation.argv.indexOf('--prompt-file') + 1]!
    assert.equal(readFileSync(promptFile, 'utf8'), prompt, 'prompt 原样落文件（多行安全）')
    assert.deepEqual(invocation.cleanupFiles, [promptFile])
    rmSync(promptFile, { force: true })
    const env = kimiWorkEnv({ PATH: 'C:/Windows' }, { prompt, cwd: root, model: 'k3d2-flash', effort: 'max', timeoutSec: 60, maxSteps: 60, sessionKey: '' }, invocation)
    assert.equal(env.KIMI_SHARE_DIR, path.join(root, 'share-root', String(invocation.sessionKey)))
    assert.equal(env.DAIMON_CONFIG_PATH, path.join(String(env.KIMI_SHARE_DIR), 'daimon', 'config.json'))
    assert.equal(existsSync(String(env.DAIMON_CONFIG_PATH)), true)
    // 已有 sessionKey 时复用同一个 key / share 目录
    const second = kimiWorkInvocation({ prompt: '第二轮', cwd: root, model: 'k3d2-flash', effort: 'low', sessionKey: invocation.sessionKey ?? '', timeoutSec: 60, maxSteps: 60 })
    assert.equal(second.sessionKey, invocation.sessionKey)
    assert.ok(second.argv.includes('--continue'), '续回合在同一隔离 share 里用 --continue 续接')
    assert.equal(second.argv.includes('--session'), false)
    rmSync(second.argv[second.argv.indexOf('--prompt-file') + 1]!, { force: true })
    const parsedWithSession = parseKimiWorkResult('2026-12-25T05:54:01.804Z INFO standalone-runtime startup\nOK\n', { invocation })
    assert.equal(parsedWithSession?.sessionId, invocation.sessionKey, '首回合把成员会话键写回 codex.sessionKey')
  } finally {
    if (oldShare === undefined) delete process.env.KIMIWORK_SHARE_DIR; else process.env.KIMIWORK_SHARE_DIR = oldShare
    if (oldBase === undefined) delete process.env.KIMIWORK_BASE_CONFIG; else process.env.KIMIWORK_BASE_CONFIG = oldBase
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseKimiWorkResult：过滤 Daimon 带时间戳日志/诊断行，保留纯文本回答（含多行）；只有日志时返回 undefined', () => {
  const stdout = [
    '2026-12-25T05:54:01.804Z INFO standalone-runtime dream-tick supervisor started agentId=main',
    '2026-12-25T05:54:02.761Z INFO standalone-runtime startup model current=k3d2-flash thinkingLevel=high',
    'OK',
    '2026-12-25T05:54:11.615Z INFO standalone-runtime shutdown complete status=stopped',
    '',
  ].join('\n')
  const parsed = parseKimiWorkResult(stdout)
  assert.ok(parsed !== undefined)
  assert.equal(parsed!.status, 'completed')
  assert.equal(parsed!.output, 'OK')
  const multi = parseKimiWorkResult('2026-12-25T05:54:01.804Z INFO standalone-runtime startup\n第一行回答\n第二行回答\n2026-12-25T05:54:11.615Z INFO standalone-runtime shutdown\n')
  assert.equal(multi?.output, '第一行回答\n第二行回答')
  assert.equal(parseKimiWorkResult('2026-12-25T05:54:01.804Z INFO standalone-runtime startup\n2026-12-25T05:54:11.615Z INFO standalone-runtime shutdown\n'), undefined)
  const failed = parseKimiWorkResult('2026-12-25T05:54:01.804Z ERROR standalone-runtime boom\nDAIMON_STARTUP_DIAGNOSTIC {"schemaVersion":1}\nDaimon daemon lock conflict at "x"\n')
  assert.equal(failed, undefined)
  assert.equal(kimiWorkVersionOf('warning\n{"release":{"version":"1.0.24"}}\n'), '1.0.24')
  assert.equal(kimiWorkVersionOf('not json'), '')
})
