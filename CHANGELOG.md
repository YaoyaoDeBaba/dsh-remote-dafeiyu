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

## 0.9.0-dafeiyu.24 —— 派活助手界面卡片化

- 子代理以**卡片**显示：名称、任务简述、状态（工作中=黄字 / 空闲=绿字）、工作时间/闲置时间（互斥）；
- **不再显示指令正文**：宿主不再下发 task/title；不合规的命名也不下发名字/简述；
- 不合规时显示「子代理N / 未按要求填写」（N 按出现顺序自增，同一面板内稳定）；
- 顶栏新增「恢复归档子代理」：显示本面板归档过的子代理（存 localStorage 台账），可逐条恢复；
- 手机端同步这套显示规则（子代理N / 未按要求填写）。

## 0.9.0-dafeiyu.23 —— 入口收进虚拟形象

- 去掉形象脚下的「拖动换位置 · 点按逗它」提示文字（拖动仍可用、双击仍复位）；
- **点击形象 → 展开功能菜单**：派活助手 / 小云雀 / 肥鱼识图 / 戳一下；
- 独立的 🐝（派活助手）与 🐳（识图）悬浮按钮不再显示，面板仍由菜单打开；
- 新增「小云雀」快捷面板：显示 Access Key 状态与剩余积分，刷新即可，详细配置仍在 设置 → 大肥鱼 → 小云雀；
- 判据：全量 813 项（796 通过 / 17 跳过 / 0 失败），客户端包 279KB。

## 0.9.0-dafeiyu.22 —— 修复「推送到所有在线会话」

- 根因 1：`startSubagents` 里 `pushGuidance` 的接线没落地（类型修完后那段替换没匹配上），路由存在但 `deps.pushGuidance` 为空 → 503；
- 根因 2：设置页用 `${BASE}/../guidance/push`，`..` 归一化后请求没打到宿主 → 浏览器报 `Failed to fetch`；
- 现在：push 用绝对路径 `/api/dsh-remote-dafeiyu/guidance/push`；宿主侧真正接上 `createGuidancePusher`（懒取 `ctx.get('agents')`，逐个 `agent.inject`），并带「已推送 N/M」回执；
- 失败提示改成「网络错误（…）——宿主可能还没重启到最新插件」。

## 0.9.0-dafeiyu.21 —— 形象切换不再闪白（双层交叉 + 小图）

- 闪白的根因不是没预加载，而是**单层元素替换 background-image 时浏览器要重新光栅化**
  （2400×2400 大图 + drop-shadow 更明显），中间会有一帧空白。
- 改成双图层：新动作先画在后台层并抬到最上层，**下一帧**再隐藏旧层——旧帧一直可见；
- 素材同步缩小：格子 300×400 → **200×267**（webp ~750KB，仍是统一比例、脚底/中心不变），
  光栅化成本更低；
- manifest 升 v5，sheet URL 带版本号；手机端同步 v5 素材。

## 0.9.0-dafeiyu.20 —— 形象显示固定 3:4 窗口

- 之前小窗画布比例跟着每个动作的 `cellWidth/cellHeight` 变（v2 素材各动作格子尺寸不同：256×348、259×380…），
  切动作时盒子高度变化，看起来就是“人物忽大忽小/被拉伸”。
- 现在：小窗与设置页预览都固定 **3:4** 画布（132×176 / 宽高固定），背景按 800%×600% 铺格；
  配合 v3 素材统一 300×400 格子，任何动作都 1:1 落在同一窗口，不再缩放。
- 素材本身校验：8 个动作人物像素高度中位数 344–350（±1.7%），源本身是统一的，问题在显示层。

## 0.9.0-dafeiyu.19 —— 形象素材脚底锚点对齐

- 之前直接按原始格子切图，各动作/各帧在格子里的位置没归一（角色中心差最大 29px、脚底差 34px），
  池子切动作时就“飘”。
- 新管线：每个动作统一叠到 **300×400 固定画布**，脚底对齐到 y=382、水平中心对齐到 x=150；
  偏移按**整条动作取中位数**（不是逐帧），所以动作本身的跳/晃保留，跨动作不再跳位；
- 校验：8 个动作第 0 帧脚底都在 382（dance 384 / tsundere 381，误差 ≤2px）；
- manifest 升到 v3（原生格子尺寸 + 锚点），并给 sheet URL 带版本号、manifest 加 no-store，
  避免浏览器 24h 缓存继续吃旧素材；
- 手机端 idle/think/talk 也换成对齐后的素材。

## 0.9.0-dafeiyu.18 —— 新一版动画素材 + 切换不闪白

- 素材替换为重新导出的一版（边缘更干净）：转换时加了 **despill 去绿边**（把 alpha>0 像素的 G 压到 max(R,B)）+ 低 alpha 碎点清零；
  每张 webp 降到 ~1MB（原 1.5–2.6MB），manifest 改用素材原生格子尺寸（cell 约 250×350），不再放大；
