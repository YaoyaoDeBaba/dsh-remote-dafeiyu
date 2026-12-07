/**
 * groups-envelope.test —— 群消息「显示干净、模型带全文」＋头部可读化（2026-12-07，197）。
 *
 * 用户拍板的规格：
 * ① 显示层：会话流里群消息的尾巴三段（成员表一行 / 【群公告】段含多行全文 / 纪律段及其后
 *    用法、协作对象行）整段隐藏，保留头部＋干净正文；模型收到的投递正文除头部外一字不动。
 * ② 头部升级（服务端，模型也看到）：两模式统一【群 <群名> · <gid> · 来自 <短号>（<会话名>）】；
 *    from=user 时「用户」不带名；会话名取 member.label ?? titleOf(from)，空则不加括号；
 *    顺带修「稳态 brief 头缺 gid」老坑。
 * ③ 入群/成员变动/分工等一次性通知不在隐藏范围，保持原样。
 *
 * 客户端那半在 vm 里真跑 dist/bundle/client.cjs（与 client-bundle.test 同一理由：
 * 规则真正生效的位置是打出来的产物，不是源码）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import {
  createGroups,
  deliveryText,
  dispatchText,
  ECHO_DISCIPLINE,
  ECHO_DISCIPLINE_BRIEF,
  joinNoticeForNewcomer,
  joinNoticeForVeteran,
  memberNotice,
  unavailableNotice,
  type GroupRecord,
} from '../src/groups/service.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const CLIENT = path.resolve(here, '..', 'bundle', 'client.cjs')

const FROM = 'session-12345678-aaaa-bbbb-cccc-000000000001'
const PEER = 'session-87654321-aaaa-bbbb-cccc-000000000002'
const THIRD = 'session-cccccccc-aaaa-bbbb-cccc-000000000003'
const BODY = '接口改成 /api/v2/orders，字段 orderId'
const ANNO = '规矩第一行：只说结论\n规矩第二行：改动先报路径\n规矩第三行：不许替别人转生'

function makeGroup(over: Partial<GroupRecord> = {}): GroupRecord {
  return {
    version: 2,
    id: 'g-test197',
    name: '联调群',
    members: [
      { sessionId: FROM, joinedAt: 0 },
      { sessionId: PEER, joinedAt: 0 },
      { sessionId: THIRD, joinedAt: 0 },
    ],
    createdAt: 0,
    updatedAt: 0,
    ownerSessionId: FROM,
    announcement: ANNO,
    ...over,
  }
}

const TITLES = new Map<string, string>([
  [FROM, '前端主程'],
  [PEER, '后端主程'],
  [THIRD, '测试同学'],
])
const titleOf = (id: string): string | undefined => TITLES.get(id)

// ── 服务端：头部升级 ────────────────────────────────────────────────

test('① 头部统一格式：full 模式带 gid 与（会话名），会话名来自 titleOf', () => {
  const text = deliveryText(makeGroup(), FROM, BODY, [PEER], titleOf, PEER, false, false)
  assert.equal(
    text.split('\n')[0],
    '【群 联调群 · g-test197 · 来自 12345678（前端主程）】',
    '头部必须是【群 群名 · gid · 来自 短号（会话名）】：' + text.split('\n')[0],
  )
})

test('② 稳态 brief 头也带 gid 与（会话名）——修「brief 头缺 gid」老坑，两档头部逐字一致', () => {
  const full = deliveryText(makeGroup(), FROM, BODY, [PEER], titleOf, PEER, false, false)
  const brief = deliveryText(makeGroup(), FROM, BODY, [PEER], titleOf, PEER, true, true)
  const sectionOnly = deliveryText(makeGroup(), FROM, BODY, [PEER], titleOf, PEER, false, true)
  const head = (text: string): string => text.split('\n')[0]!
  assert.ok(head(brief).includes('g-test197'), 'brief 头缺 gid 就是那个老坑：' + head(brief))
  assert.equal(head(brief), head(full), '两档头部必须逐字一致')
  assert.equal(head(sectionOnly), head(full), 'sectionReady 单独成立时也是同一头部')
  assert.ok(head(brief).includes('（前端主程）'))
})

test('③ from=user：「用户」不带名——哪怕 titleOf 对 user 有回答也不加括号', () => {
  const withUserTitle = (id: string): string | undefined => (id === 'user' ? '不该出现的名字' : TITLES.get(id))
  for (const brief of [false, true]) {
    const text = deliveryText(makeGroup(), 'user', BODY, [PEER], withUserTitle, PEER, brief, brief)
    assert.equal(text.split('\n')[0], '【群 联调群 · g-test197 · 来自 用户】')
  }
})

test('④ titleOf 缺失且无 label：回退短号、不加括号（不许出现空括号）', () => {
  const text = deliveryText(makeGroup(), FROM, BODY, [PEER], undefined, PEER)
  assert.equal(text.split('\n')[0], '【群 联调群 · g-test197 · 来自 12345678】')
  assert.equal(text.includes('（）'), false)
})

test('⑤ member.label 优先于 titleOf；空白 label 不加括号', () => {
  const labeled = makeGroup({
    members: [
      { sessionId: FROM, joinedAt: 0, label: '总经理' },
      { sessionId: PEER, joinedAt: 0 },
    ],
  })
  const text = deliveryText(labeled, FROM, BODY, [PEER], titleOf, PEER)
  assert.ok(text.split('\n')[0]!.includes('（总经理）'), 'label 要压过 titleOf：' + text.split('\n')[0])
  const blank = makeGroup({
    members: [
      { sessionId: FROM, joinedAt: 0, label: '   ' },
      { sessionId: PEER, joinedAt: 0 },
    ],
  })
  const blankText = deliveryText(blank, FROM, BODY, [PEER], undefined, PEER)
  assert.equal(blankText.split('\n')[0], '【群 联调群 · g-test197 · 来自 12345678】', '空白 label 不加括号')
})

test('⑥ 模型带全文：头部之外正文与尾巴三段一字不动（纪律效力不受显示层影响）', () => {
  const full = deliveryText(makeGroup(), FROM, BODY, [PEER, THIRD], titleOf, PEER, false, false)
  const brief = deliveryText(makeGroup(), FROM, BODY, [PEER, THIRD], titleOf, PEER, true, true)
  // 完整版：正文 + 群成员表 + 多行公告全文 + 纪律全文 + 用法行都在
  assert.ok(full.includes(BODY))
  assert.ok(full.includes('群成员：'), '成员表一行仍在')
  assert.ok(full.includes('【群公告】' + ANNO), '多行公告全文仍在')
  assert.ok(full.includes(ECHO_DISCIPLINE), '纪律全文仍在')
  assert.ok(full.includes('本轮协作对象：'), '协作对象行仍在')
  assert.ok(full.includes('group_post'), '用法行仍在')
  // 精简版：正文 + 成员表 + 公告（60 字档）+ 精简纪律仍在
  assert.ok(brief.includes(BODY))
  assert.ok(brief.includes('成员：'))
  assert.ok(brief.includes(ECHO_DISCIPLINE_BRIEF), '精简纪律仍在')
  // 正文在尾巴之前（显示层隐藏不许吞正文的服务端前提）
  assert.ok(full.indexOf(BODY) < full.indexOf('群成员：'))
  assert.ok(brief.indexOf(BODY) < brief.indexOf('成员：'))
})

test('⑦ refreshTitles：每次投递组装正文前刷新；刷新失败保留旧缓存、投递照走', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'drc-groups-197-'))
  const sent: Array<{ sessionId: string; text: string }> = []
  // 建群时缓存为空：create 会把当时的 titleOf 快照成 member.label（label 优先是规格），
  // 这里要验的是「无 label 时 titleOf 缓存被投递前刷新」那条路。
  const titles = new Map<string, string>()
  let refreshCalls = 0
  let refreshFails = false
  const groups = createGroups({
    dir,
    deliver: async (sessionId, text) => {
      sent.push({ sessionId, text })
      return { ok: true }
    },
    titleOf: (id) => titles.get(id),
    refreshTitles: async () => {
      refreshCalls += 1
      if (refreshFails) throw new Error('内核暂时不可用')
      titles.set(FROM, '新名字')
    },
    cooldownMs: 0,
    log: () => {},
  })
  try {
    const id = groups.create({ name: '联调', me: FROM, members: [PEER] }).group!.id
    const first = await groups.post({ id, from: FROM, text: '第一条', targets: [PEER], kind: 'agent' })
    assert.equal(first.ok, true)
    assert.ok(refreshCalls >= 1, '投递前要刷新标题缓存')
    assert.ok(sent[0]!.text.split('\n')[0]!.includes('（新名字）'), '第一条就要用上刚刷新的标题：' + sent[0]!.text.split('\n')[0])
    // 刷新失败：保留旧缓存（此时缓存里是「新名字」），投递不许被挡住
    refreshFails = true
    const second = await groups.post({ id, from: FROM, text: '第二条', targets: [PEER], kind: 'agent' })
    assert.equal(second.ok, true, '刷新失败不许挡住投递')
    assert.ok(sent[1]!.text.split('\n')[0]!.includes('（新名字）'), '刷新失败保留旧缓存')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 客户端：vm 里真跑产物，钉显示规则 ────────────────────────────────

interface CapturedRule {
  id: string
  order: number
  match: (text: string, from: number) => { id: string; start: number; end: number; data: { text: string; display?: string } } | undefined
}

function makeConversation() {
  const registered: CapturedRule[] = []
  let disposed = 0
  return {
    registered,
    disposedCount: () => disposed,
    service: {
      userText: {
        register: (rule: CapturedRule) => {
          registered.push(rule)
          return () => {
            disposed += 1
          }
        },
      },
    },
  }
}

/** 够用的假 DOM 节点：只保证各挂载块不因为缺成员而炸（炸了也被 main.ts 吞掉）。 */
function makeElement(): Record<string, unknown> {
  const el: Record<string, unknown> = {
    children: [],
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    className: '',
    appendChild: (child: unknown) => child,
    remove: () => {},
    replaceChildren: () => {},
    setAttribute: () => {},
    getAttribute: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => {},
  }
  return el
}

