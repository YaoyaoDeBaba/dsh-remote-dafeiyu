/**
 * request/tools —— 肥鱼写需求（draft_requirement）+ 兜底指南（request_guide）。
 *
 * 为什么是两阶段（plan → compose）而不是一次到底：
 * 本插件没有 LLM 端口，工具自己不具备"做判断"的能力。四段调研的**检索**能在
 * 服务端跑，但 findings 的 action、九节的正文只能由调用方（模型）写。
 * 所以：plan 负责检索 + 缺料追问 + 段闸 + 给骨架提示；compose 负责校验 + 落盘。
 * 硬规矩（九节齐全/非目标≤5/人判判据/≥3 引用）全部在服务端判定，不靠模型自觉。
 */
import { CONFLICT_RULE, collectCitations, summarizeGates } from './merge.js'
import { archiveFilePath, renderBook, validateSections } from './render.js'
import { createBudget, MAX_SEARCHES, runStage, type SearchPort } from './search.js'
import { skeletonTemplate } from './draft.js'
import { checkResearch } from './research.js'
import { STAGES, questionsFor } from './stages.js'
import { depthFromStages, type RequestConfig } from './store.js'
import { SECTIONS, type Question, type SectionMap, type StageResult } from './types.js'

export interface RequestToolDeps {
  /** 联网检索端口；没挂上时 plan 仍能跑（每段标 degraded）。 */
  search?: SearchPort
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** skill 正文（单一真源，别在这里复制文案）。 */
  skillBody: () => string
  /** 工作区目录，决定 _需求/ 落在哪。 */
  cwd: () => string
  /** 落盘端口（node 侧实现，本文件不认 node:fs）。 */
  save: (filePath: string, content: string) => void
  now?: () => number
  maxSearches?: number
  /** 设置页「肥鱼写需求」栏的执行预算（执行者/模型/努力/四段/初版）。 */
  readConfig?: () => RequestConfig
  /** 读本地参考文件的头部（现状必须变成文字进需求，不能只回显路径）。 */
  readRef?: (filePath: string) => string
  /** 参考物里的本地路径是否存在（selfloop 那条：refs 必须指向存在的文件）。 */
  exists?: (filePath: string) => boolean
  /**
   * 真的派一个子代理（设置页「执行者=子代理」时用）。
   * 端口形状而不是直接调宿主：本文件不认 cordis，接线在 start.ts。
   */
  spawnSubagent?: (task: { label: string; prompt: string }, exec?: unknown) => Promise<{ ok: boolean; name?: string; message?: string }>
  /** 一次 plan 的结果留档，供同一会话的 compose 取引用（key = cwd + 需求原文）。 */
  remember?: (key: string, value: { citations: Array<{ title: string; url: string; snippet: string }>; gates: string; at: number }) => void
  recall?: (key: string) => { citations: Array<{ title: string; url: string; snippet: string }>; gates: string; at: number } | undefined
}

const OUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: unknown): unknown[] => [{ type: 'text', text: String(value) }],
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(asString(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => asString(item).trim()).filter((item) => item !== '')
}

/** 这个 ref 看起来像本地路径吗（URL / 产品名 / 报错原文都不算）。 */
function looksLocal(ref: string): boolean {
  if (/^[a-z]+:\/\//i.test(ref)) return false
  return /[\\/]/.test(ref) || /\.[a-z0-9]{1,6}$/i.test(ref)
}

/**
 * 派给子代理的任务书。写死三件事：原话原样、引用原样、落盘走同一个工具。
 * 不写「尽力写一份好文档」这种话——子代理会自由发挥，回不来。
 */
function subagentTask(
  requirement: string,
  refs: string[],
  remembered?: { citations: Array<{ title: string; url: string; snippet: string }>; gates: string },
): { label: string; prompt: string } {
  const lines = [
    '任务：把下面这条需求写成《专业需求书》，九节（s1..s9），写完调用 draft_requirement（mode=compose）落盘。',
    '',
    '用户原话（原样保留，不许 paraphrase）：',
    requirement,
  ]
  if (refs.length > 0) {
    lines.push('', '参考物：' + refs.join('、'))
  }
  if (remembered !== undefined && remembered.citations.length > 0) {
    lines.push('', '调研引用（写进第 9 节，别自己另编）：')
    for (const hit of remembered.citations.slice(0, 12)) lines.push('- ' + hit.url)
    lines.push('', '段闸：' + remembered.gates)
  }
  lines.push(
    '',
    '硬规矩（服务端会校验，不过就 rejected）：九节齐全；非目标 ≤5 条；第 2 节必须有一条人判判据；第 9 节 ≥3 条 URL 或 文件:行。',
    '做完只回一行：落盘路径 + 九节一句概述。',
  )
  return { label: '写需求书：' + requirement.trim().slice(0, 20), prompt: lines.join('\n') }
}

function answerMap(value: unknown): Record<string, string> {
  const input = asRecord(value)
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(input)) {
    const text = asString(raw).trim()
    if (text !== '') out[key] = text
  }
  return out
}

