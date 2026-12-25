/**
 * ext-agents-panel.test —— 「外部成员」分页面板（2026-12-10，206：Codex / MiniMax / Qoder）。
 *
 * ## 为什么这么测
 *
 * 契约（2026-12-10 冻结）：成员仍是 kind:'codex'（=外部成员），新增 codex.agent；新路由
 * GET /groups/agents + POST /groups/agent/{invite,interrupt,policy}；旧 codex/* 全部保留。
 * src/client/** 是浏览器半，node 侧 import 不到 ⇒ 两条路并用：
 * - 纯逻辑（src/client/ext-agents.ts）用 esbuild 打成 IIFE 丢进 node:vm，直接调函数断言**值**；
 * - 面板（groups-panel.ts）照 groups-panel-announcement/200 那一套假 DOM + 假 fetch，点击到请求体。
 *
 * 钉的是：三 tab 渲染 / 没检测到就跳过（不可选 + 原因 + 安装地址）/ invite 请求体字段 /
 * 徽标格式（⚡外部 · 模型短名 · sandbox 短名，三 agent 同格式）/ /groups/agents 404 回落旧单页。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 源码跑（node --experimental-strip-types tests/x.ts）与 dist 跑（dist/tests/x.js）都能定位仓库根。 */
const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = existsSync(path.join(here, '..', 'package.json')) ? path.resolve(here, '..') : path.resolve(here, '../..')
const read = (rel: string): string => readFileSync(path.join(repoRoot, rel), 'utf8')
const PANEL_SOURCE = path.join(repoRoot, 'src/client/groups-panel.ts')
const EXT_SOURCE = path.join(repoRoot, 'src/client/ext-agents.ts')

type AnyModule = Record<string, any>

async function bundleTo(entry: string, globalName: string, sandbox: Record<string, unknown>): Promise<AnyModule> {
  const esbuild = (await import('esbuild')) as {
    build: (options: Record<string, unknown>) => Promise<{ outputFiles?: Array<{ text: string }> }>
  }
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    globalName,
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
  })
  const bundle = built.outputFiles?.[0]?.text ?? ''
  assert.ok(bundle.length > 300, 'esbuild 没产出脚本（entry 或依赖解析出问题了）')
  vm.createContext(sandbox)
  vm.runInContext(bundle, sandbox)
  const exported = sandbox[globalName] as AnyModule | undefined
  assert.ok(exported !== undefined, 'bundle 没有导出 ' + globalName)
  return exported!
}

/* ────────────────────────── 1. 纯逻辑：ext-agents ────────────────────────── */

async function loadExtAgents(): Promise<AnyModule> {
  return bundleTo(EXT_SOURCE, 'ExtAgents', { console: { log: () => undefined, warn: () => undefined, error: () => undefined } })
}

