@echo off
setlocal

cd /d "%~dp0"
git pull --ff-only
if errorlevel 1 exit /b %errorlevel%
npm run pack
exit %errorlevel%
