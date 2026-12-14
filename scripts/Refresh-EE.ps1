# Refresh-EE.ps1 — 用安装包的 presets/ptc.patch.yml 重新生成 EE 预设段，替换到 patch 里。
#
# 为什么：EE 是「从内置 ptc 派生」的预设，宿主升级后内置清单会变（0.3.0-rc.1 就把
# @deepseek-ai/dsh-tool-executor-ptc 改名成 dsh-tool-registry-ptc）。手抄副本会引用到
# 不存在的包，症状是选了 EE 的会话能显示、能输入，但建不出 agent（发不出消息）。
# 所以每次升级后跑一遍这个脚本，别手改 YAML。
#
# 用法：
#   pwsh -NoProfile -File Refresh-EE.ps1                # 改 profile 的 cordis.patch.yml
#   pwsh -NoProfile -File Refresh-EE.ps1 -Check         # 只比对，不动文件（不一致 exit 1）
#   pwsh -NoProfile -File Refresh-EE.ps1 -Target <file> # 改指定的 patch
#   pwsh -NoProfile -File Refresh-EE.ps1 -WhatIf        # 只打印将要做什么
#   pwsh -NoProfile -File Refresh-EE.ps1 -Source <asar> # 指定安装包（缺省用 $env:DSH_INSTALL_DIR）
#
# 备份：~/.dsh/dsh-recovery/preset-<时间戳>-ee-backup.yml（替换前备份并校验 sha256）
# 依赖：同目录下的 gen-ee-preset.mjs + PATH 上的 node（两个文件必须放一起）
param(
  [string]$Target = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop\cordis.patch.yml'),
  [string]$Source = '',
  [switch]$Check,
  [switch]$WhatIf
)
$ErrorActionPreference = 'Stop'
$LF = [string][char]10

$generator = Join-Path $PSScriptRoot 'gen-ee-preset.mjs'
if (-not (Test-Path $generator)) { throw "同目录缺 gen-ee-preset.mjs：$generator（两个文件必须放在一起）" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'PATH 上找不到 node' }
if (-not (Test-Path $Target)) { throw "目标 patch 不存在：$Target" }
$Target = (Resolve-Path $Target).Path

$sourceArgs = @()
if ($Source) { $sourceArgs = @('--source', $Source) }

if ($Check) {
  & node $generator --check --file $Target @sourceArgs
  exit $LASTEXITCODE
}

$lines = [System.IO.File]::ReadAllLines($Target)
$eeIndex = -1
for ($i = 0; $i -lt $lines.Count; $i++) {
  if ($lines[$i] -match '^\s*- id:\s*preset-EE\s*$') { $eeIndex = $i; break }
}
if ($eeIndex -lt 0) { throw "目标文件里没有 preset-EE 段：$Target" }

# 若紧邻的上方是 - insert:（中间只有空行/注释），把它也算进被替换区间
$startIndex = $eeIndex
for ($i = $eeIndex - 1; $i -ge 0; $i--) {
  if ($lines[$i].Trim() -eq '') { continue }
  if ($lines[$i].TrimStart().StartsWith('#')) { continue }
  if ($lines[$i] -match '^\s*- insert:\s*$') { $startIndex = $i }
  break
}

# 段尾 = 下一个顶层条目，或文件尾
$endIndex = $lines.Count
for ($i = $eeIndex + 1; $i -lt $lines.Count; $i++) {
  if ($lines[$i] -match '^- (insert|remove):\s*$') { $endIndex = $i; break }
}

# 目标用的是哪种形式就按哪种生成：bundle patch 是 - insert: + 4 空格缩进，profile patch 是
# 顶层 - id:（按 id 覆盖）。混用会改语义（插入 vs 覆盖），所以这里按现场判断。
$form = if ($startIndex -lt $eeIndex -and $lines[$startIndex] -match '^\s*- insert:\s*$') { 'insert' } else { 'override' }
$jsonText = (& node $generator --form $form --json @sourceArgs) -join $LF
if ($LASTEXITCODE -ne 0) { throw '生成失败（原因见上面的报错）' }
$parsed = $jsonText | ConvertFrom-Json
$snippet = $parsed.snippet
if (-not $snippet) { throw '生成器没有返回 snippet' }
$snippetLines = @($snippet -split '\r?\n')
if ($snippetLines.Count -gt 0 -and $snippetLines[$snippetLines.Count - 1] -eq '') {
  $snippetLines = $snippetLines[0..($snippetLines.Count - 2)]
}

$head = @()
if ($startIndex -gt 0) { $head = $lines[0..($startIndex - 1)] }
$tail = @()
if ($endIndex -lt $lines.Count) { $tail = $lines[$endIndex..($lines.Count - 1)] }
$newLines = @()
$newLines += $head
$newLines += $snippetLines
$newLines += $tail

$backupDir = Join-Path $env:USERPROFILE '.dsh\dsh-recovery'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $backupDir ("preset-" + $stamp + "-ee-backup.yml")

$removed = @($parsed.removed)
$removedText = if ($removed.Count -gt 0) { $removed -join ', ' } else { '（无）' }
Write-Output ('目标    : ' + $Target)
Write-Output ('源      : ' + $parsed.source.label)
Write-Output ('形式    : ' + $form)
Write-Output ('插件    : ' + @($parsed.plugins).Count + ' 个（省略 ' + $removed.Count + ' 个：' + $removedText + '）')
Write-Output ('行数    : ' + $lines.Count + ' -> ' + $newLines.Count)

if ($WhatIf) {
  Write-Output '（-WhatIf：只预览，没写文件、也没备份）'
  exit 0
}

New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
Copy-Item $Target $backup -Force
$shaOld = (Get-FileHash $Target -Algorithm SHA256).Hash
$shaBackup = (Get-FileHash $backup -Algorithm SHA256).Hash
if ($shaOld -ne $shaBackup) { throw '备份校验失败：备份与源不一致，已中止（目标文件未改动）' }
Write-Output ('备份    : ' + $backup)

[System.IO.File]::WriteAllLines($Target, $newLines, (New-Object System.Text.UTF8Encoding($false)))
$shaNew = (Get-FileHash $Target -Algorithm SHA256).Hash
Write-Output ('新 sha  : ' + $shaNew)
Write-Output ''
Write-Output '✔ EE 已刷新。重启 DSH 生效（新会话才会读到新组合）。'
Write-Output ('  回滚：Copy-Item ''' + $backup + ''' ''' + $Target + ''' -Force')
