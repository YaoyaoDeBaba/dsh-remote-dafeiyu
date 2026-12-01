/**
 * client/request-dock —— 对话框下方那颗「肥鱼写需求」（2026-12-01）。
 *
 * 形态与 `pill.ts` 那颗状态 pill 同一套：往宿主的 `conversation.composer.dock` 槽位注册一枚条目
 * （id `dafeiyu-request`，order 30，排在 pill(20) 之后、不挤掉别人的），点开就在同一槽位展开
 * 一个小面板：一句提示 + textarea + 「变成需求书」。
 *
 * ## 三条形状上的决定
 *
 * 1. **UI 用 DOM 画，不用 React**（与 pill 同款）：槽位只给一个带 `ref` 的空 `span`，
 *    组件本身只依赖 `createElement`，不向宿主借 hooks——少一个"这一代宿主没给 useState"的
 *    降级分支，也就少一次"面板整块不出现"。
 * 2. **空输入不提交**（在前端就挡）：服务端也会 400，但先发出去再报错等于白跑一趟网络，
 *    而"没填东西"这件事屏幕上当场就能说清。
 * 3. **投递成功才收起并清空**：失败时面板留着、原因写在面板里——否则用户刚敲的那句话就没了。
 *
 * 样式注入必须带 `data-plugin`（宿主按它 claimStyles，见 pill.ts 里 PLUGIN_ID 那段注释），
 * 认领 id 用 `dsh-remote-control`：那是这颗宿主今天真正认的那一个（pill 的样式表就挂在它名下）。
 */
import { resolveHostUrl } from './host-url.js'
import { REQUEST_LAUNCH_ROUTE } from './request-tab.js'
import type { CreateElement } from './pill.js'

/** 槽位与服务端契约：槽位名与 pill 共用同一个（宿主的 composer dock）。 */
export const REQUEST_DOCK_SLOT = 'conversation.composer.dock'
export const REQUEST_DOCK_ID = 'dafeiyu-request'
/** 排在 pill(20) 之后：同槽位里加东西不该挤掉原有的。 */
export const REQUEST_DOCK_ORDER = 30
export const REQUEST_DOCK_LABEL = '肥鱼写需求'
export const REQUEST_DOCK_HINT = '肥鱼写需求：<输入你的需求描述，我帮翻译成专业指令>'
export const REQUEST_SUBMIT_LABEL = '变成需求书'
export const REQUEST_CLOSE_LABEL = '收起'
export const REQUEST_EMPTY_NOTE = '先写一句需求：想做成什么样（一句话也行）'

const STYLE_ID = 'dsh-remote-dafeiyu/request.css'
const PLUGIN_ID = 'dsh-remote-control'

/**
 * 面板样式。**一行一条、用数组拼**而不是模板字符串：这一半的产物是内联进 client 包的，
 * 模板串里出现反引号会把整段截断（pill.ts 在这一点上栽过两次）。
 */
const CSS = [
  '.drc-request-root { position: relative; display: inline-flex; align-items: center; }',
  '.drc-request-entry { appearance: none; font: inherit; font-size: 12px; line-height: 18px;',
  '  padding: 2px 10px; border: 0; border-radius: 999px; background: transparent; color: inherit;',
  '  cursor: pointer; white-space: nowrap; }',
  '.drc-request-entry:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04)); }',
  '.drc-request-entry[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04)); }',
  '.drc-request-panel { position: absolute; bottom: calc(100% + 8px); right: 0; z-index: 30;',
  '  display: none; flex-direction: column; gap: 8px; width: 320px; padding: 10px 12px;',
  '  border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1)); border-radius: 12px;',
  '  background: var(--dsw-specific-tip, var(--dsw-alias-bg-layer-1, #ffffff));',
  '  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06);',
  '  color: var(--dsw-alias-label-primary, #1f2329); font-size: 12px; line-height: 18px; }',
  '.drc-request-hint { margin: 0; color: var(--dsw-alias-label-tertiary, #9aa0a6); }',
  '.drc-request-input { box-sizing: border-box; width: 100%; min-width: 0; padding: 6px 8px;',
  '  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.16)); border-radius: 8px;',
  '  background: var(--dsw-alias-bg-layer-1, #ffffff); color: inherit; font: inherit; resize: vertical; }',
  '.drc-request-actions { display: flex; align-items: center; gap: 8px; }',
  '.drc-request-submit { appearance: none; font: inherit; font-size: 12px; padding: 3px 12px;',
  '  border: 1px solid transparent; border-radius: 8px;',
  '  background: var(--dsw-alias-button-primary-fill, #247bbf);',
  '  color: var(--dsw-alias-label-primary-foreground, #ffffff); cursor: pointer; }',
  '.drc-request-submit:disabled { opacity: 0.6; cursor: default; }',
  '.drc-request-close { appearance: none; font: inherit; font-size: 12px; padding: 3px 10px;',
  '  border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1)); border-radius: 8px;',
  '  background: transparent; color: inherit; cursor: pointer; }',
  '.drc-request-note { margin: 0; color: var(--dsw-alias-label-tertiary, #9aa0a6); }',
  '.drc-request-note[data-kind="failed"] { color: var(--dsw-alias-state-error-primary, #ff4d4f); }',
  '.drc-request-note:empty { display: none; }',
].join('\n')

