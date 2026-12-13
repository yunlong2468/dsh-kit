<#
.SYNOPSIS
    Snapshot everything a DSH upgrade could break: the app folder, the profile's plugin
    manifests, our two packages, and the prompt store. Writes a restore script beside them.

.DESCRIPTION
    An upgrade replaces `D:\APP\DSH`. If the new build disagrees with a plugin contract the
    app may start but a preset row never mounts — and then the only affordable fix is going
    back to the previous build. This keeps that copy, plus the small files the installer and
    the kit write into the profile.

    Layout of the backup folder:

        <root>\<version>-<stamp>\
            DSH\                          full copy of the installation (restorable as-is)
            profile\                      package.json / cordis.patch.yml / kit state files
            prompt-presets\               editable persona text
            plugins\                      our two packages at backup time
            restore.ps1                   puts the above back
            BACKUP.txt                    what, when, from where

.PARAMETER AppDir
    Installation to copy. Default: D:\APP\DSH

.PARAMETER Root
    Where backups go. Default: D:\DSH-backups

.PARAMETER SkipApp
    Skip the 1 GB app copy (fast snapshot of the profile only).

.EXAMPLE
    .\pre-update-backup.ps1
    .\pre-update-backup.ps1 -SkipApp
#>
[CmdletBinding()]
param(
    [string]$AppDir = 'D:\APP\DSH',
    [string]$Root = 'D:\DSH-backups',
    [switch]$SkipApp
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Warn2([string]$text) { Write-Host "    $text" -ForegroundColor Yellow }

if (-not (Test-Path $AppDir)) { throw "找不到应用目录：$AppDir" }

$version = 'unknown'
$versionFile = Join-Path $AppDir 'version'
if (Test-Path $versionFile) { $version = (Get-Content $versionFile -Raw).Trim() }
$exe = Join-Path $AppDir 'DeepSeek Harness.exe'
if (Test-Path $exe) {
    $productVersion = (Get-Item $exe).VersionInfo.ProductVersion
    if ($productVersion) { $version = "$productVersion (electron $(if ($version -ne 'unknown') { $version } else { '?' }))" }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$safeVersion = ($version -replace '[^\w\.\-]', '_')
$target = Join-Path $Root "$safeVersion-$stamp"
New-Item -ItemType Directory -Path $target -Force | Out-Null

Write-Step "备份目标：$target"

if (-not $SkipApp) {
    Write-Step "复制应用目录（约 1 GB，请稍候）"
    & robocopy $AppDir (Join-Path $target 'DSH') /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy 失败，退出码 $LASTEXITCODE" }
    $size = (Get-ChildItem (Join-Path $target 'DSH') -Recurse -File | Measure-Object Length -Sum).Sum
    Write-Ok ("已复制 {0} GB" -f [math]::Round($size / 1GB, 2))
} else {
    Write-Warn2 '按参数跳过应用目录复制'
}

$dshHome = Join-Path $env:USERPROFILE '.dsh'
$profileDir = Get-ChildItem (Join-Path $dshHome 'profiles') -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'package.json') } |
    Sort-Object { (Get-Item (Join-Path $_.FullName 'package.json')).LastWriteTime } -Descending |
    Select-Object -First 1

if ($profileDir -ne $null) {
    $profileBackup = Join-Path $target 'profile'
    New-Item -ItemType Directory -Path $profileBackup -Force | Out-Null
    $profileName = $profileDir.Name
    foreach ($name in @('package.json', 'cordis.patch.yml', 'refusal-reverse.json', 'disguise.json')) {
        $file = Join-Path $profileDir.FullName $name
        if (Test-Path $file) { Copy-Item $file (Join-Path $profileBackup $name) -Force }
    }
    Write-Ok "已备份 profile：$profileName"
    # And the profile's package.json for every other profile, in case the wrong one is opened later.
    Get-ChildItem (Join-Path $dshHome 'profiles') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $pkg = Join-Path $_.FullName 'package.json'
        if ((Test-Path $pkg) -and $_.Name -ne $profileName) {
            Copy-Item $pkg (Join-Path $profileBackup "package.$($_.Name).json") -Force
        }
    }
}

$presetsSrc = Join-Path $dshHome 'prompt-presets'
if (Test-Path $presetsSrc) {
    Copy-Item $presetsSrc (Join-Path $target 'prompt-presets') -Recurse -Force
    Write-Ok '已备份 prompt-presets'
}

