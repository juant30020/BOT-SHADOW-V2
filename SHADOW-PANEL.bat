@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Panel Web

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Falta Node.js 20 o posterior. No se puede abrir el panel.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Se requiere Node.js 20 o posterior. No se puede abrir el panel.
  pause
  exit /b 1
)

set "PORT=3737"
for /f "usebackq delims=" %%P in (`node scripts\shadow-supervisor.js port 2^>nul`) do set "PORT=%%P"

node -e "fetch('http://127.0.0.1:%PORT%/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>nul
if errorlevel 1 (
  echo [INFO] El panel web no responde en http://127.0.0.1:%PORT%.
  set /p "ANS=Quieres iniciar SHADOW ahora en segundo plano? (S/N): "
  if /i "%ANS%"=="S" (
    node scripts\shadow-supervisor.js start-bg
    if errorlevel 1 (
      echo [ERROR] No se pudo iniciar el supervisor. No se abrira el navegador.
      pause
      exit /b 1
    )
    timeout /t 3 /nobreak >nul
  )
)

node -e "fetch('http://127.0.0.1:%PORT%/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] El panel sigue sin responder. Inicia SHADOW con SHADOW-INICIAR.bat y vuelve a intentarlo.
  pause
  exit /b 1
)

start "" "http://127.0.0.1:%PORT%"
echo Abriendo http://127.0.0.1:%PORT% en el navegador...
