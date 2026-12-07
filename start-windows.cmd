@echo off
setlocal
chcp 65001 >nul

cd /d "%~dp0"
git pull --ff-only
if errorlevel 1 exit /b %errorlevel%
npm run dev -- -- %*
exit %errorlevel%
