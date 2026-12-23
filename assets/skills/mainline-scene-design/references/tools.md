# 工具与数据契约

## 直接运行

本地 Node 24.14.1，内置模块，PowerShell 工作目录 `E:\2-3本地服`。默认只读，不接服务器。仅 init 和 --out 创建新目录，只接受根下 `_临时` 的全新一级普通子目录，拒绝覆盖。备份冻结时不用它们。

```powershell
$K=(Resolve-Path '.dsh/skills/mainline-scene-design').Path
$tool=Join-Path $K 'scripts/scene.mjs'
node "$K/scripts/test.mjs"
node $tool doctor
node $tool doctor m0 editor preview R3-four M5b-borders
node $tool plan "$K/assets/plan.json"
node $tool init _临时/青岚原案
node $tool plan _临时/青岚原案/plan.json --out _临时/青岚走线01
node $tool case --out _临时/逆瀑复看01
$L='_镜像/主线关卡-T0139/M5b/release/payload/resource/lab'
node $tool plan _临时/逆瀑复看01/sketch.json --map "$L/maps/bloodriver.json" --nav "$L/nav/bloodriver.nav.json"
node $tool trace _镜像/主线关卡-T0139/M5b/evidence/M5b-start.json
```

- `test.mjs` 内存自测，包括错误门序、斜穿、跨行、锁区、出生被占、队形、位图往返和离圈后接战误判。没有镜像时也能跑示例。
- `doctor` 校验 [89 个档案](files.json) 和两份 manifest 内的 62 个载荷条目，比较本机主干。same 与候选相同，baseline 与封包基线相同，absent 缺件，other 为其他版本。drift 单列重基风险。传编号仅核指定文件并输出绝对路径。当前安装差异不影响档案校验结果。缺镜像先按[案例](cases.md)从备份定位；不要修改摘要绕过校验。
- `init` 复制任务卡与三段练习。`plan` 对变宽折线和矩形做格心近似。青岚渡折线 168.415 m，三态可达 1975 / 4000 / 5916。指定 --map 和 --nav 后用实际静态位图替代近似地形，不再套 features。位图只区分通行和阻挡，高程来自草图。参数必须成对且与草图同 ID、比例、出生、尺寸、全图零原点。位图行优先低位在前，含精确字节数和可走数检查。
- `case` 先核 R3/M5b 清单、载荷与实证，再从冻结的 land、course 和 route 模块重算全图支撑、分区及雾。另与实录五帧比对。不读测试库。带 --out 多出 `sketch.json`，供挪点和配对验证。此文件为采样线与规划点，不含真实地形和材质，独跑近似图不会重建 R3。
- `index.html` 独立离线，选开门数、切雾、看半径、点击查格、对比规划与真实轨迹。`report.json` 记录 SHA256、地类计数、坡角、四向/八向、各点首次可达区与反例。issues 需查，notes 是提醒。退出码 0 代表所选检查无硬错误，1 为调用、输入、存档或执行错误，2 为检查发现问题。地形页和工具不替代游戏碰撞体、实时镜头、交易与设备实测。
- `trace` 输入 M5b/test/driver.mjs 格式的 tracking、track、events、last.camps 和 native.picked，默认 100 px/m，异图可指定 `--scale 80`。用 spawn.bodies 关联 uid，按 world_ms 对齐事件。centreM 为全程到营心的最短距离，pickedM 为实际选敌时最近距离，null 表示无匹配。engagedSamples 只表入圈窗口里的玩家接战，unknownPicks 需另追。autoOrders 只数自动发令，nativeOrders 包含手工下达的原生 3 号命令。paid 是获益小营数，debits 另计扣次。

## scene-sketch/1 字段

直接改 [plan.json](../assets/plan.json) 的副本。距离用地图米，横轴向右、纵轴向下。支持单层、顺序解锁，格网最大 200 万格，每边 2–4096 格。

| 字段 | 用法 |
|---|---|
| schema / id / title | 固定 schema，稳定 ID，显示名 |
| size / cell | [宽,深]，格边长，必须整除。正式位图取 cellPx/pxPerMeter |
| zones / gates | 1–12 个不重名区。每相邻两区一门，按顺序填 [中心X,中心Z,宽,深]，面向地图轴。旋转门需换真实掩码 |
| path | [X,Z,脚底高,半宽]，首尾为出生与目标，坡度按相邻点纵剖面算 |
| features | id、kind、rect。矩形与门同格式。shallow 只改可走带，deep、solid、cliff、void 切断。无特征用 [] |
| anchors | 唯一 id、kind 为 camp/chest/keeper，zone 从 1 起，at 为 [X,Z]，range 为半径。营地可填 offsets 相对营心的每只 [ΔX,ΔZ]。按半格步长查直线。无点位可先用 [] |

## 借用已有工具

先用 `node $tool doctor compiler pack grey reference review replay driver` 找绝对路径。R3 复核说明给出 test/checksums、handoff、verify 的依赖与旧主干假设。导出器和图集脚本会写文件。改写后仅在本线授权新目录执行。[编辑与导出](export.md) 给出目录和契约。

M5b/transfer/复验说明.md 列了浏览器、私有登录、隔离 SQLite、录制和实钟先后关系。按该说明在新工作位复用工具，先核 test/browser、sandbox、host、tools/shared 中的版本、写入拦截、路径与依赖。禁止在原档直接重跑。隔离已成立后可选 `node test/four.mjs M5b-tour record lv=201`、`node test/auto.mjs M5b-start start record lv=201`、`node test/borders.mjs M5b-edges-full lv=299`。计时恢复要先有前段，正式验收编号见原说明。改图时更新固定 ID、断言和观测点，保留旧版对照。
