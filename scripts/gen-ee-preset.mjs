#!/usr/bin/env node
/**
 * gen-ee-preset.mjs — 从 DSH 安装包里的 presets/ptc.patch.yml 生成 EE 预设片段。
 *
 * ## 为什么要生成而不是手抄（2026-12-14，DSH 0.3.0-rc.1 升级踩中）
 *
 * EE 原本是「把内置 ptc 抄一份、砍掉几族工具」的手写副本。宿主一升级，内置清单就变；
 * 这次甚至把 @deepseek-ai/dsh-tool-executor-ptc 改名成了
 * @deepseek-ai/dsh-tool-registry-ptc。手抄副本引用到不存在的包 —— 症状是
 * 选了 EE 的会话能显示、能输入，但建不出 agent（发不出消息）。手抄 = 一定会漂。
 *
 * 现在改成每次从安装包生成：以 ptc 为底，去掉 EE 有意省略的族，再改 id/name/description。
 * 升级后跑一次 scripts/Refresh-EE.ps1（它会把备份落到 ~/.dsh/dsh-recovery/ 再替换）。
 *
 * ## 未来友好（别让下一次小升级又坏）
 *
 * - 新版 ptc 里出现**没见过的插件**：默认**带上它**（跟着新版走）。裁剪只认 --omit 列表，
 *   所以升级后 EE 会自动长出新能力，而不是静默漏掉。
 * - --check 除了逐行 diff，还会单独列插件清单的 added / removed（生成才有 / 文件才有），
 *   一眼看出是"新版新增了插件"还是"文件里还留着已删除/改名的"。
 * - 缺包仍是硬错误（exit 2）：把一个安装包里不存在的名字带进 EE，等于造一个起不来的预设。
 *
 * ## 用法
 *
 *   node scripts/gen-ee-preset.mjs                     # 打印 insert 片段
 *   node scripts/gen-ee-preset.mjs --out ee.yml        # 写到文件
 *   node scripts/gen-ee-preset.mjs --form override     # profile 用的顶层 - id: 形式
 *   node scripts/gen-ee-preset.mjs --check             # 与本仓 cordis.patch.yml 比对
 *   node scripts/gen-ee-preset.mjs --check --file f.yml
 *   node scripts/gen-ee-preset.mjs --json              # 结构化输出（脚本/判据用）
 *
 * 选项：
 *   --source <asar|目录>   DSH 安装包；缺省从 $env:DSH_INSTALL_DIR 推导
 *   --name / --description / --order
 *   --omit a,b             替换默认省略表
 *   --add-omit c           在默认省略表上追加
 *   --no-verify            跳过「插件包是否真的存在」校验（只做离线实验时用）
 *
 * 退出码：0 成功/一致；1 --check 不一致；2 出错（缺包、找不到源、参数错）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..')

const PRESET_ID = 'preset-EE'
const CONFIG_ID = 'EE'
const SOURCE_PRESET_ID = 'preset-ptc'
const DEFAULT_NAME = 'EE（省 token 档）'
const DEFAULT_DESCRIPTION =
  '节能档：在 ptc 基础上省去 jobs / schedule / goal / document 工具族，压缩每步 system prompt 体积'
const DEFAULT_OMIT = ['tool-jobs', 'tool-schedule', 'command-goal', 'tool-goal', 'tool-document']
const PRESET_REL = '@deepseek-ai/dsh-web-app/presets/ptc.patch.yml'
const NL = String.fromCharCode(10)

const HELP = [
  'gen-ee-preset.mjs — 从 DSH 安装包生成 EE 预设片段',
  '',
  '  node scripts/gen-ee-preset.mjs [--source <asar|目录>] [--out <file>] [--form insert|override]',
  '      [--name <名>] [--description <说明>] [--order <n>] [--omit a,b] [--add-omit c]',
  '      [--no-verify] [--json] [--check [--file <patch>]]',
  '',
  '  --check  与现有 patch 里的 EE 段比对；不一致 exit 1，并单列插件清单的 added / removed。',
].join(NL)

function fail(message) {
  throw new Error(message)
}

function indentOf(line) {
  return line.length - line.trimStart().length
}

function unquote(value) {
  const trimmed = value.trim()
  const first = trimmed[0]
  const quoted = trimmed.length >= 2 && (first === '"' || first === "'")
  if (quoted && trimmed[trimmed.length - 1] === first) return trimmed.slice(1, -1)
  return trimmed
}

/** 单引号是 YAML 里唯一「不用转义反斜杠」的写法；值里的单引号写两遍。 */
function yamlString(value) {
  return "'" + String(value).split("'").join("''") + "'"
}

