/**
 * client/toolbox-dock —— 聊天框下方「工具 · 6/6」按钮 + 向上弹出的小面板。
 *
 * 形态照 burn-dock.ts：槽位只给一个带 ref 的空 span，DOM 自己造；
 * 不向宿主借 hooks（状态轮询/读写走本插件自己的回环路由）。
 * 面板按会话隔离：只改当前会话的关闭清单，服务端负责把它落成 agent 的工具遮罩。
 */
import { resolveHostUrl } from './host-url.js'
import type { CreateElement } from './pill.js'

export const TOOLBOX_DOCK_SLOT = 'conversation.composer.dock'
export const TOOLBOX_DOCK_ID = 'dafeiyu-toolbox'
export const TOOLBOX_DOCK_ORDER = 26
export const TOOLBOX_LABEL = '工具'
export const TOOLBOX_STATE_ROUTE = '/api/dsh-remote-dafeiyu/toolbox/state'
export const TOOLBOX_TOGGLE_ROUTE = '/api/dsh-remote-dafeiyu/toolbox/toggle'

const STYLE_ID = 'dsh-remote-dafeiyu/toolbox.css'
const PLUGIN_ID = 'dsh-remote-control'

const CSS = [
  '.dafeiyu-toolbox-wrap { position: relative; display: inline-flex; align-items: center; margin: 2px 0 4px; }',
  '.dafeiyu-toolbox-btn { appearance: none; display: inline-flex; align-items: center; gap: 6px;',
  '  font: 12px/1.2 "Microsoft YaHei", system-ui, sans-serif; color: var(--dsw-alias-label-secondary, #5b6472);',
  '  background: var(--dsw-alias-bg-secondary, rgba(120, 130, 145, 0.12));',
  '  border: 1px solid var(--dsw-alias-border-l2, rgba(120, 130, 145, 0.35));',
  '  border-radius: 999px; padding: 4px 12px; cursor: pointer; white-space: nowrap;',
  '  transition: all 0.14s; user-select: none; }',
  '.dafeiyu-toolbox-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));',
  '  color: var(--dsw-alias-label-primary, #1f2328); }',
  '.dafeiyu-toolbox-btn:disabled { opacity: 0.6; cursor: default; }',
  '.dafeiyu-toolbox-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%;',
  '  background: var(--dsw-alias-state-success-primary, #22c55e); flex: 0 0 auto; }',
  '.dafeiyu-toolbox-btn.partial .dafeiyu-toolbox-dot { background: #f59e0b; }',
  '.dafeiyu-toolbox-btn.dim .dafeiyu-toolbox-dot { background: var(--dsw-alias-label-tertiary, #9ca3af); }',
  '.dafeiyu-toolbox-caret { font-size: 10px; opacity: 0.7; line-height: 1; }',
  '.dafeiyu-toolbox-panel { position: fixed; left: 16px; bottom: 80px; width: 356px; max-width: calc(100vw - 16px);',
  '  max-height: min(480px, calc(100vh - 96px)); overflow-y: auto; box-sizing: border-box; display: none;',
  '  background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary, #1f2328);',
  '  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 14px;',
  '  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18); padding: 14px; z-index: 2147483000;',
  '  font: 12px/1.45 "Microsoft YaHei", system-ui, sans-serif; }',
  '.dafeiyu-toolbox-panel.open { display: block; }',
  '.dafeiyu-toolbox-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 10px; }',
  '.dafeiyu-toolbox-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }',
  '.dafeiyu-toolbox-sub { margin-top: 2px; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8a94a6); }',
  '.dafeiyu-toolbox-close { appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-tertiary, #8a94a6);',
  '  cursor: pointer; font-size: 16px; line-height: 1; padding: 0 2px; }',
  '.dafeiyu-toolbox-close:hover { color: var(--dsw-alias-label-primary, #1f2328); }',
  '.dafeiyu-toolbox-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }',
  '.dafeiyu-toolbox-card { position: relative; appearance: none; display: flex; flex-direction: column; align-items: stretch;',
  '  gap: 5px; padding: 10px 10px 9px; min-height: 92px; box-sizing: border-box; text-align: left; cursor: pointer;',
  '  color: inherit; background: var(--dsw-alias-bg-layer-1, #ffffff);',
  '  border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.09)); border-radius: 10px; transition: all 0.14s; }',
  '.dafeiyu-toolbox-card:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04)); }',
  '.dafeiyu-toolbox-card.on { border-color: var(--dsw-alias-brand-primary, #2563eb);',
  '  background: var(--dsw-alias-bg-surface-row, rgba(37, 99, 235, 0.06));',
  '  box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary, #2563eb); }',
  '.dafeiyu-toolbox-card:disabled { opacity: 0.65; cursor: default; }',
  '.dafeiyu-toolbox-card-top { display: flex; align-items: center; gap: 6px; width: 100%; }',
  '.dafeiyu-toolbox-icon { font-size: 16px; line-height: 1; flex: 0 0 auto; }',
  '.dafeiyu-toolbox-name { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; color: inherit; line-height: 1.3; }',
  '.dafeiyu-toolbox-check { flex: 0 0 auto; width: 16px; height: 16px; border-radius: 50%; box-sizing: border-box;',
  '  border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.25)); color: transparent; font-size: 11px;',
  '  line-height: 14px; text-align: center; }',
  '.dafeiyu-toolbox-card.on .dafeiyu-toolbox-check { color: #ffffff; border-color: var(--dsw-alias-brand-primary, #2563eb);',
  '  background: var(--dsw-alias-brand-primary, #2563eb); }',
  '.dafeiyu-toolbox-desc { font-size: 11px; line-height: 1.4; color: var(--dsw-alias-label-secondary, #5b6472); }',
  '.dafeiyu-toolbox-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: auto; font-size: 10.5px;',
  '  color: var(--dsw-alias-label-tertiary, #8a94a6); }',
  '.dafeiyu-toolbox-badge { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 10px;',
  '  background: var(--dsw-alias-bg-secondary, rgba(120, 130, 145, 0.12)); color: var(--dsw-alias-label-secondary, #5b6472); }',
  '.dafeiyu-toolbox-used { color: var(--dsw-alias-brand-primary, #2563eb); }',
  '.dafeiyu-toolbox-foot { display: flex; align-items: center; gap: 6px; margin-top: 12px; flex-wrap: wrap; }',
  '.dafeiyu-toolbox-foot-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));',
  '  background: transparent; color: var(--dsw-alias-label-secondary, #5b6472); border-radius: 8px; padding: 4px 9px;',
  '  cursor: pointer; font: 11px/1.3 "Microsoft YaHei", system-ui, sans-serif; }',
  '.dafeiyu-toolbox-foot-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05)); color: var(--dsw-alias-label-primary, #1f2328); }',
  '.dafeiyu-toolbox-foot-btn:disabled { opacity: 0.55; cursor: default; }',
  '.dafeiyu-toolbox-hint { width: 100%; margin-top: 2px; font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8a94a6); }',
  '.dafeiyu-toolbox-error { color: var(--dsw-alias-state-danger-primary, #dc2626); font-size: 11px; margin-top: 8px; }',
  '.dafeiyu-toolbox-loading { color: var(--dsw-alias-label-tertiary, #8a94a6); font-size: 11px; padding: 8px 0; }',
].join('\n')

