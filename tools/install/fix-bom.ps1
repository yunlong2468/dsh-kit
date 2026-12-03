<#
.SYNOPSIS
    Remove the byte-order mark from the DSH profile and prompt-store JSON files.

.DESCRIPTION
    A UTF-8 BOM at the top of `package.json` makes the DSH host crash on startup:

        DesktopHostFatalError: Unexpected token '', "{ ... " is not valid JSON
        at readProfileManifest ... JSON.parse

    The host parses that file with a reader that does not strip a BOM, so the first byte must
    be `{`. This script finds every profile manifest and prompt-store file under the user's
    `.dsh` folder, reports which ones carry a BOM, and rewrites those without it. Content is
    otherwise untouched; a `.bak-bom-<timestamp>` copy is kept next to each file it changes.

.EXAMPLE
    .\fix-bom.ps1
    .\fix-bom.ps1 -Again    # also scan the plugin folders
#>
[CmdletBinding()]
param(
    [switch]$Again
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Warn2([string]$text) { Write-Host "    $text" -ForegroundColor Yellow }

$dshHome = Join-Path $env:USERPROFILE '.dsh'
if (-not (Test-Path $dshHome)) {
    throw "找不到 .dsh 目录：$dshHome（先把 DSH 启动过一次）"
}

$targets = @()
$profiles = Join-Path $dshHome 'profiles'
if (Test-Path $profiles) {
    $targets += Get-ChildItem $profiles -Directory | ForEach-Object {
        $pkg = Join-Path $_.FullName 'package.json'
        if (Test-Path $pkg) { $pkg }
        $patch = Join-Path $_.FullName 'cordis.patch.yml'
        if (Test-Path $patch) { $patch }
    }
}
$presets = Join-Path $dshHome 'prompt-presets'
if (Test-Path $presets) {
    $targets += Get-ChildItem $presets -File -Filter '*.json' | ForEach-Object { $_.FullName }
}
foreach ($name in @('refusal-reverse.json', 'disguise.json')) {
    $file = Join-Path $dshHome $name
    if (Test-Path $file) { $targets += $file }
}
if ($Again) {
    $plugins = Join-Path $dshHome 'plugins'
    if (Test-Path $plugins) {
        $targets += Get-ChildItem $plugins -Recurse -File -Include package.json, *.yml -ErrorAction SilentlyContinue |
            ForEach-Object { $_.FullName }
    }
}

$bom = [byte[]](0xEF, 0xBB, 0xBF)
$fixed = 0
$clean = 0
Write-Step "检查 $($targets.Count) 个文件"

foreach ($file in $targets) {
    $bytes = [System.IO.File]::ReadAllBytes($file)
    if ($bytes.Length -lt 3 -or $bytes[0] -ne $bom[0] -or $bytes[1] -ne $bom[1] -or $bytes[2] -ne $bom[2]) {
        $clean += 1
        continue
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    Copy-Item $file "$file.bak-bom-$stamp" -Force
    $body = New-Object byte[] ($bytes.Length - 3)
    [Array]::Copy($bytes, 3, $body, 0, $body.Length)
    [System.IO.File]::WriteAllBytes($file, $body)
    $after = [System.IO.File]::ReadAllBytes($file)
    if ($after.Length -gt 0 -and $after[0] -eq $bom[0]) {
        Write-Warn2 "仍无法去掉 BOM：$file"
        continue
    }
    $fixed += 1
    Write-Ok "已去 BOM：$file"
}

Write-Host ''
Write-Host "完成：修复 $fixed 个，原本干净 $clean 个。" -ForegroundColor Green
if ($fixed -gt 0) {
    Write-Host '下一步：完全退出 DSH 后重新启动。' -ForegroundColor Green
} else {
    Write-Host '没有发现 BOM；如果 DSH 仍然启动失败，请把崩溃日志发给技术支持。' -ForegroundColor Yellow
}
Write-Host ''
