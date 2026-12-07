/**
 * memory — 大肥鱼的「长期记忆」（0.9.0；v2 = 0.9.0-dafeiyu.196 移植自 2026-12-07 热修）。
 *
 * 一个轻量、可见、可删的记忆库：每个**人设**一份。v2 起按工作区分目录：
 * `<DSH_HOME>/storages/dsh-remote-dafeiyu/memory/<wsKey>/<personaId>.json`；
 * 旧扁平文件 `memory/<personaId>.json` 由 memEnsureLayout 幂等迁进 `_global/`
 * （先备份到 `_backup-20261207/`，迁后逐条校验条数与 text，备份永不删）。
 *
 * 设计约束（v2 契约：design/memory-v2-contract-20261207.md，用户 2026-12-07 立项）：
 * 1. **按人设隔离**：切到「傲娇助手」不该看到大肥鱼记的偏好。人设 id 是文件名。
 * 2. **注入有预算**：段落总长 ≤ 2000 字（DEFAULT_MEMORY_BUDGET），按重要度 → 新近度裁剪；
 *    超出的条目**不删**，只是这轮不注入。
 * 3. **条目有上限**：同一人设**跨工作区合并计数**最多 500 条；写入先做近重复检测
 *    （归一化包含 / 二元组 Jaccard ≥ 0.85 → 合并进旧条，mergedFrom 留原文快照），
 *    未命中才 push；合并总数超 500 才淘汰「最不重要 + 最旧」（从所在目录文件 splice）。
 * 4. **读取跨目录合并**：list/textFor/summary/remove/update/merge 一律合并所有 wsKey
 *    目录（含残留扁平文件），按 id 去重，排序仍走 sortEntries。
 *
 * 写入一律原子（临时文件 + rename）：半截 JSON 比没有记忆更糟。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export type MemoryImportance = 1 | 2 | 3

/** mergedFrom 里的一条快照：被合并掉的旧原文，保留可回滚。 */
export interface MemoryMergedSnapshot {
  id: string
  oldText: string
  at: string
}

export interface MemoryEntry {
  id: string
  text: string
  createdAt: string
  /** 1 普通 / 2 重要 / 3 关键。 */
  importance: MemoryImportance
  source: 'tool' | 'manual'
  /** 原始 cwd 字符串；legacy / 无 cwd 为 "_global"。 */
  workspace?: string
  updatedAt?: string
  mergedFrom?: MemoryMergedSnapshot[]
}

interface MemoryFile {
  version: 1
  entries: MemoryEntry[]
}

export const DEFAULT_MEMORY_BUDGET = 2000
export const MAX_ENTRIES = 500
export const MAX_ENTRY_CHARS = 500

/** `DSH_HOME`（或 `~/.dsh`）——与 vision 同一套派生规则。 */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.DSH_HOME ?? '').trim()
  if (explicit !== '') return explicit
  const home = (env.USERPROFILE ?? env.HOME ?? '').trim()
  return home === '' ? '' : path.join(home, '.dsh')
}

export function memoryDir(dshHome: string): string {
  return path.join(dshHome, 'storages', 'dsh-remote-dafeiyu', 'memory')
}

/** 人设 id → 文件名：只留安全字符，避免路径穿越。 */
export function memoryFile(dir: string, personaId: string): string {
  const safe = String(personaId ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'default'
  return path.join(dir, `${safe}.json`)
}

function makeId(): string {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function normalizeImportance(value: unknown): MemoryImportance {
  const num = Number(value)
  return num === 3 ? 3 : num === 2 ? 2 : 1
}

export function readFileOf(file: string): MemoryFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries?: unknown }
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries
          .filter((entry): entry is MemoryEntry => Boolean(entry) && typeof (entry as MemoryEntry).text === 'string')
          .map((entry) => ({
            id: typeof entry.id === 'string' ? entry.id : makeId(),
            text: String(entry.text).slice(0, MAX_ENTRY_CHARS),
            createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString(),
            importance: normalizeImportance(entry.importance),
            source: entry.source === 'tool' ? ('tool' as const) : ('manual' as const),
            ...typeof entry.workspace === 'string' ? { workspace: entry.workspace } : {},
            ...typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {},
            ...Array.isArray(entry.mergedFrom) ? { mergedFrom: entry.mergedFrom } : {},
          }))
      : []
    return { version: 1, entries }
  } catch {
    return { version: 1, entries: [] }
  }
}

