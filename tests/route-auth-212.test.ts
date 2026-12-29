/**
 * route-auth-212.test — DSH 0.3.0-rc.1 路由准入迁移的防线（2026-12-14）。
 *
 * 根因：新版 `@deepseek-ai/dsh-host-webserver` 的 `register` 选项新增
 * `auth: 'anonymous' | 'required' | 'deny'`，**缺省 required**；required 且没有准入
 * peer ⇒ 503/401。我们的面板/设置页/pill/图片/SSE 全是浏览器直接打的本机回环接口，
 * 升级后全部被挡 ⇒ 「Failed to fetch」「群聊面板加载不出」「素材 401」。
 *
 * 这份判据守四件事：
 * 1. **动态**：用假 webServer 跑一遍 `apply()`，记录每一条 `register` 的 path/auth；
 *    每个浏览器接口都必须显式 `auth: 'anonymous'`，且与「浏览器路由清单」逐条相等
 *    （清单外新增注册 = 红，漏挂 = 红）。
 * 2. **静态**：扫 `src` 下所有 .ts 里的 `webServer.register` / `web.register` /
 *    `host.register` / `registerFallback` / `registerUpgrade` 调用（跳过注释与字符串），
 *    参数里没有显式 `auth`（或走 `browserRoute()` 这个单一出口）就红——防下次缺省再翻面。
 * 3. **内部路由**：本仓当前没有只给可信内部进程、且自带 peer 凭据的路由；清单里
 *    每一条（含本机 agent curl 用的 `/plugins/dafeiyu-groups/agent-*`，它拿不到 peer）
 *    都是 anonymous + 回环/Origin/CORS（写路由另要 `x-drc-pair`）。将来若真加
 *    required 路由，必须同时登记到 INTERNAL_ROUTES 并说明理由。
 * 4. **fallback / upgrade**：本仓一条都没用；假 host 上这两个口被调到就红。新版要求
 *    回退改成 `{ handler, auth }`、upgrade 在准入后运行并 `await next()`，将来真用到时
 *    这份判据必须一起补。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { BACKUP_ROUTE } from '../src/backup/routes.js'
import { COMPAT_ROUTE, EXTENSIONS_ACTION_ROUTE, EXTENSIONS_ROUTE } from '../src/extensions/routes.js'
import {
  GROUPS_AGENT_INTERRUPT_ROUTE,
  GROUPS_AGENT_INVITE_ROUTE,
  GROUPS_AGENT_POLICY_ROUTE,
  GROUPS_AGENT_POST_ROUTE,
  GROUPS_AGENT_READ_ROUTE,
  GROUPS_AGENTS_ROUTE,
  GROUPS_ANNOUNCEMENT_ROUTE,
  GROUPS_AVATAR_ROUTE,
  GROUPS_CODEX_INTERRUPT_ROUTE,
  GROUPS_CODEX_INVITE_ROUTE,
  GROUPS_CODEX_ITEMS_ROUTE,
  GROUPS_CODEX_MODELS_ROUTE,
  GROUPS_CODEX_OBSERVE_ROUTE,
  GROUPS_CODEX_POLICY_ROUTE,
  GROUPS_CODEX_RENAME_ROUTE,
  GROUPS_CODEX_THREADS_ROUTE,
  GROUPS_CREATE_ROUTE,
  GROUPS_DISSOLVE_ROUTE,
  GROUPS_INVITE_ROUTE,
  GROUPS_LEAVE_ROUTE,
  GROUPS_LIST_ROUTE,
  GROUPS_MESSAGES_ROUTE,
  GROUPS_OWNER_ROUTE,
  GROUPS_POST_ROUTE,
  GROUPS_REMOVE_ROUTE,
  GROUPS_RENAME_ROUTE,
  GROUPS_ROLE_ROUTE,
  GROUPS_SESSIONS_ROUTE,
} from '../src/groups/routes.js'
import { HANDOFF_SELF_ROUTE, HANDOFF_START_ROUTE, HANDOFF_STATUS_ROUTE } from '../src/handoff/routes.js'
import { MEMORY_ROUTE } from '../src/memory/routes.js'
import {
  BRIDGE_MUTATE_PATH,
  BRIDGE_PERSONA_PATH,
  BRIDGE_PREVIEW_PATH,
  BRIDGE_STATUS_PATH,
} from '../src/persona/host.js'
import { PLUGIN_CONFIG_ROUTE } from '../src/pill/config-routes.js'
import {
  CLIENT_REPORT_ROUTE,
  PAIR_APPROVE_ROUTE,
  PAIR_IMAGE_ROUTE,
  PAIR_NEW_ROUTE,
  PAIR_STATUS_ROUTE,
  PAIR_UNPAIR_ROUTE,
} from '../src/pill/routes.js'
import { AUTOSTART_ROUTE } from '../src/relayhost/start.js'
import { RELAYHOST_DEPLOY_ROUTE, RELAYHOST_STATUS_ROUTE, RELAYHOST_STOP_ROUTE } from '../src/relayhost/routes.js'
import { REQUEST_CONFIG_ROUTE, REQUEST_LAUNCH_ROUTE } from '../src/request/routes.js'
import {
  BURN_RUNS_ROUTE,
  BURN_STATE_ROUTE,
  BURN_STATUS_ROUTE,
  BURN_TOGGLE_ROUTE,
} from '../src/burn/routes.js'
import { TOOLBOX_STATE_ROUTE, TOOLBOX_TOGGLE_ROUTE } from '../src/toolbox/routes.js'
import { RELAY_CONFIG_ROUTE, RELAY_STATUS_ROUTE, RELAY_TOGGLE_ROUTE } from '../src/relay/routes.js'
import {
  GUIDANCE_PUSH_ROUTE,
  SUBAGENTS_ARCHIVE_ROUTE,
  SUBAGENTS_CONFIG_ROUTE,
  SUBAGENTS_ROUTE,
  SUBAGENTS_STREAM_ROUTE,
} from '../src/subagents/routes.js'
import { WEBSEARCH_CONFIG_ROUTE, WEBSEARCH_TEST_ROUTE } from '../src/websearch/routes.js'
import {
  WEBSEARCH_WEB_ASK_ROUTE,
  WEBSEARCH_WEB_LOGIN_ROUTE,
  WEBSEARCH_WEB_STATUS_ROUTE,
} from '../src/websearch/web/routes.js'

/**
 * 「浏览器路由清单」：本插件对浏览器/本机 agent 暴露的**全部**路由。
 *
 * 这是清单而不是自动收集：新增一条就必须在这里登记，否则动态判据会红——
 * 这正是 0.3.0-rc.1 那次「谁都没写 auth」不会再重演的地方。
 */