/**
 * 读 asar：只解析头部索引，按 offset 取文件，不展开整个包。
 * 与 @electron/asar 同格式：前 8 字节是 size pickle，随后是 header pickle（uint32 长度 + JSON）。
 */
function openAsar(asarPath) {
  const fd = fs.openSync(asarPath, 'r')
  const head = Buffer.alloc(8)
  fs.readSync(fd, head, 0, 8, 0)
  const headerSize = head.readUInt32LE(4)
  if (!headerSize || headerSize > 64 * 1024 * 1024) {
    fs.closeSync(fd)
    fail('不是有效的 asar（头部长度像坏值）：' + asarPath)
  }
  const headerBuf = Buffer.alloc(headerSize)
  fs.readSync(fd, headerBuf, 0, headerSize, 8)
  const jsonLength = headerBuf.readUInt32LE(4)
  let header
  try {
    header = JSON.parse(headerBuf.subarray(8, 8 + jsonLength).toString('utf8'))
  } catch (error) {
    fs.closeSync(fd)
    fail('asar 头部不是合法 JSON：' + error.message)
  }
  const baseOffset = 8 + headerSize
  function nodeOf(relative) {
    let cursor = header
    for (const part of relative.split('/').filter((item) => item.length > 0 && item !== '.')) {
      const files = cursor.files
      if (!files || !Object.prototype.hasOwnProperty.call(files, part)) return undefined
      cursor = files[part]
    }
    return cursor
  }
  return {
    kind: 'asar',
    label: asarPath,
    close() {
      fs.closeSync(fd)
    },
    exists(relative) {
      const node = nodeOf(relative)
      return Boolean(node && (node.files || node.size !== undefined))
    },
    isDir(relative) {
      const node = nodeOf(relative)
      return Boolean(node && node.files)
    },
    list(relative) {
      const node = nodeOf(relative)
      return node && node.files ? Object.keys(node.files) : []
    },
    readText(relative) {
      const node = nodeOf(relative)
      if (!node || node.files || node.size === undefined) return undefined
      if (node.unpacked) {
        const real = asarPath + '.unpacked' + path.sep + relative.split('/').join(path.sep)
        return fs.existsSync(real) ? fs.readFileSync(real, 'utf8') : undefined
      }
      const buffer = Buffer.alloc(Number(node.size))
      if (buffer.length > 0) fs.readSync(fd, buffer, 0, buffer.length, baseOffset + Number(node.offset))
      return buffer.toString('utf8')
    },
  }
}

/** 目录源：给调试与判据夹具用（没有 asar 也能跑）。 */
function openDir(root) {
  const at = (relative) => path.join(root, ...relative.split('/'))
  return {
    kind: 'dir',
    label: root,
    close() {},
    exists(relative) {
      return fs.existsSync(at(relative))
    },
    isDir(relative) {
      try {
        return fs.statSync(at(relative)).isDirectory()
      } catch {
        return false
      }
    },
    list(relative) {
      try {
        return fs.readdirSync(at(relative))
      } catch {
        return []
      }
    },
    readText(relative) {
      try {
        return fs.readFileSync(at(relative), 'utf8')
      } catch {
        return undefined
      }
    },
  }
}

/** D:/.../app.asar/dsh/node_modules/@deepseek-ai/dsh -> 拆成 asar 文件 + 内部路径提示。 */
function splitAsarPath(target) {
  const marker = 'app.asar'
  const at = target.toLowerCase().lastIndexOf(marker)
  if (at < 0) return undefined
  const after = target.slice(at + marker.length)
  if (after.length > 0 && after[0] !== path.sep && after[0] !== '/') return undefined
  return { asar: target.slice(0, at + marker.length), hint: hintFromInner(after) }
}

function hintFromInner(after) {
  const segments = after
    .split(path.sep)
    .join('/')
    .split('/')
    .filter((item) => item.length > 0)
  const at = segments.lastIndexOf('node_modules')
  return at >= 0 ? segments.slice(0, at + 1).join('/') : ''
}