- **修复切换动画时一瞬间空白**：聊天页小窗挂载后预加载并 `decode()` 全部 sheet，切换动作只在已解码图上换背景；
  目标动作还没就绪时先挂起（同一 clip 等待），不白屏；
- 手机端同步替换 idle/think/talk 三张新素材，ui-test 全绿。

## 0.9.0-dafeiyu.17 —— 修复形象小窗重复挂载导致动画重叠

- 客户端插件 apply 可能被调用多次（或热更新），旧实例没拆就会叠出好几个鲸鱼娘；
- 挂载前先调用上一次的 cleanup + 清掉 DOM 里同 id 的残留节点，挂载后登记 cleanup；
- 每次状态轮询再做一次“同 id 只留自己”的兜底清理；
- 没有行为变化，纯粹去重；重启后生效。

## 0.9.0-dafeiyu.16 —— 形象：一个状态对应多种动画

- 语义状态不再绑死一个动作，改成**动作池**（权重随机，播完一轮再挑，尽量不连着重复）：
  - 待机：待机 / 打盹 / 吃饭；
  - 干活：动脑 / 吃饭 / 偷吃；
  - 交付：讲话 / 跳舞 / 蹭得累；
- 点一下小窗 = **逗它**：先播「蹭得累」1.8 秒再回当前状态（原来的点按暂停取消，拖动/双击复位保留）；
- 池里引用但素材缺失的动作自动跳过，不影响其余；
- 手机端暂仍是 idle/think/talk 三态（素材打包体积考虑），要同步再加。

## 0.9.0-dafeiyu.15 —— 形象小窗：默认右侧 + 可拖动

- PC 聊天页的形象小窗默认贴**右上角**（会话列表在左、输入框在底，都不挡）；
- 支持按住拖动换位置，位置记在 `localStorage`（`drc.avatarWidgetPos`），刷新后保持；
- 双击小窗回到默认位置；窗口缩放时自动夹回可视区；
- 点按暂停/继续保留；手机端本来就是右侧可拖动，这轮只改 PC。

## 0.9.0-dafeiyu.14 —— 形象接入聊天页 + 自动切动作 + 手机端

- **聊天页形象小窗**：左下角 132px 的鲸鱼娘 sprite，点一下暂停/继续；
- **按 agent 状态自动切动作**：干活 → 动脑（think）；回复到达 → 讲话（talk，2.5 秒）；空闲 → 待机（idle）；
  状态来自新路由 `GET /api/dsh-remote-dafeiyu/avatar/state?sessionId=`（`agents.get(id).status`）；
- **协议**：`@dsh-remote/protocol` 升到 `67149a6`，新增 `cmd.avatar_manifest` / `cmd.avatar_sheet`
  （手机端可按需拉 webp；PC 走回环 HTTP）；
- **手机端**：悬浮鲸鱼升级为 8 动作素材里的 idle/think/talk 三态（新 webp 替换旧的占位图），
  消息到达自动切讲话、跑任务切动脑、其余待机；ui-test 增加 talk 窗口判据；
- 判据：avatar 单测 4 条（含协议能力 manifest/sheet/非法 id/缺目录）+ 全量 813 项（796 通过 / 17 跳过）。

## 0.9.0-dafeiyu.13 —— 虚拟形象（8 动作 sprite）

- 「大肥鱼 → 形象」不再占位：播放 8 个动作的 sprite 动画（待机/讲话/动脑/蹭得累/吃饭/打盹/跳舞/偷吃），
  动作按钮切换、24fps 循环、可暂停；
- 素材管线：原始 8×6 序列帧 PNG（每张 ~40MB）转成 `manifest.json` + 8 张 webp（~1.5–2.6MB），
  落在 `storages/dsh-remote-dafeiyu/avatar/`；
- 宿主新路由：`GET /api/dsh-remote-dafeiyu/avatar/manifest` 与 `/avatar/sheet?id=<动作>`（只读、回环、
  id 白名单 + 路径穿越防护、长缓存）；
- 客户端只改 `background-position`（800%×600% 背景网格），不重建 DOM；
- 判据：avatar 单测 3 条（正常解析/非法动作与路径过滤/缺文件降级），全量 812 项（795 通过 / 17 跳过）。

## 0.9.0-dafeiyu.12 —— 提示词推送按钮

- 设置页「派活助手」「小云雀」两个分栏各加一颗 **「推送到所有在线会话」**：把对应提示段用
  `ctx.agents.list()` + `agent.inject()` 注入每个在线会话（不唤醒、下一轮可见），解决“常驻会话
  拿不到后注册的系统提示段”的问题；
- 推送文本带「【系统推送·大肥鱼插件】」前缀，避免被当成用户发言；返回“已推送 N/M，失败 K”；
- 新路由 `POST /api/dsh-remote-dafeiyu/guidance/push`（`which: subagent|xyq|both`，要 `x-drc-pair`）；
- 提示文本单一来源：`src/subagents/guidance.ts` / `src/xyq/guidance.ts`；