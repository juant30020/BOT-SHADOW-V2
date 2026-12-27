# SHADOW

Bot de WhatsApp que se ejecuta en tu propio equipo, con panel web, inteligencia artificial, descargas, stickers, moderación de grupos y LA PURGA. Funciona en Windows 10 u 11 (también desde una USB) y en Android con Termux.

## Empezar en Windows

1. Instala [Node.js 20 o posterior](https://nodejs.org) y FFmpeg (`winget install --id Gyan.FFmpeg`).
2. Abre `SHADOW-INICIAR.bat`. La primera vez instala las dependencias, enciende el bot y abre el panel.
3. Entra con la clave de `data/.panel-initial-password`. El panel te pedirá cambiarla.
4. En **WhatsApp**, escanea el QR desde tu teléfono: Dispositivos vinculados > Vincular un dispositivo.
5. En **Configuración**, comprueba que tu número figura como propietario.

En Android: `bash start.sh` dentro de Termux.

## Uso diario

| Archivo | Para qué |
|---|---|
| `SHADOW-MENU.bat` | Menú con todo: encender, detener, respaldos, diagnóstico y recuperación |
| `SHADOW-INICIAR.bat` | Encender y abrir el panel |
| `SHADOW-PANEL.bat` | Abrir el panel |
| `SHADOW-DETENER.bat` | Detener guardando los datos |

Las mismas acciones existen en `node scripts/shadow-cli.js help`.

## Guías

- [Guía de uso](docs/GUIA.md): panel, acceso remoto, respaldos, seguridad y solución de problemas.
- [Comandos](docs/COMANDOS.md): los 82 comandos y alias, con su estado.
- [Informe de auditoría](docs/INFORME.md): qué se encontró, qué se corrigió y qué queda pendiente.

SHADOW parte de BotStickers y conserva sus comandos. Consulta `LICENSE`.