test('五 tab 数据源（207 加 CodeBuddy，216 加 Grok）：normalizeAgents 一个不少，未登记/未安装都标成跳过（不可选）', async () => {
  const ext = await loadExtAgents()
  const tabs = ext.tabsOf([
    { agent: 'codex', label: 'Codex', available: true, version: '0.9.1', transport: 'app-server', defaultModel: 'gpt-6.2-sol', models: [{ id: 'gpt-6.2-sol' }], efforts: ['low', 'medium', 'high'] },
    { agent: 'minimax', label: 'MiniMax', available: false, installHint: 'npm i -g minimax-cli' },
  ]) as Array<Record<string, any>>
  // 207 把 tab 从三个扩成四个（CodeBuddy 排第四）；216 再补 Grok 排最后；前面的顺序与判定一字不动。
  assert.deepEqual(Array.from(tabs, (row) => row.agent), ['codex', 'minimax', 'qoder', 'codebuddy', 'grok', 'kimiwork'], 'tab 顺序固定六 agent')
  const codex = tabs[0]!
  const mini = tabs[1]!
  const qoder = tabs[2]!
  assert.equal(codex.available, true)
  assert.equal(codex.selectable, true)
  assert.equal(codex.stateText, 'v0.9.1', '可用 tab 显示版本')
  assert.equal(mini.available, false)
  assert.equal(mini.selectable, false, '没检测到 → 不可选（用户要求：跳过该选项）')
  assert.equal(mini.stateText, '跳过')
  assert.ok(mini.skipText.includes('跳过') && mini.skipText.includes('MiniMax'), '跳过态要有原因')
  assert.ok(mini.skipText.includes('npm i -g minimax-cli'), '跳过态要带安装地址')
  assert.equal(qoder.available, false, '服务端没登记 qoder 也要补成跳过态')
  assert.ok(qoder.skipText.includes('没检测到'), '未登记也有中文原因')
  const codebuddy = tabs[3]!
  assert.equal(codebuddy.available, false, '服务端没登记 codebuddy 也要补成跳过态')
  assert.equal(codebuddy.needsLogin, false, '没检测到就不谈登录态')
  assert.ok(codebuddy.skipText.includes('CodeBuddy'), '跳过态要有名字')
  const grok = tabs[4]!
  assert.equal(grok.label, 'Grok', '216：第五个 tab 是 Grok')
  assert.equal(grok.available, false, '服务端没登记 grok 也要补成跳过态')
  const kimiwork = tabs[5]!
  assert.equal(kimiwork.label, 'KimiWork', '2026-12-25：第六个 tab 是 KimiWork')
  assert.equal(kimiwork.available, false, '服务端没登记 kimiwork 也要补成跳过态')
})