function writeFileOf(file: string, entries: MemoryEntry[]): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

function escapeLine(text: string): string {
  // 段落里一行一条；条目里的换行压成空格，别把提示词结构顶歪。
  return String(text).replace(/\s+/g, ' ').trim()
}

export function formatEntryLine(entry: MemoryEntry, withDate: boolean): string {
  const level = entry.importance === 3 ? '[关键]' : entry.importance === 2 ? '[重要]' : '[普通]'
  const date = withDate ? `[${entry.createdAt.slice(0, 10)}]` : ''
  return `- ${level}${date} ${escapeLine(entry.text)}`
}

/** 按重要度降序、新近度降序排：预算不足时先丢「不重要 + 旧」的。 */
export function sortEntries(entries: MemoryEntry[]): MemoryEntry[] {
  return [...entries].sort((a, b) => {
    if (b.importance !== a.importance) return b.importance - a.importance
    return b.createdAt.localeCompare(a.createdAt)
  })
}

/**
 * 组装注入文本。空库返回 ''（等于不注入，不需要重挂段落）。
 * 超预算的条目丢弃，但至少注入一条（否则用户看到「明明有记忆却不生效」）。
 */
export function composeMemoryText(entries: MemoryEntry[], budget = DEFAULT_MEMORY_BUDGET): string {
  if (entries.length === 0) return ''
  const header = '## 长期记忆（你自己攒的；跨会话有效，可据它主动接话）'
  const sorted = sortEntries(entries)
  const lines: string[] = []
  let used = header.length + 1
  for (const entry of sorted) {
    const line = formatEntryLine(entry, true)
    if (used + line.length + 1 > budget && lines.length > 0) continue
    lines.push(line)
    used += line.length + 1
  }
  return `${header}\n${lines.join('\n')}`
}

// ── v2：工作区目录法 + 近重复合并 + 体检 ─────────────────────────────

function memSha16(text: string): string {
  return createHash('sha1').update(String(text)).digest('hex')
}

/** cwd → 目录名：sanitize + sha1 前 8 位防碰撞（不同 cwd  sanitize 后可能同名）。 */
export function memWsKeyOf(cwd: unknown): string {
  if (typeof cwd !== 'string' || cwd.trim() === '' || cwd === '_global') return '_global'
  const sane = String(cwd).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
  return sane + '_' + memSha16(cwd).slice(0, 8)
}

/** 归一化：小写、全角转半角、去空白与标点——近重复检测的公共底座。 */
function memNormText(text: string): string {
  let s = String(text).toLowerCase()
  s = s.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248)).replace(/\u3000/g, ' ')
  return s.replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** 相似度：完全相等 / 短串被长串包含 → 1；否则二元组 Jaccard。 */
export function memDupScore(a: string, b: string): number {
  const x = memNormText(a)
  const y = memNormText(b)
  if (x === '' || y === '') return 0
  if (x === y) return 1
  const pair = x.length <= y.length ? [x, y] : [y, x]
  const short = pair[0]!
  const long = pair[1]!
  if (long.includes(short)) return 1
  const grams = (t: string): Set<string> => {
    const set = new Set<string>()
    if (t.length === 1) set.add(t)
    for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
    return set
  }
  const A = grams(x)
  const B = grams(y)
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  const union = A.size + B.size - inter
  return union === 0 ? 0 : inter / union
}

export interface MemoryPersonaPart {
  file: string
  wsKey: string
  entries: MemoryEntry[]
}

