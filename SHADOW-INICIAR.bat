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

node -e "const d=Object.keys(require('./package.json').dependencies||{});process.exit(d.some(x=>!require('fs').existsSync('node_modules/'+x+'/package.json'))?1:0)"
if errorlevel 1 (
  echo Instalando dependencias...
  call npm ci --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] No se pudieron instalar las dependencias. Revisa tu conexion.
    pause
    exit /b 1
  )
)

node scripts\shadow-supervisor.js start-bg
if errorlevel 1 (
  node scripts\shadow-supervisor.js status
  pause
  exit /b 1
)
node scripts\shadow-cli.js panel
echo.
echo SHADOW sigue funcionando aunque cierres esta ventana.
timeout /t 8