test('模型/档位下拉：models 归一（displayName 带 id）、efforts 透传、空则老口径兜底', async () => {
  const ext = await loadExtAgents()
  const models = ext.modelOptionsOf({ models: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra', displayName: 'Astra' }, { id: 'gpt-6.2-sol' }] }) as Array<Record<string, string>>
  assert.deepEqual(Array.from(models, (row) => row.id), ['gpt-6.2-sol', 'gpt-6.2-astra'], '去重')
  assert.equal(models[1]!.label, 'Astra（gpt-6.2-astra）', 'displayName 与 id 一起显示')
  assert.deepEqual(Array.from(ext.effortsOf({ efforts: ['low', 'high'] })), ['low', 'high'], '服务端 efforts 优先')
  assert.deepEqual(Array.from(ext.effortsOf({})), ['low', 'medium', 'high'], '没给就老口径兜底')
})

test('GET /groups/agents 404 / 连不上 ⇒ missing（面板回落旧单页）；ok:true + 空清单 ⇒ 不回落、五个都跳过', async () => {
  const ext = await loadExtAgents()
  const missing404 = ext.readAgentsAnswer({ ok: false, message: 'not found' }, 404)
  assert.equal(missing404.missing, true, '404 要回落')
  const missingDown = ext.readAgentsAnswer({ ok: false }, 0)
  assert.equal(missingDown.missing, true, '连不上也回落（不白屏）')
  const oldHost = ext.readAgentsAnswer({ ok: true, groups: [] }, 200)
  assert.equal(oldHost.missing, true, '旧宿主回 ok:true 但不带 agents 数组 = 没有清单 → 回落')
  const empty = ext.readAgentsAnswer({ ok: true, agents: [] }, 200)
  assert.equal(empty.missing, false, '路由在（ok:true 带 agents 数组）→ 不回落')
  assert.equal(empty.agents.length, 6, '六个 agent 都补成跳过态（207 加 CodeBuddy，216 加 Grok，2026-12-25 加 KimiWork）')
})

test('invite 请求体字段：空值不带、resumeKey 只在给的时候带、cwd 去空白', async () => {
  const ext = await loadExtAgents()
  const body = ext.inviteBodyOf({ groupId: 'g1', agent: 'qoder', cwd: ' D:/proj ', name: '  ', model: '', effort: 'high', sandbox: '', writableRoots: [], resumeKey: '' })
  assert.deepEqual({ ...body }, { groupId: 'g1', agent: 'qoder', cwd: 'D:/proj', effort: 'high' }, '空值一律不带')
  const resumed = ext.inviteBodyOf({ groupId: 'g1', agent: 'codex', cwd: 'D:/proj', resumeKey: 'th-9' })
  assert.equal(resumed.resumeKey, 'th-9', 'resumeKey 要原样带出去')
  assert.equal(ext.inviteIssueOf({ groupId: 'g1', agent: 'codex', cwd: '' }, { selectable: true }) , '填工作目录（绝对路径）')
  assert.ok(String(ext.inviteIssueOf({ groupId: 'g1', agent: 'qoder', cwd: 'D:/p' }, { selectable: false, skipText: '跳过：Qoder 没检测到' })).includes('跳过'))
})

test('徽标格式三 agent 同款：⚡外部 · 模型短名 · sandbox 短名；queue 后缀只对 codex', async () => {
  const ext = await loadExtAgents()
  assert.equal(ext.badgeOf({ kind: 'codex', codex: { agent: 'codex', model: 'gpt-6.2-sol', sandbox: 'danger-full-access' } }), ' ⚡外部 · sol · 全开')
  assert.equal(ext.badgeOf({ kind: 'codex', codex: { agent: 'minimax', model: 'MiniMax-M2', sandbox: 'workspace-write' } }), ' ⚡外部 · MiniMax-M2 · 限可写根')
  assert.equal(ext.badgeOf({ kind: 'codex', codex: { agent: 'qoder', model: 'qoder-plus', sandbox: 'read-only' } }), ' ⚡外部 · qoder-plus · 只读')
  assert.equal(ext.badgeOf({ kind: 'codex', codex: { agent: 'codex', mode: 'queue', model: 'gpt-6.2-sol', sandbox: 'read-only' } }), ' ⚡外部·递话 · sol · 只读')
  assert.equal(ext.isQueueMember({ kind: 'codex', codex: { agent: 'minimax', mode: 'queue' } }), false, 'minimax 没有 queue 语义')
})

test('观测行统一句式：label = Codex / MiniMax / Qoder；折叠正则认三家', async () => {
  const ext = await loadExtAgents()
  assert.equal(ext.observeLine('MiniMax', '回合结束：completed · 3.6s · 失败 0'), '【MiniMax 观测·回合】回合结束：completed · 3.6s · 失败 0')
  for (const label of ['Codex', 'MiniMax', 'Qoder']) {
    assert.equal(ext.EXT_OBSERVE_HEAD.test('【' + label + ' 观测·命令】cmd'), true)
  }
  assert.equal(ext.EXT_OBSERVE_HEAD.test('【别的 观测·命令】'), false)
})

/* ────────────────────────── 2. 面板：假 DOM + 假 fetch ────────────────────────── */

interface FakeEvent {
  stopPropagation: () => void
  preventDefault: () => void
  target?: unknown
  key?: string
  clientX?: number
  clientY?: number
}

class El {
  tagName: string
  id = ''
  title = ''
  type = ''
  value = ''
  maxLength = 0
  placeholder = ''
  disabled = false
  style: Record<string, any> = {}
  childNodes: El[] = []
  parentNode: El | undefined = undefined
  attributes: Record<string, string> = {}
  listeners: Record<string, Array<(event: FakeEvent) => void>> = {}
  scrollTop = 0
  scrollHeight = 0
  private own = ''

  constructor(tagName: string) {
    this.tagName = tagName
  }

  get textContent(): string {
    return this.own + this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.own = String(value)
    for (const child of this.childNodes) child.parentNode = undefined
    this.childNodes = []
  }

  appendChild(node: El): El {
    node.remove()
    node.parentNode = this
    this.childNodes.push(node)
    return node
  }

  append(...nodes: El[]): void {
    for (const node of nodes) this.appendChild(node)
  }

  replaceChildren(...nodes: El[]): void {
    for (const child of [...this.childNodes]) child.remove()
    this.append(...nodes)
  }

  remove(): void {
    const parent = this.parentNode
    if (parent === undefined) return
    parent.childNodes = parent.childNodes.filter((one) => one !== this)
    this.parentNode = undefined
  }

  setAttribute(name: string, value: string): void { this.attributes[name] = String(value) }
  getAttribute(name: string): string | undefined { return this.attributes[name] }
  addEventListener(type: string, handler: (event: FakeEvent) => void): void { this.listeners[type] = [...(this.listeners[type] ?? []), handler] }
  removeEventListener(type: string, handler: (event: FakeEvent) => void): void { this.listeners[type] = (this.listeners[type] ?? []).filter((one) => one !== handler) }
  focus(): void { /* 假 DOM：焦点无可观测效果 */ }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } { return { left: 0, top: 0, width: 900, height: 640 } }
  click(): void { this.fire('click', { target: this }) }
  fire(type: string, extra: Partial<FakeEvent> = {}): void {
    const event: FakeEvent = { stopPropagation: () => undefined, preventDefault: () => undefined, target: this, ...extra }
    for (const handler of this.listeners[type] ?? []) handler(event)
  }
}

const created: El[] = []

function createDocument() {
  created.length = 0
  const body = new El('body')
  const docListeners: Record<string, Array<(event: FakeEvent) => void>> = {}
  const documentElement = new El('html')
  documentElement.append(body)
  return {
    body,
    documentElement,
    head: new El('head'),
    baseURI: 'http://127.0.0.1:49962/',
    hidden: false,
    createElement: (tag: string): El => { const node = new El(tag); created.push(node); return node },
    createTextNode: (text: string): El => { const node = new El('#text'); node.textContent = text; return node },
    addEventListener: (type: string, handler: (event: FakeEvent) => void): void => { docListeners[type] = [...(docListeners[type] ?? []), handler] },
    removeEventListener: (type: string, handler: (event: FakeEvent) => void): void => { docListeners[type] = (docListeners[type] ?? []).filter((one) => one !== handler) },
    querySelectorAll: (selector: string): El[] => {
      const id = selector.startsWith('#') ? selector.slice(1) : ''
      return id === '' ? [] : created.filter((node) => node.id === id)
    },
  }
}

type FakeDocument = ReturnType<typeof createDocument>

const LIST_ROUTE = '/api/dsh-remote-dafeiyu/groups'
const SESSIONS_ROUTE = '/api/dsh-remote-dafeiyu/groups/sessions'
const CODEX_THREADS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/threads'
const AGENTS_ROUTE = '/api/dsh-remote-dafeiyu/groups/agents'
const AGENT_INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/invite'
const AGENT_POLICY_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/policy'
const AGENT_INTERRUPT_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/interrupt'

const AGENT_FIXTURE = [
  {
    agent: 'codex', label: 'Codex', available: true, version: '0.9.1', transport: 'app-server',
    defaultModel: 'gpt-6.2-sol', models: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra', displayName: 'Astra' }],
    defaultEffort: 'medium', efforts: ['low', 'medium', 'high'], installHint: 'npm i -g @openai/codex',
    capabilities: { policy: true, interrupt: true, observe: true },
  },
  {
    agent: 'minimax', label: 'MiniMax', available: false, transport: 'cli',
    installHint: 'https://platform.minimaxi.com/docs/cli', models: [], efforts: ['low', 'high'],
    capabilities: { policy: true, interrupt: true, observe: false },
  },
]

interface MemberRow {
  sessionId: string
  name?: string
  role?: string
  kind?: 'codex'
  codex?: { agent?: string; threadId?: string; cwd?: string; transport?: string; mode?: string; model?: string; sandbox?: string }
}

interface Harness {
  sandbox: Record<string, any>
  doc: FakeDocument
  groups: Array<Record<string, any>>
  sessions: Array<{ id: string; title?: string }>
  threads: Array<{ id: string; title?: string }>
  posts: Array<{ path: string; body: Record<string, any> }>
  agentsReply: () => { status: number; body: unknown }
}

function makeHarness(): Harness {
  const doc = createDocument()
  const storage = new Map<string, string>()
  const harness: Harness = {
    sandbox: {},
    doc,
    groups: [],
    sessions: [],
    threads: [],
    posts: [],
    agentsReply: () => ({ status: 200, body: { ok: true, agents: AGENT_FIXTURE } }),
  }
  harness.sandbox = {
    console: { log: () => undefined, warn: () => undefined, error: () => undefined },
    document: doc,
    window: { innerWidth: 1280, innerHeight: 800, addEventListener: () => undefined, removeEventListener: () => undefined },
    localStorage: {
      getItem: (key: string): string | null => storage.get(String(key)) ?? null,
      setItem: (key: string, value: string): void => { storage.set(String(key), String(value)) },
      removeItem: (key: string): void => { storage.delete(String(key)) },
    },
    fetch: async (url: unknown, init?: { body?: unknown }): Promise<unknown> => {
      const route = String(url).replace(/^https?:\/\/[^/]+/, '')
      let body: Record<string, any> = {}
      try { body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, any>) : {} } catch { body = {} }
      const reply = (status: number, value: unknown): unknown => ({ status, json: async () => value })
      if (init?.body !== undefined) harness.posts.push({ path: route.split('?')[0]!, body })
      if (route.startsWith(AGENTS_ROUTE)) { const answer = harness.agentsReply(); return reply(answer.status, answer.body) }
      if (route.startsWith(CODEX_THREADS_ROUTE)) return reply(200, { ok: true, threads: harness.threads })
      if (route.startsWith(SESSIONS_ROUTE)) return reply(200, { ok: true, sessions: harness.sessions })
      if (route.startsWith(LIST_ROUTE + '/messages')) {
        const groupId = /groupId=([^&]+)/.exec(route)?.[1] ?? ''
        const group = harness.groups.find((row) => row.id === decodeURIComponent(groupId))
        return reply(200, { ok: true, messages: group?.entries ?? [] })
      }
      if (route.startsWith(LIST_ROUTE)) return reply(200, { ok: true, groups: harness.groups })
      return reply(200, { ok: true })
    },
    setTimeout: (): number => 0,
    clearTimeout: (): void => undefined,
    setInterval: (): number => 0,
    clearInterval: (): void => undefined,
  }
  vm.createContext(harness.sandbox)
  return harness
}