/** 认样式表那个选择器（写成一个函数：字符串拼接，别在源码里出现模板串）。 */
function styleSelector(): string {
  return 'style[data-plugin-css="' + STYLE_ID + '"]'
}

export interface RequestDockHost {
  slots?: unknown
  get?<T>(name: string, optional?: true): T | undefined
  inject?(names: string[], callback: (scoped: unknown) => void): unknown
  effect?(execute: () => (() => unknown) | void): unknown
}

interface SlotRegistry {
  inject(slotName: string, callback: () => void): unknown
  register(definition: Record<string, unknown>, component: unknown): unknown
  unregister?(definition: Record<string, unknown>): unknown
}

function warn(message: string, error?: unknown): void {
  try {
    console.warn('[dsh-remote-control request] ' + message, error === undefined ? '' : error)
  } catch {
    /* 控制台也可能不可用 */
  }
}

function isSlots(value: unknown): value is SlotRegistry {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.inject === 'function' && typeof record.register === 'function'
}

function pickSlots(source: unknown): SlotRegistry | undefined {
  if (isSlots(source)) return source
  const asGettable = source as { get?: <T>(name: string, optional?: true) => T } | null | undefined
  if (asGettable && typeof asGettable.get === 'function') {
    try {
      const got = asGettable.get<unknown>('slots', true)
      if (isSlots(got)) return got
    } catch {
      /* 这个候选没有该服务 */
    }
  }
  return undefined
}

/** 注入那份样式（幂等；已有的按内容对齐，热更时不会叠出第二张）。 */
export function ensureRequestDockStyle(doc: Document): void {
  try {
    const existing = doc.querySelector(styleSelector()) as HTMLStyleElement | null
    if (existing) {
      existing.textContent = CSS
      // 上一版可能只打了 data-plugin-css：宿主的 claimStyles 只认 data-plugin，补上
      existing.setAttribute('data-plugin', PLUGIN_ID)
      return
    }
    const element = doc.createElement('style')
    element.setAttribute('data-plugin-css', STYLE_ID)
    element.setAttribute('data-plugin', PLUGIN_ID)
    element.textContent = CSS
    const head = doc.head ?? doc.documentElement
    if (head) head.appendChild(element)
  } catch (error) {
    // 样式挂不上只是长得糙，面板照常能点：不许把入口带走
    warn('样式注入失败（入口照样能点）', error)
  }
}

interface DockOptions {
  doc: Document
  fetchImpl?: typeof fetch
  /** 当前会话 id（宿主槽位给的 props；没有就省略，服务端会按"唯一在线会话"解析）。 */
  sessionId?: string
}

