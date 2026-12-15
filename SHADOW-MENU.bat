@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Menu Principal

:menu
cls
echo ============================================================
echo   SHADOW CONTROL CENTER - Menu de Administracion
echo ============================================================
echo   Carpeta actual: %CD%
echo.
node scripts\shadow-supervisor.js status
echo.
echo   1. Iniciar SHADOW (24/7 supervisado)
echo   2. Abrir panel web
echo   3. Detener SHADOW de forma segura
echo   4. Reiniciar SHADOW
echo   5. Diagnosticar sistema y APIs
echo   6. Crear respaldo de seguridad
echo   7. Consultar logs recientes
echo   8. Verificar dependencias
echo   9. Reparar instalacion de forma segura
echo  10. Configurar inicio automatico con Windows
echo   0. Salir
echo ============================================================
set "OPT="
set /p "OPT=Elige una opcion [0, 1-10]: "

if "%OPT%"=="1" (
  node scripts\shadow-supervisor.js start-bg
  timeout /t 2 /nobreak >nul
  pause
  goto menu
)
if "%OPT%"=="2" (
  call "%~dp0SHADOW-PANEL.bat"
  goto menu
)
if "%OPT%"=="3" (
  node scripts\shadow-supervisor.js stop
  pause
  goto menu
)
if "%OPT%"=="4" (
  node scripts\shadow-supervisor.js restart
  timeout /t 2 /nobreak >nul
  pause
  goto menu
)
if "%OPT%"=="5" (
  call "%~dp0SHADOW-DIAGNOSTICO.bat"
  goto menu
)
if "%OPT%"=="6" (
  call "%~dp0SHADOW-RESPALDO.bat"
  goto menu
)
if "%OPT%"=="7" (
  cls
  echo === Ultimas lineas de logs\supervisor.log ===
  if exist "logs\supervisor.log" powershell -NoProfile -Command "Get-Content -Tail 30 'logs\supervisor.log'"
  echo.
  echo === Ultimas lineas de logs\error.log ===
  if exist "logs\error.log" powershell -NoProfile -Command "Get-Content -Tail 20 'logs\error.log'"
  pause
  goto menu
)
if "%OPT%"=="8" (
  node scripts\check-installation.js
  pause
  goto menu
)
if "%OPT%"=="9" (
  call "%~dp0SHADOW-REPARAR.bat"
  goto menu
)
if "%OPT%"=="10" (
  cls
  echo === Inicio automatico con Windows (Task Scheduler) ===
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-task-scheduler.ps1" -Action status
  echo.
  echo   A. Instalar / actualizar tarea al iniciar sesion
  echo   B. Quitar tarea de inicio automatico
  echo   V. Volver
  set "SUB="
  set /p "SUB=Elige (A/B/V): "
  if /i "%SUB%"=="A" powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-task-scheduler.ps1" -Action install
  if /i "%SUB%"=="B" powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-task-scheduler.ps1" -Action uninstall
  pause
  goto menu
)
if "%OPT%"=="0" exit /b 0
goto menu