function planPayload(
  stages: StageResult[],
  budget: { used: number; max: number },
  config?: RequestConfig,
  refsPreview?: Array<{ path: string; head: string }>,
) {
  return {
    status: 'plan' as const,
    refsPreview,
    budgetPlan: config === undefined ? undefined : {
      executor: config.executor,
      model: config.model,
      effort: config.effort,
      draftAfter: config.draftAfter,
    },
    gates: summarizeGates(stages),
    budget,
    stages: stages.map((stage) => ({
      id: stage.id,
      title: stage.title,
      queries: stage.queries,
      gate: stage.gate,
      degraded: stage.degraded,
      hits: stage.hits.slice(0, 6).map((hit) => ({ title: hit.title, url: hit.url, snippet: hit.snippet })),
    })),
    citations: collectCitations(stages)
      .slice(0, 30)
      .map((hit) => ({ title: hit.title, url: hit.url })),
    skeleton: Object.fromEntries(SECTIONS.map((def) => [def.id, def.title + '：' + def.hint])),
    rules: CONFLICT_RULE,
    next:
      '把每段的「改变做法的动作」写进九节，然后 mode=compose 交 sections（键 s1..s9）落盘；不过闸会返回 rejected。' +
      (config?.executor === 'subagent'
        ? '设置页选了「派子代理跑」：写书这一步交给 subagent（模型 ' + (config.model === '' ? '默认' : config.model) + '、努力 ' + config.effort + '），本会话只负责汇总与验收。'
        : ''),
    maxSearches: budget.max,
  }
}

