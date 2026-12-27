# Guía de SHADOW

## Encender, detener y reiniciar

`SHADOW-INICIAR.bat` deja el bot trabajando en segundo plano; puedes cerrar la ventana. Un supervisor lo vuelve a levantar si se cae, con esperas de 3 segundos a 5 minutos. Tras 20 fallos seguidos al arrancar se detiene, para no reiniciar sin fin.

- No se abren dos copias a la vez.
- Si desconectas la USB, el bot se cierra y espera hasta una hora a que vuelva con la misma letra de unidad.
- Detén SHADOW antes de sacar la USB: `SHADOW-DETENER.bat`.
- Para que arranque con Windows: `SHADOW-MENU.bat`, opción 10.

## El panel

Se abre en `http://127.0.0.1:3737`. Todo lo que cambias se guarda y se aplica en el bot.

| Grupo | Secciones |
|---|---|
| Centro | Dashboard, WhatsApp y conexiones |
| Comunidad | Usuarios y grupos, Moderación, Denuncias, LA PURGA y Wakaru |
| Bot | Comandos, Plugins y módulos, Descargas |
| Inteligencia | IA, Proveedores y modelos |
| Sistema | Rendimiento, Logs, Bases de datos, Respaldos, Diagnósticos, Seguridad, Configuración general |

Pulsa `Ctrl+K` para buscar cualquier sección, grupo o persona.

**Nombres.** WhatsApp identifica a muchas personas con un código interno. SHADOW une ese código con el teléfono y el nombre público cuando la persona escribe o entra a un grupo. Quien nunca haya escrito puede aparecer solo con su número o sin nombre.

## Entrar desde el teléfono, en cualquier lugar

SHADOW usa Cloudflare Tunnel: no abre puertos en tu router y la conexión va cifrada.

1. Instala cloudflared en el equipo:

   ```powershell
   winget install --id Cloudflare.cloudflared
   ```

2. En **Seguridad**, cambia la contraseña y activa la verificación en dos pasos.
3. En la misma sección, enciende el acceso remoto y escanea el QR con tu teléfono.

La dirección gratuita cambia cada vez que se enciende. Para una fija, pulsa **Dirección fija** en Seguridad y sigue los pasos: se crea un túnel en tu cuenta de Cloudflare y se pega su código en el panel.

En el teléfono, "Agregar a la pantalla de inicio" lo deja como una aplicación.

## Inteligencia artificial

En **Proveedores** pones las claves; en **IA** eliges modelo, límites diarios, memoria y personalidad. Si el proveedor principal falla, SHADOW prueba los demás que tengan clave propia. Una clave rechazada o una cuota agotada no se reintenta.

## Módulos y permisos

- **Propietario**: los números de `OWNER_NUMBERS`. Es la única autoridad máxima.
- **Administradores del bot**: usan lo que el propietario les permite. No pueden nombrarse propietarios.
- **Administradores de WhatsApp**: moderan solo su grupo.

Un comando bloqueado queda bloqueado también por todos sus alias.

## Respaldos

SHADOW crea uno automático cada día y conserva los últimos. Cada respaldo incluye la sesión de WhatsApp, la configuración, las bases de datos y LA PURGA, con una huella por archivo para comprobar que está intacto. **Contiene tus claves y tu sesión: no lo compartas.**

Crear uno:

```powershell
node scripts/shadow-cli.js backup
```

Restaurar el más reciente, con SHADOW detenido:

```powershell
node scripts/shadow-cli.js restore ultimo
```

Antes de restaurar se guarda una copia de lo actual, terminada en `-previo`; restaurarla deshace el cambio. También acepta los ZIP de versiones anteriores, de los que toma solo los datos. Copia de vez en cuando la carpeta `backups` a otro disco: si se pierde la USB, se pierden ambos.

## Seguridad

- Contraseña de 10 caracteres o más y verificación en dos pasos.
- **Red local**: el panel solo responde en este equipo. Abrirlo a la red exige un certificado HTTPS propio (`SHADOW_PANEL_TLS_KEY` y `SHADOW_PANEL_TLS_CERT`); sin él, SHADOW lo mantiene cerrado aunque un ajuste antiguo o importado diga lo contrario. Desde el teléfono, usa el acceso remoto.
- Las claves se escriben desde el panel y nunca se vuelven a mostrar completas.
- No compartas `.env`, `baileys_auth_info`, `data` ni `backups`.

## Mantenimiento

- Los registros rotan solos en `logs`.
- **Rendimiento** muestra memoria, tiempos y errores reales; **Diagnósticos** prueba cada pieza.
- Tras cambiar código: `npm test`, y `node scripts/audit-commands.js --docs` para renovar la lista de comandos.

## Solución de problemas

| Qué pasa | Qué hacer |
|---|---|
| Olvidaste la clave del panel | `SHADOW-MENU.bat`, opción 12, y reinicia. La clave nueva queda en `data/.panel-initial-password` |
| Perdiste el teléfono de la verificación | Usa un código de recuperación o la misma opción 12, que también la quita |
| El panel no abre | `SHADOW-MENU.bat`, opción 8, para ver el error. Si el puerto está ocupado, SHADOW usa otro y la opción 2 abre el correcto |
| WhatsApp cerró la sesión | Opción 11 y escanea el QR. La sesión anterior queda en `backups` |
| "Ya está ejecutándose" sin estarlo | Opción 9 |
| La IA no responde | **IA** > Probar. Mostrará si falta la clave, si fue rechazada o si se agotó la cuota |
| Fallan YouTube o TikTok | Actualiza yt-dlp: `winget upgrade yt-dlp.yt-dlp` |
| No llegan stickers | Instala FFmpeg y vuelve a encender |
| Datos dañados | SHADOW recupera la copia `.bak` del día. Si no basta, restaura un respaldo |