/** 假时钟（198）：只记录、不自动 fire，由判据 flush() 手工打；cleanup 清掉的不再触发。 */
interface FakeClock {
  setTimeout: (fn: () => void, ms: number) => number
  clearTimeout: (handle: number) => void
  pendingCount: () => number
  flush: () => void
}

function makeFakeClock(): FakeClock {
  let nextHandle = 1
  const pending = new Map<number, () => void>()
  return {
    setTimeout: (fn) => {
      const handle = nextHandle++
      pending.set(handle, fn)
      return handle
    },
    clearTimeout: (handle) => {
      pending.delete(handle)
    },
    pendingCount: () => pending.size,
    flush: () => {
      const due = [...pending.values()]
      pending.clear()
      for (const fn of due) fn()
    },
  }
}

function loadClient(
  conversation: { service?: ReturnType<typeof makeConversation>['service'] } | undefined,
  getThrows = false,
  clock?: FakeClock,
) {
  let spec: { factory?: (require: unknown) => { apply: (ctx: unknown) => (() => void) | void } } | undefined
  const errors: string[] = []
  const infos: string[] = []
  const warns: string[] = []
  const effectCleanups: Array<() => unknown> = []
  const sandbox: Record<string, unknown> = {
    console: {
      error: (message: unknown) => errors.push(String(message)),
      warn: (message: unknown) => warns.push(String(message)),
      info: (message: unknown) => infos.push(String(message)),
      log: () => {},
    },
    document: {
      createElement: () => makeElement(),
      head: makeElement(),
      body: makeElement(),
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      visibilityState: 'visible',
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: clock ? clock.setTimeout : () => 1,
    clearTimeout: clock ? clock.clearTimeout : () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    AbortSignal,
    window: {
      __ModuleLoader__: {
        load: (loaded: unknown) => {
          spec = loaded as never
        },
      },
    },
  }
  runInContext(readFileSync(CLIENT, 'utf8'), createContext(sandbox), { filename: CLIENT })
  assert.ok(spec?.factory, '产物必须注册装载器工厂')
  const module = spec!.factory!(() => {
    throw new Error('夹具不给 react')
  })
  const ctx: Record<string, unknown> = {
    get: (name: string) => {
      if (getThrows) throw new Error('cannot get property "' + name + '" without inject')
      return name === 'uiConversation' ? conversation?.service : undefined
    },
    effect: (execute: () => unknown) => {
      const cleanup = execute()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup as () => unknown)
    },
  }
  if (conversation !== undefined) ctx.uiConversation = conversation.service
  const applyCleanup = module.apply(ctx)
  return { errors, infos, warns, effectCleanups, applyCleanup, sandbox }
}

