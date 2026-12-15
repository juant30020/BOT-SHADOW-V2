# Informe funcional de SHADOW

| Comando | Módulo | Implementado | Evidencia automatizada | Dependencia externa | Permisos | Estado |
|---|---|---|---|---|---|---|
| #1:1 | #recortar | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #1x1 | #recortar | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #add | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #adminbot | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #ai | ai | Sí | test/ai.test.cjs | AI provider credentials and network access | ai | REQUIERE CONFIGURACIÓN |
| #alias | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #antilink | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #ayuda | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #comandos | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #demote | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #duracion | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #duración | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #facebook | facebook | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #goodbye | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #grupo | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #grupos | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #hd | hd | Sí | test/hd.test.cjs | Availability and current terms of iLoveIMG | hd | PROBADO CON MOCK |
| #help | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #herramienta | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #hidetag | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #ia | ai | Sí | test/ai.test.cjs | AI provider credentials and network access | ai | REQUIERE CONFIGURACIÓN |
| #instagram | instagram | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #kick | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #limite | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #listagrupos | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #mejorar | hd | Sí | test/hd.test.cjs | Availability and current terms of iLoveIMG | hd | PROBADO CON MOCK |
| #menu | help | Sí | test/menu.test.cjs, test/commandAudit.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #menu-owner | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #modulo | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #notificacion | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #paquete | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #permisos | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #permitir | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #pinterest | pinterest | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #play | play | Sí | test/downloads.test.cjs | Wakafy API credentials; yt-dlp for name-based YouTube search | downloads | REQUIERE CONFIGURACIÓN |
| #prefijo | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #privado | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #promote | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #proveedor | module-management | Sí | test/integration.test.cjs | No requiere integración externa | owner | PROBADO AUTOMÁTICAMENTE |
| #purga | purga | Sí | test/purga.test.cjs | Authorized Purga owner and linked principal/admin groups | owner | REQUIERE CONFIGURACIÓN |
| #quitar | #grupos | Sí | Sin prueba vinculada | No requiere integración externa | owner | SIN PRUEBAS AUTOMATIZADAS |
| #recortar | #recortar | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #s | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s-name | #s-name | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #s+a | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #s2img | #toimg | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #s2mp4 | #tomp4 | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #soundcloud | soundcloud | Sí | test/downloads.test.cjs | Availability of SoundCloud public endpoints; no API credential is configured | downloads | PROBADO CON MOCK |
| #spotify | spotify | Sí | test/downloads.test.cjs | Wakafy API credentials and yt-dlp for track searches | downloads | REQUIERE CONFIGURACIÓN |
| #square | #recortar | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #sticker | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #stickertoimg | #toimg | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #stickertovideo | #tomp4 | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #stiker | #s | Sí | test/stickers.test.cjs, test/receive.test.cjs | No requiere integración externa | chat policy | PROBADO AUTOMÁTICAMENTE |
| #tiktok | tiktok | Sí | test/downloads.test.cjs | Availability and terms of the third-party TikTok downloader | downloads | PROBADO CON MOCK |
| #toimg | #toimg | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #tomp4 | #tomp4 | Sí | Sin prueba vinculada | No requiere integración externa | chat policy | SIN PRUEBAS AUTOMATIZADAS |
| #twitter | twitter | Sí | test/downloads.test.cjs | Wakafy API credentials | downloads | REQUIERE CONFIGURACIÓN |
| #welcome | group-tools | Sí | test/groups.test.cjs | Per-group opt-in and applicable WhatsApp administrator privileges | groups | REQUIERE CONFIGURACIÓN |
| #ytmp3 | ytmp3 | Sí | test/downloads.test.cjs | Wakafy API credentials; yt-dlp for name-based YouTube search | downloads | REQUIERE CONFIGURACIÓN |
| #ytmp4 | ytmp4 | Sí | test/downloads.test.cjs | Wakafy API credentials; yt-dlp for name-based YouTube search | downloads | REQUIERE CONFIGURACIÓN |

## Resumen

- Entradas de comando/alias: 61
- Entradas con estado registrado: 61
- Estados: {"SIN PRUEBAS AUTOMATIZADAS":21,"REQUIERE CONFIGURACIÓN":20,"PROBADO AUTOMÁTICAMENTE":16,"PROBADO CON MOCK":4}
- Comandos Wakaru analizados: 42
- Estados Wakaru: {"REQUIERE CONFIGURACIÓN":15,"BLOQUEADO":18,"PROBADO CON MOCK":3,"SIN PRUEBAS AUTOMATIZADAS":2,"PROBADO AUTOMÁTICAMENTE":4}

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

## Evidencia de ejecución — 14 de diciembre de 2026

| Comprobación | Resultado |
|---|---|
| `npm ci` | Correcto; npm informó 0 vulnerabilidades. Avisó que bloqueó scripts de instalación de dos dependencias; Baileys carga correctamente, sin conectarse. |
| `npm test` | 86 aprobadas, 0 fallidas, 0 omitidas. |
| `npm run audit:commands` | Correcto; 61 entradas, todas registradas con handler. |
| `npm run audit:wakaru` | Correcto; 42 entradas: 18 bloqueadas o ausentes, 15 requieren configuración, 7 tienen pruebas automatizadas vinculadas y 2 no tienen prueba vinculada. |
| Preparación Windows | Node.js, npm, FFmpeg, FFprobe, dependencias, SQLite y yt-dlp verificados. `instaloader` no está instalado; es opcional, pero limita el flujo de stickers desde enlaces de Instagram. |
| Backup/restauración | Aprobados con un proyecto temporal sanitizado; no se copió ni restauró la sesión real. |
| Groq real | No probado: falta `GROQ_API_KEY`; `GROQ_MODEL` quedó vacío y no se seleccionó un modelo sin consultar la API autenticada. |
| Wakafy real | `/healthz` respondió HTTP 200 y `/v1/auth/me` autenticó. No se consultaron Chat Completions ni rutas de descarga. |
| WhatsApp real | No probado ni iniciado; no se generó una sesión. |

Las 18 funciones Wakaru sin equivalente comprobado son: `afk`, `aistatus`,
`autodl`, `brat`, `delete`, `eval`, `family100`, `groupstatus`, `mlbb`, `mode`,
`remind`, `report`, `request`, `setlang`, `stats`, `toaudio`, `update` y
`wiki`. `eval` permanece bloqueado porque ejecuta código arbitrario. No se
presentan estas funciones como implementadas.
