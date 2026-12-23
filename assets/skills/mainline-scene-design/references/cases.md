# 逆瀑归殿 · 从草图查到实录

根目录 `E:\2-3本地服`。下表编号用 `node $tool doctor 编号` 取得本机绝对路径与 SHA8。机器索引 [files.json](files.json) 含各件相对路径、字节与完整 SHA256。历史档案仅供参考，交付日的实际主干另读。示例没有安装要求。

| 目的 | 存档与结果 |
|---|---|
| 接需求 | brief、seed、route、roadmap 对照玩法、审美、工艺和计划。m0 看三折四台，m1a 看首弯 |
| 灰模变建筑 | gate + context + camera + project → atlas，before / after 对比梁与门洞顺序。r2 复盘制作 |
| 定风格 | style、styles、textures 看七地貌六岩面及派生关系。sources 对应完整依赖。preview、template、catalog、editorGuide 交环境线 |
| R3 地貌 | R3-approved、R3-compare、R3-cliff、R3-gate 看暖地冷岩。R3-wide、R3-four、R3-follow 看空间。R3-flow、R3-fords 核水。R3-nav 对 classes |
| M2–M4 | m2a、firstgate 看首区，m2b、zones、banks 看开门雾区与崖边，m3、m4 看重进与重复结算 |
| M5 | m5a、M5b-takeover、M5b-auto、M5b-empty、M5b-borders 区分操作。m5gains、m5repeat、m5restore、m5stop 看收益与中断。film 快览，autoFilm 原速，hand 为原始索引 |

## 可复核的结果

- `_镜像/主线关卡-T0139/M1c-R3/` 下 R3 ZIP 77769300，清单 84CB38BC。evidence/verified.json 记录 14,191 次往返采样、969 次涉水、743.217 m 实走。规划弧长 373.967 m。常规档区域差分中干地变化 2,795,288 像素、岩面 2,924,481，湿区、区域外与深度差异均 0。现场变动需复测。
- 同镜像 M5b ZIP 526D2EB8，清单 AB40C865。32 前端、5 后端，含 R3 的 24 个同字节资源及接入玩法的 river.js。readback 看同源挂载与依赖，accept 记录 742 条通过、contracts 记录 74 条通过，分开看，不能相加当唯一用例数。实际生产只一张图。
- `case` 重新逐格核 160,000 格，原始位图 3087304F，分类 CD370156，地表 8001EAE9，导航文件 0DB57C93。start → gate-1 → gate-2 → gate-3 → gate-4 的可达位图为 9D637316 / A788235B / 984C44E5 / 3087304F / 3087304F。最后两帧同可达域，首通只在后一帧。
- 固定运行 start 自动下令 4 次，8 营中 5 营入圈、2 营到账、余 18 怪。edges 手动发原生命令 7 次，0 自动，余 24。empty 无小营，四次免额首杀。audit 说明 T-0161。不能把三次录像拼作一次。
- 本例使用桌面隔离，不证明安装、真机、正式平衡或全局放行。T-0169 读取时后端 server.mjs 已与 M5b basedOn 不同。重用先按 doctor 的实际差异与主程重核。

## 常用路径

以下相对于项目根，按编号选读。更多旧脚本与试验条件看 [工具说明](tools.md)。

| 编号 | SHA8 | 文件 |
|---|---|---|
| m0 | F62CF33F | `_归拢/收件箱/T0139-M0-幽冥血海-三折四台-手机竖版-20261222.png` |
| m1a | 1196E3DD | `_镜像/主线关卡-T0139/M1a/shots/M1a-01.png` |
| r2 | 28BEBB4C | `_归拢/收件箱/经验-T0139-M1b-R2-地形水系与现场建筑制作-20261223.md` |
| preview | 5A416228 | `_资产/环境编辑器/T0155-R3-逆瀑归殿-20261223/index.html` |
| editor | FEA63B4F | `_镜像/主线关卡-Astra/T-0155-R3/payload/resource/scene-env-editor/editor-standalone.html` |
| art | CF74F605 | `_资产/环境编辑器/T0155-M1c-逆瀑归殿-20261223/catalog.json` |
| template | 8F87A80A | `_资产/环境编辑器/T0155-R3-逆瀑归殿-20261223/逆瀑归殿-寒崖斧劈.template.json` |
| compiler | 737C4F86 | `_镜像/主线关卡-T0139/M1c-R3/tools/export.mjs` |
| rzip | 77769300 | `_镜像/主线关卡-T0139/M1c-R3/T0155-M1c-R3-逆瀑归殿-寒崖斧劈-合版候选.zip` |
| review | 684EE62A | `_镜像/主线关卡-T0139/M1c-R3/复核说明.md` |
| R3-four | 359B0EA0 | `_镜像/主线关卡-T0139/M1c-R3/shots/R3-four.png` |
| R3-flow | 90E0B6D0 | `_镜像/主线关卡-T0139/M1c-R3/shots/R3-flow.png` |
| R3-fords | 7223EF7E | `_镜像/主线关卡-T0139/M1c-R3/shots/R3-fords.png` |
| R3-gate | 230B0EF1 | `_镜像/主线关卡-T0139/M1c-R3/shots/R3-gate.png` |
| R3-cliff | 1A726464 | `_镜像/主线关卡-T0139/M1c-R3/shots/R3-cliff.png` |
| R3-nav | 7A2E75FB | `_镜像/主线关卡-T0139/M1c-R3/shots/R3-nav.png` |
| m2b | 5E984182 | `_镜像/主线关卡-T0139/M2b/shots/M2b-gates.png` |
| m3 | 06635F3C | `_镜像/主线关卡-T0139/M3/shots/M3-restore.png` |
| m4 | 432B8BE8 | `_镜像/主线关卡-T0139/M4/shots/M4-repeat.png` |
| m5a | ACC0E8D5 | `_镜像/主线关卡-T0139/M5a/shots/M5a-takeover.png` |
| mzip | 526D2EB8 | `_镜像/主线关卡-T0139/M5b/T0139-M5b-正式怪物与全链验收-候选.zip` |
| replay | 87D682FF | `_镜像/主线关卡-T0139/M5b/transfer/复验说明.md` |
| topology | B9DF9932 | `_镜像/主线关卡-T0139/M5b/evidence/topology.json` |
| start | 25434B31 | `_镜像/主线关卡-T0139/M5b/evidence/M5b-start.json` |
| edges | 38F58CC8 | `_镜像/主线关卡-T0139/M5b/evidence/M5b-edges-full.json` |
| empty | 1CDA5AFA | `_镜像/主线关卡-T0139/M5b/evidence/M5b-empty.json` |
| M5b-journey | 989524D8 | `_镜像/主线关卡-T0139/M5b/shots/M5b-journey.png` |
| M5b-borders | B85C628B | `_镜像/主线关卡-T0139/M5b/shots/M5b-borders.png` |
| M5b-elapsed | 09EA80FF | `_镜像/主线关卡-T0139/M5b/shots/M5b-elapsed.png` |
| M5b-recover | 6C536A2B | `_镜像/主线关卡-T0139/M5b/shots/M5b-recover.png` |
| M5b-density | 6D1E43FC | `_镜像/主线关卡-T0139/M5b/shots/M5b-density.png` |
| film | 6917B06C | `_镜像/主线关卡-T0139/M5b/shots/M5b-4x-review.mp4` |
| hand | F49709A7 | `_镜像/主线关卡-T0139/M5b/transfer/hand-off.json` |
| audit | 366311D5 | `_归拢/收件箱/待派-T0161-AttackMove警戒索敌与接战语义缺口-20261223.md` |