/** devtools 锚点：globalThis.__dafeiyuEnvelopeState（vm 里即 sandbox 上的同名属性）。 */
function envelopeState(sandbox: Record<string, unknown>): { mounted: boolean; attempts: number; lastError?: string } {
  const state = sandbox.__dafeiyuEnvelopeState as { mounted: boolean; attempts: number; lastError?: string } | undefined
  assert.ok(state, 'globalThis.__dafeiyuEnvelopeState 必须存在')
  assert.equal(typeof state!.mounted, 'boolean')
  assert.equal(typeof state!.attempts, 'number')
  return state!
}

/** 样本：真 deliveryText 的产物（full / brief），头部＋正文＋三段尾巴。 */
function sample(brief: boolean): string {
  return deliveryText(makeGroup(), FROM, BODY, [PEER, THIRD], titleOf, PEER, brief, brief)
}

function envelopeRule(): CapturedRule {
  const conversation = makeConversation()
  loadClient(conversation)
  const rule = conversation.registered.find((row) => row.id === 'dafeiyu-group-envelope')
  assert.ok(rule, '产物必须注册 id=dafeiyu-group-envelope 的 userText 规则')
  return rule!
}

test('⑧ 产物注册：client.cjs 真跑后注册 dafeiyu-group-envelope 规则（forward matcher 形状）', () => {
  const rule = envelopeRule()
  assert.equal(typeof rule.match, 'function')
  assert.ok(Number.isFinite(rule.order), 'order 必须是有限数（宿主要求）')
})

