# Manual Completo — SHADOW CONTROL CENTER

Centro de administración local y en red LAN para **BOT-SHADOW**, compatible con **Windows 10/11**, **Android (Termux ARM64)** y **ejecución portátil desde USB** (sin rutas ni letras de unidad fijas).

---

## 1. Requisitos e instalación

### Requisitos comunes
- **Node.js 20 o posterior** (recomendado LTS).
- **FFmpeg y FFprobe** (con soporte `libwebp` para stickers).
- **Opcionales para enlaces:** `yt-dlp` (TikTok, YouTube, X, Facebook, Pinterest) e `instaloader` (Instagram).
- Todas las dependencias npm (`@whiskeysockets/baileys`, `fluent-ffmpeg`, `node-webpmux`, `pino`, `qrcode-terminal`, `sql.js`, `winston`) son JavaScript/WASM puras sin compilación nativa C++.

### Preparación en Windows (incluyendo USB)
1. Copia o clona el proyecto en tu disco o memoria USB (por ejemplo `E:\GitHub\BOT-SHADOW` o `G:\GitHub\BOT-SHADOW`).
2. Haz doble clic en `preparar-windows.bat`.
   - Instala dependencias reproducibles (`npm ci`).
   - Verifica Node.js, FFmpeg, FFprobe, SQLite WASM y `yt-dlp`.
   - Crea `.env` desde `.env.example` sin sobrescribir claves existentes.
3. Si aún no configuraste claves o propietario, ejecuta `shadow.cmd setup` o administra los proveedores luego desde el panel web.

### Preparación en Android (Termux)
1. Dentro de Termux ejecuta:
   ```bash
   bash start.sh
   ```
2. `start.sh` verifica almacenamiento interno (`$HOME`), Node.js, `ttf-dejavu`, `ffmpeg`, actualizaciones seguras y arranca `node index.js` (que también levanta SHADOW CONTROL CENTER en `127.0.0.1:3737` salvo que definas `SHADOW_PANEL_ENABLED=0`).

---

## 2. Operación diaria con doble clic (Windows)

Usa directamente los accesos en la carpeta raíz del proyecto (no necesitas recordar comandos):

| Archivo | Función |
|---|---|
| `SHADOW-MENU.bat` | Menú interactivo completo (opciones 1 al 9). |
| `SHADOW-INICIAR.bat` | Inicia SHADOW en segundo plano con el supervisor 24/7 (sin duplicar instancias). |
| `SHADOW-PANEL.bat` | Comprueba el servidor en el puerto `3737` (ofrece iniciarlo si está apagado) y abre el panel web. |
| `SHADOW-DETENER.bat` | Detiene limpiamente el bot, el servidor web y el supervisor, guardando bases y liberando bloqueos. |
| `SHADOW-DIAGNOSTICO.bat` | Revisa estado del supervisor, Node.js, FFmpeg, Groq, Wakafy y auditoría de los 61 comandos. |
| `SHADOW-RESPALDO.bat` | Crea una copia de seguridad `.zip` en `backups\` con `.env`, sesión, `config`, `data` y `purga`. |
| `SHADOW-REPARAR.bat` | Reparación segura no destructiva: limpia bloqueos de PIDs muertos, valida JSON/carpetas y conserva sesión y datos. |

> [!IMPORTANT]
> El bot de WhatsApp **no depende del navegador**. Puedes cerrar el panel web o el navegador y SHADOW seguirá funcionando en segundo plano bajo el supervisor.

---

## 3. Panel Web SHADOW CONTROL CENTER

### Primer acceso y contraseña
- URL local predeterminada: `http://127.0.0.1:3737`
- Al iniciar por primera vez (si no definiste `SHADOW_PANEL_PASSWORD` en `.env`), el sistema genera una contraseña aleatoria segura y la guarda únicamente en `data/.panel-initial-password` (permisos locales restringidos).
- Inicia sesión en el navegador con esa clave y **cámbiala inmediatamente** en **Configuración → Seguridad y Contraseña del Panel**. Al cambiarla, el archivo temporal `data/.panel-initial-password` se elimina automáticamente.

### Navegación y funciones
- **Buscador global:** pulsa `Ctrl + K` en cualquier pantalla para saltar rápido a grupos, comandos o contactos.
- **Tema:** botón `◐` en la barra superior para alternar entre modo oscuro y claro.
- **Dashboard y Rendimiento:** estado en tiempo real vía WebSocket (`/ws`), uso de CPU, RAM, espacio libre en disco, Event Loop Lag/Utilization, percentiles reales (`p50`, `p95`, `p99`), gráficas en vivo y alertas configurables.

