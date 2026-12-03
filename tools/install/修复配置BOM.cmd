@echo off
setlocal
chcp 65001 >nul
rem Repair: removes a byte-order mark from the DSH profile and prompt-store JSON files.
rem A BOM there makes the DSH host crash on startup ("Unexpected token", "is not valid JSON").
set "HERE=%~dp0"
echo.
echo   DSH plugin suite  -  fix BOM
echo   ------------------------------
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%HERE%fix-bom.ps1" %1
echo.
pause
