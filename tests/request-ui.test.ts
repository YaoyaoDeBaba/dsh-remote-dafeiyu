/**
 * request-ui —— 「肥鱼写需求」两个浏览器面入口的判据（2026-12-01）。
 *
 * 钉四件事：
 *   ① 对话框那颗入口（`request-dock.ts`）注册进 `conversation.composer.dock` 的
 *      definition：槽位名 / id `dafeiyu-request` / order 30 / 按钮文案「肥鱼写需求」；
 *   ② 设置页那一栏（`request-tab.ts`）的**字段名与默认值**就是服务端契约那一套
 *      （executor=agent、effort=high、四段全勾、draftAfter=false）；
 *   ③ 点「变成需求书」只提交 `{ requirement }`，空串一个字节都不发；
 *   ④ 宿主回的 config 缺字段 / 是脏值时，这一栏退回默认值、不崩。
 *
 * 怎么测：`src/client/**` 是浏览器半（node 侧 tsconfig 没有 DOM lib、import 不进来），
 * 所以照 `groups-panel-announcement.test.ts` 那一套——esbuild 把**真源码**打成自包含脚本
 * 丢进 node:vm，配一份进程内假 DOM + 假 fetch（零网络）；设置栏那边再传一个**假
 * createElement**，把组件返回的树当数据检查（不起浏览器、不跑 React）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const SRC_CLIENT = fileURLToPath(new URL('../../src/client/', import.meta.url))
const CONFIG_ROUTE = '/api/dsh-remote-dafeiyu/request/config'
const LAUNCH_ROUTE = '/api/dsh-remote-dafeiyu/request/launch'

/* ────────────────────────── 假 DOM（只做这颗入口真正用到的那一小撮） ────────────────────────── */

interface FakeEvent {
  stopPropagation: () => void
  preventDefault: () => void
  target?: unknown
  key?: string
  ctrlKey?: boolean
  metaKey?: boolean
}

class El {
  tagName: string
  className = ''
  type = ''
  value = ''
  disabled = false
  style: Record<string, string> = {}
  childNodes: El[] = []
  parentNode: El | undefined = undefined
  attributes: Record<string, string> = {}
  listeners: Record<string, Array<(event: FakeEvent) => void>> = {}
  ownerDocument: FakeDocument | undefined = undefined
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
    node.ownerDocument = this.ownerDocument
    this.childNodes.push(node)
    return node
  }

  remove(): void {
    const parent = this.parentNode
    if (parent === undefined) return
    parent.childNodes = parent.childNodes.filter((one) => one !== this)
    this.parentNode = undefined
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value)
  }

  getAttribute(name: string): string | undefined {
    return this.attributes[name]
  }

  removeAttribute(name: string): void {
    delete this.attributes[name]
  }

  addEventListener(type: string, handler: (event: FakeEvent) => void): void {
    this.listeners[type] = [...(this.listeners[type] ?? []), handler]
  }

  removeEventListener(type: string, handler: (event: FakeEvent) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((one) => one !== handler)
  }

  focus(): void {
    /* 假 DOM：焦点没有可观测效果 */
  }

  /** 模拟一次点击（判据里点入口 / 变成需求书 / 收起）。 */
  click(): void {
    const event: FakeEvent = { stopPropagation: () => undefined, preventDefault: () => undefined, target: this }
    for (const handler of this.listeners['click'] ?? []) handler(event)
  }
}

interface FakeDocument {
  head: El
  body: El
  documentElement: El
  baseURI: string
  createElement: (tag: string) => El
  querySelector: (selector: string) => El | null
  addEventListener: () => void
  removeEventListener: () => void
}