---

## 4. Acceso desde otro PC en la misma red local (LAN)

Por seguridad, el servidor escucha **únicamente en `127.0.0.1:3737`** por defecto. Para abrirlo desde otro computador de tu misma red Wi-Fi o Ethernet:

1. **Cambia la contraseña inicial** en **Configuración** (el sistema bloquea habilitar LAN mientras siga activa la clave inicial generada).
2. En **Configuración → Servidor Web y Red Local (LAN)**, activa **"Habilitar acceso desde otro PC en la misma red local (LAN)"** y guarda.
3. Reinicia SHADOW (`SHADOW-MENU.bat` → opción `4` o `SHADOW-DETENER.bat` + `SHADOW-INICIAR.bat`).
4. Consulta la IP local del PC servidor en la misma pantalla de **Configuración** (o ejecutando `ipconfig` en Windows / buscando la dirección `IPv4` de tu adaptador de red, por ejemplo `192.168.1.50`).
5. En el otro PC conectado a la misma red, abre:
   `http://192.168.1.50:3737`
6. Si Windows Firewall pregunta al abrir el puerto `3737`, permite el acceso únicamente en **Redes privadas** (nunca en redes públicas).

### Condiciones de seguridad obligatorias para LAN
- **No expongas el puerto `3737` directamente a Internet** (no abras port-forwarding en tu router sin un túnel cifrado como WireGuard/Tailscale o proxy HTTPS con TLS).
- El tráfico HTTP/WS local no usa HTTPS; úsalo solo en tu red doméstica o privada de confianza.
- El panel exige autenticación por cookie `HttpOnly; SameSite=Strict`, token anti-CSRF en toda modificación y bloquea intentos repetidos de contraseña con HTTP `429`.

---

## 5. Administración de grupos, contactos, permisos y comandos

### Grupos independientes (`cc_group_overrides`)
- Cada grupo hereda los valores globales y permite sobrescribir **de forma aislada** sin afectar a los demás grupos:
  - Prefijo propio del grupo (ej. `!` mientras otros grupos siguen usando `#`; `LA PURGA` conserva siempre el prefijo global por seguridad).
  - Bloqueo completo del grupo (`blocked`).
  - Módulos habilitados (`stickers`, `utilities`, `downloads`, `ai`, `hd`, `groups`, `purga`).
  - Herramientas de moderación (`welcome`, `goodbye`, `antilink`, `antidelete`, `hidetag`, `kick`, `add`, `promote`, `demote`) y textos personalizados.
  - Rate-limit estricto y proveedor de IA por grupo.

### Contactos y Permisos
- **Contactos:** índice real construido desde mensajes recibidos y participantes de grupos compartidos (`nombre`, `número`, `LID`, `JID`, mensajes/comandos y foto bajo demanda si está disponible). No se inventan datos ausentes.
- **Permisos:** gestión visual validada en backend para `botAdmins`, `allowedGroups`, activación global en grupos/privados, roles/bloqueos por usuario y restricciones por comando/grupo.

### Módulos, Comandos, LA PURGA y Wakaru
- **Módulos y Comandos:** muestra las **61 entradas reales** de comandos y alias, su estado de pruebas y permite crear o restablecer alias personalizados validando conflictos en tiempo real.
- **LA PURGA:** vincula grupo principal/administrativo, consulta participantes salvados/inactivos/excluidos, envía avisos y finaliza o cancela rondas usando la misma base `purga/data/purga.sqlite` sin abrir otra sesión WhatsApp.
- **Wakaru:** muestra la auditoría real de compatibilidad; las funciones no implementadas permanecen marcadas como `NO IMPLEMENTADO` o `BLOQUEADO` (`eval`) sin simular comandos falsos.

---

## 6. APIs, Proveedores, Descargas y Centro de Errores

- **Descargas e IA:**
  - Historial persistente en `data/control-center.sqlite` (`cc_downloads`) con plataforma, consulta, título, tamaño, latencia y causa de fallo.
  - Gestión de proveedor de IA (`groq`, `wakafy`, `openai-compatible`), consulta de modelos activos de Groq (`/models`), pruebas de conectividad y edición segura de `.env` (respalda antes en `backups/env/` y conserva claves existentes si dejas el campo vacío).
  - Limpieza de temporales configurable (`tempMaxAgeHours`) con ejecución manual inmediata.
