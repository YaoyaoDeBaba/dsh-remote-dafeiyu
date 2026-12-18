---
name: dafeiyu-plugin-dev
description: 给「大肥鱼」DSH 桌面插件（dsh-remote-dafeiyu）新增工具/域/路由/skill 的施工契约：bundle 形态、src/<域> 目录与 ports 边界、工具定义形状、软探测注册、配套 skill 与 guide 兜底、node:test 判据与跨端 parity、发版几步，以及多个 agent 同时改这个仓库时哪些共享文件不能各碰各的。要往这个插件里加工具、改接线、发新版，或与别人的 agent 并行改同一仓库时，先加载本 skill。
---

# 大肥鱼插件：给「下一个加工具的 agent」的契约

> 读者是**下一个要往 `dsh-remote-dafeiyu` 里加工具的 agent**，不是最终用户。
> 每条规则后面挂着它防的事故；能定位的都给到文件行号，去现场读比读这份摘要有用。
> 之所以写这么细：接下来会有多个 agent 并行加工具。没有统一形态就会各写一套、互相改同一个
> 文件打架、发版步骤不一致——这份就是那套形态。

## 0. 四条红线（先记住，其余都是细节）

| 红线 | 它防的是什么 |
|---|---|
| 这是 **bundle**，不是源码仓直跑 | 市场按 git commit 装机、装机时**不跑构建** ⇒ `dist/bundle` 必须入库（`README.md` 构建段、`.gitignore` 的 `!/dist/bundle/`） |
| **永远不导出 `inject`（连 `optional` 也别写）** | 写了 `required` ⇒ 缺服务就整行不激活；写成 `{required:[],optional:[…]}` 更糟——宿主上实测 `fiberPhase:"pending"` **永远不激活**（2026-11-13 dsh-selfloop 0.3.1 踩中）。正确姿势是**完全不导出 `inject`** + `ctx.get?.("tools", true)` 软探测，大肥鱼就是这么做的（`cordis.patch.yml:3-5`） |
| 对外能力**只经 `src/ports/index.ts`** | 只有 `platform/` 与 `shell/` 允许 import `@deepseek-ai/*`；`core/` 只认端口形状，否则那层"可测性契约"当场失效（`src/ports/index.ts:1-20`） |
| 一人一个 `src/<域>/` | 并行 agent 互改同一文件＝互相覆盖，事后没人说得清跑的是哪一版 |

## 1. 加一个工具：七步（照做，别跳）

1. **建域目录** `src/<域>/`，先写 `types.ts`：工具层与 service 层**共用同一份形状**（`src/sprite/types.ts:1-6`：schema 说支持 `mode`、service 却没转给页面，这是真出过的缺陷）。
2. **写 `service.ts`**：活在这里干；它对内核只用 `ports` 形状。
3. **要给人用再写 `routes.ts`**：一条回环路由，`kind:'exact'`，记得 `hostIsLoopback` + CORS（模板 `src/sprite/routes.ts:19-40`）。
4. **写 `tools.ts`**：`buildXxxTools(service) => Array<Record<string, unknown>>`，形状见 §2。
5. **写 `start.ts`**：用 `ctx.get?.('tools', true)` **软探测**注册（模板：`src/sprite/start.ts` 里「工具注册」那一段、`src/memory/start.ts:45-56`）。
6. **同时做配套 skill**：`assets/skills/dafeiyu-<域>/SKILL.md` + `references/`；工具里再留一个 `<域>_guide` 读**同一份正文**当兜底（`src/sprite/skill.ts` 的 `readSpriteSkillBody`）。两份文案必漂，只能有一份真源。目录放对就会被打包时一起铺到 `<dshHome>/skills/`（`references/structure.md` §7）。
7. **补测试**（`references/testing.md`）→ 跑 `pnpm typecheck && pnpm build && node --test "dist/tests/*.test.js"`。

**接线整段包 `try/catch`**，失败只留一行中文日志：`src/index.ts:1575-1580` 是照抄模板
（`startSprite` 那段），`stop()` 里同样一句 `spriteHandle?.stop()`（`src/index.ts:1697-1702`）。
—— 防的是：一个新工具起不来，把远控主链路一起带走。

## 2. 工具定义：六个键，缺一个就不算完

