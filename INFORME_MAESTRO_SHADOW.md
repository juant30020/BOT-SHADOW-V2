# Informe maestro de SHADOW

## 1. Alcance y estado de esta auditoría

Este informe describe el estado observado en `G:\GitHub\BOT-SHADOW`, rama `feature/shadow-control-center`, commit base `d642025` (`v2.1`). Hay cambios locales previos y cambios de estabilización sin commit. Conforme a `AGENTS.md`, no se hizo commit, push, reset, clean ni pull.

SHADOW conserva el bot original de BotStickers y añade LA PURGA y SHADOW CONTROL CENTER. El destino operativo indicado por el proyecto es Termux sobre Android ARM64; Windows se usa para desarrollo, diagnóstico y lanzadores.

## 2. Arquitectura

- `index.js` carga configuración, bloqueo de instancia, plugins, conexión Baileys y cierre controlado.
- `core/commandRegistry.js` centraliza los comandos, aliases, módulos y permisos; `commandInventory.js` mantiene el inventario/auditoría.
- `plugins/` contiene stickers, multimedia, descargas, IA, grupos, propietario, módulos y LA PURGA.
- `services/` contiene proveedores y servicios de descargas/IA.
- `purga/` contiene el servicio, mensajes y almacenamiento independiente de LA PURGA.
- `control-center/` contiene SQLite, autenticación scrypt, sesiones, CSRF, telemetría, errores, WebSocket, API HTTP, políticas, proveedores, Wakaru y transferencia de configuración.
- `control-center/public/` es la interfaz estática en español. El backend sirve únicamente rutas estáticas conocidas y API autenticada.
- El proceso del bot inicia el panel en `127.0.0.1:3737` salvo que se desactive con `SHADOW_PANEL_ENABLED=0`. El acceso LAN requiere habilitación explícita después de cambiar la contraseña inicial.

## 3. Mensajes y políticas

Cada mensaje se normaliza y resuelve en el registro central. El motor de políticas puede aplicar prefijo, módulo, bloqueo, rate limit, proveedor y permisos por grupo. La configuración del panel se persiste en `data/control-center.sqlite` y se aplica durante el procesamiento real mediante `policyEngine` y `bridge`; no es solo una vista de SQLite.

El bloqueo de instancia evita dos conexiones simultáneas. La sesión Baileys vive en `baileys_auth_info/` y no se regenera durante las pruebas. La salida 42 representa cierre controlado para el supervisor.

## 4. Datos y protección

Datos protegidos: `.env`, `baileys_auth_info/`, `config/integration.json`, `config/owner.js`, `data/`, `purga/data/`, `notifications/` y `backups/`. Los respaldos contienen secretos y sesiones; no deben publicarse.

El panel usa cookies HttpOnly/SameSite Strict, tokens CSRF para mutaciones, hash scrypt de contraseñas, sesiones con token hash, rate limit de login/API, validación de JSON, bloqueo de prototipos, redacción de secretos, CSP y rutas estáticas allowlist. El host predeterminado es localhost. No se recomienda exponerlo a Internet.

## 5. Inventario de comandos

El auditor actual confirma 61 entradas (comandos y aliases), sin conflictos:

| Módulo | Entradas |
|---|---|
| `#recortar` | `#1:1`, `#1x1`, `#recortar`, `#square` |
| grupos | `#add`, `#antilink`, `#demote`, `#goodbye`, `#herramienta`, `#hidetag`, `#kick`, `#promote`, `#welcome` |
| propietario/grupos | `#duracion`, `#duración`, `#grupos`, `#limite`, `#listagrupos`, `#menu-owner`, `#paquete`, `#permitir`, `#privado`, `#quitar` |
| propietario/módulos | `#adminbot`, `#alias`, `#grupo`, `#modulo`, `#notificacion`, `#permisos`, `#prefijo`, `#proveedor` |
| IA | `#ai`, `#ia` |
| descargas | `#facebook`, `#instagram`, `#pinterest`, `#play`, `#soundcloud`, `#spotify`, `#tiktok`, `#twitter`, `#ytmp3`, `#ytmp4` |
| ayuda | `#ayuda`, `#comandos`, `#help`, `#menu` |
| multimedia | `#hd`, `#mejorar`, `#s2img`, `#s2mp4`, `#stickertoimg`, `#stickertovideo`, `#toimg`, `#tomp4` |
| stickers | `#s`, `#s-name`, `#s+a`, `#sticker`, `#stiker` |
| LA PURGA | `#purga` |

