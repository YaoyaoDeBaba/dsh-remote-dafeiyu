/**
 * kimiwork/transport —— Kimi Work（Daimon CLI）适配器（2026-12-25）。
 *
 * 与 grok 一样的 CLI 成员：一回合一个进程；区别：
 * - 无独立安装的 kimi 命令；可执行文件是 Kimi Work 数据目录里的 kimi-daimon.cmd（需 --node <node.exe>）；
 * - 不用 --version（Daimon 不认），探针走 status --json 读 release.version（不触发 turn、不烧额度）；
 * - prompt 落临时文件 --prompt-file（多行安全），--session <key> 续接；首回合生成 key，由 parseResult
 *   写回成员 codex.sessionKey；
 * - 每次运行按 sessionKey 在 KIMIWORK_SHARE_DIR（默认 ~/.dsh/storages/kimiwork/daimon-share）下派生
 *   独立 share 目录与 config.json（从桌面端 config.json 克隆凭据与模型配置，只留 main entry 且
 *   agentDir/workDir 指向本 share），避免和桌面端抢 runner.lock / state-root.lock；
 * - Daimon prompt 模式 stdout 混着带时间戳的日志，最后才是纯文本回答；parseResult 过滤日志行取回答。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import type { CliAdapter, CliInvocation, CliInvocationInput, CliParseResult } from '../cliagent/types.js'
import {
  KIMIWORK_AGENT,
  KIMIWORK_DEFAULT_EFFORT,
  KIMIWORK_DEFAULT_MODEL,
  KIMIWORK_EFFORTS,
  KIMIWORK_INSTALL_HINT,
  KIMIWORK_LABEL,
  KIMIWORK_LOGIN_HINT,
  KIMIWORK_MODELS,
} from './types.js'

const WIN_NODE_CANDIDATES = [
  'C:/Program Files/nodejs/node.exe',
  'C:/Program Files (x86)/nodejs/node.exe',
]

function nonEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function findKimiWorkNodeExe(): string {
  const fromEnv = nonEmpty(process.env.KIMIWORK_NODE_BIN) || nonEmpty(process.env.DAIMON_BUNDLE_NODE_BIN)
  if (fromEnv !== '' && existsSync(fromEnv)) return fromEnv
  const bundledCandidates = [
    'D:/KimiData/daimon-bundle/runtime/node/v24.15.0/node.exe',
    'C:/KimiData/daimon-bundle/runtime/node/v24.15.0/node.exe',
  ]
  for (const one of bundledCandidates) if (existsSync(one)) return one
  const dirs = String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).map((one) => one.trim().replace(/^"|"$/g, '')).filter((one) => one !== '')
  for (const dir of dirs) {
    for (const name of process.platform === 'win32' ? ['node.exe', 'node.cmd', 'node'] : ['node']) {
      const candidate = path.join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  for (const one of WIN_NODE_CANDIDATES) if (existsSync(one)) return one
  return 'node'
}

export function findKimiWorkDaimonCmd(): string[] {
  const out: string[] = []
  for (const raw of [process.env.KIMIWORK_DAIMON_BIN, process.env.KIMI_DAIMON_BIN]) {
    const value = nonEmpty(raw)
    if (value !== '' && !out.includes(value)) out.push(value)
  }
  for (const candidate of [
    'D:/KimiData/daimon-bundle/bin/kimi-daimon.cmd',
    'C:/KimiData/daimon-bundle/bin/kimi-daimon.cmd',
    path.join(homedir(), 'KimiData', 'daimon-bundle', 'bin', 'kimi-daimon.cmd'),
    'kimi-daimon.cmd',
  ]) {
    if (!out.includes(candidate)) out.push(candidate)
  }
  return out
}

export function findKimiWorkBaseConfig(): string {
  const fromEnv = nonEmpty(process.env.KIMIWORK_BASE_CONFIG) || nonEmpty(process.env.DAIMON_CONFIG_PATH)
  if (fromEnv !== '' && existsSync(fromEnv)) return fromEnv
  const shareEnv = nonEmpty(process.env.KIMI_SHARE_DIR) || nonEmpty(process.env.KIMIWORK_SHARE_DIR)
  if (shareEnv !== '') {
    const candidate = path.join(shareEnv, 'daimon', 'config.json')
    if (existsSync(candidate)) return candidate
  }
  const candidates = [
    'D:/KimiData/daimon-share/daimon/config.json',
    'C:/KimiData/daimon-share/daimon/config.json',
    path.join(homedir(), '.kimi', 'daimon', 'config.json'),
  ]
  for (const one of candidates) if (existsSync(one)) return one
  return fromEnv !== '' ? fromEnv : candidates[0]!
}

export function kimiWorkRootShareDir(): string {
  const fromEnv = nonEmpty(process.env.KIMIWORK_SHARE_DIR)
  if (fromEnv !== '') return fromEnv
  return path.join(homedir(), '.dsh', 'storages', 'kimiwork', 'daimon-share')
}

function safeKey(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
  return safe === '' ? 'default' : safe
}

function newSessionKey(): string {
  return 'dsh-kimiwork-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
}

/**
 * 从桌面端 config.json 派生一份属于本成员的隔离 config：只保留 main entry，
 * agentDir/workDir/sessionNamespace 全指向本 share，避免与桌面端抢锁。
 */
