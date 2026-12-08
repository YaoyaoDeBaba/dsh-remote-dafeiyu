/**
 * wechatide-probe.test —— 微信开发者工具「运行时读写」域的形状与错误语义。
 *
 * 这个文件钉的是**用户 2026-12-08 逐条拍板的规格**，不是"实现恰好长这样"：
 *
 * 1. 七动作的形状（action 枚举 = 实现认的那一份，不是子集；参数 schema 与 argv 映射一致）；
 * 2. **五类失败必须分开说**（window-not-open / automation-unbound / game-scope-unreachable /
 *    log-no-match / leaf-missing），不许一起落 failed——分类错了，模型下一步就会去做错的事
 *    （去开窗 vs 去等 boot vs 改路径）；
 * 3. `set` 的回包必须带 note（"仅运行时，刷新即失效"是这条动作的语义，不因某一版 probe.mjs
 *    没写就从回包消失）；
 * 4. 端口边界：`src/wechatide-probe/` 里**一行 `node:child_process` 都不许有**——换机改走
 *    MCP 通道时只换 platform 适配器，工具与判据一行不动。
 *
 * 空壳端口只记录调用，不起子进程：真跑 probe.mjs 要 IDE + automation，不是判据该干的事。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WechatIdePort, WechatIdeRequest, WechatIdeRunResult } from '../src/ports/index.js'
import {
  buildProbeArgs,
  classifyRun,
  errorKindOf,
  hintOf,
  parseProbeArgs,
} from '../src/wechatide-probe/classify.js'
import {
  DEFAULT_PROJECT,
  WECHATIDE_ACTIONS,
  WECHATIDE_ERROR_KINDS,
  type WechatIdeAction,
  type WechatIdeErrorKind,
} from '../src/wechatide-probe/types.js'
import { createWechatIdeService } from '../src/wechatide-probe/service.js'
import { buildWechatIdeProbeTools } from '../src/wechatide-probe/tools.js'
import { startWechatIdeProbe } from '../src/wechatide-probe/start.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

interface ToolDef {
  name: string
  description: string
  parameters: { type: string; properties: Record<string, Record<string, unknown>>; required?: string[] }
  output: { schema: { type: string }; render: (args: unknown, value: unknown) => unknown[] }
  timeoutMs: number
  execute: (args: Record<string, unknown>, exec?: unknown) => Promise<string>
}

/** 空壳端口：只记录收到的 request，回一份可编排的原始结果。 */
function stubPort(raw: Partial<WechatIdeRunResult> = {}): { port: WechatIdePort; calls: WechatIdeRequest[] } {
  const calls: WechatIdeRequest[] = []
  const port: WechatIdePort = {
    run: async (request: WechatIdeRequest): Promise<WechatIdeRunResult> => {
      calls.push(request)
      return { code: 0, stdout: '', stderr: '', ...raw }
    },
  }
  return { port, calls }
}

function toolsOf(deps: { port: WechatIdePort }): { list: Array<Record<string, unknown>>; tool: (name: string) => ToolDef } {
  const service = createWechatIdeService({ port: deps.port })
  const list = buildWechatIdeProbeTools({ service, guideBody: () => 'GUIDE-BODY' })
  return {
    list,
    tool: (name: string): ToolDef => {
      const found = list.find((item) => item.name === name)
      assert.ok(found, '要注册 ' + name)
      return found as unknown as ToolDef
    },
  }
}

/** 每个动作"合法的最小入参"（用来逐条走一遍形状与 argv）。 */
const MINIMAL_ARGS: Record<WechatIdeAction, Record<string, unknown>> = {
  open: {},
  enter: {},
  eval: { expr: 'this.LabUnits' },
  set: { path: 'VfxConfig._data.effects.X.Y=1.2' },
  log: { pattern: 'boss|invisible' },
  shot: { out: '_shots/probe/a.png' },
  pixels: { box: '40,300,80,80' },
}