| 键 | 要求 | 依据 |
|---|---|---|
| `name` | `<域>_<动作>` 蛇形，全仓唯一 | `sprite_prepare`、`record_memory`、`recognize_image` |
| `description` | **自解释**：口径、默认值、两档参数哪档生效、什么情况别调，全写进去 | `src/sprite/tools.ts:49-62` |
| `parameters` | JSON Schema 子集（`type/properties/required/enum`），枚举从 `types.ts` 取 | `src/sprite/scan.ts:16-21`（三处必须等价） |
| `output` | `{ schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }` | `src/sprite/tools.ts:68-71` |
| `timeoutMs` | 明确给数（快工具 15s，要起浏览器/子进程的 240s 量级） | `src/sprite/tools.ts:131`、`src/memory/start.ts:63` |
| `execute` | 返回**字符串**（JSON 或 markdown）；出错 `throw` 带中文原因，模型会转述给用户 | `src/xyq/tools.ts:1-7`、`src/xyq/tools.ts:49`（签名 `execute(args, exec)`，需要会话 id 时用第二个参数） |

参数**传了但没被识别**的键必须显形（`ignored[]`），不许静默吞掉——`src/sprite/tools.ts:35-39`。
这条是 `.57` 那次"高级档参数静默失效"的判据，别重犯。

## 3. 软挂载纪律（本插件最核心的一条）

- 每个内核面都软探测：`tools`、`webServer`、`systemPrompt`、`agents`、`skills`。
- `ctx.get?.(name, true)` 的**第二个参数必须是 `true`**（可选）。否则宿主没登记这一面时会**抛**：
  `src/subagents/start.ts:220-229` 记的就是 0.9.0-dafeiyu.6 栽在这里——异常冒到外层 `try`，
  两条路由一条都没挂上，表现是 `/api/.../subagents` 回 401。
- 失败必须写 `probe[key] = '原因'`（`Record<string, string>`，见 `src/sprite/start.ts:33-38`）
  **+ 一行中文 log**。判不出原因的那次排错，比功能缺失贵得多。
- `stop()` 幂等；注销/停机抛错只吞不抛（`src/sprite/start.ts` 末尾的 `stop()`）。
- 别用 `provide()` 冒充"服务在"：`provide` 无条件执行，`src/index.ts:15-16` 写明理由。

## 4. 并行协作：三个共享文件 + 五处禁地

| 共享文件 | 只在什么时候动 |
|---|---|
| `src/index.ts` | 接你这个域的那一段（import + try/catch + stop）；别重排别人的 |
| `src/ports/index.ts` | 真的需要新端口时；只加可选方法（`?:`），不改已有签名 |
| `package.json` | 版本号；加依赖前先问一句（bundle 会内联它） |

**动这三个之前必须在对话里说一声，改完立刻 `pnpm typecheck`。**

禁地：别人的 `src/<域>/`；别人的 `assets/skills/dafeiyu-<域>/`；`assets/sprite/sprite-tool.html`
（约 290 KB（295,994 字节），别人在用——要改只动 `SCAN-PRIMITIVES-BEGIN/END` 之间并跑 parity，见 `references/testing.md`）；
`dist/`（手改会被下一次 `pnpm clean` 抹掉）；`market/index.json`（发版那一步才动）。

## 5. 发版（细节在 `references/release.md`）

**先看这一句：同一时间只有一个「发版人」，其余人只交分支，不发版。**
你如果只是加工具：开分支 → 跑绿 `pnpm typecheck && pnpm build && node --test` → **`git checkout -- dist/`** →
不升版本、不打 tag、不碰 market 和 profile pin → 推分支 + 报"分支名/改了什么/测试尾部/动没动共享文件"。
为什么：版本号、构建产物、market 索引、profile pin 都是全局单例，并行必撞（细节见 release.md §0）。

改版本 → `pnpm build` → commit（`build: <版本>`）→ `git tag v0.9.0-dafeiyu.N` → push 分支与 tag →
跑 `%TEMP%\add-market-version.mjs` 更新 `market/index.json` 并提交（`market: <版本>`）→
改 profile pin（`C:\Users\htsd\.dsh\profiles\desktop\package.json` 的 git sha）→ `pnpm install`。
**别自己重启宿主**——用户在跑别的会话，重启要交给用户。

## 6. 不要做的事

- 别把 PowerShell/平台相关脚本塞进这个 npm 包（`package.json:39-46` 的 `files` 只有
  `assets/copy/dist/bundle/cordis.patch.yml/icon.svg/locale`；`.ps1` 是**运行时**生成到 profile 目录的，
  见 `src/sprite/orphans.ts:102`）。
