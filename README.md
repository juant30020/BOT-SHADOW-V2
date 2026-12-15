# botstickers con sonido

**Español** | [English](README.en.md)

Bot de WhatsApp para hacer stickers. Funciona en Termux y en Windows.

<details>
<summary><b>¿Es seguro este bot? (toca para ver)</b></summary>

Sí, no es un virus. Todo lo que trae son archivos de texto con código,
así que puedes abrirlos y leer lo que hacen.

#### Qué hace

- Se conecta a tu WhatsApp como dispositivo vinculado, igual que
  WhatsApp Web.
- Responde solo cuando alguien manda un comando (#menu, #s, #s+a, #toimg,
  #tomp4, #recortar, #s-name y los del dueño). Nunca manda mensajes por
  su cuenta ni publica estados.
- Los comandos del dueño (#menu-owner, #grupos, #privado, #limite, #listagrupos,
  #permitir, #quitar, #paquete y #duracion) solo funcionan con tu número personal. Si otra persona los
  manda, el bot no le contesta.
- Convierte en stickers las fotos y videos que le mandan, y borra solo
  los archivos temporales.

#### Datos y servicios externos

- Los comandos originales de stickers conservan su flujo existente. Los módulos
  opcionales de descargas, IA y HD sí envían el enlace, consulta o imagen al
  proveedor externo correspondiente cuando se usan; revisa la sección
  [Integración BOT-SHADOW](#integración-bot-shadow) antes de activarlos.
- No lee archivos del teléfono fuera de los que el usuario envía al bot o que
  el propio bot genera.
- No solicites ni envíes contraseñas, cookies, tokens ni credenciales por chat.

#### A qué se conecta

- Al instalarse, descarga lo que necesita de Termux (pkg) y de npm, que
  son los sitios oficiales.
- yt-dlp e instaloader no vienen con el bot. Si quieres stickers desde
  links, los instalas tú con pkg, winget o pip, desde sus sitios oficiales.
- Al conectarse, consulta la versión de WhatsApp Web y habla con WhatsApp.
- Al iniciarse desde los scripts, revisa si hay una versión nueva del bot.
  Solo la aplica si tú aceptas y el actualizador confirma que es seguro; ante
  cambios locales, divergencia o archivos protegidos se detiene.
- Si alguien usa `#s <link>`, el bot baja ese video del sitio del link
  (TikTok, Facebook, X, YouTube o Pinterest con yt-dlp; Instagram con instaloader). Solo
  baja videos públicos y no pide tu cuenta de ninguno de esos sitios. Las
  fotos de Pinterest las baja el bot directo de los servidores de imágenes
  de Pinterest. Los nuevos comandos de descarga usan proveedores descritos
  en [Integración BOT-SHADOW](#integración-bot-shadow).

#### Dónde quedan tus datos

Tu sesión de WhatsApp se guarda en la carpeta `baileys_auth_info`, dentro
de la carpeta del bot, y no se sube a ningún lado.

Para borrarla en Android, detén el bot y escribe esto en Termux:

```bash
rm -rf ~/botstickers/baileys_auth_info
```

La carpeta está dentro del almacenamiento privado de Termux, así que no
aparece en el administrador de archivos y no se puede borrar desde ahí.
Si desinstalas Termux, también se borra.

En Windows, cierra el bot y borra la carpeta `baileys_auth_info` que está
dentro de la carpeta del bot.

También puedes cerrar la sesión desde WhatsApp, en Dispositivos
vinculados.

Tu número de dueño se guarda en `config/owners.json`, y lo que eliges con
#grupos, #privado, #limite, #permitir, #paquete y #duracion se guarda en `config/settings.json`. Los
dos archivos se quedan en tu teléfono o en tu PC.

#### Cosas a tener en cuenta

- WhatsApp no permite oficialmente bots en cuentas normales, así que
  hay un riesgo pequeño de que bloqueen el número. Si te preocupa, usa
  un número que no sea el principal.
- Lo mejor es que el bot lo uses solo tú o un grupo pequeño. Mientras
  menos gente mande comandos, menos riesgo hay. Con `#privado off` el
  bot deja de responder en chats privados, y con `#permitir` puedes
  dejarlo solo en los grupos que elijas.
- Escribe bien tu número de dueño. La persona que tenga ese número
  puede usar el bot sin límites y manejar sus comandos.
- Publicar el número del bot es un riesgo. Si mucha gente le escribe,
  el bot manda muchos mensajes seguidos, y WhatsApp puede tomarlo como
  spam y bloquear el número. Si además algunas personas lo reportan,
  el bloqueo es más probable. Por eso, si lo vas a publicar, usa un
  número aparte que no te importe perder.
- Descarga el bot solo de quien lo creó. Si alguien te pasa una copia
  modificada, ya no se puede asegurar que sea igual.
- Nunca compartas la carpeta `baileys_auth_info`: con ella alguien podría
  entrar a tu WhatsApp.

</details>

## Video tutorial que TikTok eliminó

https://github.com/user-attachments/assets/dbd03b35-76f3-4806-a1fa-f1958b2dbc60

## Comandos

| Comando | Qué hace |
| --- | --- |
| `#menu` | Muestra la lista de comandos |
| `#s` | Convierte una foto o video en sticker |
| `#s "hola"` | Sticker con el texto "hola" abajo |
| `#s <link>` | Sticker desde un link (TikTok, Facebook, X, YouTube, Instagram o Pinterest), recortado cuadrado y centrado |
| `#s <link> completo` | Igual, pero con el video completo centrado (sin recortar) |
| `#s+a` | Sticker de video con sonido |
| `#s+a <link>` | Sticker con sonido desde un link |
| `#toimg` | Sticker a imagen |
| `#tomp4` | Sticker animado a video |
| `#recortar` | Recorta las dimensiones de un video a 1:1 |
| `#s-name "paquete" "autor"` | Cambia el nombre y el autor de un sticker |
| `#s-name "paquete"` | Cambia el nombre de un sticker y lo deja sin autor |

Manda el comando junto con la foto o el video, o respondiendo a un mensaje.

### Comandos para el dueño

El dueño es tu número personal. El bot te lo pide la primera vez que lo
inicias, después de elegir cómo vincularlo, y lo guarda en
`config/owners.json`. Solo ese número puede usar estos comandos. Si otra
persona los manda, el bot no le contesta.

Al dueño el bot le funciona siempre, aunque esté apagado en grupos o en
chats privados.

| Comando | Qué hace |
| --- | --- |
| `#menu-owner` | Muestra la lista de comandos del dueño |
| `#grupos on` / `#grupos off` | Deja que el bot funcione o no en grupos |
| `#privado on` / `#privado off` | Deja que el bot funcione o no en chats privados |
| `#limite on` / `#limite off` | Activa o quita el límite de comandos para todos (viene apagado) |
| `#listagrupos` | Muestra los grupos donde está el bot |
| `#permitir <número>` | Hace que el bot solo funcione en los grupos que permitas |
| `#quitar <número>` | Quita un grupo de los permitidos |
| `#paquete "nombre" "autor"` | Cambia el paquete y el autor de los stickers que hace el bot |
| `#paquete "nombre" +n` | Cambia el paquete y deja como autor el nombre de quien hace el sticker |
| `#paquete "nombre"` | Cambia el paquete y deja los stickers sin autor |
| `#paquete reset` | Vuelve al paquete y al autor de siempre |
| `#duracion` | Muestra cuánto duran los stickers de video del dueño y de los usuarios |
| `#duracion <segundos>` | Cambia cuánto duran los stickers de video del dueño, de 5 a 30 s (vienen en 20) |
| `#duracion todos on` / `#duracion todos off` | Deja que los usuarios hagan stickers igual de largos que el dueño, o los regresa a 12 s |

El número de `#permitir` y `#quitar` es el que aparece en `#listagrupos`.
También puedes mandar `#permitir` o `#quitar` dentro del grupo, sin número.
Si no hay grupos permitidos, el bot funciona en todos.

#### Cambiar el número del dueño

El bot pide el número del dueño solo cuando lo vinculas por primera vez.
Para cambiarlo después, edita `config/owners.json` y reinicia el bot.

En Termux, detén el bot con Ctrl+C y escribe esta línea. Cambia
50212345678 por tu número nuevo, todo junto y con código de país:

```
cd ~/botstickers && echo '["50212345678"]' > config/owners.json && bash start.sh
```

En Windows, cierra el bot, abre `config\owners.json`, cambia el número que
está entre comillas, guarda el archivo y abre `iniciar.bat`.

Para tener más de un dueño, separa los números con comas:
`["50212345678", "50287654321"]`.

Si borras `config/owners.json`, el bot no te vuelve a pedir el número
hasta que lo vincules otra vez. Mientras tanto, los comandos del dueño solo
funcionan desde el mismo número del bot.

Si no usas `#paquete`, los stickers salen con el paquete OPglobalBOT y con el
nombre de quien los hizo como autor. Con `#paquete` todos salen con el
paquete y el autor que elijas. Los stickers que ya estaban hechos no cambian.

<details>
<summary><b>Límite de uso (toca para ver)</b></summary>

El bot limita cuántos comandos puede mandar cada persona y cada cuánto.
Así WhatsApp tiene menos motivos para tomarlo como spam y el teléfono no
se satura. También evita que una sola persona ocupe el bot todo el tiempo.

El de 10 comandos cada 10 s por persona siempre está activo para proteger
el número. Los demás vienen apagados. Sirven sobre todo si decides que más
personas usen el bot, por ejemplo en un grupo o si compartes su número.
Para activarlos, manda `#limite on`.

| Límite | Qué pasa si alguien se pasa |
| --- | --- |
| 1 s entre un comando y otro | El bot espera ese segundo y luego lo hace |
| 5 s entre conversiones pesadas (`#s+a`, `#tomp4`, `#recortar`, `#s <link>`) | El bot espera esos segundos y luego lo hace |
| 10 comandos cada 10 s por persona (siempre activo) | Avisa cuánto falta |
| 6 conversiones pesadas por minuto | Avisa cuánto falta |
| 15 stickers por hora por persona | Avisa en cuántos minutos puede hacer más |
| 25 comandos cada 10 s en un mismo grupo | Avisa en el grupo cuánto falta |

Los límites cuentan los últimos 10 s, 1 min o 1 hora desde ahora, así que
se van liberando poco a poco. El aviso sale como máximo una vez cada 30 s
por persona. Entre avisos, el bot ignora los comandos de esa persona sin
contestar. La misma persona cuenta igual aunque WhatsApp la mande con su
número o con un ID oculto (LID).

Al dueño no le aplica ningún límite, y sus comandos no cuentan para el
límite del grupo.

Con `#limite on` los activas para todos, y con `#limite off` los vuelves
a quitar. Aunque estén apagados, siguen activos el límite de 10 comandos
cada 10 s y una pausa corta entre cada mensaje y cada sticker que manda el
bot, que nunca envía más de 20 stickers por minuto. Eso no se puede apagar,
porque es lo que más protege el número de un bloqueo.

</details>

### Stickers desde links

Manda `#s` o `#s+a` seguido del link de un video, por ejemplo
`#s https://vm.tiktok.com/...`. El bot baja el video, le quita los bordes
negros y lo recorta en cuadrado. Si agregas `completo`, no lo recorta y el
video sale entero. Con `#s+a` el sticker lleva el sonido del video.

Solo acepta links de TikTok, Facebook, X (Twitter), YouTube, Instagram y Pinterest. Con
cualquier otro sitio responde que no está permitido.

De Instagram acepta posts y reels públicos. De un carrusel usa la
primera foto o video. Las historias y las cuentas privadas no funcionan
porque piden iniciar sesión.

De YouTube acepta videos y shorts, también los links `youtu.be`. Los canales
y las listas no.

De Pinterest acepta pines de video y de imagen, también los links cortos
`pin.it`. Los tableros completos no.

El video puede pesar hasta 50MB y durar hasta 2 minutos (en Instagram no
se revisa la duración). El sticker usa los primeros 12 segundos si lo
hace un usuario y 20 si lo hace el dueño (se cambia con `#duracion`). Entre más largo el
sticker, más se comprime para que no pase de 1 MB.

**Links:** `#s <link>` necesita [yt-dlp](https://github.com/yt-dlp/yt-dlp) para TikTok,
Facebook, X, YouTube y Pinterest, e [instaloader](https://instaloader.github.io/) para Instagram. Los dos son
opcionales: sin ellos, todo lo demás funciona igual.

Copia y pega cada línea por separado.

Termux:

```
pkg install -y python
```

```
pip install -U yt-dlp instaloader
```

Windows (cmd o PowerShell):

```
winget install yt-dlp.yt-dlp
pip install instaloader
```

Linux: instala el paquete `yt-dlp` con el gestor de tu sistema y luego:

```
pip install instaloader
```

También puedes poner los ejecutables en `bin/yt-dlp` y `bin/instaloader`,
o indicar sus rutas con las variables `YTDLP_PATH` e `INSTALOADER_PATH`.

## Rendimiento

<details>
<summary><b>Velocidad del bot (toca para ver)</b></summary>

El bot hace los stickers en el mismo teléfono o PC donde lo instalaste, así
que la velocidad depende de ese dispositivo. En un teléfono de gama baja los
stickers tardan más que en uno de gama alta o en una PC.

Las fotos salen rápido casi en cualquier dispositivo. Los videos tardan más,
porque el bot los convierte varias veces, bajando la calidad cada vez, hasta
que el sticker pesa lo que WhatsApp permite. `#s+a` tarda un poco más porque
también saca el audio. Con un link, primero tiene que bajar el video, así que
ahí también cuenta tu internet.

El bot convierte hasta 3 videos a la vez. Si llegan más, esperan su turno,
y el bot le avisa a cada uno cuántos archivos hay antes que el suyo.
Si una conversión tarda más de 2 minutos, el bot la cancela y avisa que
tardó demasiado. Si hay más de 30 esperando, reacciona con 🕐 y no hace ese sticker. Los
videos del dueño no hacen fila: pasan primero apenas se libera un espacio y
nunca reciben 🕐.

En Termux puedes cambiar cuántos convierte a la vez al iniciar el bot. En un
teléfono de gama alta puedes subirlo a 5:

```bash
cd ~/botstickers && FFMPEG_MAX_CONCURRENT=5 bash start.sh
```

Si tu teléfono es de gama baja y Termux se cierra solo mientras hace
stickers, bájalo a 1 con `FFMPEG_MAX_CONCURRENT=1`.

Para que vaya más rápido:

- Desactiva el ahorro de batería para Termux. Si está activado, Android
  puede frenar el bot o cerrarlo.

</details>

## Android (Termux)

### Instalar el bot

1. Instala la app Termux desde [F-Droid](https://f-droid.org/packages/com.termux/),
   [GitHub](https://github.com/termux/termux-app/releases) o la
   [Play Store](https://play.google.com/store/apps/details?id=com.termux).
2. Para instalar el bot, abre Termux, pega esta línea y presiona Enter:

   ```bash
   pkg update -y && pkg upgrade -y -o Dpkg::Options::="--force-confnew" && pkg install -y git && git clone https://github.com/opgbl/botstickers ~/botstickers && cd ~/botstickers && bash start.sh
   ```

   La primera vez tarda unos minutos, porque descarga todo lo que el bot necesita.
3. Elige cómo vincular el bot: `1` con código o `2` con QR.
4. El bot te pide tu número personal, el del dueño. Si elegiste código, antes
   te pide también el número que vas a vincular. Escribe los números todo
   junto, con código de país y sin espacios: `+50212345678`, no `+502 1234 5678`.

Si te sale `dpkg was interrupted, you must manually run 'dpkg --configure -a'`,
una instalación anterior de Termux se quedó a medias. Copia esto y luego
pega otra vez el comando de instalación:

```bash
dpkg --configure -a
```

Si te pregunta algo con `[Y/I/N/O/D/Z]`, escribe `Y` y presiona Enter.

Si sale `Mirror sync in progress?` o `Failed to fetch`, el servidor de
paquetes que eligió Termux se estaba actualizando. Escribe:

```bash
termux-change-repo
```

Elige un servidor de **North America** o **Europe** (no uno de China),
muévete con las flechas y presiona Enter. Después pega otra vez el
comando de instalación. Si `termux-change-repo` no existe, solo pega
otra vez el comando de instalación.

### Detener el bot

Presiona `CTRL` + `C` (la tecla `CTRL` está en la fila de teclas de
arriba del teclado). Si sale "Reiniciando en 5 s", presiona `CTRL` + `C`
otra vez antes de que vuelva a arrancar.

Si Android cerró Termux y el bot sigue respondiendo aunque ya no ves su
sesión, apágalo con:

```bash
pkill -f start.sh; pkill -f "node index.js"
```

Para cerrar Termux por completo, escribe `exit` o toca "Exit" en la
notificación de Termux.

### Volver a iniciar el bot

```bash
cd ~/botstickers && bash start.sh
```

No hace falta vincularlo de nuevo: la sesión queda guardada en la carpeta
`baileys_auth_info`.

Si el bot seguía abierto en segundo plano, `start.sh` cierra esa copia
antes de iniciar. Así nunca quedan dos copias a la vez.

### Actualizar el bot

Cada vez que inicias el bot con `bash start.sh`, revisa si hay una
versión nueva y te pregunta si quieres actualizar. Escribe `si` y Enter.

No uses `git checkout .`, `git reset --hard` ni `git pull` para forzar una
actualización: el actualizador seguro cancela si detecta cambios locales,
divergencia o archivos protegidos. Conserva esos cambios y revisa la
actualización manualmente. La sesión y configuración personalizada están
protegidas; aun así, guarda una copia de seguridad antes de actualizar.

### Si el bot deja de responder cuando sales de Termux

Android cierra las apps que están en segundo plano para ahorrar batería. Si
cierra Termux, el bot deja de responder, y cuando lo vuelves a abrir ya no
contesta los comandos de hace más de 2 minutos. Para evitarlo:

- Cuando Termux pregunte "¿Dejar de optimizar el uso de la batería?", toca
  "Aceptar". Si ya lo cancelaste, ve a Ajustes → Aplicaciones → Termux →
  Batería y elige "Sin restricciones".
- Deja la pestaña de Termux abierta. No la cierres desde las apps recientes.
- En las notificaciones debe aparecer Termux con "wake lock held". Si no
  aparece, toca "Acquire wakelock" en esa notificación.

### Problemas de conexión o volver a vincular

Si el bot no conecta, se desconecta todo el tiempo o cerraste la sesión
en WhatsApp, borra la sesión y vuelve a vincularlo:

```bash
rm -rf ~/botstickers/baileys_auth_info && cd ~/botstickers && bash start.sh
```

### Si el bot ya no responde tus comandos

Las versiones del bot anteriores al 3 de diciembre de 2026 dejaban de recibir
mensajes aunque dijeran "Bot Conectado". Pasaba porque WhatsApp cambió la
forma de enviar los estados de los contactos. Primero actualiza el bot (mira
[Actualizar el bot](#actualizar-el-bot)). Al iniciar después de actualizar,
el bot puede tardar unos minutos en ponerse al día con los mensajes que
quedaron pendientes. Los comandos que le mandaron mientras estaba trabado
se quedan sin respuesta.

Si el bot sigue sin contestar los comandos después de actualizar, y nada de
lo anterior funcionó, reinstala Termux desde cero:

1. Ve a Ajustes → Aplicaciones → Termux y toca "Forzar cierre" (en algunos
   teléfonos dice "Forzar detención").
2. Entra en "Almacenamiento" y toca "Borrar datos" y "Borrar caché".
3. Abre Termux y vuelve a instalar el bot con el comando de
   [Instalar el bot](#instalar-el-bot).

Esto borra todo lo que había en Termux, también el bot y su sesión, así que
tendrás que vincularlo otra vez. Antes de vincularlo, cierra en WhatsApp la
sesión vieja del bot (los pasos están más abajo, en "Cerrar la sesión del
dispositivo vinculado").

### Eliminar el bot por completo

1. Detén el bot.
2. Cierra la sesión en WhatsApp (los pasos están más abajo, en
   "Cerrar la sesión del dispositivo vinculado").
3. Borra la carpeta del bot:

   ```bash
   rm -rf ~/botstickers
   ```

4. Opcional: si no usas Node.js ni ffmpeg para otra cosa, también puedes
   quitarlos:

   ```bash
   pkg uninstall -y nodejs-lts ffmpeg
   ```


## Windows

### Instalar el bot

1. Instala [Node.js](https://nodejs.org) (versión 20 o más nueva).
2. Instala ffmpeg. En PowerShell o CMD:

   ```
   winget install Gyan.FFmpeg
   ```

3. Descarga el bot en Code > Download ZIP y descomprímelo.

   También puedes descargarlo con Git. Si no lo tienes, instálalo en
   PowerShell o CMD con `winget install Git.Git`, cierra la ventana y abre
   otra. Después escribe:

   ```
   git clone https://github.com/opgbl/botstickers
   ```

   El bot queda en la carpeta `botstickers`, dentro de la carpeta donde
   escribiste el comando. Si no cambiaste de carpeta, es
   `C:\Users\TuUsuario\botstickers`.

4. Abre `iniciar.bat`. La primera vez instala las dependencias.
5. Elige cómo vincular el bot: `1` con código o `2` con QR.
6. El bot te pide tu número personal, el del dueño. Si elegiste código, antes
   te pide también el número que vas a vincular. Escribe los números todo
   junto, con código de país y sin espacios: `+50212345678`, no `+502 1234 5678`.

### Detener el bot

Cierra la ventana de `iniciar.bat`. También puedes presionar `Ctrl` + `C`
y, cuando pregunte "¿Desea terminar el trabajo por lotes?", escribir `S`
y Enter.

### Volver a iniciar el bot

Abre `iniciar.bat` otra vez. No hace falta vincularlo de nuevo.

### Actualizar el bot

Cada vez que abres `iniciar.bat` revisa si hay una versión nueva y te
pregunta si quieres actualizar. Escribe `si` y Enter. No pierdes la sesión
ni tus ajustes.

Si `iniciar.bat` nunca dice "Buscando actualizaciones...", tienes una
versión vieja que no se actualiza sola. Actualízala a mano una vez:

1. Detén el bot.
2. Descarga otra vez el ZIP y descomprímelo en una carpeta nueva.
3. Copia de la carpeta vieja a la nueva `baileys_auth_info`,
   `purga/data/`, `data/`, `.env` si existe, y los archivos personalizados
   de `config/` (`owners.json`, `settings.json`, `integration.json`).
   Copia solo los que existan y conserva una copia de seguridad.
4. Abre `iniciar.bat` en la carpeta nueva.

Si descargaste el bot con Git, no fuerces `git pull`; usa el actualizador
seguro. Si bloquea la actualización, revisa los cambios y consérvalos.

### Si el bot ya no responde tus comandos

Las versiones del bot anteriores al 3 de diciembre de 2026 dejaban de recibir
mensajes aunque dijeran "Bot Conectado". Actualiza el bot como se explica
arriba. Al iniciar después de actualizar, el bot puede tardar unos minutos en
ponerse al día con los mensajes que quedaron pendientes. Los comandos que
le mandaron mientras estaba trabado se quedan sin respuesta.

### Problemas de conexión o volver a vincular

Si el bot no conecta, se desconecta todo el tiempo o cerraste la sesión
en WhatsApp, detén el bot, borra la carpeta `baileys_auth_info` y abre
`iniciar.bat` otra vez.

### Eliminar el bot por completo

1. Detén el bot.
2. Cierra la sesión en WhatsApp (los pasos están abajo).
3. Borra la carpeta donde descomprimiste el bot.
4. Opcional: si no usas Node.js ni ffmpeg para otra cosa, desinstala
   Node.js desde Configuración > Aplicaciones, y ffmpeg con:

   ```
   winget uninstall Gyan.FFmpeg
   ```

## Cerrar la sesión del dispositivo vinculado

Esto desconecta el bot de tu WhatsApp. Sirve si ya no lo vas a usar, si
crees que alguien más tiene tu sesión o si quieres vincular otro número.

1. Abre WhatsApp en tu teléfono.
2. En Android toca los tres puntos (⋮) arriba a la derecha. En iPhone
   ve a Configuración.
3. Entra en Dispositivos vinculados.
4. Toca el dispositivo del bot y luego Cerrar sesión.

Después de esto el bot ya no puede entrar. Si lo inicias, mostrará
"Sesión cerrada por WhatsApp". Para volver a usarlo, sigue los pasos de
"Problemas de conexión o volver a vincular" de Termux o de Windows.

Si cambias de teléfono o vuelves a vincular el bot, quita también el
dispositivo viejo desde Dispositivos vinculados.

## Integración BOT-SHADOW

La integración conserva el arranque de BOT-SHADOW, sus comandos originales,
su sesión Baileys única y LA PURGA. Los módulos de integración son opt-in por
grupo cuando corresponde. No se inicia Wakaru ni se crea una segunda conexión.

### Instalación en Ubuntu

Se requiere Node.js 20 o posterior. Instala Node.js desde una fuente oficial,
y luego instala las dependencias del sistema y del proyecto:

```bash
sudo apt update
sudo apt install -y git ffmpeg python3 python3-pip pipx
git clone https://github.com/opgbl/botstickers.git BOT-SHADOW
cd BOT-SHADOW
npm ci
cp .env.example .env
nano .env
npm start
```

Para búsqueda por nombre en YouTube, instala `yt-dlp` (por ejemplo,
`pipx install yt-dlp`) y configura `YTDLP_PATH` en `.env` si no está en `PATH`.
Si FFmpeg/FFprobe no están en `PATH`, configura `FFMPEG_PATH` y, si hace falta,
`FFPROBE_PATH` con sus rutas ejecutables.
Los comandos originales de stickers desde enlaces mantienen sus dependencias
propias. Vincula WhatsApp siguiendo las instrucciones que muestra el bot. No
compartas `baileys_auth_info`, `.env` ni `config/owners.json`.

### Windows 10 y Windows 11

1. Instala Node.js 20 o posterior y Git. Puedes instalar FFmpeg también con
   `winget install Gyan.FFmpeg`.
2. Clona o extrae el repositorio y abre una terminal en la carpeta del bot:

   ```powershell
   git clone https://github.com/opgbl/botstickers.git BOT-SHADOW
   cd BOT-SHADOW
   npm ci
   Copy-Item .env.example .env
   notepad .env
   ```

3. Ejecuta `preparar-windows.bat` con doble clic. El preparador instala las
   dependencias npm con `npm ci`, ofrece instalar FFmpeg, yt-dlp y Python/
   instaloader cuando falten, crea `.env` desde la plantilla sin sobrescribir
   una configuración existente y escanea requisitos y herramientas. No inicia
   WhatsApp. Si instala Node.js o FFmpeg y Windows aún no actualiza `PATH`,
   cierra la ventana y vuelve a ejecutar el preparador.
4. En `.env`, configura las credenciales de los proveedores que vayas a usar.
   Si yt-dlp no está en `PATH`, establece `YTDLP_PATH=C:/ruta/yt-dlp.exe`;
   usa barras `/` en rutas Windows dentro del `.env`.
5. Cuando el escaneo indique que los requisitos están listos, inicia con
   `iniciar.bat`. Busca actualizaciones seguras y mantiene el proceso en primer
   plano. No abras una segunda copia del bot.

Para comprobar problemas con ejecutables, abre una terminal nueva tras
instalarlos y ejecuta `node --version`, `ffmpeg -version` y
`yt-dlp --version`. Comprueba que `.env` esté junto a `index.js` y que
`YTDLP_PATH` apunte al archivo `.exe`, no a la carpeta. La ruta configurada
relativa se interpreta desde la carpeta del proyecto.

### Prefijos, alias y administración

Prefijo inicial: `#`. La configuración persiste en
`config/integration.json`.

| Comando (propietario) | Uso |
| --- | --- |
| `#prefijo` | Consulta el prefijo global |
| `#prefijo !` | Cambia el prefijo global único a `!` |
| `#alias play musica` | Añade un alias sin prefijo heredado |
| `#alias play reset` | Elimina los alias personalizados del comando |
| `#modulo list` | Consulta los módulos y la política del grupo |
| `#modulo downloads on|off` | En privado cambia el estado global; en un grupo cambia su política |
| `#grupo vincular principal|admin|purga` | Vincula el grupo actual a un rol |
| `#grupo list` | Consulta los grupos vinculados |
| `#permisos` | Consulta la política del grupo actual |
| `#adminbot add|remove <número>` | Administra autorizados del bot |
| `#notificacion <categoría> on|off` | Configura una categoría de avisos |

El propietario del bot no es lo mismo que un administrador de WhatsApp.
Los administradores autorizados del bot se configuran con `#adminbot` o
`BOT_ADMIN_NUMBERS`. Los administradores de cada grupo solo pueden activar
herramientas locales del grupo; no se convierten en propietarios.
`#grupo vincular purga` vincula el grupo operativo de LA PURGA.

Políticas iniciales de rol: grupo principal (stickers, descargas, IA y
utilidades), grupo de LA PURGA (stickers y LA PURGA), grupo administrativo
(IA administrativa, avisos y herramientas autorizadas), grupos normales
(stickers y utilidades) y chats privados (funciones personales, IA y
herramientas del propietario). Los identificadores de grupo se vinculan luego
de conectar el bot. IA administrativa solo responde al propietario y a
administradores autorizados del bot.

Por defecto, `downloads` e `ai` están activos globalmente; `hd` y `groups`
están apagados. Los permisos por rol limitan su uso en grupos. El propietario
puede habilitar `hd` con `#modulo hd on`; las herramientas de grupo requieren
`#modulo groups on` dentro del grupo y después su activación individual.

### Comandos de módulos

| Comando | Función y límites |
| --- | --- |
| `#play`, `#ytmp3` | Busca por nombre con `yt-dlp` o procesa un enlace YouTube; descarga mediante Wakafy |
| `#ytmp4` | Procesa YouTube y descarga mediante Wakafy |
| `#spotify` | Metadatos públicos de canciones/álbumes y búsqueda del audio en YouTube; no descarga audio directamente de Spotify ni admite playlists; álbumes limitados a 10 pistas |
| `#soundcloud` | Pistas individuales mediante endpoints públicos de SoundCloud; no sets/playlists |
| `#tiktok` | Descarga mediante un servicio web externo sin clave configurada; disponibilidad y privacidad dependen del proveedor |
| `#instagram`, `#facebook`, `#pinterest`, `#twitter` | Procesamiento compatible mediante rutas Wakafy |
| `#ai`, `#ia` | Conversación con memoria por usuario y chat; `#ai reset` o `#ai borrar memoria` borra la memoria de esa conversación |
| `#hd`, `#mejorar` | Mejora una imagen adjunta o citada con iLoveIMG; entrada máxima de 15 MB |

En cada grupo, un administrador puede usar `#antilink on|off`,
`#welcome on|off`, `#goodbye on|off` y
`#herramienta hidetag|kick|add|promote|demote|antidelete on|off`, después
de que el propietario permita el módulo `groups` para el grupo. Las operaciones
kick/add/promote/demote también exigen que el bot sea administrador del grupo.
`antidelete` está apagado por defecto: conserva temporalmente en memoria texto
y captions (máximo 500 mensajes, una hora) y los vuelve a publicar si recibe el
evento de eliminación. No restaura medios, no sobrevive reinicios y no archiva
el contenido en disco.

### Consola amigable de Windows

En la primera ejecución, `preparar-windows.bat` o `iniciar.bat` muestran un
asistente para propietario, proveedor de IA, clave Groq, modelo, proveedor de
descargas y prefijo. Los secretos se escriben en `.env`, no en el menú ni en
los archivos públicos.

También puedes abrir una consola desde CMD ejecutando:

```bat
shadow.cmd
shadow.cmd status
shadow.cmd setup
shadow.cmd provider ia listar
shadow.cmd provider ia groq
shadow.cmd provider descargas wakafy
shadow.cmd set GROQ_API_KEY
shadow.cmd models
shadow.cmd models
shadow.cmd groq
shadow.cmd wakafy
shadow.cmd diagnose
shadow.cmd audit
shadow.cmd test
shadow.cmd prepare
shadow.cmd start
```

Las claves sensibles no se imprimen y deben introducirse en el indicador,
nunca como argumento de CMD. `start` pide confirmación antes de iniciar WhatsApp. Los demás comandos no generan una sesión ni modifican
datos de LA PURGA.

### Proveedores, credenciales y costes

- **Descargas Wakafy:** usa el acceso público compartido si no defines
  `WAKAFY_API_KEY`; opcionalmente
  `WAKAFY_BASE_URL`. YouTube usa `/v1/media/ytmp3` y `/v1/media/ytmp4`;
  Instagram/Facebook/X/Pinterest usan las rutas `/v1/media/*dl`. Wakafy recibe
  el enlace consultado. La disponibilidad, cuotas, términos y precios dependen
  de Wakafy; confírmalos con el proveedor antes de usarlo.
- **SoundCloud:** no requiere una clave propia configurada; obtiene un
  identificador público dinámico. Puede dejar de funcionar si SoundCloud cambia
  sus endpoints.
- **TikTok:** el descargador implementado no requiere clave configurada, pero
  depende de un servicio de terceros. No se garantiza disponibilidad, coste ni
  tratamiento de datos.
- **IA Groq:** configura `AI_PROVIDER=groq`, `GROQ_API_KEY` y
  `GROQ_MODEL`. Elige el modelo con `shadow.cmd models`, que consulta los IDs
  activos de tu cuenta; no se fija un modelo por defecto. La URL es
  `https://api.groq.com/openai/v1`. Crea la clave en
  https://console.groq.com/keys. No reutilices `WAKAFY_API_KEY` ni
  `OPENAI_API_KEY` para Groq.
- **IA OpenAI-compatible:** configura `AI_PROVIDER=openai-compatible`, `OPENAI_BASE_URL`,
  `OPENAI_MODEL` y `OPENAI_API_KEY`; o `AI_PROVIDER=wakafy` junto con
  `WAKAFY_API_KEY` (personal opcional, pública compartida por defecto),
  `WAKAFY_AI_PATH` y `WAKAFY_AI_MODEL`. La consulta y el
  contexto se envían al proveedor elegido. El coste/cuota depende de ese
  proveedor. No hay herramientas de terminal, código, archivos ni
  administración disponibles para la IA.
- **HD:** no requiere una API key configurada; la sesión efímera se obtiene de
  iLoveIMG y la imagen se sube allí. El repositorio de referencia no documenta
  una tarifa o cuota verificable; consulta las condiciones actuales de
  iLoveIMG antes de usarlo.

No se integraron playlists de Spotify, sets de SoundCloud, ni restauración de
medios eliminados. La disponibilidad de servicios externos no está garantizada.
Usa descargas solo cuando tengas derecho a hacerlo y respeta los términos de
cada plataforma.

### Notificaciones y actualización

Las categorías `errors`, `purga`, `connection`, `security`, `activity` y
`downloads` se configuran individualmente con `#notificacion`. Los avisos y la
memoria de IA se guardan localmente en `data/`; no incluyen credenciales
deliberadamente. Vincula el grupo administrativo con `#grupo vincular admin`.

El actualizador solo aplica actualizaciones fast-forward aprobadas, sobre una
rama que siga a `origin`, con árbol de trabajo limpio y sin cambios en archivos
protegidos. Si se detiene, no fuerces `git pull` ni descartes tus cambios:
revisa la diferencia y respalda sesión, configuración y datos. No borres ni
migres manualmente la base de LA PURGA.

### Auditoría del registro e integración de Wakaru

`npm run audit:commands` enumera cada comando y alias registrado, verifica que
resuelva al handler esperado y que tenga metadatos de ayuda. Los estados
`PROBADO AUTOMÁTICAMENTE`, `PROBADO CON MOCK`, `REQUIERE CONFIGURACIÓN`,
`SIN PRUEBAS AUTOMATIZADAS` y `NO FUNCIONAL` distinguen la evidencia, los
requisitos externos y la ausencia de pruebas. Una suite automatizada no
equivale a una prueba en WhatsApp ni a una API real.

`npm run audit:wakaru` lee los comandos declarados en `../Wakaru/src/commands`
sin ejecutar ni modificar Wakaru y los compara con el registro de BOT-SHADOW.
Si el repositorio está en otra ruta, usa
`node scripts/audit-wakaru-reference.js /ruta/a/Wakaru`.
Los comandos que ejecutan código arbitrario o herramientas de shell/archivos
no se habilitan como herramientas de IA. Los resultados muestran lo que aún
no tiene integración equivalente o requiere configuración.