async function mountOpen(harness: Harness): Promise<void> {
  const module = await bundleTo(PANEL_SOURCE, 'GroupsPanel', harness.sandbox)
  const panel = module.mountGroupsPanel({ getCurrentSession: () => 'session-me' })
  panel.open()
  await flush()
}

async function flush(rounds = 16): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

function byRole(role: string): El | undefined {
  return created.find((node) => node.getAttribute('data-role') === role && node.parentNode !== undefined)
}

function descendants(node: El): El[] {
  const out: El[] = []
  for (const child of node.childNodes) out.push(child, ...descendants(child))
  return out
}

function buttonIn(scope: El, label: string): El | undefined {
  return descendants(scope).find((node) => node.tagName === 'button' && node.textContent === label)
}

const GROUP = {
  id: 'g-1',
  name: '联调',
  ownerName: '我',
  members: [
    { sessionId: 'session-me', name: '我' },
    { sessionId: 'codex-th1', name: '外援甲', kind: 'codex', codex: { agent: 'codex', threadId: 'th1', cwd: 'D:/proj', transport: 'app-server', model: 'gpt-6.2-sol', sandbox: 'danger-full-access' } },
    { sessionId: 'mm-1', name: '小马', kind: 'codex', codex: { agent: 'minimax', cwd: 'D:/mm', transport: 'cli', model: 'MiniMax-M2', sandbox: 'workspace-write' } },
  ],
  entries: [],
}