/** 一个人设的所有分片：残留扁平文件（算 _global）+ 各 wsKey 目录（跳过 _backup*）。 */
export function memPersonaParts(dir: string, personaId: string): MemoryPersonaPart[] {
  const parts: MemoryPersonaPart[] = []
  const flat = memoryFile(dir, personaId)
  try {
    if (fs.statSync(flat).isFile()) parts.push({ file: flat, wsKey: '_global', entries: readFileOf(flat).entries })
  } catch {
    /* 没有扁平文件 */
  }
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    /* 目录还不存在 */
  }
  for (const name of names) {
    if (name.startsWith('_backup')) continue
    const sub = path.join(dir, name)
    let st: fs.Stats
    try {
      st = fs.statSync(sub)
    } catch {
      continue
    }
    if (!st.isDirectory()) continue
    const file = memoryFile(sub, personaId)
    try {
      if (!fs.statSync(file).isFile()) continue
    } catch {
      continue
    }
    parts.push({ file, wsKey: name, entries: readFileOf(file).entries })
  }
  return parts
}

/** 跨目录合并 + 按 id 去重（先出现的分片优先）。 */
export function memMergedEntries(dir: string, personaId: string): MemoryEntry[] {
  const seen = new Set<string>()
  const entries: MemoryEntry[] = []
  for (const part of memPersonaParts(dir, personaId)) {
    for (const entry of part.entries) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      entries.push(entry)
    }
  }
  return entries
}

export interface MemoryMigrationReport {
  migrated: Array<{ persona: string; ok: boolean; before: number; after: number; backup?: string }>
  ok: boolean
}

/**
 * 幂等迁移：旧扁平 memory/<id>.json → memory/_global/<id>.json。
 * 先备份到 _backup-20261207/（永不删），迁后校验条数与逐条 text；
 * 目标已存在（旧进程重启前又写了扁平文件）则按 id 并入不丢条。校验不过不删源文件。
 */
export function memEnsureLayout(dir: string): MemoryMigrationReport {
  const report: MemoryMigrationReport = { migrated: [], ok: true }
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return report
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const flat = path.join(dir, name)
    try {
      if (!fs.statSync(flat).isFile()) continue
      const personaId = name.slice(0, -5)
      const before = readFileOf(flat).entries
      const backupDir = path.join(dir, '_backup-20261207')
      const backupFile = path.join(backupDir, name)
      fs.mkdirSync(backupDir, { recursive: true })
      if (!fs.existsSync(backupFile)) fs.copyFileSync(flat, backupFile)
      const globalDir = path.join(dir, '_global')
      fs.mkdirSync(globalDir, { recursive: true })
      const target = memoryFile(globalDir, personaId)
      const fresh = !fs.existsSync(target)
      if (fresh) {
        fs.copyFileSync(flat, target)
      } else {
        const existing = readFileOf(target).entries
        const ids = new Set(existing.map((entry) => entry.id))
        const extra = before.filter((entry) => !ids.has(entry.id))
        if (extra.length > 0 && !writeFileOf(target, [...existing, ...extra])) throw new Error('write target failed')
      }
      const after = readFileOf(target).entries
      const byId = new Map(after.map((entry) => [entry.id, entry]))
      const textsOk = before.every((entry) => byId.get(entry.id)?.text === entry.text)
      const countOk = fresh ? after.length === before.length : after.length >= before.length
      if (!textsOk || !countOk) {
        report.ok = false
        report.migrated.push({ persona: personaId, ok: false, before: before.length, after: after.length })
        continue
      }
      fs.unlinkSync(flat)
      report.migrated.push({ persona: personaId, ok: true, before: before.length, after: after.length, backup: backupFile })
    } catch {
      report.ok = false
    }
  }
  return report
}

const MEM_NEG_WORDS = ['不', '没', '无', '别', '勿', '未', '否', '禁', 'never', 'no', 'not', "don't", 'avoid']

/** 主题词：英文/数字词（≥2 字符）整词；中文连续段切二元组。 */
function memTopicTokens(text: string): Set<string> {
  const set = new Set<string>()
  const words = String(text).toLowerCase().match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g) ?? []
  for (const word of words) {
    if (/[\u4e00-\u9fff]/.test(word)) {
      for (let i = 0; i + 1 < word.length; i++) set.add(word.slice(i, i + 2))
    } else {
      set.add(word)
    }
  }
  return set
}