test('七动作形状：action 枚举与实现共用一份，required 只有 action，七个值都能落到合法 request', () => {
  const { tool } = toolsOf(stubPort())
  const def = tool('wechatide_probe')
  const action = def.parameters.properties.action
  assert.ok(action, 'parameters.properties.action 必须存在')
  assert.deepEqual(action.enum, [...WECHATIDE_ACTIONS], 'schema 的 enum 必须等于实现认的那一份（不是子集）')
  assert.deepEqual(def.parameters.required, ['action'], '只有 action 必填；其余按动作生效，可选')
  for (const name of ['project', 'expr', 'path', 'pattern', 'box', 'out'] as const) {
    assert.ok(def.parameters.properties[name], '参数 ' + name + ' 必须在 schema 里（并且带 description）')
    assert.equal(typeof def.parameters.properties[name]!.description, 'string', name + ' 要有 description')
  }
  // 反向判据：schemas 里多一个实现不认的动作 = 模型会调它然后拿到"未知动作"
  assert.equal(WECHATIDE_ACTIONS.length, 7, '动作就是七个')
  for (const actionName of WECHATIDE_ACTIONS) {
    const parsed = parseProbeArgs({ action: actionName, ...MINIMAL_ARGS[actionName] })
    assert.ok(parsed.ok, actionName + ' 用最小合法入参必须解析得动：' + (parsed.message ?? ''))
    assert.equal(parsed.request?.action, actionName)
    assert.equal(parsed.request?.project, DEFAULT_PROJECT, '不传 project 时必须补默认工程目录')
  }
  assert.equal(def.timeoutMs, 240_000, '要起子进程 + 等 IDE，超时按最坏情况给（open 会等 100s 量级）')
})

test('七动作 → argv：每个动作的开关都是显式的（--fn/--kv/--pattern/--box/--out），project 每次都带', () => {
  const P = 'E:/2-3本地服/wxgame'
  assert.deepEqual(buildProbeArgs({ action: 'open', project: P }), ['open', '--project', P])
  assert.deepEqual(buildProbeArgs({ action: 'enter', project: P }), ['enter', '--project', P])
  assert.deepEqual(buildProbeArgs({ action: 'eval', project: P, expr: 'this.a' }), ['eval', '--fn', 'this.a', '--project', P])
  assert.deepEqual(buildProbeArgs({ action: 'set', project: P, path: 'a.b=1' }), ['set', '--kv', 'a.b=1', '--project', P])
  assert.deepEqual(buildProbeArgs({ action: 'log', project: P, pattern: 'boss' }), ['log', '--pattern', 'boss', '--project', P])
  assert.deepEqual(buildProbeArgs({ action: 'shot', project: P, out: 'x.png' }), ['shot', '--out', 'x.png', '--project', P])
  assert.deepEqual(buildProbeArgs({ action: 'pixels', project: P, box: '1,2,3,4' }), ['pixels', '--box', '1,2,3,4', '--project', P])
  assert.deepEqual(
    buildProbeArgs({ action: 'pixels', project: P, box: '1,2,3,4', out: 'j.json' }),
    ['pixels', '--box', '1,2,3,4', '--out', 'j.json', '--project', P],
    'pixels 的 out 是可选的（采样结果落盘）',
  )
})

test('工具层：七个动作原样转给端口（action/project/参数都对得上），返回 JSON 字符串', async () => {
  const { port, calls } = stubPort({ stdout: JSON.stringify({ ok: true, value: 2 }) })
  const { tool } = toolsOf({ port })
  const def = tool('wechatide_probe')
  for (const actionName of WECHATIDE_ACTIONS) {
    calls.length = 0
    const out = JSON.parse(await def.execute({ action: actionName, ...MINIMAL_ARGS[actionName] }))
    assert.equal(out.ok, true, actionName + ' 空壳端口回成功后工具必须回 ok:true')
    assert.equal(out.action, actionName)
    assert.equal(calls.length, 1, actionName + ' 必须且只能下一次端口')
    const call = calls[0]!
    assert.equal(call.action, actionName)
    assert.equal(call.project, DEFAULT_PROJECT)
    for (const key of Object.keys(MINIMAL_ARGS[actionName])) {
      assert.equal(call[key as 'expr' | 'path' | 'pattern' | 'box' | 'out'], MINIMAL_ARGS[actionName]![key], actionName + ' 的 ' + key + ' 要原样转下去')
    }
  }
})

