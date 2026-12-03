<#
.SYNOPSIS
    One-click uninstaller for the DSH plugin suite (dsh-kit + dsh-repair).

.DESCRIPTION
    Removes the two bundle entries and the two `link:` dependencies from the DSH profile's
    package.json, restoring the file to what it was before the install. The copied plugin
    folders under `%USERPROFILE%\.dsh\plugins` are kept unless `-Purge` is given, so a
    reinstall needs no new download.

.PARAMETER ProfilePath
    Profile directory to edit. Default: the newest `~/.dsh/profiles/*/package.json` that
    carries a `dsh.profile.bundles` list.

.PARAMETER PluginsRoot
    Folder the installer copied the packages into. Only touched with `-Purge`.

.PARAMETER Purge
    Also delete the copied plugin folders.
#>
[CmdletBinding()]
param(
    [string]$ProfilePath,
    [string]$PluginsRoot,
    [switch]$Purge
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Warn2([string]$text) { Write-Host "    $text" -ForegroundColor Yellow }

function Resolve-Profile([string]$candidate) {
    if ($candidate) {
        $pkg = Join-Path $candidate 'package.json'
        if (-not (Test-Path $pkg)) { throw "这个目录里没有 package.json：$candidate" }
        return (Resolve-Path $candidate).Path
    }
    $profiles = Join-Path $env:USERPROFILE '.dsh\profiles'
    if (-not (Test-Path $profiles)) { throw "找不到 DSH 的 profile 目录：$profiles" }
    $found = @()
    foreach ($dir in Get-ChildItem $profiles -Directory) {
        $pkg = Join-Path $dir.FullName 'package.json'
        if (-not (Test-Path $pkg)) { continue }
        try { $json = Get-Content $pkg -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
        if ($null -ne $json.dsh -and $null -ne $json.dsh.profile -and $null -ne $json.dsh.profile.bundles) {
            $found += [pscustomobject]@{ Path = $dir.FullName; At = (Get-Item $pkg).LastWriteTime }
        }
    }
    if ($found.Count -eq 0) { throw "没有任何 profile 带有 dsh.profile.bundles：$profiles" }
    if ($found.Count -gt 1) {
        $newest = $found | Sort-Object At -Descending | Select-Object -First 1
        Write-Warn2 "发现 $($found.Count) 个 profile，使用最近修改的一个：$($newest.Path)"
        return $newest.Path
    }
    return $found[0].Path
}

$profile = Resolve-Profile $ProfilePath
$profilePkg = Join-Path $profile 'package.json'
Write-Step "DSH profile：$profile"

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $profilePkg "$profilePkg.bak-$stamp" -Force
Write-Step "已备份原配置：package.json.bak-$stamp"

$json = Get-Content $profilePkg -Raw -Encoding UTF8 | ConvertFrom-Json
$names = @('@local/dsh-kit', '@local/dsh-repair')

if ($null -ne $json.dependencies) {
    foreach ($name in $names) {
        if ($json.dependencies.PSObject.Properties.Name -contains $name) {
            $json.dependencies.PSObject.Properties.Remove($name)
        }
    }
}
if ($null -ne $json.dsh.profile.bundles) {
    $kept = @($json.dsh.profile.bundles | Where-Object { $names -notcontains $_ })
    if ($json.dsh.profile.PSObject.Properties.Name -contains 'bundles') { $json.dsh.profile.bundles = $kept }
    else { $json.dsh.profile | Add-Member -MemberType NoteProperty -Name bundles -Value $kept -Force }
}
# Write UTF-8 **without** a BOM. Windows PowerShell's Set-Content adds one when asked for
# UTF8, and DSH parses this file with a reader that does not strip it — a BOM here crashes
# the host at startup (DesktopHostFatalError: Unexpected token).
[System.IO.File]::WriteAllText($profilePkg, ($json | ConvertTo-Json -Depth 100), (New-Object System.Text.UTF8Encoding($false)))
Write-Ok '两个包已从 dependencies 与 bundles 中移除'

if ($Purge) {
    if (-not $PluginsRoot) { $PluginsRoot = Join-Path $env:USERPROFILE '.dsh\plugins' }
    foreach ($name in @('dsh-kit', 'dsh-repair')) {
        $target = Join-Path $PluginsRoot $name
        if (Test-Path $target) {
            Remove-Item $target -Recurse -Force
            Write-Ok "已删除 $target"
        }
    }
} else {
    Write-Warn2 '插件文件保留在 %USERPROFILE%\.dsh\plugins（加 -Purge 可一并删除）'
}

Write-Host ''
Write-Host '卸载完成。完全退出 DSH 后重新启动即可。' -ForegroundColor Green
Write-Host ''
