@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Iniciar

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Falta Node.js 20 o posterior.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Se requiere Node.js 20 o posterior.
  pause
  exit /b 1
)

node scripts\check-media-tools.js
if errorlevel 1 (
  echo [AVISO] FFmpeg/FFprobe no detectados. Algunas funciones multimedia no funcionaran.
)

node -e "const d=Object.keys(require('./package.json').dependencies||{});process.exit(d.some(x=>!require('fs').existsSync('node_modules/'+x+'/package.json'))?1:0)"
if errorlevel 1 (
  echo Instalando dependencias...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] No se pudieron instalar las dependencias.
    pause
    exit /b 1
  )
)

echo Iniciando SHADOW en modo supervisado 24/7 (sin duplicar instancia)...
node scripts\shadow-supervisor.js start-bg
if errorlevel 1 (
  echo.
  node scripts\shadow-supervisor.js status
  pause
  exit /b 1
)

timeout /t 2 /nobreak >nul
node scripts\shadow-supervisor.js status
echo.
echo El bot continua ejecutandose aunque cierres esta ventana o el navegador.
echo Para abrir el panel web usa SHADOW-PANEL.bat.
pause
