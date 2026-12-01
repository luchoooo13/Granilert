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
- El preaviso leve (score 50–64, ETA de 5 a 10 minutos) confirma el mismo tramo en dos sondeos y usa una notificación con `alerta_granizo_v8.mp3`; la alerta crítica (ETA ≤5 minutos, score ≥50) no espera otro sondeo, usa `alerta_inminente.wav`, TTS en segundos y volumen de alarma máximo temporal. El servicio detiene el sonido al ETA, al silenciar/cerrar o tras 30 s sin interacción. Son reglas heurísticas, no una alerta oficial ni un modelo calibrado con observaciones reales.
- APK: servicio en primer plano nativo (`android-src/`) consulta con la app cerrada y publica candidatos al servidor. El servidor filtra por distancia, deduplica y distribuye solo a teléfonos ubicados dentro de `GRANILERT_ALERT_RADIUS_KM` (25 km por defecto, configurable en Render). La distancia por defecto es provisional y ajustable.
- El aviso leve usa el uso/canal de notificación Android y no solicita permiso para evadir No molestar; el sistema y la configuración de canales del usuario deciden si suena. La alarma crítica sube temporalmente el stream de alarma, pero tampoco solicita ni fuerza una excepción de DND. Aceptar permiso de notificaciones y "sin restricciones de batería".
- El flash LED es opcional en Ajustes, pide permiso de cámara al activarlo y solo funciona si el teléfono ofrece torch; se apaga al silenciar/cerrar la alerta o después de 30 s sin interacción.
- La predicción meteorológica corre en cada app. El broadcast por zona y las pruebas remotas requieren el servicio Render activo; la cola de eventos es en memoria, no una entrega garantizada si Render reinicia. Los teléfonos repiten el sondeo y reintentan publicar candidatos mientras la ETA siga vigente.

## Cómo obtener el APK
1. Subir esta carpeta al repo (rama `main`): `git init && git add . && git commit -m "Granilert" && git remote add origin https://github.com/luchoooo13/Granilert.git && git push -u origin main -f`
2. GitHub → pestaña **Actions** → "Build APK" (tarda ~5 min).
3. Al terminar, el APK queda en **Releases** (`Granilert APK N` → `app-debug.apk`), descargable directo desde el celular. También en el artifact `Granilert-apk` (viene dentro de un .zip).
4. Instalar permitiendo "orígenes desconocidos".

## Novedades (v1.1)
- Interfaz Material Expressive-inspired: superficies tonales azul/lavanda, formas grandes y asimétricas, objetivos táctiles amplios, foco visible y respeto global por `prefers-reduced-motion`; alerta real roja y simulacro azul.
- Buscar ciudad por nombre (Open-Meteo Geocoding) en lugar de tipear coordenadas; validación de coordenadas.
- Consultas con tiempo límite (15 s) y sin solapamiento; reintento automático al volver la conexión.
- Reportes "Cayó / No cayó" con confirmación, y botón para reiniciar lo aprendido.
- Accesibilidad: roles ARIA, objetivos táctiles grandes, sin parpadeo con "reducir movimiento", cerrar ajustes con Esc.
- Servidor: cabeceras básicas y caché de sonidos; service worker v4 (solo GET).
