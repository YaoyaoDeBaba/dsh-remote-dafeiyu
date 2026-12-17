/**
 * burn-nodes —— 燃烧模式进度里「节点 → 分组/显示名」的共用表（悬浮窗 burn-dock 与设置页 burn-tab 共用）。
 *
 * 2026-12-17 改造：原来只列调查 5 段（现实/领域/前沿/环境/豆包）；现在把后面的
 * 「定稿 → 执行 → 自检 → 闭环 → 收尾」也按阶段分组显示出来。
 *
 * - `id` 按前缀匹配；带 `-rN` 轮次后缀的节点（如 `2.2-exec-r1` / `2.2-exec-r2`）归到同一条，取最新一轮，
 *   轮次 > 1 时标签后加 `·rN`；
 * - `-gate`（交付形状闸）是虚拟程序闸，不显示；
 * - `optional` 的条件节点（拆分/评审/用户验收/补调研/下一轮）只在 nodes 里真出现时显示；
 * - 匹配不到的非 gate 节点（以后新加的）自动落到「其他」行，不丢节点。
 */
export interface BurnNode { id?: string; status?: string; title?: string }
export interface NodeRowSpec { id: string; label: string; optional?: boolean }
export interface NodeSection { name: string; rows: ReadonlyArray<NodeRowSpec> }

export const NODE_SECTIONS: ReadonlyArray<NodeSection> = [
  { name: '准备', rows: [
    { id: '1.1-preflight', label: '量参考' },
    { id: '1.2-translate1', label: '初译' },
  ] },
  { name: '调查', rows: [
    { id: '1.3a-reality', label: '①现实' },
    { id: '1.3b-domain', label: '②领域' },
    { id: '1.3c-frontier', label: '③前沿' },
    { id: '1.3d-env', label: '④环境' },
    { id: '1.3e-advisor', label: '⑤顾问' },
  ] },
  { name: '定稿', rows: [
    { id: '1.7-absorb', label: '吸收' },
    { id: '1.8-translate2', label: '转译2' },
    { id: '1.9-confirm', label: '确认' },
    { id: '1.10-translate3', label: '定稿' },
  ] },
  { name: '执行', rows: [
    { id: '2.1-plan', label: '计划' },
    { id: '2.2a-split', label: '拆分', optional: true },
    { id: '2.2-exec', label: '执行' },
    { id: '2.4m-merge', label: '合并', optional: true },
    { id: '2.3-verify', label: '自检' },
    { id: '2.4-critique', label: '评审', optional: true },
    { id: '2.4b-userreview', label: '用户验收', optional: true },
    { id: '2.5-decide', label: '闭环' },
    { id: '2.6-knowledge', label: '补调研', optional: true },
    { id: '2.7-absorb', label: '下一轮', optional: true },
  ] },
  { name: '收尾', rows: [
    { id: '3.1-summarize', label: '总结' },
    { id: '3.2-deliver', label: '交付' },
  ] },
]

/** 某个 spec 的 id 是否命中这个节点（精确 / 带 -rN 轮次）。返回轮次（精确匹配=1；不命中=0）。 */
export function roundOfSpec(specId: string, nodeId: string): number {
  if (nodeId === specId) return 1
  const m = nodeId.match(new RegExp('^' + specId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-r(\\d+)$'))
  return m ? Number(m[1]) : 0
}

export function nodesOf(value: unknown): Array<BurnNode & { id: string }> {
  const list = Array.isArray(value) ? (value as BurnNode[]) : []
  return list.filter((n): n is BurnNode & { id: string } => typeof n.id === 'string')
}

export interface ResolvedRowItem { id: string; label: string; node?: BurnNode }

/** 把 nodes 数组解析成分组的显示行（悬浮窗与设置页共用同一份解析，口径不会漂）。 */
export function resolveBurnSections(nodeList: Array<BurnNode & { id: string }>): Array<{ name: string; items: ResolvedRowItem[] }> {
  const out: Array<{ name: string; items: ResolvedRowItem[] }> = []
  const used = new Set<string>()
  for (const sec of NODE_SECTIONS) {
    const hasAny = sec.rows.some((spec) => nodeList.some((n) => roundOfSpec(spec.id, n.id) > 0))
    if (!hasAny) continue
    const items: ResolvedRowItem[] = []
    for (const spec of sec.rows) {
      // 同一节点有多轮（-rN）时取最新一轮；轮次 > 1 时标签后注明
      let best: (BurnNode & { id: string }) | undefined
      let bestRound = 0
      for (const n of nodeList) {
        const rr = roundOfSpec(spec.id, n.id)
        if (rr > 0 && (best === undefined || rr >= bestRound)) { best = n; bestRound = rr }
      }
      if (best !== undefined) used.add(best.id)
      if (best === undefined && spec.optional === true) continue
      const label = bestRound > 1 ? spec.label + '·r' + bestRound : spec.label
      items.push(best === undefined ? { id: spec.id, label } : { id: best.id, label, node: best })
    }
    if (items.length > 0) out.push({ name: sec.name, items })
  }
  // 兜底：节点表里没登记的非 gate 节点（以后新加的流程）落到「其他」行，不丢节点
  const extras = nodeList.filter((n) => !used.has(n.id) && !/-gate$/.test(n.id))
  if (extras.length > 0) {
    out.push({ name: '其他', items: extras.slice(0, 14).map((n) => ({ id: n.id, label: String(n.title || n.id).slice(0, 6), node: n })) })
  }
  return out
}

/** 状态 → 符号（悬浮窗与设置页同一口径）。 */
export function statusMark(node: BurnNode | undefined, isCurrent: boolean): string {
  if (!node) return '—'
  if (node.status === 'done') return '✅'
  if (node.status === 'failed') return '✕'
  if (node.status === 'retrying') return '↻'
  if (node.status === 'skipped') return '—'
  if (isCurrent) return '●'
  return '○'
}
