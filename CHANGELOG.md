## 0.9.0-dafeiyu.250 —— 吸收关卡场景美术回改工具 scene-art-feedback（T-0184，2026-12-28）

- 来源：T-0184 关卡环境 2 期交付 `T0184-SceneArt-Core-v1.0.0.zip`（完整版 `T0184-SceneArt-v1.0.0.zip`，源目录 `E:/2-3本地服/_work/env-T0184-R5/工具升级-T0184`）。按交付建议只吸收 `scene-art-feedback/`（14 个文件）进内置 skill；完整版 `example/`（原帧、概念图、对照页、自测）留在交付包，不进默认插件安装。
- 吸收内容：`assets/skills/scene-art-feedback/` = SKILL.md + agents/openai.yaml + scripts（workflow / capture-r5 / maps / paving / probes）+ references（workflow / xyq / transfer）+ assets（brief / decision / evidence / review.html），与核心包逐字节一致；随 `installPackagedSkills` 自动铺到 `~/.dsh/skills/scene-art-feedback`。
- 关联：`mainline-scene-design/SKILL.md` 增加场景美术回改专项的配套引用；toolbox「游戏关卡场景制作」组同时管理 `mainline-scene-design` 与 `scene-art-feedback`（关闭该组两本技能一起做 shadow，测试同步更新）。
- 验证：核心包 `verify.mjs`：`scene-art-feedback 1.0.0 core 16 files verified / Core PASS`；完整包 `full 69 files verified / PASS`；用安装后的 skill 对完整包 `example/` 跑 `workflow.mjs plan`（6 jobs / dryRun）与 `check`（evidence-checked，选图 G/H/I）均成功；已手动铺开并确认 DSH skill 目录与 catalog 已出现 `scene-art-feedback`。全量 1516 tests / 1499 passed / 0 failed / 17 skipped。

## 0.9.0-dafeiyu.249 —— 取图超时排障/兜底 + EE 预设适配 DSH 0.4（2026-12-28）

- 手机取图（cmd.file_image）：
  - 排障：`status.json → diagnostics.imageFetch` 新增 requests / ok / failed / timeouts / repliesSent / repliesDropped + last{at,file,elapsedMs,ok,message,bytes,offset,next,replySent}；下次手机再报「主机没响应（超时）」，能直接分清是请求没到主机、主机读图慢/失败，还是回执没发出去。
  - 读图加 8 秒超时：文件在慢盘/网络盘上 stat/open 卡住时明确回执，不再让手机干等 20 秒。
  - 回执兜底：`transport.reply` 在本端 clientIds 暂时为空但会话还在时，仍经 relay 发一帧（includeNoClient），避免手机刚重连 / peer-joined 与首条命令竞态时回执被静默丢掉。
- EE 预设：DSH 0.4 的内置 ptc 清单已变（新增 progress-updates / tool-subagent-control / tool-subagent / tool-subagent-fork；移除 delegation）；用 Refresh-EE.ps1 重新生成仓库 `cordis.patch.yml` 与 profile 的 EE 段（22 个插件，仍省略 jobs/schedule/goal/document 5 族），并备份旧 profile patch 到 `~/.dsh/dsh-recovery/preset-20261228-201134-ee-backup.yml`。
- 测试：runtime.test.ts 的 cmd.file_image 用例补断言 diagnostics.imageFetch（requests/ok/failed/repliesSent/last）；全量 1515 tests / 1498 passed / 0 failed / 17 skipped。EE 预设 --check 恢复通过。

## 0.9.0-dafeiyu.248 —— 兼容 DSH 0.4 工作区 v3：新建会话 cwd 兜底改读 environments.mainDirectory（2026-12-28）

- 背景：DSH 0.4.0-rc.1 把 workspace 存储域升到 v3，移除了 `Workspace.path`；主目录改由 `workspace.defaultEnvironmentId` 指向的环境给出，要问 `workspaceRegistry.environments.mainDirectory(id)`。
- 修复：`carrier-services.ts` 的「手机新建会话第 4 档 cwd 兜底」原来直接读 `workspaceRegistry.list()[i].path`，在 0.4 下会拿空 → 回落到宿主默认目录/未分组。现在优先用 `defaultEnvironmentId` + `environments.mainDirectory`，没有/抛错时回落旧 `entry.path`，逐项跳过坏项；旧版 0.3 行为不变。
- 测试：`carrier-services.test.ts` 新增 2 条：v3 形状（无 path、有 defaultEnvironmentId → mainDirectory → create(cwd)+attachSession）与 mainDirectory 抛错时回落旧 path；carrier-services 115 条全过，全量 1515 tests / 1498 passed。
- 备注：本次只补兼容，不包含升级 DSH 0.4 本身；升级前请备份 `workspace.json` / `schedule.json`（v3 文件旧版无法读取）。

## 0.9.0-dafeiyu.247 —— 群面板支持左右侧栏 / 主区域列宽拉伸（2026-12-25）

- 需求：加入支持侧栏、主区域宽度的拉伸功能。
- 交互：群面板三栏之间新增两条可拖拽分隔线（左栏/主区、主区/右栏）：悬停变蓝并出现 grip 把手，按住左右拖即可调整侧栏与主区宽度；双击分隔线恢复该侧默认；触屏 pointer 事件同样支持。
- 宽度规则：左栏 168~360px、右栏 190~420px，中栏（主区）始终 `minmax(0,1fr)` 且至少 360px；面板窗口变窄时左右两栏按各自可让出的余量比例收缩，不挤没中栏。非聊天页右栏收起时切成两栏，左栏不被隐藏的右栏宽度拖累，且右栏偏好保留给切回聊天页。
- 持久化：左右列宽存 `localStorage['dafeiyu.groups.colWidths']`，双击恢复默认会清掉对应偏好；面板打开、切换 Tab、窗口缩放时重新应用（ResizeObserver）。
- 实现：新增纯函数模块 `src/client/groups-columns.ts`（默认/有效/拖拽列宽计算）+ 面板 DOM 拖拽接线；新增 `tests/groups-columns.test.ts` 6 条纯逻辑测试、`tests/groups-theme.test.ts` 增加列宽拉伸接线断言。
- 测试：全量 1513 tests / 1496 passed / 0 failed / 17 skipped。

## 0.9.0-dafeiyu.246 —— 修复群面板三栏退化成 flex：主区不再被挤窄、右栏不再被撑宽（2026-12-25）

- 真机现象：.245 之后主区域被挤成窄栏，右侧成员栏被拉宽成主区域。
- 根因：`groups-panel.ts` 里 `body.style.cssText = 'flex:1 1 auto;display:flex;min-height:0;'` 是内联样式，优先级压过 `.g-body { display:grid }`（即使 grid-template-columns 带 !important 也只在 grid 容器里生效）；三栏实际按 flex 子项内容宽度分配，主栏被挤窄、右栏被长成员名撑宽。.241 起其实就埋着这个冲突，.245 的 clamp 列宽没生效。
- 修复：`.g-body` 改为 `display: grid !important`；JS 内联移除 `display:flex`，只保留 `flex:1 1 auto;min-height:0`。三栏真正按 `clamp(184px,19vw,224px) / minmax(0,1fr) / clamp(206px,21vw,248px)` 分配。
- 测试：`tests/groups-theme.test.ts` 加回归断言：`.g-body` 必须带 `display: grid !important` 且 body 内联不能出现 display:flex；无头渲染 1006px 视口核对：左 191 / 中 602 / 右 211（旧行为下中栏被挤扁）。全量 1506 tests / 1489 passed。

## 0.9.0-dafeiyu.245 —— 群面板恢复蓝白主题 + 对齐方案稿布局（2026-12-25）

- 真机现象：DSH 重启加载 .243 后，群面板整体变成黑白灰「祭奠风」，与方案稿的蓝白配色相差很大，窄窗口下三栏也显得比预览更挤。
- 根因：GROUPS_CSS 和内联样式直接使用宿主 `--dsw-alias-*` 令牌；DSH 默认主题的 brand/bg 是黑白灰单色（预览稿里这些令牌被单独覆盖成了蓝白），真实宿主里一概失效。
- 修复：群面板（含右键菜单 .g-ctx）改用独立作用域的蓝白 palette（--g-brand #4d6bfe / 深色 #7b93ff、--g-bg-2 #f7f9fd、蓝白气泡/淡紫外部气泡/5 色浅色头像），用 `light-dark()` 跟随 DSH 当前浅/深色；CSS 与内联样式里不再引用任何 `var(--dsw-alias-*)`。
- 布局：三栏改为 `clamp(184px,19vw,224px) minmax(0,1fr) clamp(206px,21vw,248px)`，窄窗口优先保中栏宽度；消息主体 flex:1、滚动条/选中底/按钮配色对齐方案稿。
- 测试：新增 `tests/groups-theme.test.ts`（4 条）：无宿主单色令牌引用、palette 蓝白值与 light-dark 完整、发送按钮/选中态/气泡/头像用蓝白令牌、三栏 clamp 布局与 5 色头像块。另用宿主单色令牌 + 面板 CSS 做无头渲染核对：浅色下发送按钮 rgb(77,107,254)、侧栏 #f7f9fd、气泡 #f6f0ff，深色下按钮 rgb(123,147,255)、面板 #1a1e2b。

## 0.9.0-dafeiyu.244 —— 修复手机端发图被内核拒绝：commands.prompt 补 source（2026-12-25）

- 真机现象：同一张图片桌面端可发，手机端报「图片附件被内核拒绝：prompt rejected: Error: session event "agent/inbox/spliced" carries non-JSON-serializable data；识图兜底也没成：HTTP 429 token-plan quota exhausted」。
- 根因：`carrier-services.submitWithImages` 直接调内部 `sessionController.commands.prompt(request)` 时少传第二个参数 `source`；当前 DSH 内核的 `SessionCommandController.prompt(request, source)` 会把 undefined 写进 user 消息，`agent/inbox/spliced` 快照拒绝非 JSON 值。（公开入口 `sessionController.prompt(request, signal)` 会自动构造 source，所以桌面端正常；纯文本走 buildUserMessage 不走这条。）
- 修复：调用 `commands.prompt` 时补上与公开入口同形的纯 JSON `source = { kind:'user', rpcId: requestId }`；`requestId` 仍用于幂等去重。
- 识图 429 是独立兜底额度问题（token-plan 1 个月额度耗尽，重置 01-03 16:00 UTC），不是发图失败根因；修复后原图走正常附件通路，不再依赖识图兜底。
- 测试：`carrier-services.test.ts` 假内核改为同样拒绝缺 source 的 `commands.prompt` 并断言 `source === { kind:'user', rpcId: request.requestId }`；carrier-services 113 条全过，全量测试见下。

