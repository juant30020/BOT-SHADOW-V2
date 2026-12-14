# Inventario completo de SHADOW

Prefijo actual: `#`

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|

## Stickers y multimedia

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #1:1 | #recortar | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #1x1 | #recortar | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #facebook | facebook | downloads | Sí | REQUIERE CONFIGURACIÓN |
| #instagram | instagram | downloads | Sí | REQUIERE CONFIGURACIÓN |
| #pinterest | pinterest | downloads | Sí | REQUIERE CONFIGURACIÓN |
| #recortar | #recortar | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #s | #s | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #s-name | #s-name | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #s+a | #s | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #s2img | #toimg | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #s2mp4 | #tomp4 | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #soundcloud | soundcloud | downloads | Sí | PROBADO CON MOCK |
| #spotify | spotify | downloads | Sí | REQUIERE CONFIGURACIÓN |
| #square | #recortar | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #sticker | #s | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #stickertoimg | #toimg | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #stickertovideo | #tomp4 | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #stiker | #s | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #tiktok | tiktok | downloads | Sí | PROBADO CON MOCK |
| #toimg | #toimg | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #tomp4 | #tomp4 | chat policy | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #twitter | twitter | downloads | Sí | REQUIERE CONFIGURACIÓN |
| #ytmp3 | ytmp3 | downloads | Sí | REQUIERE CONFIGURACIÓN |
| #ytmp4 | ytmp4 | downloads | Sí | REQUIERE CONFIGURACIÓN |

## Herramientas de grupo

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #add | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #antilink | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #demote | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #goodbye | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #herramienta | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #hidetag | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #kick | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #promote | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |
| #welcome | group-tools | groups | Sí | REQUIERE CONFIGURACIÓN |

## Propietario

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #adminbot | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #alias | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #duracion | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #duración | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #grupo | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #grupos | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #limite | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #listagrupos | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #menu-owner | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #modulo | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #notificacion | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #paquete | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #permisos | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #permitir | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #prefijo | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #privado | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |
| #proveedor | module-management | owner | Sí | PROBADO AUTOMÁTICAMENTE |
| #quitar | #grupos | owner | Sí | SIN PRUEBAS AUTOMATIZADAS |

## Inteligencia artificial

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #ai | ai | ai | Sí | REQUIERE CONFIGURACIÓN |
| #ia | ai | ai | Sí | REQUIERE CONFIGURACIÓN |

## General y ayuda

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #ayuda | help | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #comandos | help | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #help | help | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |
| #menu | help | chat policy | Sí | PROBADO AUTOMÁTICAMENTE |

## HD e imágenes

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #hd | hd | hd | Sí | PROBADO CON MOCK |
| #mejorar | hd | hd | Sí | PROBADO CON MOCK |

## Descargas

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #play | play | downloads | Sí | REQUIERE CONFIGURACIÓN |

## LA PURGA

| Comando | Módulo | Permiso | Handler | Estado |
|---|---|---|---|---|
| #purga | purga | owner | Sí | REQUIERE CONFIGURACIÓN |

## Resumen

- Entradas de comando/alias registradas: 61
- Estados: {"SIN PRUEBAS AUTOMATIZADAS":21,"REQUIERE CONFIGURACIÓN":20,"PROBADO AUTOMÁTICAMENTE":16,"PROBADO CON MOCK":4}

PROBADO AUTOMÁTICAMENTE y PROBADO CON MOCK no significan que se haya validado una sesión real de WhatsApp o un servicio externo.

## Funciones automáticas

| Función | Implementación | Estado |
|---|---|---|
| Bienvenidas automáticas | plugins/groups.js → handleParticipantUpdate | IMPLEMENTADA; requiere verificación real de WhatsApp |
| Despedidas automáticas | plugins/groups.js → handleParticipantUpdate | IMPLEMENTADA; requiere verificación real de WhatsApp |
| Antienlaces | plugins/groups.js → observeMessage | IMPLEMENTADA |
| Antieliminación | plugins/groups.js → handleMessageUpdate/handleMessageDelete | IMPLEMENTADA |
| Reconexión | index.js → scheduleReconnect | IMPLEMENTADA; no inicia WhatsApp en esta auditoría |
| Bloqueo de instancia | utils/instanceLock.js | PROBADO AUTOMÁTICAMENTE |
