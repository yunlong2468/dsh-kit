<#
.SYNOPSIS
    One-click installer for the DSH plugin suite (dsh-kit + dsh-repair).

.DESCRIPTION
    Copies both plugin packages into %USERPROFILE%\.dsh\plugins, then registers them in the
    DSH profile's package.json: two `link:` dependencies and two bundle entries. It edits one
    JSON file and nothing else — no agent, no model, no remote content is involved, so no
    review stands between the user and the install.

    Everything is idempotent: running it twice changes nothing the second time. The original
    package.json is copied to `package.json.bak-<timestamp>` before the first write.

.PARAMETER ProfilePath
    Profile directory to edit. Default: the newest `~/.dsh/profiles/*/package.json` that has a
    `dsh.profile.bundles` list.

.PARAMETER SourceRoot
    Directory holding `dsh-kit` and `dsh-repair`. Default: the folder this script is in, one
    level up, then the current directory — so it works from the release folder or from a
    dragged file.

.PARAMETER PluginsRoot
    Where the packages are copied. Default: `%USERPROFILE%\.dsh\plugins`.

.PARAMETER SkipInstall
    Do not try to run the app's pnpm. The user restarts DSH instead.

.EXAMPLE
    .\install.ps1
    .\install.ps1 -ProfilePath 'C:\Users\me\.dsh\profiles\desktop'
