/**
 * EE 预设生成器（2026-12-14，DSH 0.3.0-rc.1）。
 *
 * ## 为什么要这组判据
 *
 * EE 是「从内置 ptc 派生」的预设：以 ptc 的插件清单为底，砍掉 jobs/schedule/goal/document 几族。
 * 宿主一升级，内置清单就会变 —— 0.3.0-rc.1 把 @deepseek-ai/dsh-tool-executor-ptc 改名成了
 * @deepseek-ai/dsh-tool-registry-ptc。手抄副本引用到不存在的包，症状是选了 EE 的会话
 * 能显示、能输入，但建不出 agent（发不出消息）。
 *
 * 所以判据钉在**生成器**上：能不能从安装包生成出「只引用现存包」的片段、省略族规则是否生效、
 * --check 能不能把旧文件判红。真安装包不存在时（CI/别的机器）跳过依赖它的那几条，
 * 其余用临时目录夹具跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/** 按包名往上认包根：用例会被编译到 dist/tests/ 再跑，写死 .. 会指到 dist。 */
function packageRoot(): string {
  let dir = here
  for (let i = 0; i < 5; i += 1) {
    const candidate = path.join(dir, 'package.json')
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown }
      if (parsed.name === 'dsh-remote-dafeiyu' || parsed.name === '@dsh-remote/plugin') return dir
    }
    dir = path.dirname(dir)
  }
  throw new Error('找不到本包的包根')
}

const ROOT = packageRoot()
const SCRIPT = path.join(ROOT, 'scripts', 'gen-ee-preset.mjs')
const NL = String.fromCharCode(10)

/** 从 $env:DSH_INSTALL_DIR 推出 app.asar；推不出来就跳过依赖真安装包的那几条。 */
function asarFromEnvironment(): string | undefined {
  const installDir = process.env.DSH_INSTALL_DIR ?? ''
  const at = installDir.toLowerCase().indexOf('app.asar')
  if (at < 0) return undefined
  const asar = installDir.slice(0, at + 'app.asar'.length)
  return existsSync(asar) ? asar : undefined
}

const ASAR = asarFromEnvironment()

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

function run(args: string[]): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' })
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

interface Generated {
  preset: { id: string; configId: string; name: string; description: string; form: string }
  omitted: string[]
  removed: string[]
  plugins: Array<{ id: string; name: string }>
  verified: string[]
  snippet: string
}

function generate(args: string[]): Generated {
  const result = run(['--json', ...args])
  assert.equal(result.status, 0, '生成器失败：' + result.stderr)
  return JSON.parse(result.stdout) as Generated
}

function pluginIds(summary: Generated): string[] {
  return summary.plugins.map((plugin) => plugin.id)
}

/** 目录源夹具：<dir>/web-app/presets/ptc.patch.yml + <dir>/node_modules/@deepseek-ai/<pkg>。 */
function makeFixture(plugins: Array<{ id: string; name: string }>, installed: string[]): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ee-preset-'))
  mkdirSync(path.join(dir, 'web-app', 'presets'), { recursive: true })
  const lines = [
    '- insert:',
    '    - id: preset-ptc',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: ptc',
    '        order: 3',
    '        plugins:',
  ]
  for (const plugin of plugins) {
    lines.push('          - id: ' + plugin.id)
    lines.push("            name: '" + plugin.name + "'")
  }
  lines.push('')
  writeFileSync(path.join(dir, 'web-app', 'presets', 'ptc.patch.yml'), lines.join(NL), 'utf8')
  for (const pkg of ['dsh-agent-preset', ...installed]) {
    const pkgDir = path.join(dir, 'node_modules', '@deepseek-ai', pkg)
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/' + pkg }), 'utf8')
  }
  return dir
}

test('生成片段：含 tool-registry-ptc、不含 tool-executor-ptc（0.3.0-rc.1 改名）', (t) => {
  if (!ASAR) return t.skip('没有可用的 $env:DSH_INSTALL_DIR / app.asar，跳过真安装包用例')
  const summary = generate(['--source', ASAR])
  const ids = pluginIds(summary)
  assert.ok(ids.includes('tool-registry-ptc'), 'EE 里要有改名的 tool-registry-ptc，实得：' + ids.join(','))
  assert.ok(!ids.includes('tool-executor-ptc'), 'EE 里不许再引用已删除的 tool-executor-ptc')
  assert.ok(
    summary.snippet.includes("name: '@deepseek-ai/dsh-tool-registry-ptc'"),
    '片段里要有 registry 的包名 —— 只改 id 不改 name 一样起不来',
  )
  assert.ok(!summary.snippet.includes('dsh-tool-executor-ptc'), '片段里不许残留 dsh-tool-executor-ptc')
  assert.equal(summary.preset.id, 'preset-EE')
  assert.equal(summary.preset.configId, 'EE')
  // 能拿到 JSON 就说明逐条校验都过了（缺包会 exit 2）；顺带确认校验条数没被跳过
  assert.ok(summary.verified.length > 20, '逐条校验的包数太少：' + summary.verified.length)
})