- 别在 `dist/` 里手改：`scripts.build` 第一句就是 `pnpm clean`（`package.json:65-67`）。
- 别把明文自由文本写进手机中继的状态摘要——那是零知识边界上唯一的明文业务面，
  字段只能是时刻/布尔/非负整数（`src/core/runtime.ts:1185-1199`）。
- 别为了性能数字好看删掉已有展示逻辑：`tests/client-bundle.test.ts` 有大半断言钉的是
  "界面上该显示什么"（如 `:2809-2829` 的按钮文案），删了就是红。
- 别为了让判据变绿去改判据；也别在判据里写死"本应等于包名"的字符串——
  `scripts/bundle-plugin.mjs` 的注释记着这条（写死之后包名一改，判据和实现一起漂）。

## 7. 什么时候读哪篇

| 文件 | 什么时候读 |
|---|---|
| `references/structure.md` | 不确定一个文件该放在哪层、bundle/patch/profile 怎么挂载、skill 怎么铺到用户目录时 |
| `references/authoring.md` | 正在写 `tools.ts` / `start.ts`，想知道字段怎么填、描述怎么写、注释写什么时 |
| `references/testing.md` | 要写判据、要跨端对拍、跑测试前、测试红但看不出为什么时 |
| `references/release.md` | 准备发版、改版本号、更新 market 与 profile pin 时 |

## 续跑会话必须透传 agentPreset（2026-11-20，血泪）

`agents.resume({ resumeSessionId, agentOptions })` 的 `agentOptions` 里**必须带 `agentPreset`**（从会话 header 取），
否则续起来的 agent 会掉出 `ptc` preset：模型的工具表从 `[run_code]` 变成「插件注册的那一批」，
在用户看来就是「shell / 文件工具被平台收走，只剩插件工具」——转生写不了文档、任务干不下去，只能重启。

- 取证方法：读该会话日志里 `request/header` 事件的 `data.header.tools`；正常应只有 `run_code`。
- 任何走 `ensureRunnable` 的路径（群投递、手机发指令、转生）都会踩；改这类代码时先看一眼这条。
- 已经在跑的坏 agent 只能靠重启重建，改代码救不了现成的那一个。

## 近期口径（2026-12-18 更新；0.9.0-dafeiyu.225–232 实操）

### 发版链（现行）
1. 改 `package.json` 版本 + `CHANGELOG.md` 条目 → `pnpm build`。
2. 全量测试：`node --test --test-force-exit --test-reporter=tap dist\tests\*.test.js`（Windows cmd 通配可用；**必须 `--test-force-exit`**，否则 codex-service 等文件测完会挂住不退）。
3. `git commit` → `git tag v0.9.0-dafeiyu.N` → `git push origin main` + push tag。
4. 改 `C:\Users\htsd\.dsh\profiles\desktop\package.json` 的 `dependencies["dsh-remote-dafeiyu"] = git+...#<新 sha>` → 在 profile 目录 `pnpm install` → 核对装上的 `package.json` 版本。
5. `pwsh -NoProfile -File C:\Users\htsd\.dsh\cos-publish\publish.ps1`（COS-pkg 桶只留最新版、自动清本地旧 tgz；自检应全 200）。
6. 告诉用户重启 DSH——**别自己重启**。
7. `market/index.json` 也要补一条：`node %TEMP%\add-market-version.mjs market/index.json <版本> <epoch> <commit全sha>`。
   ⚠️ 223–232 曾漏更，2026-12-18 已补齐（commit 21e33ae）；以后每次发版顺手补，别让索引停在旧版。

### 三兄弟（dafeiyu-vision / dafeiyu-avatar / dafeiyu-dev-kit）发版
- `npm test`（= build + 测试）→ bump 版本 → commit → push 各自分支（vision/avatar 是 `feat/route-auth-212`，**不是 main**）→ profile pin 改 `git+...#<新 sha>` → `pnpm install` → COS `publish.ps1`。
- 装好之后 grep 一眼已装 `dist/bundle`（esbuild 会把中文转成 **大写** `\uXXXX`，直接 includes 中文会 false）。