async function openInvite(harness: Harness): Promise<void> {
  await mountOpen(harness)
  byRole('group-add-member')!.click()
  await flush()
}

test('面板分页：三个 agent tab（Codex 可用 / MiniMax 跳过）；可用 tab 带版本、模型、档位、cwd、名字', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await openInvite(harness)

  const codexTab = byRole('group-add-section-agent-codex')
  const miniTab = byRole('group-add-section-agent-minimax')
  const qoderTab = byRole('group-add-section-agent-qoder')
  assert.ok(codexTab !== undefined && miniTab !== undefined && qoderTab !== undefined, '三个 agent tab 都要在')
  assert.ok(codexTab!.textContent.includes('Codex') && codexTab!.textContent.includes('v') === false, '可用 tab 不写跳过')
  assert.ok(miniTab!.textContent.includes('跳过'), '没检测到的 tab 标「跳过」')
  assert.equal((miniTab as El & { disabled?: boolean }).disabled, true, '没检测到的 tab 不可选')
  assert.ok(String(miniTab!.title).includes('https://platform.minimaxi.com/docs/cli'), 'tab 上要能读到安装地址')

  codexTab!.click()
  await flush()
  const form = byRole('group-agent-form')
  assert.ok(form !== undefined, 'agent 表单要在')
  assert.equal(form!.style.display, 'flex', '可用 tab 点进去要显示表单')
  assert.ok(String(byRole('group-agent-status')!.textContent).includes('v0.9.1'), '状态行显示版本')
  const modelOptions = descendants(byRole('group-agent-model')!).map((node) => node.textContent)
  assert.ok(modelOptions.some((text) => text.includes('Astra（gpt-6.2-astra）')), '模型下拉来自 models')
  const effortOptions = descendants(byRole('group-agent-effort')!).map((node) => node.textContent)
  assert.ok(effortOptions.includes('high'), '档位下拉来自 efforts')
  assert.ok(byRole('group-agent-cwd') !== undefined && byRole('group-agent-name') !== undefined, 'cwd 与名字输入都在')
  assert.equal(String(byRole('group-agent-skip')!.style.cssText).includes('display:none'), true, '可用时跳过说明收起')
})

