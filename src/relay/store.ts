import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { RelayConfig } from './types.js'

export const DEFAULT_RELAY_CONFIG: RelayConfig = { enabled: false, apps: [], domains: [] }

export function relayConfigFile(dshHome: string): string {
  return path.join(dshHome, 'storages', 'dsh-remote-dafeiyu', 'relay.json')
}

/** 把 UI/接口传来的数组或文本（换行/逗号/分号/空白分隔）规整成白名单；大小写不敏感。 */
export function normalizeList(value: unknown, kind: 'apps' | 'domains'): string[] {
  const raw: string[] =
    Array.isArray(value)
      ? value.filter((x): x is string => typeof x === 'string')
      : typeof value === 'string'
        ? value.split(/[\r\n,;，；\s]+/)
        : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    let s = item.trim().toLowerCase()
    if (s === '') continue
    if (kind === 'domains') {
      s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.$/, '')
      if (s.startsWith('.')) s = '*' + s
      if (!/^\*$/.test(s) && !/^[a-z0-9*._-]+$/.test(s)) continue
    } else {
      s = s.replace(/^.*[\\/]/, '')
      if (!/^\*$/.test(s) && !/^[a-z0-9*._-]+$/.test(s)) continue
    }
    if (s.length > 120) continue
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= 200) break
  }
  return out
}

export function parseRelayConfig(raw: unknown): RelayConfig {
  const obj = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    enabled: obj.enabled === true,
    apps: normalizeList(obj.apps, 'apps'),
    domains: normalizeList(obj.domains, 'domains'),
  }
}

export function loadRelayConfig(dshHome: string): RelayConfig {
  try {
    return parseRelayConfig(JSON.parse(readFileSync(relayConfigFile(dshHome), 'utf8')))
  } catch {
    return { ...DEFAULT_RELAY_CONFIG, apps: [], domains: [] }
  }
}

export function saveRelayConfig(dshHome: string, config: RelayConfig): void {
  const file = relayConfigFile(dshHome)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8')
}