const BROWSER_ROUTES: readonly string[] = [
  // 状态栏 pill + 设置页（含配对图 <img> 与客户端观测口）
  PAIR_NEW_ROUTE,
  PAIR_IMAGE_ROUTE,
  PAIR_STATUS_ROUTE,
  PAIR_UNPAIR_ROUTE,
  PAIR_APPROVE_ROUTE,
  PLUGIN_CONFIG_ROUTE,
  CLIENT_REPORT_ROUTE,
  BACKUP_ROUTE,
  // 群聊面板 + 外部成员（codex/统一 agent）
  GROUPS_LIST_ROUTE,
  GROUPS_CREATE_ROUTE,
  GROUPS_INVITE_ROUTE,
  GROUPS_POST_ROUTE,
  GROUPS_MESSAGES_ROUTE,
  GROUPS_LEAVE_ROUTE,
  GROUPS_REMOVE_ROUTE,
  GROUPS_OWNER_ROUTE,
  GROUPS_ROLE_ROUTE,
  GROUPS_RENAME_ROUTE,
  GROUPS_ANNOUNCEMENT_ROUTE,
  GROUPS_AVATAR_ROUTE,
  GROUPS_DISSOLVE_ROUTE,
  GROUPS_SESSIONS_ROUTE,
  GROUPS_AGENT_POST_ROUTE,
  GROUPS_AGENT_READ_ROUTE,
  GROUPS_CODEX_THREADS_ROUTE,
  GROUPS_CODEX_INVITE_ROUTE,
  GROUPS_CODEX_INTERRUPT_ROUTE,
  GROUPS_CODEX_ITEMS_ROUTE,
  GROUPS_CODEX_RENAME_ROUTE,
  GROUPS_CODEX_OBSERVE_ROUTE,
  GROUPS_CODEX_MODELS_ROUTE,
  GROUPS_CODEX_POLICY_ROUTE,
  GROUPS_AGENTS_ROUTE,
  GROUPS_AGENT_INVITE_ROUTE,
  GROUPS_AGENT_INTERRUPT_ROUTE,
  GROUPS_AGENT_POLICY_ROUTE,
  // 子代理监视器（列表/归档/配置/推送/SSE）
  SUBAGENTS_ROUTE,
  SUBAGENTS_ARCHIVE_ROUTE,
  SUBAGENTS_CONFIG_ROUTE,
  GUIDANCE_PUSH_ROUTE,
  SUBAGENTS_STREAM_ROUTE,
  // 转生 / 分身面板
  HANDOFF_SELF_ROUTE,
  HANDOFF_START_ROUTE,
  HANDOFF_STATUS_ROUTE,
  // 联网搜索设置栏 + 网页版（白嫖豆包 / Gemini，2026-12-17 从识图迁来）
  WEBSEARCH_CONFIG_ROUTE,
  WEBSEARCH_TEST_ROUTE,
  WEBSEARCH_WEB_STATUS_ROUTE,
  WEBSEARCH_WEB_LOGIN_ROUTE,
  WEBSEARCH_WEB_ASK_ROUTE,
  // 肥鱼写需求
  REQUEST_CONFIG_ROUTE,
  REQUEST_LAUNCH_ROUTE,
  // 燃烧模式（2026-12-16 并入，原 dsh-closed-loop）
  BURN_STATE_ROUTE,
  BURN_TOGGLE_ROUTE,
  BURN_STATUS_ROUTE,
  BURN_RUNS_ROUTE,
  // 工具面板（2026-12-24）：本对话工具组的读取与开关
  TOOLBOX_STATE_ROUTE,
  TOOLBOX_TOGGLE_ROUTE,
  // 中转工具（2026-12-23）：设置页分栏 + 头像菜单开关
  RELAY_STATUS_ROUTE,
  RELAY_CONFIG_ROUTE,
  RELAY_TOGGLE_ROUTE,
  // 本机中继（设置页）
  RELAYHOST_STATUS_ROUTE,
  RELAYHOST_DEPLOY_ROUTE,
  RELAYHOST_STOP_ROUTE,
  AUTOSTART_ROUTE,
  // 扩展列表 / 兼容性表
  EXTENSIONS_ROUTE,
  EXTENSIONS_ACTION_ROUTE,
  COMPAT_ROUTE,
  // 记忆面板
  MEMORY_ROUTE,
  // 人设 / 形象设置栏
  BRIDGE_STATUS_PATH,
  BRIDGE_MUTATE_PATH,
  BRIDGE_PERSONA_PATH,
  BRIDGE_PREVIEW_PATH,
]