interface ToolboxGroupMeta {
  id: string
  label: string
  description?: string
  icon?: string
  gate?: string
  badge?: string
  toolCount?: number
  skillCount?: number
}

interface ToolboxUsageEntry {
  count?: number
  lastAt?: string
}

interface ToolboxState {
  groups: ToolboxGroupMeta[]
  disabled: string[]
  usage: Record<string, ToolboxUsageEntry>
}

export interface ToolboxDockHost {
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
    console.warn('[dsh-remote-control toolbox] ' + message, error === undefined ? '' : error)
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
  const gettable = source as { get?: <T>(name: string, optional?: true) => T } | null | undefined
  if (gettable && typeof gettable.get === 'function') {
    try {
      const got = gettable.get<unknown>('slots', true)
      if (isSlots(got)) return got
    } catch {
      /* 这个候选没有该服务 */
    }
  }
  return undefined
}

export function ensureToolboxStyle(doc: Document): void {
  try {
    const existing = doc.getElementById(STYLE_ID) as HTMLStyleElement | null
    if (existing) {
      existing.textContent = CSS
      existing.setAttribute('data-plugin', PLUGIN_ID)
      return
    }
    const style = doc.createElement('style')
    style.id = STYLE_ID
    style.setAttribute('data-plugin', PLUGIN_ID)
    style.textContent = CSS
    ;(doc.head ?? doc.documentElement).appendChild(style)
  } catch {
    /* 样式注入失败不该挡住功能 */
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data = (await response.json()) as unknown
    return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function asState(j: Record<string, unknown>): ToolboxState | undefined {
  if (j.ok !== true) return undefined
  const groups = Array.isArray(j.groups)
    ? (j.groups as unknown[]).filter(
        (g): g is ToolboxGroupMeta =>
          g !== null && typeof g === 'object' && typeof (g as Record<string, unknown>).id === 'string',
      )
    : []
  const disabled = Array.isArray(j.disabled)
    ? (j.disabled as unknown[]).filter((x): x is string => typeof x === 'string')
    : []
  const usage =
    j.usage !== null && typeof j.usage === 'object' && !Array.isArray(j.usage)
      ? (j.usage as Record<string, ToolboxUsageEntry>)
      : {}
  return { groups, disabled, usage }
}

/** 造「工具」按钮 + 面板 DOM；状态从宿主读，按会话存。 */
function buildToolbox(root: HTMLElement, sessionId: string): () => void {
  const doc = root.ownerDocument
  const win = doc.defaultView
  let state: ToolboxState = { groups: [], disabled: [], usage: {} }
  let loaded = false
  let busy = false
  let open = false
  let error = ''
  let alive = true

  const wrap = doc.createElement('span')
  wrap.className = 'dafeiyu-toolbox-wrap'
  const btn = doc.createElement('button')
  btn.type = 'button'
  btn.className = 'dafeiyu-toolbox-btn'
  btn.setAttribute('data-role', 'toolbox-toggle')
  const dot = doc.createElement('span')
  dot.className = 'dafeiyu-toolbox-dot'
  const label = doc.createElement('span')
  label.className = 'dafeiyu-toolbox-label'
  label.textContent = TOOLBOX_LABEL
  const caret = doc.createElement('span')
  caret.className = 'dafeiyu-toolbox-caret'
  caret.textContent = '▾'
  btn.appendChild(dot)
  btn.appendChild(label)
  btn.appendChild(caret)
  const panel = doc.createElement('div')
  panel.className = 'dafeiyu-toolbox-panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', '本对话可用工具')
  wrap.appendChild(btn)
  wrap.appendChild(panel)
  root.appendChild(wrap)

  const enabledCount = (): number =>
    Math.max(0, state.groups.length - state.disabled.filter((id) => state.groups.some((g) => g.id === id)).length)

  const paintButton = (): void => {
    const total = state.groups.length
    const offCount = total > 0 ? total - enabledCount() : 0
    label.textContent = loaded && total > 0 ? TOOLBOX_LABEL + ' · ' + (total - offCount) + '/' + total : TOOLBOX_LABEL
    btn.classList.toggle('partial', loaded && offCount > 0)
    btn.classList.toggle('dim', loaded && total > 0 && enabledCount() === 0)
    btn.disabled = busy || sessionId === ''
    btn.title =
      sessionId === ''
        ? '拿不到当前会话 id（插槽没给 sessionId），工具面板无法按会话生效'
        : '点开选择本对话允许模型使用的工具组（仅当前会话，下一模型步骤生效）'
  }

  const positionPanel = (): void => {
    if (!win) return
    try {
      const rect = btn.getBoundingClientRect()
      const width = panel.offsetWidth || 356
      const maxLeft = Math.max(8, win.innerWidth - width - 8)
      const left = Math.max(8, Math.min(rect.left, maxLeft))
      const bottom = Math.max(8, win.innerHeight - rect.top + 8)
      panel.style.left = left + 'px'
      panel.style.bottom = bottom + 'px'
    } catch {
      /* 位置算不出就用 CSS 默认值 */
    }
  }

  const sendToggle = async (payload: Record<string, unknown>): Promise<void> => {
    if (busy) return
    busy = true
    error = ''
    paintButton()
    try {
      const res = await fetch(resolveHostUrl(TOOLBOX_TOGGLE_ROUTE), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-drc-pair': '1' },
        body: JSON.stringify({ sessionId, ...payload }),
      })
      const j = await readJson(res)
      const next = asState(j)
      if (next) {
        state = next
        loaded = true
      } else {
        error = '操作失败：' + String(j.error ?? '未知')
      }
    } catch (e: unknown) {
      error = '操作失败：' + String((e as Error)?.message ?? e)
    } finally {
      busy = false
      if (alive) paint()
    }
  }

  const loadState = async (): Promise<void> => {
    if (sessionId === '') {
      loaded = true
      paint()
      return
    }
    try {
      const res = await fetch(resolveHostUrl(TOOLBOX_STATE_ROUTE + '?sessionId=' + encodeURIComponent(sessionId)), {
        cache: 'no-store',
        headers: { 'x-drc-pair': '1' },
      })
      const j = await readJson(res)
      const next = asState(j)
      if (next) {
        state = next
        loaded = true
      } else {
        error = '读状态失败：' + String(j.error ?? '未知')
      }
    } catch (e: unknown) {
      error = '读状态失败：' + String((e as Error)?.message ?? e)
    } finally {
      if (alive) paint()
    }
  }

  const renderPanel = (): void => {
    const scrollTop = panel.scrollTop
    panel.textContent = ''
    const head = doc.createElement('div')
    head.className = 'dafeiyu-toolbox-head'
    const titleBox = doc.createElement('div')
    const title = doc.createElement('div')
    title.className = 'dafeiyu-toolbox-title'
    title.textContent = '本对话可用工具'
    const sub = doc.createElement('div')
    sub.className = 'dafeiyu-toolbox-sub'
    sub.textContent = '仅当前会话生效 · 取消勾选后模型看不到也调不动'
    titleBox.appendChild(title)
    titleBox.appendChild(sub)
    const closer = doc.createElement('button')
    closer.type = 'button'
    closer.className = 'dafeiyu-toolbox-close'
    closer.textContent = '×'
    closer.title = '收起'
    closer.addEventListener('click', (ev: MouseEvent): void => {
      ev.preventDefault()
      ev.stopPropagation()
      closePanel()
    })
    head.appendChild(titleBox)
    head.appendChild(closer)
    panel.appendChild(head)

    if (!loaded && state.groups.length === 0) {
      const loading = doc.createElement('div')
      loading.className = 'dafeiyu-toolbox-loading'
      loading.textContent = '加载中…'
      panel.appendChild(loading)
      return
    }

    const grid = doc.createElement('div')
    grid.className = 'dafeiyu-toolbox-grid'
    for (const group of state.groups) {
      const enabled = !state.disabled.includes(group.id)
      const card = doc.createElement('button')
      card.type = 'button'
      card.className = 'dafeiyu-toolbox-card' + (enabled ? ' on' : '')
      card.setAttribute('data-group', group.id)
      card.setAttribute('role', 'checkbox')
      card.setAttribute('aria-checked', enabled ? 'true' : 'false')
      card.disabled = busy || sessionId === ''
      const top = doc.createElement('div')
      top.className = 'dafeiyu-toolbox-card-top'
      const icon = doc.createElement('span')
      icon.className = 'dafeiyu-toolbox-icon'
      icon.textContent = group.icon || '🔧'
      const name = doc.createElement('span')
      name.className = 'dafeiyu-toolbox-name'
      name.textContent = group.label
      const check = doc.createElement('span')
      check.className = 'dafeiyu-toolbox-check'
      check.textContent = '✓'
      top.appendChild(icon)
      top.appendChild(name)
      top.appendChild(check)
      card.appendChild(top)
      if (group.description) {
        const desc = doc.createElement('div')
        desc.className = 'dafeiyu-toolbox-desc'
        desc.textContent = group.description
        card.appendChild(desc)
      }
      const meta = doc.createElement('div')
      meta.className = 'dafeiyu-toolbox-meta'
      if (group.badge) {
        const badge = doc.createElement('span')
        badge.className = 'dafeiyu-toolbox-badge'
        badge.textContent = group.badge
        meta.appendChild(badge)
      }
      if ((group.toolCount ?? 0) > 0) {
        const count = doc.createElement('span')
        count.textContent = String(group.toolCount) + ' 个工具'
        meta.appendChild(count)
      }
      const use = state.usage[group.id]
      if (use && typeof use.count === 'number' && use.count > 0) {
        const used = doc.createElement('span')
        used.className = 'dafeiyu-toolbox-used'
        used.textContent = '本次已用 ' + use.count + ' 次'
        meta.appendChild(used)
      }
      if (meta.childNodes.length > 0) card.appendChild(meta)
      card.addEventListener('click', (ev: MouseEvent): void => {
        ev.preventDefault()
        ev.stopPropagation()
        if (busy) return
        void sendToggle({ groupId: group.id, enabled: !enabled })
      })
      grid.appendChild(card)
    }
    panel.appendChild(grid)

    const foot = doc.createElement('div')
    foot.className = 'dafeiyu-toolbox-foot'
    const allOff = state.groups.length > 0 && state.disabled.length >= state.groups.length
    const allOn = state.disabled.length === 0
    const mkFoot = (text: string, titleText: string, disabled: boolean, fn: () => void): HTMLButtonElement => {
      const b = doc.createElement('button')
      b.type = 'button'
      b.className = 'dafeiyu-toolbox-foot-btn'
      b.textContent = text
      b.title = titleText
      b.disabled = busy || disabled || sessionId === ''
      b.addEventListener('click', (ev: MouseEvent): void => {
        ev.preventDefault()
        ev.stopPropagation()
        if (!busy) fn()
      })
      return b
    }
    foot.appendChild(mkFoot('全开', '本对话全部工具组都允许', allOn, () => void sendToggle({ disabled: [] })))
    foot.appendChild(
      mkFoot(
        '全关',
        '本对话关闭全部工具组',
        allOff,
        () => void sendToggle({ disabled: state.groups.map((g) => g.id) }),
      ),
    )
    foot.appendChild(mkFoot('恢复默认', '恢复为默认（全部开启）', allOn, () => void sendToggle({ disabled: [] })))
    const hint = doc.createElement('div')
    hint.className = 'dafeiyu-toolbox-hint'
    hint.textContent = '修改后从下一模型步骤生效；不改其它会话。'
    foot.appendChild(hint)
    panel.appendChild(foot)
    if (error !== '') {
      const err = doc.createElement('div')
      err.className = 'dafeiyu-toolbox-error'
      err.textContent = error
      panel.appendChild(err)
    }
    panel.scrollTop = scrollTop
  }

  const paint = (): void => {
    if (!alive) return
    paintButton()
    if (open) {
      renderPanel()
      positionPanel()
    }
  }

  const closePanel = (): void => {
    if (!open) return
    open = false
    panel.classList.remove('open')
    btn.setAttribute('aria-expanded', 'false')
    paintButton()
  }

  const openPanel = (): void => {
    if (open || sessionId === '') return
    open = true
    error = ''
    panel.classList.add('open')
    btn.setAttribute('aria-expanded', 'true')
    renderPanel()
    positionPanel()
    if (!loaded) void loadState()
  }

  btn.setAttribute('aria-expanded', 'false')
  paintButton()
  if (sessionId !== '') void loadState()

  btn.addEventListener('click', (ev: MouseEvent): void => {
    ev.preventDefault()
    ev.stopPropagation()
    if (open) closePanel()
    else openPanel()
  })

  const onDocPointerDown = (ev: Event): void => {
    if (!open) return
    const target = ev.target as Node | null
    if (target && (wrap.contains(target) || panel.contains(target))) return
    closePanel()
  }
  const onDocKeyDown = (ev: KeyboardEvent): void => {
    if (open && (ev.key === 'Escape' || ev.key === 'Esc')) closePanel()
  }
  const onWindowChange = (): void => {
    if (open) positionPanel()
  }
  try {
    doc.addEventListener('pointerdown', onDocPointerDown, true)
    doc.addEventListener('keydown', onDocKeyDown, true)
    win?.addEventListener('resize', onWindowChange)
    win?.addEventListener('scroll', onWindowChange, true)
  } catch {
    /* 无事件接口的环境（测试夹具）里照样可用 */
  }

  return (): void => {
    alive = false
    try {
      doc.removeEventListener('pointerdown', onDocPointerDown, true)
      doc.removeEventListener('keydown', onDocKeyDown, true)
      win?.removeEventListener('resize', onWindowChange)
      win?.removeEventListener('scroll', onWindowChange, true)
    } catch {
      /* 已没了 */
    }
    try {
      wrap.remove()
    } catch {
      /* 已没了 */
    }
  }
}

