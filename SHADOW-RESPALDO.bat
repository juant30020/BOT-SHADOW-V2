@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SHADOW CONTROL CENTER - Respaldo

echo Creando respaldo de seguridad en la carpeta backups\ del proyecto...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\backup-shadow.ps1" -Destination "%~dp0backups"
set "BACKUP_EXIT=%ERRORLEVEL%"
if not "%BACKUP_EXIT%"=="0" echo [ERROR] El respaldo fallo. Revisa el mensaje anterior; no se informara como completado.
pause
exit /b %BACKUP_EXIT%