function openSource(sourceArg, env) {
  const raw = sourceArg || env.DSH_INSTALL_DIR
  if (!raw) {
    fail('没有 --source，也没有 $env:DSH_INSTALL_DIR：先设置环境变量，或显式传 --source <...app.asar>')
  }
  const split = splitAsarPath(raw)
  if (split && fs.existsSync(split.asar)) return { source: openAsar(split.asar), hint: split.hint }
  if (raw.toLowerCase().endsWith('.asar') && fs.existsSync(raw)) return { source: openAsar(raw), hint: '' }
  if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) return { source: openDir(raw), hint: '' }
  fail('--source 指向的东西不存在，也不是 .asar 文件/目录：' + raw)
}

function findLayout(source, hint) {
  const candidates = []
  if (hint) candidates.push(hint + '/' + PRESET_REL)
  candidates.push('dsh/node_modules/' + PRESET_REL, 'node_modules/' + PRESET_REL)
  candidates.push('web-app/presets/ptc.patch.yml', 'presets/ptc.patch.yml')
  for (const relative of candidates) {
    const text = source.readText(relative)
    if (text && text.trim().length > 0) {
      return { presetRel: relative, text, nodeModulesRel: describeNodeModules(source, relative) }
    }
  }
  fail('在 ' + source.label + ' 里找不到 ' + PRESET_REL + '（试过：' + candidates.join(' / ') + '）')
}

function describeNodeModules(source, presetRel) {
  const segments = presetRel.split('/')
  const at = segments.lastIndexOf('node_modules')
  if (at >= 0) return segments.slice(0, at + 1).join('/')
  for (const relative of ['dsh/node_modules', 'node_modules']) {
    if (source.isDir(relative)) return relative
  }
  fail('找不到安装包的 node_modules，无法校验插件包是否存在：' + source.label)
}

/** 把内置 ptc 行改造成 EE 行：换 id、补 name/description、按省略表删条目。 */
function transform(sourceText, options) {
  const lines = sourceText.split(NL).map((line) => line.replace(/\r$/, ''))
  const rowStart = lines.findIndex((line) => /^ *- id: preset-ptc *$/.test(line))
  if (rowStart < 0) {
    fail('源文件里没有 "- id: preset-ptc"：宿主换了内置预设结构？先人工看一眼 ' + PRESET_REL)
  }
  const rowIndent = indentOf(lines[rowStart])
  let rowEnd = lines.length
  for (let index = rowStart + 1; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue
    if (indentOf(lines[index]) <= rowIndent) {
      rowEnd = index
      break
    }
  }
  const row = lines.slice(rowStart, rowEnd)

  const configIdx = row.findIndex(
    (line, index) => index > 0 && /^ *config: *$/.test(line) && indentOf(line) > rowIndent,
  )
  if (configIdx < 0) fail('preset 行里没有 config:（内置结构变了）')
  const configIndent = indentOf(row[configIdx])
  const pluginsIdx = row.findIndex(
    (line, index) => index > configIdx && /^ *plugins: *$/.test(line) && indentOf(line) === configIndent + 2,
  )
  if (pluginsIdx < 0) fail('preset 的 config 里没有 plugins:（内置结构变了）')
  const pluginsIndent = indentOf(row[pluginsIdx])
  const entryIndent = pluginsIndent + 2

  const entries = []
  for (let index = pluginsIdx + 1; index < row.length; index += 1) {
    const match = /^( *)- id: ([A-Za-z0-9_.-]+) *$/.exec(row[index])
    if (match && match[1].length === entryIndent) entries.push({ index, id: match[2] })
  }
  if (entries.length === 0) fail('preset 的 plugins 里一个条目都没认出来（内置结构变了）')
  let listEnd = row.length
  for (let index = entries[entries.length - 1].index + 1; index < row.length; index += 1) {
    if (!row[index].trim()) continue
    if (indentOf(row[index]) <= pluginsIndent) {
      listEnd = index
      break
    }
  }

  // 不在省略表里的条目**原样保留**：新版 ptc 加了没见过的插件也照样带上（跟着新版走），
  // 升级只会多能力，不会静默漏掉。
  const omit = new Set(options.omit)
  const kept = []
  const removed = []
  const plugins = []
  for (let order = 0; order < entries.length; order += 1) {
    const start = entries[order].index
    const end = order + 1 < entries.length ? entries[order + 1].index : listEnd
    const entryLines = row.slice(start, end)
    const nameLine = entryLines.find((line) => /^ *name:/.test(line))
    const name = nameLine ? unquote(nameLine.trim().slice('name:'.length)) : ''
    if (omit.has(entries[order].id)) {
      removed.push(entries[order].id)
      continue
    }
    plugins.push({ id: entries[order].id, name })
    for (const line of entryLines) kept.push(line)
  }

  let idIdx = -1
  for (let index = configIdx + 1; index < row.length; index += 1) {
    const indent = indentOf(row[index])
    if (!row[index].trim()) continue
    if (indent < configIndent + 2) break
    if (indent === configIndent + 2 && /^ *id:/.test(row[index])) {
      idIdx = index
      break
    }
    if (indent === configIndent + 2) break
  }
  if (idIdx < 0) fail('preset 的 config 里没有 id:（内置结构变了）')

  const childIndent = ' '.repeat(configIndent + 2)
  const rebuilt = [' '.repeat(rowIndent) + '- id: ' + PRESET_ID]
  for (let index = 1; index <= configIdx; index += 1) rebuilt.push(row[index])
  rebuilt.push(childIndent + 'id: ' + CONFIG_ID)
  rebuilt.push(childIndent + 'name: ' + yamlString(options.name))
  rebuilt.push(childIndent + 'description: ' + yamlString(options.description))
  for (let index = idIdx + 1; index <= pluginsIdx; index += 1) {
    let line = row[index]
    if (options.order !== undefined && /^ *order:/.test(line) && indentOf(line) === configIndent + 2) {
      line = childIndent + 'order: ' + options.order
    }
    rebuilt.push(line)
  }
  for (const line of kept) rebuilt.push(line)
  if (listEnd < row.length) {
    for (let index = listEnd; index < row.length; index += 1) rebuilt.push(row[index])
  }

  const trimmed = trimTrailingBlank(rebuilt)
  const snippetLines = options.form === 'override' ? dedentLines(trimmed, rowIndent) : ['- insert:'].concat(trimmed)
  const withoutTrailing = trimTrailingBlank(snippetLines)
  return {
    snippet: withoutTrailing.join(NL) + NL,
    rowLines: trimmed,
    rowIndent,
    plugins,
    removed,
  }
}

