/**
 * codex-panel-200.test —— 群面板「加人分区 / 外部成员右键 / 玫红名字 / 归档过滤」（2026-12-08，200 拍板②③④⑤）。
 *
 * 怎么测：src/client/** 是浏览器半，node 侧 import 不到 ⇒ 照 groups-panel-announcement.test.ts 那一套，
 * esbuild 把**真源码**打成自包含脚本丢进 node:vm，配一份进程内假 DOM + 假 fetch（零网络）。
 *
 * 钉的是：
 * · 「+加入」弹层里两个分区可见，默认 DSH；切到外部 Codex 出现「＋ 新建线程／接已有线程」，
 *   queue 勾选**只在已有线程选了之后**才可点；来回切分区不丢已填的 cwd / 显示名；
 * · 外部成员右键＝改名（同步线程名）/改身份备注/移出群（＋叫停与看账），**没有头像项、没有任命群主**；
 *   DSH 成员右键仍带头像项（反向判据）；
 * · 外部成员名字 #ff00ff 在成员列表、消息发送者、@ 候选三处一字不差；DSH 成员不染色；
 * · 加人选择器滤掉归档会话（state:'archived' 与 archived:true 两种口径）；
 *   「接已有线程」下拉再滤一次归档线程（服务端漏了也不显示）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const PANEL_SOURCE = fileURLToPath(new URL('../../src/client/groups-panel.ts', import.meta.url))

/* ────────────────────────── 假 DOM（只做群面板真正用到的那一小撮） ────────────────────────── */

interface FakeEvent {
  stopPropagation: () => void
  preventDefault: () => void
  target?: unknown
  key?: string
  ctrlKey?: boolean
  metaKey?: boolean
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
  style: Record<string, string> = {}
  childNodes: El[] = []
  parentNode: El | undefined = undefined
  attributes: Record<string, string> = {}
  listeners: Record<string, Array<(event: FakeEvent) => void>> = {}
  scrollTop = 0
  scrollHeight = 0
  offsetWidth = 0
  offsetHeight = 0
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

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value)
  }

  getAttribute(name: string): string | undefined {
    return this.attributes[name]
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

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 900, height: 640 }
  }

  /** 模拟一次点击。 */
  click(): void {
    this.fire('click', { target: this })
  }

  /** 模拟一次事件（input / change / contextmenu 共用）。 */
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
    createElement: (tag: string): El => {
      const node = new El(tag)
      created.push(node)
      return node
    },
    createTextNode: (text: string): El => {
      const node = new El('#text')
      node.textContent = text
      return node
    },
    addEventListener: (type: string, handler: (event: FakeEvent) => void): void => {
      docListeners[type] = [...(docListeners[type] ?? []), handler]
    },
    removeEventListener: (type: string, handler: (event: FakeEvent) => void): void => {
      docListeners[type] = (docListeners[type] ?? []).filter((one) => one !== handler)
    },
    querySelectorAll: (selector: string): El[] => {
      const id = selector.startsWith('#') ? selector.slice(1) : ''
      if (id === '') return []
      return created.filter((node) => node.id === id)
    },
  }
}

type FakeDocument = ReturnType<typeof createDocument>

/* ────────────────────────── 假宿主（fetch 桩 + 零定时器） ────────────────────────── */

const LIST_ROUTE = '/api/dsh-remote-dafeiyu/groups'
const SESSIONS_ROUTE = '/api/dsh-remote-dafeiyu/groups/sessions'
const CODEX_THREADS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/threads'
const REMOVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/remove'
const CODEX_RENAME_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/rename'

interface MemberRow {
  sessionId: string
  name?: string
  role?: string
  kind?: 'codex'
  codex?: { threadId: string; cwd: string; transport: 'daemon'; mode?: 'live' | 'queue' }
}

interface GroupRow {
  id: string
  name: string
  ownerName?: string
  announcement?: string
  members: MemberRow[]
  entries?: Array<{ at: number; kind: string; from: string; text: string; targets?: string[] }>
}

interface Harness {
  sandbox: Record<string, unknown>
  doc: FakeDocument
  groups: GroupRow[]
  sessions: Array<{ id: string; title?: string; state?: string; archived?: boolean }>
  threads: Array<{ id: string; title?: string; cwd?: string; archived?: boolean }>
  posts: Array<{ path: string; body: Record<string, unknown> }>
  fetched: string[]
}