function createDocument(): FakeDocument {
  const head = new El('head')
  const body = new El('body')
  const documentElement = new El('html')
  documentElement.appendChild(head)
  documentElement.appendChild(body)
  const doc: FakeDocument = {
    head,
    body,
    documentElement,
    baseURI: 'http://127.0.0.1:49962/',
    createElement: (tag: string): El => {
      const node = new El(tag)
      node.ownerDocument = doc
      return node
    },
    // 只认我们真正会用到的那个选择器：style[data-plugin-css="…"]（与 ensureRequestDockStyle 一致）
    querySelector: (selector: string): El | null => {
      const match = /^style\[data-plugin-css="(.+)"\]$/.exec(selector)
      if (match === null) return null
      const wanted = match[1]
      return head.childNodes.find((node) => node.tagName === 'style' && node.getAttribute('data-plugin-css') === wanted) ?? null
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }
  for (const node of [head, body, documentElement]) node.ownerDocument = doc
  return doc
}

/* ────────────────────────── 假宿主（fetch 桩 + 零定时器） ────────────────────────── */

interface Harness {
  sandbox: Record<string, unknown>
  doc: FakeDocument
  configPosts: Array<Record<string, unknown>>
  launchPosts: Array<Record<string, unknown>>
  config: Record<string, unknown>
  models: Array<{ id: string; label: string }>
  configReply: Record<string, unknown>
  launchReply: Record<string, unknown>
}

function makeHarness(): Harness {
  const doc = createDocument()
  const harness: Harness = {
    sandbox: {},
    doc,
    configPosts: [],
    launchPosts: [],
    config: {},
    models: [],
    configReply: { ok: true },
    launchReply: { ok: true, delivered: true },
  }
  const reply = (value: unknown): unknown => ({ status: 200, json: async () => value })
  harness.sandbox = {
    console: { log: () => undefined, warn: () => undefined, error: () => undefined },
    document: doc,
    window: { addEventListener: () => undefined, removeEventListener: () => undefined },
    fetch: async (url: unknown, init?: { method?: string; body?: unknown }): Promise<unknown> => {
      const href = String(url)
      const path = href.replace(/^https?:\/\/[^/]+/, '')
      let body: Record<string, unknown> = {}
      try {
        body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      } catch {
        body = {}
      }
      if (path === CONFIG_ROUTE) {
        if (init?.method === 'POST') {
          harness.configPosts.push(body)
          return reply({ ...harness.configReply, config: { ...body } })
        }
        return reply({ ok: true, config: harness.config, models: harness.models })
      }
      if (path === LAUNCH_ROUTE) {
        harness.launchPosts.push(body)
        return reply(harness.launchReply)
      }
      return reply({ ok: false, message: '不该请求这个地址：' + path })
    },
    setTimeout: (): number => 0,
    clearTimeout: (): void => undefined,
    setInterval: (): number => 0,
    clearInterval: (): void => undefined,
  }
  vm.createContext(harness.sandbox)
  return harness
}

interface RequestModule {
  buildRequestTab: (options: Record<string, unknown>) => ((props?: unknown) => unknown) | undefined
  mountRequestDock: (ctx: unknown, createElement: unknown) => (() => void) | undefined
  DEFAULT_REQUEST_CONFIG: Record<string, unknown>
  normalizeRequestConfig: (input: unknown) => Record<string, unknown>
  REQUEST_CONFIG_ROUTE: string
  REQUEST_LAUNCH_ROUTE: string
  REQUEST_DOCK_SLOT: string
  REQUEST_DOCK_ID: string
  REQUEST_DOCK_ORDER: number
  REQUEST_DOCK_LABEL: string
  REQUEST_SUBMIT_LABEL: string
  REQUEST_DOCK_HINT: string
}

async function loadModule(harness: Harness): Promise<RequestModule> {
  const esbuild = (await import('esbuild')) as {
    build: (options: Record<string, unknown>) => Promise<{ outputFiles?: Array<{ text: string }> }>
  }
  const entry = [
    'export { buildRequestTab, DEFAULT_REQUEST_CONFIG, normalizeRequestConfig, REQUEST_CONFIG_ROUTE, REQUEST_LAUNCH_ROUTE } from "./request-tab.ts"',
    'export { mountRequestDock, REQUEST_DOCK_ID, REQUEST_DOCK_ORDER, REQUEST_DOCK_LABEL, REQUEST_DOCK_SLOT, REQUEST_SUBMIT_LABEL, REQUEST_DOCK_HINT } from "./request-dock.ts"',
  ].join('\n')
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: SRC_CLIENT, sourcefile: 'request-ui-entry.ts', loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'RequestUI',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
  })
  const bundle = built.outputFiles?.[0]?.text ?? ''
  assert.ok(bundle.length > 500, 'esbuild 没产出脚本（entry 或依赖解析出问题了）')
  vm.runInContext(bundle, harness.sandbox)
  const exported = (harness.sandbox as Record<string, unknown>).RequestUI as RequestModule | undefined
  assert.ok(exported && typeof exported.buildRequestTab === 'function', 'bundle 没有导出 buildRequestTab')
  assert.ok(typeof exported.mountRequestDock === 'function', 'bundle 没有导出 mountRequestDock')
  return exported
}

