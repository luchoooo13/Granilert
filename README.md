# Granilert

Alerta de granizo estilo alerta sísmica. Detecta riesgo de granizo en los próximos N minutos (por defecto 10) con datos de Open-Meteo (código de tormenta con granizo, CAPE, índice de inestabilidad, lluvia, ráfagas) y dispara alerta sonora + visual + vibración + notificación.

## Web
```
npm install
npm start   # http://localhost:3000
```
Deploy en Render: conectar el repo (usa `render.yaml`).

## APK
Cada push a `main` compila el APK en GitHub Actions: pestaña **Actions → Build APK → Artifacts → Granilert-apk**.

Local:
```
npm install
npx cap add android
npx cap sync android
cd android && ./gradlew assembleDebug
```
APK en `android/app/build/outputs/apk/debug/app-debug.apk`.

## Límites
- La detección corre dentro de la app: con la app cerrada o el celular bloqueado no consulta. Activar "Mantener pantalla encendida" y dejarla abierta.
- Es una estimación por modelo, no un nowcast de radar oficial.

## IA y segundo plano
- `public/detector.js`: modelo logístico (10 predictores: CAPE, inestabilidad, lapse rate 850–500, shear, nivel 0 °C, CIN, tormenta/granizo del modelo, lluvia, ráfagas). Los pesos iniciales son de criterio experto; la app los ajusta con tus reportes ("Cayó / No cayó").
- La alerta meteorológica confirma el mismo tramo de pronóstico en dos sondeos distintos antes de activarse, para reducir picos aislados. Es una mitigación heurística; no demuestra mayor precisión ni sustituye un aviso oficial porque el modelo no está calibrado con una base de observaciones reales de granizo.
- APK: servicio en primer plano nativo (`android-src/`) que consulta cada N segundos con la app cerrada y suena con alarma. Aceptar permiso de notificaciones y "sin restricciones de batería".
- El flash LED es opcional en Ajustes, pide permiso de cámara al activarlo y solo funciona si el teléfono ofrece torch; se apaga al silenciar/cerrar la alerta o después de 30 s sin interacción.
- La detección meteorológica normal corre en la app y no depende del servidor web. El envío de alertas de prueba entre dispositivos sí requiere que Render tenga el servicio activo; no se añade un ping artificial para impedir que el hosting entre en reposo.

## Cómo obtener el APK
1. Subir esta carpeta al repo (rama `main`): `git init && git add . && git commit -m "Granilert" && git remote add origin https://github.com/luchoooo13/Granilert.git && git push -u origin main -f`
2. GitHub → pestaña **Actions** → "Build APK" (tarda ~5 min).
3. Al terminar, el APK queda en **Releases** (`Granilert APK N` → `app-debug.apk`), descargable directo desde el celular. También en el artifact `Granilert-apk` (viene dentro de un .zip).
4. Instalar permitiendo "orígenes desconocidos".

## Novedades (v1.1)
- Interfaz Material 3 Expressive: paleta tonal azul hielo (claro/oscuro automático), formas grandes y redondeadas, forma orgánica animada en el estado, medidor, botones que cambian de forma al tocarlos, interruptores y sliders M3, snackbar y línea de tiempo con horas y umbral.
- Buscar ciudad por nombre (Open-Meteo Geocoding) en lugar de tipear coordenadas; validación de coordenadas.
- Consultas con tiempo límite (15 s) y sin solapamiento; reintento automático al volver la conexión.
- Reportes "Cayó / No cayó" con confirmación, y botón para reiniciar lo aprendido.
- Accesibilidad: roles ARIA, objetivos táctiles grandes, sin parpadeo con "reducir movimiento", cerrar ajustes con Esc.
- Servidor: cabeceras básicas y caché de sonidos; service worker v4 (solo GET).