## 0.9.0-dafeiyu.243 —— 群成员上限 25 + 接通 KimiWork 外部成员（2026-12-25）

- 群成员上限从 20 扩到 **25**（`MAX_MEMBERS = 25`，建群/邀请/CLI 拉人共用）；右侧栏「群成员（当前人数/25）」显示在成员搜索框上方。
- 新增外部 Agent **KimiWork**（`codex.agent:'kimiwork'`，CLI transport）：
  - `src/kimiwork/` 适配器：走本机 Kimi Work 自带 Daimon CLI（`D:/KimiData/daimon-bundle/bin/kimi-daimon.cmd`）的非交互 prompt 模式；`--prompt-file` 保多行正文；首回合生成成员会话键、后续 `--continue` 续接；过滤 Daimon 带时间戳日志取纯文本回答；可用性探针走 `status --json`（读 `release.version`，不触发 turn/不烧额度）。
  - 与桌面端 Kimi Work 隔离：按成员会话键在 `~/.dsh/storages/kimiwork/daimon-share` 下派生独立 share/config（从桌面端 config 动态克隆凭据），避免抢桌面端 `runner.lock`/`state-root.lock`；支持 `KIMIWORK_DAIMON_BIN / NODE_BIN / BASE_CONFIG / SHARE_DIR` 覆盖路径。
  - 注册进 CLI_AGENT_IDS / EXTERNAL_AGENT_IDS / 名单标记 `〔外部kimiwork〕` / 观测标签 KimiWork / 群面板六 tab（Codex / MiniMax / Qoder / CodeBuddy / Grok / KimiWork）与 `group_invite_agent` 工具枚举、邀请/策略/叫停/名单/描述。
  - CLI runner 增强：探针支持 `probeArgv` / `versionOf` / execEnv；`resolveExecutable` 支持绝对路径；探针 stdout 保留头部 20KB（解决 status --json 30KB+ 被截断导致版本解析失败）；`CliInvocation.sessionKey` + `parseResult` context 把首回合生成的会话键写回成员记录。
- 真实握手已跑通（临时群 + 真实 Kimi Work 回合，隔离 share）：拉 KimiWork 成员入群首回合 completed 7.6s；本地发「请回复 OK」→ KimiWork 回 `OK`（4.1s）；本地回发 `OK` → KimiWork 再回 `OK`（4.1s）；随后清理临时群目录与 share。
- 测试：更新六 agent tab/枚举/上限 25 期望；新增 `tests/kimiwork.test.ts`（注册表/适配器元数据/隔离 config 派生/prompt-file 多行/generation sessionKey/--continue/日志解析/版本探针）；全量 1502 tests 通过。

## 0.9.0-dafeiyu.242 —— 群头像指令改为仅即梦 · 设头像按钮移到右栏 +加人 前（2026-12-25）

- 「设头像」指令重写：只使用即梦（`generate_image` 传 `channel:"jimeng"`），**不消耗小云雀额度**；**仅群主**生成 3~6 张群头像候选（128×128、≤12KB）并下载到本地、发候选和本地路径；通知全体成员挑选（**允许重复**选同一张），选定后用群面板「设置头像…」或 `group_set_avatar({ groupId, avatar, spentCredits: 0 })` 设置并回群报备。
- 「设头像」按钮从设置页移回右侧栏群成员标题行，排在右侧栏「＋ 加人」按钮前面；设置页头像说明文案同步更新为即梦/群主生成口径。
- 新增⑯回归测试断言按钮位置与 POST /groups/post 指令内容；群面板测试 10 条全过。

## 0.9.0-dafeiyu.241 —— 肥鱼拉群界面重做：三栏 + 四标签 + 成员卡片（2026-12-24）

- 群面板按确认的 HTML 方案稿重做（DSH 主题 token，悬浮可拖拽/缩放形态不变）：
  - 左栏：搜索、＋创建群、群头像首字、最后消息预览、时间、本地已读游标未读红点（`localStorage`：`dafeiyu.groups.seenAt` / `dafeiyu.groups.meta`）。
  - 群头部：群名 + ✎ 改名、人数/群主、`聊天 / 公告 / 成员 / 设置` 四标签、`＋ 加人`、`⋯` 更多菜单（刷新/重命名/复制群 ID/解散本群）。
  - 聊天：头像 + 昵称/角色/外部 Agent 徽标 + 时间气泡；**系统消息居中、灰色、无头像无昵称**（上方时间一行 + 灰色圆角底块正文）；保留历史观测折叠、摘要展开、首条未读分隔、目标 @ 胶囊；输入 `@` 直接触发成员候选并按 `@query` 过滤，选人只清光标前 `@query`；工具条图片仅留图标、无输入提示文字。
  - 右栏：群通知卡（编辑直达公告页）、群成员计数/搜索、DSH 会话/外部 Agent 分组；点击成员打开**成员卡片**（身份备注保存、@ 提及、外部 Agent 改策略/看账/中断、DSH 设群主/身份/头像、更多操作转右键菜单）。
  - 公告标签：全文查看与就地编辑（≤500 字、Ctrl/⌘+Enter 保存、失败保留原文）；成员标签：搜索、分组列表、加人/查看/策略/看账；设置标签：群名保存、成员头像通知、群主/群 ID、观测档位 turn/item、危险区解散本群（二次确认弹层）。
  - 原有创建群/加人覆盖层（DSH 会话 + Codex/MiniMax/Qoder/CodeBuddy/Grok 五类外部 Agent）、右键菜单、看账、策略、改名同步、头像上传等能力全部保留并接线到新布局。
- 测试：更新公告全文用例，新增⑫四标签/成员卡片、⑬系统消息、⑭@输入过滤、⑮未读游标回归；全量 1496 tests（1479 passed / 17 skipped / 0 failed）。client.cjs ~487KB，构建预算 430→500KB（纯 DOM/CSS 结构增长，react 探针仍在）。
- 实机 Chromium 冒烟：聊天/公告/成员/设置切换、成员卡片、公告编辑、输入 @ 过滤、未读清除均通过。

## 0.9.0-dafeiyu.240 —— 工具面板可视化 + 修复群面板关闭被顶栏拖动带吞点击（2026-12-24）

- 新增「本对话可用工具」面板（`src/toolbox/` + `src/client/toolbox-dock.ts`）：输入框下方 `工具 · n/6` 按钮，弹出 6 组卡片（骨骼动画含 OpenBone、序列帧、3D建模（Blender/Bob）、游戏关卡场景、识图、搜索/资料含网页版 AI）；按会话保存关闭清单（默认全开），通过 `agent.ctx.tools.restrict({ deny })` 隐藏已注册工具、技能同名影子、提示词告知与 `tools/result` 使用计数。
- 新增 `GET /api/dsh-remote-dafeiyu/toolbox/state` 与 `POST .../toolbox/toggle` 两条回环路由（`auth:'anonymous'` + 回环/Origin + 写路由 `x-drc-pair`），同步登记 route-auth / pill-isolation 计数测试。
- 修复群面板关闭按钮在 Windows 顶栏系统拖动带内点不动：`draggable.ts` 给所有悬浮面板加 `-webkit-app-region: no-drag`（Electron app-region 按几何生效，不看 z-index；面板拖到顶部时按钮点击被当成拖窗口）；`groups-panel.ts` 关闭按钮显式 `type="button"`、加大热区、统一 `hidePanel()` 清轮询与去重定时器，并支持 Esc 收起（输入框/二级弹层不抢）；右键菜单同样 no-drag。
- 新增 `tests/toolbox.test.ts`（目录/存储/路由/宿主遮罩/技能影子/提示词/usage/产物）与群面板关闭回归测试；全量 1492 tests 通过（1475 passed，17 skipped，0 failed）。

## 0.9.0-dafeiyu.238 —— 中转工具：应用/域名白名单分流 + 设置分栏 + 头像菜单开关（2026-12-23）

- 新增 `src/relay/` 域：本机 HTTP 代理（默认 `127.0.0.1:17891`，SOCKS5 上游 `127.0.0.1:17890` 经首尔服务器 SSH 隧道）；只有「工具开关开启 + 应用白名单命中 + 域名白名单命中」才走首尔中转，其余直连。
- 设置页「大肥鱼」新增「中转工具」分栏（`src/client/relay-tab.ts`，排在「燃烧吧肥鱼」之后）：工具开关、应用白名单、域名白名单、保存白名单，并显示本机代理/PAC/上游/系统代理状态。
- 系统 PAC 管理（`src/relay/system-proxy.ts`）：开启时保存原代理快照并把 `AutoConfigURL` 指向本机 `/proxy.pac`；关闭/停机时按快照恢复直连；PAC 只把域名白名单命中的域名送到本机代理。
- 新增三条回环路由（`status/config/toggle`，`auth:'anonymous'` + 回环/Origin + 写路由 `x-drc-pair`），同步登记 route-auth 与隔离测试。
- 头像插件（`dafeiyu-avatar` 0.4.7）：悬浮形象功能菜单新增「中转工具：开/关」开关，点击派发 `dafeiyu:action` id `relay`，主插件收到后切开关并广播状态。
- 判据：主仓全量测试（含新增 relay.test / relay-connect.test）与头像测试通过；系统 PAC 实测应用/恢复不改坏原配置。

## 0.9.0-dafeiyu.233 —— 规范/记忆收口：施工契约 skill 补「近期口径」（2026-12-18）

转生前盘点（12-15 → 12-18 这一轮工作）后的规范同步，纯文档：

- `assets/skills/dafeiyu-plugin-dev/SKILL.md` 末尾新增「近期口径（2026-12-18 更新；0.9.0-dafeiyu.225–232 实操）」：
  现行发版链（build → 全量测试带 `--test-force-exit` → tag/push → profile pin → pnpm install → COS publish.ps1 → 补 market/index.json → 让用户重启）；
  三兄弟发版链；flaky 两条与联动测试清单；设置页分栏/肥鱼搜索网页版/燃烧模式/扩展 builtin/vision 做梦 panel/selfloop（双顾问、2.5-decide 问用户、动态轮次、advisor 三档抽取、2.6/2.7 触发）口径。
- （另：commit 21e33ae 已把 market/index.json 缺的 0.9.0-dafeiyu.223–232 补齐。）

- 判据：文档改动；build 成功、主仓全量跑过（见发布时记录）。
## 0.9.0-dafeiyu.232 —— 扩展面板：旧骸「肥鱼自治（Selfloop）·未安装」换成内置「燃烧模式」

2026-12-17 用户反馈：设置页大肥鱼 → 扩展面板里还挂着旧的「肥鱼自治（Selfloop）」（显示未安装）；
闭环/自循环引擎早已并入大肥鱼插件本体（src/burn/，0.9.0-dafeiyu.225 起叫「燃烧模式」）。

