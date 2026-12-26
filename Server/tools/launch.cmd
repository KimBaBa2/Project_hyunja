@echo off
setlocal
cd /d "%~dp0.."
set "NODE_EXE=node.exe"
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  for /f "delims=" %%I in ('powershell.exe -NoProfile -NonInteractive -Command "(Get-AppxPackage -Name OpenAI.CodexPrimaryRuntime*).InstallLocation"') do (
    if exist "%%I\dependencies\node\bin\node.exe" set "NODE_EXE=%%I\dependencies\node\bin\node.exe"
  )
)
"%NODE_EXE%" -e "if(+process.versions.node.split('.')[0]<22)process.exit(1)" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.14 or newer. See Server\README.md.
  exit /b 1
)
if not exist "node_modules\ws\package.json" (
  echo Run npm ci --ignore-scripts in the Server folder first.
  exit /b 1
)
set "MODE="
if /i "%~1"=="internet" set "MODE=--internet"
if /i "%~2"=="admin" set "MODE=%MODE% --admin"
if /i "%~2"=="150" set "MODE=%MODE% --150"
"%NODE_EXE%" src\start.js %MODE% --wall
exit /b %ERRORLEVEL%