#>
[CmdletBinding()]
param(
    [string]$ProfilePath,
    [string]$SourceRoot,
    [string]$PluginsRoot,
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Warn2([string]$text) { Write-Host "    $text" -ForegroundColor Yellow }

function Resolve-SourceRoot([string]$candidate) {
    $tries = @()
    if ($candidate) { $tries += $candidate }
    $tries += $PSScriptRoot
    $tries += (Split-Path -Parent $PSScriptRoot)
    $tries += (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
    $tries += (Get-Location).Path
    foreach ($dir in $tries) {
        if (-not $dir) { continue }
        $kit = Join-Path $dir 'dsh-kit'
        $repair = Join-Path $dir 'dsh-repair'
        if ((Test-Path (Join-Path $kit 'package.json')) -and (Test-Path (Join-Path $repair 'package.json'))) {
            return (Resolve-Path $dir).Path
        }
    }
    throw '找不到 dsh-kit 与 dsh-repair：请把整个发行文件夹解压后，把里面的 install.cmd 双击，或把发行文件夹拖到 install.cmd 上。'
}

function Resolve-Profile([string]$candidate) {
    if ($candidate) {
        $pkg = Join-Path $candidate 'package.json'
        if (-not (Test-Path $pkg)) { throw "这个目录里没有 package.json：$candidate" }
        return (Resolve-Path $candidate).Path
    }
    $profiles = Join-Path $env:USERPROFILE '.dsh\profiles'
    if (-not (Test-Path $profiles)) { throw "找不到 DSH 的 profile 目录：$profiles（先启动一次 DSH 再试）" }
    $found = @()
    foreach ($dir in Get-ChildItem $profiles -Directory) {
        $pkg = Join-Path $dir.FullName 'package.json'
        if (-not (Test-Path $pkg)) { continue }
        try {
            $json = Get-Content $pkg -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch { continue }
        if ($null -ne $json.dsh -and $null -ne $json.dsh.profile -and $null -ne $json.dsh.profile.bundles) {
            $found += [pscustomobject]@{ Path = $dir.FullName; At = (Get-Item $pkg).LastWriteTime }
        }
    }
    if ($found.Count -eq 0) { throw "没有任何 profile 带有 dsh.profile.bundles：$profiles" }
    if ($found.Count -gt 1) {
        $newest = $found | Sort-Object At -Descending | Select-Object -First 1
        Write-Warn2 "发现 $($found.Count) 个 profile，使用最近修改的一个：$($newest.Path)"
        Write-Warn2 '要指定别的，请用 -ProfilePath 参数。'
        return $newest.Path
    }
    return $found[0].Path
}

function Copy-Plugin([string]$from, [string]$to) {
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    New-Item -ItemType Directory -Path $to -Force | Out-Null
    # Copy the tree but never the development leftovers a buyer does not need.
    $skip = @('.git', 'node_modules', 'dist', 'backups')
    Get-ChildItem $from -Force | Where-Object { $skip -notcontains $_.Name } | ForEach-Object {
        Copy-Item $_.FullName -Destination $to -Recurse -Force
    }
    # Junk that may still ride along inside subfolders.
    Get-ChildItem $to -Recurse -File -Include *.log, *.jsonl -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne 'wire.jsonl' } | Remove-Item -Force -ErrorAction SilentlyContinue
}

function Get-PackageVersion([string]$dir) {
    try { return (Get-Content (Join-Path $dir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { return '?' }
}

function Backup-BeforeInstall([string]$profileDir, [string]$pluginsDir) {
    # 一键安装启动时的快照：profile 配置 + 两个插件旧版本 + 提示词 + 还原脚本。
    # 目的：本机可能还装着别的插件；装完出问题（起不来/冲突）时能一键回到安装前的状态。
    $dshHome = Split-Path -Parent (Split-Path -Parent $profileDir)
    $backupRoot = Join-Path $dshHome ('kit-backups\pre-install-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null

    $profileBackup = Join-Path $backupRoot 'profile'
    New-Item -ItemType Directory -Path $profileBackup -Force | Out-Null
    & robocopy $profileDir $profileBackup /E /XD node_modules /XF *.log /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "备份 profile 失败，robocopy 退出码 $LASTEXITCODE" }

    $pluginBackup = Join-Path $backupRoot 'plugins'
    foreach ($name in @('dsh-kit', 'dsh-repair')) {
        $from = Join-Path $pluginsDir $name
        if (-not (Test-Path $from)) { continue }
        $to = Join-Path $pluginBackup $name
        New-Item -ItemType Directory -Path $to -Force | Out-Null
        & robocopy $from $to /E /XD .git node_modules dist backups /XF *.log *.jsonl /NFL /NDL /NJH /NJS /NP | Out-Null
    }

    $presetsFrom = Join-Path $dshHome 'prompt-presets'
    if (Test-Path $presetsFrom) {
        Copy-Item $presetsFrom (Join-Path $backupRoot 'prompt-presets') -Recurse -Force
    }

    $restore = @'
# 由「一键安装」自动生成：把 DSH 恢复到安装前的状态。
# 用法：完全退出 DSH（含托盘）后，右键本文件 → 使用 PowerShell 运行；或在 PowerShell 里执行本文件。
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$profileTarget = '__PROFILE__'
$pluginsTarget = '__PLUGINS__'

Write-Host '== 1/4 关闭 DSH ==' -ForegroundColor Cyan
Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3

Write-Host '== 2/4 还原 profile 配置 ==' -ForegroundColor Cyan
$profileSrc = Join-Path $here 'profile'
if ((Test-Path $profileSrc) -and (Test-Path $profileTarget)) {
    $safe = $profileTarget + '.before-restore-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
    Copy-Item $profileTarget $safe -Recurse -Force
    & robocopy $profileSrc $profileTarget /E /XD node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
    Write-Host "   已还原：$profileTarget" -ForegroundColor Green
} else {
    Write-Host "   跳过（找不到备份或 profile）：$profileTarget" -ForegroundColor Yellow
}

Write-Host '== 3/4 还原插件目录 ==' -ForegroundColor Cyan
$pluginsSrc = Join-Path $here 'plugins'
if (Test-Path $pluginsSrc) {
    foreach ($name in @('dsh-kit', 'dsh-repair')) {
        $from = Join-Path $pluginsSrc $name
        if (-not (Test-Path $from)) { continue }
        $to = Join-Path $pluginsTarget $name
        if (Test-Path $to) { Remove-Item $to -Recurse -Force }
        Copy-Item $from $to -Recurse -Force
        Write-Host "   已还原：$to" -ForegroundColor Green
    }
}

Write-Host '== 4/4 还原 prompt-presets 与完成 ==' -ForegroundColor Cyan
$presetsSrc = Join-Path $here 'prompt-presets'
if (Test-Path $presetsSrc) {
    $presetsTarget = Join-Path (Split-Path -Parent (Split-Path -Parent $profileTarget)) 'prompt-presets'
    if (Test-Path $presetsTarget) { Copy-Item (Join-Path $presetsSrc '*') $presetsTarget -Recurse -Force }
    Write-Host "   已还原：$presetsTarget" -ForegroundColor Green
}

Write-Host ''
Write-Host '还原完成。重新启动 DSH 即可回到安装前的状态。' -ForegroundColor Green
Read-Host '按回车结束'
'@
    $restore = $restore.Replace('__PROFILE__', $profileDir).Replace('__PLUGINS__', $pluginsDir)
    [System.IO.File]::WriteAllText((Join-Path $backupRoot 'restore.ps1'), $restore, (New-Object System.Text.UTF8Encoding($true)))

    $note = @"
备份时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
安装前快照：profile 配置、dsh-kit / dsh-repair 旧版本、prompt-presets
profile：$profileDir
插件目录：$pluginsDir
还原：完全退出 DSH 后运行同目录的 restore.ps1
"@
    [System.IO.File]::WriteAllText((Join-Path $backupRoot 'BACKUP.txt'), $note, (New-Object System.Text.UTF8Encoding($false)))

    return $backupRoot
}

$source = Resolve-SourceRoot $SourceRoot
Write-Step "发行包位置：$source"

$profile = Resolve-Profile $ProfilePath
$profilePkg = Join-Path $profile 'package.json'
Write-Step "DSH profile：$profile"

if (-not $PluginsRoot) { $PluginsRoot = Join-Path $env:USERPROFILE '.dsh\plugins' }
New-Item -ItemType Directory -Path $PluginsRoot -Force | Out-Null
$backupRoot = Backup-BeforeInstall $profile $PluginsRoot
Write-Step "安装前备份：$backupRoot"
Write-Ok "出问题可还原：$(Join-Path $backupRoot 'restore.ps1')"

$kitTarget = Join-Path $PluginsRoot 'dsh-kit'
$repairTarget = Join-Path $PluginsRoot 'dsh-repair'

Write-Step "安装插件到：$PluginsRoot"
Copy-Plugin (Join-Path $source 'dsh-kit') $kitTarget
Copy-Plugin (Join-Path $source 'dsh-repair') $repairTarget
Write-Ok "dsh-kit $(Get-PackageVersion $kitTarget)"
Write-Ok "dsh-repair $(Get-PackageVersion $repairTarget)"

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $profilePkg "$profilePkg.bak-$stamp" -Force
Write-Step "已备份原配置：package.json.bak-$stamp"

$raw = Get-Content $profilePkg -Raw -Encoding UTF8
$json = $raw | ConvertFrom-Json

if ($null -eq $json.dependencies) {
    $json | Add-Member -MemberType NoteProperty -Name dependencies -Value ([pscustomobject]@{}) -Force
}
$kitLink = 'link:' + ($kitTarget -replace '\\', '/')
$repairLink = 'link:' + ($repairTarget -replace '\\', '/')

function Set-Prop($object, [string]$name, $value) {
    if ($object.PSObject.Properties.Name -contains $name) { $object.$name = $value }
    else { $object | Add-Member -MemberType NoteProperty -Name $name -Value $value -Force }
}

Set-Prop $json.dependencies '@local/dsh-kit' $kitLink
Set-Prop $json.dependencies '@local/dsh-repair' $repairLink

$bundles = @()
if ($null -ne $json.dsh.profile.bundles) { $bundles = @($json.dsh.profile.bundles) }
foreach ($name in @('@local/dsh-kit', '@local/dsh-repair')) {
    if ($bundles -notcontains $name) { $bundles += $name }
}
Set-Prop $json.dsh.profile 'bundles' $bundles

# Write UTF-8 **without** a BOM. Windows PowerShell's Set-Content adds one when asked for
# UTF8, and DSH parses this file with a reader that does not strip it — a BOM here crashes
# the host at startup (DesktopHostFatalError: Unexpected token).
[System.IO.File]::WriteAllText($profilePkg, ($json | ConvertTo-Json -Depth 100), (New-Object System.Text.UTF8Encoding($false)))
$check = Get-Content $profilePkg -Raw -Encoding UTF8
if ($check -notmatch '@local/dsh-kit' -or $check -notmatch '@local/dsh-repair') {
    throw '写入后校验失败：package.json 里没有出现两个包名。请用备份还原。'
}
Write-Ok 'dependencies 与 bundles 已写入'

if (-not $SkipInstall) {
    Write-Step '尝试安装依赖（找不到 pnpm 就跳过，重启 DSH 也可）'
    $candidates = @()
    $candidates += (Join-Path $env:ProgramFiles 'DSH\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs')
    $candidates += (Join-Path ${env:ProgramFiles(x86)} 'DSH\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs')
    $pnpm = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if ($pnpm -and $node) {
        Push-Location $profile
        try {
            & $node $pnpm install --prefer-offline 2>&1 | ForEach-Object { Write-Host "    $_" }
            Write-Ok 'pnpm install 完成'
        } catch {
            Write-Warn2 "pnpm install 失败：$($_.Exception.Message)（不影响，重启 DSH 即可）"
        } finally {
            Pop-Location
        }
    } else {
        Write-Warn2 '没找到应用自带的 pnpm 或 node，跳过；重启 DSH 时会自动链接。'
    }
}

Write-Host ''
Write-Host '安装完成。' -ForegroundColor Green
Write-Host "安装前备份：$backupRoot" -ForegroundColor Yellow
Write-Host "如启动异常或与其它插件冲突：完全退出 DSH 后运行 $(Join-Path $backupRoot 'restore.ps1') 可回到安装前。" -ForegroundColor Yellow
Write-Host '下一步：完全退出 DSH（托盘也要退出）后重新启动。' -ForegroundColor Green
Write-Host '启动后应看到：右下角「🔧 修复」药丸、模式列表里的三个无限制模式、输入栏的「审批」「伪装」拉杆。' -ForegroundColor Green
Write-Host ''