/**
 * 只给可信内部进程、且自带 peer 凭据的路由（required）。
 *
 * 现在是**空**：`/plugins/dafeiyu-groups/agent-post|agent-read` 的调用方是本机 agent
 * 的 curl，拿不到 peer；标 required 会把这条「工具没挂上时的兜底口」变成 503，
 * 所以它归浏览器面同档，靠回环 + `x-drc-pair` 守卫（与升级前逐字一致）。
 */
const INTERNAL_ROUTES: readonly string[] = []

/** 判据跑的是 `dist/tests`，源码在仓根的 `src`；从测试文件向上找到带 package.json 的目录。 */
function findRepoRoot(start: string): string {
  let dir = start
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(path.join(dir, 'package.json')) && existsSync(path.join(dir, 'src'))) return dir
    dir = path.dirname(dir)
  }
  throw new Error('找不到仓根（package.json + src）')
}

const SRC_ROOT = path.join(findRepoRoot(path.dirname(fileURLToPath(import.meta.url))), 'src')

/** 递归列出 `src` 下的 .ts 文件（跳过 .d.ts）。 */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/**
 * 从 `(` 的位置取出整段实参文本（跳过字符串/模板/注释里的括号）。
 *
 * 不这样做的话，handler 里一句带括号的中文/正则就会把配对算错，
 * 判据会变成「有时红有时绿」的噪声。
 */
function callArgument(source: string, openIndex: number): string {
  let depth = 0
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      i = end < 0 ? source.length : end
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      for (i += 1; i < source.length; i += 1) {
        if (source[i] === '\\') {
          i += 1
          continue
        }
        if (source[i] === quote) break
      }
      continue
    }
    if (ch === '(') depth += 1
    if (ch === ')') {
      depth -= 1
      if (depth === 0) return source.slice(openIndex + 1, i)
    }
  }
  return source.slice(openIndex + 1)
}

interface CallSite {
  file: string
  kind: 'register' | 'fallback' | 'upgrade'
  argument: string
}

