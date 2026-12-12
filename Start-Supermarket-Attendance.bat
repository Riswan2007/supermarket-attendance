@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files\nodejs;%PATH%"
set "ELECTRON_RUN_AS_NODE="
if not exist "dist\index.html" (
  echo Building desktop UI...
  call npm.cmd run build:ui
)
echo Launching Supermarket Attendance & Salary Manager...
start "" ".\node_modules\electron\dist\electron.exe" "%~dp0."
