@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Falta Node.js 20 o posterior.
  exit /b 1
)
node scripts\shadow-cli.js %*
