# Comandos de SHADOW

Generado con `node scripts/audit-commands.js --docs`; no lo edites a mano. Se muestra el prefijo `#`, que puede cambiarse.

- **FUNCIONAL Y VERIFICADO**: sus pruebas automáticas pasan y no depende de nada externo.
- **FUNCIONAL CON CONFIGURACIÓN**: sus pruebas pasan, pero necesita lo indicado en la última columna.
- **FUNCIONAL CON MOCKS**: probado con respuestas simuladas; el servicio externo real no se ha comprobado.

Ninguna de estas pruebas usa un WhatsApp real.

## Multimedia

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#1:1 [barras\|blur]` | Hace cuadrado un video: recorta los lados o añade barras o fondo difuminado. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#1x1 [barras\|blur]` | Hace cuadrado un video: recorta los lados o añade barras o fondo difuminado. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#hd (con una imagen o respondiendo a una)` | Duplica la resolución de una imagen. | Según el módulo y el grupo | FUNCIONAL CON MOCKS | Que iLoveIMG responda |
| `#mejorar (con una imagen o respondiendo a una)` | Duplica la resolución de una imagen. | Según el módulo y el grupo | FUNCIONAL CON MOCKS | Que iLoveIMG responda |
| `#recortar [barras\|blur]` | Hace cuadrado un video: recorta los lados o añade barras o fondo difuminado. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#s [frase o enlace]` | Crea un sticker con una imagen, un video o un enlace. Puedes añadirle una frase. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#s-name "paquete" "autor"` | Le pone tu nombre a un sticker. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#s+a [enlace]` | Crea un sticker de video con sonido. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#s2img (respondiendo a un sticker)` | Convierte un sticker en imagen. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#s2mp4 (respondiendo a un sticker)` | Convierte un sticker animado en video. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#square [barras\|blur]` | Hace cuadrado un video: recorta los lados o añade barras o fondo difuminado. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#sticker [frase o enlace]` | Crea un sticker con una imagen, un video o un enlace. Puedes añadirle una frase. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#stickertoimg (respondiendo a un sticker)` | Convierte un sticker en imagen. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#stickertovideo (respondiendo a un sticker)` | Convierte un sticker animado en video. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#stiker [frase o enlace]` | Crea un sticker con una imagen, un video o un enlace. Puedes añadirle una frase. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#toimg (respondiendo a un sticker)` | Convierte un sticker en imagen. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#tomp4 (respondiendo a un sticker)` | Convierte un sticker animado en video. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |

## Grupo

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#add <número>` | Añade a alguien por su número, con el código del país. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#antilink on\|off` | Borra los enlaces que envíen quienes no son administradores. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#demote @persona` | Quita la administración a alguien. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#goodbye on\|off\|texto <mensaje>` | Se despide de quien sale del grupo. Puedes cambiar el mensaje. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#herramienta <nombre> on\|off` | Muestra las herramientas del grupo y las activa o desactiva. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#herramientas all on\|off` | Activa o desactiva todas las herramientas del grupo a la vez. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#hidetag <mensaje>` | Envía un mensaje que notifica a todo el grupo. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#kick @persona` | Expulsa a una o varias personas. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#promote @persona` | Nombra administrador a alguien. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#welcome on\|off\|texto <mensaje>` | Saluda a quien entra al grupo. Puedes cambiar el mensaje. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |

## Administración

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#admin [estado\|denuncias\|resolver\|silencio\|dessilence\|ban\|deban]` | Revisa denuncias y modera el grupo principal desde el grupo administrativo. | Administración del bot | FUNCIONAL Y VERIFICADO | — |
| `#comandos-admin` | Muestra todos los controles del grupo administrativo. | Administración del bot | FUNCIONAL Y VERIFICADO | — |
| `#ticket (respondiendo al aviso)` | Da el código de una denuncia para copiarlo. | Administración del bot | FUNCIONAL Y VERIFICADO | — |

## Propietario

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#adminbot add\|remove <número>` | Autoriza a alguien a ayudar a administrar el bot, o le quita la autorización. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#alias <comando> <nombre\|reset>` | Añade otro nombre a un comando. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#duracion [segundos\|todos on\|todos off]` | Cambia cuánto pueden durar los stickers de video. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#duración [segundos\|todos on\|todos off]` | Cambia cuánto pueden durar los stickers de video. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#forzardivorcio @persona1 @persona2` | Separa a una pareja del juego. | Según el módulo y el grupo | FUNCIONAL Y VERIFICADO | — |
| `#forzarpareja @persona1 @persona2` | Une a dos personas en el juego sin preguntarles. | Según el módulo y el grupo | FUNCIONAL Y VERIFICADO | — |
| `#grupo vincular principal\|admin\|purga` | Elige qué grupo es el principal, el administrativo y el de La Purga. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#grupos on\|off` | Permite o impide usar el bot en los grupos. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#limite on\|off` | Activa o desactiva la espera entre comandos. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#listagrupos` | Muestra los grupos del bot con su número. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#menu-owner` | Muestra solo los comandos del propietario. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#modulo <nombre\|all> on\|off` | Muestra las funciones del bot y las activa o desactiva. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#notificacion <nombre> on\|off` | Elige qué avisos envía el bot. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#paquete "nombre" "autor"` | Cambia el nombre y el autor de los stickers nuevos. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#permisos` | Muestra qué funciones tiene permitidas este grupo. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#permitir [número de la lista]` | Permite el bot en un grupo de la lista. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#prefijo <símbolo>` | Cambia el símbolo que va delante de los comandos. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#privado on\|off` | Permite o impide usar el bot por privado. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#proveedor ia <nombre\|listar>` | Elige el servicio que usa la IA. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#quitar [número de la lista]` | Quita un grupo de los permitidos. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#revincular` | Vuelve a vincular WhatsApp con un código QR nuevo. | Propietario | FUNCIONAL Y VERIFICADO | — |
| `#shadow [estado\|scan\|reiniciar]` | Muestra el estado del bot, analiza un grupo o reinicia. | Propietario | FUNCIONAL Y VERIFICADO | — |

