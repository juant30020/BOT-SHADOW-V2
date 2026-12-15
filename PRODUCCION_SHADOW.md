# SHADOW — Guía de producción para Windows

Esta guía no inicia WhatsApp ni modifica la sesión. Ejecuta primero todos los diagnósticos y pruebas.

## Estado del equipo auditado — 14 de diciembre de 2026

- `npm ci`, las 86 pruebas automatizadas, ambas auditorías y el escaneo de
  dependencias/herramientas finalizaron correctamente. La salida completa está
  en `INFORME_FUNCIONALIDAD_SHADOW.md`.
- Node.js, FFmpeg, FFprobe, SQLite y yt-dlp están disponibles. `instaloader`
  falta; solo es necesario para la ruta de stickers desde enlaces de Instagram.
- El propietario central está configurado sin conflicto, pero el asistente de
  primera ejecución sigue pendiente. No existe una carpeta de sesión local:
  el emparejamiento debe hacerse manualmente al iniciar.
- Groq no está listo para consultas: falta `GROQ_API_KEY` y no hay modelo
  seleccionado. No se hizo ninguna petición real a Groq.
- Wakafy respondió salud HTTP 200 y autenticó; sus endpoints de IA y descarga
  no se probaron. Esto no certifica descargas de YouTube ni redes sociales.
- Veredicto: **preparado para un primer arranque manual con restricciones; no
  certificado para producción ni probado en WhatsApp real**.

## Preparación

1. Instala Node.js 20 o posterior, Git, FFmpeg y FFprobe.
2. Desde CMD, entra en la carpeta:

   ```bat
   cd /d G:\GitHub\BOT-SHADOW
   preparar-windows.bat
   ```

3. Completa el asistente:

   ```bat
   shadow.cmd setup
   shadow.cmd status
   shadow.cmd models
   ```

4. Define Groq con claves exclusivas:

   ```bat
   shadow.cmd set GROQ_API_KEY
   shadow.cmd models
   shadow.cmd provider ia groq
   shadow.cmd provider descargas wakafy
   ```

   Introduce la clave en el indicador sin eco. `shadow.cmd models` consulta los
   modelos disponibles para esa cuenta y permite seleccionar uno; no se fija
   un modelo sin comprobarlo.
   No uses `OPENAI_API_KEY` ni `WAKAFY_API_KEY` para Groq.

## Diagnóstico

```bat
shadow.cmd diagnose
shadow.cmd groq
shadow.cmd wakafy
shadow.cmd prepare
shadow.cmd test
shadow.cmd audit
```

La falta de `GROQ_API_KEY` es un estado pendiente. No indica una falla de Groq ni inicia una prueba real.

## Inicio controlado

No uses dos terminales ni dos copias de la carpeta. El bloqueo `.shadow-instance.lock` se crea exclusivamente, por lo que solo una instancia puede adquirirlo. Si queda un bloqueo obsoleto o dañado, el arranque se detiene sin borrarlo; verifica que no haya proceso SHADOW activo antes de quitar manualmente ese archivo.

```bat
shadow.cmd start
```

La vinculación real se hace manualmente. El proceso conserva `baileys_auth_info` ante desconexiones.

## Parada segura

En la ventana de SHADOW usa `Ctrl+C`. El proceso intenta liberar WebSocket y el bloqueo de instancia.

No ejecutes `taskkill`, `git reset --hard` ni borrado manual de `baileys_auth_info` durante una operación.

## Respaldo

Detén SHADOW y ejecuta:

```bat
npm run backup:shadow
npm run backup:shadow -- "D:\Respaldos"
```

El respaldo incluye:

- `.env`
- `baileys_auth_info`
- `config`
- `data`
- `purga`
- `notifications`

Excluye dependencias, logs, temporales y archivos regenerables.

Mantén una copia cifrada fuera del PC servidor. La clave Groq nunca debe guardarse dentro del documento o compartirse.

## Restauración

Primero detén SHADOW. Prueba sin modificar el sistema vivo:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restore-shadow.ps1 -Archive "D:\Respaldos\SHADOW-fecha.zip" -TestOnly
```

Si la prueba es válida:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\restore-shadow.ps1 -Archive "D:\Respaldos\SHADOW-fecha.zip"
```

El script conserva las carpetas existentes como copias con sufijo `pre-restore`.

## Reinicio de Windows

No configure el reinicio automático de WhatsApp hasta completar el arranque manual una vez.

Opciones admitidas:

- Programador de tareas: ejecutar `iniciar.bat` al inicio de sesión.
- Mantener Windows sin suspensión mientras usa alimentación.
- Revisar la configuración de tapa si el equipo es portátil.
- Habilitar reinicio automático después de un corte eléctrico en BIOS/UEFI.

El bloqueo evita instancias simultáneas después de reinicios.

## Actualización

```bat
shadow.cmd status
npm test
git status
```

No uses `git reset --hard`, `git clean -fd`, force pull ni `git checkout`.

No actualices si hay cambios locales. Crea primero un respaldo y revisa la divergencia con Git.

## Recuperación ante errores

- Sesión reemplazada o logout: no se borra automáticamente `baileys_auth_info`.
- Código 401/403: intervención humana requerida; no se crea una reconexión automática peligrosa.
- Groq 429: espera y reintento limitado.
- Groq sin modelo: ejecuta `shadow.cmd models`.
- Wakafy caído: cambia temporalmente solo la IA a Wakafy u OpenAI-compatible; no modifica descargas.
- Espacio insuficiente: conserva sesión, ejecuta diagnósticos y limpia respaldos antiguos únicamente después de verificar copias externas.

## Logs y almacenamiento

- `logs/combined.log`
- `logs/error.log`
- `logs/baileys-debug.log`, solo cuando `BOT_DEBUG_RECEIVE=1`

Los logs rotan a 5 MB con cinco archivos por destino. Nunca pegues archivos completos en canales públicos si contienen información privada.

## Datos sensibles

Nunca subas:

- `.env`
- `baileys_auth_info`
- `config/integration.json`
- `config/owners.json`
- `data/ai-memory.json`
- `purga/data/purga.sqlite`
- copias o archivos ZIP de respaldo