/** 让 promise 链跑完（渲染 / fetch → 重画）。 */
async function flush(rounds = 10): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/* ────────────────────────── 设置栏：假 createElement + 假 hooks ────────────────────────── */

interface VNode {
  type?: unknown
  props: Record<string, any>
}

function h(type: unknown, props: Record<string, any> = {}): VNode {
  return { type, props }
}

function collect(node: unknown, out: VNode[] = []): VNode[] {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collect(item, out)
    return out
  }
  const element = node as VNode
  out.push(element)
  collect(element.props?.children, out)
  return out
}

/** vm 里造出来的对象与宿主字面量不是一个 realm 的原型：比之前先剥成纯 JSON。 */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value))
}

function field(nodes: VNode[], name: string, value?: string): VNode | undefined {
  return nodes.find((node) => {
    if (node.props['data-field'] !== name) return false
    if (value === undefined) return true
    return node.props.value === value
  })
}

function stageBox(nodes: VNode[], key: string): VNode | undefined {
  return nodes.find((node) => node.type === 'input' && node.props['data-stage'] === key)
}

function buttonLabeled(nodes: VNode[], label: string): VNode | undefined {
  return nodes.find((node) => node.type === 'button' && node.props.children === label)
}

/** 最小 hooks 运行时：useState / useEffect 按调用顺序编号，setState 之后异步重画一次。 */
function createRuntime() {
  const state: unknown[] = []
  const ran: boolean[] = []
  let cursor = 0
  let effects: Array<() => void> = []
  let tree: unknown
  let scheduled = false
  let currentComponent: (props?: unknown) => unknown = () => null
  const draw = (component: (props?: unknown) => unknown): void => {
    currentComponent = component
    cursor = 0
    effects = []
    tree = component({})
    const pending = effects
    effects = []
    for (const effect of pending) effect()
  }
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    setImmediate(() => {
      scheduled = false
      draw(currentComponent)
    })
  }
  const hooks = {
    useState<S>(initial: S): [S, (next: S) => void] {
      const index = cursor
      cursor += 1
      if (!(index in state)) state[index] = initial
      return [
        state[index] as S,
        (next: S) => {
          state[index] = next
          schedule()
        },
      ]
    },
    useEffect(effect: () => void | (() => void), _deps?: unknown[]): void {
      const index = cursor
      cursor += 1
      if (ran[index] !== true) {
        ran[index] = true
        effects.push(effect)
      }
    },
  }
  return { hooks, draw, current: () => tree }
}

async function mountTab(harness: Harness): Promise<{ runtime: ReturnType<typeof createRuntime>; nodes: () => VNode[] }> {
  const module = await loadModule(harness)
  const runtime = createRuntime()
  const component = module.buildRequestTab({ createElement: h, hooks: runtime.hooks })
  assert.ok(component, 'buildRequestTab 没给出组件（假 hooks 不满足形状？）')
  runtime.draw(component as (props?: unknown) => unknown)
  await flush()
  return { runtime, nodes: () => collect(runtime.current()) }
}

/* ────────────────────────── 判据 ────────────────────────── */

test('路由常量与服务端契约逐字一致（拼错 = 按钮点了没反应而日志全绿）', async () => {
  const harness = makeHarness()
  const module = await loadModule(harness)
  assert.equal(module.REQUEST_CONFIG_ROUTE, CONFIG_ROUTE)
  assert.equal(module.REQUEST_LAUNCH_ROUTE, LAUNCH_ROUTE)
})

