/**
 * codex/aggregate —— item 级观测聚合（规则 5，纯函数）。
 *
 * 口径（2026-12-08 用户拍板；201 降噪后分两档，群 meta `codexObserve`）：
 * - **turn（默认，推荐档）**：群记录只留三类——
 *   ① agentMessage 全文（codex 成员的"发言"，由 service 代投群主）；
 *   ② 回合摘要（status/时长/item 计数＋**失败计数**）；
 *   ③ 失败例外：commandExecution 退出码≠0 或 status failed/declined → **一条短摘要**
 *      （命令首行 ≤120 字＋退出码＋输出末 3 行 ≤300 字）。**正常命令一律不进群**。
 *   fileChange 压成一行（"文件变更（N 个）：前 5 个…等"）。
 * - **item（199 旧全量档，group_codex_observe 可切回）**：命令摘要=命令+退出码+输出截断 2000 字、
 *   溢出全文落盘；fileChange 同样压一行（201 起统一，审计不受影响）。
 *
 * 两档都不按 delta 进群；**全量命令/输出细节只在 group_codex_items / 面板看账弹层**（不丢、不变）。
 */
import {
  CODEX_FAILURE_COMMAND_CHARS,
  CODEX_FAILURE_TAIL_CHARS,
  CODEX_FAILURE_TAIL_LINES,
  CODEX_OUTPUT_LIMIT,
  type CodexObserveLevel,
  type CodexThreadItem,
  type CodexTurnSummary,
} from './types.js'

export interface CommandSummary {
  /** 进群记录的摘要文本（输出超限时带落盘路径）。 */
  text: string
  /** 输出超过 2000 字时的全文（service 负责落盘）；未超限为 undefined。 */
  overflow?: string
}

/** item 档（旧全量）：commandExecution item → 摘要。输出截断 2000 字，溢出全文交给调用方落盘。 */
export function commandSummary(item: CodexThreadItem, overflowPath?: string): CommandSummary {
  const command = String(item.command ?? '(未知命令)')
  const status = String(item.status ?? 'unknown')
  const exit = exitText(item)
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

function exitText(item: CodexThreadItem): string {
  return item.exitCode === undefined || item.exitCode === null ? '—' : String(item.exitCode)
}

/**
 * 这条 item 算不算"失败"（201 失败例外判据）。
 *
 * 只认 commandExecution：退出码非 0，或 status 是 failed/declined。
 * 审批 deny 不在这里判——policy/service 每次都写 system 审计记录，本身就是短摘要。
 */
export function isFailureItem(item: CodexThreadItem): boolean {
  if (item === null || typeof item !== 'object') return false
  if (item.type !== 'commandExecution') return false
  if (typeof item.exitCode === 'number' && item.exitCode !== 0) return true
  const status = String(item.status ?? '').toLowerCase()
  return status === 'failed' || status === 'declined'
}

/**
 * turn 档的**失败例外短摘要**（201）：命令首行 ≤120 字 + 退出码 + 输出末 3 行 ≤300 字。
 *
 * 为什么不落盘：全量输出在 `group_codex_items`（thread/items/list）与面板看账弹层里原样可看，
 * 群记录只负责让人知道"这条挂了、挂在哪一行"。
 */
export function commandFailureSummary(item: CodexThreadItem): string {
  const raw = String(item.command ?? '(未知命令)')
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? ''
  const command = firstLine.length <= CODEX_FAILURE_COMMAND_CHARS
    ? firstLine
    : firstLine.slice(0, CODEX_FAILURE_COMMAND_CHARS) + '…'
  const status = String(item.status ?? 'unknown')
  const lines = String(item.aggregatedOutput ?? '').split(/\r?\n/).filter((line) => line.trim() !== '')
  const joined = lines.slice(-CODEX_FAILURE_TAIL_LINES).join('\n')
  const tail = joined.length <= CODEX_FAILURE_TAIL_CHARS
    ? joined
    : '…' + joined.slice(joined.length - CODEX_FAILURE_TAIL_CHARS)
  return '命令：' + command + '\n状态：' + status + ' · 退出码：' + exitText(item) +
    (tail === '' ? '' : '\n输出末 3 行：\n' + tail)
}

/** fileChange item → **一行**（201）：文件变更（N 个）：path1、path2…前 5 个＋等。审计细节仍在看账里。 */
export function fileChangeSummary(item: CodexThreadItem): string {
  const changes = Array.isArray(item.changes) ? item.changes : []
  const paths = changes.map((change) => String(change?.path ?? '(未知路径)'))
  if (paths.length === 0) return '文件变更（0 个）'
  const head = paths.slice(0, 5).join('、')
  return '文件变更（' + paths.length + ' 个）：' + head + (paths.length > 5 ? '…等' : '')
}

/** turn/completed → 回合摘要（system 记录）：status + 时长 + item 计数 + **失败计数**（201）。 */
export function turnSummary(turn: CodexTurnSummary): string {
  const items = Array.isArray(turn.items) ? turn.items : []
  const counts = new Map<string, number>()
  let failed = 0
  for (const item of items) {
    const type = String(item?.type ?? 'unknown')
    counts.set(type, (counts.get(type) ?? 0) + 1)
    if (isFailureItem(item)) failed += 1
  }
  const parts = [...counts.entries()].map(([type, n]) => type + '×' + n)
  const duration = typeof turn.durationMs === 'number' ? ' · ' + (turn.durationMs / 1000).toFixed(1) + 's' : ''
  return '回合结束：' + String(turn.status ?? 'unknown') + duration +
    (parts.length === 0 ? '' : ' · ' + parts.join('、')) + ' · 失败 ' + failed
}

/**
 * 这条 item 要不要进群（201 按档位分流）。
 *
 * - agentMessage：**两档都进**（codex 的发言，正文由 service 代投群主）；
 * - fileChange：两档都进，但只有一行；
 * - commandExecution：item 档全进（旧全量）；turn 档**只有失败**才进。
 */
export function isWorthyItem(item: CodexThreadItem, level: CodexObserveLevel = 'turn'): boolean {
  if (item === null || typeof item !== 'object') return false
  if (item.type === 'agentMessage') return true
  if (item.type === 'fileChange') return true
  if (item.type !== 'commandExecution') return false
  if (level === 'item') return true
  return isFailureItem(item)
}

/**
 * 这条通知要不要进群：delta 一律不进；只认 item/completed 与 turn/completed。
 *
 * 带 item 时按档位判到"这一条 item"（turn 档正常命令 → false）；不带 item 只做方法级判断
 * （item/completed 要不要处理取决于具体 item，由 isWorthyItem 收口）。
 */
export function isGroupWorthyNotification(
  method: string,
  level: CodexObserveLevel = 'turn',
  item?: CodexThreadItem,
): boolean {
  if (method === 'turn/completed') return true
  if (method !== 'item/completed') return false
  if (item === undefined) return true
  return isWorthyItem(item, level)
}
