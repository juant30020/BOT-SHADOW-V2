# Plan de pruebas manuales de WhatsApp

No ejecutar contra grupos reales durante esta auditoría.

| Orden | Prueba | Permiso | Resultado esperado |
|---|---|---|---|
| 1 | Vincular una cuenta de prueba | Propietario | SHADOW muestra Bot Conectado una sola vez |
| 2 | Enviar #menu y #ayuda | Usuario normal | Menú generado desde el registro |
| 3 | Enviar #prefijo ! | Propietario | Todos los comandos responden con ! |
| 4 | Enviar .play y /purga | Usuario normal | Sin ejecución; prefijos antiguos rechazados |
| 5 | Entrar y salir de un grupo | Grupo de prueba | Bienvenida/despedida una sola vez |
| 6 | Activar welcome/goodbye texto | Administrador | Mensaje personalizado persistente |
| 7 | #kick @usuario | Usuario normal | Denegado |
| 8 | #kick @usuario | Administrador autorizado | Acción ejecutada solo si el bot administra el grupo |
| 9 | #ai hola | Groq configurado | Respuesta real y memoria registrada |
| 10 | #play una canción | Wakafy/yt-dlp | Audio recibido o error comprensible |
| 11 | #hd con imagen | iLoveIMG | Imagen mejorada recibida |
| 12 | #purga ayuda | Propietario | Ayuda y autorización central |