/** 在容器里画好那颗入口 + 面板，返回拆掉它们的函数。 */
export function buildRequestDock(host: HTMLElement, options: DockOptions): () => void {
  const doc = options.doc
  const sessionId = String(options.sessionId ?? '')
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))
  ensureRequestDockStyle(doc)

  const root = doc.createElement('span')
  root.className = 'drc-request-root'

  const entry = doc.createElement('button') as HTMLButtonElement
  entry.type = 'button'
  entry.className = 'drc-request-entry'
  entry.setAttribute('data-role', 'dafeiyu-request-entry')
  entry.setAttribute('aria-expanded', 'false')
  entry.setAttribute('title', REQUEST_DOCK_LABEL)
  entry.textContent = REQUEST_DOCK_LABEL

  const panel = doc.createElement('div') as HTMLElement
  panel.className = 'drc-request-panel'
  panel.setAttribute('data-role', 'dafeiyu-request-panel')
  panel.style.display = 'none'

  const hint = doc.createElement('p')
  hint.className = 'drc-request-hint'
  hint.textContent = REQUEST_DOCK_HINT

  const input = doc.createElement('textarea') as HTMLTextAreaElement
  input.className = 'drc-request-input'
  input.setAttribute('data-role', 'dafeiyu-request-input')
  input.setAttribute('rows', '3')
  input.setAttribute('placeholder', '例如：把战斗里的火焰特效做成稀薄灰白、2 秒内散开，不掉帧')

  const actions = doc.createElement('div')
  actions.className = 'drc-request-actions'

  const submit = doc.createElement('button') as HTMLButtonElement
  submit.type = 'button'
  submit.className = 'drc-request-submit'
  submit.setAttribute('data-role', 'dafeiyu-request-submit')
  submit.textContent = REQUEST_SUBMIT_LABEL

  const close = doc.createElement('button') as HTMLButtonElement
  close.type = 'button'
  close.className = 'drc-request-close'
  close.setAttribute('data-role', 'dafeiyu-request-close')
  close.textContent = REQUEST_CLOSE_LABEL

  const note = doc.createElement('p') as HTMLElement
  note.className = 'drc-request-note'
  note.setAttribute('data-role', 'dafeiyu-request-note')

  actions.appendChild(submit)
  actions.appendChild(close)
  panel.appendChild(hint)
  panel.appendChild(input)
  panel.appendChild(actions)
  panel.appendChild(note)
  root.appendChild(entry)
  root.appendChild(panel)
  host.appendChild(root)

  let busy = false
  const setOpen = (open: boolean): void => {
    panel.style.display = open ? 'flex' : 'none'
    entry.setAttribute('aria-expanded', open ? 'true' : 'false')
    if (open) input.focus?.()
  }
  const setNote = (text: string, failed = false): void => {
    note.textContent = text
    if (failed) note.setAttribute('data-kind', 'failed')
    else note.removeAttribute('data-kind')
  }

  const toggle = (): void => {
    setOpen(panel.style.display === 'none')
  }

  const launch = async (): Promise<void> => {
    if (busy) return
    const requirement = String(input.value ?? '').trim()
    // 空输入不提交：先发出去再让服务端 400，等于白跑一趟网络（见文件头第 2 条）
    if (requirement === '') {
      setNote(REQUEST_EMPTY_NOTE, true)
      return
    }
    busy = true
    submit.disabled = true
    setNote('正在投递…')
    let answer: Record<string, unknown> = { ok: false, message: '没有回应' }
    try {
      const response = await fetchImpl(resolveHostUrl(REQUEST_LAUNCH_ROUTE), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-drc-pair': '1' },
        // 带上宿主给的会话 id（有就带）：多会话同时在线时服务端靠它决定投给谁
        body: JSON.stringify(sessionId === '' ? { requirement } : { requirement, sessionId }),
      })
      answer = (await response.json()) as Record<string, unknown>
    } catch {
      answer = { ok: false, message: '请求没发出去（宿主可能没在跑）' }
    }
    busy = false
    submit.disabled = false
    if (answer.ok === true) {
      // 成功才收起并清空：失败时用户刚敲的那句话要留着
      input.value = ''
      setNote('')
      setOpen(false)
      return
    }
    setNote('投递失败：' + String(answer.message ?? answer.error ?? '未知原因'), true)
  }

  const onEntryClick = (event?: { stopPropagation?: () => void }): void => {
    event?.stopPropagation?.()
    toggle()
  }
  const onSubmitClick = (): void => {
    void launch()
  }
  const onCloseClick = (): void => {
    setOpen(false)
  }
  const onInputKeydown = (event?: {
    key?: string
    keyCode?: number
    ctrlKey?: boolean
    metaKey?: boolean
    preventDefault?: () => void
  }): void => {
    // Ctrl/Cmd+Enter 提交；单独回车留给换行（一句话需求也可能写两行）
    const isEnter = event?.key === 'Enter' || event?.keyCode === 13
    if (isEnter && (event?.ctrlKey === true || event?.metaKey === true)) {
      event?.preventDefault?.()
      void launch()
    }
  }

  entry.addEventListener('click', onEntryClick)
  submit.addEventListener('click', onSubmitClick)
  close.addEventListener('click', onCloseClick)
  input.addEventListener('keydown', onInputKeydown)

  return () => {
    try {
      entry.removeEventListener('click', onEntryClick)
      submit.removeEventListener('click', onSubmitClick)
      close.removeEventListener('click', onCloseClick)
      input.removeEventListener('keydown', onInputKeydown)
    } catch {
      /* 事件摘不掉不影响拆节点 */
    }
    try {
      root.remove()
    } catch {
      /* 节点已经不在文档里也无所谓 */
    }
  }
}

/**
 * 注册进宿主槽位。返回拆掉这个入口的函数；返回 `undefined` 表示没挂上
 * （没 createElement）——调用方只关心它不外抛。
 *
 * 与 `mountPill` 同一条降级路径：先软探测 `ctx.slots` / `ctx.get('slots', true)`，
 * 再挂一条 `ctx.inject(['slots'], …)` 等它晚到。每一步抛错都只留一行 warn。
 */
