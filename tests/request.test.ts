/**
 * request.test —— 「肥鱼写需求」的判据。
 *
 * 钉四件事，任何一件松了整条链路就会退化成"看起来专业"：
 *   ① 段闸：来源 <3 条或没有一手来源必须红；
 *   ② 缺料三问：缺参考物/成功标准/冻结项要问，答过了不许再问；
 *   ③ 九节校验：缺节、非目标 >5、没人判、引用 <3 条必须红；
 *   ④ 工具两阶段：plan 先问后搜，compose 不过闸不落盘。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gateStage, isNoiseUrl, isPrimarySource, questionsFor, termsOf, STAGES } from '../src/request/stages.js'
import { createBudget, parseSearchText, runStage } from '../src/request/search.js'
import { validateSections, archiveFilePath } from '../src/request/render.js'
import { collectCitations } from '../src/request/merge.js'
import { buildRequestTools } from '../src/request/tools.js'
import type { SearchHit, SectionMap } from '../src/request/types.js'

function hit(url: string, title = 'title'): SearchHit {
  return { title, url, snippet: '' }
}

test('段闸：来源不足与没有一手来源都要红', () => {
  assert.equal(gateStage([]).ok, false)
  assert.equal(gateStage([hit('https://a.com/1'), hit('https://a.com/2')]).ok, false)
  const blogs = gateStage([hit('https://a.com/1'), hit('https://b.com/2'), hit('https://c.com/3')])
  assert.equal(blogs.ok, false)
  assert.match(blogs.reason, /一手来源/)
  const mixed = gateStage([
    hit('https://a.com/1'),
    hit('https://b.com/2'),
    hit('https://arxiv.org/abs/2401.0001'),
  ])
  assert.equal(mixed.ok, true)
  assert.equal(mixed.primary, 1)
})

test('query 术语化：整句原话不许直接进检索（实测会搜出「帮」字释义）', () => {
  const terms = termsOf('帮我设计⌈关卡场景信息UI⌋：① 玩家角色血量；② 关卡击杀进度(击杀数/max)')
  assert.doesNotMatch(terms, /帮我|设计|⌈|①|：/)
  assert.match(terms, /关卡/)
  assert.ok(terms.length <= 20, '术语串不该超过 20 字：' + terms)
})

test('噪声域名（百科字义/天气）直接丢，不当来源', () => {
  assert.equal(isNoiseUrl('https://baike.baidu.com/item/%E5%B8%AE/4012240'), true)
  assert.equal(isNoiseUrl('https://www.weather.com.cn/weather/101121708.shtml'), true)
  assert.equal(isNoiseUrl('https://github.com/x/y'), false)
})

test('硬闸：任一段一手来源为 0 就返回 blocked，不给 plan', async () => {
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    // 只有噪声域名：过不了段闸
    search: async () => '帮 _百度百科\nhttps://baike.baidu.com/item/x\n天气\nhttps://www.weather.com.cn/y\n杂项\nhttps://example.com/z',
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const payload = JSON.parse(
    await (tool.execute as (args: unknown) => Promise<string>)({
      requirement: '帮我设计关卡场景信息UI，血量与击杀进度，帧率不低于55，不许动技能表',
      refs: ['ref.png'],
    }),
  )
  assert.equal(payload.status, 'blocked', '不过闸必须 blocked：' + JSON.stringify(payload).slice(0, 200))
  assert.equal(payload.questions[0].id, 'terms')
})

test('一手来源只认论文/官方文档/源码/百科', () => {
  assert.equal(isPrimarySource('https://arxiv.org/abs/2401.0001'), true)
  assert.equal(isPrimarySource('https://github.com/x/y'), true)
  assert.equal(isPrimarySource('https://developer.mozilla.org/zh-CN/docs/Web'), true)
  assert.equal(isPrimarySource('https://zhuanlan.zhihu.com/p/123'), false)
})

test('缺料三问：缺参考物/成功标准/冻结项各问一条，答过就不问', () => {
  const questions = questionsFor('加个火焰特效', [])
  assert.deepEqual(questions.map((item) => item.id), ['refs', 'success', 'frozen'])
  for (const question of questions) assert.notEqual(question.def.trim(), '')

  const answered = questionsFor('加个火焰特效', [], { refs: '看这张图', success: '帧率≥55', frozen: '不动接口' })
  assert.equal(answered.length, 0)

  const measured = questionsFor('把加载时间从 3s 降到 1s，不许动接口', ['a.png'])
  assert.equal(measured.length, 0)
})

test('检索文本解析：标题行 + URL 行，序号前缀要剥掉', () => {
  const text = '1. 火焰特效实现 — 粒子系统怎么搭\nhttps://example.com/fire\n2. 参考视频\nhttps://example.com/video'
  const hits = parseSearchText(text)
  assert.equal(hits.length, 2)
  assert.equal(hits[0]?.url, 'https://example.com/fire')
  assert.equal(hits[0]?.title, '火焰特效实现')
  assert.match(String(hits[0]?.snippet), /粒子系统/)
  assert.equal(parseSearchText('抱歉没找到').length, 0)
})

test('runStage：预算是硬上限，用光就停并写 degraded', async () => {
  const stage = STAGES[0]
  assert.ok(stage)
  const budget = createBudget(1)
  let calls = 0
  const result = await runStage(stage, '火焰特效', [], {
    budget,
    seen: new Set<string>(),
    search: async () => {
      calls += 1
      return 'a — b\nhttps://example.com/a'
    },
  })
  assert.equal(calls, 1)
  assert.equal(budget.used, 1)
  assert.equal(result.queries.length, 1)
  assert.ok(result.degraded !== undefined)
})

test('九节校验：缺节/非目标超 5/没人判/引用不足全部要红', async () => {
  const good: SectionMap = {
    s1: '把战斗中的火焰特效做出稀薄灰白、2 秒内散开的效果。',
    s2: '- 自动：粒子数 ≤ 200，判据命令 tools/fx-check.ps1；人判：对比参考图肉眼不明显偏差。',
    s3: '- 改 client/fx/fire.ts',
    s4: '- 不动技能表\n- 不改数值',
    s5: '- 不动数据结构',
    s6: '- 粒子系统主路线；备选 shader 顶点动画；理由：现有渲染管线支持。',
    s7: '- 第一层：能看到粒子；第二层：能调参数',
    s8: '- 假设：现有帧率 >55；未决：风格由用户拍板。',
    s9: '- https://arxiv.org/abs/2401.0001\n- https://developer.mozilla.org/docs/Web/API\n- src/main.js:275',
  }
  assert.equal(validateSections(good).ok, true)

  const missing = validateSections({ ...good, s9: '' })
  assert.equal(missing.ok, false)
  assert.match(missing.violations.join('；'), /缺第 9 节/)

  const tooMany = validateSections({ ...good, s4: '- 1\n- 2\n- 3\n- 4\n- 5\n- 6' })
  assert.match(tooMany.violations.join('；'), /上限 5 条/)

  const noHuman = validateSections({ ...good, s2: '- 自动：粒子数 ≤ 200，判据命令 tools/fx-check.ps1 跑通即可。' })
  assert.match(noHuman.violations.join('；'), /人眼判据|人工/)

  const fewRefs = validateSections({ ...good, s9: '- https://arxiv.org/abs/2401.0001' })
  assert.match(fewRefs.violations.join('；'), /至少 3 条/)
})

test('存档路径：slug 清洗 + _需求 目录 + 时间戳', () => {
  const filePath = archiveFilePath('C:/work', '给 火 焰 加个 特效/改一下', Date.UTC(2026, 11, 1, 5, 0, 0))
  assert.match(filePath, /_需求\//)
  assert.match(filePath, /^C:\/work\/_需求\//)
  assert.doesNotMatch(filePath.split('/').pop() ?? '', /[ /]/)
})

test('工具 plan：缺料先返回 needs_input，不触发检索', async () => {
  let searched = 0
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    search: async () => {
      searched += 1
      return 'a — b\nhttps://arxiv.org/abs/1'
    },
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const raw = await (tool.execute as (args: unknown) => Promise<string>)({ requirement: '加个火焰特效' })
  const payload = JSON.parse(raw)
  assert.equal(payload.status, 'needs_input')
  assert.equal(payload.questions.length, 3)
  assert.equal(searched, 0)
})

test('工具 plan：补齐输入后跑四段并返回段闸', async () => {
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    search: async () => 'a — b\nhttps://arxiv.org/abs/1\nhttps://example.com/x\nhttps://example.com/y',
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const raw = await (tool.execute as (args: unknown) => Promise<string>)({
    requirement: '把战斗火焰做成 2 秒内散开的灰白烟，不许动接口',
    refs: ['ref.png'],
    depth: 4,
  })
  const payload = JSON.parse(raw)
  assert.equal(payload.status, 'plan')
  assert.equal(payload.stages.length, 4)
  assert.equal(payload.budget.used, 6)
  assert.equal(payload.stages[3].gate.ok, true)
})

test('工具 compose：不过闸不落盘，过了才落盘', async () => {
  const saved: Array<{ filePath: string; content: string }> = []
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    now: () => Date.UTC(2026, 11, 1, 5, 0, 0),
    save: (filePath, content) => {
      saved.push({ filePath, content })
    },
    search: async () => '',
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const execute = tool.execute as (args: unknown) => Promise<string>

  const rejected = JSON.parse(await execute({ requirement: 'x', mode: 'compose', sections: { s1: '太短' } }))
  assert.equal(rejected.status, 'rejected')
  assert.equal(saved.length, 0)

  const sections: SectionMap = {
    s1: '把战斗中的火焰特效做出稀薄灰白、2 秒内散开的效果。',
    s2: '- 自动：粒子数 ≤ 200；人判：对比参考图肉眼不明显偏差。',
    s3: '- 改 client/fx/fire.ts',
    s4: '- 不动技能表',
    s5: '- 不动数据结构',
    s6: '- 粒子系统主路线，理由：现有渲染管线支持。',
    s7: '- 第一层：能看到粒子；第二层：能调参数',
    s8: '- 假设：现有帧率 >55；未决：风格由用户拍板。',
    s9: '- https://arxiv.org/abs/2401.0001\n- https://developer.mozilla.org/docs/Web/API\n- src/main.js:275',
  }
  const ok = JSON.parse(await execute({ requirement: '加个火焰特效', mode: 'compose', sections }))
  assert.equal(ok.status, 'ok')
  assert.equal(saved.length, 1)
  assert.match(saved[0]?.filePath ?? '', /_需求\//)
  assert.match(saved[0]?.content ?? '', /## 9\. 参考索引/)
})

test('引用去重：同 URL 只留一条', () => {
  const citations = collectCitations([
    { id: 'reality', title: 'A', queries: [], hits: [hit('https://a.com/1'), hit('https://b.com/1')], gate: { ok: true, sources: 2, primary: 1, reason: '' } },
    { id: 'domain', title: 'B', queries: [], hits: [hit('https://a.com/1'), hit('https://c.com/1')], gate: { ok: true, sources: 2, primary: 1, reason: '' } },
  ])
  assert.deepEqual(citations.map((item) => item.url), ['https://a.com/1', 'https://b.com/1', 'https://c.com/1'])
})

test('research 路径：证据结构不合格返回 blocked，不走服务端检索', async () => {
  let searched = 0
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    search: async () => {
      searched += 1
      return 'x'
    },
    exists: () => true,
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const payload = JSON.parse(
    await (tool.execute as (args: unknown) => Promise<string>)({
      requirement: '把关卡 HUD 改成自适应，帧率不低于 55，不许动技能表',
      refs: ['L1_BattleLevel.ts'],
      research: [{ stage: 'reality', findings: [], sources: [], corrects: [] }],
    }),
  )
  assert.equal(payload.status, 'blocked')
  assert.equal(searched, 0, '交了 research 就不该再跑服务端检索')
  assert.equal(payload.questions[0].id, 'evidence')
})

test('research 路径：结构合格就返回 plan，段闸由证据算出来', async () => {
  const findings = [
    { claim: 'a', evidence: 'L1_BattleLevel.ts:120', action: '改自适应' },
    { claim: 'b', evidence: 'https://github.com/x/y', action: '无需改变' },
    { claim: 'c', evidence: 'docs/hud.md:9', action: '加断言' },
  ]
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    exists: () => true,
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const payload = JSON.parse(
    await (tool.execute as (args: unknown) => Promise<string>)({
      requirement: '把关卡 HUD 改成自适应，帧率不低于 55，不许动技能表',
      refs: ['L1_BattleLevel.ts'],
      research: [
        { stage: 'reality', findings, sources: ['L1_BattleLevel.ts:120', 'https://github.com/x/y', 'https://juejin.cn/1'], corrects: [] },
        { stage: 'domain', findings, sources: ['a.ts:1', 'b.ts:2', 'c.ts:3'], corrects: ['上一段说的新建 HUD 是错的，已存在'] },
      ],
    }),
  )
  assert.equal(payload.status, 'plan', JSON.stringify(payload).slice(0, 200))
  const reality = payload.stages.find((item: { id: string }) => item.id === 'reality')
  assert.equal(reality.gate.ok, true)
  assert.equal(reality.gate.primary, 2)
})

test('refs 里的本地路径不存在就直接打回（参考物必须是真东西）', async () => {
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    exists: (p: string) => p.includes('真实存在'),
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const payload = JSON.parse(
    await (tool.execute as (args: unknown) => Promise<string>)({
      requirement: '把关卡 HUD 改成自适应，帧率不低于 55，不许动技能表',
      refs: ['C:/work/不存在的文件.ts', '真实存在的.ts'],
    }),
  )
  assert.equal(payload.status, 'rejected')
  assert.ok(payload.violations[0].includes('参考物不存在'))
})

test('compose 用回 plan 的引用：文末「调研来源」不再空', async () => {
  const store = new Map<string, { citations: Array<{ title: string; url: string; snippet: string }>; gates: string; at: number }>()
  const saved: Record<string, string> = {}
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: (p: string, c: string) => {
      saved[p] = c
    },
    now: () => 1_700_000_000_000,
    remember: (k, v) => store.set(k, v),
    recall: (k) => store.get(k),
    search: async () => 'ARXIV\nhttps://arxiv.org/abs/2401.0001\nMDN\nhttps://developer.mozilla.org/x\nGH\nhttps://github.com/a/b',
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const requirement = '把关卡 HUD 改成自适应，帧率不低于 55，不许动技能表'
  const planned = JSON.parse(
    await (tool.execute as (args: unknown) => Promise<string>)({ requirement, refs: ['L1_BattleLevel.ts'] }),
  )
  assert.equal(planned.status, 'plan', JSON.stringify(planned).slice(0, 200))
  const sections: SectionMap = {
    s1: '把关卡 HUD 改成自适应布局，保住 55 帧。',
    s2: '自动：帧率命令 ≥55；人判：肉眼确认手机端不溢出、不压住技能条。',
    s3: '改 L1_BattleLevel.ts 的 HUD 容器与五项数据的排版。',
    s4: '- 不动技能表\n- 不动战斗数值',
    s5: '不动数据结构；单轮交付；性能本单不计。',
    s6: '主路线：flex + 视口单位；备选：媒体查询。取舍：少改 DOM。',
    s7: '① 布局改完能看；② 帧率命令能测；③ 手机端能验。',
    s8: '未决：460px 阈值是否要按机型调；假设：玩家分辨率 ≥720p。',
    s9: '- L1_BattleLevel.ts:120\n- https://arxiv.org/abs/2401.0001\n- https://developer.mozilla.org/x',
  }
  const composed = JSON.parse(await (tool.execute as (args: unknown) => Promise<string>)({ requirement, mode: 'compose', sections }))
  assert.equal(composed.status, 'ok', JSON.stringify(composed).slice(0, 300))
  const book = saved[composed.path]
  assert.ok(book, '需求书没落盘')
  assert.match(book, /调研来源/, '文末调研来源缺失')
  assert.match(book, /arxiv\.org/, '调研引用没写进文末')
})

test('执行者=子代理：compose 不交 sections 时真的派子代理', async () => {
  const spawned: string[] = []
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    readConfig: () => ({ executor: 'subagent', model: '', effort: 'high', stages: [1, 1, 1, 1], draftAfter: false }) as never,
    spawnSubagent: async (task) => {
      spawned.push(task.prompt)
      return { ok: true, name: 'writer-1' }
    },
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const payload = JSON.parse(
    await (tool.execute as (args: unknown, exec?: unknown) => Promise<string>)(
      { requirement: '把关卡 HUD 改成自适应，帧率不低于 55，不许动技能表', mode: 'compose' },
      { agent: {}, signal: undefined },
    ),
  )
  assert.equal(payload.status, 'delegated')
  assert.equal(payload.child, 'writer-1')
  assert.equal(spawned.length, 1)
  assert.match(spawned[0] ?? '', /draft_requirement/)
  assert.match(spawned[0] ?? '', /把关卡 HUD 改成自适应/)
})

test('执行者=子代理：派不出去要给能照做的下一步，而不是抛错', async () => {
  const tools = buildRequestTools({
    skillBody: () => 'guide',
    log: () => undefined,
    cwd: () => 'C:/work',
    save: () => undefined,
    readConfig: () => ({ executor: 'subagent', model: '', effort: 'high', stages: [1, 1, 1, 1], draftAfter: false }) as never,
    spawnSubagent: async () => ({ ok: false, message: '宿主没有 subagents 服务' }),
  })
  const tool = tools.find((item) => item.name === 'draft_requirement')
  assert.ok(tool)
  const payload = JSON.parse(
    await (tool.execute as (args: unknown, exec?: unknown) => Promise<string>)({ requirement: '把关卡 HUD 改成自适应，帧率不低于 55', mode: 'compose' }),
  )
  assert.equal(payload.status, 'needs_delegation')
  assert.match(payload.reason, /subagents/)
  assert.ok(payload.fallback.length > 10)
})
