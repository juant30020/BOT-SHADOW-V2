# Informe de auditoría de SHADOW

26 de diciembre de 2026. Solo recoge lo comprobado; lo que falta probar está al final.

## Resultado

- 228 pruebas automáticas pasan y ninguna falla.
- El bot completo arrancó con una carpeta vacía: panel en 0,9 s, QR en 1,9 s, cierre limpio en 1,2 s y 117 MB de memoria.
- `npm audit` no encuentra dependencias vulnerables.
- La sesión, las bases, los registros y la configuración reales no cambiaron durante el trabajo.
- **No se probó con un WhatsApp real ni se encendió el acceso remoto.**

## Errores de los registros

| Error | Veces | Causa | Corrección |
|---|---|---|---|
| `ENOENT mkdir ...\data` | 75.985 | Al retirar la USB, cada fallo al guardar generaba otro error | El guardado reintenta con esperas y avisa una vez; si falta el disco, el bot se cierra y el supervisor espera |
| `UNKNOWN: write` | 54 | Escribir en una consola cerrada fallaba dentro del propio registro de errores | Un fallo del registro ya no puede provocar otro |
| Rotación continua de logs | miles | El mismo bucle | Freno a las repeticiones y límite de archivos |
| Un módulo con error de sintaxis tumbaba el arranque | 20 | Los módulos se cargaban sin aislamiento | Queda desactivado y señalado en el panel; los demás siguen |
| `id.split is not a function` | 20 | Cambio de formato en los eventos de grupo | Los participantes se normalizan |
| `rate-overlimit` | 17 | Se pedía la lista completa de grupos demasiado a menudo | Lista en memoria actualizada por eventos |
| Descargas de YouTube y TikTok | 92 | Fallos momentáneos de DNS del proveedor | Reintento y descargador local de reserva |
| TikTok `/photo/` | 3 | yt-dlp no admite galerías de fotos | Mensaje claro; **siguen sin poder descargarse** |
| Desconexiones 408, 428 y 503 | 36 | Cortes normales de red | Reconexión con esperas crecientes |
| Sesión cerrada (401) | 4 | El bot quedaba encendido sin mostrar QR | Se aparta la sesión y se muestra un QR nuevo |
| Puerto 3737 ocupado | 1 | El bot seguía sin panel | Abre en el siguiente puerto libre |

## Nombres que no se detectaban

Solo 264 de 699 contactos tenían nombre. Cada sincronización de grupo borraba los nombres guardados, el nombre público de los mensajes no se guardaba y una misma persona aparecía dos veces, por teléfono y por código interno. Ahora hay un único registro de identidad que usan el bot, el panel, la moderación y LA PURGA. Los nombres perdidos se recuperan a medida que cada persona escribe.

## Corregido después de encenderlo con tus datos

- **Moderación y Denuncias daban "Error interno".** Era un fallo introducido en esta revisión: faltaba cargar un componente y solo se notaba con grupos aún no abiertos en memoria. Ahora una prueba recorre todas las consultas del panel en esa situación.
- **Grupos donde el bot ya no está.** La lista sumaba los que conservaban ajustes. Ahora se comparan con WhatsApp y los abandonados quedan aparte, con un botón para quitar sus ajustes.
- **Problemas antiguos que seguían abiertos.** Se cierran solos tras un día sin repetirse y se reabren si vuelven.
- **Enlaces privados, largos o no compatibles en `#s`** ya no se registran como fallos del bot.

## Vulnerabilidades corregidas

- Bloquear `#ai` no bloqueaba `#ia` ni los alias creados por ti.
- Las cifras de un código interno podían compararse con el teléfono de un administrador.
- Detrás de un túnel, todos los visitantes compartían la misma dirección: un atacante podía bloquear tu entrada.
- La contraseña mínima era de 8 caracteres y no existía segundo factor ni forma de cerrar otras sesiones.
- El panel estaba abierto a la red local por HTTP: la contraseña viajaba legible. Ahora solo atiende a este equipo y no puede abrirse a la red sin certificado.
- Revincular WhatsApp borraba la sesión sin copia.

