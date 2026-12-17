/**
 * client/burn-dock —— 聊天框下方的「燃烧模式」开关 + 右下角的 selfloop 进度悬浮窗（2026-12-16 并入）。
 *
 * 原先是独立插件 `dsh-closed-loop`（node_modules 里 file: 依赖 → 手写的 client.cjs）。
 * 并入大肥鱼插件后：开关文案「闭环模式」→「燃烧模式」，开启态加燃烧特效（CSS 动画，
 * 样式表带 data-plugin 由宿主 claimStyles 认领）；悬浮窗与开关都按会话隔离，
 * 不在活动会话里不显示。
 *
 * 形态与 pill.ts / request-dock.ts 同一套：槽位只给一个带 ref 的空 span，DOM 自己造；
 * 不向宿主借 hooks（进度轮询用 setInterval，不用 React useEffect）。
 */
import { resolveHostUrl } from './host-url.js'
import { nodesOf, resolveBurnSections, statusMark } from './burn-nodes.js'
import type { CreateElement } from './pill.js'

export const BURN_DOCK_SLOT = 'conversation.composer.dock'
export const BURN_DOCK_ID = 'dafeiyu-burn'
export const BURN_DOCK_ORDER = 25
export const BURN_LABEL = '燃烧模式'
export const BURN_OVERLAY_SLOT = 'shell.overlay'
export const BURN_OVERLAY_ID = 'dafeiyu-burn-progress'
export const BURN_OVERLAY_ORDER = 60

export const BURN_STATE_ROUTE = '/api/dsh-remote-dafeiyu/burn/state'
export const BURN_TOGGLE_ROUTE = '/api/dsh-remote-dafeiyu/burn/toggle'
export const BURN_STATUS_ROUTE = '/api/dsh-remote-dafeiyu/burn/status'

const STYLE_ID = 'dsh-remote-dafeiyu/burn.css'
const PLUGIN_ID = 'dsh-remote-control'

