# 编辑器、场景导出和宿主联调

## 1　选择正确的编辑入口

在项目根执行 `node $tool doctor`。先查实际字节，再选工作副本。本机游戏资源由 `_local3d/client/resource/` 服务，后端业务真源为 `_work/server3d/`，共享配置由 86 经 8034 代理。以下编辑器与独立场景候选分别版本化。

- 环境编辑器主干入口 `http://127.0.0.1:8920/resource/scene-env-editor/editor-standalone.html`。T-0169 核实时 HTML 为 0346F953，main.js 为 1B0220F4。T-0155 接收候选对应 FEA63B4F / A483E486。主干缺新模板时，从 `_资产/环境编辑器/T0155-R3-逆瀑归殿-20261223/index.html` 点击「打开编辑器候选版」，用隔离个人浏览器。不要覆盖项目共享槽。
- 选择模板 → 逆瀑归殿 → 输入新图名 → 从模板新建。保留原幽冥血海模板。也可在支持该版元件的编辑器导入同目录 `逆瀑归殿-寒崖斧劈.template.json`。核对 v4、sizeM=100、foundation 的 bloodriver@3 与 river-terraces@3、23 项引用。另存为新地图，编辑前先导出原副本。改旧场景先从原编辑器导出，核对版本后再导入副本。
- 先核基础层，再用血海目录地貌与布景局部落笔，分别调植被、天幕、主光、倒影、流向和檐光。切栏目只换选材。对每笔检查撤销和重做后的构图。河谷骨架固定 100 m，环岛潮位、尺寸和瀑口工具不能改造它。改变山路或门线要回到[路径与地形](terrain.md)的源码和导航阶段。T-0151 不用一笔浅水替代整套水材质。
- 存为个人模板、导出模板 JSON 或导出地图 JSON，按用途选一种。清空预览后在新副本回导，核日志笔序、元件 ID、全局项、来源与机位。检查完整渲染、低档、同镜头差分。设计文档携带骨架与笔迹，交给环境线保管。正式编辑产物只走所属主干通道。上线游戏还要生成下表运行时依赖。
- 关卡数值编辑器 `http://127.0.0.1:8912/`，v3 读 `GET /config`。有共享修改授权才使用编辑器保存 `POST /api/level-config` 并复读版本。旧 `/api/levels` 不代替新版。8913 查角色预制体、8910 查掉落。营地门序另看[关卡规则](gameplay.md)。不要在分支存一份当前正式表。

## 2　生成新游戏候选

1. 以本线新的业务工作位为根。读取 `_镜像/主线关卡-T0139/M1c-R3/tools/export.mjs` 和 `release/payload/resource/scene-bloodriver/`。旧脚本会建目录并写文件，禁止在归档目录原地执行。只复用获准的本线源码和导出逻辑。先改场景路径、ID、标题、比例、出生、终点、各站与检查点、门轴、保留位、河槽、高度和断言。不要复制主干基建、受保护配置或整份后端。
2. 参考脚本从 `../client/resource/scene-bloodriver/land.js` 读取模块，输出相对**当前工作目录**。仅当新工作位已备好上述源码、改写后的导出器和空 evidence 目录，才在新工作位运行 `node tools/export.mjs`。原脚本不处理任意编辑器 JSON。先把批准的改动落实为可回放的骨架、种子、摆位与材质绑定。
3. 打开落盘文件，逐一核对下面的相对路径、单位和 ID。只向主程提交两条索引增量和对应 basedOn。主干当前索引中其他地图与默认 etu 保留。

| 产物（相对 resource/） | 读回要求 |
|---|---|
| `scene-<id>/index.html`、运行模块、art | 装载后返回 `window.__ENV`。按宿主相机 setCamera、render，交同帧 colorCanvas 和 RGB24 depthCanvas。surfaceAt、heightAt、normalAt、project 与支撑同步。dispose 回收章节、纹理和上下文 |
| `lab/maps/<id>.json` | lab-map/1，map.w/h、cellPx、pxPerMeter、worldOrigin、derivedFrom、spawns.player、nav 和 from 指向同版 |
| `lab/nav/<id>.nav.json` | lab-nav-bitmap/1，map 坐标，cols/rows、origin、mapW/H、walkableCells 和 dataBase64。按格回算 |
| `lab/scene.<id>.json` | lab-scene/1，map、spawns、polygons 与正式地图一致 |
| `lab/scenes/<id>.scene.json` | lab-scene-adapter/1，entry、hook、sceneFile、navFile、unitMap、host 相机、depth 遮挡、surfaceAt 和生命周期 |
| `lab/maps/index.json`、`lab/scenes/index.json` | 前者 maps 增 id/file/title/verified，后者 scenes 增 id/title。增量在 evidence/rows.json |
| 本线 evidence | path.json、classes.bin、export.json、读回、截图、失败样点和命令。重开后用 `plan --map … --nav …` 验设计点位，再独立从真实几何核分类 |

## 3　装载、运行与交付

先读 `_归拢/规范/场景接入-生产与消费分工-20261202.md`。游戏端经 labSceneLoad → setFloor → 导航位图。以环境 ID 检查实际命中的描述符、支撑与导航，避免默认回退。候选隔离挂载只在本线获准的标签页和测试账户进行。直接访问未安装的 URL 会缺文件。

```powershell
$base='http://127.0.0.1:8920'
$api='http://127.0.0.1:8034'
(Invoke-WebRequest -UseBasicParsing "$base/resource/lab/scenes/index.json").StatusCode
(Invoke-RestMethod "$api/config") | Select-Object version,battlePrefabsVersion,levelsVersion,dropVersion,battleVersion
$url="$base/_dev/lab3dOnly.html?api=$api&environment=bloodriver&sceneScale=1"
```

R3 在独立 Edge 上按 test/mount.mjs 提供白名单，禁止登录或游戏写入。已安装且允许取证时，桌面用 `node _work/tools/localShot.mjs --url $url --out _shots/新编号.png --wait 13000`，核对渲染器 sidecar。M5b 隔离复验另加 `&dropkill=0&drops=0&clickmove=1&god=0&mainline=m5b`，防逐怪入账和实验抽奖。按 [工具说明](tools.md) 接测试库，不要让验收交易碰真服。真实设备证据按[清单](checklist.md)另取。

候选与安装分开报告。场景单包 R3 和带玩法的 M5b 二选一。环境编辑器另包。合并前对照当前 host 的完整 SHA256、主干判据和回滚。任何漂移都先由主程对照差异，重建基线后再验，不把归档覆盖回去。
