/**
 * codex/aggregate —— item 级观测聚合（规则 5，纯函数）。
 *
 * 口径（用户拍板）：**不按 delta 进群**；item/completed 才聚合：
 * - agentMessage：全文进群（这是 codex 成员的"发言"，由 service 投递给群主）；
 * - commandExecution：摘要 = 命令 + 退出码 + 输出截断 2000 字，溢出全文落盘（路径写进摘要）；
 * - fileChange：文件列表；
 * - turn/completed：回合摘要（status + 时长 + item 数）。
 * 直播 delta 只进面板——199 先做 item 级群记录 + 面板现有列表，直播列 P2 备案。
 */
import { CODEX_OUTPUT_LIMIT, type CodexThreadItem, type CodexTurnSummary } from './types.js'

export interface CommandSummary {
  /** 进群记录的摘要文本（输出超限时带落盘路径）。 */
  text: string
  /** 输出超过 2000 字时的全文（service 负责落盘）；未超限为 undefined。 */
  overflow?: string
}

/** commandExecution item → 摘要。输出截断 2000 字，溢出全文交给调用方落盘。 */
export function commandSummary(item: CodexThreadItem, overflowPath?: string): CommandSummary {
  const command = String(item.command ?? '(未知命令)')
  const status = String(item.status ?? 'unknown')
  const exit = item.exitCode === undefined || item.exitCode === null ? '—' : String(item.exitCode)
  const output = String(item.aggregatedOutput ?? '')
  const head = '命令：' + command + '\n状态：' + status + ' · 退出码：' + exit
  if (output.length <= CODEX_OUTPUT_LIMIT) {
    return { text: head + (output === '' ? '' : '\n输出：\n' + output) }
  }
  const clipped = output.slice(0, CODEX_OUTPUT_LIMIT)
  return {
    text: head + '\n输出（截断 ' + CODEX_OUTPUT_LIMIT + '/' + output.length + ' 字' +
      (overflowPath === undefined ? '' : '，全文：' + overflowPath) + '）：\n' + clipped,
    overflow: output,
  }
}

/** fileChange item → 文件列表文本。 */
export function fileChangeSummary(item: CodexThreadItem): string {
  const changes = Array.isArray(item.changes) ? item.changes : []
  const lines = changes.map((change) => '· ' + String(change?.path ?? '(未知路径)') + '（' + String(change?.kind ?? 'update') + '）')
  return '文件变更（' + lines.length + ' 个）' + (lines.length === 0 ? '' : '：\n' + lines.join('\n'))
}

/** turn/completed → 回合摘要（system 记录）。 */
export function turnSummary(turn: CodexTurnSummary): string {
  const items = Array.isArray(turn.items) ? turn.items : []
  const counts = new Map<string, number>()
  for (const item of items) counts.set(String(item?.type ?? 'unknown'), (counts.get(String(item?.type ?? 'unknown')) ?? 0) + 1)
  const parts = [...counts.entries()].map(([type, n]) => type + '×' + n)
  const duration = typeof turn.durationMs === 'number' ? ' · ' + (turn.durationMs / 1000).toFixed(1) + 's' : ''
  return '回合结束：' + String(turn.status ?? 'unknown') + duration + (parts.length === 0 ? '' : ' · ' + parts.join('、'))
}

/** 这条通知要不要进群（delta 一律不进；只认 item/completed 与 turn/completed）。 */
export function isGroupWorthyNotification(method: string): boolean {
  return method === 'item/completed' || method === 'turn/completed'
}
