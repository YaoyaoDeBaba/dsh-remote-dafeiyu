/**
 * toolbox/usage —— 「本次对话用过没有」的轻量内存计数。
 *
 * 只由 tools/result 观察（emit-mode，非参与型，不会影响工具执行），不写会话日志、
 * 不落盘；DSH 重启即清零。按会话分段，只保留被面板归类的工具。
 */
export interface ToolboxUsageEntry {
  count: number
  lastAt: string
}

const MAX_TRACKED_SESSIONS = 200

export class ToolboxUsage {
  private readonly sessions = new Map<string, Map<string, ToolboxUsageEntry>>()

  record(sessionId: string, groupId: string, at: Date = new Date()): void {
    if (sessionId === '' || groupId === '') return
    let groups = this.sessions.get(sessionId)
    if (groups === undefined) {
      groups = new Map()
      this.sessions.set(sessionId, groups)
      if (this.sessions.size > MAX_TRACKED_SESSIONS) {
        const oldest = this.sessions.keys().next().value
        if (typeof oldest === 'string') this.sessions.delete(oldest)
      }
    }
    const prev = groups.get(groupId)
    groups.set(groupId, { count: (prev?.count ?? 0) + 1, lastAt: at.toISOString() })
  }

  snapshot(sessionId: string): Record<string, ToolboxUsageEntry> {
    const groups = this.sessions.get(sessionId)
    if (groups === undefined) return {}
    const out: Record<string, ToolboxUsageEntry> = {}
    for (const [groupId, entry] of groups) out[groupId] = { ...entry }
    return out
  }

  reset(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  clear(): void {
    this.sessions.clear()
  }
}