function trimTrailingBlank(lines) {
  const out = lines.slice()
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop()
  return out
}

function dedentLines(lines, width) {
  if (!width) return lines.slice()
  return lines.map((line) => {
    if (!line.trim()) return ''
    let cut = 0
    while (cut < width && line[cut] === ' ') cut += 1
    return line.slice(cut)
  })
}

/** 从一份 patch 里抠出 preset 行（不含前面的 - insert:），用于 --check 比对。 */
function extractPresetRow(text) {
  const lines = text.split(NL).map((line) => line.replace(/\r$/, ''))
  const start = lines.findIndex((line) => /^ *- id: preset-EE *$/.test(line))
  if (start < 0) return undefined
  const rowIndent = indentOf(lines[start])
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue
    if (indentOf(lines[index]) <= rowIndent) {
      end = index
      break
    }
  }
  return { rowIndent, lines: lines.slice(start, end) }
}

/** 从一个 preset 行里取顶层插件 id（group 内部的条目不算）。 */
function pluginIdsOfRow(rowLines) {
  if (rowLines.length === 0) return []
  const rowIndent = indentOf(rowLines[0])
  const configIdx = rowLines.findIndex(
    (line, index) => index > 0 && /^ *config: *$/.test(line) && indentOf(line) > rowIndent,
  )
  if (configIdx < 0) return []
  const configIndent = indentOf(rowLines[configIdx])
  const pluginsIdx = rowLines.findIndex(
    (line, index) => index > configIdx && /^ *plugins: *$/.test(line) && indentOf(line) === configIndent + 2,
  )
  if (pluginsIdx < 0) return []
  const entryIndent = indentOf(rowLines[pluginsIdx]) + 2
  const ids = []
  for (let index = pluginsIdx + 1; index < rowLines.length; index += 1) {
    const match = /^( *)- id: ([A-Za-z0-9_.-]+) *$/.exec(rowLines[index])
    if (match && match[1].length === entryIndent) ids.push(match[2])
  }
  return ids
}

function normalizeLines(lines) {
  const out = []
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (line.trim().startsWith('#')) continue
    out.push(line)
  }
  while (out.length > 0 && out[0].trim() === '') out.shift()
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop()
  return out
}

function diffLines(left, right) {
  const table = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0))
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] = left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const out = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      out.push('  ' + left[i])
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push('- ' + left[i])
      i += 1
    } else {
      out.push('+ ' + right[j])
      j += 1
    }
  }
  while (i < left.length) {
    out.push('- ' + left[i])
    i += 1
  }
  while (j < right.length) {
    out.push('+ ' + right[j])
    j += 1
  }
  return out
}

