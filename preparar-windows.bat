@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Preparar BOT-SHADOW para Windows

echo ============================================================
echo   Preparador y verificador de BOT-SHADOW para Windows 10/11
echo ============================================================
echo Este programa instala dependencias, revisa la configuracion
echo y NO inicia WhatsApp ni crea una sesion.
echo.

where winget >nul 2>nul
if errorlevel 1 (
  echo [AVISO] winget no esta disponible. Podras instalar manualmente
  echo Node.js y FFmpeg desde sus sitios oficiales, pero este script
  echo no podra instalarlos automaticamente.
)

call :checkNode
if errorlevel 1 goto missingNode

:afterNodeInstall
call :checkFfmpeg
if not errorlevel 1 goto continueWithoutFfmpeg
echo.
echo FFmpeg es necesario para crear y convertir stickers.
where winget >nul 2>nul
if errorlevel 1 goto continueWithoutFfmpeg
set "ANSWER="
set /p "ANSWER=Quieres instalar FFmpeg ahora con winget? (S/N): "
if /i not "%ANSWER%"=="S" goto continueWithoutFfmpeg
winget install --id Gyan.FFmpeg --exact --accept-package-agreements --accept-source-agreements
if errorlevel 1 echo [AVISO] winget no pudo instalar FFmpeg.
call :refreshKnownPaths
call :checkFfmpeg
if errorlevel 1 echo [FALTA] FFmpeg. Reinicia Windows o instalalo manualmente y vuelve a ejecutar este archivo.

:continueWithoutFfmpeg
call :installGit
if not exist "package.json" (
  echo [ERROR] No se encontro package.json. Ejecuta este archivo desde la carpeta BOT-SHADOW.
  goto failed
)
if not exist "package-lock.json" (
  echo [ERROR] No se encontro package-lock.json; no es seguro instalar dependencias reproducibles.
  goto failed
)

echo.
echo Instalando dependencias exactas desde package-lock.json...
call npm ci
if errorlevel 1 (
  echo [FALTA] npm ci fallo. Revisa internet, espacio en disco y permisos; no se inicio el bot.
  goto failed
)

if not exist ".env" (
  if exist ".env.example" (
    copy /y ".env.example" ".env" >nul
    if errorlevel 1 echo [AVISO] No se pudo crear .env desde .env.example.
    if not errorlevel 1 echo [OK] Se creo .env. Editalo para habilitar proveedores con API key.
  ) else (
    echo [AVISO] No existe .env.example; se omitio la plantilla de proveedores.
  )
) else (
  echo [OK] Se conserva .env existente; no se sobrescribio.
)

echo.
where yt-dlp >nul 2>nul
if not errorlevel 1 goto afterYtDlpInstall
if exist "bin\yt-dlp.exe" goto afterYtDlpInstall
echo yt-dlp permite stickers desde enlaces y busqueda de audio/video.
where winget >nul 2>nul
if errorlevel 1 goto afterYtDlpInstall
set "ANSWER="
set /p "ANSWER=Quieres instalar yt-dlp ahora? (S/N): "
if /i not "%ANSWER%"=="S" goto afterYtDlpInstall
winget install --id yt-dlp.yt-dlp --exact --accept-package-agreements --accept-source-agreements
if errorlevel 1 echo [AVISO] No se pudo instalar yt-dlp mediante winget.
call :refreshKnownPaths

:afterYtDlpInstall
where yt-dlp >nul 2>nul
if errorlevel 1 if not exist "bin\yt-dlp.exe" echo [OPCIONAL] yt-dlp no esta en PATH ni en bin\. Configura YTDLP_PATH en .env o instalalo.

where instaloader >nul 2>nul
if errorlevel 1 if not exist "bin\instaloader.exe" call :installInstaloader

echo.
echo Ejecutando escaneo de dependencias, herramientas, SQLite y temporales...
node scripts\check-installation.js
if errorlevel 1 goto failed

echo.
echo Iniciando el asistente amigable de configuracion...
node scripts\shadow-cli.js setup --first-run
if errorlevel 1 goto failed

echo.
echo Si el escaneo marca herramientas opcionales, revisa su ruta en .env.
echo Las API keys de IA y descargas se configuran manualmente en .env.
echo Para iniciar el bot despues, ejecuta iniciar.bat.
echo.
pause
exit /b 0