test('入参：缺参/未知动作/缺等号都当场给用法，不落到端口（模型下一次就能改对）', async () => {
  const { port, calls } = stubPort()
  const { tool } = toolsOf({ port })
  const def = tool('wechatide_probe')

  const noExpr = JSON.parse(await def.execute({ action: 'eval' }))
  assert.equal(noExpr.ok, false)
  assert.equal(noExpr.errorKind, 'failed')
  assert.equal(noExpr.usage, true, '用法错要显形（usage:true），别让模型以为是运行时失败')
  assert.match(String(noExpr.message), /expr/, 'message 要点名缺哪个参数')
  assert.match(String(noExpr.hint), /wechatide_probe\(action='eval'/, 'hint 要给可直接照抄的调用')

  const badAction = JSON.parse(await def.execute({ action: 'explode' }))
  assert.equal(badAction.ok, false)
  assert.match(String(badAction.message), /可用：/, '未知动作要把可用动作列出来')
  assert.match(String(badAction.message), /open/, '可用清单里要有 open')

  const noEquals = JSON.parse(await def.execute({ action: 'set', path: 'VfxConfig._data.x' }))
  assert.equal(noEquals.ok, false)
  assert.match(String(noEquals.message), /</, 'set 的 path 必须写成 <路径>=<值>')

  assert.equal(calls.length, 0, '这三次都不该碰端口')
})

test('ignored：传了但没认的键必须显形（.57 那次静默吞参数的形状）', async () => {
  const { port } = stubPort({ stdout: JSON.stringify({ ok: true, value: 2 }) })
  const { tool } = toolsOf({ port })
  const out = JSON.parse(await tool('wechatide_probe').execute({ action: 'eval', expr: '1+1', dungeon: true }))
  assert.deepEqual(out.ignored, ['dungeon'], '不认的键要进 ignored[]')
})

/** probe.mjs 失败时：stdout 一份 JSON、stderr 一份 `[probe] 失败：…`（两处都出现）。 */
function failedRun(text: string): WechatIdeRunResult {
  return {
    code: 1,
    stdout: JSON.stringify({ ok: false, error: text }, null, 1),
    stderr: '[probe] 失败：' + text + '\n',
    durationMs: 1234,
  }
}

const FIVE_KINDS: Array<{ kind: WechatIdeErrorKind; text: string; action: WechatIdeAction }> = [
  {
    kind: 'window-not-open',
    text: '窗口没起：IDE 打开 wxgame 工程失败（先看 _work/devtools-auto.log，或手动开一次开发者工具）',
    action: 'open',
  },
  {
    kind: 'automation-unbound',
    text: 'automation 没绑上（等了 40s）：automation_evaluate 失败 · cli auto 输出尾部：…',
    action: 'open',
  },
  {
    kind: 'game-scope-unreachable',
    text: 'game 作用域不可达（先跑 probe open）：automation_evaluate 没有返回',
    action: 'enter',
  },
  {
    kind: 'log-no-match',
    text: '20s 内 console 缓冲区没命中 /boss|invisible/（缓冲会滚动，先让现象发生再重试）',
    action: 'log',
  },
  {
    kind: 'leaf-missing',
    text: '叶子不存在：VfxConfig._data.effects.FireRayF3.fireRayF3.distZ',
    action: 'set',
  },
]

test('五类失败语义：喂 probe.mjs 的原话，逐条落到自己的 errorKind（不许全落 failed）', () => {
  for (const item of FIVE_KINDS) {
    assert.equal(errorKindOf(item.text), item.kind, '认不出「' + item.text.slice(0, 16) + '…」')
    const response = classifyRun(
      { action: item.action, project: DEFAULT_PROJECT },
      failedRun(item.text),
    )
    assert.equal(response.ok, false)
    assert.equal(response.errorKind, item.kind, item.kind + '：classification 必须保住语义')
    assert.notEqual(response.errorKind, 'failed', item.kind + ' 不许被简化成 failed')
    assert.match(String(response.message), /\S{4,}/, item.kind + ' 的 message 必须是人话（非空）')
    assert.equal(typeof response.hint, 'string', item.kind + ' 要给下一步的 hint')
    assert.equal(response.hint, hintOf(item.kind))
    assert.equal(response.elapsedMs, 1234, '耗时带回去（排查要读"等了多久"）')
  }
  // 五条都被认出来、且不是同一个类别（否则"分类"名存实亡）
  const kinds = new Set(FIVE_KINDS.map((item) => errorKindOf(item.text)))
  assert.equal(kinds.size, 5, '五类必须是五个不同结果')
  assert.deepEqual(
    WECHATIDE_ERROR_KINDS.filter((kind) => kind !== 'failed').sort(),
    FIVE_KINDS.map((item) => item.kind).sort(),
    '显式语义清单与判据里的五条要一一对应',
  )
})

test('五类之外落 failed（认不出就照实说，不硬套）：box 越界 / 截图没落盘 / 子进程没起来', () => {
  const boxOut = classifyRun(
    { action: 'pixels', project: DEFAULT_PROJECT, box: '0,0,9999,9999' },
    failedRun('box 超出图片范围（图 340x735）'),
  )
  assert.equal(boxOut.errorKind, 'failed')
  assert.match(String(boxOut.message), /box 超出图片范围/)

  const noScript = classifyRun(
    { action: 'open', project: DEFAULT_PROJECT },
    { code: null, stdout: '', stderr: '', failure: 'spawn ENOENT' },
  )
  assert.equal(noScript.errorKind, 'failed')
  assert.match(String(noScript.message), /没跑起来/, '子进程没起来与动作失败是两种故障，要说清')
})

test('只喂 stderr（stdout 没有 JSON）也认得出五类：不依赖 probe.mjs 的 emit', () => {
  const response = classifyRun(
    { action: 'log', project: DEFAULT_PROJECT, pattern: 'boss' },
    { code: 1, stdout: '', stderr: '[probe] 失败：20s 内 console 缓冲区没命中 /boss/\n', durationMs: 20001 },
  )
  assert.equal(response.errorKind, 'log-no-match')
  assert.match(String(response.message), /20s 内 console/, '要把 [probe] 失败：前缀剥掉，别把前缀当原因')
  assert.ok(!String(response.message).startsWith('[probe]'), 'message 里不该再带 [probe] 前缀')
})

test('set：成功回包必须带 note（只改运行时、刷新即失效），且这是**动作文本**不是断言', () => {
  const withoutNote = classifyRun(
    { action: 'set', project: DEFAULT_PROJECT, path: 'a.b=1' },
    { code: 0, stdout: JSON.stringify({ ok: true, path: 'a.b', old: 0, new: 1, oldType: 'number', newType: 'number' }), stderr: '' },
  )
  assert.equal(withoutNote.ok, true)
  assert.equal(withoutNote.note, '仅运行时，刷新即失效', 'probe.mjs 忘写 note 时工具要补上')

  const withNote = classifyRun(
    { action: 'set', project: DEFAULT_PROJECT, path: 'a.b=1' },
    { code: 0, stdout: JSON.stringify({ ok: true, path: 'a.b', old: 0, new: 1, note: '仅运行时，刷新即失效' }), stderr: '' },
  )
  assert.equal(withNote.note, '仅运行时，刷新即失效', '本来就有时不该被覆盖成别的')

  const notSet = classifyRun(
    { action: 'eval', project: DEFAULT_PROJECT, expr: '1+1' },
    { code: 0, stdout: JSON.stringify({ ok: true, value: 2 }), stderr: '' },
  )
  assert.equal(notSet.note, undefined, '只有 set 有这条语义，别的动作不许乱挂 note')
})

test('成功回包：probe.mjs 的字段原样透传（pixels 的 rgb/hsv/box 不能被整形吃掉）', () => {
  const payload = {
    ok: true,
    box: { x: 40, y: 300, w: 80, h: 80 },
    pixels: 6400,
    rgb: [12, 34, 56],
    hsv: { h: 200, s: 0.5, v: 0.4 },
    luma: 30.5,
    image: { w: 340, h: 735 },
  }
  const response = classifyRun(
    { action: 'pixels', project: DEFAULT_PROJECT, box: '40,300,80,80' },
    { code: 0, stdout: JSON.stringify(payload), stderr: '' },
  )
  assert.equal(response.ok, true)
  assert.equal(response.action, 'pixels')
  assert.deepEqual(response.rgb, [12, 34, 56])
  assert.deepEqual(response.hsv, { h: 200, s: 0.5, v: 0.4 })
  assert.deepEqual(response.box, { x: 40, y: 300, w: 80, h: 80 })
  assert.equal(response.luma, 30.5)
})

test('端口缺失 / 端口抛错：都回人话（不许 TypeError 冒到模型面前）', async () => {
  const missing = await createWechatIdeService({ port: {} }).run({ action: 'open', project: DEFAULT_PROJECT })
  assert.equal(missing.ok, false)
  assert.equal(missing.errorKind, 'failed')
  assert.match(String(missing.message), /端口/, '缺端口要说"没挂端口"，别让模型以为 IDE 坏了')

  const throwing = await createWechatIdeService({
    port: {
      run: async () => {
        throw new Error('EPERM: 不许起子进程')
      },
    },
  }).run({ action: 'open', project: DEFAULT_PROJECT })
  assert.equal(throwing.ok, false)
  assert.match(String(throwing.message), /抛错/)
  assert.match(String(throwing.message), /EPERM/, '原始原因要带上（截断过），否则无从排查')
})

test('端口边界：src/wechatide-probe 里一行 node:child_process 都没有，spawn 只在 platform 适配器', () => {
  const domainDir = path.join(REPO_ROOT, 'src', 'wechatide-probe')
  const files = readdirSync(domainDir).filter((name) => name.endsWith('.ts'))
  assert.ok(files.length >= 5, '域目录里应当有 types/classify/service/tools/start/guide（实际：' + files.join(', ') + '）')
  for (const name of files) {
    const source = readFileSync(path.join(domainDir, name), 'utf8')
    // 只看**真的 import**：注释里写"本层不认 node:child_process"是说明，不是依赖。
    assert.ok(
      !/from\s+['"](?:node:)?child_process['"]/.test(source),
      name + ' import 了 child_process：core 只认 ports，换机走 MCP 通道时这一层必须一行不动',
    )
    assert.ok(!/require\(\s*['"](?:node:)?child_process['"]\s*\)/.test(source), name + ' 里出现了 require(child_process)')
    assert.ok(!/import\(\s*['"](?:node:)?child_process['"]\s*\)/.test(source), name + ' 里出现了动态 import(child_process)')
  }

  const adapter = path.join(REPO_ROOT, 'src', 'platform', 'wechatide-probe.ts')
  assert.ok(existsSync(adapter), 'platform 适配器必须存在（spawn 的唯一落点）')
  const adapterSource = readFileSync(adapter, 'utf8')
  assert.match(adapterSource, /from 'node:child_process'/, '适配器要真的 import spawn')
  assert.match(adapterSource, /buildProbeArgs/, 'argv 用核心层那份纯函数拼（不要在这里再写一套）')
})

test('start 接线：软探测 tools 只注册一次，probe 记读得到，stop 幂等', () => {
  const registered: Array<Record<string, unknown>> = []
  const ctx = {
    get<T>(name: string, optional: true): T | undefined {
      assert.equal(name, 'tools')
      assert.equal(optional, true, "ctx.get 的第二参必须是 true（否则宿主没登记这一面时会抛）")
      return { register: (definition: Record<string, unknown>) => registered.push(definition) } as T
    },
  }
  const { port } = stubPort()
  const handle = startWechatIdeProbe(ctx, { port, packageRoot: REPO_ROOT, log: () => {} })
  try {
    assert.deepEqual(
      registered.map((item) => item.name).sort(),
      ['wechatide_probe', 'wechatide_probe_guide'],
      '这一域只注册这两个工具',
    )
    assert.equal(handle.probe.tools, 'via get:2')
    assert.equal(handle.probe.port, 'ready')
  } finally {
    handle.stop()
    handle.stop() // 幂等：停机路径重复调不许抛
  }

  // 宿主这一代没有 tools 面：不抛、probe 里留原因（30s 轮询由 stop 收掉）
  const handle2 = startWechatIdeProbe({}, { port, packageRoot: REPO_ROOT, log: () => {} })
  try {
    assert.equal(handle2.probe.tools, undefined)
  } finally {
    handle2.stop()
  }
})
