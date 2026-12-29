# 本地工作流与文件契约

## 从哪开始

项目使用 Node 24.14.1。离线命令只依赖 Node 内置模块，需支持 `node:zlib.crc32`。不运行安装程序，不访问小云雀。`$S` 指向解压后的 `scene-art-feedback`，`$D` 是本次新建、可写、独立的工作目录。文件使用 UTF-8。将工作目录放在工具包外，避免改变验包清单。下面为 PowerShell 示例。

> **在 DSH 里**：用 scene_art_guide 读本页；用 scene_art_workflow（plan/attach/review/draft/check）和 scene_art_capture（before/control/after）调用同一套脚本，参数、文件契约和边界与下面的命令行完全一致；工具只把工作目录限制为绝对路径，失败回 {ok:false, errorKind, message}。

```powershell
$S = (Resolve-Path './scene-art-feedback').Path
$D = (New-Item -ItemType Directory -Path '../scene-review-01' -ErrorAction Stop).FullName
$W = Join-Path $S 'scripts/workflow.mjs'
$C = Join-Path $S 'scripts/capture-r5.mjs'
Copy-Item -LiteralPath "$S/assets/brief.json" -Destination "$D/brief.json"
```

1. 按实际宿主修改 `brief.json`。`scene` 是识别名，`baseline` 是获准使用的原始版本。`points` 填场景机位 ID、中文名与脚底世界坐标。`zoom` 至少含 100。`models` 只保留获准使用的显示名，不能把案例中的两种模型当作默认双倍生图。模板中的 R5 锚点不可直接套给其它地图。
2. 记录版本。可在 `pins.before`、`pins.after`、`pins.control` 逐文件给出浏览器请求路径与预期的完整大写 SHA256。推荐对存在多份枝干的场景设定材料、几何和入口锁。示例见完整包中的 `example/brief.json`。目录名或版本号不能代替实际载入校验。
3. 每轮使用新目录。新建导出、关联、评审草稿和对照页均拒绝覆盖。脚本失败时退出非零，先查明错位、记录缺失或异常，不执行下一步。

## 获取真正的原始机位

R5 专用 `capture-r5.mjs` 仅连接本机已启动的 `http://127.0.0.1:8986/`，使用无头独立页面，屏蔽跨源与非 GET 请求。可选依赖为 Playwright（实测 1.62.1）与 Chromium 或 Edge。默认按 Node 模块解析和 Playwright 的浏览器配置运行。也可将 `SCENE_PLAYWRIGHT` 指向已安装的 Playwright 包绝对路径，`SCENE_BROWSER` 指向浏览器可执行文件。无需修改浏览器或在项目中安装依赖。

```powershell
# 仅复拍本例时，$R5 为 R5 工作目录，先改用 example/brief.json 的副本以启用本例版本锁。
node $C $D before round3 "$R5/round3/view"
node $C $D control M2
node $W plan $D
```

- `before` 用受信任的快照 `view` 目录，页面外壳与 `view/poses.js` 由当前展示页提供，其他 `view/` 资源只在本次浏览器会话内部替换。缺件则失败，无混搭回退。省略快照参数时采集在线候选。8986 当前展示石道版，复拍第三轮必须指定该快照。`control` 使用展示页 `?base`，可省略这一组。
- 复用其他项目时，请由宿主实现同格式适配器，勿把正式客户端改造为 R5 验收页。固定向 −Z 看，Y 向上，俯角 `pitch`，水平退距 `distance`。相机眼位与脚底的差为 `[0, distance*tan(pitch), distance]`。缩放比例 `k=百分比/100`，垂直视角 `2*atan(tan(fovY/2)/k)`，角度先换弧度。横移同时移动眼位和焦点 X 值。允许查看时横移，成对截图要求复位。其它投影、坐标约定、宽屏裁切或动态跟随相机须单独标定。
- 输出为 `before/frames.json` 及 `before/<at>-<zoom>.png`。`control`、`after` 同形。清单含 `version: 1`、`scene`、`build`、`loaded` 路径到摘要的字典、`frames` 数组。每帧提供 `at, zoom, focus[3], eye[3], view[16], fov, aspect, near, far, foot[3], height, gl, time, pan, sha256`。矩阵取 Three.js 列主序 `matrixWorldInverse`，`foot` 是脚底的 NDC 回投，深度范围 −1 到 1。`height` 来自主地表查询。`time=0`、`pan=0`、`gl=0`，脚底居中。PNG 只含画布，原幅必须符合 `camera.width/height`。每个机位与缩放组合恰好一帧。
- 采集器不提供游戏逻辑或地表真源。R5 案例的主机参数由原项目 `r8/camera.mjs` 读取 8920 游戏管线得到，7 个来源摘要、16 个原路线脚底锚点见 `example/evidence/camera.json`。无需重跑旧脚本，旧脚本会写回其原目录。

