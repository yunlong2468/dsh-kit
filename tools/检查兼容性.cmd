@echo off
setlocal
rem Run the host-compatibility check against the installed DSH.
rem app.asar is only readable through an asar-aware fs, so the app's own executable runs it
rem with ELECTRON_RUN_AS_NODE=1 (that turns it into node, asar included).
rem ASCII only in this file: cmd parses bytes with the console code page, and non-ASCII
rem text in a .cmd gets mangled no matter what chcp says.
if "%DSH_APP%"=="" set "DSH_APP=D:\APP\DSH"
if not exist "%DSH_APP%\DeepSeek Harness.exe" (
  echo.
  echo   Not found: "%DSH_APP%\DeepSeek Harness.exe"
  echo   Set DSH_APP to the install folder first, e.g.:  set DSH_APP=E:\DSH
  echo.
  pause
  exit /b 2
)
set "ELECTRON_RUN_AS_NODE=1"
echo.
"%DSH_APP%\DeepSeek Harness.exe" "%~dp0check-host-compat.mjs" --app "%DSH_APP%" %*
echo.
pause
