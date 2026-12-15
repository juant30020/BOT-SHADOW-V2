# Cómo usar SHADOW

Guía operativa para la copia local de BOT-SHADOW. SHADOW es un bot de WhatsApp basado en Node.js y Baileys; el panel administrativo se ejecuta dentro del mismo proceso del bot.

## Ruta recomendada en Windows

1. **Primera instalación:** ejecuta `preparar-windows.bat` una sola vez. Comprueba Node.js 20+, FFmpeg/FFprobe, instala dependencias con `npm ci`, crea `.env` si falta y ejecuta el diagnóstico inicial. No inicia WhatsApp.
2. **Uso diario:** ejecuta `SHADOW-INICIAR.bat`. Inicia el supervisor en segundo plano y evita una segunda instancia mediante bloqueos.
3. **Panel:** ejecuta `SHADOW-PANEL.bat`. Solo abre `http://127.0.0.1:3737` cuando el panel responde. Si no está iniciado, pregunta si debe iniciar SHADOW.
4. **Detener:** ejecuta `SHADOW-DETENER.bat`. Envía una parada controlada al supervisor y al bot.
5. **Menú:** `SHADOW-MENU.bat` reúne inicio, panel, detener, reinicio, diagnóstico, respaldo, logs, dependencias, reparación e inicio automático.

El navegador no mantiene vivo al bot. Cerrar el navegador no detiene SHADOW; detener SHADOW tampoco borra la sesión de WhatsApp.

## Contraseña del panel

En el primer inicio, si no existe `SHADOW_PANEL_PASSWORD` en `.env`, se genera una contraseña aleatoria en `data/.panel-initial-password`. Léela localmente y no la compartas. Después de entrar, cámbiala en **Configuración**. El archivo temporal se elimina al cambiarla.

También puede definirse `SHADOW_PANEL_PASSWORD` antes del primer arranque. No se documentan valores reales de claves.

El panel escucha por defecto solo en `127.0.0.1:3737`. Para acceso desde otro PC de la misma red, cambia primero la contraseña inicial y habilita LAN desde **Configuración**; usa una red de confianza y el firewall. No expongas el puerto directamente a Internet.

## Respaldo y restauración

Antes de respaldar o restaurar, detén SHADOW. `SHADOW-RESPALDO.bat` copia `.env`, `baileys_auth_info`, `config`, `data`, `purga` y `notifications` a `backups\` y crea un ZIP. El respaldo contiene información privada: guárdalo fuera del repositorio.

Para validar un ZIP sin restaurar:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-shadow.ps1 -Archive 'C:\ruta\SHADOW-20261215-120000.zip' -TestOnly
```

Para restaurar, detén SHADOW, conserva el `.pre-restore-*` que el script crea y ejecuta:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-shadow.ps1 -Archive 'C:\ruta\SHADOW-20261215-120000.zip'
```

No borres ni regeneres `baileys_auth_info`, `data`, `purga/data`, `config/integration.json` ni `.env` sin un respaldo válido.

## Inicio automático

Desde `SHADOW-MENU.bat`, opción 10, instala o elimina la tarea de Task Scheduler. También puedes consultar el estado:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-task-scheduler.ps1 -Action status
```

La tarea usa el supervisor; no crea una segunda conexión si ya existe un bloqueo vivo.

## USB, cambio de PC y Termux

- **USB:** copia el proyecto completo a otra unidad, instala Node.js/FFmpeg en el PC destino y ejecuta el preparador. Las rutas se resuelven desde la carpeta del proyecto. Copia `.env` y `baileys_auth_info` únicamente mediante un respaldo privado.
- **Otro PC:** detén el bot en el PC anterior, restaura el respaldo en el nuevo PC y ejecuta el diagnóstico. No arranques ambos equipos con la misma sesión.
- **Termux:** usa `start.sh` desde la carpeta del proyecto. Si está en almacenamiento compartido, el script propone copiarlo al directorio privado de Termux. Instala Node.js LTS y FFmpeg mediante `pkg` cuando sea necesario. Deja Termux abierto y usa `termux-wake-lock` si está disponible.

```sh
cd ~/BOT-SHADOW
bash start.sh
```

Windows es una plataforma de desarrollo/prueba; el destino operativo del proyecto sigue siendo Termux/Android ARM64.

## Inventario de lanzadores

| Archivo | Función real | Inicia bot | Detiene | Panel | Requiere |
|---|---|---:|---:|---:|---|
| `preparar-windows.bat` | Instalación y comprobación inicial | No | No | No | Node, npm; opcional winget/Git/Python |
| `SHADOW-MENU.bat` | Menú administrativo | Según opción | Según opción | Según opción | Node y PowerShell |
| `SHADOW-INICIAR.bat` | Arranque supervisado en segundo plano | Sí | No | Indirecto | Node; FFmpeg recomendado |
| `SHADOW-PANEL.bat` | Comprueba panel y abre navegador | No, salvo confirmación | No | Sí | Node y navegador |
| `SHADOW-DETENER.bat` | Parada controlada | No | Sí | No | Node |
| `SHADOW-DIAGNOSTICO.bat` | Estado, instalación, proveedores y comandos | No | No | No | Node y PowerShell |
| `SHADOW-RESPALDO.bat` | Respaldo de datos privados | No | No | No | PowerShell |
| `SHADOW-REPARAR.bat` | Limpia bloqueos obsoletos y verifica carpetas | No | No | No | Node |
| `iniciar.bat` | Compatibilidad; delega a `SHADOW-INICIAR.bat` | Sí | No | Indirecto | Node |
| `shadow.cmd` | Acceso a `shadow-cli.js` | No | No | No | Node |
| `start.sh` | Arranque/reinicio para Termux/Linux | Sí | No | Integrado al bot | Bash, Node, FFmpeg |

Los scripts `scripts/backup-shadow.ps1` y `scripts/restore-shadow.ps1` son operaciones avanzadas y no deben ejecutarse con SHADOW activo.

## Problemas frecuentes

- **No inicia:** ejecuta `SHADOW-DIAGNOSTICO.bat`; revisa Node.js 20+, FFmpeg/FFprobe, `.env` y `logs/supervisor.log`.
- **Panel sin respuesta:** inicia SHADOW, espera unos segundos y vuelve a ejecutar `SHADOW-PANEL.bat`. El puerto predeterminado es 3737.
- **Segunda instancia:** detén la instancia anterior con `SHADOW-DETENER.bat`; no borres manualmente bloqueos si el PID sigue vivo.
- **Wakaru:** `npm run audit:wakaru` puede devolver código 2 si no existe `G:\GitHub\Wakaru`; eso significa que faltan referencias externas, no que se hayan implementado.
- **Proveedores:** Groq/Wakafy/OpenAI-compatible requieren sus credenciales y conectividad; los diagnósticos no envían mensajes de WhatsApp.
- **Multimedia:** instala FFmpeg y FFprobe; `yt-dlp` e Instaloader son opcionales.

## Comprobaciones útiles

```powershell
node scripts\shadow-cli.js status
node scripts\shadow-supervisor.js status
npm test
npm run audit:commands
node scripts\check-installation.js
```

No se debe simular una conexión real de WhatsApp ni enviar mensajes durante una auditoría sin autorización explícita.