function looksLikePackageName(value) {
  if (value.length === 0 || value.includes(' ')) return false
  const segment = /^[a-z0-9][a-z0-9._-]*$/i
  const parts = value.split('/')
  if (value[0] === '@') {
    if (parts.length < 2) return false
    if (!/^@[a-z0-9][a-z0-9._-]*$/i.test(parts[0])) return false
    return parts.slice(1).every((part) => segment.test(part))
  }
  return parts.every((part) => segment.test(part))
}

/** 收 name: 行里真正的包名（跳过 cordis:group 这类伪插件）。 */
function collectPackageNames(rowLines) {
  const names = new Set()
  for (const line of rowLines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('name:')) continue
    const value = unquote(trimmed.slice('name:'.length))
    if (value.startsWith('cordis:')) continue
    if (looksLikePackageName(value)) names.add(value)
  }
  return [...names]
}

function splitPackageName(name) {
  const parts = name.split('/')
  if (name[0] === '@') return { pkg: parts[0] + '/' + parts[1], sub: parts.slice(2).join('/') }
  return { pkg: parts[0], sub: parts.slice(1).join('/') }
}

/** 按 package.json 解析，不靠目录名猜：目录在、name 不对也算缺。 */
function checkPackage(source, nodeModulesRel, name) {
  const { pkg, sub } = splitPackageName(name)
  const dir = nodeModulesRel + '/' + pkg
  if (!source.isDir(dir)) return 'node_modules 里没有 ' + pkg
  const text = source.readText(dir + '/package.json')
  if (!text) return pkg + '/package.json 读不出来'
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return pkg + '/package.json 不是合法 JSON'
  }
  if (parsed.name !== pkg) {
    return pkg + '/package.json 的 name 是 ' + parsed.name + '（与目录名不符）'
  }
  if (sub.length === 0) return undefined
  const key = './' + sub
  const exportsField = parsed.exports
  if (exportsField && typeof exportsField === 'object') {
    const keys = Object.keys(exportsField)
    const covered =
      keys.includes(key) || keys.some((entry) => entry.endsWith('/*') && key.startsWith(entry.slice(0, -1)))
    if (!covered) return pkg + ' 的 exports 里没有 "' + key + '" 子路径'
  }
  return undefined
}

function verifyPackages(source, nodeModulesRel, rowLines) {
  const names = collectPackageNames(rowLines)
  const problems = []
  for (const name of names) {
    const problem = checkPackage(source, nodeModulesRel, name)
    if (problem) problems.push(name + '：' + problem)
  }
  if (problems.length > 0) {
    fail('安装包里缺插件包（生成结果引用了不存在的包）：' + NL + '  - ' + problems.join(NL + '  - '))
  }
  return names
}

function parseArgs(argv) {
  const options = {
    json: false,
    check: false,
    verify: true,
    form: 'insert',
    omit: DEFAULT_OMIT.slice(),
    name: DEFAULT_NAME,
    description: DEFAULT_DESCRIPTION,
  }
  const take = (index, flag) => {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) fail('选项 ' + flag + ' 缺值')
    return value
  }
  const list = (value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--json') {
      options.json = true
    } else if (arg === '--check') {
      options.check = true
    } else if (arg === '--no-verify') {
      options.verify = false
    } else if (arg === '--source') {
      options.source = take(index, arg)
      index += 1
    } else if (arg === '--out') {
      options.out = take(index, arg)
      index += 1
    } else if (arg === '--file') {
      options.file = take(index, arg)
      index += 1
    } else if (arg === '--form') {
      options.form = take(index, arg)
      index += 1
      if (options.form !== 'insert' && options.form !== 'override') {
        fail('--form 只认 insert / override，实得 ' + options.form)
      }
    } else if (arg === '--name') {
      options.name = take(index, arg)
      index += 1
    } else if (arg === '--description') {
      options.description = take(index, arg)
      index += 1
    } else if (arg === '--order') {
      const raw = take(index, arg)
      index += 1
      options.order = Number(raw)
      if (!Number.isFinite(options.order)) fail('--order 要一个数字，实得 ' + raw)
    } else if (arg === '--omit') {
      options.omit = list(take(index, arg))
      index += 1
    } else if (arg === '--add-omit') {
      const extra = list(take(index, arg))
      index += 1
      options.omit = options.omit.concat(extra.filter((item) => options.omit.indexOf(item) < 0))
    } else {
      fail('不认识的参数：' + arg + '（--help 看用法）')
    }
  }
  return options
}