export function mountRequestDock(
  ctx: RequestDockHost,
  createElement: CreateElement | undefined,
  /**
   * 槽位没给 sessionId 时用它回落（2026-12-01）。
   *
   * 症状：多会话同时在线时，点「变成需求书」报「有 N 个在线会话，没法确定投给哪一个」。
   * 槽位 props 里不一定带 sessionId（宿主版本差异），而页面自己知道「现在看的是哪条」。
   * 传进来的是 resolveCurrentSession(ctx)（main.ts 已有一份三条兜底的实现）。
   */
  resolveSession?: () => string | undefined,
): (() => void) | undefined {
  if (typeof createElement !== 'function') {
    warn('装载器给不出 react：「肥鱼写需求」入口不会出现')
    return undefined
  }
  let cleanup: (() => void) | undefined
  let registered: SlotRegistry | undefined
  let definition: Record<string, unknown> | undefined
  let stopped = false

  const disposeEntry = (): void => {
    if (cleanup) {
      try {
        cleanup()
      } catch (error) {
        warn('拆入口失败（已吞掉）', error)
      }
      cleanup = undefined
    }
    // 槽位服务若支持注销就一起退：不支持时宿主整页卸载会带走这份注册
    try {
      if (registered && definition && typeof registered.unregister === 'function') registered.unregister(definition)
    } catch {
      /* 注销失败不影响页面 */
    }
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    disposeEntry()
    try {
      const doc = (globalThis as { document?: Document }).document
      doc?.querySelector?.(styleSelector())?.remove()
    } catch {
      /* 样式表不在也无所谓 */
    }
  }

  let mounted = false
  const mount = (slots: SlotRegistry): void => {
    if (mounted || stopped) return
    // 宿主给的会话 id（槽位 props）：有就带上，多会话同时在线时服务端靠它决定投给谁。
    let sessionId = ''
    let hostElement: HTMLElement | undefined
    const attach = (node: unknown): void => {
      const element = node as HTMLElement | null
      if (element && typeof element.appendChild === 'function' && element.ownerDocument) {
        if (cleanup) return
        hostElement = element
        cleanup = buildRequestDock(element, { doc: element.ownerDocument, sessionId })
      } else if (cleanup) {
        cleanup()
        cleanup = undefined
        hostElement = undefined
      }
    }
    // ref 回调必须是稳定身份（与 pill 同一条理由：每次渲染都换一个函数会让节点一闪一闪）；
    // sessionId 在渲染时读一次，变了就重建入口（换会话时输入框里的草稿跟着清掉，这是对的）。
    const component = (props?: unknown): unknown => {
      const record = props !== null && typeof props === 'object' ? (props as Record<string, unknown>) : {}
      // 槽位给了就用槽位的；没给就问页面「现在是哪条会话」，别让服务端去猜。
      let next = typeof record.sessionId === 'string' ? record.sessionId : ''
      if (next === '' && resolveSession !== undefined) {
        try {
          next = String(resolveSession() ?? '')
        } catch {
          next = ''
        }
      }
      if (next !== sessionId) {
        sessionId = next
        if (cleanup && hostElement) {
          cleanup()
          cleanup = undefined
          cleanup = buildRequestDock(hostElement, { doc: hostElement.ownerDocument, sessionId })
        }
      }
      return createElement('span', { ref: attach })
    }
    mounted = true
    definition = { name: REQUEST_DOCK_SLOT, id: REQUEST_DOCK_ID, order: REQUEST_DOCK_ORDER, inject: () => ({}) }
    try {
      slots.inject(REQUEST_DOCK_SLOT, () => {
        try {
          slots.register(definition as Record<string, unknown>, component)
        } catch (error) {
          warn('槽位注册失败（「肥鱼写需求」入口不出现）', error)
        }
      })
      registered = slots
    } catch (error) {
      mounted = false
      warn('槽位注入失败（「肥鱼写需求」入口不出现）', error)
    }
  }

  let early: SlotRegistry | undefined
  try {
    early = pickSlots(ctx.slots) ?? (ctx.get ? pickSlots(ctx.get('slots', true)) : undefined)
  } catch {
    /* 这一代宿主没这个服务名，或读它就是抛 */
  }
  if (early) mount(early)

  if (!mounted) {
    try {
      ctx.inject?.(['slots'], ((...args: unknown[]) => {
        for (const candidate of [...args, ctx]) {
          const found = pickSlots(candidate)
          if (found) {
            mount(found)
            return
          }
        }
      }) as never)
    } catch (error) {
      warn('ctx.inject 口不可用：slots 再晚到也没人补挂', error)
    }
  }

  // 宿主统一卸载（整页关掉 / 插件停用）时同样拆掉，避免事件打到一个死面板上
  try {
    ctx.effect?.(() => () => {
      stop()
    })
  } catch {
    /* 没有 effect 口就不登记卸载：宿主整页卸载会带走这份入口 */
  }

  return stop
}