### 测试坑（flaky 与联动）
- 全量并发高负载下偶发 flaky：`handoff.test.ts` 的时序闸、`pill-isolation.test.ts` 的 retry 计数（expected N / actual N+2~3）；判法=单跑该文件（`node --test --test-force-exit dist\tests\<file>`）过就按 flake 记。
- 动路由/分栏要同步更新：`tests/route-auth-212.test.ts`（动态路由清单）、`tests/pill-isolation.test.ts`（注册计数 57 / 异常路径 12 等）、`tests/client-bundle.test.ts`（分栏标签顺序）。

### 功能/设计口径（本轮定稿）
- 设置页分栏：`肥鱼远控 / 肥鱼人设 / 肥鱼派活 / 肥鱼拉群 / 肥鱼搜索 / 燃烧吧肥鱼 / 肥鱼Avatar / 肥鱼识图 / 肥鱼做梦 / 序列帧`；「肥鱼写需求」分栏已撤（`src/request/` 模块保留、无 UI 入口）。
- 网页版（白嫖豆包/Gemini）归「肥鱼搜索」：`src/websearch/web/`；路由 `/api/dsh-remote-dafeiyu/websearch/web/{status,login,ask}`；工具 `web_ai_status` / `web_ai_login` / `web_image_gen`；登录态在 `~/.dsh/storages/dsh-remote-dafeiyu/webvision/<site>`；肥鱼识图只留外挂模型（`freeDoubao`/`webSite`/识图 `web-*` 协议已删）。
- 燃烧模式（原 dsh-closed-loop）在主插件 `src/burn/` + `src/client/burn-dock.ts` / `burn-tab.ts`：4 路由 state/toggle/status/runs；节点表共用 `src/client/burn-nodes.ts`（准备/调查/定稿/执行/收尾 5 组 19 个非 gate 节点，`-rN` 取最新轮、`-gate` 隐藏、`optional` 条件节点、未登记落「其他」）；多会话并发：selfloop 按会话写 `active-runs/<sessionId>.json`，`/burn/status?sessionId=` 按会话取自己的 run（legacy 单指针 active-run.json 仅兜底）。
- 扩展白名单 `src/extensions/registry.ts`：旧 `selfloop` 条目已删，换成 `builtin:true` 的 `burn`（燃烧模式）：面板「已启用（内置）」、无按钮；动作回「已内置…」不改盘不跑 pnpm；`EXTENSIONS` 的 `gitUrl/commit` 变可选（builtin 条目没有）。
- vision 设置页「肥鱼做梦」= `src/client/xyq-panel.ts`：5 张 toolCard（通用 / 小云雀 / 即梦·画布 / Tripo 3D / OpenBone），别再塞回混杂卡片；判据 `tests/xyq-panel-cards.test.ts`。
- selfloop（`D:\work\dsh-selfloop`，harness 实时读仓库、改完不用重启 DSH）：
  - 双顾问并行 `advisor-dual.mjs` / `advisor-merge.mjs`：stages.advisor=豆包 / advisorGemini=Gemini / advisorMerged=两路合流；prompt 只吃前四段（reality/domain/frontier/env）互不可见；`advisor.mjs` 支持 `--site/--stage/--out`；`extractSteps` 三档（编号式≥3 只认编号 → 「短标签：正文」→ 段落兜底，表格行/图片 caption/细节小节不当步骤）。
  - 2.5-decide 新规矩（2026-12-17 用户拍板）：`criteriaVerdict` 从 `verify.measured/ manualEvidence/ manualSignoff / review.vsCriteria` 算判据达标；**全部达标 → 直接 stop（不问用户）**；**有判据不达标/没量 → 必须问用户是否下一轮**（`next-round.question-rN.json` → 跑 `step` 等用户 exit 11 → 用户回答后写 `next-round.answers-rN.json` + `decide.json{askedUser:true, action 与用户选择一致}`；`askedUser/答案/一致性` 由 `decided` 闸核）。轮次不再受 budget.maxRounds 封顶（`plannedRounds`：decide=next 自动多排一轮，硬上限 50 仅防失控；maxRounds 只是旧起始排程字段）。
  - 2.6-knowledge-rN / 2.7-absorb-rN 触发：`budget.resupply !== false`（默认 true）+ 本轮 decide=next（带 nextRoundOrders）；decide=stop 时 status-json 标 skipped（悬浮窗「补调研 — / 下一轮 —」）。
  - 顾问闸：1.3e-advisor（program 节点）要求两路 rawText/≥3 steps/≥2 inputsFrom + 合流产物都在；单路不完整只补跑那一路。