## Moderación

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#advertencia @persona <motivo> [\| <mensaje>]` | Publica una advertencia a una persona y la guarda en su historial. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#ban @persona <comandos\|all>` | Impide a una persona usar ciertos comandos, o todos. Podrá seguir escribiendo. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#deban @persona <comandos\|all>` | Le devuelve los comandos a una persona. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#denuncia @persona <motivo>` | Avisa de una persona a quien administra el bot. Con tres denuncias se la silencia. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#dessilence @persona` | Quita el silencio a una persona. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#silence @persona <tiempo> <motivo>` | Borra todo lo que escriba una persona durante un tiempo. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |
| `#unban @persona <comandos\|all>` | Le devuelve los comandos a una persona. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Activarlo en el grupo y que SHADOW sea administrador |

## Inteligencia artificial

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#ai <pregunta>` | Responde preguntas y recuerda la conversación. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Clave de un proveedor de IA e internet |
| `#ia <pregunta>` | Responde preguntas y recuerda la conversación. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Clave de un proveedor de IA e internet |

## Ayuda

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#ayuda [tema o comando]` | Muestra los comandos y explica cada uno. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#comandos [tema o comando]` | Muestra los comandos y explica cada uno. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#help [tema o comando]` | Muestra los comandos y explica cada uno. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#menu [tema o comando]` | Muestra los comandos y explica cada uno. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#verision` | Muestra la versión y sus novedades. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |
| `#version` | Muestra la versión y sus novedades. | Quien use el chat | FUNCIONAL Y VERIFICADO | — |

## Juego social

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#divorcio @persona` | Termina tu pareja del juego. | Según el módulo y el grupo | FUNCIONAL Y VERIFICADO | — |
| `#formarpareja @persona` | Le pide a alguien ser tu pareja en el juego. | Según el módulo y el grupo | FUNCIONAL Y VERIFICADO | — |
| `#kiss @persona` | Le da un beso a tu pareja del juego. | Según el módulo y el grupo | FUNCIONAL Y VERIFICADO | — |
| `#ship @persona1 @persona2` | Mide la compatibilidad entre dos personas. | Según el módulo y el grupo | FUNCIONAL Y VERIFICADO | — |

## Descargas

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#facebook <enlace>` | Envía un video de Facebook. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy |
| `#instagram <enlace>` | Envía las fotos o videos de una publicación de Instagram. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy |
| `#pinterest <enlace>` | Envía la imagen o el video de un pin. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy |
| `#play <canción>` | Busca una canción y te envía el audio. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy; yt-dlp para buscar por nombre |
| `#soundcloud <enlace>` | Envía el audio de una canción de SoundCloud. | Según el módulo y el grupo | FUNCIONAL CON MOCKS | Que el servicio público de SoundCloud responda |
| `#spotify <enlace>` | Envía el audio de una canción o un álbum de Spotify. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy y yt-dlp para buscar canciones |
| `#tiktok <enlace>` | Envía un video de TikTok. | Según el módulo y el grupo | FUNCIONAL CON MOCKS | Que el servicio externo de TikTok responda (yt-dlp de reserva) |
| `#twitter <enlace>` | Envía las fotos o videos de una publicación de X (Twitter). | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy |
| `#ytmp3 <enlace o nombre>` | Envía el audio de un video de YouTube. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy; yt-dlp para buscar por nombre |
| `#ytmp4 <enlace o nombre>` | Envía un video de YouTube. | Según el módulo y el grupo | FUNCIONAL CON CONFIGURACIÓN | Wakafy; yt-dlp para buscar por nombre |

## La purga

| Uso | Qué hace | Quién | Estado | Necesita |
|---|---|---|---|---|
| `#purga [ayuda\|estado\|reporte\|...]` | Dirige las rondas de La Purga. Escrito solo, inicia una ronda. | Propietario | FUNCIONAL CON CONFIGURACIÓN | Ser propietario de LA PURGA y tener los grupos vinculados |
