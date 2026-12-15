# Informe funcional de SHADOW

| Comando | Módulo | Implementado | Evidencia automatizada | Dependencia externa | Permisos | Estado |
|---|---|---|---|---|---|---|
| #1:1 | #recortar | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #1x1 | #recortar | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #add | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #adminbot | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #ai | ai | Sí | test/ai.test.cjs | AI provider credentials and network access | ai | REQUIERE CONFIGURACIÓN |
| #alias | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #antilink | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #ayuda | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #comandos | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #demote | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #duracion | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #duración | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #facebook | facebook | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #goodbye | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #grupo | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #grupos | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #hd | hd | Sí | test/hd.test.cjs | Availability and current terms of iLoveIMG | hd | PROBADO CON MOCK |
| #help | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #herramienta | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #hidetag | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #ia | ai | Sí | test/ai.test.cjs | AI provider credentials and network access | ai | REQUIERE CONFIGURACIÓN |
| #instagram | instagram | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #kick | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #limite | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #listagrupos | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #mejorar | hd | Sí | test/hd.test.cjs | Availability and current terms of iLoveIMG | hd | PROBADO CON MOCK |
| #menu | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #menu-owner | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #modulo | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #notificacion | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #paquete | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #permisos | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #permitir | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #pinterest | pinterest | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #play | play | Sí | test/downloads.test.cjs | Wakafy API credentials; yt-dlp for name-based YouTube search | downloads | REQUIERE CONFIGURACIÓN |
| #prefijo | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #privado | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #promote | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #proveedor | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #purga | purga | Sí | test/purga.test.cjs | Authorized Purga owner and linked principal/admin groups | owner | REQUIERE CONFIGURACIÓN |
| #quitar | #grupos | Sí | test/ownerCommands.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #recortar | #recortar | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s-name | #s-name | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s+a | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s2img | #toimg | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s2mp4 | #tomp4 | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #soundcloud | soundcloud | Sí | test/downloads.test.cjs | Availability of SoundCloud public endpoints; no API credential is configured | downloads | PROBADO CON MOCK |
| #spotify | spotify | Sí | test/downloads.test.cjs | Wakafy API credentials and yt-dlp for track searches | downloads | REQUIERE CONFIGURACIÓN |
| #square | #recortar | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #sticker | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #stickertoimg | #toimg | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #stickertovideo | #tomp4 | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #stiker | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #tiktok | tiktok | Sí | test/downloads.test.cjs | Availability and terms of the third-party TikTok downloader | downloads | PROBADO CON MOCK |
| #toimg | #toimg | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #tomp4 | #tomp4 | Sí | test/mediaCommands.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #twitter | twitter | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #welcome | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #ytmp3 | ytmp3 | Sí | test/downloads.test.cjs | Wakafy API credentials; yt-dlp for name-based YouTube search | downloads | REQUIERE CONFIGURACIÓN |
| #ytmp4 | ytmp4 | Sí | test/downloads.test.cjs | Wakafy API credentials; yt-dlp for name-based YouTube search | downloads | REQUIERE CONFIGURACIÓN |

## Resumen

- Entradas de comando/alias: 61
- Entradas con estado registrado: 61
- Estados: {"PROBADO AUTOMÁTICAMENTE":37,"REQUIERE CONFIGURACIÓN":20,"PROBADO CON MOCK":4}
- Comandos Wakaru analizados: 0
- Estados Wakaru: {}

## Interpretación de resultados
- PROBADO AUTOMÁTICAMENTE indica pruebas de código asociadas; no acredita una sesión de WhatsApp ni una API real.
- PROBADO CON MOCK indica que la suite simula un servicio externo; no acredita disponibilidad de ese servicio.
- REQUIERE CONFIGURACIÓN identifica credenciales, herramientas o permisos necesarios.
- SIN PRUEBAS AUTOMATIZADAS significa que no hay una prueba de comportamiento vinculada al comando.
- NO FUNCIONAL identifica un comando sin registro o handler válido.

## Limitaciones
- Groq solo se prueba con credenciales reales si existe GROQ_API_KEY.
- Las operaciones reales de WhatsApp no se ejecutaron.
- Las descargas externas no se ejecutan en pruebas unitarias normales.