export function buildRequestTools(deps: RequestToolDeps): Array<Record<string, unknown>> {
  const now = deps.now ?? Date.now

  /**
   * 调用方自己交来的调研（方案 A）：跳过服务端检索，只验证据结构。
   * 这是「工具的价值是强制证据结构，不是替人搜」那条的落点。
   */
  function planFromResearch(requirement: string, research: unknown, refsPreview?: Array<{ path: string; head: string }>): string {
    const check = checkResearch(research)
    const stages = (Array.isArray(research) ? research : []).map((item) => {
      const stage = (item ?? {}) as Record<string, unknown>
      const id = String(stage.stage ?? '') as StageResult['id']
      const mine = check.byStage.find((entry) => entry.stage === String(stage.stage ?? ''))
      const sources = Number(mine?.sources ?? 0)
      const primary = Number(mine?.primary ?? 0)
      return {
        id,
        title: STAGES.find((def) => def.id === id)?.title ?? String(stage.stage ?? ''),
        queries: [],
        hits: Array.isArray(stage.sources)
          ? stage.sources.map((url) => ({ title: String(url), url: String(url), snippet: '（调用方提供）' }))
          : [],
        gate: {
          ok: sources >= 3 && primary >= 1,
          sources,
          primary,
          reason: sources >= 3 && primary >= 1 ? '' : '来源不足或没有一手来源',
        },
        source: 'agent' as const,
      }
    })
    if (!check.ok) {
      return JSON.stringify(
        {
          status: 'blocked',
          reason: '交回的调研证据结构不合格（工具只验结构，不替你搜）',
          violations: check.byStage.filter((item) => item.violations.length > 0),
          questions: [
            {
              id: 'evidence',
              q: '每条 findings 都要 claim + evidence（URL 或 文件:行）+ action；每段 sources ≥3 且 ≥1 一手；corrects 显式给（没有就 []）',
              def: '照 selfloop 的 validateResearch 口径：缺 evidence 等于没调查过',
              why: '空口断言进需求书，评审时无法回查，等于把噪声洗成了结论',
            },
          ],
        },
        null,
        2,
      )
    }
    const budget = { used: 0, max: deps.maxSearches ?? MAX_SEARCHES }
    const payload = planPayload(stages, budget, deps.readConfig?.(), refsPreview)
    queueRemember(requirement, stages, payload.gates)
    return JSON.stringify(payload, null, 2)
  }

  /** 把这一轮 plan 的引用留档，compose 时写进文末「调研来源」。 */
  function queueRemember(requirement: string, stages: StageResult[], gates: string): void {
    if (!deps.remember) return
    const citations = collectCitations(stages).map((hit) => ({ title: hit.title, url: hit.url, snippet: hit.snippet }))
    deps.remember(memoryKey(requirement), { citations, gates, at: now() })
  }

  function memoryKey(requirement: string): string {
    return deps.cwd() + '\u0000' + requirement.trim()
  }

  async function runPlan(
    requirement: string,
    refs: string[],
    depth: number,
    explicit?: string[],
    refsPreview?: Array<{ path: string; head: string }>,
  ): Promise<string> {
    const stages: StageResult[] = []
    if (deps.search === undefined) {
      return JSON.stringify(
        {
          status: 'plan',
          gates: '检索没挂上（web_search_fy 不在），本机核查段之外都没跑',
          budget: { used: 0, max: deps.maxSearches ?? MAX_SEARCHES },
          stages: [],
          citations: [],
          skeleton: Object.fromEntries(SECTIONS.map((def) => [def.id, def.title + '：' + def.hint])),
          rules: CONFLICT_RULE,
        },
        null,
        2,
      )
    }
    const budget = createBudget(deps.maxSearches ?? MAX_SEARCHES)
    const seen = new Set<string>()
    const stageDeps = { search: deps.search, budget, seen, log: deps.log }
    for (const stage of STAGES.filter((item) => item.depth <= depth)) {
      if (stage.id === 'env') {
        stages.push({
          id: stage.id,
          title: stage.title,
          queries: [],
          hits: [],
          gate: { ok: true, sources: 0, primary: 0, reason: '环境段以本机核查为主（列目录/读 manifest/探端口），不走检索' },
        })
        continue
      }
      stages.push(await runStage(stage, requirement, refs, stageDeps, explicit))
    }

    /*
     * 硬闸（2026-12-01 缺陷修复）：任一段一手来源为 0 就不许返回 plan。
     * 原来只写 degraded 继续放行，等于噪声没拦住任何东西——agent 会拿着
     * 「百度百科·帮」去写需求书。这里改成 blocked + 问题清单，让调用方补术语/补材料。
     */
    const failed = stages.filter((item) => item.id !== 'env' && item.gate.primary === 0)
    if (failed.length > 0) {
      return JSON.stringify(
        {
          status: 'blocked',
          reason: failed.map((item) => item.title + '（' + (item.degraded ?? item.gate.reason) + '）').join('；'),
          failed: failed.map((item) => ({ id: item.id, sources: item.gate.sources, primary: item.gate.primary, queries: item.queries })),
          stages: stages.map((item) => ({ id: item.id, title: item.title, queries: item.queries, gate: item.gate, degraded: item.degraded })),
          questions: [
            {
              id: 'terms',
              q: '这几段一条一手来源都没搜到。把你自己的术语写进来（2~3 个专业词/产品名/接口名），我用它重搜',
              def: '不动术语 = 继续拿到噪声；也可以把 queries 直接传给我（每段最多 2 条）',
              why: '工具替人拼 query 一定拼错：实测整句搜回来是「帮」字释义与天气预报',
            },
          ],
          budget,
        },
        null,
        2,
      )
    }
    const payload = planPayload(stages, budget, deps.readConfig?.(), refsPreview)
    queueRemember(requirement, stages, payload.gates)
    return JSON.stringify(payload, null, 2)
  }

  return [
    {
      name: 'draft_requirement',
      description:
        '肥鱼写需求：把口头/幼稚需求变成可施工、可验收的专业需求书（四段调研 + 九节）。\n' +
        'mode=plan（默认）：先查缺料，缺就返回 needs_input（≤3 问，每题带默认值）；' +
        '**注意顺序**：needs_input 永远在最前面——想测「段闸 / blocked(terms)」，必须先把 questions 的答案放进 answers（success/frozen），否则一直停在缺料那一层，返回长得像旧版。' +
        '不缺就跑四段检索并返回段闸结果 + 九节骨架提示。**推荐先用 queries 自己造词检索**，' +
        '或直接交 research（你搜到的 findings/sources/corrects）让工具只验证据结构——工具替你拼 query 一定拼错。\n' +
        'mode=compose：交 sections（键 s1..s9 的 markdown）→ 服务端校验（九节齐全、非目标≤5、含人判判据、≥3 条 URL/文件:行）→ 落盘 _需求/，不过闸返回 rejected+violations。\n' +
        'draft=skeleton 另出骨架文件；验收版暂不提供（别拿它冒充验收）。',
      parameters: {
        type: 'object',
        properties: {
          requirement: { type: 'string', description: '用户原话，原样保留（不许 paraphrase 掉语气）。' },
          refs: { type: 'array', items: { type: 'string' }, description: '参考物：图片路径/链接/产品名/现有代码路径/报错原文。传本地文件会读前 120 行作为现状。' },
          queries: { type: 'array', items: { type: 'string' }, description: '自己造的检索词（每段最多 2 条）。不传时工具用术语化结果，整句原话会被砍成名词短语。' },
          research: {
            type: 'array',
            description:
              '你自己检索后交回的调研（推荐路径）：[{stage, findings:[{claim,evidence,action}], sources:[url 或 文件:行], corrects:[...]}]。' +
              '给了它就不跑服务端检索，工具只验证据结构；每段 findings≥3、sources≥3 且≥1 一手、corrects 必填（没有就 []）。',
            items: { type: 'object' },
          },
          depth: { type: 'integer', minimum: 2, maximum: 4, description: '跑几段：2=现实+专业，3=加前沿，4=加环境（默认 4）。' },
          answers: { type: 'object', description: '上轮 needs_input 的回答，键用问题的 id（refs/success/frozen）。' },
          mode: { type: 'string', enum: ['plan', 'compose'], description: 'plan（默认，调研）或 compose（交九节落盘）。' },
          sections: { type: 'object', description: 'mode=compose 必填：{s1..s9}，九节 markdown 正文。' },
          draft: { type: 'string', enum: ['off', 'skeleton'], description: 'off（默认）或 skeleton（另出骨架文件）。' },
        },
        required: ['requirement'],
      },
      output: OUT,
      timeoutMs: 180_000,
      async execute(args: unknown, exec?: unknown): Promise<string> {
        const input = asRecord(args)
        const requirement = asString(input.requirement).trim()
        if (requirement === '') throw new Error('requirement 不能为空：要用户原话，别自己概括')
        const refs = stringList(input.refs)
        const config = deps.readConfig?.()
        const depth = clampInt(input.depth, 2, 4, config === undefined ? 4 : depthFromStages(config.stages))
        const mode = asString(input.mode) === 'compose' ? 'compose' : 'plan'

        if (mode === 'plan') {
          const answers = answerMap(input.answers)
          const questions: Question[] = questionsFor(requirement, refs, answers)
          if (questions.length > 0) return JSON.stringify({ status: 'needs_input', questions }, null, 2)
          // 参考物必须是真东西：本地路径不存在就直接打回（selfloop research.mjs:145-151 那条）。
          const missing = refs.filter((ref) => looksLocal(ref) && deps.exists !== undefined && !deps.exists(ref))
          if (missing.length > 0) {
            return JSON.stringify(
              {
                status: 'rejected',
                violations: missing.map((ref) => '参考物不存在：' + ref),
                hint: '本地路径要么写对，要么换成图片/链接/产品名这类非路径参考物',
              },
              null,
              2,
            )
          }
          // 参考物里的本地文件读头部：不读现场，「现状」就只能靠猜（缺陷报告第二条）
          const refsPreview = refs.map((p) => ({ path: p, head: deps.readRef ? deps.readRef(p) : '' }))
          if (Array.isArray(input.research) && input.research.length > 0) {
            return planFromResearch(requirement, input.research, refsPreview)
          }
          return runPlan(requirement, refs, depth, stringList(input.queries), refsPreview)
        }

        const sections = asRecord(input.sections) as SectionMap
        if (Object.keys(sections).length === 0) {
          /*
           * 191 之前这里只会报错。192 起：设置页选了「派子代理跑」，就在这里真的派一个，
           * 由它按 plan 的引用写九节、再回调 draft_requirement mode=compose 落盘。
           * 派不出去（宿主没 subagents 服务 / 没有 provider / 拿不到调用方 agent）时，
           * 必须给出**能照做的下一步**，而不是一句「要交 sections」。
           */
          const executor = deps.readConfig?.().executor
          if (executor === 'subagent' && deps.spawnSubagent !== undefined) {
            const remembered = deps.recall ? deps.recall(memoryKey(requirement)) : undefined
            const task = subagentTask(requirement, refs, remembered)
            const spawned = await deps.spawnSubagent(task, exec)
            if (spawned.ok) {
              deps.log('已派子代理写需求书', { child: spawned.name ?? '' })
              return JSON.stringify(
                {
                  status: 'delegated',
                  child: spawned.name ?? null,
                  next: '子代理会按调研引用写九节，并自己调 draft_requirement mode=compose 落盘；本会话只负责验收。',
                  task: task.label,
                },
                null,
                2,
              )
            }
            return JSON.stringify(
              {
                status: 'needs_delegation',
                reason: spawned.message ?? '派子代理失败',
                fallback: '宿主派不出去时：自己用 subagent 工具派一个，把它交回的子代理名告诉我，或直接交 sections 让我落盘。',
                task,
              },
              null,
              2,
            )
          }
          throw new Error('mode=compose 要交 sections：九节正文，键名固定 s1..s9')
        }
        const validation = validateSections(sections)
        if (!validation.ok) {
          return JSON.stringify({ status: 'rejected', violations: validation.violations }, null, 2)
        }
        const at = now()
        const filePath = archiveFilePath(deps.cwd(), requirement, at)
        // compose 拿回本会话上一轮 plan 的引用与段闸：以前这里是 collectCitations([])，
        // 「附：调研来源」永远是空的，等于把四段调研白跑了。
        const remembered = deps.recall ? deps.recall(memoryKey(requirement)) : undefined
        const fresh = remembered !== undefined && at - remembered.at < 6 * 60 * 60 * 1000
        const citations = fresh ? remembered.citations : []
        const book = renderBook({
          requirement,
          refs,
          sections,
          citations,
          createdAt: at,
          gateNote: fresh ? remembered.gates : undefined,
        })
        deps.save(filePath, book)
        deps.log('需求书已落盘', { path: filePath, chars: book.length })
        const payload: Record<string, unknown> = { status: 'ok', path: filePath, sections: SECTIONS.length }
        const wantDraft = asString(input.draft) === 'skeleton' || (asString(input.draft) === '' && deps.readConfig?.().draftAfter === true)
        if (wantDraft) {
          const draftPath = filePath.replace(/\.md$/, '-骨架.md')
          deps.save(draftPath, skeletonTemplate(requirement, sections))
          payload.draft = { path: draftPath }
        }
        return JSON.stringify(payload, null, 2)
      },
    },
    {
      name: 'request_guide',
      description: '返回「肥鱼写需求」完整方法论（与 skill dafeiyu-request 同一份正文）：四段细则、九节模板、段闸与自检、失败模式、early-stop。',
      parameters: { type: 'object', properties: {} },
      output: OUT,
      timeoutMs: 15_000,
      async execute(): Promise<string> {
        return deps.skillBody()
      },
    },
  ]
}
