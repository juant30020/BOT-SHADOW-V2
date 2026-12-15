@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Detener

echo Deteniendo SHADOW de forma controlada...
node scripts\shadow-supervisor.js stop
if errorlevel 1 (
  echo [AVISO] Revisa el estado del proceso manualmente.
  pause
  exit /b 1
)
node scripts\shadow-supervisor.js status
pause
