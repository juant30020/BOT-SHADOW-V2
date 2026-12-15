@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Diagnostico

set "DIAG_FAIL=0"
set "DIAG_EXIT=0"

echo ============================================================
echo   SHADOW CONTROL CENTER - Diagnostico completo
echo ============================================================
node scripts\shadow-supervisor.js status
if errorlevel 1 set "DIAG_FAIL=1"
echo.
node scripts\check-installation.js
if errorlevel 1 set "DIAG_FAIL=1"
echo.
node scripts\diagnose-groq.js
if errorlevel 1 set "DIAG_FAIL=1"
echo.
node scripts\diagnose-wakafy.js
if errorlevel 1 set "DIAG_FAIL=1"
echo.
node scripts\audit-commands.js
if errorlevel 1 set "DIAG_FAIL=1"
echo.
if "%DIAG_FAIL%"=="1" echo [ERROR] El diagnostico encontro uno o mas problemas. Revisa los bloques anteriores.
if "%DIAG_FAIL%"=="1" set "DIAG_EXIT=1"
pause
exit /b %DIAG_EXIT%