const CSS = [
  /* 开关按钮：平时素色，开启后橙红渐变 + 闪烁火焰光晕 + 圆点跳动 */
  '.dafeiyu-burn-wrap { display: inline-flex; align-items: center; margin: 2px 0 4px; }',
  '.dafeiyu-burn-btn { appearance: none; font: 12px/1.2 "Microsoft YaHei", system-ui, sans-serif;',
  '  color: #9fb6cc; background: rgba(28, 38, 52, 0.6); border: 1px solid rgba(90, 120, 150, 0.5);',
  '  border-radius: 999px; padding: 4px 12px; cursor: pointer; white-space: nowrap;',
  '  transition: all 0.14s; user-select: none; }',
  '.dafeiyu-burn-btn:hover { background: rgba(45, 65, 88, 0.8); border-color: rgba(120, 170, 220, 0.8); color: #d6e8ff; }',
  '.dafeiyu-burn-btn.on { color: #fff; font-weight: 600; border-color: rgba(255, 140, 60, 0.95);',
  '  background: linear-gradient(180deg, #ffb347 0%, #ff6a00 45%, #c62828 100%);',
  '  box-shadow: 0 0 10px rgba(255, 120, 40, 0.85), 0 0 22px rgba(255, 60, 0, 0.55);',
  '  animation: dafeiyu-burn-flicker 0.9s ease-in-out infinite; }',
  '.dafeiyu-burn-btn.on:hover { filter: brightness(1.1); }',
  '.dafeiyu-burn-btn:disabled { opacity: 0.6; cursor: default; }',
  '@keyframes dafeiyu-burn-flicker {',
  '  0%, 100% { box-shadow: 0 0 8px rgba(255, 120, 40, 0.8), 0 0 18px rgba(255, 60, 0, 0.45);',
  '    filter: brightness(1); }',
  '  50% { box-shadow: 0 0 14px rgba(255, 160, 60, 0.95), 0 0 30px rgba(255, 80, 0, 0.7);',
  '    filter: brightness(1.12); }',
  '}',
  '.dafeiyu-burn-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 6px;',
  '  background: #5a7a99; vertical-align: 1px; transition: background 0.14s; }',
  '.dafeiyu-burn-btn.on .dafeiyu-burn-dot { background: #ffe58f; box-shadow: 0 0 6px rgba(255, 220, 120, 0.95);',
  '  animation: dafeiyu-burn-dot 0.8s ease-in-out infinite; }',
  '@keyframes dafeiyu-burn-dot { 0%, 100% { transform: scale(1); opacity: 0.9; }',
  '  50% { transform: scale(1.25); opacity: 1; } }',
  /* 人设插件那条小条上的「全局 / 会话」两档收进设置页（沿用 dsh-closed-loop 的样式收起）。 */
  '[data-dsh-persona-dock] > *:nth-last-child(1),',
  '[data-dsh-persona-dock] > *:nth-last-child(2) { display: none !important; }',
  /* selfloop 进度悬浮窗（右下角，只在有本会话的活跃 run 时出现） */
  '.dafeiyu-burn-prog { position: fixed; right: 16px; bottom: 16px; width: 316px; z-index: 2147483000;',
  '  background: rgba(18, 22, 30, 0.96); border: 1px solid rgba(90, 130, 170, 0.6); border-radius: 10px;',
  '  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45); padding: 10px 12px; color: #cfe0f0;',
  '  font: 12px/1.5 "Microsoft YaHei", system-ui, sans-serif; display: none; }',
  '.dafeiyu-burn-prog-head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }',
  '.dafeiyu-burn-prog-title { font-weight: 600; color: #8ab4f8; flex: 1; font-size: 12px; }',
  '.dafeiyu-burn-prog-close { background: none; border: 0; color: #7a8a9a; cursor: pointer; font-size: 14px;',
  '  line-height: 1; padding: 0 2px; }',
  '.dafeiyu-burn-prog-close:hover { color: #e8e8ec; }',
  '.dafeiyu-burn-prog-cur { color: #e8e8ec; font-size: 11.5px; margin-bottom: 6px; overflow: hidden;',
  '  text-overflow: ellipsis; white-space: nowrap; }',
  '.dafeiyu-burn-prog-bar { height: 4px; border-radius: 2px; background: rgba(255, 255, 255, 0.12);',
  '  overflow: hidden; margin-bottom: 5px; }',
  '.dafeiyu-burn-prog-fill { height: 100%; background: linear-gradient(90deg, #ffd54f, #ff9d00, #ff4d2d); transition: width 0.3s; }',
  '.dafeiyu-burn-prog-num { font-size: 10.5px; color: #8a9bb0; margin-bottom: 7px; }',
  '.dafeiyu-burn-prog-stages { display: flex; flex-direction: column; gap: 3px; font-size: 11px; }',
  '.dafeiyu-burn-prog-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 8px; }',
  '.dafeiyu-burn-prog-sec { flex: 0 0 auto; width: 22px; color: #54657a; font-size: 10px; letter-spacing: 0.5px; }',
  '.dafeiyu-burn-prog-stage { color: #6d7d8d; white-space: nowrap; }',
  '.dafeiyu-burn-prog-stage.done { color: #5fd38a; }',
  '.dafeiyu-burn-prog-stage.cur { color: #ffd54f; font-weight: 600; }',
  '.dafeiyu-burn-prog-stage.failed { color: #ff6b6b; }',
  '.dafeiyu-burn-prog-stage.retrying { color: #ffb84d; }',
  '.dafeiyu-burn-prog-stage.absent { color: #3f4b57; }',
  '.dafeiyu-burn-prog-stage.skipped { color: #3f4b57; }',
  '.dafeiyu-burn-prog-err { color: #ff9b8a; font-size: 11px; }',
].join('\n')