test('未安装 tab 点不进去：表单不切、提示「跳过 + 原因 + 安装地址」，且**不退回旧单页**（没检测到=跳过，不是回落）', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await openInvite(harness)
  byRole('group-add-section-agent-minimax')!.click()
  await flush(3)
  const form = byRole('group-agent-form')!
  assert.equal(form.style.display, 'none', '不可选的 tab 不许切表单')
  const overlayText = harness.doc.body.textContent
  assert.ok(overlayText.includes('跳过'), '要点明跳过')
  assert.ok(overlayText.includes('platform.minimaxi.com'), '要给出安装地址')
})

test('三个都没检测到：三 tab 都跳过、不回落旧单页、点「加入本群」不许发 invite', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.agentsReply = () => ({
    status: 200,
    body: { ok: true, agents: [
      { agent: 'codex', label: 'Codex', available: false, installHint: 'npm i -g @openai/codex' },
      { agent: 'minimax', label: 'MiniMax', available: false, installHint: 'https://platform.minimaxi.com/docs/cli' },
      { agent: 'qoder', label: 'Qoder', available: false, installHint: 'https://qoder.ai' },
    ] },
  })
  await openInvite(harness)
  for (const agent of ['codex', 'minimax', 'qoder']) {
    const tab = byRole('group-add-section-agent-' + agent)
    assert.ok(tab !== undefined, agent + ' tab 要在（路由在、只是没装）')
    assert.ok(tab!.textContent.includes('跳过'), agent + ' 没检测到要标跳过')
    assert.equal((tab as El & { disabled?: boolean }).disabled, true, agent + ' 没检测到不可选')
  }
  assert.equal(byRole('group-add-section-codex'), undefined, '清单在时**不许**退回旧单页 Codex（没检测到≠旧后端）')
  byRole('group-add-section-agent-qoder')!.click()
  await flush(3)
  const overlayText = harness.doc.body.textContent
  assert.ok(overlayText.includes('https://qoder.ai'), '跳过态带安装地址')
  byRole('group-overlay-ok')!.click()
  await flush(3)
  assert.deepEqual(harness.posts, [], '没有可用 agent 时点加入不许发任何请求')
})

