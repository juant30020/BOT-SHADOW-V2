@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Falta Node.js 20 o más nuevo. Descárgalo de https://nodejs.org
  pause
  exit /b 1
)
node -e "process.exit(+process.versions.node.split('.')[0]<20?1:0)"
if errorlevel 1 (
  echo Se necesita Node.js 20 o más nuevo. Descárgalo de https://nodejs.org
  pause
  exit /b 1
)

node scripts\check-media-tools.js
if errorlevel 1 (
  echo Instala FFmpeg y FFprobe o configura FFMPEG_PATH y FFPROBE_PATH en .env.
  pause
  exit /b 1
)

where yt-dlp >nul 2>nul
if errorlevel 1 echo Opcional: para hacer stickers desde links instala yt-dlp con: winget install yt-dlp.yt-dlp
where instaloader >nul 2>nul
if errorlevel 1 if not defined INSTALOADER_PATH echo Opcional: para stickers desde links de Instagram instala instaloader con: pip install instaloader

if defined BOT_NO_UPDATE_CHECK goto skipupdate
if not exist ".git" (
  echo Actualización automática desactivada: esta copia no es un clon Git de BOT-SHADOW.
  goto skipupdate
)
where git >nul 2>nul
if errorlevel 1 goto skipupdate
node utils\safeUpdate.js
if errorlevel 2 (
  set "BOT_NO_UPDATE_CHECK=1"
  call "%~f0"
  exit /b
)
:skipupdate

node -e "const d=Object.keys(require('./package.json').dependencies||{});process.exit(d.some(x=>!require('fs').existsSync('node_modules/'+x+'/package.json'))?1:0)"
if errorlevel 1 (
  echo Instalando dependencias...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo No se pudieron instalar las dependencias. Revisa tu internet.
    pause
    exit /b 1
  )
)

node scripts\shadow-cli.js setup --first-run
if errorlevel 1 (
  echo La configuracion inicial se cancelo o necesita revision.
  pause
  exit /b 1
)

:loop
node index.js
if errorlevel 42 (
  echo SHADOW se cerró de forma segura.
  exit /b 0
)
echo El bot se cerró. Reiniciando en 5 s. Cierra la ventana para salir.
timeout /t 5 /nobreak >nul
goto loop