## 生成与关联

`plan` 只打印来源、模型、提示词和参数草稿。角色为任务清单，`job` 是同源条件的短摘要，`registered` 为已登记的本地编号。它不等于线上 run ID，不能据此推断任务是否发出。`args` 未包含历史分辨率、账号、空间或主机私密信息。按 [小云雀调用](xyq.md) 核定任务，禁止将输出拼成 shell 命令自动执行。只复核案例时直接使用离线原件。

```powershell
# 用 plan 输出中的 job，下载原件 $png 和记录参数 $settings。以下每一条都只做本地读写。
node $W attach $D $job G $png $settings
node $W review $D choice.html
node $W draft $D
```

- `attach` 复制原字节至 `refs/G/original.png`，写入同目录 `meta.json`。最后一个参数省略时记为 `default`，仅在原任务确实使用默认值时省略。逐项传入各自编号，每张结果一次。支持 PNG 原件，其他格式先适配格式校验，不直接改后缀。脚本检查尺寸、块 CRC、重复和摘要，最终仍须解码目检。输入任务与实际下载文件的关联须另核私有回执，工具不能证明线上生成来源。
- `review` 在工作目录生成独立文件名的 HTML。与同目录图片一起打开。分割线只叠加真实前后画面，概念图维持原幅。`draft` 根据当前参考集生成 `decision.json`，初态 `pending`。选图结束后保留 `referenceLock`，只按实际授权改为 `approved` 或 `rejected`。有变更时新建一轮。不得用上一轮的批准填充下一轮。
- `selection` 填获选图片编号。`actions` 各项填 `refs / target / observation / change / avoid / test`。另填 `rollback` 与 `unverified`。选图确认是人的判断，文件状态只记录它。获选方向没有获准接入时停在这里。

## 回改后验收

```powershell
node $C $D after 'R5 石道'
# 将 assets/evidence.json 的副本放到 $D，按实测填入所有字段。
node $W check $D
node $W review $D final.html
```

`check` 比较前后帧、选图与测量记录，`review` 在证据不完整时也能输出选图页，但不会标成已校验。应先采集 `after` 再写 `evidence.json`。整理证据时使用同一版本的原始测试输出。

|证据键|要求|
|---|---|
|`before / after`|与对应帧清单的 `build` 完全相同。|
|`geometry.surface / terrain / collision`|原版、候选完整大写 SHA256。采样格配置相同，另填 `surface.samples`。未授权地形变更时三项保持一致。|
|`effectSites`|要求连续显示的动态观察点，逐项记录唯一 `name`、两时刻贡献像素 `t0 / t1`、消除背景差异后的 `animated` 与新增装饰造成的损失 `lost`。R5 将新增砖路遮瀑数要求为 0。无水场景可用其它动态对象，无动态时需另做适用性声明和校验适配，不填假数据。|
|`occlusion / errors`|`tested` 记录实测机位数，`wrongWay` 为反向深度异常数。收集页面、GL、控制台和资源错误。|
|`performance`|设备与分辨率、每组有效帧数、帧率、p95 毫秒、绘制调用。提供的是观测值，脚本不代替按设备预算判定。|
|`files`|改变的相对路径、基线 SHA256 或新增时 `null`、新版 SHA256。实际文件另行按白名单逐一回读。|

内置校验能发现数据不全、图像污染和记录矛盾，不能代替现场采集。案例的 `example/test.mjs` 额外核对原始测试数据。插件端只有获得明确授权后才可提供合入操作。取消时切回快照并核对运行字节，保留对照、记录和未关联资产。
