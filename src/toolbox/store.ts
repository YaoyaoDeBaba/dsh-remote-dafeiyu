/**
 * toolbox/store —— 工具面板的按会话状态（只存「被关掉的组」）。
 *
 * 默认全开：没记录的会话 = 全开；全部重新勾上就删掉该会话条目。
 * 文件：<dshHome>/storages/dsh-remote-dafeiyu/toolbox/state.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { normalizeDisabled, toolboxGroup } from './catalog.js'

export interface ToolboxSessionState {
  disabled: string[]
  updatedAt?: string
}

export interface ToolboxState {
  sessions: Record<string, ToolboxSessionState>
}

const MAX_SESSIONS = 200

export function toolboxStateFile(dshHome: string): string {
  return path.join(dshHome, 'storages', 'dsh-remote-dafeiyu', 'toolbox', 'state.json')
}

export function loadToolboxState(dshHome: string): ToolboxState {
  try {
    const raw = readFileSync(toolboxStateFile(dshHome), 'utf8')
    const parsed = JSON.parse(raw) as { sessions?: unknown }
    const sessionsIn =
      parsed !== null && typeof parsed === 'object' && parsed.sessions !== null && typeof parsed.sessions === 'object'
        ? (parsed.sessions as Record<string, unknown>)
        : {}
    const sessions: Record<string, ToolboxSessionState> = {}
    for (const [sid, value] of Object.entries(sessionsIn)) {
      if (sid === '' || value === null || typeof value !== 'object') continue
      const rec = value as Record<string, unknown>
      const disabled = normalizeDisabled(rec.disabled)
      if (disabled.length === 0) continue
      sessions[sid] = {
        disabled,
        ...(typeof rec.updatedAt === 'string' && rec.updatedAt !== '' ? { updatedAt: rec.updatedAt } : {}),
      }
    }
    return { sessions }
  } catch {
    return { sessions: {} }
  }
}

export function saveToolboxState(dshHome: string, state: ToolboxState): boolean {
  try {
    const file = toolboxStateFile(dshHome)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

export function disabledGroupsOf(dshHome: string, sessionId: string): string[] {
  if (sessionId === '') return []
  return loadToolboxState(dshHome).sessions[sessionId]?.disabled ?? []
}

/** 覆盖某会话的关闭清单；传空数组等于恢复默认（全开）。 */
export function setDisabledGroups(dshHome: string, sessionId: string, disabled: readonly string[]): boolean {
  if (sessionId === '') return false
  const normalized = normalizeDisabled(disabled)
  const state = loadToolboxState(dshHome)
  if (normalized.length === 0) {
    delete state.sessions[sessionId]
    return saveToolboxState(dshHome, state)
  }
  state.sessions[sessionId] = { disabled: normalized, updatedAt: new Date().toISOString() }
  const entries = Object.entries(state.sessions)
  if (entries.length > MAX_SESSIONS) {
    entries.sort((a, b) => String(a[1].updatedAt ?? '').localeCompare(String(b[1].updatedAt ?? '')))
    for (const [sid] of entries.slice(0, entries.length - MAX_SESSIONS)) delete state.sessions[sid]
  }
  return saveToolboxState(dshHome, state)
}

/** 单组开关：enabled=false 表示关闭（加入禁用清单）。未知组返回 false。 */
export function setGroupEnabled(dshHome: string, sessionId: string, groupId: string, enabled: boolean): boolean {
  if (sessionId === '' || toolboxGroup(groupId) === undefined) return false
  const current = disabledGroupsOf(dshHome, sessionId)
  const next = enabled ? current.filter((id) => id !== groupId) : [...current, groupId]
  return setDisabledGroups(dshHome, sessionId, next)
}