- `src/extensions/registry.ts`：撤掉 `selfloop` 条目，换成 `burn`（label「燃烧模式」，builtin:true）；
  ExtensionSpec 增 `builtin` 字段（gitUrl/commit 变可选；dependencyOf 对 builtin 抛中文错）。
- `src/extensions/service.ts`：builtin 条目的状态恒为 installed:true / enabled:true / builtin:true（不查 profile、不进兼容判级）；
  planAction 对 builtin 的动作一律回「已内置在大肥鱼插件里：不用安装/启用/禁用/卸载」，不改文件不跑 pnpm。
- `src/client/extensions-panel.ts`：builtin 行显示「已启用（内置）」、无任何按钮（rowStateOf→enabled、buttonsOf→[]）。
- `src/compat/index.ts`：COMPAT 表撤掉 dsh-selfloop（肥鱼自治）旧包条目。
- 判据：扩展测试 30/30（新增内置燃烧模式判据 + 面板 builtin 判据）；真机 profile：burn → installed/enabled/builtin=true，selfloop 已不在白名单。
## 0.9.0-dafeiyu.231 —— 多会话并发燃烧：悬浮窗按会话取自己的 run，不再时有时无

2026-12-17 用户反馈：两个会话同时跑燃烧模式时悬浮进度窗时有时无。

‐ 根因：selfloop 的 active-run.json 是**单指针**，A/B 两会话每次 step/done 都会覆盖它；悬浮窗轮询时看到别的会话 sessionId 就隐藏。
- selfloop `harness/pipeline.mjs`：写指针时除老单指针外，再按会话各写一份 `dsh-selfloop/active-runs/<sessionId>.json`（各写各的，互不覆盖）。
- 主仓 `src/burn/routes.ts`：`/burn/status?sessionId=` 优先读本会话那份按会话指针；没才退老单指针（仅当属于本会话或老数据没带 sessionId）；不带 sessionId 仍读最新单指针给设置页卡片。
- 主仓 `src/client/burn-dock.ts`：悬浮窗轮询带 `?sessionId=<本会话>`。
- 判据：新增 `tests/burn-multisession.test.ts`（A/B 各拿自己的 run、老单指针兜底、别的会话指针不串台）。
## 0.9.0-dafeiyu.230 —— 燃烧模式提示词跟上 selfloop 新规矩（判据不达标→问用户是否下一轮）

2026-12-17 selfloop 24f9948：2.5-decide 判据不达标必须停下问用户是否进入下一轮，轮次不再受 maxRounds 封顶；
next-round.question-rN.json / next-round.answers-rN.json 走「等用户」机制。

- `src/burn/prompt.ts`：exit 11 的说明改成「把要用户回答/要填的东西原样告诉用户，停下来等」（含 2.5-decide 下一轮确认的作答方式）；
  硬约束里补 2.5-decide 的新规矩（达标 direct stop；不达标必须问用户、不许自己决定续/停、不再看预算上限）；
  `1.3e-advisor` 描述改为双顾问（豆包 + Gemini 并行）。
## 0.9.0-dafeiyu.229 —— 燃烧冲程悬浮窗（+设置页栏）显示完整流程节点，不再只显示调查 5 段

2026-12-17 用户反馈：悬浮窗只列调查阶段。

- 新增 `src/client/burn-nodes.ts`（悬浮窗 burn-dock 与设置页 burn-tab 共用一份节点分组/展示名表）：
  准备（量参考/初译）→ 调查（①现实 ②领域 ③前沿 ④环境 ⑤顾问）→ 定稿（吸收/转译2/确认/定稿）→
  执行（计划/拆分/执行/合并/自检/评审/用户验收/闭环/补调研/下一轮）→ 收尾（总结/交付）；
  `-rN` 多轮归并取最新一轮并标 `·rN`，`-gate` 虚拟闸不显示，条件节点只在出现时显示，未登记的非 gate 节点落「其他」行兜底。
- 状态口径不变：✅ done / ✕ failed / ↻ retrying / ● 当前 / ○ 待跑 / — 跳过或缺失（skipped 灰显）。
- 悬浮窗宽度 264 → 316px，每阶段一行（左侧灰色分组名）；设置页「燃烧吧肥鱼」栏同步成同一套分组。
- 判据：真实 status-json（sl-blizzard 36 节点）解析为 5 组 19 个非 gate 节点；主仓 1468 项（见下）。
## 0.9.0-dafeiyu.228 —— 网页版（白嫖豆包 / Gemini）从「肥鱼识图」迁到「肥鱼搜索」

2026-12-17 用户拍板：肥鱼识图已有外挂模型，DeepSeek 自己也有看图能力，继续用白嫖豆包识图不方便。

- 网页版（免 key）整块迁入联网搜索域：`src/websearch/web/`（driver/sites/index/image，从 dafeiyu-vision 0.18.0 搬来）；
  3 条新路由：`/api/dsh-remote-dafeiyu/websearch/web/{status,login,ask}`；
  3 个工具：`web_ai_status` / `web_ai_login` / `web_image_gen`（原 vision_web_status / vision_web_login / web_image_gen）；
  设置页「肥鱼搜索」栏新增「网页版（免 key）」登录卡（豆包 / Gemini 登录态 + 登录/刷新）。
- 登录态沿用同一份本机 profile（`<dshHome>/storages/dsh-remote-dafeiyu/webvision/<site>`），已登过的不用重登。
- 工具指南与内置 skill 同步：`dafeiyu-websearch/SKILL.md` 新增网页版一节；`dafeiyu-vision/SKILL.md` / `troubleshooting.md` / 兜底文本去掉网页版；
  `web_search_fy(engine=doubao)` 与 `web_ai_*` 的提示指向「肥鱼搜索」栏。
- selfloop 顾问段的 `/vision/web/ask` 与端口探针的 `/vision/web/status` 一并改到 `/websearch/web/*`。
- 判据：主仓 1468 项（受影响 69 项单跑全过）；vision 139/139（删了网页版专测 2 个 + 相关断言）。
## 0.9.0-dafeiyu.227 —— 全站分栏 / 悬浮菜单统一「肥鱼」命名；撤掉「肥鱼写需求」分栏

2026-12-17 用户拍板。

- 设置页分栏改名：远程控制→**肥鱼远控**、人设→**肥鱼人设**、Agent 团队→**肥鱼派活**、群→**肥鱼拉群**、搜索→**肥鱼搜索**；
  「肥鱼写需求」分栏撤掉（工具早前已要求卸掉——`src/request/` 模块保留但没有任何 UI 入口，模型工具表里也早已不注册）；
  「燃烧吧肥鱼」「肥鱼识图」「序列帧」保持。
- 住客分栏（各自包内改）：形象→**肥鱼Avatar**（dafeiyu-avatar 0.4.6）；鲸鱼做梦→**肥鱼做梦**（dafeiyu-vision 0.17.3，含 skill / guidance / 面板标题）。
- 形象悬浮菜单改名：派活助手→**肥鱼派活**、鲸鱼做梦→**肥鱼做梦**（dafeiyu-avatar）。
- 判据：主仓 1468 项；vision 170/170；avatar 35/35。
## 0.9.0-dafeiyu.226 —— 悬浮窗标题改「燃烧冲程」+ 进度条改黄→橙→红渐变

- 右下角进度悬浮窗标题「selfloop 进度」→「燃烧冲程」；设置页「燃烧吧肥鱼」栏内卡片同步改名「当前燃烧冲程」。
- 进度条 `.dafeiyu-burn-prog-fill` 渐变从蓝（#3a7bd5→#5fb3f5）改为黄→橙→红（#ffd54f→#ff9d00→#ff4d2d）。
## 0.9.0-dafeiyu.225 —— 燃烧模式并入（原独立插件 dsh-closed-loop）+ 设置页「燃烧吧肥鱼」

2026-12-16 用户拍板：selfloop 已验证有实质收益，并入大肥鱼插件。

- **燃烧模式**（`src/burn/`，宿主）＋ `src/client/burn-dock.ts`（客户端）：
  聊天框下方那颗开关从「闭环模式」改名「燃烧模式」，开启态加燃烧特效（橙红渐变 + 闪烁光晕 + 圆点跳动，CSS 动画）；
  开关状态按会话隔离（`~/.dsh/storages/dsh-closed-loop/state.json`，沿用旧路径，已开着的会话不掉）；
  开启后向该会话的系统提示词注入「先跑 selfloop 流水线」的指令（段名 `dafeiyu:burn`，order 10250）；
  右下角 selfloop 进度悬浮窗按会话过滤：run 属于哪个会话只在哪个会话显示（老指针无 sessionId 时退回「本会话开着燃烧模式才显示」）。
  4 条回环路由：`/api/dsh-remote-dafeiyu/burn/{state,toggle,status,runs}`。
- **设置页分栏「燃烧吧肥鱼」**（`src/client/burn-tab.ts`）：紧跟「肥鱼写需求」之后——
  展示当前 selfloop 进度（当前节点 / 总数完成数 / 五段状态 / 失败与重试数）与最近 8 条 run 的摘要，3 秒轮询。
- 人设小条上的「全局 / 会话」两档收进设置页的样式收起规则随本域一起搬进来（原来住在 dsh-closed-loop 的样式里）。
- 原独立插件 `dsh-closed-loop` 不再需要（从 profile 依赖与 bundles 移除）；selfloop 引擎仍在 `D:\work\dsh-selfloop`（`DSH_SELFLOOP_HOME` 可覆盖）。
- 客户端体积上限 400KB → 430KB（本次 +18KB：开关 + 悬浮窗 + 设置栏）。

判据：主仓测试 1468 项 1451 过 / 0 失败 / 17 跳过；route-auth 路由清单 +4（total 58 注册），pill-isolation 计数同步更新。
## 0.9.0-dafeiyu.196 —— 把 profile 上的全部热修移植回源码：人设面板 v2 + 记忆库 v2

2026-12-07 用户批准的面板改造与记忆 v2 立项，此前只热修在 profile 已安装 bundle 上
（插件一升级就会被覆盖）。本版把四段热修**逐段 diff 提取语义**移植回 src，并补判据、
走完整发版。移植清单（基线 = 发版线 8eef1c73 的 dist/bundle，目标 = profile 已安装 bundle）：

- **R0 面板重排**（src/persona/client-factory.js）：标题「人设 · v2」、pills 状态条、概览四格、
  两列卡片（头像 + 正文/记忆/绑定工作区三行指标 + 进度条）、工作区/高级/导入三折叠、
  body 按标题分组组装器 + try/catch 兜底（失败退回原 body，不白屏）。