test('省略族：默认砍掉 jobs / schedule / command-goal / tool-goal / tool-document', (t) => {
  if (!ASAR) return t.skip('没有可用的 $env:DSH_INSTALL_DIR / app.asar，跳过真安装包用例')
  const summary = generate(['--source', ASAR])
  const ids = pluginIds(summary)
  for (const banned of ['tool-jobs', 'tool-schedule', 'command-goal', 'tool-goal', 'tool-document']) {
    assert.ok(!ids.includes(banned), 'EE 里不该有 ' + banned)
    assert.ok(summary.removed.includes(banned), '省略表要报出 ' + banned)
    assert.ok(!summary.snippet.includes('- id: ' + banned + NL), '片段里不该残留 ' + banned)
  }
  assert.ok(ids.includes('tool-web') && ids.includes('tool-todo'), '其余族要保留：' + ids.join(','))
})

test('省略表可配：--add-omit 追加、--omit 替换默认表', (t) => {
  if (!ASAR) return t.skip('没有可用的 $env:DSH_INSTALL_DIR / app.asar，跳过真安装包用例')
  const added = generate(['--source', ASAR, '--add-omit', 'tool-web'])
  assert.ok(!pluginIds(added).includes('tool-web'), '--add-omit tool-web 之后不该再有 tool-web')
  assert.ok(!pluginIds(added).includes('tool-jobs'), '--add-omit 不该把默认省略表冲掉')

  const replaced = generate(['--source', ASAR, '--omit', 'tool-web'])
  assert.ok(!pluginIds(replaced).includes('tool-web'), '--omit tool-web 之后不该再有 tool-web')
  assert.ok(pluginIds(replaced).includes('tool-jobs'), '--omit 是替换默认表：tool-jobs 会回来')
})