const CALL_PATTERNS: ReadonlyArray<{ re: RegExp; kind: CallSite['kind'] }> = [
  { re: /\bwebServer\.register\s*\(/g, kind: 'register' },
  { re: /\bweb\.register\s*\(/g, kind: 'register' },
  { re: /\bhost\.register\s*\(/g, kind: 'register' },
  { re: /\bregisterFallback\s*\(/g, kind: 'fallback' },
  { re: /\bregisterUpgrade\s*\(/g, kind: 'upgrade' },
]

/**
 * `host.register` 的已知**非 web** 用途：tools 服务（参数是工具定义）。
 *
 * 这些不是路由注册，不适用 auth；其余 `host.register` 调用一律按 web 路由要求。
 * 新出现一条就说明有人换了写法，判据要求显式登记而不是放行。
 */
const TOOL_REGISTER_CALLS: ReadonlySet<string> = new Set([
  'groups/start.ts|definition',
  'scene-art/start.ts|definition',
  'wechatide-probe/start.ts|definition',
  'websearch/start.ts|definition',
  'request/start.ts|definition',
])

/** 代码区掩码：字符串与注释里的 `xxx.register(` 不算注册调用。 */
function codeMask(source: string): boolean[] {
  const mask = new Array<boolean>(source.length).fill(true)
  type State = 'code' | 'line' | 'block' | 'single' | 'double' | 'template'
  let state: State = 'code'
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line'
        mask[i] = false
        mask[i + 1] = false
        i += 1
      } else if (ch === '/' && next === '*') {
        state = 'block'
        mask[i] = false
        mask[i + 1] = false
        i += 1
      } else if (ch === "'") {
        state = 'single'
        mask[i] = false
      } else if (ch === '"') {
        state = 'double'
        mask[i] = false
      } else if (ch === '`') {
        state = 'template'
        mask[i] = false
      }
      continue
    }
    if (state === 'line') {
      mask[i] = false
      if (ch === '\n') state = 'code'
      continue
    }
    if (state === 'block') {
      mask[i] = false
      if (ch === '*' && next === '/') {
        mask[i + 1] = false
        i += 1
        state = 'code'
      }
      continue
    }
    // 字符串 / 模板：整段都不算代码；转义下一个字符。
    mask[i] = false
    if (ch === '\\') {
      mask[i + 1] = false
      i += 1
      continue
    }
    if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = 'code'
    }
  }
  return mask
}

/** 静态扫出源码里所有 web 路由注册调用（含参数原文）。 */
function scanRegistrationCalls(): CallSite[] {
  const calls: CallSite[] = []
  for (const file of sourceFiles(SRC_ROOT)) {
    const source = readFileSync(file, 'utf8')
    const mask = codeMask(source)
    for (const { re, kind } of CALL_PATTERNS) {
      re.lastIndex = 0
      for (let match = re.exec(source); match !== null; match = re.exec(source)) {
        if (!mask[match.index]) continue
        const open = match.index + match[0].length - 1
        calls.push({
          file: path.relative(SRC_ROOT, file).split(path.sep).join('/'),
          kind,
          argument: callArgument(source, open),
        })
      }
    }
  }
  return calls
}

test('浏览器路由：apply() 注册的每一条都显式 anonymous，且与清单逐条相等', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'drc-route-auth-'))
  const handoffDir = path.join(home, 'handoff')
  const previousHome = process.env.DSH_HOME
  const previousHandoff = process.env.DAFEIYU_HANDOFF_DIR
  process.env.DSH_HOME = home
  process.env.DAFEIYU_HANDOFF_DIR = handoffDir
  try {
    const calls: Array<{ path: string; auth: unknown; hasHandler: boolean; hasResource: boolean }> = []
    const fallbackCalls: unknown[] = []
    const upgradeCalls: unknown[] = []
    const webServer = {
      register(route: Record<string, unknown>): () => void {
        calls.push({
          path: String(route.path),
          auth: route.auth,
          hasHandler: typeof route.handler === 'function',
          hasResource: route.resource !== undefined,
        })
        return () => undefined
      },
      registerFallback(fallback: unknown): () => void {
        fallbackCalls.push(fallback)
        return () => undefined
      },
      registerUpgrade(upgrade: unknown): () => void {
        upgradeCalls.push(upgrade)
        return () => undefined
      },
    }
    const systemPrompt = { section: () => () => undefined, getSectionOrder: () => 0 }
    const tools = { register: () => () => undefined }
    const scope = {
      webServer,
      systemPrompt,
      tools,
      effect(callback: () => unknown) {
        const off = callback()
        if (typeof off === 'function') off()
      },
      get: (name: string) => (name === 'webServer' ? webServer : undefined),
      inject: (_names: string[], callback: (value: unknown) => void) => callback({ webServer, systemPrompt, tools }),
    }
    const ctx = {
      get(name: string, optional?: true) {
        if (!optional) return undefined
        if (name === 'webServer') return webServer
        if (name === 'systemPrompt') return systemPrompt
        if (name === 'tools') return tools
        return undefined
      },
      inject: (_names: string[], callback: (value: unknown) => void) => callback(scope),
      provide: () => undefined,
      effect(callback: () => unknown) {
        const off = callback()
        if (typeof off === 'function') off()
      },
      on: () => undefined,
      off: () => undefined,
    }

    const { apply } = await import('../src/index.js')
    apply(ctx as never, {
      hostToken: 'fake-host-token-for-route-auth-test-0123456789abcdef',
      statusFile: path.join(home, 'storages', 'status.json'),
      serverUrl: 'ws://127.0.0.1:9/v05',
      enabled: true,
    })

    assert.equal(fallbackCalls.length, 0, '本仓不用 registerFallback；将来要用必须改成 { handler, auth } 并更新本判据')
    assert.equal(upgradeCalls.length, 0, '本仓不用 registerUpgrade；将来要用必须在准入后 await next() 并更新本判据')

    const paths = calls.map((call) => call.path)
    assert.equal(new Set(paths).size, paths.length, `同一条路由被注册了两次：${paths.join(', ')}`)
    assert.equal(new Set(BROWSER_ROUTES).size, BROWSER_ROUTES.length, '清单自身有重复项')

    for (const call of calls) {
      assert.equal(
        call.auth,
        'anonymous',
        `${call.path} 没有显式 auth: 'anonymous'（当前：${String(call.auth)}）——0.3.0-rc.1 起缺省 required，会被 503/401 挡掉`,
      )
      assert.equal(call.hasHandler, true, `${call.path} 不是 handler 路由`)
      assert.equal(call.hasResource, false, `${call.path} 是 resource 路由；新版需显式 auth 与 peer 语义，先登记再改`)
    }

    const registered = new Set(paths)
    const manifest = new Set(BROWSER_ROUTES)
    const unlisted = paths.filter((one) => !manifest.has(one))
    assert.deepEqual(unlisted, [], `发现清单外的新注册（请补进 BROWSER_ROUTES 并确认 auth）：${unlisted.join(', ')}`)
    const missing = BROWSER_ROUTES.filter((one) => !registered.has(one))
    assert.deepEqual(missing, [], `清单里的路由没有挂上（少注册/条件没满足）：${missing.join(', ')}`)

    const internal = calls.filter((call) => call.auth === 'required').map((call) => call.path).sort()
    assert.deepEqual(internal, [...INTERNAL_ROUTES].sort(), 'required 路由必须与 INTERNAL_ROUTES 清单一致并写明理由')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousHandoff === undefined) delete process.env.DAFEIYU_HANDOFF_DIR
    else process.env.DAFEIYU_HANDOFF_DIR = previousHandoff
    rmSync(home, { recursive: true, force: true })
  }
})