- **R1 记忆可见**（src/persona/host.ts + client-factory.js）：personaMemoryPath/personaMemorySummary、
  status 的 catalog.map 接 memory 字段；记忆库 details open + summary「N 本 · XX KB」+ 第 6 列注入；
  组装器 __i<2 + key=membox 分桶 + cards 后 push；workspacePath maxWidth / select minWidth。
- **R2 对齐预览**（client-factory.js）：list gap 10、row 平面化、avatar 34 圆、barFill 写死色、
  badgeActive 金、summary ▶、工作区 select 全部人设 +「不绑定」（""→null 语义不变，选项键沿用
  opt-follow）、卡片 current 金边 / off opacity .62（Object.assign 副本，不污染共享 row）。
- **R3 记忆 v2**（src/memory/service.ts + start.ts，契约 design/memory-v2-contract-20261207.md）：
  MAX_ENTRIES=500、DEFAULT_MEMORY_BUDGET=2000；目录法 memory/<wsKey>/<persona>.json +
  memEnsureLayout 幂等迁移（备份 _backup-20261207 + 条数/逐条 text 校验，校验不过不删源）；
  跨目录合并 list/textFor/summary/remove/update/counts；add 近重复≥0.85→update（mergedFrom
  留原文快照）否则 push，合并总数超 500 才淘汰；record_memory 接 execute(args,exec) 以
  cwdOf(exec) 打 workspace 标；read_memory 加 workspace 过滤（原始 cwd / wsKey 两档）；
  新工具 merge_memory / audit_memory（只列候选不裁决）；personaMemorySummary 加
  cap/budget/workspaces/mergedCount，path 用 " ; " 连接；前端分母 cap||500、注入表头
  budget||2000、capped 新文案「已达上限：写入先合并近重复」、path 子行「N 个工作区目录」。
- **12-03 隐藏需求工具补丁**（src/request/start.ts，基线 diff 里发现的第五段热修）：
  draft_requirement / request_guide 不再注册进模型工具表（buildRequestTools 与内部投递链路不变）。

判据：单测 1179 项全绿（1162 pass / 0 fail / 17 skipped）。新增 tests/memory-v2.test.ts 16 条
（迁移幂等/守恒/反向校验、近重复合并不 push、501 跨目录淘汰、merge/audit 语义、跨目录
update/remove、wsKey 防碰撞、counts 去重、2000 预算、exec.cwd 打标与 workspace 过滤、summary 字段）；
tests/client-bundle.test.ts 追加 5 条面板 v2 钉桩。旧断言按批准的新设计更新 3 处：
counts 空库 {}（v2 只数存在条目）、上限用例 100→500/501 口径、read 空结果文案「没有包含」→「没有匹配」。
语义对齐验证：两 bundle 按 esbuild 模块切片归一化对拍（229 模块，残差全部为碰撞后缀/数字格式/
import 提升等无害差异），client 字符串多重集完全一致。

共享文件：仅 package.json 版本号；src/index.ts、src/ports/index.ts 未动。

market 历史时间戳单位归一（ms→s，发版后补）：189/190 的 publishTimestamp 误写为 13 位毫秒
（1796105156971 / 1796106716370），归一为秒（1796105156 / 1796106716）；191–195 本就没有
market 条目（索引从 190 直接跳 196）。归一后全部 201 条单调，market-index.test 的单调断言绿。
196 条目本身一直是正确的 10 位秒（1796634263），未动；判据未改。

已知小问题（备案不修）：重启后极早期调用 memory 工具时，resolvePersonaId 软探测可能因
provider 未就绪暂回 default，随后自愈；显式 persona 参数不受影响。

## 0.9.0-dafeiyu.195 —— selfloop 装回来（资产先恢复，引擎另议）

189 以「闭环引擎被证伪」为由，把 selfloop 从扩展白名单（`src/extensions/registry.ts`）与
宿主兼容表（`src/compat/index.ts`）里摘掉，desktop profile 的依赖与 bundles 同步移除。
195 把这三处原样恢复（包本体一直没删，`dsh-selfloop@0.54.1` 还在 profile 的 node_modules 里）。

- 白名单回到四条：形象 / 肥鱼自治 / 识图·小云雀 / 序列帧；
- 兼容表回到五个包（`dsh-selfloop` 标 `testedHost: 0.2.2-rc.3`，与其余四包同口径）；
- profile：`dependencies` 加回 git 依赖（`dafeiyu-harness-plugin#ae16fde`），`bundles` 加回 `dsh-selfloop`。

下架理由没有消失，只是换了落点：同一天定位到真正的问题是**验收判据靠模型自述**——
「我修好了」没有可反驳的证据，循环必然收敛到假完成。要让它有意义，得把判据换成外部 oracle
（构建/单测/差值/帧率），这一步不在本版范围内。本版只保证：资产装得回来、看得见、能启用/禁用。

判据：单测 1158 项全绿（1141 pass / 0 fail / 17 skipped）；`pnpm build` 产出 index.js 1959 KB。
## 0.9.0-dafeiyu.194 —— 设置页「执行者=子代理」真的会派；对话框入口不再投错会话

### 1. 执行者=子代理：从「只在 plan 里回显」变成真派

以前 `budgetPlan.executor` 只是一句提示，写书还是本会话自己干。现在 `mode=compose` 不交
`sections` 且设置页选了子代理时，工具真的派一个：

- 端口 `spawnSubagent` 由 `start.ts` 接到宿主 `ctx.subagents.startActivation({provider,prompt,parent,signal,delivery:'parent'})`
  （取证 `@deepseek-ai/dsh-tool-subagent/lib/index.js:469`）；
- 逐项软探测：没有 `subagents` 服务 / 没有注册 provider / 拿不到调用方 agent —— 一律返回
  `status:'needs_delegation'` + **能照做的下一步**（自己用 subagent 工具派，或直接交 sections），绝不抛；
- 派成功返回 `status:'delegated'` + 子代理名；任务书里写死：原话原样、调研引用原样、写完回调
  `draft_requirement mode=compose` 落盘、只回一行路径。

### 2. 对话框「变成需求书」不再投错会话

多会话同时在线时，槽位 props 不一定带 `sessionId`，服务端只能猜，于是报「有 N 个在线会话，
没法确定投给哪一个」。现在 `mountRequestDock` 收第三个参数 `resolveSession`（main.ts 传
`resolveCurrentSession(ctx)`，那套三条兜底：uiSession → sessions.list → 地址栏），槽位没给就用它。

### 3. 文档：needs_input 有优先级

想测「段闸 / blocked(terms)」必须先给 `answers`（success/frozen），否则永远停在缺料那一层，
返回长得像旧版——Harness 8 复测时因此误判成「进程没重启」。工具描述与 skill 都写死了这句。

### 判据

- 新增 2 条：`执行者=子代理` 真派（断言 spawned 任务书含 draft_requirement 与原话）、派不出去给
  `needs_delegation` + fallback 而不是抛错。
- 单测 1158 项全绿（1141 pass / 0 fail / 17 skipped）。
- 193 的 4 条复测由 Harness 8 全过（回执在 workspace）。
## 0.9.0-dafeiyu.193 —— 肥鱼写需求补完：检索交回 agent，工具只验证据结构

192 之后继续修 2026-12-01 缺陷报告里没做完的「方案 A」，另加 e2e 跑出来的两个真 bug。

### 新增：`research` 参数（推荐路径）

```jsonc
[{ "stage": "reality",
   "findings": [{ "claim": "…", "evidence": "L1_BattleLevel.ts:120 或 https://…", "action": "因此改做…" }],
   "sources": ["…", "…", "…"],
   "corrects": [] }]
```

给了它就不跑服务端检索，只验结构（`src/request/research.ts`）。硬规矩照 selfloop `validateResearch`：

- `findings` ≥3 条，且每条 **claim / evidence / action 三样都非空**（空 evidence = 没调查过）；
- `sources` ≥3 条且 ≥1 条一手：arXiv / 官方文档 / GitHub / 源码 / `文件:行`
  （掘金 CSDN 知乎可以凑数，但不算一手）；
- `corrects` 必须存在且是数组，没有修正就显式 `[]`。

不过闸返回 `status:"blocked"` + 逐条违规，不返回 plan。

### 修复 1：refs 必须是真东西

本地路径写错/不存在 → `status:"rejected"` + `参考物不存在：…`。
以前只把它写进文档头，等于让模型照着不存在的参考物写第一句。

### 修复 2：compose 的「调研来源」永远是空的

compose 里原来是 `collectCitations([])`——四段调研白跑，文末「附：调研来源」永远不出现。
现在 plan 把 citations + 段闸留档（同 cwd + 同需求原文，6 小时内有效），compose 取回来写进
文末的「附：调研来源」与「调研记录」。e2e 实测：`调研记录：2/2 段达标` + 5 条来源入文。

### 修复 3（e2e 跑出来的）：显式 queries 被第一段吃光

`seen` 是跨段去重的，agent 传 2 条词后 reality 用完就记进 seen，domain / frontier 拿到空数组
→ 一条来源都没有 → 整份 plan 直接 blocked。实测就是这样炸的。改成**段内去重**，`seen` 只记账。

### 判据

- 新增 `tests/request-research.test.ts`（7 条）：一手证据判定、缺 evidence/action、缺 corrects、
  findings/sources 不足、空 research 不算过闸。
- `tests/request.test.ts` 补 4 条：research 不合格 → blocked 且不触发检索、research 合格 → plan、
  refs 不存在 → rejected、compose 用回 plan 的引用（文末不再空）。
- 单测 1156 项全绿（1139 pass / 0 fail / 17 skipped）。
- e2e（真实联网检索）三条路径都走通：自动检索 → blocked（三家中文源无一手来源，闸是对的）；
  research → plan 2/2 段达标；compose → 1179 字需求书落盘，文末带来源与段闸记录。

### skill

`assets/skills/dafeiyu-request/SKILL.md` 补了 `queries` / `research` 两个参数、`blocked` 这一态、
以及「工具替你拼 query 一定拼错」的实测教训。

## 0.9.0-dafeiyu.192 —— 时间差段下线（缓存命中率 99% → 8% 的元凶）

**现象**：走公司网关（haituo）时单步命中率要么 99%、要么 8~19%，没有中间态；
同一客户端走官方直连（deepseek-account）稳定 97%+。7 天全量：haituo 36,119 次请求里
28.0% 掉到 <10%，其中 **99% 前面既没有压缩也没有上下文变化**。

**根因**：时间差段 `dafeiyu:clock` 挂在**系统提示最末**（order 10350），内容含分钟级时间戳。
系统提示是请求的整段前缀——末行改一个字，严格前缀缓存（网关那种）就把后面全部作废，
只剩改动点之前那一截（实测固定 14,080 token）。官方直连用块级匹配、能续上，所以同一条
时间行在那边只掉 2%。

