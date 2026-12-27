@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER

node -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] SHADOW necesita Node.js 20 o posterior: https://nodejs.org
  pause
  exit /b 1
)

node scripts\shadow-supervisor.js stop
if errorlevel 1 pause
timeout /t 4
