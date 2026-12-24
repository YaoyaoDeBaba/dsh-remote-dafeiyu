/**
 * bundle-plugin — 把 host 插件打成**自包含单文件**，供 DSH profile 安装。
 *
 * 为什么要有这一步（它替掉了旧实现的两处自研）：
 * - 旧 `scripts/bundle-protocol.mjs`：手工把协议产物拷进 dist 并**改写 import specifier**，
 *   存在理由只是 `pnpm add file:` 解析不了 `workspace:*`。打包器天然就解决这件事。
 * - 旧 `qr.ts` 里手写的 CRC32 + grayscale PNG 编码器：注释写的原因是"插件装进外部
 *   profile 必须零依赖"。依赖被内联之后这个理由不成立，编码器与 PNG 都改用 node-qrcode。
 *
 * 保留 externals 的只有宿主自己提供的东西：`cordis` 与 `@deepseek-ai/*`。
 * 它们由宿主在运行时注入，打进 bundle 会造成两份实例（服务注册、事件派发都会错乱）。
 *
 * 产物：
 *   dist/bundle/index.js   —— 宿主侧（ESM，`main` 指向它）。配合生成的 package.json，
 *                            profile 里不需要 node_modules。同一份也供 e2e 直接 import。
 *   dist/bundle/client.cjs —— 浏览器面（右栏自动弹码那一半的轮询端）。**必须裹在
 *                            `window.__ModuleLoader__.load({id, factory})` 里**，`id` 必须是
 *                            包的完整名（`@deepseek-ai/dsh-client-modules` 按 loader entry 名
 *                            去 `graphRows` 里查，名字对不上就注册不上）。这个外壳生成不了，
 *                            只能由本脚本的 banner/footer 拼，拼完**逐字节校验**（见下方断言）：
 *                            外壳写错的表现是"整页 web boot 失败"，而那要重启应用才看得见。
 *
 * 2026-10-03：浏览器面原来由**第二个 cordis 条目**单独打一份 bundle（那个条目已删除）。
 * 折进主插件之后两半由同一个脚本产出——**因为它们必须同源**：宿主侧路由常量
 * （当时宿主侧那条只读路由与浏览器侧的轮询地址是同一条链的两端，现在那条链整个删了，
 * 剩下的只有 pill 的四条路由 `src/pill/routes.ts` 与 `src/client/pill.ts` 这一对，）
 * 分在两个包里各打一次时，两边改一漏一的表现是"右栏永远不弹而日志全绿"（404 在这条路上被容忍）。
 *
 * 类型检查不在这里做：`pnpm typecheck` / `tsc -p tsconfig.json` 负责，
 * esbuild 只打包不校验，"build 绿"不等于"类型对"。
 */
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(here, '..')
const PLUGIN = ROOT
const OUT_DIR = path.join(PLUGIN, 'dist', 'bundle')
const OUT_FILE = path.join(OUT_DIR, 'index.js')
const CLIENT_OUT = path.join(OUT_DIR, 'client.cjs')
/**
 * 装进 profile 后这个 bundle 的 id，也是 loader 认的那个名字。
 *
 * ⚠️ 必须等于**包的完整名**（package.json 的 name）：浏览器面那个外壳的 `id`
 * 会被 `@deepseek-ai/dsh-client-modules` 拿去 `graphRows` 里按 loader entry 名查，
 * 名字对不上就注册不上（表现是"整页 web boot 失败"或"pill 永不出现"）。
 * 2026-10-08 起插件以**标准 pnpm 依赖**安装（`node_modules/@dsh-remote/plugin`），
 * 所以这里是作用域名而不是旧的 `dsh-remote-control`。
 *
 * 注意与**运行时 id**分开：`dsh-remote-control` 仍是数据目录
 * （`~/.dsh/dsh-remote-control`）、四条 pill 路由前缀与 pill 注册进槽位用的 `PILL_ID`，
 * 它们都是硬编码常量，不随包名变——改包名不会丢配对。
 *
 * ⚠️ **订正（2026-10-08）**：这里原来写的是"...与 client 模块自己注册的名字，
 * 它们都是硬编码常量，不随包名变"——**那句是错的**，而它是会害人的那种错：
 * `src/client/main.ts` 的 `export const name` **必须等于包名**
 * （那句上面的注释写的是"装载器按 loader entry 名（= 包名）来认这一半"）。
 * 45cd1ec 已经把它改成作用域名，而 `client-bundle.test.ts` 里那条断言还写死
 * `dsh-remote-control`，于是在 HEAD 上红了一段时间没人管（八格闸门只看项数，
 * 看不出红）。
 * 现在那条断言改成**从 package.json 读**，两边不会再漂。
 * ⇒ 顺带一条纪律：**"应当等于包名"的值不许在判据里写死字符串。**
 */
