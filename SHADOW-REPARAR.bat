@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Reparacion Segura

echo ============================================================
echo   Reparacion segura de SHADOW (sin borrar sesion ni datos)
echo ============================================================
node scripts\shadow-supervisor.js repair
set "REPAIR_EXIT=%ERRORLEVEL%"
echo.
node scripts\check-installation.js
set "CHECK_EXIT=%ERRORLEVEL%"
echo.
if not "%REPAIR_EXIT%"=="0" (
  echo [ERROR] La reparacion no termino correctamente.
  pause
  exit /b 1
)
if not "%CHECK_EXIT%"=="0" (
  echo [ERROR] La verificacion posterior detecto problemas.
  pause
  exit /b 1
)
echo [OK] Reparacion y verificacion completadas.
pause
exit /b 0
