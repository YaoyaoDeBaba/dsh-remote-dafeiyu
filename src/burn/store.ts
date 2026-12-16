/**
 * burn/store —— 燃烧模式（原「闭环模式」）的按会话开关状态。
 *
 * 2026-12-16 并入大肥鱼插件：原先住在独立插件 `dsh-closed-loop` 里。
 * 状态文件位置**沿用旧路径** `<dshHome>/storages/dsh-closed-loop/state.json`，
 * 这样已经开着燃烧模式的会话并包后不用重新点一次。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface BurnSessionState {
  enabled: boolean
  at: string
}

export interface BurnState {
  sessions: Record<string, BurnSessionState>
}

export function burnStateFile(dshHome: string): string {
  return path.join(dshHome, 'storages', 'dsh-closed-loop', 'state.json')
}

export function loadBurnState(dshHome: string): BurnState {
  try {
    const raw = readFileSync(burnStateFile(dshHome), 'utf8')
    const parsed = JSON.parse(raw) as { sessions?: unknown }
    const sessions =
      parsed !== null && parsed !== undefined && typeof parsed.sessions === 'object' && parsed.sessions !== null
        ? (parsed.sessions as Record<string, BurnSessionState>)
        : {}
    return { sessions }
  } catch {
    return { sessions: {} }
  }
}

export function saveBurnState(dshHome: string, state: BurnState): boolean {
  try {
    const file = burnStateFile(dshHome)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

export function isBurnEnabled(dshHome: string, sessionId: string): boolean {
  if (sessionId === '') return false
  const entry = loadBurnState(dshHome).sessions[sessionId]
  return !!(entry && entry.enabled === true)
}

export function setBurnEnabled(dshHome: string, sessionId: string, on: boolean): boolean {
  if (sessionId === '') return false
  const state = loadBurnState(dshHome)
  if (on) state.sessions[sessionId] = { enabled: true, at: new Date().toISOString() }
  else delete state.sessions[sessionId]
  return saveBurnState(dshHome, state)
}