Estados auditados: 37 probados automáticamente, 20 que requieren configuración/credenciales o permisos reales y 4 probados con mock. Wakaru tiene referencias externas no implementadas cuando el repositorio de referencia está ausente.

## 6. Lanzamiento y scripts principales

La operación recomendada está documentada en [COMO_USAR_SHADOW.md](./COMO_USAR_SHADOW.md). En Windows, `preparar-windows.bat` prepara; `SHADOW-INICIAR.bat` ejecuta el supervisor; `SHADOW-PANEL.bat` abre el panel; `SHADOW-DETENER.bat` detiene; `SHADOW-DIAGNOSTICO.bat` diagnostica; `SHADOW-RESPALDO.bat` respalda; `SHADOW-REPARAR.bat` repara; `SHADOW-MENU.bat` reúne todas las opciones. `start.sh` es el flujo Termux.

Scripts relevantes: `scripts/shadow-supervisor.js`, `scripts/shadow-cli.js`, `scripts/check-installation.js`, `scripts/audit-commands.js`, `scripts/audit-wakaru-reference.js`, `scripts/benchmark-optimizations.js`, `scripts/backup-shadow.ps1`, `scripts/restore-shadow.ps1`, `scripts/windows-task-scheduler.ps1`, `scripts/set-env-value.js` y los diagnósticos de proveedores/herramientas.

## 7. Variables y almacenamiento

Variables relevantes incluyen `SHADOW_PANEL_ENABLED`, `SHADOW_PANEL_PORT`, `SHADOW_PANEL_PASSWORD`, `FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH`, `INSTALOADER_PATH`, las claves/modelos de proveedores y `FFMPEG_MAX_CONCURRENT`. Los valores no se incluyen en este informe.

Configuración global: `config/settings.js`, `config/env.js`, `config/owner.js`, `config/integration.js`. La configuración persistente del panel vive en `data/control-center.sqlite`; LA PURGA usa su almacenamiento bajo `purga/data/` y el bot conserva sus datos de sesión en `baileys_auth_info/`.

## 8. Pruebas ejecutadas

Resultados de esta auditoría:

- `node --check control-center/public/app.js`: correcto.
- `npm test`: **120 aprobadas, 0 fallidas**.
- `npm run audit:commands`: **61 entradas consistentes**.
- `node scripts/check-installation.js`: correcto en Windows; Node 24.22.1, FFmpeg/FFprobe, dependencias, SQLite y Git disponibles; Instaloader opcional ausente.
- `node scripts/shadow-cli.js status`: configuración inicial completa, sesión existente, proveedores configurados sin revelar valores.
- `node scripts/shadow-supervisor.js status`: bot y supervisor detenidos; panel sin respuesta.
- `node scripts/benchmark-optimizations.js`: Node 24.22.1/win32; Purga 150 elementos, 85.59 ms, 50 guardados; IA 100 iteraciones, 92.64 ms. Estas cifras son una medición puntual y no demuestran rendimiento 24/7.
- `npm run audit:wakaru`: código 2 porque no existe `G:\GitHub\Wakaru`; se documenta como dependencia externa pendiente, no como funcionalidad inventada.

No se realizó conexión WhatsApp real ni se enviaron mensajes.

## 9. Hallazgos y cambios de estabilización

Se conservaron los cambios locales existentes y se corrigieron los lanzadores para que propaguen errores: el menú incluye reparación, el panel no abre el navegador si el servicio sigue sin responder, el respaldo/reparación/diagnóstico devuelven fallo cuando corresponde e `iniciar.bat` delega al supervisor recomendado para evitar un flujo duplicado.

Pendientes o limitaciones: registro real de Task Scheduler requiere acción del usuario; las integraciones externas necesitan credenciales/servicios; Wakaru requiere su repositorio externo; no se puede afirmar disponibilidad 24/7 sin una prueba prolongada; el estado remoto no se publicó porque `AGENTS.md` prohíbe commit/push sin autorización adicional.

## 10. Repetición segura

```powershell
npm test
npm run audit:commands
npm run audit:wakaru
node scripts\check-installation.js
node scripts\benchmark-optimizations.js
node scripts\shadow-cli.js status
node scripts\shadow-supervisor.js status
```

Ejecuta estas comprobaciones con el bot detenido cuando una prueba pueda tocar sesión, archivos de configuración o bases locales.