test('invite 请求体：POST /groups/agent/invite，字段 = groupId/agent/cwd/name/model/effort（空 sandbox 不带）', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await openInvite(harness)
  byRole('group-add-section-agent-codex')!.click()
  await flush()
  ;(byRole('group-agent-cwd') as El).value = 'D:/work/proj'
  ;(byRole('group-agent-name') as El).value = '外援乙'
  ;(byRole('group-agent-model') as El).value = 'gpt-6.2-astra'
  ;(byRole('group-agent-effort') as El).value = 'high'
  byRole('group-overlay-ok')!.click()
  await flush()
  const posted = harness.posts.find((row) => row.path === AGENT_INVITE_ROUTE)
  assert.ok(posted, '要走新路由 POST /groups/agent/invite')
  assert.equal(posted!.body.agent, 'codex')
  assert.equal(posted!.body.groupId, 'g-1')
  assert.equal(posted!.body.cwd, 'D:/work/proj')
  assert.equal(posted!.body.name, '外援乙')
  assert.equal(posted!.body.model, 'gpt-6.2-astra')
  assert.equal(posted!.body.effort, 'high')
  assert.equal('sandbox' in posted!.body, false, '空沙箱不带（缺省只有后端一处真源）')
  assert.equal('resumeKey' in posted!.body, false, '没接线程就不带 resumeKey')
})

test('成员徽标：三 agent 都画 ⚡外部 · 模型短名 · sandbox 短名', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await mountOpen(harness)
  const codexRow = created.find((node) => node.getAttribute('data-role') === 'group-member-row' && node.getAttribute('data-member') === 'codex-th1')
  const miniRow = created.find((node) => node.getAttribute('data-role') === 'group-member-row' && node.getAttribute('data-member') === 'mm-1')
  assert.ok(codexRow !== undefined && miniRow !== undefined, '两个外部成员行都要在')
  assert.ok(codexRow!.textContent.includes('⚡外部 · sol · 全开'), 'codex 徽标：' + codexRow!.textContent)
  assert.ok(miniRow!.textContent.includes('⚡外部 · MiniMax-M2 · 限可写根'), 'minimax 徽标同格式：' + miniRow!.textContent)
})

test('右键：minimax 有叫停（走 agent/interrupt）与改策略（走 agent/policy）；没有 codex 专属的改名/看账', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await mountOpen(harness)
  const row = created.find((node) => node.getAttribute('data-role') === 'group-member-row' && node.getAttribute('data-member') === 'mm-1')!
  row.fire('contextmenu', { clientX: 8, clientY: 8 })
  const menu = byRole('group-ctx-menu')!
  const labels = descendants(menu).filter((node) => node.tagName === 'button').map((node) => node.textContent)
  assert.ok(labels.some((label) => label === '叫停当前回合（MiniMax）'), '要有 MiniMax 的叫停')
  assert.ok(labels.some((label) => label.includes('改策略')), '要有改策略')
  assert.equal(labels.some((label) => label.includes('同步 Codex 线程名')), false, '改名是 codex 专属')
  assert.equal(labels.some((label) => label.includes('看账')), false, '看账是 codex 专属')
  buttonIn(menu, '叫停当前回合（MiniMax）')!.click()
  await flush()
  const interrupt = harness.posts.find((row2) => row2.path === AGENT_INTERRUPT_ROUTE)
  assert.ok(interrupt, '叫停要走 /groups/agent/interrupt')
  assert.deepEqual({ ...interrupt!.body }, { groupId: 'g-1', memberId: 'mm-1' })
})