function makeHarness(): Harness {
  const doc = createDocument()
  const storage = new Map<string, string>()
  const harness: Harness = { sandbox: {}, doc, groups: [], sessions: [], threads: [], posts: [], fetched: [] }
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
      const href = String(url)
      const route = href.replace(/^https?:\/\/[^/]+/, '')
      harness.fetched.push(route)
      let body: Record<string, unknown> = {}
      try {
        body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      } catch { body = {} }
      const reply = (value: unknown): unknown => ({ status: 200, json: async () => value })
      if (init?.body !== undefined) harness.posts.push({ path: route.split('?')[0]!, body })
      if (route.startsWith(CODEX_THREADS_ROUTE)) return reply({ ok: true, threads: harness.threads })
      if (route.startsWith(SESSIONS_ROUTE)) return reply({ ok: true, sessions: harness.sessions })
      if (route.startsWith(LIST_ROUTE + '/messages')) {
        const groupId = /groupId=([^&]+)/.exec(route)?.[1] ?? ''
        const group = harness.groups.find((row) => row.id === decodeURIComponent(groupId))
        return reply({ ok: true, messages: group?.entries ?? [] })
      }
      if (route.startsWith(LIST_ROUTE)) return reply({ ok: true, groups: harness.groups })
      if (route.startsWith(REMOVE_ROUTE)) {
        // 模拟后端：只删成员关系，线程列表不动（线程保留）
        for (const group of harness.groups) {
          if (group.id !== body.groupId) continue
          group.members = group.members.filter((member) => member.sessionId !== body.sessionId)
        }
        return reply({ ok: true })
      }
      if (route.startsWith(CODEX_RENAME_ROUTE)) {
        for (const group of harness.groups) {
          if (group.id !== body.groupId) continue
          for (const member of group.members) if (member.sessionId === body.memberId) member.name = String(body.name ?? '')
        }
        return reply({ ok: true })
      }
      return reply({ ok: true })
    },
    setTimeout: (): number => 0,
    clearTimeout: (): void => undefined,
    setInterval: (): number => 0,
    clearInterval: (): void => undefined,
  }
  vm.createContext(harness.sandbox)
  return harness
}

interface PanelModule {
  mountGroupsPanel: (deps: { getCurrentSession: () => string | undefined }) => {
    open: () => void
    close: () => void
    destroy: () => void
  }
}

async function loadPanelModule(harness: Harness): Promise<PanelModule> {
  const esbuild = (await import('esbuild')) as {
    build: (options: Record<string, unknown>) => Promise<{ outputFiles?: Array<{ text: string }> }>
  }
  const built = await esbuild.build({
    entryPoints: [PANEL_SOURCE],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'GroupsPanel',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
  })
  const bundle = built.outputFiles?.[0]?.text ?? ''
  assert.ok(bundle.length > 500, 'esbuild 没产出面板脚本（entry 或依赖解析出问题了）')
  vm.runInContext(bundle, harness.sandbox)
  const exported = (harness.sandbox as Record<string, unknown>).GroupsPanel as PanelModule | undefined
  assert.ok(exported && typeof exported.mountGroupsPanel === 'function', 'bundle 没有导出 mountGroupsPanel')
  return exported
}

