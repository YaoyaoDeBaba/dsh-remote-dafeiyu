/**
 * codex-panel.test —— 面板 queue/工作流 C 文案 parity（2026-12-08，199，拍板 4/5/6）。
 *
 * 钉的是：置灰口径三处一字不差（codex/types ↔ groups/service ↔ 面板，防两份文案漂移）；
 * 面板有置灰叫停＋原因、⚡外部·递话徽标、工作流 C 引导、A2 降级备案文案（架构事实明标）、
 * 邀请载荷带 mode:'queue'、看账路由与 routes.ts 同值。源码级断言（面板是 client bundle，Node 测不到像素）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string): string => readFileSync(path.join(repoRoot, rel), 'utf8')
const panel = read('src/client/groups-panel.ts')
/** 徽标与跳过态的纯逻辑在 206 抽到了 ext-agents（面板只摆 DOM）；徽标文案判据跟着搬过去。 */
const ext = read('src/client/ext-agents.ts')
const types = read('src/codex/types.ts')
const gsvc = read('src/groups/service.ts')
const routes = read('src/groups/routes.ts')

const lockedOf = (src: string): string | undefined => /CODEX_QUEUE_LOCKED_TEXT = '([^']+)'/.exec(src)?.[1]

test('置灰口径三处 parity：codex/types = groups/service = 面板（一字不差，防漂移）', () => {
  const a = lockedOf(types)
  const b = lockedOf(gsvc)
  const c = lockedOf(panel)
  assert.ok(a !== undefined && b !== undefined && c !== undefined, '三处都要定义 CODEX_QUEUE_LOCKED_TEXT（夹具自检）')
  assert.equal(a, b, 'groups/service 与 codex/types 漂了')
  assert.equal(a, c, '面板与 codex/types 漂了')
  assert.equal(a, '桌面持有线程，外部不可控（queue 只递话模式）', '用户拍板的口径原文')
})

test('面板 queue 置灰：叫停菜单不可点＋标原因；live 分支叫停照旧可用（反向判据）', () => {
  assert.ok(panel.includes('叫停当前回合（Codex·不可用）'), 'queue 叫停要置灰')
  assert.ok(panel.includes('cursor:not-allowed'), '置灰样式')
  assert.ok(panel.includes("codexMemberView.codex?.mode === 'queue'"), '按 mode 分流')
  assert.ok(panel.includes('disabled.title = CODEX_QUEUE_LOCKED_TEXT'), '置灰标原因')
  assert.ok(panel.includes("'叫停当前回合（Codex）'"), 'live 分支叫停照旧（不许一刀切删掉）')
})

test('面板徽标与邀请引导：⚡外部·递话、工作流 C 默认新建、queue 只对已有线程开放', () => {
  assert.ok(ext.includes("isQueueMember(member) ? '·递话' : ''"), 'queue 成员徽标后缀（206 起在 ext-agents.badgeOf）')
  assert.ok(panel.includes('badgeOf(member)'), '面板徽标只从 badgeOf 出（防两份文案漂）')
  assert.ok(panel.includes('工作流 C'), '邀请文案引导工作流 C')
  assert.ok(panel.includes('＋ 新建线程'), '默认新建线程选项')
  assert.ok(panel.includes('codexQueueCheck.disabled = !existing'), 'queue 勾选只对已有线程开放')
  assert.ok(panel.includes("{ mode: 'queue' }"), '邀请载荷带 mode')
})

test('A2 降级备案文案在面板明标（桌面内嵌 stdio 接不进是架构事实）', () => {
  assert.ok(panel.includes('A2 降级备案'), '备案标题')
  assert.ok(panel.includes('stdio 子进程'), '架构事实')
  assert.ok(panel.includes('架构事实'), '明标不是实现缺陷')
  assert.ok(panel.includes('共享 ~/.codex'), '自起 app-server 共享态')
})

test('观测档位 parity（201）：面板路由 = routes.ts 路由；右键有"命令进群"开关；历史观测默认折叠', () => {
  const panelRoute = /CODEX_OBSERVE_ROUTE = '([^']+)'/.exec(panel)?.[1]
  const serverRoute = /GROUPS_CODEX_OBSERVE_ROUTE = '([^']+)'/.exec(routes)?.[1]
  assert.ok(panelRoute !== undefined && serverRoute !== undefined, '两边都要定义观测档位路由（夹具自检）')
  assert.equal(panelRoute, serverRoute, '面板与路由漂了')
  assert.ok(panel.includes('命令进群：'), '右键要有观测档位开关')
  assert.ok(panel.includes('level: next'), '开关载荷带 level')
  assert.ok(panel.includes('展开历史观测'), '历史命令大字报默认折叠，点开展开')
  assert.ok(panel.includes("codexObserve === 'item'"), '面板按群 meta 显示当前档位')
})

test('看账口 parity：面板路由 = routes.ts 路由；右键有看账菜单；路由 invite 透传 mode', () => {
  const panelRoute = /CODEX_ITEMS_ROUTE = '([^']+)'/.exec(panel)?.[1]
  const serverRoute = /GROUPS_CODEX_ITEMS_ROUTE = '([^']+)'/.exec(routes)?.[1]
  assert.ok(panelRoute !== undefined && serverRoute !== undefined, '两边都要定义看账路由（夹具自检）')
  assert.equal(panelRoute, serverRoute, '面板与路由漂了')
  assert.ok(panel.includes('看账（最近 items）'), '右键看账菜单')
  assert.ok(panel.includes('openCodexItems'), '看账弹层')
  assert.ok(routes.includes("body.mode === 'queue' || body.mode === 'live'"), 'invite 路由透传 mode')
})
