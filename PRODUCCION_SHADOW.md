# SHADOW CONTROL CENTER — Informe y Guía de Producción

Documentación de estado verificable y operación en producción para **BOT-SHADOW + SHADOW CONTROL CENTER** (rama `feature/shadow-control-center`).

---

## 1. Estado real verificado — 15 de diciembre de 2026

| Verificación | Resultado observado |
|---|---|
| `npm test` | **120 aprobadas, 0 fallidas, 0 omitidas** (suites originales + Fases 1–9). |
| `npm run audit:commands` | **61 entradas** de comando/alias consistentes (`0` fallos): 37 probadas automáticamente, 20 requieren configuración externa/permisos de grupo y 4 probadas con mock; **0** sin pruebas automatizadas. |
| `node --check control-center/public/app.js` | Sintaxis válida (código `0`). |
| `node scripts/check-installation.js` | Node.js `v24.22.1`, npm `12.2.1`, FFmpeg `9.1`, FFprobe `9.1`, 7 dependencias npm puras, SQLite WASM (`sql.js`), temporales, Git `2.56.1`, `.env` y `yt-dlp` `2026.12.12` en `[OK]`; `instaloader` `[OPCIONAL]` ausente. |
| `node scripts/shadow-cli.js status` | Propietario configurado localmente, IA `groq` (`openai/gpt-oss-20b`), Descargas `wakafy`, `.env` con claves ocultas, sesión `baileys_auth_info/` existente. |
| `node scripts/shadow-supervisor.js repair` | Directorios válidos, `config/integration.json` válido, sin bloqueos obsoletos, sesión y `LA PURGA` intactos. |
| `npm run audit:wakaru` | El clon externo `../Wakaru` no está presente en disco; el módulo [control-center/wakaru.js](file:///G:/GitHub/BOT-SHADOW/control-center/wakaru.js) expone las funciones integradas y marca las 18 referencias externas ausentes como `NO IMPLEMENTADO` / `BLOQUEADO` (`eval`). |
| Benchmarks reales (`scripts/benchmark-optimizations.js`) | `PurgaStore` (150 msgs / 50 part.): `375.16 ms → 74.69 ms` (**5.0× más rápido** vs. línea base de Fase 7). Memoria IA (100 iter.): `144.65 ms → 71.22 ms` (**2.0× más rápido** vs. línea base de Fase 7). |
| WhatsApp real y Task Scheduler vivo | No se inició conexión en vivo con WhatsApp ni se registró la tarea en Task Scheduler durante las pruebas automatizadas. |

---

## 2. Seguridad e integridad verificadas

- **Sin dependencias nativas C++:** se conservan exactamente las 7 dependencias originales de [package.json](file:///G:/GitHub/BOT-SHADOW/package.json).
- **Servidor web seguro por defecto:** escucha únicamente en `127.0.0.1:3737`; el acceso LAN (`0.0.0.0`) permanece deshabilitado por defecto y bloqueado hasta cambiar la contraseña inicial de `data/.panel-initial-password`.
- **Autenticación y CSRF:** contraseñas con `scrypt` + `timingSafeEqual`, sesiones con token SHA-256 en `data/control-center.sqlite`, cookies `HttpOnly; SameSite=Strict`, verificación `X-CSRF-Token`, limitador anti-fuerza bruta (`429`) y cabecera CSP estricta (`script-src 'self'`).
- **Protección contra exposición de secretos:** redacción profunda (`control-center/security.js`) en API, logs, errores y exportaciones; `.env` respaldado en `backups/env/` antes de actualizar claves.
- **Actualizador seguro (`utils/safeUpdate.js`):** protege `control-center/`, `backups/`, `data/`, `purga/data/`, `baileys_auth_info/`, `.env`, `config/`, los 7 lanzadores `SHADOW-*.bat`, `scripts/shadow-supervisor.js` y `scripts/windows-task-scheduler.ps1`.

---

## 3. Operaciones rápidas de producción

- **Manual completo:** consulta [MANUAL_SHADOW_CONTROL_CENTER.md](file:///G:/GitHub/BOT-SHADOW/MANUAL_SHADOW_CONTROL_CENTER.md).
- **Menú principal Windows (doble clic):** `SHADOW-MENU.bat`
- **Iniciar 24/7:** `SHADOW-INICIAR.bat` (o `node scripts/shadow-supervisor.js start-bg`)
- **Abrir panel web:** `SHADOW-PANEL.bat` (`http://127.0.0.1:3737`)
- **Detener de forma segura:** `SHADOW-DETENER.bat` (o `node scripts/shadow-supervisor.js stop`)
- **Diagnóstico integral:** `SHADOW-DIAGNOSTICO.bat`
- **Respaldo completo:** `SHADOW-RESPALDO.bat` (crea `.zip` en `backups\`)
- **Restauración verificada:**
  ```bat
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restore-shadow.ps1 -Archive "backups\SHADOW-FECHA.zip" -TestOnly
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restore-shadow.ps1 -Archive "backups\SHADOW-FECHA.zip"
  ```
- **Instalar inicio automático Windows (manual cuando lo decidas):**
  ```bat
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows-task-scheduler.ps1 -Action install
  ```