- **Logs y Errores:**
  - Captura deduplicada por huella (`cc_errors`) con correlación, frecuencia, stack redactado y estado (`open`, `investigating`, `resolved`).
  - Visor de cola reciente de `logs/combined.log` y `logs/error.log` (secretos redactados), diagnóstico automático de solo lectura y exportación JSON.

---

## 7. Operación 24/7 e inicio automático en Windows (Task Scheduler)

El script `scripts/windows-task-scheduler.ps1` prepara la tarea programada `BOT-SHADOW-AutoStart` apuntando a la ruta actual del proyecto. **No se registra automáticamente sin tu acción.**

### Instalar el inicio automático paso a paso
1. Abre `SHADOW-MENU.bat` con doble clic y elige la opción **`9` (Configurar inicio automatico con Windows)** → **`A` (Instalar / actualizar tarea al iniciar sesion)**.
2. O desde PowerShell en la carpeta del proyecto:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows-task-scheduler.ps1 -Action install
   ```
   *(Para arranque antes de iniciar sesión de usuario, abre PowerShell como Administrador y añade `-AtStartup`.)*
3. Para consultar o quitar la tarea:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows-task-scheduler.ps1 -Action status
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows-task-scheduler.ps1 -Action uninstall
   ```

### Límites reales y portabilidad USB
- Si Windows se apaga o hay un corte eléctrico, el bot se detiene; al encender Windows nuevamente, la tarea programada inicia el supervisor, limpia bloqueos obsoletos de PIDs muertos y reconecta usando `baileys_auth_info`.
- Si conectas tu memoria USB en otro PC o Windows le asigna **otra letra de unidad** (por ejemplo cambia de `E:` a `G:`), vuelve a abrir `SHADOW-MENU.bat` → opción `9` → `A` para actualizar la ruta en Task Scheduler.

---

## 8. Respaldos, exportación de configuración y restauración

### Respaldo completo del proyecto
- Haz doble clic en `SHADOW-RESPALDO.bat` (guarda en `backups\SHADOW-AAAAMMDD-HHMMSS.zip`, excluido de Git).
- Incluye: `.env`, `baileys_auth_info`, `config`, `data` (`control-center.sqlite`, `ai-memory.json`, `notifications.json`), `purga` (`purga.sqlite`).
- Para probar o restaurar un respaldo (con el bot detenido via `SHADOW-DETENER.bat`):
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restore-shadow.ps1 -Archive "backups\SHADOW-FECHA.zip" -TestOnly
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restore-shadow.ps1 -Archive "backups\SHADOW-FECHA.zip"
  ```

### Exportar / Importar configuración desde el panel web
- En **Configuración → Respaldo e importación de configuración**, usa **Exportar JSON** para guardar políticas, prefijos, alias, ajustes del panel, overrides por grupo y permisos (no exporta contraseñas del panel ni claves API de `.env`).
- Al usar **Importar JSON**, el backend valida el esquema completo, protege el número de propietario activo, guarda un respaldo automático en `backups/config-imports/` y revierte cambios si ocurre algún error.

---

## 9. Solución de problemas comunes

- **"El puerto 3737 ya está en uso" o "SHADOW ya está ejecutándose":** ejecuta `SHADOW-DETENER.bat` o revisa si hay otra ventana de Node ejecutando el proyecto. Si cerró por corte de luz, ejecuta `SHADOW-REPARAR.bat`.
- **Groq falla o no responde:** ve a **Descargas e IA**, verifica que `GROQ_API_KEY` esté configurada, pulsa **Consultar modelos Groq** para elegir un modelo activo y usa **Probar Groq**.
- **WhatsApp no conecta:** verifica que `baileys_auth_info/creds.json` exista y revisa la pestaña **Logs y Errores**. Si WhatsApp cerró sesión (código `401`) o suspendió el número (`403`), el bot no reconecta automáticamente para proteger la sesión y requiere revisión humana.
- **Actualizaciones:** usa el actualizador seguro (`utils/safeUpdate.js`), que protege automáticamente `control-center/`, `backups/`, `data/`, `purga/data/`, `baileys_auth_info/`, `.env`, `config/` y los lanzadores `SHADOW-*.bat`.