test('--check：本仓 cordis.patch.yml 一致（exit 0），引用已删包的旧段不一致（exit 1）', (t) => {
  if (!ASAR) return t.skip('没有可用的 $env:DSH_INSTALL_DIR / app.asar，跳过真安装包用例')
  const good = run(['--source', ASAR, '--check'])
  assert.equal(good.status, 0, '本仓 cordis.patch.yml 应该与生成结果一致：' + good.stdout + good.stderr)

  const summary = generate(['--source', ASAR])
  const stale = summary.snippet.split('tool-registry-ptc').join('tool-executor-ptc')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ee-preset-check-'))
  try {
    const staleFile = path.join(dir, 'stale-cordis.patch.yml')
    writeFileSync(staleFile, stale, 'utf8')
    const result = run(['--source', ASAR, '--check', '--file', staleFile])
    assert.equal(result.status, 1, '引用已删除包的老段必须 exit 1：' + result.stdout)
    assert.ok(result.stdout.includes('不一致'), '--check 要明确说「不一致」，实得：' + result.stdout)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('缺包检测：目录源里少一个包就 exit 2，并在报错里点名', () => {
  const dir = makeFixture(
    [
      { id: 'persona', name: '@deepseek-ai/dsh-persona' },
      { id: 'tool-nope', name: '@deepseek-ai/dsh-tool-nope' },
    ],
    ['dsh-persona'],
  )
  try {
    const result = run(['--source', dir])
    assert.equal(result.status, 2, '缺包必须 exit 2（不是 0，也不是 1）：' + result.stdout + result.stderr)
    assert.ok(result.stderr.includes('dsh-tool-nope'), '报错要点名缺的包，实得：' + result.stderr)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('输出形式：默认 insert（bundle patch 用），--form override 出顶层 - id:（profile 用）', () => {
  const dir = makeFixture([{ id: 'persona', name: '@deepseek-ai/dsh-persona' }], ['dsh-persona'])
  try {
    const insert = run(['--source', dir])
    assert.equal(insert.status, 0, insert.stderr)
    assert.ok(
      insert.stdout.startsWith('- insert:' + NL),
      '默认第一行必须是 - insert:，实得：' + insert.stdout.slice(0, 40),
    )
    assert.ok(insert.stdout.includes(NL + '    - id: preset-EE' + NL), 'insert 形式的行要缩进 4 格')
    assert.ok(insert.stdout.includes(NL + '        id: EE' + NL), 'config.id 要改成 EE')
    assert.ok(insert.stdout.includes("        name: 'EE（省 token 档）'"), '缺省名要写进去')

    const override = run(['--source', dir, '--form', 'override'])
    assert.equal(override.status, 0, override.stderr)
    assert.ok(override.stdout.startsWith('- id: preset-EE' + NL), 'override 从顶层 - id: 开始')
    assert.ok(!override.stdout.includes('- insert:'), 'override 形式里不许有 - insert:')
    assert.ok(override.stdout.includes(NL + '  config:' + NL), 'override 形式的 config 缩进 2 格')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('未来友好：新版 ptc 出现没见过的插件时默认带上（只裁 --omit 列表）', () => {
  const dir = makeFixture(
    [
      { id: 'persona', name: '@deepseek-ai/dsh-persona' },
      { id: 'tool-brand-new', name: '@deepseek-ai/dsh-tool-brand-new' },
    ],
    ['dsh-persona', 'dsh-tool-brand-new'],
  )
  try {
    const summary = generate(['--source', dir])
    const ids = pluginIds(summary)
    assert.ok(ids.includes('tool-brand-new'), '没见过的插件必须默认带上（跟着新版走）：' + ids.join(','))
    assert.ok(summary.snippet.includes("name: '@deepseek-ai/dsh-tool-brand-new'"), '片段里要带它的包名')
    assert.ok(!summary.removed.includes('tool-brand-new'), '默认省略表里没有它，不该被裁')

    const trimmed = generate(['--source', dir, '--add-omit', 'tool-brand-new'])
    assert.ok(!pluginIds(trimmed).includes('tool-brand-new'), '只有 --add-omit 之后才允许被裁')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--check 单列漂移：added（新版新增、文件里还没有）', () => {
  const dir = makeFixture(
    [
      { id: 'persona', name: '@deepseek-ai/dsh-persona' },
      { id: 'tool-brand-new', name: '@deepseek-ai/dsh-tool-brand-new' },
    ],
    ['dsh-persona', 'dsh-tool-brand-new'],
  )
  try {
    const summary = generate(['--source', dir, '--form', 'override'])
    const stale = summary.snippet
      .split(NL)
      .filter((line) => !line.includes('tool-brand-new'))
      .join(NL)
    const staleFile = path.join(dir, 'stale.patch.yml')
    writeFileSync(staleFile, stale, 'utf8')

    const result = run(['--source', dir, '--check', '--file', staleFile])
    assert.equal(result.status, 1, '文件少一个新插件也必须 exit 1：' + result.stdout)
    assert.ok(result.stdout.includes('tool-brand-new'), '输出要点名新增的插件：' + result.stdout.slice(0, 400))
    assert.ok(result.stdout.includes('生成有、文件没有'), '要有 added 那一行')

    const json = run(['--source', dir, '--check', '--file', staleFile, '--json'])
    const parsed = JSON.parse(json.stdout) as { ok: boolean; added: string[]; removed: string[] }
    assert.deepEqual(parsed.added, ['tool-brand-new'])
    assert.deepEqual(parsed.removed, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--check 反向：文件里还留着新版没有的插件 ⇒ 出现在 removed 里', () => {
  const dir = makeFixture([{ id: 'persona', name: '@deepseek-ai/dsh-persona' }], ['dsh-persona'])
  try {
    const summary = generate(['--source', dir, '--form', 'override'])
    const withGone = summary.snippet.replace(
      '    plugins:' + NL,
      '    plugins:' + NL + '      - id: tool-gone' + NL + "        name: '@deepseek-ai/dsh-tool-gone'" + NL,
    )
    assert.ok(withGone !== summary.snippet, '夹具没改到（plugins: 行没找到）')
    const file = path.join(dir, 'with-gone.patch.yml')
    writeFileSync(file, withGone, 'utf8')

    const result = run(['--source', dir, '--check', '--file', file])
    assert.equal(result.status, 1, '多一个已消失的插件也必须 exit 1：' + result.stdout)
    assert.ok(result.stdout.includes('文件有、生成没有'), '要有 removed 那一行')

    const json = run(['--source', dir, '--check', '--file', file, '--json'])
    const parsed = JSON.parse(json.stdout) as { added: string[]; removed: string[] }
    assert.deepEqual(parsed.added, [])
    assert.deepEqual(parsed.removed, ['tool-gone'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
