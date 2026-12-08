/**
 * wechatide-probe-guide.test —— 工具正文的单一真源，以及"外层 skill 不再注册"这条判据。
 *
 * ## 为什么这个文件要单独存在
 *
 * 这个域的技能正文有**两份物理副本**（2-3本地服工作区的规范文档 + 插件包里的 assets 副本），
 * 而它们必须是同一份正文——这就是 sprite 那次"指南三处漂移"的同一类风险，只能靠对拍钉住。
 *
 * ## 为什么正文不许放 assets/skills/
 *
 * `src/skills/install.ts` 按约定认 `assets/skills/<name>/SKILL.md` 并把它铺成
 * `<dshHome>/skills/<name>` 的外层 skill。这个域显式**要工具按需加载**（wechatide_probe_guide），
 * 不要外层 skill —— 所以正文放 `assets/wechatide-probe/用法.md`（目录里没有 SKILL.md）。
 * 下面第四条用**真 assets/skills 跑一次安装器**来证明它不会被注册；
 * 第五条是反向判据：把同样的文件摆到 assets/skills 下，安装器**就会**铺它 ——
 * 否则前一条永远为真，等于没写。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installBundledSkills, installPackagedSkills } from '../src/skills/install.js'
import {
  WECHATIDE_PROBE_GUIDE_FALLBACK,
  WECHATIDE_PROBE_GUIDE_RELATIVE,
  readWechatIdeGuideBody,
} from '../src/wechatide-probe/guide.js'
import { createWechatIdeService } from '../src/wechatide-probe/service.js'
import { buildWechatIdeProbeTools } from '../src/wechatide-probe/tools.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ASSET_FILE = path.join(REPO_ROOT, WECHATIDE_PROBE_GUIDE_RELATIVE)
/** 真源（2-3本地服工作区；别的机器上没有这个文件，下面那条判据会带原因跳过）。 */
const EXTERNAL_FILE = 'E:/2-3本地服/_文档/规范/wechatide-probe-用法.md'

test('正文资产摆位：assets/wechatide-probe/用法.md 存在且非空，且 assets/skills 下没有同名的 skill 目录', () => {
  assert.ok(existsSync(ASSET_FILE), '正文必须随包：' + WECHATIDE_PROBE_GUIDE_RELATIVE)
  const body = readFileSync(ASSET_FILE, 'utf8')
  assert.ok(body.trim().length > 500, '正文太短了（真源是 5KB 量级的用法文档，不是一句占位）')
  assert.match(body, /wechatide-probe/, '正文里要认出自己是谁')

  const skillsRoot = path.join(REPO_ROOT, 'assets', 'skills')
  assert.ok(existsSync(skillsRoot), 'assets/skills 是内置 skill 的约定位置')
  assert.ok(
    !existsSync(path.join(skillsRoot, 'wechatide-probe')),
    '正文不许放 assets/skills/wechatide-probe：那会被安装器铺成外层 skill（本域要工具按需加载）',
  )
  assert.ok(
    !existsSync(path.join(REPO_ROOT, 'assets', 'wechatide-probe', 'SKILL.md')),
    'assets/wechatide-probe 里不许有 SKILL.md（有它就有被当成 skill 铺开的风险）',
  )
})

test('wechatide_probe_guide 的正文 = assets 里那份（逐字节），缺资产时退回短兜底', async () => {
  const expected = readFileSync(ASSET_FILE, 'utf8')
  assert.equal(readWechatIdeGuideBody(REPO_ROOT), expected, 'guide 读的必须就是包里那份正文（不许另写一份文案）')

  const service = createWechatIdeService({ port: {} })
  const list = buildWechatIdeProbeTools({ service, guideBody: () => readWechatIdeGuideBody(REPO_ROOT) })
  const guide = list.find((item) => item.name === 'wechatide_probe_guide') as unknown as {
    description: string
    parameters: { type: string; properties: Record<string, unknown> }
    timeoutMs: number
    execute: (args: Record<string, unknown>) => Promise<string>
  }
  assert.ok(guide, '要有 wechatide_probe_guide')
  assert.equal(await guide.execute({}), expected, 'guide 工具返回的正文与资产逐字节相同')
  assert.deepEqual(guide.parameters.properties, {}, 'guide 不收参数')
  assert.equal(guide.timeoutMs, 15_000, '读一份本地文件，不需要长超时')

  const fallback = readWechatIdeGuideBody(path.join(REPO_ROOT, 'assets', '不存在的目录'))
  assert.equal(fallback, WECHATIDE_PROBE_GUIDE_FALLBACK, '资产缺失时退回短兜底（绝不让工具抛/回空）')
  assert.ok(fallback.length > 0)
})