$pluginsSrc = Join-Path $dshHome 'plugins'
foreach ($name in @('dsh-kit', 'dsh-repair')) {
    $from = Join-Path $pluginsSrc $name
    if (-not (Test-Path $from)) { continue }
    $to = Join-Path $target "plugins\$name"
    New-Item -ItemType Directory -Path $to -Force | Out-Null
    & robocopy $from $to /E /XD .git node_modules dist backups /XF *.log dump.jsonl *.jsonl /NFL /NDL /NJH /NJS /NP | Out-Null
}
Write-Ok '已备份插件目录'

$restore = @"
# 还原脚本：由 pre-update-backup.ps1 生成（$stamp）
# 用法：完全退出 DSH，然后 右键 → 用 PowerShell 运行。
`$ErrorActionPreference = 'Stop'
`$here = `$PSScriptRoot
`$appTarget = '$AppDir'

Write-Host '== 1/3 关闭 DSH ==' -ForegroundColor Cyan
Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3

if (Test-Path (Join-Path `$here 'DSH')) {
  Write-Host '== 2/3 还原应用目录 ==' -ForegroundColor Cyan
  `$old = "`$appTarget.broken-`$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
  if (Test-Path `$appTarget) { Rename-Item `$appTarget `$old }
  & robocopy (Join-Path `$here 'DSH') `$appTarget /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if (`$LASTEXITCODE -ge 8) { throw "robocopy 失败：`$LASTEXITCODE" }
  Write-Host "   原目录已改名保留：`$old" -ForegroundColor Yellow
} else {
  Write-Host '== 2/3 备份里没有应用目录，跳过 ==' -ForegroundColor Yellow
}

Write-Host '== 3/3 还原 profile 配置 ==' -ForegroundColor Cyan
`$dshHome = Join-Path `$env:USERPROFILE '.dsh'
`$profile = Get-ChildItem (Join-Path `$dshHome 'profiles') -Directory | Where-Object { Test-Path (Join-Path `$_.FullName 'package.json') } | Select-Object -First 1
if (`$profile -ne `$null -and (Test-Path (Join-Path `$here 'profile\package.json'))) {
  Copy-Item (Join-Path `$here 'profile\package.json') (Join-Path `$profile.FullName 'package.json') -Force
  Copy-Item (Join-Path `$here 'profile\cordis.patch.yml') (Join-Path `$profile.FullName 'cordis.patch.yml') -Force
  foreach (`$name in @('refusal-reverse.json','disguise.json')) {
    if (Test-Path (Join-Path `$here "profile\`$name")) { Copy-Item (Join-Path `$here "profile\`$name") (Join-Path `$profile.FullName `$name) -Force }
  }
  Write-Host "   已还原：`$(`$profile.FullName)" -ForegroundColor Green
}
if (Test-Path (Join-Path `$here 'prompt-presets')) {
  Copy-Item (Join-Path `$here 'prompt-presets\*') (Join-Path `$dshHome 'prompt-presets') -Recurse -Force
  Write-Host '   已还原 prompt-presets' -ForegroundColor Green
}

Write-Host ''
Write-Host '还原完成。启动 DSH 前先跑一次兼容性检查确认版本。' -ForegroundColor Green
Read-Host '按回车结束'
"@
[System.IO.File]::WriteAllText((Join-Path $target 'restore.ps1'), $restore.Replace("`r`n", "`n"), (New-Object System.Text.UTF8Encoding($true)))

$note = @"
备份时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
应用目录：$AppDir
版本：$version
包含：$(if ($SkipApp) { '仅配置（-SkipApp）' } else { '应用目录 + 配置' })、profile 清单、prompt-presets、两个插件
还原：完全退出 DSH 后运行同目录的 restore.ps1
"@
[System.IO.File]::WriteAllText((Join-Path $target 'BACKUP.txt'), $note.Replace("`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))

$bytes = (Get-ChildItem $target -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ''
Write-Host ("备份完成：{0}（{1} GB）" -f $target, [math]::Round($bytes / 1GB, 2)) -ForegroundColor Green
Write-Host '升级后如遇启动或插件异常：运行同目录 restore.ps1 即可回到现在的版本。' -ForegroundColor Green