async function flush(rounds = 12): Promise<void> {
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

const GROUP: GroupRow = {
  id: 'g-1',
  name: '联调',
  ownerName: '我',
  members: [
    { sessionId: 'session-me', name: '我' },
    { sessionId: 'codex-th1', name: '外援甲', kind: 'codex', codex: { threadId: 'th1', cwd: 'D:/proj', transport: 'daemon' } },
  ],
  entries: [
    { at: 1, kind: 'agent', from: 'codex-th1', text: '外部成员说的话' },
    { at: 2, kind: 'agent', from: 'session-me', text: '我说的话' },
  ],
}

async function mountOpen(harness: Harness): Promise<ReturnType<PanelModule['mountGroupsPanel']>> {
  const module = await loadPanelModule(harness)
  const panel = module.mountGroupsPanel({ getCurrentSession: () => 'session-me' })
  panel.open()
  await flush()
  return panel
}

async function openInvite(harness: Harness): Promise<void> {
  byRole('group-add-member')!.click()
  await flush()
}

function memberRow(sessionId: string): El {
  const row = created.find((node) => node.getAttribute('data-role') === 'group-member-row' && node.getAttribute('data-member') === sessionId)
  assert.ok(row, '找不到成员行 ' + sessionId)
  return row!
}

function openMemberMenu(sessionId: string): El {
  memberRow(sessionId).fire('contextmenu', { clientX: 8, clientY: 8 })
  const menu = byRole('group-ctx-menu')
  assert.ok(menu !== undefined && menu!.style.display === 'block', '右键要弹出菜单')
  return menu!
}

/* ────────────────────────── ② 加人分区 ────────────────────────── */

test('② 分区入口：「+加入」里 DSH 会话 / 外部 Codex 两区可见，默认 DSH；切过去出现新建/接已有线程', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.threads = [{ id: 'th1', title: '外援甲' }, { id: 'th2', title: '另一个' }]
  await mountOpen(harness)
  await openInvite(harness)

  const dshBtn = byRole('group-add-section-dsh')
  const codexBtn = byRole('group-add-section-codex')
  assert.ok(dshBtn !== undefined && codexBtn !== undefined, '两个分区按钮都要在（199 的 display:none 必须解封）')
  assert.equal(dshBtn!.parentNode!.style.display, 'flex', '加人弹层里分区条要可见')
  const form = byRole('group-codex-cwd')!.parentNode!
  assert.match(String(form.style.cssText), /display:none/, '默认在 DSH 分区：Codex 表单收起')

  codexBtn!.click()
  await flush()
  assert.equal(byRole('group-codex-cwd')!.parentNode!.style.display, 'flex', '切到外部 Codex 分区要显示表单')
  assert.ok(buttonIn(byRole('group-codex-cwd')!.parentNode!, '＋ 新建线程') !== undefined, '要有「＋ 新建线程」')
  assert.ok(buttonIn(byRole('group-codex-cwd')!.parentNode!, '接已有线程') !== undefined, '要有「接已有线程」')
})

test('② queue 勾选只在「接已有线程」并选中线程后可用；新建线程档一直是灰的', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.threads = [{ id: 'th1', title: '外援甲' }]
  await mountOpen(harness)
  await openInvite(harness)
  byRole('group-add-section-codex')!.click()
  await flush()

  const queue = byRole('group-codex-queue') as El & { disabled: boolean }
  assert.equal(queue.disabled, true, '新建线程档 queue 必须不可点')
  byRole('group-codex-mode-existing')!.click()
  await flush()
  const select = byRole('group-codex-thread')!
  assert.equal(queue.disabled, true, '还没选线程时 queue 仍然不可点')
  select.value = 'th1'
  select.fire('change')
  assert.equal(queue.disabled, false, '选了已有线程 → queue 可点')
  byRole('group-codex-mode-new')!.click()
  assert.equal(queue.disabled, true, '切回新建线程 → queue 又变灰（新建一律 live）')
})

test('② 分区来回切不丢已填内容（cwd / 显示名原样保留）', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.threads = []
  await mountOpen(harness)
  await openInvite(harness)
  byRole('group-add-section-codex')!.click()
  await flush()
  const cwd = byRole('group-codex-cwd')!
  const name = byRole('group-codex-name')!
  cwd.value = 'D:/work/proj'
  name.value = '外援乙'
  byRole('group-add-section-dsh')!.click()
  byRole('group-add-section-codex')!.click()
  await flush()
  assert.equal(cwd.value, 'D:/work/proj', '分区切换不许清掉 cwd')
  assert.equal(name.value, '外援乙', '分区切换不许清掉显示名')
})

/* ────────────────────────── ③ 右键菜单 ────────────────────────── */

test('③ 外部成员右键：改名（同步线程名）/改身份备注/移出群；**没有头像项、没有任命群主**', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await mountOpen(harness)
  const menu = openMemberMenu('codex-th1')
  const labels = descendants(menu).filter((node) => node.tagName === 'button').map((node) => node.textContent)
  assert.ok(labels.some((label) => label.includes('改名') && label.includes('同步 Codex 线程名')), '要有改名（两边同步）')
  assert.ok(labels.some((label) => label.includes('改身份备注')), '要有改身份备注')
  assert.ok(labels.some((label) => label.includes('移出本群')), '要有移出群')
  assert.ok(labels.some((label) => label.includes('看账')), '199 的看账入口不许丢')
  assert.equal(labels.some((label) => label.includes('头像')), false, '头像入口对外部成员隐藏')
  assert.equal(labels.some((label) => label.includes('任命为群主')), false, '外部成员不能被任命群主')
})

test('③ 反向：DSH 成员右键仍有头像入口，且没有「改名（同步 Codex 线程名）」', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await mountOpen(harness)
  const menu = openMemberMenu('session-me')
  const labels = descendants(menu).filter((node) => node.tagName === 'button').map((node) => node.textContent)
  assert.ok(labels.some((label) => label.includes('设置头像')), 'DSH 成员头像入口照旧')
  assert.ok(labels.some((label) => label.includes('任命为群主')), 'DSH 成员仍可任命群主')
  assert.equal(labels.some((label) => label.includes('同步 Codex 线程名')), false, 'DSH 成员没有 Codex 改名项')
})