export interface BurnDockHost {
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
    console.warn('[dsh-remote-control burn] ' + message, error === undefined ? '' : error)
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

export function ensureBurnStyle(doc: Document): void {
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

/** 造开关 DOM（状态从宿主读，按会话照；不在这儿存）。 */
function buildToggle(root: HTMLElement, sessionId: string): () => void {
  const doc = root.ownerDocument
  let enabled = false
  let busy = false
  const wrap = doc.createElement('span')
  wrap.className = 'dafeiyu-burn-wrap'
  const btn = doc.createElement('button')
  btn.type = 'button'
  btn.className = 'dafeiyu-burn-btn'
  btn.setAttribute('data-role', 'burn-mode-toggle')
  const dot = doc.createElement('span')
  dot.className = 'dafeiyu-burn-dot'
  const label = doc.createElement('span')
  label.textContent = BURN_LABEL
  btn.appendChild(dot)
  btn.appendChild(label)
  wrap.appendChild(btn)
  root.appendChild(wrap)

  const paint = (): void => {
    btn.classList.toggle('on', enabled)
    btn.disabled = busy || sessionId === ''
    btn.title = enabled
      ? '本会话已开启燃烧模式：发一条许愿，会先跑 selfloop 流水线（不影响其它会话）'
      : sessionId === ''
        ? '拿不到当前会话 id（插槽没给 sessionId），燃烧模式无法按会话开启'
        : '点一下开启本会话的燃烧模式：发消息后先跑 selfloop 流水线，而不是直接实现'
  }
  paint()
  if (sessionId === '') return (): void => { try { wrap.remove() } catch { /* 已没了 */ } }

  void (async (): Promise<void> => {
    try {
      const res = await fetch(resolveHostUrl(BURN_STATE_ROUTE + '?sessionId=' + encodeURIComponent(sessionId)), {
        cache: 'no-store',
        headers: { 'x-drc-pair': '1' },
      })
      const j = await readJson(res)
      if (j.ok === true) {
        enabled = j.enabled === true
        paint()
      }
    } catch {
      /* 宿主没起就不管 */
    }
  })()

  btn.addEventListener('click', (ev: MouseEvent): void => {
    ev.preventDefault()
    ev.stopPropagation()
    if (busy) return
    busy = true
    paint()
    const next = !enabled
    void fetch(resolveHostUrl(BURN_TOGGLE_ROUTE), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-drc-pair': '1' },
      body: JSON.stringify({ sessionId, enabled: next }),
    })
      .then((res) => readJson(res))
      .then((j) => {
        if (j.ok === true) enabled = j.enabled === true
        else warn('切换失败：' + String(j.error ?? '未知'))
      })
      .catch((e: unknown) => warn('切换请求失败：' + String((e as Error)?.message ?? e)))
      .then(() => {
        busy = false
        paint()
      })
  })

  return (): void => {
    try { wrap.remove() } catch { /* 已没了 */ }
  }
}

export function buildProgressOverlay(el: HTMLElement, resolveSession?: () => string | undefined): () => void {
  const doc = el.ownerDocument
  const box = doc.createElement('div')
  box.className = 'dafeiyu-burn-prog'
  el.appendChild(box)
  let alive = true
  let dismissedDir = ''

  const paint = (data: Record<string, unknown>): void => {
    if (data.active !== true) { box.style.display = 'none'; return }
    const runKey = String(data.dir ?? data.runDir ?? '')
    if (dismissedDir !== '' && dismissedDir === runKey) { box.style.display = 'none'; return }
    box.style.display = 'block'
    box.textContent = ''

    const head = doc.createElement('div'); head.className = 'dafeiyu-burn-prog-head'
    const title = doc.createElement('span'); title.className = 'dafeiyu-burn-prog-title'; title.textContent = '燃烧冲程'
    const closer = doc.createElement('button'); closer.type = 'button'; closer.className = 'dafeiyu-burn-prog-close'
    closer.textContent = '×'; closer.title = '收起（换新 run 会自动再弹；点「燃烧模式」可再打开）'
    closer.addEventListener('click', (): void => { dismissedDir = runKey; box.style.display = 'none' })
    head.appendChild(title); head.appendChild(closer); box.appendChild(head)

    if (data.ok !== true) {
      const err = doc.createElement('div'); err.className = 'dafeiyu-burn-prog-err'
      err.textContent = String(data.error || '读不到进度')
      box.appendChild(err)
      return
    }

    const cur = data.current as { id?: string; title?: string; kind?: string } | null | undefined
    const curEl = doc.createElement('div'); curEl.className = 'dafeiyu-burn-prog-cur'
    curEl.textContent = cur && cur.id ? cur.id + ' · ' + (cur.title || cur.kind || '') : '全部节点已完成'
    box.appendChild(curEl)

    const counts = (data.counts ?? {}) as { total?: number; done?: number; failed?: number; retrying?: number }
    const total = Number(counts.total ?? 0)
    const done = Number(counts.done ?? 0)
    const ratio = total > 0 ? done / total : 0
    const bar = doc.createElement('div'); bar.className = 'dafeiyu-burn-prog-bar'
    const fill = doc.createElement('div'); fill.className = 'dafeiyu-burn-prog-fill'
    fill.style.width = Math.round(ratio * 100) + '%'
    bar.appendChild(fill); box.appendChild(bar)
    const num = doc.createElement('div'); num.className = 'dafeiyu-burn-prog-num'
    num.textContent = done + ' / ' + total + ' 节点'
    if (Number(counts.failed ?? 0) > 0) {
      const f = doc.createElement('span'); f.style.color = '#ff6b6b'; f.textContent = '　失败 ' + String(counts.failed)
      num.appendChild(f)
    }
    if (Number(counts.retrying ?? 0) > 0) {
      const r = doc.createElement('span'); r.style.color = '#ffb84d'; r.textContent = '　重试 ' + String(counts.retrying)
      num.appendChild(r)
    }
    box.appendChild(num)

    const nodeList = nodesOf(data.nodes)
    const byId: Record<string, { id?: string; status?: string; title?: string }> = {}
    for (const n of nodeList) byId[n.id] = n
    const stageBox = doc.createElement('div'); stageBox.className = 'dafeiyu-burn-prog-stages'
    for (const sec of resolveBurnSections(nodeList)) {
      const row = doc.createElement('div'); row.className = 'dafeiyu-burn-prog-row'
      const name = doc.createElement('span'); name.className = 'dafeiyu-burn-prog-sec'; name.textContent = sec.name
      row.appendChild(name)
      for (const it of sec.items) {
        const node = it.node ?? byId[it.id]
        const s = doc.createElement('span')
        let cls = 'dafeiyu-burn-prog-stage'
        const isCur = !!(cur && cur.id === it.id)
        if (!node) cls += ' absent'
        else if (node.status === 'done') cls += ' done'
        else if (node.status === 'failed') cls += ' failed'
        else if (node.status === 'retrying') cls += ' retrying'
        else if (node.status === 'skipped') cls += ' skipped'
        else if (isCur) cls += ' cur'
        s.className = cls
        s.textContent = it.label + ' ' + statusMark(node, isCur)
        row.appendChild(s)
      }
      stageBox.appendChild(row)
    }
    box.appendChild(stageBox)
  }

  const tick = (): void => {
    if (!alive) return
    const curSid = (() => { try { return String(resolveSession?.() ?? '') } catch { return '' } })()
    // 2026-12-17 多会话并发：带上本会话 sessionId —— 宿主按会话返回各自 run 的进度（不再共用被互相覆盖的单指针）
    const statusUrl = curSid === '' ? BURN_STATUS_ROUTE : BURN_STATUS_ROUTE + '?sessionId=' + encodeURIComponent(curSid)
    void fetch(resolveHostUrl(statusUrl), { cache: 'no-store', headers: { 'x-drc-pair': '1' } })
      .then((res) => readJson(res))
      .then((data) => {
        if (!alive) return
        if (data.active === true) {
          const runSid = typeof data.sessionId === 'string' ? data.sessionId : ''
          if (runSid !== '') {
            if (curSid !== '' && runSid !== curSid) { box.style.display = 'none'; return }
            paint(data)
            return
          }
          // 老指针没有 sessionId：退回「本会话开了燃烧模式才显示」
          if (curSid === '') { box.style.display = 'none'; return }
          void fetch(resolveHostUrl(BURN_STATE_ROUTE + '?sessionId=' + encodeURIComponent(curSid)), {
            cache: 'no-store',
            headers: { 'x-drc-pair': '1' },
          })
            .then((res) => readJson(res))
            .then((st) => {
              if (!alive) return
              if (st.ok === true && st.enabled === true) paint(data)
              else box.style.display = 'none'
            })
            .catch(() => { box.style.display = 'none' })
          return
        }
        paint(data)
      })
      .catch(() => { /* 宿主没起：安静 */ })
  }
  tick()
  const timer = setInterval(tick, 2000)

  return (): void => {
    alive = false
    clearInterval(timer)
    try { box.remove() } catch { /* 已没了 */ }
  }
}

/**
 * 挂载燃烧模式的入口（聊天框下方开关 + 进度悬浮窗）。返回清理函数；undefined 表示没挂上。
 */
export function mountBurn(
  ctx: BurnDockHost,
  createElement: CreateElement | undefined,
  resolveSession?: () => string | undefined,
): (() => void) | undefined {
  if (typeof createElement !== 'function') {
    warn('装载器给不出 react：「燃烧模式」入口不会出现')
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

  // ① 聊天框下方的「燃烧模式」开关（ref 回调身份稳定：定义在 component 外）
  let dockSessionId = ''
  let dockCleanup: (() => void) | undefined
  let dockHost: HTMLElement | undefined
  const attachDock = (node: unknown): void => {
    const element = node as HTMLElement | null
    if (element && typeof element.appendChild === 'function' && element.ownerDocument) {
      if (dockCleanup) return
      dockHost = element
      ensureBurnStyle(element.ownerDocument)
      dockCleanup = buildToggle(element, dockSessionId)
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
        ensureBurnStyle(dockHost.ownerDocument)
        dockCleanup = buildToggle(dockHost, dockSessionId)
      }
    }
    return createElement('span', { ref: attachDock })
  }
  mountSlot(BURN_DOCK_SLOT, BURN_DOCK_ID, BURN_DOCK_ORDER, toggleComponent)

  // ② 右下角进度悬浮窗
  let overlayCleanup: (() => void) | undefined
  const attachOverlay = (node: unknown): void => {
    const element = node as HTMLElement | null
    if (element && typeof element.appendChild === 'function' && element.ownerDocument) {
      if (overlayCleanup) return
      ensureBurnStyle(element.ownerDocument)
      overlayCleanup = buildProgressOverlay(element, resolveSession)
    } else if (overlayCleanup) {
      overlayCleanup()
      overlayCleanup = undefined
    }
  }
  const overlayComponent = (): unknown => createElement('span', { ref: attachOverlay })
  mountSlot(BURN_OVERLAY_SLOT, BURN_OVERLAY_ID, BURN_OVERLAY_ORDER, overlayComponent)

  const stop = (): void => {
    if (stopped) return
    stopped = true
    try { dockCleanup?.() } catch { /* 已没了 */ }
    dockCleanup = undefined
    try { overlayCleanup?.() } catch { /* 已没了 */ }
    overlayCleanup = undefined
    for (const fn of cleanups) {
      try { fn() } catch { /* 清理不许抛 */ }
    }
    cleanups.length = 0
    try {
      const doc = (globalThis as { document?: Document }).document
      doc?.getElementById(STYLE_ID)?.remove()
    } catch { /* 无妨 */ }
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