:checkNode
where node >nul 2>nul
if errorlevel 1 exit /b 1
node -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
exit /b %errorlevel%

:checkFfmpeg
node scripts\check-media-tools.js >nul 2>nul
exit /b %errorlevel%

:refreshKnownPaths
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links" set "PATH=%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"
exit /b 0

:installInstaloader
echo instaloader habilita descargas de enlaces publicos de Instagram para stickers.
where py >nul 2>nul
if not errorlevel 1 goto havePython
where winget >nul 2>nul
if errorlevel 1 goto noPython
set "ANSWER="
set /p "ANSWER=Python no esta instalado. Quieres instalar Python 3.12 con winget? (S/N): "
if /i not "%ANSWER%"=="S" goto noPython
winget install --id Python.Python.3.12 --exact --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto pythonInstallFailed
call :refreshKnownPaths

py -3 --version >nul 2>nul
if errorlevel 1 goto pythonRestart

echo Instalando instaloader para el usuario actual...
py -3 -m pip install --user --upgrade instaloader
if errorlevel 1 goto pipInstallFailed
for /f "usebackq delims=" %%S in (`py -3 -c "import sysconfig; print(sysconfig.get_path('scripts', 'nt_user'))"`) do set "INSTALOADER_SCRIPTS=%%S"
if defined INSTALOADER_SCRIPTS if exist "%INSTALOADER_SCRIPTS%\instaloader.exe" (
  node scripts\set-env-value.js INSTALOADER_PATH "%INSTALOADER_SCRIPTS%\instaloader.exe"
  if errorlevel 1 echo [AVISO] Instaloader esta instalado; configura INSTALOADER_PATH manualmente en .env.
)
exit /b 0

:installGit
where git >nul 2>nul
if not errorlevel 1 exit /b 0
where winget >nul 2>nul
if errorlevel 1 (
  echo [OPCIONAL] Git no esta instalado. Sin Git se desactiva el actualizador automatico.
  exit /b 0
)
set "ANSWER="
set /p "ANSWER=Git no esta instalado. Quieres instalarlo con winget? (S/N): "
if /i not "%ANSWER%"=="S" (
  echo [OPCIONAL] Se omitio Git; el bot puede funcionar sin su actualizador automatico.
  exit /b 0
)
winget install --id Git.Git --exact --accept-package-agreements --accept-source-agreements
if errorlevel 1 echo [AVISO] No se pudo instalar Git. El bot puede funcionar sin su actualizador automatico.
call :refreshKnownPaths
exit /b 0

:noPython
echo [OPCIONAL] Instala Python 3 desde python.org y vuelve a ejecutar este archivo si necesitas instaloader.
exit /b 0

:pythonInstallFailed
echo [AVISO] No se pudo instalar Python. Instala Python 3 y vuelve a ejecutar el preparador.
exit /b 0

:pythonRestart
echo [AVISO] Python se instalo, pero el lanzador py no esta disponible en esta ventana.
echo Cierra esta ventana, abre otra y vuelve a ejecutar preparar-windows.bat.
exit /b 0

:pipInstallFailed
echo [AVISO] pip no pudo instalar instaloader. Comprueba Python/pip y vuelve a intentarlo.
exit /b 0

:missingNode
echo.
echo [FALTA] Se requiere Node.js 20 o posterior.
where winget >nul 2>nul
if errorlevel 1 (
  echo Instala Node.js LTS desde https://nodejs.org, reinicia esta ventana y vuelve a ejecutar el preparador.
  goto failed
)
set "ANSWER="
set /p "ANSWER=Quieres instalar Node.js LTS ahora con winget? (S/N): "
if /i not "%ANSWER%"=="S" (
  echo Instala Node.js LTS desde https://nodejs.org y vuelve a ejecutar este archivo.
  goto failed
)
winget install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements
if errorlevel 1 (
  echo [FALTA] winget no pudo instalar Node.js.
  goto failed
)
call :refreshKnownPaths
call :checkNode
if errorlevel 1 (
  echo Cierra esta ventana, abre otra y vuelve a ejecutar preparar-windows.bat para actualizar PATH.
  goto failed
)
goto afterNodeInstall

:failed
echo.
echo No todo esta listo. Corrige los elementos marcados y vuelve a ejecutar preparar-windows.bat.
echo Este archivo no inicio WhatsApp ni modifico sesiones o datos de LA PURGA.
echo.
pause
exit /b 1