test('① dock 条目：槽位 / id / order / 文案都对，并且样式注入带 data-plugin', async () => {
  const harness = makeHarness()
  const module = await loadModule(harness)
  const container = harness.doc.createElement('span')
  const registered: Array<{ definition: Record<string, unknown>; component: () => unknown }> = []
  const ctx = {
    slots: {
      inject: (_name: string, callback: () => void) => callback(),
      register: (definition: Record<string, unknown>, component: () => unknown) => {
        registered.push({ definition, component })
      },
    },
    effect: (execute: () => () => unknown) => execute(),
  }
  const stop = module.mountRequestDock(ctx, h)
  assert.equal(typeof stop, 'function', '挂上了就要能拆掉')
  assert.equal(registered.length, 1, '往 composer dock 注册一枚条目')
  const definition = registered[0]!.definition
  assert.equal(definition.name, 'conversation.composer.dock')
  assert.equal(definition.id, 'dafeiyu-request')
  assert.equal(definition.order, 30, '排在 pill(20) 之后：同槽位加东西不该挤掉原有的')
  assert.equal(module.REQUEST_DOCK_LABEL, '肥鱼写需求')

  // 宿主渲染这个条目 → 把容器交给 ref，面板才建出来
  const component = registered[0]!.component() as VNode
  ;(component.props.ref as (node: unknown) => void)(container)
  const root = container.childNodes.find((node) => node.className === 'drc-request-root')
  assert.ok(root, '入口要挂在槽位容器里（根节点 drc-request-root）')
  const entry = root!.childNodes.find((node) => node.getAttribute('data-role') === 'dafeiyu-request-entry')
  assert.ok(entry, '入口按钮要建出来')
  assert.equal(entry!.textContent, '肥鱼写需求', '按钮文案')
  const panel = root!.childNodes.find((node) => node.getAttribute('data-role') === 'dafeiyu-request-panel')
  assert.ok(panel, '面板要建出来')
  assert.equal(panel!.style.display, 'none', '默认收起')
  const textarea = panel!.childNodes.find((node) => node.tagName === 'textarea')
  assert.ok(textarea, '面板里要有 textarea')
  const submit = panel!.childNodes
    .flatMap((node) => node.childNodes)
    .find((node) => node.getAttribute('data-role') === 'dafeiyu-request-submit')
  assert.equal(submit?.textContent, '变成需求书')
  assert.ok(panel!.textContent.includes('肥鱼写需求：<输入你的需求描述'), '面板首行要有一句提示')

  const style = harness.doc.head.childNodes.find((node) => node.tagName === 'style')
  assert.ok(style, '样式要注入 head')
  assert.equal(style!.getAttribute('data-plugin'), 'dsh-remote-control', '宿主认领样式靠它')
  assert.equal(style!.getAttribute('data-plugin-css'), 'dsh-remote-dafeiyu/request.css')

  // 点入口展开；再点收起
  entry!.click()
  assert.equal(panel!.style.display, 'flex', '点入口 = 展开面板')
  entry!.click()
  assert.equal(panel!.style.display, 'none')

  stop!()
  assert.equal(container.childNodes.length, 0, 'stop() 要把入口与面板一起摘掉')
})

test('② 设置栏：字段名与默认值 = executor agent / effort high / 四段全勾 / draftAfter false', async () => {
  const harness = makeHarness()
  const module = await loadModule(harness)
  const defaults = module.DEFAULT_REQUEST_CONFIG
  assert.deepEqual(
    Object.keys(defaults).sort(),
    ['draftAfter', 'effort', 'executor', 'model', 'stages'],
    '字段名是服务端契约（RequestConfig），不许改名',
  )
  assert.equal(defaults.executor, 'agent', '默认会话 agent 亲自跑')
  assert.equal(defaults.effort, 'high')
  assert.equal(defaults.draftAfter, false, '默认不跑初版')
  assert.deepEqual(plain(defaults.stages), { reality: true, domain: true, frontier: true, env: true }, '四段默认全勾')
  assert.deepEqual(
    Object.keys(defaults.stages as Record<string, unknown>),
    ['reality', 'domain', 'frontier', 'env'],
    'stages 的键名也是契约',
  )

  const { nodes } = await mountTab(harness)
  const all = nodes()
  const radios = all.filter((node) => node.type === 'input' && node.props.type === 'radio')
  assert.deepEqual(
    radios.map((node) => node.props.value),
    ['agent', 'subagent'],
  )
  assert.equal(radios[0]?.props.checked, true, '渲染出来默认选中的也是 agent')
  assert.equal(field(all, 'effort')?.props.value, 'high')
  assert.deepEqual(
    all.filter((node) => node.type === 'input' && typeof node.props['data-stage'] === 'string').map((node) => node.props['data-stage']),
    ['reality', 'domain', 'frontier', 'env'],
    '四段按 A→B→C→D 排',
  )
  for (const key of ['reality', 'domain', 'frontier', 'env']) {
    assert.equal(stageBox(all, key)?.props.checked, true, key + ' 默认勾上')
  }
  assert.equal(stageBox(all, 'reality')?.props.disabled, true, 'A 现实是必选')
  assert.equal(stageBox(all, 'domain')?.props.disabled, true, 'B 专业是必选')
  assert.equal(stageBox(all, 'frontier')?.props.disabled, false, 'C 可以关')
  assert.equal(field(all, 'draftAfter')?.props.checked, false)
  const model = field(all, 'model')
  assert.equal(model?.props.value, '')
  assert.equal(model?.props.disabled, true, '执行者是 agent 时模型下拉置灰……')
  assert.equal(field(all, 'model', ''), model, '……但当前值仍然显示（空 = 用默认）')
})