export interface MemoryAuditCandidate {
  kind: 'near-dup' | 'conflict-candidate'
  a: string
  b: string
  score?: number
  reason: string
}

/** 只列候选不裁决：近重复对（同 add 阈值）+ 矛盾候选（主题重叠≥2 且 否定词差/数值不同/日期不同）。 */
export function memAuditPairs(entries: MemoryEntry[]): MemoryAuditCandidate[] {
  const candidates: MemoryAuditCandidate[] = []
  const tokens = entries.map((entry) => memTopicTokens(entry.text))
  const nums = entries.map((entry) => (String(entry.text).match(/\d+(?:\.\d+)?/g) ?? []).join(','))
  const dates = entries.map((entry) => (String(entry.text).match(/\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2})?/g) ?? []).join(','))
  const negs = entries.map((entry) => MEM_NEG_WORDS.some((word) => entry.text.toLowerCase().includes(word)))
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const score = memDupScore(entries[i]!.text, entries[j]!.text)
      if (score >= 0.85) {
        candidates.push({ kind: 'near-dup', a: entries[i]!.id, b: entries[j]!.id, score: Math.round(score * 100) / 100, reason: '归一化包含/二元组Jaccard=' + score.toFixed(2) + '>=0.85' })
        continue
      }
      let overlap = 0
      for (const token of tokens[i]!) if (tokens[j]!.has(token)) overlap++
      if (overlap < 2) continue
      const reasons: string[] = []
      if (negs[i] !== negs[j]) reasons.push('否定词差')
      if (nums[i] !== '' && nums[j] !== '' && nums[i] !== nums[j]) reasons.push('数值不同')
      if (dates[i] !== '' && dates[j] !== '' && dates[i] !== dates[j]) reasons.push('日期不同')
      if (reasons.length > 0) candidates.push({ kind: 'conflict-candidate', a: entries[i]!.id, b: entries[j]!.id, reason: '主题词重叠' + overlap + '>=2 且 ' + reasons.join('+') })
    }
  }
  return candidates
}

export interface MemoryAddResult {
  ok: true
  entry: MemoryEntry
  merged?: boolean
  mergedInto?: string
}

export interface MemoryMergeResult {
  ok: true
  entry: MemoryEntry
  mergedIds: string[]
  missing: string[]
}

export interface MemoryAuditResult {
  ok: true
  persona: string
  count: number
  candidates: MemoryAuditCandidate[]
}

export interface MemoryService {
  readonly dir: string
  ensureLayout(): MemoryMigrationReport
  list(personaId: string): MemoryEntry[]
  add(personaId: string, text: string, options?: { importance?: unknown; source?: 'tool' | 'manual'; workspace?: string }): MemoryAddResult | { ok: false; error: string }
  update(personaId: string, id: string, patch: { text?: unknown; importance?: unknown }): boolean
  remove(personaId: string, id: string): boolean
  clear(personaId: string): boolean
  textFor(personaId: string, budget?: number): string
  merge(personaId: string, targetId: string, sourceIds: string[], text?: string): MemoryMergeResult | { ok: false; error: string }
  audit(personaId: string, query?: string): MemoryAuditResult
  counts(): Record<string, number>
}

