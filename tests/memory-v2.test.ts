/**
 * memory-v2.test — 记忆库 v2（0.9.0-dafeiyu.196 移植）的判据。
 *
 * 契约：design/memory-v2-contract-20261207.md（用户 2026-12-07 立项批准：
 * cap 500 / 注入预算 2000 / 目录法 memory/<wsKey>/<persona>.json / 近重复自动合并 + 矛盾候选只列不裁决）。
 * 每条用例名里带它防的事故；夹具先自检，再做反向判据（纪律二）。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  composeMemoryText,
  createMemoryService,
  DEFAULT_MEMORY_BUDGET,
  MAX_ENTRIES,
  memDupScore,
  memEnsureLayout,
  memMergedEntries,
  memPersonaParts,
  memWsKeyOf,
  memoryDir,
  memoryFile,
  readFileOf,
  sortEntries,
  type MemoryEntry,
} from '../src/memory/service.js'
import { startMemory } from '../src/memory/start.js'
import { personaMemorySummary } from '../src/persona/host.js'

function tempHome(): { home: string; cleanup: () => void } {
  const home = mkdtempSync(path.join(tmpdir(), 'dafeiyu-memv2-'))
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

function entry(id: string, text: string, extra: Partial<MemoryEntry> = {}): MemoryEntry {
  return { id, text, createdAt: '2026-12-01T00:00:00.000Z', importance: 2, source: 'manual', ...extra }
}

function seedFile(file: string, entries: MemoryEntry[]): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ version: 1, entries }))
}

test('v2 常量：cap=500、注入预算=2000（旧 100/800 已废，防「扩容没生效」）', () => {
  assert.equal(MAX_ENTRIES, 500)
  assert.equal(DEFAULT_MEMORY_BUDGET, 2000)
})

test('迁移：旧扁平 → _global/，先备份再迁，条数守恒 + 逐条 text 一致，幂等', () => {
  const { home, cleanup } = tempHome()
  try {
    const dir = memoryDir(home)
    const entries = [entry('a', '用户叫小蓝'), entry('b', '喜欢白米饭'), entry('c', '周日不上班')]
    seedFile(memoryFile(dir, 'p'), entries)
    const report = memEnsureLayout(dir)
    assert.equal(report.ok, true)
    assert.equal(report.migrated.length, 1)
    assert.equal(report.migrated[0]!.before, 3)
    assert.equal(report.migrated[0]!.after, 3)
    assert.ok(!existsSync(memoryFile(dir, 'p')), '迁完源文件要删（否则跨目录会双份）')
    const backup = path.join(dir, '_backup-20261207', 'p.json')
    assert.ok(existsSync(backup), '备份必须在（永不删）')
    assert.deepEqual(readFileOf(backup).entries.map((e) => e.text), entries.map((e) => e.text))
    const moved = readFileOf(memoryFile(path.join(dir, '_global'), 'p')).entries
    assert.deepEqual(moved.map((e) => e.text), entries.map((e) => e.text), '逐条 text 校验')
    // 幂等：再跑一次没有可迁的，也不许动已有数据
    const again = memEnsureLayout(dir)
    assert.equal(again.ok, true)
    assert.deepEqual(again.migrated, [])
    assert.deepEqual(readFileOf(memoryFile(path.join(dir, '_global'), 'p')).entries.map((e) => e.id), ['a', 'b', 'c'])
  } finally {
    cleanup()
  }
})

test('迁移：目标已存在（旧进程重启前又写了扁平）按 id 并入不丢条', () => {
  const { home, cleanup } = tempHome()
  try {
    const dir = memoryDir(home)
    seedFile(memoryFile(dir, 'p'), [entry('a', '扁平旧条'), entry('b', '两边都有')])
    seedFile(memoryFile(path.join(dir, '_global'), 'p'), [entry('b', '两边都有'), entry('c', '目录新条')])
    const report = memEnsureLayout(dir)
    assert.equal(report.ok, true)
    const merged = readFileOf(memoryFile(path.join(dir, '_global'), 'p')).entries
    assert.deepEqual(merged.map((e) => e.id).sort(), ['a', 'b', 'c'], '并入不丢条也不重复')
    assert.ok(!existsSync(memoryFile(dir, 'p')))
  } finally {
    cleanup()
  }
})

test('迁移反向：目标 text 对不上时校验必须红，且源文件不许删（防静默丢数据）', () => {
  const { home, cleanup } = tempHome()
  try {
    const dir = memoryDir(home)
    seedFile(memoryFile(dir, 'p'), [entry('a', '原文')])
    seedFile(memoryFile(path.join(dir, '_global'), 'p'), [entry('a', '被改过的文')])
    const report = memEnsureLayout(dir)
    assert.equal(report.ok, false, 'text 校验不过必须报红')
    assert.ok(existsSync(memoryFile(dir, 'p')), '校验不过源文件必须还在')
  } finally {
    cleanup()
  }
})

test('近重复：≥0.85 合并进旧条不 push，mergedFrom 留原文快照，text 取较长、importance 取 max', () => {
  const { home, cleanup } = tempHome()
  try {
    const service = createMemoryService(home)
    const first = service.add('p', '用户喜欢白米饭', { importance: 1 })
    assert.equal(first.ok, true)
    const dup = service.add('p', '用户喜欢白米饭的', { importance: 3 })
    assert.equal(dup.ok, true)
    assert.equal(dup.ok && dup.merged, true, '包含关系必须判近重复')
    assert.equal(dup.ok && dup.mergedInto, first.ok ? first.entry.id : '')
    const list = service.list('p')
    assert.equal(list.length, 1, '近重复不许 push 新条')
    const hit = list[0]!
    assert.equal(hit.text, '用户喜欢白米饭的', 'text 取较长者')
    assert.equal(hit.importance, 3, 'importance 取 max')
    assert.ok(hit.updatedAt, '合并要留 updatedAt')
    assert.equal(hit.mergedFrom?.length, 1)
    assert.equal(hit.mergedFrom?.[0]?.oldText, '用户喜欢白米饭', '旧文快照可回滚')
    // 全角/标点归一化：同一句话换个标点也要合并
    const punct = service.add('p', '用户喜欢白米饭的！', {})
    assert.equal(punct.ok && punct.merged, true, '标点差异不算新记忆')
    assert.equal(service.list('p').length, 1)
    // 反向：不相干的话必须 push
    const fresh = service.add('p', '今天天气不错', {})
    assert.equal(fresh.ok, true)
    assert.equal(fresh.ok && fresh.merged, undefined)
    assert.equal(service.list('p').length, 2)
  } finally {
    cleanup()
  }
})

test('近重复阈值边界：memDupScore 的包含/相等/无关三档（防阈值漂了没人知道）', () => {
  assert.equal(memDupScore('用户叫小蓝', '用户叫小蓝！'), 1, '归一化后相等')
  assert.equal(memDupScore('小蓝', '用户叫小蓝'), 1, '短串被包含')
  assert.ok(memDupScore('今天天气不错', '用户喜欢白米饭') < 0.85, '不相干必须低于阈值')
  assert.equal(memDupScore('', 'x'), 0, '空串不给分')
})

test('501 淘汰跨目录：victim 从所在目录文件 splice，别的目录不动', () => {
  const { home, cleanup } = tempHome()
  try {
    const service = createMemoryService(home)
    const dir = memoryDir(home)
    const wsA = memWsKeyOf('C:\\work\\a')
    const wsB = memWsKeyOf('D:\\work\\b')
    const mk = (i: number, imp: 1 | 2): MemoryEntry => entry(`e${i}`, `条目编号 ${String(i).padStart(4, '0')} 号内容`, { importance: imp, createdAt: new Date(Date.now() - (600 - i) * 1000).toISOString() })
    const aEntries: MemoryEntry[] = []
    const bEntries: MemoryEntry[] = []
    for (let i = 0; i < 250; i++) aEntries.push(mk(i, 2))
    for (let i = 250; i < 500; i++) bEntries.push(mk(i, i === 250 ? 1 : 2))
    seedFile(memoryFile(path.join(dir, wsA), 'p'), aEntries)
    seedFile(memoryFile(path.join(dir, wsB), 'p'), bEntries)
    assert.equal(service.list('p').length, 500, '夹具自检：两个目录合并必须正好 500')
    const over = service.add('p', '第五百零一条全新内容', { importance: 2, workspace: 'C:\\work\\a' })
    assert.equal(over.ok, true)
    const list = service.list('p')
    assert.equal(list.length, 500, '超 500 才淘汰，淘汰回 500')
    assert.ok(!list.some((e) => e.id === 'e250'), 'victim = 最不重要最旧（在 wsB 目录）')
    assert.equal(readFileOf(memoryFile(path.join(dir, wsA), 'p')).entries.length, 251, '新条落在当前工作区目录')
    assert.equal(readFileOf(memoryFile(path.join(dir, wsB), 'p')).entries.length, 249, 'victim 从所在目录 splice')
  } finally {
    cleanup()
  }
})

test('merge：source 快照进 target.mergedFrom 后删除，跨目录查找，missing 显形', () => {
  const { home, cleanup } = tempHome()
  try {
    const service = createMemoryService(home)
    const a = service.add('p', '目标条目原文', { importance: 1, workspace: 'C:\\work\\a' })
    const b = service.add('p', '来源条目一', { importance: 3, workspace: 'D:\\work\\b' })
    const c = service.add('p', '来源条目二', { importance: 2, workspace: 'C:\\work\\a' })
    assert.ok(a.ok && b.ok && c.ok)
    const targetId = a.ok ? a.entry.id : ''
    const result = service.merge('p', targetId, [b.ok ? b.entry.id : '', c.ok ? c.entry.id : '', 'nope', targetId])
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.mergedIds, [b.ok ? b.entry.id : '', c.ok ? c.entry.id : ''])
    assert.deepEqual(result.missing, ['nope'], '找不到的 id 要显形不是静默吞')
    assert.equal(result.entry.importance, 3, 'importance 取 max')
    assert.equal(result.entry.mergedFrom?.length, 2)
    assert.deepEqual(result.entry.mergedFrom?.map((s) => s.oldText), ['来源条目一', '来源条目二'])
    assert.equal(service.list('p').length, 1, 'source 删掉只剩 target')
    // 给 text 则覆盖；不给保留原文
    const d = service.add('p', '另一条', {})
    assert.ok(d.ok)
    const r2 = service.merge('p', targetId, [d.ok ? d.entry.id : ''], '合并后的新文本')
    assert.ok(r2.ok)
    assert.equal(r2.ok && r2.entry.text, '合并后的新文本')
    const bad = service.merge('p', 'not-exist', [])
    assert.equal(bad.ok, false, 'targetId 不对要报中文错')
  } finally {
    cleanup()
  }
})

test('audit：近重复对 + 矛盾候选（否定词差/数值不同/日期不同），只列不裁决、只读', () => {
  const { home, cleanup } = tempHome()
  try {
    const service = createMemoryService(home)
    // 夹具直接铺文件：add 会把近重复对自动合并掉，体检用的「还没整理的库」必须绕过 add。
    seedFile(memoryFile(path.join(memoryDir(home), '_global'), 'p'), [
      entry('n1', '用户喜欢白米饭'),
      entry('n2', '用户喜欢白米饭的'),
      // 矛盾候选：同主题词（用户/周日/上班）重叠≥2，否定词差
      entry('c1', '用户周日不上班'),
      entry('c2', '用户周日上班 9 点'),
    ])
    const before = JSON.stringify(memMergedEntries(memoryDir(home), 'p'))
    const result = service.audit('p')
    assert.equal(result.ok, true)
    assert.equal(result.count, 4)
    const kinds = result.candidates.map((c) => c.kind)
    assert.ok(kinds.includes('near-dup'), '近重复对要列出来')
    assert.ok(kinds.includes('conflict-candidate'), '矛盾候选要列出来')
    const conflict = result.candidates.find((c) => c.kind === 'conflict-candidate')!
    assert.match(conflict.reason, /主题词重叠/)
    assert.match(conflict.reason, /否定词差|数值不同/)
    // 只读：体检不许动数据
    assert.equal(JSON.stringify(memMergedEntries(memoryDir(home), 'p')), before)
    // query 过滤
    const filtered = service.audit('p', '白米饭')
    assert.equal(filtered.count, 2)
    assert.ok(filtered.candidates.every((c) => c.kind === 'near-dup'))
  } finally {
    cleanup()
  }
})

test('跨目录 update/remove：命中哪个目录就改哪个文件，合并视图同步', () => {
  const { home, cleanup } = tempHome()
  try {
    const service = createMemoryService(home)
    const a = service.add('p', '甲工作区的记忆', { workspace: 'C:\\work\\a' })
    const b = service.add('p', '乙工作区的记忆', { workspace: 'D:\\work\\b' })
    assert.ok(a.ok && b.ok)
    assert.equal(memPersonaParts(memoryDir(home), 'p').length, 2, '两个工作区两个目录')
    const bId = b.ok ? b.entry.id : ''
    assert.equal(service.update('p', bId, { text: '乙工作区改过的记忆', importance: 3 }), true)
    const updated = service.list('p').find((e) => e.id === bId)!
    assert.equal(updated.text, '乙工作区改过的记忆')
    assert.equal(updated.importance, 3)
    assert.ok(updated.updatedAt)
    assert.equal(service.remove('p', a.ok ? a.entry.id : ''), true)
    assert.equal(service.list('p').length, 1)
    assert.equal(service.remove('p', a.ok ? a.entry.id : ''), false, '删过的再删要回 false')
    // clear 把所有目录都清空
    assert.equal(service.clear('p'), true)
    assert.equal(service.list('p').length, 0)
  } finally {
    cleanup()
  }
})

test('wsKey 防碰撞：sanitize 后同名的两个 cwd 必须落不同目录；空/_global 归一', () => {
  const k1 = memWsKeyOf('C:\\work\\proj a')
  const k2 = memWsKeyOf('C:\\work\\proj_a')
  assert.notEqual(k1, k2, 'sanitize 撞名靠 sha1 后缀分开')
  assert.ok(k1.startsWith('C__work_proj_a_'), '前缀仍是 sanitize 结果（人可读）')
  assert.equal(memWsKeyOf(undefined), '_global')
  assert.equal(memWsKeyOf(''), '_global')
  assert.equal(memWsKeyOf('  '), '_global')
  assert.equal(memWsKeyOf('_global'), '_global')
})

test('counts：残留扁平 + 目录同 id 只数一次（防双份计数）', () => {
  const { home, cleanup } = tempHome()
  try {
    const dir = memoryDir(home)
    seedFile(memoryFile(dir, 'p'), [entry('a', '扁平条'), entry('b', '另一条')])
    seedFile(memoryFile(path.join(dir, '_global'), 'p'), [entry('a', '扁平条'), entry('c', '目录条')])
    const service = createMemoryService(home)
    // list 先触发迁移把扁平并入；counts 的 seen 去重是第二道保险
    assert.equal(service.list('p').length, 3)
    assert.deepEqual(service.counts(), { p: 3 })
  } finally {
    cleanup()
  }
})

test('注入预算 2000：超预算条目跳过不删，至少注入一条', () => {
  const { home, cleanup } = tempHome()
  try {
    const service = createMemoryService(home)
    for (let i = 0; i < 8; i++) {
      service.add('p', `长记忆 ${String(i).padStart(2, '0')}：` + '内容'.repeat(180), { importance: 2 })
    }
    assert.equal(service.list('p').length, 8, '裁剪只影响注入不删条目')
    const text = service.textFor('p')
    assert.ok(text.length <= DEFAULT_MEMORY_BUDGET, `注入必须 ≤2000 字，实际 ${text.length}`)
    assert.ok(text.split('\n').length >= 2, '至少注入一条')
    assert.ok(text.startsWith('## 长期记忆'))
    // composeMemoryText 默认预算就是 2000
    const entries = service.list('p')
    assert.equal(composeMemoryText(entries), text)
  } finally {
    cleanup()
  }
})

test('工具：record_memory 接 exec.cwd 打工作区标；read_memory 按 workspace 过滤（原始 cwd / wsKey 两档）', async () => {
  const { home, cleanup } = tempHome()
  try {
    const tools: Array<Record<string, unknown>> = []
    const ctx = {
      get(name: string, optional: true) {
        if (name === 'tools' && optional) return { register(definition: Record<string, unknown>) { tools.push(definition) } }
        if (name === 'dafeiyuPersona' && optional) return { lastPersonaId: () => 'p1' }
        return undefined
      },
      inject() { return () => undefined },
      provide() {},
    }
    const handle = startMemory(ctx as never, { dshHome: home, log: () => {} })
    const record = tools.find((t) => t.name === 'record_memory') as { execute: (args: Record<string, unknown>, exec?: unknown) => Promise<string> }
    const read = tools.find((t) => t.name === 'read_memory') as { execute: (args: Record<string, unknown>) => Promise<string> }
    const exec = { agent: { session: { header: { cwd: 'C:\\ws1' } } } }
    const wrote = await record.execute({ content: '甲工作区的约定' }, exec)
    assert.ok(wrote.includes('工作区 C:\\ws1'), wrote)
    await record.execute({ content: '乙工作区的约定' }, { agent: { session: { header: { cwd: 'D:\\ws2' } } } })
    assert.equal(handle.service.list('p1').length, 2)
    assert.equal(handle.service.list('p1').find((e) => e.text === '甲工作区的约定')?.workspace, 'C:\\ws1')
    const onlyA = await read.execute({ workspace: 'C:\\ws1' })
    assert.ok(onlyA.includes('甲工作区的约定'))
    assert.ok(!onlyA.includes('乙工作区的约定'))
    const byKey = await read.execute({ workspace: memWsKeyOf('C:\\ws1') })
    assert.ok(byKey.includes('甲工作区的约定'), 'wsKey 档也要能过滤')
    const none = await read.execute({ workspace: 'Z:\\nowhere' })
    assert.ok(none.includes('没有匹配'), none)
    const all = await read.execute({})
    assert.ok(all.includes('甲工作区的约定') && all.includes('乙工作区的约定'))
    assert.ok(all.includes('ws=C:\\ws1'), '跨工作区读取要带 ws 标')
    handle.stop()
  } finally {
    cleanup()
  }
})

test('summary：personaMemorySummary 报 cap/budget/workspaces/mergedCount，path 用 " ; " 连接', () => {
  const { home, cleanup } = tempHome()
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const service = createMemoryService(home)
    const a = service.add('p', '甲工作区记忆', { workspace: 'C:\\work\\a' })
    assert.ok(a.ok)
    service.add('p', '甲工作区记忆的', { workspace: 'C:\\work\\a' }) // 近重复合并 → mergedCount 1
    service.add('p', '乙工作区记忆', { workspace: 'D:\\work\\b' })
    const summary = personaMemorySummary('p') as {
      path: string; exists: boolean; count: number; bytes: number; mtime: string | null
      injectCount: number; injectChars: number; capped: boolean
      cap: number; budget: number; workspaces: Array<{ key: string; cwd: string; count: number; bytes: number; path: string }>
      mergedCount?: number
    }
    assert.equal(summary.exists, true)
    assert.equal(summary.count, 2, '近重复合并后跨目录共 2 条')
    assert.equal(summary.cap, 500)
    assert.equal(summary.budget, 2000)
    assert.equal(summary.capped, false)
    assert.equal(summary.workspaces.length, 2)
    assert.equal(summary.mergedCount, 1)
    assert.ok(summary.path.includes(' ; '), '多目录 path 用 " ; " 连接（兼容旧前端）')
    assert.ok(summary.bytes > 0)
    assert.ok(summary.mtime)
    assert.ok(summary.injectChars > 0 && summary.injectCount >= 1)
    const wsA = summary.workspaces.find((w) => w.cwd === 'C:\\work\\a')!
    assert.equal(wsA.count, 1)
    assert.ok(wsA.path.includes(memWsKeyOf('C:\\work\\a')))
    // 空库：empty 形状也要带 cap/budget/workspaces（前端 fallback 不崩）
    const empty = personaMemorySummary('no-such-persona') as { exists: boolean; cap: number; budget: number; workspaces: unknown[] }
    assert.equal(empty.exists, false)
    assert.equal(empty.cap, 500)
    assert.equal(empty.budget, 2000)
    assert.deepEqual(empty.workspaces, [])
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    cleanup()
  }
})

test('sortEntries 口径不变：重要度降序 → 新近度降序（合并视图仍用它）', () => {
  const entries = [
    entry('a', '旧关键', { importance: 3, createdAt: '2026-01-01T00:00:00.000Z' }),
    entry('b', '新普通', { importance: 1, createdAt: '2026-12-01T00:00:00.000Z' }),
    entry('c', '新关键', { importance: 3, createdAt: '2026-12-02T00:00:00.000Z' }),
  ]
  assert.deepEqual(sortEntries(entries).map((e) => e.id), ['c', 'a', 'b'])
})