test('parity：包里那份与 _文档/规范/wechatide-probe-用法.md 逐字节相同（同一真源）', (t) => {
  if (!existsSync(EXTERNAL_FILE)) {
    t.skip('本机没有 ' + EXTERNAL_FILE + '（跨机时这份真源不在，无法对拍；包里副本已由上一条钉住）')
    return
  }
  const asset = readFileSync(ASSET_FILE)
  const external = readFileSync(EXTERNAL_FILE)
  assert.equal(asset.length, external.length, '两份正文字节数不同 ⇒ 漂了（改了一边忘了另一边）')
  assert.ok(asset.equals(external), '两份正文内容不同 ⇒ 漂了：' + WECHATIDE_PROBE_GUIDE_RELATIVE + ' 要跟 ' + EXTERNAL_FILE + ' 同步')
})

test('外层不再注册：随包安装器铺出来的清单里没有 wechatide-probe', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'drc-wechatide-skills-'))
  try {
    const result = installPackagedSkills({ dshHome: home, log: () => {} })
    assert.ok(result.ok, '随包安装本身要成功（失败原因：' + (result.reason ?? 'unknown') + '）')
    // 自检夹具：安装器真的跑了（否则下面的"不含"永远为真）
    assert.ok(result.installed.length > 0, '安装器一个 skill 都没铺，这条判据就证明不了任何东西')
    assert.ok(
      !result.installed.includes('wechatide-probe'),
      'wechatide-probe 不该再作为外层 skill 铺开（实际：' + result.installed.join(', ') + '）',
    )
    assert.equal(
      existsSync(path.join(home, 'skills', 'wechatide-probe')),
      false,
      '<dshHome>/skills 下不许出现 wechatide-probe（技能正文改由 wechatide_probe_guide 按需加载）',
    )
    // 反向自检：这个插件自己的那份开发规范还在铺，说明"铺开"这条路是通的
    assert.ok(result.installed.includes('dafeiyu-plugin-dev'), '同一批里其它 skill 照常铺开')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('反向判据：把同名的 SKILL.md 摆到 assets/skills 下，安装器就会铺它（证明上面那条判据是活的）', () => {
  const assetsRoot = mkdtempSync(path.join(tmpdir(), 'drc-wechatide-assets-'))
  const home = mkdtempSync(path.join(tmpdir(), 'drc-wechatide-home-'))
  try {
    mkdirSync(path.join(assetsRoot, 'wechatide-probe'), { recursive: true })
    copyFileSync(ASSET_FILE, path.join(assetsRoot, 'wechatide-probe', '用法.md'))
    // 只放 用法.md：不是 skill，不该被铺
    assert.deepEqual(
      installBundledSkills({ dshHome: home, assetsRoot, version: '0.0.0', log: () => {} }).installed,
      [],
      '没有 SKILL.md 的目录不算 skill',
    )
    writeFileSync(
      path.join(assetsRoot, 'wechatide-probe', 'SKILL.md'),
      '---\nname: wechatide-probe\ndescription: d\n---\nbody\n',
      'utf8',
    )
    const withSkill = installBundledSkills({ dshHome: home, assetsRoot, version: '0.0.0', log: () => {} })
    assert.deepEqual(withSkill.installed, ['wechatide-probe'], '有 SKILL.md 就会被铺 —— 所以正文必须放在 assets/skills 之外')
    assert.ok(existsSync(path.join(home, 'skills', 'wechatide-probe', 'SKILL.md')))
    // 反向的再反向：本仓的资产目录里确实没有 SKILL.md
    assert.equal(readdirSync(path.join(REPO_ROOT, 'assets', 'wechatide-probe')).includes('SKILL.md'), false)
  } finally {
    rmSync(assetsRoot, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