/**
 * 挂载工具面板（聊天框下方的「工具」按钮 + 弹出面板）。返回清理函数；undefined 表示没挂上。
 */
export function mountToolbox(
  ctx: ToolboxDockHost,
  createElement: CreateElement | undefined,
  resolveSession?: () => string | undefined,
): (() => void) | undefined {
  if (typeof createElement !== 'function') {
    warn('装载器给不出 react：「工具面板」入口不会出现')
    return undefined
  }
  const cleanups: Array<() => void> = []
  let stopped = false

  const mountSlot = (slotName: string, id: string, order: number, component: unknown): void => {
    let mounted = false
    const definition: Record<string, unknown> = { name: slotName, id, order, inject: () => ({}) }
    const doMount = (slots: SlotRegistry): void => {
      if (mounted || stopped) return
      mounted = true
      try {
        slots.inject(slotName, () => {
          try {
            const disposer = slots.register(definition, component)
            if (typeof disposer === 'function') cleanups.push(disposer as () => void)
          } catch (error) {
            warn('槽位注册失败（' + id + '）：', error)
          }
        })
      } catch (error) {
        mounted = false
        warn('槽位注入失败（' + id + '）：', error)
      }
    }
    let early: SlotRegistry | undefined
    try {
      early = pickSlots(ctx.slots) ?? (ctx.get ? pickSlots(ctx.get('slots', true)) : undefined)
    } catch {
      /* 宿主服务名不同 */
    }
    if (early) doMount(early)
    if (!mounted) {
      try {
        ctx.inject?.(['slots'], ((...args: unknown[]) => {
          for (const candidate of [...args, ctx]) {
            const found = pickSlots(candidate)
            if (found) {
              doMount(found)
              return
            }
          }
        }) as never)
      } catch (error) {
        warn('ctx.inject 不可用：slots 晚到没人补挂', error)
      }
    }
  }

  let dockSessionId = ''
  let dockCleanup: (() => void) | undefined
  let dockHost: HTMLElement | undefined
  const attachDock = (node: unknown): void => {
    const element = node as HTMLElement | null
    if (element && typeof element.appendChild === 'function' && element.ownerDocument) {
      if (dockCleanup) return
      dockHost = element
      ensureToolboxStyle(element.ownerDocument)
      dockCleanup = buildToolbox(element, dockSessionId)
    } else if (dockCleanup) {
      dockCleanup()
      dockCleanup = undefined
      dockHost = undefined
    }
  }
  const toggleComponent = (props?: unknown): unknown => {
    const rec = props !== null && typeof props === 'object' ? (props as Record<string, unknown>) : {}
    let next = typeof rec.sessionId === 'string' ? rec.sessionId : ''
    if (next === '' && resolveSession !== undefined) {
      try {
        next = String(resolveSession() ?? '')
      } catch {
        next = ''
      }
    }
    if (next !== dockSessionId) {
      dockSessionId = next
      if (dockCleanup && dockHost) {
        dockCleanup()
        dockCleanup = undefined
        ensureToolboxStyle(dockHost.ownerDocument)
        dockCleanup = buildToolbox(dockHost, dockSessionId)
      }
    }
    return createElement('span', { ref: attachDock })
  }
  mountSlot(TOOLBOX_DOCK_SLOT, TOOLBOX_DOCK_ID, TOOLBOX_DOCK_ORDER, toggleComponent)

  const stop = (): void => {
    if (stopped) return
    stopped = true
    try {
      dockCleanup?.()
    } catch {
      /* 已没了 */
    }
    dockCleanup = undefined
    for (const fn of cleanups) {
      try {
        fn()
      } catch {
        /* 清理不许抛 */
      }
    }
    cleanups.length = 0
    try {
      const doc = (globalThis as { document?: Document }).document
      doc?.getElementById(STYLE_ID)?.remove()
    } catch {
      /* 无妨 */
    }
  }

  try {
    ctx.effect?.(() => () => {
      stop()
    })
  } catch {
    /* 没 effect 口就靠宿主整体卸载 */
  }
  return stop
}