export function prepareKimiWorkConfig(shareDir: string, cwd: string): string {
  const configPath = path.join(shareDir, 'daimon', 'config.json')
  try {
    mkdirSync(path.dirname(configPath), { recursive: true })
    const baseConfig = findKimiWorkBaseConfig()
    if (!existsSync(baseConfig)) return configPath
    const parsed = JSON.parse(readFileSync(baseConfig, 'utf8')) as Record<string, unknown>
    const agentsRaw = parsed.agents !== null && typeof parsed.agents === 'object' && !Array.isArray(parsed.agents)
      ? (parsed.agents as Record<string, unknown>)
      : {}
    const entriesRaw = agentsRaw.entries !== null && typeof agentsRaw.entries === 'object' && !Array.isArray(agentsRaw.entries)
      ? (agentsRaw.entries as Record<string, unknown>)
      : {}
    const baseMain = entriesRaw.main !== null && typeof entriesRaw.main === 'object' && !Array.isArray(entriesRaw.main)
      ? (entriesRaw.main as Record<string, unknown>)
      : {}
    const baseWork = nonEmpty(baseMain.workDir)
    const workDir = cwd !== '' && path.isAbsolute(cwd) ? cwd : (baseWork !== '' ? baseWork : homedir())
    parsed.agents = {
      ...agentsRaw,
      default: 'main',
      entries: {
        main: {
          ...baseMain,
          workDir,
          agentDir: path.join(shareDir, 'daimon', 'agents', 'main', 'agent'),
          sessionNamespace: 'main',
        },
      },
    }
    writeFileSync(configPath, JSON.stringify(parsed, null, 2), 'utf8')
  } catch {
    /* 配置派生失败：留给 CLI 报错，由失败分类处理 */
  }
  return configPath
}