test('⑨ 隐藏范围：尾巴三段整段命中，data.text 与原文子串逐字相等、display 空串；正文不被吞', () => {
  const rule = envelopeRule()
  for (const brief of [false, true]) {
    const text = sample(brief)
    const before = text
    const node = rule.match(text, 0)
    assert.ok(node, (brief ? 'brief' : 'full') + ' 样本必须命中')
    assert.equal(node!.id, 'text')
    assert.equal(node!.end, text.length, '隐藏到文本末尾')
    assert.equal(node!.data.text, text.slice(node!.start, node!.end), 'data.text 必须是原文子串（显示-only 不变量）')
    assert.equal(node!.data.display, '', 'display 空串 = 显示层隐藏')
    assert.equal(text, before, 'match 不许修改原文')
    const kept = text.slice(0, node!.start)
    const hidden = text.slice(node!.start)
    // 夹具自检：尾巴里三段必须齐全，否则「隐藏」证明不了任何东西
    assert.ok(/^(?:群)?成员：/m.test(hidden), '尾巴要含成员表行')
    assert.ok(hidden.includes('【群公告】'), '尾巴要含公告段')
    assert.ok(hidden.includes(brief ? ECHO_DISCIPLINE_BRIEF : ECHO_DISCIPLINE), '尾巴要含纪律段')
    if (!brief) {
      assert.ok(hidden.includes('本轮协作对象：'), 'full 尾巴要含协作对象行')
      assert.ok(hidden.includes('group_post'), 'full 尾巴要含用法行')
    }
    // 保留部分：头部＋干净正文；三段一个字都不许留
    assert.ok(kept.startsWith('【群 联调群 · g-test197 · 来自 12345678（前端主程）】'))
    assert.ok(kept.includes(BODY), '正文必须留在显示里')
    assert.equal(/^(?:群)?成员：/m.test(kept), false, '成员表不许留在显示里')
    assert.equal(kept.includes('【群公告】'), false, '公告段不许留在显示里')
    assert.equal(kept.includes(ECHO_DISCIPLINE_BRIEF), false, '纪律段不许留在显示里')
    assert.ok(kept.indexOf(BODY) < kept.length, '正文在 tailStart 之前')
  }
})