test('③ 移出外部成员：POST /groups/remove（成员关系），提示线程保留；线程列表仍在', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.threads = [{ id: 'th1', title: '外援甲' }]
  await mountOpen(harness)
  const menu = openMemberMenu('codex-th1')
  buttonIn(menu, '移出本群')!.click()
  await flush()
  const removed = harness.posts.find((row) => row.path === REMOVE_ROUTE)
  assert.ok(removed, '要 POST /groups/remove')
  assert.deepEqual(removed!.body, { groupId: 'g-1', sessionId: 'codex-th1' }, '只拆成员关系，不带线程动作')
  assert.ok(created.some((node) => node.textContent.includes('Codex 线程保留，未归档未删除')), '提示要写清线程保留')
  assert.equal(harness.fetched.some((route) => /thread\/(delete|archive)/.test(route)), false, '不许删/归档线程')
  assert.equal(harness.threads.some((row) => row.id === 'th1'), true, '线程还在（只是不在群里了）')
})

/* ────────────────────────── ④ 玫红名字 ────────────────────────── */

test('④ #ff00ff 三处一字不差：成员列表 / 消息发送者 / @ 候选；DSH 成员不染色', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  await mountOpen(harness)

  const row = memberRow('codex-th1')
  const candidates = descendants(row).filter((node) => node.textContent.includes('⚡外部'))
  const nameRow = candidates[candidates.length - 1]
  assert.ok(nameRow, '成员行要有外部徽标（夹具自检）')
  assert.match(String(nameRow!.style.cssText), /color:#ff00ff/, '成员列表里外部成员名字玫红')

  const sender = created.find((node) => node.tagName === 'span' && node.textContent === '外援甲')
  assert.ok(sender, '消息发送者标签要在')
  assert.match(String(sender!.style.cssText), /color:#ff00ff/, '消息流发送者标签玫红')

  const input = created.find((node) => node.tagName === 'textarea')
  assert.ok(input, '输入框要在（夹具自检）')
  input!.value = '@外'
  input!.fire('input')
  await flush(3)
  const atItem = created.find((node) => node.tagName === 'button' && node.textContent.includes('外援甲'))
  assert.ok(atItem, '@ 候选里要有外部成员')
  assert.match(String(atItem!.style.cssText), /color:#ff00ff/, '@ 候选里外部成员名字玫红')

  const meRow = memberRow('session-me')
  const meName = descendants(meRow).find((node) => node.textContent === '我')
  assert.ok(meName, 'DSH 成员行要在')
  assert.equal(String(meName!.style.cssText).includes('#ff00ff'), false, 'DSH 成员颜色不变')
})

/* ────────────────────────── ⑤ 归档过滤 ────────────────────────── */

test('⑤ 加人选择器滤掉归档会话（state:archived 与 archived:true 两种口径）', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.sessions = [
    { id: 'session-a', title: '在用会话', state: 'idle' },
    { id: 'session-old', title: '归档会话', state: 'archived' },
    { id: 'session-x', title: '次口径归档', archived: true },
  ]
  await mountOpen(harness)
  await openInvite(harness)
  const pickText = harness.doc.body.textContent
  assert.ok(pickText.includes('在用会话'), '正常会话要在选择器里')
  assert.equal(pickText.includes('归档会话'), false, 'state:archived 的会话不许出现')
  assert.equal(pickText.includes('次口径归档'), false, 'archived:true 的会话不许出现')
})

test('⑤ 「接已有线程」下拉再滤一次归档线程（服务端漏了也不显示）', async () => {
  const harness = makeHarness()
  harness.groups = [JSON.parse(JSON.stringify(GROUP))]
  harness.threads = [{ id: 'th1', title: '活的线程' }, { id: 'th-dead', title: '归档线程', archived: true }]
  await mountOpen(harness)
  await openInvite(harness)
  byRole('group-add-section-codex')!.click()
  await flush()
  byRole('group-codex-mode-existing')!.click()
  await flush()
  const select = byRole('group-codex-thread')!
  const options = descendants(select).map((node) => node.textContent)
  assert.ok(options.some((text) => text.includes('活的线程')), '非归档线程要在下拉里')
  assert.equal(options.some((text) => text.includes('归档线程')), false, '归档线程不许出现在选择器')
})
