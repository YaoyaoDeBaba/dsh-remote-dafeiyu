import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * 群面板配色回归（2026-12-25 真机）：
 * 群面板曾直接使用宿主 --dsw-alias-* 令牌；DSH 默认主题的 brand/bg 是黑白灰单色，
 * 重启加载新版后整面板成了「黑白祭奠风」，与蓝白方案稿完全不符。
 * 这里钉死：群面板 CSS/内联样式不再吃宿主单色令牌，必须用自己的蓝白 palette（浅/深都蓝白）。
 */
const source = readFileSync(fileURLToPath(new URL('../../src/client/groups-panel.ts', import.meta.url)), 'utf8')

test('群面板主题与宿主 --dsw-alias-* 单色令牌解耦', () => {
  assert.equal((source.match(/var\(--dsw-alias-/g) ?? []).length, 0, '群面板里不应再引用 --dsw-alias-*（宿主默认主题这些值是黑白灰）')
})

test('群面板拥有自己的蓝白 palette（light-dark 跟随 DSH 浅/深色）', () => {
  assert.match(source, /--g-brand:\s*light-dark\(#4d6bfe,\s*#7b93ff\)/, '主色必须是方案稿蓝 #4d6bfe / 深色蓝 #7b93ff')
  assert.match(source, /--g-bg-2:\s*light-dark\(#f7f9fd,\s*#202535\)/, '侧栏/底栏必须是蓝白浅底 #f7f9fd')
  assert.match(source, /--g-bubble-agent:\s*light-dark\(#f1f4fb,\s*#232a3c\)/, 'Agent 气泡要回到蓝白浅灰蓝 #f1f4fb')
  assert.match(source, /--g-bubble-ext:\s*light-dark\(#f6f0ff,\s*#2b2342\)/, '外部 Agent 气泡要是淡紫 #f6f0ff')
  assert.match(source, /--g-avatar-a:\s*light-dark\(#dbe6ff,\s*#2f4178\)/, '头像底色要有 5 色浅色块')
})

test('关键按钮/标签/气泡使用群面板自己的蓝白令牌，不退回黑白', () => {
  assert.match(source, /\.g-send \{[^}]*background: var\(--g-brand, #4d6bfe\) !important; color: var\(--g-brand-contrast, #fff\) !important/, '发送按钮必须蓝底，不能是宿主单色')
  assert.match(source, /\.g-newgroup \{[^}]*background: var\(--g-brand, #4d6bfe\) !important/, '＋ 新建群按钮必须蓝底')
  assert.match(source, /\.g-gitem\.on \{[^}]*background: var\(--g-brand-soft/, '选中的群条目要有蓝色选中底')
  assert.match(source, /\.g-msg-row\.me \.g-bubble \{[^}]*background: var\(--g-brand, #4d6bfe\)/, '我的气泡必须是主色蓝')
  assert.match(source, /\.g-msg-row\.ext \.g-bubble \{[^}]*background: var\(--g-bubble-ext/, '外部 Agent 气泡必须是淡紫')
  assert.match(source, /background:var\(--g-bubble-ext,#f6f0ff\)/, '内联气泡样式不能写死旧宿主色')
})

test('三栏随窗口宽度收敛，布局对齐方案稿而不是硬挤窄中栏', () => {
  assert.match(source, /\.g-body \{[^}]*display: grid !important; grid-template-columns: clamp\(184px, 19vw, 224px\) minmax\(0, 1fr\) clamp\(206px, 21vw, 248px\) !important/, '三栏必须是真 grid：左 184~224 / 中弹性 / 右 206~248，窄窗口优先保中栏')
  assert.equal(/body\.style\.cssText\s*=\s*'[^']*display\s*:\s*flex/.test(source), false, 'body 内联不能再写 display:flex，否则会顶掉 .g-body 的 grid 列宽，右侧栏按内容撑开、主区被挤窄')
  assert.match(source, /\.g-avatar\.a2 \{ background: var\(--g-avatar-c/, '头像 5 色块要全部存在')
})
