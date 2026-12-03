@echo off
setlocal
chcp 65001 >nul
rem One-click uninstaller for the DSH plugin suite.
rem Removes the two bundle entries and the two link dependencies from the DSH profile.
set "HERE=%~dp0"
echo.
echo   DSH plugin suite  -  uninstaller
echo   ----------------------------------
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%HERE%uninstall.ps1"
echo.
pause