**实测**（直接打网关，绕开 DSH）：
```
第1次 时间12:44      prompt=25059  cached=    0    0.0%
第2次 同时间不变      prompt=25059  cached=24832  99.1%
第3次 时间改成12:48   prompt=25055  cached=15872  63.3%   ← 只改了最后一行
```

**处置**：整段下线，不改成"用户消息注入"——内核 `@deepseek-ai/dsh-time-context` 已经在做这件事
（`agent/pre-step` 追加一条 user 消息，带时间戳与距上次对话间隔，10 分钟才刷新一次），
再用插件注入一份就是两条时间信息打架。

- 删 `CLOCK_SECTION` / `CLOCK_ORDER` / `CLOCK_TOUCH_GAP_MS` / `CLOCK_WRITE_THROTTLE_MS` /
  `humanGap` / `formatClock`；storage 里的 `clock` 键读盘时忽略，下次写盘自然消失。
- 状态接口 `clock` 字段保留为 `null`（老界面读到 null 直接不渲染），`totalInjectionChars` 不再含它。
- `action: "set-clock"` 保留但明确拒绝并说明原因，老界面点下去不会静默失败。
- 客户端设置页删掉「时间差段」整块（中英文案一并删）；段落顺序注释改成 人设 → 后缀 → 记忆。
- 判据：`bundle-smoke` 新增「`dafeiyu:clock` 必须不存在」——挂回来就是缓存二值化，没人会立刻发现。

**验证**：本机同会话，下线后 8/8 步 99.7~99.9%（含跨轮首帧 99.9%）；下线前同会话 20 步里 12 步 <20%。

单测 1145 项全绿（1128 pass / 0 fail / 17 skipped）。

## 0.9.0-dafeiyu.59 —— 网格容量：不许静默丢帧

评审文档 §8「工程加固清单」最后一条（帧数/网格不匹配）：

- `sprite_export` 不传 `cols/rows` 时**按帧数自动推网格**：48 帧沿用既有的 8×6（形象素材那套约定，
  正好 48 格）；其它帧数按 `ceil(sqrt(n))` 推（30 帧 → 6×5）。
- **塞不下直接报错**：60 帧硬塞 8×6 会静默丢掉 12 帧——这是最坏的一种"成功"，现在抛
  「网格塞不下：60 帧要放进 8×6=48 格…请把 cols/rows 调大，或不传让工具按帧数自动推」。
- 空格过半给 warning（不拦），提示"末尾会留大片空格"。

回归：9 段真实素材批量仍然全绿（53.6s / 并发 3），单条全流程 35 项断言全绿；单测 867 项。

## 0.9.0-dafeiyu.58 —— 序列帧工具 v2：按评审文档四批全量落地

依据 `docs/sprite-tool-agentize-20261111.md`（18 条痛点 P1~P18、迭代项 A1~A7 / B1~B9 / C1~C3）。
结论跟评审一致：**算法不动，补的是"接口、尺子、说明书"。**

### A 接口层
- **A1 参数白名单**（P1）：工具层补 `mode` / `feather` / `cleanup` / `advIntensity` / `advFeather`。
  以前传高级档参数会被白名单吞掉、静默走 classic——这是本轮返工的直接起因。
- **A2 失败要响 + 参数回显**（P2/P17）：`export` 前断言「抠图缓存非空」、导出后断言「alpha 不是全 255」，
  两条都**直接报错并给出下一步**；返回统一带 `appliedParams` / `ignored` / `keyedCount`；
  `cleanup` 回显 `pad` / `alphaThreshold` / `unionFrames`；`keyApply` 多给 `worst`。
- **A3 输出归调用方**（P5）：`outDir` / `fileName` / `metaName` / `dirPerAction` / `overwrite`，默认
  `<name>_<cols>x<rows>.<format>` + `<同名>.meta.json`。
- **A4 批量**（P11）：`sprite_batch`，单条失败不影响其他条；**A5 并发**：`concurrency>1` 时按
  "一个 worker 一个浏览器实例"真隔离（上限 4）。
- **A6 webp**（P10）：页面里 `canvas.toBlob('image/webp')` 真编码，实测体积是 png 的 **19%~21%**。
- **A7 一条龙**（P11）：`sprite_auto`，返回 `stages` 逐句说明每一步。
- **性能**（P13）：视频不再 base64 过 CDP，改**本地 http 直传**（页面 `fetch` → `File`）。
  实测 48 帧素材 prepare 从 20~40s 降到 ~4s。

### B 尺子层
- **B1 `sprite_measure`**（P4/P17）：`alphaBBox` / `contentHeight` / `perFrameSpread` / `landmarks`（含
  `scan-vertical`）/ `bboxAreaRatio`；**默认量抠图结果**（`source:'keyed'`），原帧整幅不透明这件事
  以前让"量高"直接量成了整幅。
- **B2 `sprite_scale_to`**（P6）：按 `charHeightPx` + `span`（两个基准行）反推，不再是"bbox 高"。
- **B3 锚点**（P7）：`sprite_get_anchor` / `sprite_set_anchor`（像素 + `convention`），闭环可读回；
  meta 写 `anchorConvention`。**像素空间是"最终格子"**（裁剪+缩放后），工具描述里写明了。
- **B4 核对图**（P15）：`measure` 默认输出 overlay（bbox 四边 + landmark 十字 + 文字标注），落 `_debug/`。
- **B5 裁剪策略**（P4/P18）：`trim.mode: union`（全帧并集）/ `first-frame`（首帧+pad）；pad 回显。
- **B6 最差帧**（P8）：`keyApply` / `export` 的 `stats.worst`，采样走只读通道 `keyedDataURL`
  （不能用 `keyPreview` 采样——它会清空缓存）。
- **B7 水印识别**（P9）：`detectWatermark`（原帧 + 局部背景 + 连通块 + 主体重叠过滤），
  `cleanup({maskAuto:true})` 直接复用；实测命中左上角「AI生成」胶囊 `{24,24,91,40}` confidence 0.85。
- **B8 自动采色**（P3）：`sprite_probe_color`，四边带中位色 + spread；四边全不透明时走颜色聚类回退
  （实测 `#94C86B`，spread 0.047，与手工取色最大通道差 5）。
- **B9 `sprite_autotune`**（P16）：自动采色 + 按指标迭代；默认目标对齐文档（`minSubjectCoverage` 0.6——
  人物是镂空形状，拿 0.98 当目标会把"已经完美"判成未达标）。

### C 文档层
- **C1**：工具描述全部重写（各自解释语义与坑）；新增 `sprite_guide()` 返回整篇指南
  （六步原语 / 参数语义表 / 症状速查 / 锚点口径 / 交付约定）；系统提示段同步；
  `assets/sprite/README.md` 补 v2 函数表与坑 9~15。
- **C2/C3**：参数"哪一档生效"表、症状→原因→处理表都在指南里。

### 实测（本机，9 段真实素材 `C:\Users\htsd\Downloads\肥鱼Test\肥鱼修正`）
- 全流程 e2e：**35 项断言全绿**（`scripts/e2e-sprite-full.mjs`）；
- 9 段批量（并发 2）：**78.7 秒全绿**，每段 ≈8.7s（评审基线是 4~5 分钟/段）；
  每段净高都命中 300px（偏差 ≤2px），webp 通过；
- 页面异常计数 0。

### 兼容
现有 5 个工具签名不变（只加可选参数）；meta 只加字段不改字段；老页面（无 v2 桥接）会退回 base64 通道
并在返回里标 `transport:'base64'`。

## 0.9.0-dafeiyu.57 —— 同步上游那一轮修复

上游（2026-11-11 18:50）把 `markDirty` / `esc` 两个坑修了，这里把打完补丁的工具页重新生成一遍：

- `markDirty(reason)` / `clearDirty()` + `#anchorDirtyHint`（卡片上「● 未保存」）现在是真的了；
  补丁脚本带着的兜底守卫**自动跳过**（日志打「源文件已自带 markDirty()，跳过上游兜底」），
  对老版本工具仍然有用；
- 上游把 `renderKeyResult` 错误分支里不存在的 `esc(...)` 换成 `escapeHtml(...)`——抠图失败时
  用户能看到报错，而不是白屏；
- 桥接的 `setAnchor` 现在会顺手 `markDirty('代理设锚点')`，人能在卡片上看到"代理刚改了锚点"；
- 新增验证环节（写进 `assets/sprite/README.md` 的重打补丁流程）：用上游自带的
  `工具\js-call-check.js` 静态扫一遍成品页 —— 当前 `声明 516 个名字 / 调用 217 个 / 0 个未定义`。

**实测**（绿幕 fixture）：抽帧 13 帧 → `setAnchor(0.42,0.07)` → 卡片出现「● 未保存（代理设锚点）」
→ 点「确认锚点」弹出「✓ 已确认…（anchorX 0.420 / anchorY 0.070）」→ 单帧抠图正常。

## 0.9.0-dafeiyu.56 —— 顺手修掉上游一个"按钮点了没反应"

- 原工具里 `markDirty()` 被**调用 3 次、从未定义**（全文件 0 处定义），所以那三处每次执行都抛
  `ReferenceError`，同一段里排在它后面的语句全不跑：
  - 点「确认锚点」→ `state.anchor.confirmed` 生效了，但「✓ 已确认…」提示永不出现（看着像按钮坏了）；
  - 锚点预览拖动 → 后面的 `e.preventDefault()` 不跑，会顺带选中文字/滚动页面；
  - 锚点输入框改值 → "标记未保存"没生效（无可见影响）。
- 修法在**打补丁这一层**：`scripts/patch-sprite-tool.mjs` 把那三处调用改写成
  `typeof markDirty === 'function' && markDirty();`。不在 bridge 里补一个同名函数——
  那是同一个 module 作用域，作者哪天把这函数补回来就会变成重复声明，严格模式下直接 SyntaxError。
- 实测：补丁后点「确认锚点」能正常显示「✓ 已确认：保存到项目时写入 meta.json（anchorX 0.500 / anchorY 0.000）」。
- 上游原始文件（`E:\MonSlayer\序列帧精灵图工具.html`）**没动**，作者要修还是得自己补那个函数。

## 0.9.0-dafeiyu.55 —— 序列帧精灵图工具：agent 能自己抠图了

把 `E:\MonSlayer\序列帧精灵图工具.html`（单文件、纯前端）吸进插件，并且**给它一副手和一双眼睛**。

**为什么不是"把网页塞进来"就完事**：那个工具的界面是给人设计的——按钮点击在无头环境下不可靠
（取色按钮状态失步、重复设置同一文件不触发 change），而且"抠得好不好"没有数字，agent 只能靠猜。

