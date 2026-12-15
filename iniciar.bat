@echo off
rem Compatibilidad: el flujo recomendado usa SHADOW-INICIAR.bat y el supervisor.
call "%~dp0SHADOW-INICIAR.bat" %*
exit /b %ERRORLEVEL%
