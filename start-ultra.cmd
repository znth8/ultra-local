@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required.
  pause
  exit /b 1
)
for /f "tokens=1 delims=v." %%A in ('node -p "process.versions.node"') do set NODE_MAJOR=%%A
if %NODE_MAJOR% LSS 22 (
  echo Node.js 22 or newer is required.
  pause
  exit /b 1
)
start "" http://127.0.0.1:8787/
node "%~dp0src\server.js"
endlocal