**做法**（照 `docs/序列帧工具_插件化方案.md` 的路线 B）：

1. **页面内桥接层**（`assets/sprite/bridge.js`，补丁脚本 `scripts/patch-sprite-tool.mjs` 插进原工具
   的 module 作用域里）→ 暴露 `window.__spriteAgent`：导视频/抽帧/取色/预览/全量/去水印/裁剪/
   测高反推缩放/锚点/拼图，全是**函数调用**，一次点击都不模拟。
2. **无头浏览器驱动**（`src/sprite/browser.ts`）：起 Edge/Chrome → CDP `Runtime.evaluate`。
   只开一个标签页并自己导航（下载页会把 target 顶掉）；空闲 5 分钟自动关，停机必关。
3. **质量分析器**（`src/sprite/analyze.ts` + `png.ts`）：把预览 PNG 解出来算
   `bgResidual / subjectCoverage / edgeGreen / alphaHistogram` —— 这就是 agent 的"眼睛"。
   > 顺手修了方案里一个数学缺陷：原口径"bbox 之外的 alpha 占比"恒等于 0（bbox 与阈值同源），
   > 现在改成**边框带**（四边各 `max(4, 6%短边)` 宽的带）内的残留占比，才真的能反映"背景没抠干净"。
4. **5 个 agent 工具**：`sprite_prepare` / `sprite_key_preview` / `sprite_key_apply` /
   `sprite_cleanup` / `sprite_export`，外加一段写进系统提示的调参规则（迭代上限 6 轮）。
   `sprite_export` 会把"想要 512 但工具缩放上限 300%、实际只有 X"如实报出来。
5. **给人用的入口**：形象菜单「🎞 序列帧工具」→ 新标签页打开 `/plugins/dafeiyu-sprite/`
   （宿主回环路由托管同一份打完补丁的工具页）。

**验收（本机实测）**
- 端到端：绿幕 webm（`scripts/make-sprite-fixture.mjs` 现场生成）→ 抽 19 帧 → 单帧抠图
  `bgResidual 0 / subjectCoverage 1 / edgeGreen 0` → 全量 → 导出 PNG + meta.json；
- 换一个**非绿幕** mp4（720×1254）：抽帧正常，指标如实报 `bgResidual 1` —— 也就是"背景不可抠"，
  不会硬出一张烂图；
- 驱动层单独冒烟：`node scripts/smoke-sprite-browser.mjs`（800ms 起浏览器并求值成功）。

**新增测试** 19 项（17 单元 + 2 冒烟脚本另跑）：PNG 解码器的 filter 0~4 与不支持格式、
四个指标的边界（全透明/全不透明/角落残渣/绿边/小图）、工具页路由守卫、缺工具页时不注册工具。

## 0.9.0-dafeiyu.54 —— 转生/分身能在**空闲会话**上跑起来了

- `.53` 的缺陷：写作指令走 `agent.inject`，而 inject **只进下一步队列、不唤醒驱动器**。
  会话正在跑时没问题；会话**空闲**时那条指令会一直躺到用户下次发言——转生于是白等到 180 秒超时。
- 现在按状态分两条路：**在跑** → inject（不打断当前回合，带唯一 id）；
  **空闲/冷** → 直接 `sendPrompt` 开一轮（等于替用户按下发送）。
- 注入失败/投递失败都会在面板上显示原因，且**不留等待中的僵尸作业**。

## 0.9.0-dafeiyu.53 —— 一键转生 / 一键分身

形象菜单加了「🐟 一键转生」和「🧬 一键分身」，解决的是"一条会话聊到上下文超载，
再聊下去又慢又贵，可活儿还没完"这个局面。

**做法**：不让别的模型去读那份几十 MB 的日志重写总结（又贵又丢细节），
而是让**当事人自己写遗嘱**——它的上下文里才有"当时为什么这么定"。

一次转生/分身走四步，每步失败都说清卡在哪：