test('⑩ 多行公告全文也在隐藏范围（公告含换行时不许只藏第一行）', () => {
  const rule = envelopeRule()
  const text = sample(false)
  assert.ok(text.includes('规矩第三行'), '夹具自检：公告第三行要在原文里')
  const node = rule.match(text, 0)!
  assert.ok(node.data.text.includes('规矩第三行'), '公告最后一行也要被藏住')
  assert.equal(text.slice(0, node.start).includes('规矩第二行'), false)
})

test('⑪ gate：普通用户文本不命中——含【群】字样但无签名结构的一律不碰', () => {
  const rule = envelopeRule()
  for (const text of [
    '【群】这个字怎么打',
    '【群 联调】今晚开会',
    '今天好累',
    '群里说 · 来自 某人的消息',
    '【群 联调群 · g-test197 · 来自 12345678】',
  ]) {
    assert.equal(rule.match(text, 0), undefined, '不该命中：' + text)
  }
})

test('⑫ 一次性通知不在隐藏范围：入群/成员变动/分工/解散告知保持原样', () => {
  const rule = envelopeRule()
  const group = makeGroup()
  for (const text of [
    joinNoticeForNewcomer(group, titleOf),
    joinNoticeForVeteran(group, PEER, titleOf),
    memberNotice(group, PEER, '离开', titleOf),
    dispatchText(group, [PEER], '把接口接起来', titleOf),
    unavailableNotice(group, 'dissolved'),
  ]) {
    assert.equal(rule.match(text, 0), undefined, '一次性通知不该被隐藏：' + text.split('\n')[0])
  }
})

test('⑬ forward 语义：一次一个候选；from 越过尾巴起点后不再有候选', () => {
  const rule = envelopeRule()
  const text = sample(false)
  const node = rule.match(text, 0)!
  assert.deepEqual(rule.match(text, node.start), node, 'from 恰在起点仍返回同一候选')
  assert.equal(rule.match(text, node.start + 1), undefined, 'from 进入尾巴内部后无候选')
  assert.equal(rule.match(text, node.end), undefined, 'from 到末尾后无候选')
})

test('⑭ 只有头部＋正文（无尾巴）不命中；老宿主没有 userText 扩展点时静默跳过、不抛', () => {
  const rule = envelopeRule()
  assert.equal(rule.match('【群 联调群 · g-test197 · 来自 用户】\n只有正文没有尾巴', 0), undefined)
  // 老宿主：没有 uiConversation 服务
  const bare = loadClient(undefined)
  assert.equal(typeof bare.applyCleanup, 'function', 'apply 仍要正常返回 cleanup')
  // cordis Proxy 读未声明服务就抛的那一代
  const throwing = loadClient(undefined, true)
  assert.equal(typeof throwing.applyCleanup, 'function', 'get 抛也不许把 apply 带炸')
})

test('⑮ 卸载幂等：effect 的 cleanup 与 apply 的 cleanup 都调，注销只发生一次', () => {
  const conversation = makeConversation()
  const { effectCleanups, applyCleanup } = loadClient(conversation)
  assert.ok(conversation.registered.some((row) => row.id === 'dafeiyu-group-envelope'))
  assert.ok(effectCleanups.length >= 1, '规则要经 ctx.effect 注册（先例：message-quotes）')
  for (const cleanup of effectCleanups) cleanup()
  if (typeof applyCleanup === 'function') applyCleanup()
  assert.equal(conversation.disposedCount(), 1, '两条卸载路径打到同一条规则，注销只许一次')
})

// ── 客户端：启动时序竞态（198）────────────────────────────────────────
// 197 真机：热加载晚期挂载生效、重启后 boot 早期拿不到 uiConversation（服务尚未 provide）
// 就静默放弃、永不重试。198 的口径：500ms 一次、总尝试上限 120（含首次，≈60s），
// 拿到即注册并停止；cleanup 幂等且清掉重试定时器；全程不抛。