export function kimiWorkInvocation(input: CliInvocationInput): CliInvocation {
  const requested = nonEmpty(input.sessionKey)
  const sessionKey = requested !== '' ? requested : newSessionKey()
  const shareDir = path.join(kimiWorkRootShareDir(), safeKey(sessionKey))
  const configPath = prepareKimiWorkConfig(shareDir, String(input.cwd ?? '').trim())
  const promptFile = path.join(tmpdir(), 'kimiwork-prompt-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '.txt')
  writeFileSync(promptFile, String(input.prompt ?? ''), 'utf8')
  const model = nonEmpty(input.model)
  const effort = nonEmpty(input.effort)
  const argv = [
    '--node', findKimiWorkNodeExe(),
    'run',
    '--config', configPath,
    '--prompt-file', promptFile,
    ...(model === '' ? [] : ['--model', model]),
    ...(effort === '' ? [] : ['--thinking', effort]),
    /* Daimon 的 --session 只收它自己发的 conversationKey（传稳定键会报 requires a concrete Daimon conversationKey）。
     * 每个成员有隔离 share 目录，里面只有这一条 CLI prompt 会话，所以首回合不带、续回合用 --continue 即可。 */
    ...(requested === '' ? [] : ['--continue']),
  ]
  return { argv, input: '', cleanupFiles: [promptFile], sessionKey }
}

/** 从 status --json 输出里读 Daimon 版本（取 JSON 的 release.version）。 */
export function kimiWorkVersionOf(stdout: string): string {
  const raw = String(stdout ?? '')
  /* runner 的探针 stdout 只保留头部 20KB：status --json 全文 30KB+ 会被截断，
   * 不能整段 JSON.parse；release.version 在开头，直接正则取（没有 release 包装时退回第一个 version 字段）。 */
  const hit = /"release"\s*:\s*\{[\s\S]{0,400}?"version"\s*:\s*"([^"]+)"/.exec(raw) ?? /"version"\s*:\s*"([^"]+)"/.exec(raw)
  return hit !== null && typeof hit[1] === 'string' ? hit[1].trim() : ''
}

const LOG_LINE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s+(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR)\b/

/** 过滤 Daimon 的带时间戳日志 / 诊断行，剩下的纯文本就是最终回答。 */
export function parseKimiWorkResult(
  stdout: string,
  context?: { input?: CliInvocationInput; invocation?: CliInvocation },
): CliParseResult | undefined {
  const lines = String(stdout ?? '').replace(/\r\n/g, '\n').split('\n')
  const kept: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (LOG_LINE_RE.test(trimmed)) continue
    if (/^DAIMON_[A-Z_]+\s+\{/.test(trimmed)) continue
    if (/^\(node:\d+\)\s+(?:ExperimentalWarning|Warning)/.test(trimmed)) continue
    if (/^\(Use .*node --trace-warnings/.test(trimmed)) continue
    if (/^Daimon daemon lock conflict at /.test(trimmed)) continue
    if (/^Daimon CLI cleanup timed out/.test(trimmed)) continue
    kept.push(line.replace(/\s+$/, ''))
  }
  const output = kept.join('\n').trim()
  if (output === '') return undefined
  const sessionKey = context?.invocation?.sessionKey
  return {
    status: 'completed',
    output,
    ...(typeof sessionKey === 'string' && sessionKey !== '' ? { sessionId: sessionKey } : {}),
    raw: { lineCount: lines.length },
  }
}

export function kimiWorkEnv(base: NodeJS.ProcessEnv, input?: CliInvocationInput, invocation?: CliInvocation): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, DAIMON_BUNDLE_NODE_BIN: findKimiWorkNodeExe() }
  if (env.USERPROFILE === undefined || env.USERPROFILE === '') env.USERPROFILE = homedir()
  if (env.HOME === undefined || env.HOME === '') env.HOME = homedir()
  if (input === undefined || invocation === undefined) {
    /* 探针 / status：只读桌面端现有配置所在 share，不启动 runtime，不抢锁。 */
    const baseConfig = findKimiWorkBaseConfig()
    if (existsSync(baseConfig)) {
      env.KIMI_SHARE_DIR = path.dirname(path.dirname(baseConfig))
      env.DAIMON_CONFIG_PATH = baseConfig
    }
    return env
  }
  const sessionKey = nonEmpty(invocation.sessionKey) || nonEmpty(input.sessionKey) || newSessionKey()
  const shareDir = path.join(kimiWorkRootShareDir(), safeKey(sessionKey))
  env.KIMI_SHARE_DIR = shareDir
  env.DAIMON_CONFIG_PATH = path.join(shareDir, 'daimon', 'config.json')
  return env
}

const NODE_EXE = findKimiWorkNodeExe()

export const kimiworkAdapter: CliAdapter = {
  id: KIMIWORK_AGENT,
  label: KIMIWORK_LABEL,
  exeNames: findKimiWorkDaimonCmd(),
  defaultModel: KIMIWORK_DEFAULT_MODEL,
  models: KIMIWORK_MODELS,
  defaultEffort: KIMIWORK_DEFAULT_EFFORT,
  efforts: KIMIWORK_EFFORTS,
  supportsEffort: true,
  installHint: KIMIWORK_INSTALL_HINT,
  loginHint: KIMIWORK_LOGIN_HINT,
  probeArgv: ['--node', NODE_EXE, 'status', '--json'],
  versionOf: kimiWorkVersionOf,
  transport: 'cli',
  capabilities: { policy: true, interrupt: true, observe: false },
  buildInvocation: kimiWorkInvocation,
  parseResult: parseKimiWorkResult,
  execEnv: kimiWorkEnv,
}
