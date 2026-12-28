# 小云雀同源对照

## 实际记录

|批次|模型显示名|源帧|记录参数|原始结果|积分依据|
|---|---|---|---|---|---|
|G / H / I|Seedream 5.5|第三轮 0 / 4 / 9，100%|`default`，没有指定分辨率、比例或推理强度|各 2048 × 1152，保留水印|该轮前后差 12 积分，有同轮回执|
|D / E / F|图片模型 2.5 Pro|与上行逐张同源|`1K low 16:9`|D、E 为 1280 × 720，F 为 1672 × 941|该轮记录为 6 积分，未留独立余额回执|

两批提示词均只有 `次世代二次元3D风格`。这些是历史记录，无法由差额推出当前单价。保存的参数是生成意图，取件尺寸按文件读取。两模型参数与分辨率不同，适合做美术选型，不能据此声称受控的模型排名。R5 获选 G/H/I，未使用 2.6 Pro。已登记的原件可在离线观看，无需提交任务。

## 实际工具入口

宿主使用 `xyq-skill/scripts/ensure-cli.js` 返回的 `cli_path` 和 `pippit-tool-cli` 的 `generate-image`、`query-result`。下列是按留存记录和本机 CLI 帮助整理的等价调用。工具包不安装或代替此插件，不保存登录态。已具备有效 CLI 时复用。只离线复核时跳过本节全部命令。

如需实际调用，使用当前宿主技能的授权、空间选择、模型、生成和异步交付说明。先检查工具是否可用。下面的 `$xyqSkill` 指向宿主已安装技能目录，使用 PowerShell，变量均由本轮实际资料取得。不得把账号密钥写进命令、回执和模板。

```powershell
$cli = (node (Join-Path $xyqSkill 'scripts/ensure-cli.js') | ConvertFrom-Json).cli_path
& $cli status
& $cli space --help
& $cli space list
& $cli generate-image --help
& $cli query-result --help
& $cli get-credit-balance --help
```

读取保存的当前空间或本次明确指定的空间，将 ID 按字符串存为 `$team`。先说明本次扣费空间，只做单次 `--team-id`，所有相关查询、提交和下载沿用同一空间，不改变默认空间。历史任务优先使用历史空间。模型和各参数以届时的返回为准。

```powershell
& $cli model list --type image --team-id $team
& $cli model describe 'Seedream 5.5' --type image --team-id $team
& $cli model describe '图片模型 2.5 Pro' --type image --team-id $team
& $cli get-credit-balance --team-id $team
```

## 仅在授权实际生图时提交一个任务

下列两行调用分属不同批次，每次按用户指定选用其中一种。`$source` 为 `plan` 中该项相对路径在工作目录解析出的绝对路径。先核 SHA256，并确认确为原始 100% 帧。`$ratio169` 从当前模型的 `ratio.option_labels` 解析出 `16:9` 对应的数字，核对组合可用。未获授权的可选参数一律省略。Codex 宿主且 CLI 支持时使用所示来源标记。其他宿主按实际环境和技能说明处理。

**G/H/I 对应的默认参数调用**

```powershell
& $cli generate-image --team-id $team --model 'Seedream 5.5' --prompt '次世代二次元3D风格' --image $source --source codex
```

**仅回放 D/E/F 参数口径、且用户同意指定这些参数时的调用**

```powershell
& $cli generate-image --team-id $team --model '图片模型 2.5 Pro' --prompt '次世代二次元3D风格' --image $source --resolution 1K --effort low --ratio $ratio169 --source codex
```

- 从提交响应中保存 `thread_id`、`run_id`、`team_id`、`web_thread_link` 和本地 `job`，向当次委托人提供任务链接。存储位置与对外分享的工具包分开。模型缺失、重名、未授权、空间不明或余额不足就停，不静默切模型或账户。
- 每个任务独立下载目录。提交或查询异常时先核任务是否已存在，禁止盲目重提。仅 `running` 且无错误时继续，每隔 10 秒查一次。临时网络或下载错误只对原查询延时重试一次。其它异常、需要输入、取消或状态不明时保留标识并停止，遵循宿主的时限。

```powershell
& $cli query-result --team-id $team --thread-id $thread --run-id $run --download-dir $runFolder
& $cli get-credit-balance --team-id $team
```

只有 `status=succeeded`、`completed=true`、无错误且 `images[].output_path` 指向可打开的本轮非空原件，才进入 `attach`。保留原幅和水印，核任务配对及实际图片，交付预览。扣费按同空间前后余额差记账，注明同期其它任务可能造成的误差。CLI 上传参考图时自动处理本地文件，不把路径改成 URL。不得直接调用非公开 HTTP 接口。
