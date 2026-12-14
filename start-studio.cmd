@echo off
rem AI Studio launcher. Needs only Node 24+ (npx comes with it); pnpm is fetched through npx when missing.
rem Starts Paperclip (port 3100, behind the scenes) and the console, then opens http://127.0.0.1:3200/studio/
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 ( echo Node.js 24 or newer is required: https://nodejs.org & pause & exit /b 1 )

if not exist "node_modules" (
  echo First run: installing dependencies...
  call npx --yes pnpm@12.29.0 install --frozen-lockfile
  if errorlevel 1 ( echo Install failed. & pause & exit /b 1 )
)

powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"
if errorlevel 1 (
  echo Starting Paperclip...
  start "Paperclip" /min cmd /c "npx --yes --registry https://registry.npmjs.org paperclipai@2026.1207.0 run"
  timeout /t 12 /nobreak >nul
)

powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort 3200 -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"
if errorlevel 1 (
  echo Starting console...
  start "AI Studio console" /min cmd /c "cd /d %~dp0packages\core && npx tsx src/cli/console.ts --port 3200"
  timeout /t 7 /nobreak >nul
)

start "" "http://127.0.0.1:3200/studio/"
echo Opened http://127.0.0.1:3200/studio/  (first visit: create the owner account)