test('②b 保存：POST 全套字段，成功显示「已保存」', async () => {
  const harness = makeHarness()
  const { runtime, nodes } = await mountTab(harness)
  assert.equal(harness.configPosts.length, 0, '打开这一栏不该写盘')
  const save = buttonLabeled(nodes(), '保存')
  assert.ok(save, '要有保存按钮')
  ;(save!.props.onClick as () => void)()
  await flush()
  assert.equal(harness.configPosts.length, 1)
  assert.deepEqual(harness.configPosts[0], {
    executor: 'agent',
    model: '',
    effort: 'high',
    stages: { reality: true, domain: true, frontier: true, env: true },
    draftAfter: false,
  })
  assert.ok(
    nodes().some((node) => node.props.children === '已保存'),
    '保存成功要显示「已保存」：' + nodes().map((node) => String(node.props.children ?? '')).join(' | '),
  )
  assert.ok(runtime.current() !== undefined, '渲染树还在（这一栏没被卸载）')
})

test('②c 保存失败：把服务端 message 显示出来（不静默）', async () => {
  const harness = makeHarness()
  harness.configReply = { ok: false, message: '配置写不进去：磁盘只读' }
  const { nodes } = await mountTab(harness)
  ;(buttonLabeled(nodes(), '保存')!.props.onClick as () => void)()
  await flush()
  const texts = nodes().map((node) => String(node.props.children ?? ''))
  assert.ok(
    texts.some((text) => text.includes('配置写不进去：磁盘只读')),
    '失败原因必须显示服务端原话：' + texts.join(' | '),
  )
  assert.ok(!texts.includes('已保存'), '失败时不许显示「已保存」')
})

test('③ launch：点「变成需求书」只提交 requirement；空串不提交', async () => {
  const harness = makeHarness()
  const module = await loadModule(harness)
  const container = harness.doc.createElement('span')
  const registered: Array<{ definition: Record<string, unknown>; component: () => unknown }> = []
  const ctx = {
    slots: {
      inject: (_name: string, callback: () => void) => callback(),
      register: (definition: Record<string, unknown>, component: () => unknown) => registered.push({ definition, component }),
    },
  }
  module.mountRequestDock(ctx, h)
  const component = registered[0]!.component() as VNode
  ;(component.props.ref as (node: unknown) => void)(container)
  const root = container.childNodes.find((node) => node.className === 'drc-request-root')!
  const panel = root.childNodes.find((node) => node.getAttribute('data-role') === 'dafeiyu-request-panel')!
  const textarea = panel.childNodes.find((node) => node.tagName === 'textarea') as El
  const submit = panel.childNodes
    .flatMap((node) => node.childNodes)
    .find((node) => node.getAttribute('data-role') === 'dafeiyu-request-submit')!
  const note = panel.childNodes.find((node) => node.getAttribute('data-role') === 'dafeiyu-request-note')!

  // 空输入（含只有空白）：一个字节都不发，并在面板里说清楚
  textarea.value = '   '
  submit.click()
  await flush(4)
  assert.equal(harness.launchPosts.length, 0, '空输入不许提交')
  assert.match(note.textContent, /先写一句需求/)

  // 正常提交：请求体只有 requirement，首尾空白去掉
  textarea.value = '  给战斗加个火焰特效，别掉帧  '
  submit.click()
  await flush()
  assert.equal(harness.launchPosts.length, 1)
  assert.deepEqual(harness.launchPosts[0], { requirement: '给战斗加个火焰特效，别掉帧' })
  assert.equal(panel.style.display, 'none', '成功后收起')
  assert.equal(textarea.value, '', '成功后清空')

  // 失败：面板不收起、原因写在面板里、用户那句话还在
  // （成功那一次已经把面板收起了，先按入口再展开——真实交互也是这么走）
  const entry = root.childNodes.find((node) => node.getAttribute('data-role') === 'dafeiyu-request-entry')!
  entry.click()
  harness.launchReply = { ok: false, message: '没有可投递的会话' }
  textarea.value = '再翻译一条'
  submit.click()
  await flush()
  assert.equal(harness.launchPosts.length, 2)
  assert.equal(panel.style.display, 'flex', '失败时面板留着')
  assert.equal(textarea.value, '再翻译一条', '失败时别把用户敲的字清掉')
  assert.ok(note.textContent.includes('没有可投递的会话'), '失败原因要显示：' + note.textContent)
})