test('静态判据：源码里每个路由注册调用都显式写了 auth（不许赖缺省）', () => {
  const all = scanRegistrationCalls()
  const toolCalls = all.filter((call) => TOOL_REGISTER_CALLS.has(call.file + '|' + call.argument.trim()))
  const calls = all.filter((call) => !TOOL_REGISTER_CALLS.has(call.file + '|' + call.argument.trim()))
  assert.equal(toolCalls.length, TOOL_REGISTER_CALLS.size, 'host.register 的 tools 允许清单与实际不符（新写法请显式登记）')
  assert.ok(calls.length >= 20, `只扫到 ${calls.length} 个路由注册调用，扫描器可能失效了`)
  for (const call of calls) {
    const explicit = /\bauth\s*:/.test(call.argument) || /\bbrowserRoute\s*\(/.test(call.argument)
    assert.ok(
      explicit,
      `${call.file} 有一处 ${call.kind} 调用没有显式 auth（也不走 browserRoute()）——新宿主缺省 required，必须写明`,
    )
  }

  const special = calls.filter((call) => call.kind !== 'register')
  assert.deepEqual(special, [], '本仓不应出现 registerFallback/registerUpgrade；真要用时连同 auth/await next() 一起补判据')

  const registers = calls.filter((call) => call.kind === 'register')
  const viaHelper = registers.filter((call) => /\bbrowserRoute\s*\(/.test(call.argument)).length
  assert.ok(viaHelper >= 10, `走 browserRoute() 的注册只有 ${viaHelper} 处，检查扫描器/写法是否退化`)
})
