@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || (echo Install Node.js LTS x64 first. & pause & exit /b 1)
if not exist node_modules\electron\dist\electron.exe (
  call npm ci --no-audit --no-fund
  if errorlevel 1 (echo Dependency install failed. & pause & exit /b 1)
)
call npm start
if errorlevel 1 pause
