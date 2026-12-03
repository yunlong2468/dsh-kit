@echo off
setlocal
chcp 65001 >nul
rem One-click installer for the DSH plugin suite (dsh-kit + dsh-repair).
rem Runs a local PowerShell script only: no network, no agent, no review in the loop.
rem Usage: double-click, or drag the release folder onto this file.
set "HERE=%~dp0"
set "SOURCE="
if not "%~1"=="" (
  if exist "%~1\dsh-kit\package.json" set "SOURCE=%~1"
  if not defined SOURCE if exist "%~1\dsh-kit" set "SOURCE=%~dp1"
)
echo.
echo   DSH plugin suite  -  installer
echo   --------------------------------
echo.
if defined SOURCE (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%HERE%install.ps1" -SourceRoot "%SOURCE%"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%HERE%install.ps1"
)
echo.
pause