1. 面板自检：会话短 id、工作目录、日志体积（≥15MB 红字提醒"确实该转了"）、记忆条数、交接目录；
2. 往当前会话注入**写作指令**（`agent.inject`，带唯一 id）→ 它写一份交接文档到
   `D:\dafeiyu-market\handoff\`，顺手 `record_memory` 记 1~5 条长期记忆，最后输出固定标记；
3. 插件轮询交接文档（文件出现 + 带标记才算完），最长 180s；**没等到就绝不建新会话**——
   多一条空会话比一次失败更难解释；
4. 建新会话（工作目录 = 当前会话的目录）+ 发第一句：「先读交接文档 → 向我报到 → 停」。
   新会话**不会**立刻开工，报到完等你点头。

**转生 vs 分身**：
- 转生 = 继续前世没做完的活（交接文档含「已完成，不要重做」那一节，专治重干一遍）；
- 分身 = 去做另一条分支（面板必须填分支任务，可选填边界"别碰什么"；本体会话不受影响）；
- 两者都继承本体记忆，都不自动归档旧会话，新会话都先报到。

**顺手改了两处**：
- `client.cjs` 开始压（只压空白/语法，**不改标识符**）：塞进新面板后不压是 329KB，
  超了 320KB 上限；压完 259KB。同时把「静态 `require("react")` 不许落在 factory 顶层」
  那条判据从**文本顺序**改成**花括号深度**——按文本顺序的写法在压缩后会误报，
  而误报会诱使人去关掉判据本身。
- `tests/pill-isolation.test.ts` 里 28/8/6 这三处路由计数按新挂的三条路由更新。

## 0.9.0-dafeiyu.52 —— 手机端子代理轮询不再"每 5 秒搬 6KB"

- 起因：手机端为了保住 🐝 徽标上的数字，**不管面板开没开都按固定 5 秒**拉 `cmd.list_subagents`。
  实测 24 个子代理的整表回包 ≈ 6KB，折合 ≈ 4MB/小时，全部走中继；还每 5 秒把 24 行 DOM
  清空重画一遍，切后台也不停。
- 协议（`@dsh-remote/protocol` `0.6.0-dafeiyu.2`）：`cmd.list_subagents` 加可选 `lite`。
  带它时主机只回 `{count, running}`（≈60 字节，**降两个数量级**）；整表回包一条不变。
- 主机：`lite=true` 时按同一份列表算 `count/running`（与整表完全同口径），不回 items。
  可选字段，老主机把键剥掉就继续回整表，不构成版本门槛。
- 手机端（build 走 CI）：
  - 自适应间隔——有子代理在跑 3s、全空闲 30s、面板没开 60s、切后台**停**；
  - 面板关着时只发 `lite`，面板打开立刻拉整表；
  - 列表 DOM 加了渲染签名，数据没变不重建；
  - 回到前台补一次再续上。

## 0.9.0-dafeiyu.51 —— 归档的子代理终于"看得见地"归档了（+ 两处隐患）

- 根因：`listSubagents` 读侧**根本不知道有归档这回事**——它只问活 agent 的状态，
  于是归档过的子代理继续以「空闲」的样子挂在列表里，既没隐藏也没有任何标记。
  修法：从 `workspaceRegistry.archivedSessionIds` 取归档态（数组/Set 两种形状都认），
  行上带 `archived: true` 并排在最后；
- 默认**不下发**已归档的（归档的语义就是清理掉）：手机端一行不改就看不见它们；
  桌面监视器传 `includeArchived=1` 才拿全量，用来显示「已归档 N 个（已隐藏）」和恢复入口；
- 面板：归档行不再算进 🐝 徽标与「一键归档闲置」计数（以前批量归档会把已归档的再归档一遍，
  而且用的是硬编码 2h 阈值而不是设置页里的值）；
- 「恢复归档子代理」清单改为以宿主的归档态为准合并（以前只写 localStorage，换设备就找不回）；
- 隐患①（冷读）：子代理列表这条链路仍不碰 `readSession`，不挤 sessionQuery 的 5 格 LRU；
- 隐患②（全量会话）：以前只要这个会话没有子代理，**每次刷新都会去 `sessionQuery.listSessions()`
  拉一遍全量会话头**（面板打开/聚焦/SSE 都会刷新，手机还 5 秒一轮）。现在投影 catalog
  明确回空数组就是"确实没有"，不再退回全量；只有 catalog 整个缺失/抛错时才走老路；
- 顺手修好一条断掉的线：`emitSubagentChange()` 一直在被调用，但**没有任何订阅者**，
  SSE 的 `streamClients` 永远收不到数据（面板连上了却不刷新，也因为连上而不触发退化轮询）。
  现已在 `startSubagents` 里接上 bus → SSE，停机时摘掉监听。

## 0.9.0-dafeiyu.50 —— 「推送包工头」也尊重“推送通知”勾选

- 之前勾选框只作用于撤销；推送包工头仍会写会话。
- 现在两个按钮一致：不勾 = 只改全局 mode（提示段下一轮动态生效，不写会话）；
  勾选 = 改配置 + 往当前会话推通知。

## 0.9.0-dafeiyu.49 —— 推送包工头/撤销包工头对称修复

- 根因：「推送本会话」按**当前配置 mode** 取文本；撤销操作把 mode 写成了 hands-on 之后，
  推送就变成“再推一遍撤销通知”，包工头被改没了；
- 修复：推送按钮显式 `mode: 'foreman'` + 先把全局 `mode` 写回 `foreman`；
  撤销按钮显式 `hands-on`；两个按钮不再受配置残留影响；
- 按钮文案改为「推送包工头」，与「撤销包工头」成对。

## 0.9.0-dafeiyu.48 —— 形象菜单改为黑底蓝字

- 形象菜单不再走主题变量（之前在某些主题下解析成黑底黑字）；
- 菜单背景 #0d1117、边框 #1f3b63、文字 #8ab4ff，hover 深蓝底 + 亮蓝字，宽度 168px。

## 0.9.0-dafeiyu.47 —— 三个面板再次放大，标题栏允许换行

- 派活助手 / 小云雀 / 识图：宽度 `min(620px, 92vw)`、最大高度 84vh、内边距 18px、字号 14px、行高 1.6；
- 标题栏 `flex-wrap`：加了「推送通知」勾选后也不会挤成一行，按钮自动换行；
- 派活助手标题栏按钮字号 12px、间距 8px。

## 0.9.0-dafeiyu.46 —— 撤销包工头支持“是否推送通知”

- 派活助手面板顶栏新增勾选框「推送通知」（记忆在 `drc.subagentNotify`）；
- 勾选：撤销 = 改配置 + 推 hands-on 通知（当前会话会多一条消息，可能触发一次冷读）；
- 不勾：撤销 = 只改全局 `mode=hands-on`，不往会话里写消息（不会引起“载入历史…”）。

## 0.9.0-dafeiyu.45 —— 撤销包工头真正生效（配置 + 动态提示段 + 会话通知）

- 提示段改为**动态文本**：`text: () => subagentGuidance(config.mode)`，改完 `mode` 下一轮重新装配即生效，
  不再要求重启；
- 面板「撤销包工头」现在三步都做：先把 `subagents.json` 的 `mode` 写成 `hands-on`，
  再往当前会话推一份 hands-on 通知；全局默认与当前会话一起回退；
- `guidanceText` / 设置页预览会随配置变化。

## 0.9.0-dafeiyu.44 —— 派活助手面板增加「撤销包工头」

- 面板顶栏新增按钮：把一份「亲力亲为」提示推送到**当前会话**，撤销之前注入的包工头人格；
- 宿主 push 路由支持 `mode` 覆盖（foreman / hands-on），不改变全局 `mode` 配置；
- 永久切换仍走 设置 → 大肥鱼 → 派活助手 的「派活风格」（重启生效）。

## 0.9.0-dafeiyu.43 —— 修推送 `Failed to fetch`（跨源预检 OPTIONS 405）

- 现场：`POST /guidance/push` 在宿主侧 200 正常，浏览器却报 `Failed to fetch`；
  抓预检：`OPTIONS` 返回 **405**（只处理 POST），浏览器直接拦掉真正的 POST；
- 修复：所有带 CORS 的写路由统一处理 `OPTIONS` → 204 + `Access-Control-Max-Age`，
  覆盖派活助手（配置/推送/归档）、小云雀、识图、记忆、备份、pill 配置等；
- 这同时修好了所有 JSON POST（之前只是推送按钮最常被点）。

## 0.9.0-dafeiyu.42 —— 派活助手列表：catalog 优先 + 错误可见 + 命名格式提示

- 列表成员改问 `subagents.listChildren/listDescendants`（纯内存投影，带 label），不再每次
  全量扫会话头；catalog 缺失时才退回 sessionQuery，且上限压到 2 秒；
- **读取失败不再悄悄清空**：面板底部显示「读取失败：…」，保留上一次列表；取不到当前会话也会提示；
- 命名不合规的行显示「未按要求填写 · 正确格式：名称｜一句话简述」；
- 测试同步为 catalog-first（新增 catalog 存在时无需 sessionQuery、以及两者都缺才抛错）。

## 0.9.0-dafeiyu.41 —— 子代理列表改读内存 catalog（不再碰会话头/日志）

- 上一版用 `sessions.list()` 拿不到 `parentSession`（它是扁平行），而且旧路径仍会读全部会话头；
- 现在优先问 `subagents` 投影 catalog 的 `listChildren/listDescendants`（纯内存、带 label），
  成员 id 直接从 catalog 拿，创建时间/运行态再按需读活 agent 会话头；
- 只有该代宿主没有 catalog 时才退回 `sessionQuery.listSessions`，且超时上限压到 2 秒；
- 这样“碰过派活助手 → 切会话要载入历史”的连带效应应消失（面板刷新不再触发磁盘读）。

## 0.9.0-dafeiyu.40 —— 子代理列表改读 live 会话，修“读不到子代理”

- 现场：`GET /subagents?sessionId=…` 在大会话/多会话环境下卡满 15s 超时，面板因此空白；
  根因是列表走了 `sessionQuery.listSessions`（要读全部持久化会话头）。
- 改为优先用内存里的 live sessions（`services.sessions.list()`）：秒级、不碰磁盘，
  也完全不参与 sessionQuery 那 5 格 LRU；只有这一代宿主不给 sessions 时才退回旧路径。
- 说明：派活助手本身**不是 agent 调用的工具**，agent 派活仍走内置 `subagent` 工具；
  插件负责把「名称｜简述」规范注入 + 监视/验收展示。

## 0.9.0-dafeiyu.39 —— 修派活助手“推送后重开闪退”

- 根因：面板刷新到「当前会话没有子代理」时会自动 `setOpen(false)`；推送本会话后注入消息会
  触发一次刷新/上下文更新，拿到的列表为空或会话 id 暂时为空，于是手动打开的面板被瞬间关闭；
- 修复：
  - 空列表不再自动关面板，改为显示空态；
  - 拿不到当前会话时不再清空并关闭（保留面板，等下一次刷新）；
  - 保留上一版的 250ms 打开点击防误关，以及放大/拖动。

## 0.9.0-dafeiyu.38 —— 工具面板支持拖动

- 派活助手 / 小云雀 / 识图三个悬浮面板：按住标题栏即可拖动，位置按面板记在
  `localStorage['drc.panelPos.<key>']`，刷新后保留；
- 双击标题栏复位到底部/右侧默认位置；
- 拖动时自动限制在窗口内；标题栏里的按钮（刷新/关闭/齿轮）仍然正常点击，不会触发拖动。

## 0.9.0-dafeiyu.37 —— 面板放大 + 派活助手闪退修复

- 派活助手 / 小云雀 / 识图三个面板统一放大：宽 480px、最大高度 76–80vh、内边距 16px、
  字号 13.5px、行高 1.55，不再挤在一起；
- 修复「派活助手打开一次后再打开就闪退」：从形象菜单打开面板的那一次 click 会继续冒泡到
  document，被外部点击处理器当成“点了外面”立刻关闭；现在打开后 250ms 内的点击忽略；
- 顺手清理了早前替换留下的无效 `var(#xxxxxx)` 写法（背景/边框/文字色现在都是显式值）。

## 0.9.0-dafeiyu.36 —— 锚点改为按需显示

- 「设置 → 大肥鱼 → 形象」里的锚点参考线**默认隐藏**，改为「显示锚点 / 隐藏锚点」按钮控制；
- 锚点错位问题已确认是精灵图输出工具那边的事，插件保持排查开关即可。

## 0.9.0-dafeiyu.35 —— 形象预览显示锚点

- 设置 → 大肥鱼 → 形象：预览上叠加锚点（红=脚底基线、蓝=水平中心、黄圈=锚点位置），
  右上角标注当前 `anchorX/anchorY`；默认显示，可点「隐藏锚点」关掉；
- 方便直接对照「蹭得累」和其它动作到底谁歪；
- 数据侧同步实测（v6）：8 个动作脚底中位数都在 255/267，bbox 中心都在 99.5–100/200
  （即整条动作的中位位置一致；tsundere 帧间中心 ±4px 属于动作本身的扭头）。

## 0.9.0-dafeiyu.34 —— 派活助手不再读会话日志（B 方案）

- 删除 `probeSubagent` 的 `readSession`：子代理的工作时长改为**事件流累计**
  （`turn/start` → `turn/end`，配合 runningSince 算本轮时长），最后活动时间沿用 `session/event`；
- 派活助手现在完全不碰 `sessionQuery.readSession`，不会再占用/挤出 DSH 那个 **5 格 LRU**
  （`preparedSessionCacheSize = 5`）导致桌面端冷读“载入历史…”；
- 任务文本/标题此前已不下发、不显示，这次把唯一还会读日志的探针也去掉了；
- 判据：subagents 单测同步更新（不再有日志回合差），全量 813 项通过。

## 0.9.0-dafeiyu.33 —— 派活助手改为事件驱动（SSE），不再定时轮询

- 宿主新增 `GET /subagents/stream`（SSE）：子代理环状态变化、或已识别子代理会话有新事件时推送
  （400ms 合并），客户端收到才刷新；
- 客户端移除 3s/20s 定时轮询：改为 EventSource 订阅 + 窗口 focus 刷新 + 面板「刷新」按钮；
  EventSource 不可用/断开时退回 30s 慢轮询兜底；
- 减少的读取：没有变化时完全不再调 `listSubagents`（也就不会读会话日志）。

## 0.9.0-dafeiyu.32 —— 降低宿主轮询/日志读取造成的 GC 抖动

- 排查手机端“能连上但加载不出会话”：宿主进程 2.6–3.4GB 抖动，继电器在线但 `paired=0`，
  判断是宿主 GC/心跳被拖垮导致配对通道断开；
- 我方最可疑的垃圾来源：子代理监视器调用 `readSession` **整份日志**，旧 TTL 是
  运行中 5 秒 / 空闲 60 秒，而监视器每 3 秒轮询 → 反复把几十 MB 日志读进内存；
- 修复：
  - 日志探针 TTL 改为 运行中 60 秒 / 空闲 10 分钟（工作时间/闲置时间仍由事件流与 runningSince 支撑）；
  - 子代理列表不再读取标题快照（界面已不显示 title）；
  - 客户端监视器改为自适应：无子代理 20 秒、有子代理/面板打开 3 秒；
  - 手机端会话状态兜底轮询 2 秒 → 5 秒；
- 这是止血，不是对“3GB 堆”的最终定论；后续仍建议加内存诊断路由做长周期观测。

## 0.9.0-dafeiyu.31 —— 面板白底蓝字 + 派活规范改为「只推当前会话」

- 派活助手 / 小云雀 / 肥鱼识图三个面板统一改成**白底**（#ffffff），文字用深蓝（#1d4ed8 / #1d3f8f），
  不再有透明底；输入框/下拉/按钮都跟随白底；
- 移除设置页里的「推送到所有在线会话」（派活助手、小云雀两处）；
- 派活助手面板顶栏新增 **「推送本会话」**：只把包工头/派活规范推到**当前打开的会话**，
  方便小范围测试与应用；宿主路由支持 `sessionId` 过滤，找不到目标会话会如实报错。

## 0.9.0-dafeiyu.30 —— 修复推送注入缺 id 导致会话历史损坏

- 事故：`guidance-push` 调 `agent.inject()` 时没给消息 id，会话里 `inbox/spliced.inserted[0]`
  与 `user/message` 两处对不上，回放时同一条消息被当成两条、整段历史读坏（用户手动修过会话文件）；
- 修复：注入消息补 `id`（`crypto.randomUUID()`，不可用时回退时间戳+随机串），并加了注释说明原因；
- 判据：pusher 单测断言「id 非空、两次推送 id 不同」，全量 813 项。

## 0.9.0-dafeiyu.29 —— 小云雀模型标识修正（生图用名称、生视频用 key）

- 报错「未找到可用模型 Seedance 2.0 Mini 体验版」的根因：面板把**显示名**当成提交标识传给了 CLI，
  生视频模型必须用 key（如 `Seedance_2.0_mini_lite`），生图模型才用完整名称；
- 模型列表现在同时返回 key+name；生图模型 `key = name`（CLI 只有名称），生视频用 key；
- 面板下拉显示名称、提交用 key；`model describe` 也按 key 查询；
- 顺手把「未找到可用模型…」这类 CLI 文本错误原样回给用户，不再包一层“无法解析的内容”。

## 0.9.0-dafeiyu.28 —— 派活助手：包工头模式 / 亲力亲为回退

- 提示词重写：默认让模型当「包工头」——能拆就拆、主动派活、盯进度、验收、写总结、和用户聊方案，
  自己少亲自动手；并重申「名称｜简述」命名规范；
- 新增派活风格 `mode`：`foreman`（默认）/ `hands-on`（回退：自己动手为主，别为了派活而派活）；
- 设置页「派活助手」新增下拉切换，切换后**重启 DSH 生效**；提示词预览与「推送」都按当前风格；
- 配置落 `subagents.json` 的 `mode` 字段。

## 0.9.0-dafeiyu.27 —— 三个面板统一「黑底蓝字」

- 派活助手 / 小云雀 / 肥鱼识图 统一配色：背景 #0d1117、正文 #7fb0ff、次级 #5f8fe0、边框 #1f3b63；
- 关闭按钮统一为蓝色加粗「✕」（识图/小云雀标题栏，派活助手是「关闭 ✕」），在浅色/深色主题下都能看见；
- 之前部分文字用的是主题变量，在某些主题下解析成黑底黑字，这次全部改成显式颜色。

## 0.9.0-dafeiyu.26 —— 识图面板可关闭

- 入口收进形象菜单后，识图面板原来只能靠再点一次已隐藏的 🐳 关闭，等于关不掉；
- 面板标题栏新增「✕」，支持 Esc 关闭；菜单再次点击也会切换开/关。

## 0.9.0-dafeiyu.25 —— 小云雀面板升级为生成工作台

- 面板：prompt 输入框、模型下拉（合并生图/生视频，选中即切参数）；
- 生图参数：比例（模型返回的枚举+label）、分辨率、数量；
- 视频参数：时长（模型 min~max）、画幅比例、分辨率（可选）；
- 显示预计消耗积分（已知单价模型的参考值；未知模型显示“以实际扣费为准”）与当前余额；
- 生成 → 提交后每 2.5s 轮询，成功后直接预览图片/视频；
- 右上角 ⚙ 二级窗口可输入/保存 Access Key（复用 `/xyq/config`）；
- 宿主新增 `GET /xyq/describe`、`POST /xyq/generate`、`GET /xyq/result`、`GET /xyq/file`（产物目录限制在 storages/…/xyq-output）。
## 0.9.0-dafeiyu.234 —— 群工具升级：群员上限 20、群主群发单条最多 4 人（2026-12-21）

用户 2026-12-21 需求：① 群最大支持 20 个群员；② 群发纪律：群主通知全员时单条最多向 4 人发消息，
若有必要向超过 4 人发消息则分批执行，自主判断群发对象优先度和必要性；系统 @全员 依然不受限制。

- `src/groups/service.ts`：`MAX_MEMBERS` 12 → 20；`MAX_DISPATCH_TARGETS` 5 → 4；
  群主 `group_post` 单条 >4 个收件人（通知/派活都算）直接拒绝并提示按优先度和必要性分批；
  `RAW` 成品系统广播（`raw:true`，转生预告/交接完成等）与 `announce`/`notifyAll` 等系统全员通知不受限（保持既有路径）。
  分工请求文案 `dispatchText` 同步告知群主「单条最多 4 人，超过按优先度/必要性分批；系统 @全员 不受限」。
- `src/groups/tools.ts`：`group_create`/`group_invite` 描述改为动态引用 `MAX_MEMBERS`（20）；
  `group_post` 及 `to` 参数描述写入群发纪律（单条最多 4 人、分批、系统 @全员 不受限）。
- `assets/skills/dafeiyu-groups/SKILL.md`：新增「群员上限与群发纪律（2026-12-21 用户口径）」小节。
- `src/index.ts`、`src/handoff/service.ts`、`docs/handoff-group-handover-design.md`：群满旧文案 12 → 20。
- 测试 `tests/groups.test.ts`：新增群员上限 20 边界（建群/拉人满员）、群主单条 4 人上限拒绝且不落记录不投递、
  19 人群 4+4+4+4+3 分批全部送达、`raw:true` 系统 @全员 一次 19 人不受限、`announce` 系统全员通知不受限、分工文案断言。

## 0.9.0-dafeiyu.233 —— 规范/记忆收口：施工契约 skill 补「近期口径」（2026-12-18）
## 0.9.0-dafeiyu.235 —— 修 Codex 自动升级后旧 exe 路径 ENOENT 把宿主带崩（2026-12-22）

2026-12-22 12:36 用户实测 DSH 弹出「应用无法启动或已意外停止」（crash-2026-12-22T04-36-53-279Z-host.log）：
Codex 桌面版从 `OpenAI.Codex 26.1215.5372.0` 自动升级到 `26.1215.8310.0`，旧 WindowsApps 目录消失；
插件 Codex 外援连接仍拿缓存的旧 `codex.exe` 路径自托管 `app-server`，spawn `ENOENT` 且子进程没有 `error` 监听，
被 Node 升级成 fatal uncaught exception，整个宿主退出 1。

- `src/codex/connection.ts`：
  - `ensureOwnServer()` 给自托管 `app-server` 子进程补 `error` 监听（并保留 `exit`）；spawn 失败只记中文日志、立即唤醒等待循环并抛给 boot 走退避重连，不再成为宿主顶层未捕获异常；同时清掉失效的 `this.server` 引用。
  - 新增 `resetExe()`：`probeSocket` / `connectProxy` / 自托管 server 任一 spawn error 时清掉 `exePromise` 缓存，下一次重连重新解析 exe 路径（修复 Codex 在 DSH 运行期间自动升级后一直用旧路径的问题）。
  - `resolveCodexExe()` 的 Appx 查询先排 `OpenAI.Codex` 主包，再退其他名字含 Codex 的包（避免 `OpenAI.CodexPrimaryRuntime.*` 参与版本排序干扰）；实测返回当前新路径 `...OpenAI.Codex_26.1215.8310.0...\app\resources\codex.exe`。
- `tests/codex-connection.test.ts`：新增判据——自托管 `app-server` spawn 抛 ENOENT 时宿主侧不崩、进入重连且下次改用重新解析出的新 exe 路径；`resolveCodexExe` 优先主包并返回 Appx 输出路径。

## 0.9.0-dafeiyu.234 —— 群工具升级：群员上限 20、群主群发单条最多 4 人（2026-12-21）
## 0.9.0-dafeiyu.236 —— 群规则：外部成员不接收群成员变化消息（2026-12-22）

用户 2026-12-22 口径：外部成员（codex / minimax / qoder / codebuddy / grok 等）不接收群成员变化消息，仅 DSH 内部成员接收此类消息。

- `src/groups/service.ts`：
  - `notifyAll()` 跳过 `member.kind === 'codex'` 的外部成员：有人入群/离群/被移出时，只给留下的 DSH 内部成员发「入群通知·只读」/「群成员变动·只读」。
  - `announce()` 同样跳过外部成员，避免成员变化/入群须知类唤醒广播叫醒外部成员。
  - 外部成员被拉入时本人那份入群须知（`codexJoinNotice` / `cliAgentJoinNotice`）保留；群主派活、被点名投递等普通 `group_post` 链路不变。
- `assets/skills/dafeiyu-groups/SKILL.md`：补「外部成员不收群成员变化消息」口径，并消歧系统 @全员不限 4 人的范围。
- `tests/groups-rules.test.ts`：新增混合群判据（DSH + codex + minimax）——内部成员入群/离群、外部成员入群/离群、announce 均不投既有外部成员；外部新成员本人入群须知与普通点名投递仍正常。

## 0.9.0-dafeiyu.235 —— 修 Codex 自动升级后旧 exe 路径 ENOENT 把宿主带崩（2026-12-22）
## 0.9.0-dafeiyu.237 —— 修工具面注册：记忆五工具 + subagent_archive 晚到 tools 轮询注册（2026-12-22）

2026-12-22 真机重启自检：`run_code` 工具面里 `record_memory/read_memory/forget_memory/merge_memory/audit_memory` 与 `subagent_archive` 仍缺席；
根因是 DSH 宿主里 `tools` 是**晚到服务**（apply 阶段 `ctx.get('tools', true)` 还是 undefined，装载后段才变成对象）。
`groups/start.ts`、`handoff/start.ts`、`wechatide-probe/start.ts` 早已用「先同步试一次 + 500ms×60 拍轮询 + unref」接住晚到服务；
而 `memory/start.ts` 与 `subagents/start.ts` 只在 apply 同步试了一次，拿不到就静默 return，导致工具永远不注册。

- `src/memory/start.ts`：`registerTools()` 返回 boolean；`startMemory()` 先同步试一次，失败则 500ms×60 拍轮询 `ctx.get('tools', true)`，注册成功写 `probe.tools='poll:registered'`，30 秒仍等不到才写 `poll gave up` 并打日志；`stop()` 清轮询定时器。
- `src/subagents/start.ts`：`subagent_archive` 同样改为「同步试一次 + 500ms×60 拍轮询」；成功后补写 `probe.resolver`（resolveName/no-resolveName），`stop()` 清定时器，等不到才记日志。
- `tests/memory.test.ts` / `tests/subagents.test.ts`：新增晚到 tools 判据——初始 `tools=undefined` 返回 no-tools，tools 到达后自动注册（记忆五工具 / subagent_archive）。

## 0.9.0-dafeiyu.236 —— 群规则：外部成员不接收群成员变化消息（2026-12-22）
## 0.9.0-dafeiyu.239 —— 收录 mainline-scene-design（T-0169 主线关卡场景设计技能，2026-12-24）

- `assets/skills/mainline-scene-design/` 整目录收录 T-0169 交付：20 个文件、122,171 B，保留 SKILL.md / references / scripts / assets / agents 相对结构；SKILL.md SHA8 `9253788F`。
- 由既有 `src/skills/install.ts` 自动发现并铺到 `<dshHome>/skills/mainline-scene-design/`（无需新增 catalog 文件/依赖/服务）；配套脚本仅用 Node 内置模块，离线只读。
- 判据：`tests/skills-install.test.ts` 新增 20 件逐件 SHA8 与安装结构/幂等判据；插件资产副本 `scripts/test.mjs` PASS；项目内源位置 `doctor` / `case` 均 EXIT=0（doctor 的 editor local/candidate same=false 为已知版本差异）。
- 已知布局差异（未改脚本行为）：`scene.mjs` 以技能目录上三级为项目根；从插件安装位置直接运行时根会落到非项目目录，`doctor/case` 需使用项目内 `.dsh/skills/mainline-scene-design` 入口（原项目副本保留）；`test.mjs` 在插件副本可直接通过。
