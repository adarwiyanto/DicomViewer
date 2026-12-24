@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || (echo Install Node.js LTS x64 first. & pause & exit /b 1)
call npm ci --no-audit --no-fund
if errorlevel 1 goto failed
call npm test
if errorlevel 1 goto failed
call npm run build
if errorlevel 1 goto failed
echo Build completed: %CD%\dist
pause
exit /b 0
:failed
echo Build failed. Check the log above.
pause
exit /b 1