function runCheck(options, result) {
  const file = options.file ? path.resolve(options.file) : path.join(REPO_ROOT, 'cordis.patch.yml')
  if (!fs.existsSync(file)) fail('--check 的目标文件不存在：' + file)
  const current = extractPresetRow(fs.readFileSync(file, 'utf8'))
  const expected = normalizeLines(dedentLines(result.rowLines, result.rowIndent))
  const actual = current ? normalizeLines(dedentLines(current.lines, current.rowIndent)) : []
  const same =
    current !== undefined &&
    expected.length === actual.length &&
    expected.every((line, index) => line === actual[index])
  const diff = same ? [] : diffLines(actual, expected)
  // 插件清单的漂移单独列：新版新增的（生成才有）与已删/改名的（文件才有）。
  // 这两行是"未来友好"的观测口 —— 升级后插件名单变了，先看这里再看逐行 diff。
  const generatedIds = result.plugins.map((plugin) => plugin.id)
  const fileIds = current ? pluginIdsOfRow(current.lines) : []
  const added = generatedIds.filter((id) => fileIds.indexOf(id) < 0)
  const removed = fileIds.filter((id) => generatedIds.indexOf(id) < 0)
  if (options.json) {
    process.stdout.write(JSON.stringify({ ok: same, file, added, removed, diff }, null, 2) + NL)
    return same ? 0 : 1
  }
  if (same) {
    process.stdout.write(
      '✔ ' + file + ' 里的 EE 段与生成结果一致（' + actual.length + ' 行，' + generatedIds.length + ' 个插件）' + NL,
    )
    return 0
  }
  process.stdout.write('✗ ' + file + ' 里的 EE 段与生成结果不一致：' + NL)
  if (!current) process.stdout.write('  目标文件里没有 "- id: preset-EE"，还没装 EE？' + NL)
  process.stdout.write('  插件清单（生成 ' + generatedIds.length + ' 个 / 文件 ' + fileIds.length + ' 个）：' + NL)
  process.stdout.write(
    '    + 生成有、文件没有（刷新后会带上）：' + (added.length > 0 ? added.join(', ') : '（无）') + NL,
  )
  process.stdout.write(
    '    - 文件有、生成没有（刷新后会去掉）：' + (removed.length > 0 ? removed.join(', ') : '（无）') + NL,
  )
  for (const line of diff.slice(0, 80)) process.stdout.write('  ' + line + NL)
  if (diff.length > 80) process.stdout.write('  …（还有 ' + (diff.length - 80) + ' 行差异）' + NL)
  process.stdout.write('  修复：跑 scripts/Refresh-EE.ps1（会先备份到 ~/.dsh/dsh-recovery/）' + NL)
  return 1
}

function main(argv) {
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(HELP + NL)
    return 0
  }
  const opened = openSource(options.source, process.env)
  const source = opened.source
  try {
    const layout = findLayout(source, opened.hint)
    const result = transform(layout.text, options)
    const verified = options.verify ? verifyPackages(source, layout.nodeModulesRel, result.rowLines) : []
    const summary = {
      source: {
        kind: source.kind,
        label: source.label,
        preset: layout.presetRel,
        nodeModules: layout.nodeModulesRel,
      },
      preset: {
        id: PRESET_ID,
        configId: CONFIG_ID,
        name: options.name,
        description: options.description,
        form: options.form,
      },
      omitted: options.omit.slice(),
      removed: result.removed,
      plugins: result.plugins,
      verified,
      snippet: result.snippet,
    }
    if (options.check) return runCheck(options, result)
    if (options.out) {
      const outFile = path.resolve(options.out)
      fs.writeFileSync(outFile, result.snippet, 'utf8')
      if (!options.json) {
        process.stdout.write(
          '已写出 ' +
            outFile +
            '（' +
            String(result.plugins.length) +
            ' 个插件，省略 ' +
            String(result.removed.length) +
            ' 个）' +
            NL,
        )
      }
    }
    if (options.json) process.stdout.write(JSON.stringify(summary, null, 2) + NL)
    else if (!options.out) process.stdout.write(result.snippet)
    return 0
  } finally {
    source.close()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write('✗ ' + (error instanceof Error ? error.message : String(error)) + NL)
    process.exitCode = 2
  }
}