test('回落：/groups/agents 404 ⇒ 不白屏，退回旧单页 Codex（控件 + queue 提交全走旧 CODEX_* 路由）', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.threads = [{ id: 'th1', title: '外援甲' }]
  harness.agentsReply = () => ({ status: 404, body: { ok: false, message: 'not found' } })
  await openInvite(harness)
  assert.equal(byRole('group-add-section-agent-codex'), undefined, '路由不在就不画 agent tab')
  const legacy = byRole('group-add-section-codex')
  assert.ok(legacy !== undefined, '要退回旧单页 Codex 分区')
  legacy!.click()
  await flush()
  const form = byRole('group-codex-cwd')!.parentNode!
  assert.equal(form.style.display, 'flex', '旧 codex 表单要能打开（不白屏）')
  // 旧单页的四件套与两种接法（这条路径在旧宿主上长期无人走，控件缺一个就是白屏级回归）
  for (const role of ['group-codex-model', 'group-codex-effort', 'group-codex-sandbox', 'group-codex-roots', 'group-codex-name', 'group-codex-queue']) {
    assert.ok(byRole(role) !== undefined, '回落单页缺控件：' + role)
  }
  assert.ok(buttonIn(form, '＋ 新建线程') !== undefined && buttonIn(form, '接已有线程') !== undefined, '回落单页仍有两种接法')
  assert.equal(byRole('group-agent-form')!.style.display, 'none', '回落时新表单不出现')
  // 回落路径的提交必须仍打旧 codex/invite（queue 只递话也只在这条路上）
  ;(byRole('group-codex-cwd') as El).value = 'D:/legacy'
  buttonIn(form, '接已有线程')!.click()
  await flush()
  const threadSelect = byRole('group-codex-thread')!
  threadSelect.value = 'th1'
  threadSelect.fire('change')
  ;(byRole('group-codex-queue') as El & { checked?: boolean }).checked = true
  byRole('group-overlay-ok')!.click()
  await flush()
  const legacyPost = harness.posts.find((row) => row.path === '/api/dsh-remote-dafeiyu/groups/codex/invite')
  assert.ok(legacyPost, '回落路径要 POST /groups/codex/invite')
  assert.equal(legacyPost!.body.groupId, 'g-1')
  assert.equal(legacyPost!.body.cwd, 'D:/legacy')
  assert.equal(legacyPost!.body.threadId, 'th1')
  assert.equal(legacyPost!.body.mode, 'queue')
  assert.equal('agent' in legacyPost!.body, false, '旧路由 body 不带 agent（旧后端不认）')
  assert.equal(harness.posts.some((row) => row.path === AGENT_INVITE_ROUTE), false, '回落时不许打新路由')
})

test('路由 parity：面板/纯逻辑的四条新路由 = 契约值；routes.ts 若已加常量则必须一致', () => {
  const ext = read('src/client/ext-agents.ts')
  const routes = read('src/groups/routes.ts')
  const pairs: Array<[string, string, string]> = [
    ['AGENTS_ROUTE', '/api/dsh-remote-dafeiyu/groups/agents', 'GROUPS_AGENTS_ROUTE'],
    ['AGENT_INVITE_ROUTE', '/api/dsh-remote-dafeiyu/groups/agent/invite', 'GROUPS_AGENT_INVITE_ROUTE'],
    ['AGENT_INTERRUPT_ROUTE', '/api/dsh-remote-dafeiyu/groups/agent/interrupt', 'GROUPS_AGENT_INTERRUPT_ROUTE'],
    ['AGENT_POLICY_ROUTE', '/api/dsh-remote-dafeiyu/groups/agent/policy', 'GROUPS_AGENT_POLICY_ROUTE'],
  ]
  for (const [clientName, expected, serverName] of pairs) {
    const got = new RegExp('export const ' + clientName + " = '([^']+)'").exec(ext)?.[1]
    assert.equal(got, expected, '面板路由与冻结契约漂了：' + clientName)
    const server = new RegExp('export const ' + serverName + " = '([^']+)'").exec(routes)?.[1]
    if (server !== undefined) assert.equal(server, expected, 'routes.ts 与服务端契约漂了：' + serverName)
  }
})