test('⑯ 启动竞态：假 ctx 延迟 3 次后才提供 userText → 最终 mounted=true、register 只调一次', () => {
  const clock = makeFakeClock()
  const conversation = makeConversation()
  let ready = false
  const delayed = {
    get service(): ReturnType<typeof makeConversation>['service'] | undefined {
      return ready ? conversation.service : undefined
    },
  }
  const { sandbox, infos } = loadClient(delayed, false, clock)
  const state = envelopeState(sandbox)
  assert.equal(state.mounted, false, '首次尝试拿不到面')
  assert.equal(state.attempts, 1)
  assert.equal(clock.pendingCount(), 1, '拿不到面要排下一次重试')
  for (let i = 0; i < 3; i++) {
    clock.flush()
    assert.equal(state.mounted, false, '服务还没 provide，不许提前挂')
  }
  assert.equal(state.attempts, 4)
  ready = true
  clock.flush()
  assert.equal(state.mounted, true, '服务晚到也要挂上')
  assert.equal(state.attempts, 5)
  const hits = conversation.registered.filter((row) => row.id === 'dafeiyu-group-envelope')
  assert.equal(hits.length, 1, 'register 只许调一次')
  assert.equal(clock.pendingCount(), 0, '拿到即停止重试')
  clock.flush()
  assert.equal(conversation.registered.filter((row) => row.id === 'dafeiyu-group-envelope').length, 1, '停止后不许再注册')
  assert.ok(infos.some((m) => m.includes('[dafeiyu] group envelope rule mounted')), '挂载成功要有 console.info 锚点')
  // 晚到注册的仍是同一条显示规则（gate/范围/display 语义不因重试而变）
  const node = hits[0]!.match(sample(false), 0)
  assert.ok(node)
  assert.equal(node!.data.display, '')
})

test('⑰ cleanup 清掉重试定时器：卸载后假时钟不再触发尝试（幂等）', () => {
  const clock = makeFakeClock()
  const { sandbox, applyCleanup, effectCleanups } = loadClient(undefined, false, clock)
  const state = envelopeState(sandbox)
  assert.equal(state.attempts, 1)
  assert.equal(clock.pendingCount(), 1, '未挂载时应有重试定时器在排')
  for (const cleanup of effectCleanups) cleanup()
  assert.equal(typeof applyCleanup, 'function')
  applyCleanup!()
  applyCleanup!()
  assert.equal(clock.pendingCount(), 0, 'cleanup 必须清掉重试定时器')
  clock.flush()
  assert.equal(state.attempts, 1, 'cleanup 后不许再尝试')
  assert.equal(state.mounted, false)
})

test('⑱ 120 次上限：始终拿不到面 → mounted=false、warn 一次、不抛、停止重试', () => {
  const clock = makeFakeClock()
  const { sandbox, warns } = loadClient(undefined, false, clock)
  const state = envelopeState(sandbox)
  for (let i = 0; i < 200 && clock.pendingCount() > 0; i++) clock.flush()
  assert.equal(state.attempts, 120, '总尝试上限 120（含首次）')
  assert.equal(state.mounted, false)
  assert.equal(clock.pendingCount(), 0, '到上限后不再排重试')
  const envelopeWarns = warns.filter((m) => m.includes('[dafeiyu] group envelope rule NOT mounted'))
  assert.equal(envelopeWarns.length, 1, 'warn 只许一次')
  assert.ok(envelopeWarns[0]!.includes('uiConversation.userText unavailable'))
  // get 抛的那一代宿主：同样到上限、不抛、lastError 留痕
  const clock2 = makeFakeClock()
  const throwing = loadClient(undefined, true, clock2)
  const state2 = envelopeState(throwing.sandbox)
  for (let i = 0; i < 200 && clock2.pendingCount() > 0; i++) clock2.flush()
  assert.equal(state2.attempts, 120)
  assert.equal(state2.mounted, false)
  assert.equal(typeof state2.lastError, 'string', '探测抛错要留 lastError')
})

test('⑲ globalThis.__dafeiyuEnvelopeState：成功/失败两路字段齐全且随尝试更新', () => {
  const conversation = makeConversation()
  const ok = loadClient(conversation)
  const mounted = envelopeState(ok.sandbox)
  assert.equal(mounted.mounted, true)
  assert.equal(mounted.attempts, 1, '首次就拿到面只尝试一次')
  const bare = loadClient(undefined)
  const pending = envelopeState(bare.sandbox)
  assert.equal(pending.mounted, false)
  assert.equal(pending.attempts, 1)
})