Ya estaban bien y se conservan: protección CSRF, claves cifradas de forma irreversible, comprobación de origen y límites de tamaño.

## Comandos

82 comandos y alias: 50 FUNCIONAL Y VERIFICADO, 28 FUNCIONAL CON CONFIGURACIÓN y 4 FUNCIONAL CON MOCKS. Ninguno DEFECTUOSO, INCOMPLETO u OBSOLETO. Detalle en [COMANDOS.md](COMANDOS.md).

Mejoras: `#shadow reiniciar` reinicia (antes apagaba), `#shadow estado` muestra mediciones reales (antes inventaba "cero fallos"), los alias personales funcionan en los comandos de grupo, las respuestas usan nombres y los ejemplos muestran tu prefijo.

## Módulos y arquitectura

- **LA PURGA**: no podía empezar en grupos con códigos internos. Corregido sin cambiar sus reglas; el informe final se reintenta sin repetir lo entregado.
- **IA**: proveedor de reserva, límites diarios, control de largo y sin bucles de reintento. Una conversación solo pasa a otro proveedor si tiene clave propia tuya.
- **Guardado**: un solo servicio para todas las bases, con escritura completa, copia diaria y recuperación.
- **Supervisor**: sin copias duplicadas, distingue parar de reiniciar y se detiene tras 20 fallos seguidos.
- **Respaldos**: automáticos cada día y verificados archivo por archivo. La restauración anterior también reemplazaba el código por una versión vieja; ya no.
- **Menú**: reescrito. En el anterior, restaurar un respaldo y configurar el inicio automático no respetaban lo que escribías.

## Control Center

Rediseño completo con 18 secciones, para computador y teléfono, en oscuro y claro. Solo muestra datos reales. Además de verlo en el navegador con datos ficticios, se pulsaron de verdad: silenciar, resolver denuncias, apagar comandos, módulos y grupos, respaldos, ajustes, límites de IA, LA PURGA, buscador y revincular.

## Rendimiento

Misma actividad (100 registros en 20 s) sobre una copia de tu base, en tu USB:

| | Antes | Después |
|---|---|---|
| Escrituras en la USB | 100 | 5 |
| Bloqueo del bot, percentil 99 | 175 ms | 17 ms |
| Bloqueo máximo | 591 ms | 20 ms |

A cambio, un corte de luz puede perder los últimos segundos de estadísticas. La configuración y la moderación se guardan al instante.

## Qué falta probar

- Enviar y recibir en un WhatsApp real: stickers, moderación, menciones y LA PURGA.
- El acceso remoto: cloudflared 2026.12.2 está instalado y SHADOW lo detecta, pero el túnel no se ha encendido.
- Las descargas contra los servicios reales y las cuotas reales de IA.
- Android: el código se mantiene compatible, pero no se ejecutó en Termux.
- Varios días seguidos encendido, y retirar la USB de verdad.
- El inicio automático con Windows y la restauración de un ZIP antiguo.

## Riesgos pendientes

- Las notas de `memory.md` se envían al proveedor de IA: no guardes en ellas nada privado de otras personas.
- `#shadow scan` publica en el grupo el teléfono de cada participante. Es un riesgo de privacidad y de bloqueo de la cuenta.
- `data/ship-pair.json` (opcional, solo en tu equipo) fija el resultado de `#ship` entre dos personas.
- `logs` conserva unos 41 MB del bucle anterior, en `combined3297` a `3301` y `error3297` a `3301`. Pueden borrarse.
- `instaloader` no está instalado; lo necesitan los stickers desde Instagram.

## Volver atrás

El estado anterior completo está en `backups/pre-overlord-20261226-192807`, con el código, los datos y sus huellas SHA-256.