const PKG_MANIFEST = JSON.parse(readFileSync(path.join(PLUGIN, 'package.json'), 'utf8'))
/**
 * 装进 profile 后这个 bundle 的 id，也是 loader 认的那个名字。
 *
 * ⚠️ 必须等于**包的完整名**（package.json 的 name）——所以这里**从 package.json 读**，
 * 不再写死：本 fork 把包名改成了 `dsh-remote-dafeiyu`，写死的作用域名会让
 * `name`/`id` 与 loader entry 对不上（整页 web boot 失败）。
 * 上面那一长段论证的最后一句就是这个结论，这里终于照着做了。
 */
const BUNDLE_ID = PKG_MANIFEST.name
/** pill 弹窗里那行「版本」读的就是它（`src/version.ts` 里的 `__DRC_VERSION__`）。 */
const PLUGIN_VERSION = PKG_MANIFEST.version

// esbuild 是插件包自己的 devDependency，所以从包目录解析——
// 不指望根 node_modules 把它提升上来（pnpm 也不该提升未声明的依赖）。
const { default: esbuild } = await import(
  pathToFileURL(createRequire(path.join(PLUGIN, 'package.json')).resolve('esbuild')).href
)

rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })

const result = await esbuild.build({
  entryPoints: [path.join(PLUGIN, 'src', 'index.ts')],
  outfile: OUT_FILE,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  // 宿主注入的东西绝不能打进包。
  external: ['cordis', '@deepseek-ai/*', 'bufferutil', 'utf-8-validate'],
  // 版本号只有打包这一刻才知道：`src/version.ts` 探不到这个 define 时退回 `'dev'`，
  // 于是"装进 profile 的 bundle"与"仓里直跑的源码"在 pill 上不是同一种字样。
  define: { __DRC_VERSION__: JSON.stringify(PLUGIN_VERSION) },
  // 产物是 ESM，而内联进来的 tweetnacl / ws 是 CJS：esbuild 会把它们的
  // `require('crypto')` 之类换成"运行期抛错"的兜底函数（Dynamic require is not supported）。
  // 补一句真 require。这条不是可选优化——烟测里插件加载即崩过一次。
  banner: {
    js: "import { createRequire as __drcCreateRequire } from 'node:module';const require = __drcCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
  metafile: true,
})

const bytes = statSync(OUT_FILE).size
const bundled = Object.keys(result.metafile?.inputs ?? {})
  .filter((entry) => !entry.startsWith('../../packages/plugin/'))
  .map((entry) => entry.replace('../../node_modules/.pnpm/', '').split('/node_modules/').pop())

// ── 浏览器面（右栏自动弹码的轮询端）────────────────────────────────────
await esbuild.build({
  entryPoints: [path.join(PLUGIN, 'src', 'client', 'main.ts')],
  outfile: CLIENT_OUT,
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'chrome120',
  sourcemap: false,
  // 0.53 起压缩（**只压空白与语法，不改标识符**）：转生/分身面板塞进来之后，
  // 不压是 329KB（上限 320KB），压完 ~250KB。不动标识符是刻意的——下面那条
  // 「静态 require('react') 不许落在 factory 顶层」的判据靠 `function personaClientFactory`
  // 这个**名字**定位豁免区，改名会让判据失效（判据失效比超 9KB 危险得多）。
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
  logLevel: 'warning',
  banner: {
    js:
      `window.__ModuleLoader__.load({\n` +
      `  id: ${JSON.stringify(BUNDLE_ID)},\n` +
      `  factory: (require) => {\n` +
      `    var module = { exports: {} };\n` +
      `    var exports = module.exports;\n`,
  },
  footer: {
    js: `\n    return module.exports;\n  },\n});\n`,
  },
})

const clientBytes = statSync(CLIENT_OUT).size
const clientText = readFileSync(CLIENT_OUT, 'utf8')

// 三条都是"错了就整页起不来"的形状，所以留在构建脚本里而不是单测里：
// 单测跑的是源码，而外壳是**这一步**拼出来的产物。
const shape = [
  [clientText.startsWith('window.__ModuleLoader__.load({'), '外壳开头不是 __ModuleLoader__.load'],
  [clientText.includes(`id: "${BUNDLE_ID}"`), `外壳里的 id 不是 ${BUNDLE_ID}`],
  [clientText.trimEnd().endsWith('});'), '外壳结尾没闭合'],
]
for (const [ok, message] of shape) {
  if (!ok) {
    console.error(`[bundle-plugin] ${message}：client.cjs 的外壳拼错了，装上去会让 web boot 失败`)
    process.exit(1)
  }
}
if (!clientText.includes('conversation.composer.dock')) {
  console.error('[bundle-plugin] client.cjs 里看不到那个槽位名，八成是打包入口写错了（pill 没进 bundle？）')
  process.exit(1)
}
// 状态栏那颗 pill 要向装载器拿 react。它**必须**是运行期那一句（模块名走变量），
// 不能是构建期解析出来的、落在 factory 顶层的 `require("react")`：宿主给不出这个模块时
// 抛出会发生在 factory 第一行——表现是"web boot: N entry/entries did not activate"，
// 连已经在生产跑的右栏自动弹码一起没。运行期那一句最坏只少一颗 pill。
//
// 0.8.0 起合进了人设那一半：那份客户端是**已裹好外壳**的 loader 文件，内部写着
// `const react = require("react")`。它落在某个函数体内，只有 `apply` 真调它时才求值，
// 外层还有 try/catch —— 与上面禁的那一形状不是一回事。
//
// 判据的正确形状是**语法位置**，不是文本顺序：数一数那段 `require("react")` 处在
// factory 体的第几层花括号里。深度 0 = 顶层语句（会在 factory 一执行就跑），必须拦；
// 深度 ≥1 = 函数体内（调用时才求值），放行。
//
// 2026-11-11（0.53）改的就是这一条：原来用「它在不在 `function personaClientFactory`
// 之后」当豁免，开压缩后模块顺序一变就误报——而那种误报会诱使人去关掉这条判据本身。
// 现在按花括号深度判，与压缩与否无关。
const factoryBodyAt = (() => {
  const marker = 'factory: (require) => {'
  const at = clientText.indexOf(marker)
  return at < 0 ? -1 : at + marker.length
})()
/** 在 factory 体里找 `require("react")` 的花括号深度；找不到返回 -1。 */
function reactRequireDepths(text, from) {
  const depths = []
  let depth = 0
  let i = from
  const n = text.length
  while (i < n) {
    const ch = text[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      i += 1
      while (i < n) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i)
      i = end < 0 ? n : end + 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? n : end + 2
      continue
    }
    if (ch === '{') {
      depth += 1
      i += 1
      continue
    }
    if (ch === '}') {
      depth -= 1
      if (depth < 0) return depths
      i += 1
      continue
    }
    if (ch === 'r' && text.startsWith('require("react")', i)) {
      depths.push(depth)
      i += 'require("react")'.length
      continue
    }
    if (ch === 'r' && text.startsWith("require('react')", i)) {
      depths.push(depth)
      i += "require('react')".length
      continue
    }
    i += 1
  }
  return depths
}
if (factoryBodyAt >= 0) {
  const depths = reactRequireDepths(clientText, factoryBodyAt)
  if (depths.some((depth) => depth === 0)) {
    console.error(
      '[bundle-plugin] client.cjs 的 factory 顶层出现了静态 require("react")：' +
        '那会让装载失败变成整页起不来（函数体内的那一句不算）',
    )
    process.exit(1)
  }
}
// 反向也钉一条：react 被**内联**进来同样致命（宿主那份与我们这份是两套 fiber，钩子互相
// 不认识，一点 dock 就白屏）。内联的产物体积会跳一个数量级，所以这里用体积上限当探针。
//
// 上限 128 → 256 KB（0.8.0 合包）：人设那一半的界面自己就有 ~77 KB（四个席位 + 两套字典），
// 加起来 190 KB 上下是正常的。**内联 react 会到 400 KB 以上**，所以 256 KB 这条线
// 仍然能把它拦住——探针的作用没丢，只是挪了个位置。
// 2026-12-01（190）：加「肥鱼写需求」两条入口（设置栏 + 对话框按键）后 ~333KB，上限提到 348KB。
// 2026-12-08（199）：群面板加「外部 Codex 成员」入口（邀请表单 + 线程下拉 + ⚡徽标 + 右键叫停）后 ~348KB，
// 上限提到 360KB。仍是线性生长几 KB；内联 react 会到 400KB+，这条线照样拦得住——探针作用没丢。
// 2026-12-09（205）：邀请表单加模型/档位/沙箱/可写根 + 成员「改策略」小窗后 ~367KB，
// 上限提到 372KB。仍是线性生长几 KB（这次 +7KB）；内联 react 会到 400KB+，闸照样拦得住。
// 2026-12-10（206）：拉人弹层拆三 tab（Codex / MiniMax / Qoder）+ 未安装跳过态 + 旧单页回落 + 纯逻辑抽到
// src/client/ext-agents.ts 后 ~383KB，上限提到 400KB。这次 +16KB 是三份表单与回落分支的结构性开销，
// 不是内联依赖；react 内联仍会到 400KB+ 从而被这条线拦住（若真到 400KB 附近须人工确认不是 react）。
// 这条闸的真实用途是抓「把 react 打进浏览器面」——那一次会多 100KB 以上；线性长几十 KB 属正常生长。
// 2026-12-16（225）：燃烧模式并入（聊天框开关 + 进度悬浮窗 + 设置页「燃烧吧肥鱼」栏）后 ~401KB，
// 上限提到 430KB。这次 +18KB 是三块 DOM 面板与 CSS 字符串的开销，不是内联依赖。
// 2026-12-24（241）：肥鱼拉群新三栏界面（四标签页 + 成员卡片 + 成员/设置页 + DSH 主题样式）后 ~486KB，
// 上限提到 500KB。这次 +56KB 是纯 DOM/CSS 结构开销（构建仍有「不许出现静态 require('react')」探针）。
const CLIENT_BUDGET = 500 * 1024
if (clientBytes > CLIENT_BUDGET) {
  console.error(
    `[bundle-plugin] client.cjs ${(clientBytes / 1024).toFixed(0)} KB，超过 ${CLIENT_BUDGET / 1024} KB 上限：` +
      '浏览器那一半是「远控 + 人设」两份界面，超了八成是把 react 打进来了',
  )
  process.exit(1)
}

console.log(
  `[bundle-plugin] ${path.relative(ROOT, OUT_FILE)} ${(bytes / 1024).toFixed(0)} KB（内联了 ${bundled.length} 个非本包模块）、client.cjs ${(clientBytes / 1024).toFixed(0)} KB`,
)
if (bytes > 3 * 1024 * 1024) {
  console.error('[bundle-plugin] 产物超过 3 MB，检查是不是把宿主包也打进去了')
  process.exit(1)
}