export function createMemoryService(dshHome: string, budget: number = DEFAULT_MEMORY_BUDGET): MemoryService {
  const dir = memoryDir(dshHome)
  const ensureLayout = (): MemoryMigrationReport => memEnsureLayout(dir)
  const partsOf = (personaId: string): MemoryPersonaPart[] => memPersonaParts(dir, personaId)
  const findPart = (parts: MemoryPersonaPart[], id: string): MemoryPersonaPart | undefined =>
    parts.find((part) => part.entries.some((entry) => entry.id === id))

  return {
    dir,
    ensureLayout,
    list(personaId) {
      ensureLayout()
      return sortEntries(memMergedEntries(dir, personaId))
    },
    add(personaId, text, options) {
      ensureLayout()
      const value = escapeLine(text).slice(0, MAX_ENTRY_CHARS)
      if (value === '') return { ok: false, error: '记忆内容不能为空' }
      const workspace = typeof options?.workspace === 'string' && options.workspace.trim() !== '' ? options.workspace : '_global'
      const wsKey = memWsKeyOf(workspace)
      const parts = partsOf(personaId)
      const now = new Date().toISOString()
      const importance = normalizeImportance(options?.importance)
      const mergedAll: MemoryEntry[] = []
      const seen = new Set<string>()
      for (const part of parts) for (const entry of part.entries) {
        if (seen.has(entry.id)) continue
        seen.add(entry.id)
        mergedAll.push(entry)
      }
      // 近重复：合并优先于新增——命中最高分的旧条，不 push。
      let best: MemoryEntry | null = null
      let bestScore = 0
      for (const entry of mergedAll) {
        const score = memDupScore(value, entry.text)
        if (score >= 0.85 && score > bestScore) {
          best = entry
          bestScore = score
        }
      }
      if (best) {
        const part = findPart(parts, best.id)!
        const hit = part.entries.find((entry) => entry.id === best!.id)!
        const oldText = hit.text
        const incomingId = makeId()
        hit.text = value.length >= oldText.length ? value : oldText
        hit.importance = Math.max(hit.importance, importance) as MemoryImportance
        hit.updatedAt = now
        hit.mergedFrom = [...Array.isArray(hit.mergedFrom) ? hit.mergedFrom : [], { id: incomingId, oldText, at: now }]
        if (!writeFileOf(part.file, part.entries)) return { ok: false, error: '记忆写不进去（磁盘/权限）' }
        return { ok: true, entry: hit, merged: true, mergedInto: hit.id }
      }
      let part = parts.find((p) => p.wsKey === wsKey)
      if (!part) {
        part = { file: memoryFile(path.join(dir, wsKey), personaId), wsKey, entries: [] }
        parts.push(part)
      }
      const entry: MemoryEntry = {
        id: makeId(),
        text: value,
        createdAt: now,
        importance,
        source: options?.source === 'tool' ? 'tool' : 'manual',
        workspace,
      }
      part.entries.push(entry)
      // 超上限才淘汰：跨目录合并计数，victim 从所在目录文件里 splice。
      const dirty = new Set<string>([part.file])
      const all: Array<{ entry: MemoryEntry; part: MemoryPersonaPart }> = []
      const seen2 = new Set<string>()
      for (const p of parts) for (const e of p.entries) {
        if (seen2.has(e.id)) continue
        seen2.add(e.id)
        all.push({ entry: e, part: p })
      }
      let total = all.length
      while (total > MAX_ENTRIES) {
        const victim = [...all].sort((a, b) => a.entry.importance - b.entry.importance || a.entry.createdAt.localeCompare(b.entry.createdAt))[0]
        if (!victim) break
        victim.part.entries.splice(victim.part.entries.indexOf(victim.entry), 1)
        all.splice(all.indexOf(victim), 1)
        dirty.add(victim.part.file)
        total--
      }
      for (const file of dirty) {
        const p = parts.find((pp) => pp.file === file)!
        if (!writeFileOf(file, p.entries)) return { ok: false, error: '记忆写不进去（磁盘/权限）' }
      }
      return { ok: true, entry }
    },
    update(personaId, id, patch) {
      ensureLayout()
      const parts = partsOf(personaId)
      const part = findPart(parts, id)
      if (!part) return false
      const hit = part.entries.find((entry) => entry.id === id)!
      if (typeof patch.text === 'string') hit.text = escapeLine(patch.text).slice(0, MAX_ENTRY_CHARS)
      if (patch.importance !== undefined) hit.importance = normalizeImportance(patch.importance)
      hit.updatedAt = new Date().toISOString()
      return writeFileOf(part.file, part.entries)
    },
    remove(personaId, id) {
      ensureLayout()
      const parts = partsOf(personaId)
      const part = findPart(parts, id)
      if (!part) return false
      const next = part.entries.filter((entry) => entry.id !== id)
      return writeFileOf(part.file, next)
    },
    clear(personaId) {
      ensureLayout()
      const parts = partsOf(personaId)
      if (parts.length === 0) return writeFileOf(memoryFile(path.join(dir, '_global'), personaId), [])
      let ok = true
      for (const part of parts) {
        if (!writeFileOf(part.file, [])) ok = false
      }
      return ok
    },
    textFor(personaId, limit = budget) {
      ensureLayout()
      return composeMemoryText(memMergedEntries(dir, personaId), limit)
    },
    merge(personaId, targetId, sourceIds, text) {
      ensureLayout()
      const parts = partsOf(personaId)
      const targetPart = findPart(parts, targetId)
      if (!targetPart) return { ok: false, error: '没有目标条目（targetId 不对）' }
      const target = targetPart.entries.find((entry) => entry.id === targetId)!
      const now = new Date().toISOString()
      const ids = [...new Set((Array.isArray(sourceIds) ? sourceIds : []).map((id) => String(id ?? '')).filter((id) => id !== '' && id !== targetId))]
      const mergedIds: string[] = []
      const missing: string[] = []
      const dirty = new Set<string>()
      for (const id of ids) {
        const part = findPart(parts, id)
        if (!part) {
          missing.push(id)
          continue
        }
        const source = part.entries.find((entry) => entry.id === id)!
        target.mergedFrom = [...Array.isArray(target.mergedFrom) ? target.mergedFrom : [], { id: source.id, oldText: source.text, at: now }]
        target.importance = Math.max(target.importance, source.importance) as MemoryImportance
        part.entries.splice(part.entries.indexOf(source), 1)
        dirty.add(part.file)
        mergedIds.push(id)
      }
      if (typeof text === 'string' && text.trim() !== '') target.text = escapeLine(text).slice(0, MAX_ENTRY_CHARS)
      target.updatedAt = now
      dirty.add(targetPart.file)
      for (const file of dirty) {
        const part = parts.find((p) => p.file === file)!
        if (!writeFileOf(file, part.entries)) return { ok: false, error: '记忆写不进去（磁盘/权限）' }
      }
      return { ok: true, entry: target, mergedIds, missing }
    },
    audit(personaId, query) {
      ensureLayout()
      const q = typeof query === 'string' ? query.trim() : ''
      const entries = sortEntries(memMergedEntries(dir, personaId)).filter((entry) => q === '' || entry.text.includes(q))
      return { ok: true, persona: personaId, count: entries.length, candidates: memAuditPairs(entries) }
    },
    counts() {
      ensureLayout()
      const result: Record<string, number> = {}
      const seen = new Set<string>()
      const addPart = (file: string): void => {
        const personaId = path.basename(file).slice(0, -5)
        for (const entry of readFileOf(file).entries) {
          const key = personaId + ':' + entry.id
          if (seen.has(key)) continue
          seen.add(key)
          result[personaId] = (result[personaId] ?? 0) + 1
        }
      }
      try {
        for (const name of fs.readdirSync(dir)) {
          if (name.endsWith('.json')) {
            const f = path.join(dir, name)
            try {
              if (fs.statSync(f).isFile()) addPart(f)
            } catch {
              /* 单个文件读不到不影响别人 */
            }
            continue
          }
          if (name.startsWith('_backup')) continue
          const sub = path.join(dir, name)
          try {
            if (!fs.statSync(sub).isDirectory()) continue
            for (const inner of fs.readdirSync(sub)) {
              if (!inner.endsWith('.json')) continue
              const f = path.join(sub, inner)
              try {
                if (fs.statSync(f).isFile()) addPart(f)
              } catch {
                /* 同上 */
              }
            }
          } catch {
            /* 同上 */
          }
        }
      } catch {
        /* 目录还不存在 = 没有记忆 */
      }
      return result
    },
  }
}