test('④ config 响应缺字段 / 是脏值：退回默认值，不崩', async () => {
  const harness = makeHarness()
  harness.config = { effort: 'nonsense', stages: { frontier: 'no' }, executor: 42 }
  const module = await loadModule(harness)
  // 纯函数层：空对象 / null / 字符串都退回同一套默认
  for (const input of [{}, null, 'whatever', { stages: null }]) {
    assert.deepEqual(plain(module.normalizeRequestConfig(input)), plain(module.DEFAULT_REQUEST_CONFIG), '归一化兜底：' + String(input))
  }
  // A/B 是必选：显式 false 也钉回 true（界面不给取消，屏幕与服务端读到的必须是同一套）
  const normalized = module.normalizeRequestConfig({ stages: { reality: false, domain: false, frontier: false, env: true } })
  assert.deepEqual(plain(normalized.stages), { reality: true, domain: true, frontier: false, env: true })

  // 渲染层：GET 回脏 config 也不许抛，控件落回默认值
  const { nodes } = await mountTab(harness)
  const all = nodes()
  assert.equal(field(all, 'effort')?.props.value, 'high')
  assert.equal(field(all, 'model')?.props.value, '')
  assert.equal(field(all, 'draftAfter')?.props.checked, false)
  for (const key of ['reality', 'domain', 'frontier', 'env']) {
    assert.equal(stageBox(all, key)?.props.checked, true, key + ' 在脏值下也落回默认（勾上）')
  }
})

test('④b config 有值 / 模型清单：控件跟着服务端走（agent→subagent 时模型可选）', async () => {
  const harness = makeHarness()
  harness.config = {
    executor: 'subagent',
    model: 'deepseek/flash',
    effort: 'max',
    stages: { reality: true, domain: true, frontier: true, env: false },
    draftAfter: true,
  }
  harness.models = [
    { id: 'deepseek/pro', label: 'DeepSeek Pro' },
    { id: 'deepseek/flash', label: 'DeepSeek Flash' },
  ]
  const { nodes } = await mountTab(harness)
  const all = nodes()
  const radios = all.filter((node) => node.type === 'input' && node.props.type === 'radio')
  assert.equal(radios.find((node) => node.props.value === 'subagent')?.props.checked, true)
  const model = field(all, 'model')
  assert.equal(model?.props.value, 'deepseek/flash')
  assert.notEqual(model?.props.disabled, true, 'executor=subagent 时模型下拉可选')
  // Array.from 而不是 children.map：children 是 vm 那个 realm 里的数组，map 出来的还是 vm 数组
  const modelOptions = Array.from(model!.props.children as VNode[], (node) => node.props.value)
  assert.deepEqual(
    modelOptions,
    ['', 'deepseek/pro', 'deepseek/flash'],
    '模型选项来自 GET 的 models（前面留一格「用默认」）',
  )
  assert.equal(field(all, 'effort')?.props.value, 'max')
  assert.equal(field(all, 'draftAfter')?.props.checked, true)
  assert.equal(stageBox(all, 'env')?.props.checked, false, 'D 环境关掉要如实显示')
})
