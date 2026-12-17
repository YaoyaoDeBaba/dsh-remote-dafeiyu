/**
 * client/burn-tab —— 设置页「大肥鱼」里的「燃烧吧肥鱼」那一栏（2026-12-16，selfloop 并入）。
 *
 * 只做展示与说明：燃烧模式的开关在会话输入框下方（按会话），进度悬浮窗在右下角；
 * 这一栏把「当前 run 跑到哪了」「最近跑过哪些 run」摆出来，方便不开会话也能看。
 *
 * 数据走宿主两条回环路由（src/burn/routes.ts）：`/burn/status` 与 `/burn/runs`。
 */
import { resolveHostUrl } from './host-url.js'
import { card, columnStyle, hintStyle } from './panel-kit.js'
import { nodesOf, resolveBurnSections, statusMark } from './burn-nodes.js'
import type { CreateElement } from './pill.js'

export const BURN_STATUS_ROUTE = '/api/dsh-remote-dafeiyu/burn/status'
export const BURN_RUNS_ROUTE = '/api/dsh-remote-dafeiyu/burn/runs'

type Hooks = {
  useState?: <S>(initial: S) => [S, (next: S) => void]
  useEffect?: (effect: () => void | (() => void), deps?: unknown[]) => void
}

async function burnCall(route: string): Promise<Record<string, unknown>> {
  try {
    const response = await fetch(resolveHostUrl(route), { method: 'GET', headers: { 'x-drc-pair': '1' } })
    const data = (await response.json()) as unknown
    return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  } catch {
    return { ok: false }
  }
}


function baseName(p: unknown): string {
  const s = typeof p === 'string' ? p : ''
  const parts = s.split(/[\\/]/).filter((x) => x !== '')
  return parts.length > 0 ? parts[parts.length - 1]! : s
}

export function buildBurnTab(options: { createElement: CreateElement; hooks?: Hooks }): ((props?: unknown) => unknown) | undefined {
  const h = options.createElement
  const useState = options.hooks?.useState
  const useEffect = options.hooks?.useEffect
  if (typeof useState !== 'function') return undefined

  return (): unknown => {
    const [status, setStatus] = useState<Record<string, unknown>>({})
    const [runs, setRuns] = useState<Array<Record<string, unknown>>>([])

    if (typeof useEffect === 'function') {
      useEffect(() => {
        let alive = true
        const reload = async (): Promise<void> => {
          const s = await burnCall(BURN_STATUS_ROUTE)
          if (!alive) return
          setStatus(s)
          const r = await burnCall(BURN_RUNS_ROUTE)
          if (!alive) return
          if (r.ok === true && Array.isArray(r.runs)) setRuns(r.runs as Array<Record<string, unknown>>)
        }
        void reload()
        const timer = setInterval(() => {
          void burnCall(BURN_STATUS_ROUTE).then((s) => { if (alive) setStatus(s) })
        }, 3000)
        return () => { alive = false; clearInterval(timer) }
      }, [])
    }

    const active = status.active === true
    const counts = (status.counts ?? {}) as { total?: number; done?: number; failed?: number; retrying?: number }
    const cur = status.current as { id?: string; title?: string; kind?: string } | null | undefined
    // 2026-12-17：与悬浮窗共用 burn-nodes 的分组表（调查 → 定稿 → 执行 → 自检 → 闭环 → 收尾）
    const nodes = nodesOf(status.nodes)
    const byId: Record<string, { id?: string; status?: string; title?: string }> = {}
    for (const n of nodes) byId[n.id] = n
    const sections = resolveBurnSections(nodes)

    const statusChildren: unknown[] = []
    if (!active) {
      statusChildren.push(
        h('p', {
          style: hintStyle,
          children:
            '当前没有活跃的 selfloop 运行' +
            (typeof status.reason === 'string' && status.reason !== '' ? '（' + status.reason + '）' : '') +
            '。在任意会话输入框下方点「燃烧模式」开启，然后发一条许愿，流水线就会跑起来。',
        }),
      )
    } else {
      statusChildren.push(
        h('p', { style: { ...hintStyle, color: 'var(--dsw-alias-label-primary, inherit)' }, children: 'run：' + baseName(status.dir ?? status.runDir) }),
        h('p', {
          style: { ...hintStyle, fontSize: '12.5px' },
          children: cur && cur.id ? '当前节点：' + cur.id + (cur.title ? '（' + cur.title + '）' : '') : '全部节点已完成',
        }),
        h('p', {
          style: hintStyle,
          children:
            String(counts.done ?? 0) + ' / ' + String(counts.total ?? 0) + ' 节点' +
            (Number(counts.failed ?? 0) > 0 ? '　失败 ' + String(counts.failed) : '') +
            (Number(counts.retrying ?? 0) > 0 ? '　重试 ' + String(counts.retrying) : ''),
        }),
        ...sections.map((sec) =>
          h('div', {
            key: sec.name,
            style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 12px', fontSize: '12px', lineHeight: '18px' },
            children: [
              h('span', { style: { ...hintStyle, width: '32px', flex: '0 0 auto', fontSize: '11px' }, children: sec.name }),
              ...sec.items.map((it) => {
                const node = it.node ?? byId[it.id]
                const st = node ? String(node.status ?? 'pending') : ''
                const isCur = !!(cur && cur.id === it.id)
                const mark = statusMark(node, isCur)
                const color = st === 'done' ? '#52c41a' : st === 'failed' ? '#ff4d4f' : st === 'retrying' ? '#faad14' : (st === 'skipped' || st === '' ? '#888' : (isCur ? '#faad14' : '#999'))
                return h('span', { key: it.id, style: { color, whiteSpace: 'nowrap' }, children: it.label + ' ' + mark })
              }),
            ],
          }),
        ),
      )
    }

    const runsChildren: unknown[] = []
    if (runs.length === 0) {
      runsChildren.push(h('p', { style: hintStyle, children: '还没有跑过 selfloop。' }))
    } else {
      for (const r of runs.slice(0, 8)) {
        const c = (r.counts ?? {}) as { total?: number; done?: number }
        const rc = r.current as { id?: string; title?: string } | null | undefined
        runsChildren.push(
          h('div', { key: String(r.name ?? ''), style: { padding: '3px 0', fontSize: '12px', lineHeight: '18px', borderBottom: '1px dashed var(--dsw-alias-border-l3, rgba(0,0,0,0.08))' }, children: [
            h('span', { style: { fontWeight: 600 }, children: String(r.name ?? '') }),
            h('span', { style: hintStyle, children: '　' + String(c.done ?? 0) + '/' + String(c.total ?? 0) + (rc && rc.id ? ' · 当前 ' + rc.id : ' · 已完成') }),
          ] }),
        )
      }
    }

    return h('div', { 'data-panel': 'burn', style: columnStyle, children: [
      card(h, '燃烧吧肥鱼', [
        h('p', { style: hintStyle, children: 'selfloop 自循环引擎（原闭环模式）。开法：在会话输入框下方点「燃烧模式」；开启后该会话发出的每条消息，agent 会先跑 selfloop 流水线（五段调查 → 豆包顾问方案 → 施工 → 验收），再交付。开关按会话隔离，只影响当前会话。' }),
        h('p', { style: hintStyle, children: '调查段永远全跑（现实 / 领域 / 前沿 / 环境 / 双顾问：豆包 + Gemini 并行合流），随后 定稿 → 执行 → 自检 → 闭环 → 收尾。进度会显示在右下角的悬浮窗里。' }),
      ]),
      card(h, '当前燃烧冲程', statusChildren),
      card(h, '最近运行', runsChildren),
    ] })
  }
}
