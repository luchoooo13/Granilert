const express = require('express');
const path = require('path');
const fs = require('fs');
const webpush = require('web-push');
const app = express();
app.disable('x-powered-by');
app.use((_, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
// Sonidos pesados y estáticos: cache de 7 días. El resto siempre fresco.
app.use('/sounds', express.static(path.join(__dirname, 'public', 'sounds'), { maxAge: '7d' }));
app.use(express.json({ limit: '2kb' }));

// Web Push: usa variables de entorno en producción; si no existen, genera
// claves locales para que el servidor pueda funcionar sin copiar secretos de
// otro repositorio. En Render conviene fijar VAPID_PUBLIC_KEY/PRIVATE_KEY.
const VAPID_FILE = path.join(__dirname, 'vapid-keys.json');
let vapidKeys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
try {
  if (!vapidKeys.publicKey || !vapidKeys.privateKey) vapidKeys = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
} catch (_) {}
if (!vapidKeys.publicKey || !vapidKeys.privateKey) {
  vapidKeys = webpush.generateVAPIDKeys();
  try { fs.writeFileSync(VAPID_FILE, JSON.stringify(vapidKeys, null, 2)); } catch (_) {}
}
webpush.setVapidDetails(process.env.VAPID_CONTACT || 'mailto:granilert@example.com', vapidKeys.publicKey, vapidKeys.privateKey);
const PUSH_FILE = path.join(__dirname, 'push-subs.json');
let pushSubs = [];
try { const saved = JSON.parse(fs.readFileSync(PUSH_FILE, 'utf8')); if (Array.isArray(saved)) pushSubs = saved; } catch (_) {}
function savePushSubs() { try { fs.writeFileSync(PUSH_FILE, JSON.stringify(pushSubs, null, 2)); } catch (_) {} }
async function sendPushToAll(payload, filter = () => true) {
  const dead = [];
  await Promise.all(pushSubs.filter(filter).map(async sub => {
    try { await webpush.sendNotification(sub, JSON.stringify(payload)); }
    catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) dead.push(sub.endpoint); }
  }));
  if (dead.length) { pushSubs = pushSubs.filter(s => !dead.includes(s.endpoint)); savePushSubs(); }
}

// Política única del servidor para los avisos móviles. Puede ajustarse en Render.
const POLICY = Object.freeze({
  minScore: clamp(Number(process.env.GRANILERT_MIN_SCORE) || 50, 0, 100),
  mildMaxScore: clamp(Number(process.env.GRANILERT_MILD_MAX_SCORE) || 64, 0, 100),
  moderateMaxScore: clamp(Number(process.env.GRANILERT_MODERATE_MAX_SCORE) || 79, 0, 100),
  warningEtaSec: 600,
  criticalEtaSec: 300,
  radiusKm: clamp(Number(process.env.GRANILERT_ALERT_RADIUS_KM) || 25, 1, 200)
});
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function riskLevel(score) {
  return score <= POLICY.mildMaxScore ? 'leve' : score <= POLICY.moderateMaxScore ? 'moderado' : 'fuerte';
}
function decideHailStage(score, etaSec) {
  if (!Number.isFinite(score) || score < POLICY.minScore || score > 100 || !Number.isFinite(etaSec) || etaSec <= 0 || etaSec > POLICY.warningEtaSec) return null;
  const level = riskLevel(score);
  if (etaSec <= POLICY.criticalEtaSec) return { stage: 'critical', level };
  if (level === 'leve') return { stage: 'mild', level };
  return null;
}
function distanceKm(aLat, aLon, bLat, bLon) {
  const rad = x => x * Math.PI / 180;
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function validCoords(lat, lon) { return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180; }

let testEventId = 0;
let testEvents = [];
let lastTestBroadcastAt = 0;
let hailEventId = Date.now() * 1000;
let hailEvents = [];
const lastHailPostAt = new Map();
function pruneEvents(now = Date.now()) {
  testEvents = testEvents.filter(event => event.createdAt > now - 20 * 60 * 1000);
  hailEvents = hailEvents.filter(event => event.createdAt > now - 15 * 60 * 1000 && event.at > now - 30_000);
  if (lastHailPostAt.size > 5000) {
    for (const [id, at] of lastHailPostAt) if (at < now - 60 * 60 * 1000) lastHailPostAt.delete(id);
  }
}

app.get('/api/test-alert', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sinceRaw = req.query.since;
  if (sinceRaw === 'latest' || sinceRaw == null) return res.json({ cursor: testEventId, events: [] });
  const since = Number(sinceRaw);
  if (!Number.isSafeInteger(since) || since < 0) return res.status(400).json({ error: 'cursor_invalido' });
  const now = Date.now();
  pruneEvents(now);
  res.json({ cursor: testEventId, events: testEvents.filter(event => event.id > since) });
});
app.post('/api/test-alert', (req, res) => {
  const now = Date.now();
  if (now - lastTestBroadcastAt < 5000) return res.status(429).json({ error: 'espera_unos_segundos' });
  const minutes = Number(req.body && req.body.minutes);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 30) return res.status(400).json({ error: 'minutos_invalidos' });
  const level = req.body && req.body.level === 'mild' ? 'mild' : 'critical';
  lastTestBroadcastAt = now;
  const event = { id: ++testEventId, minutes, level, score: level === 'mild' ? 60 : 100, at: now + minutes * 60000, createdAt: now };
  testEvents.push(event);
  if (testEvents.length > 100) testEvents = testEvents.slice(-100);
  sendPushToAll({ title: level === 'critical' ? '🚨 Simulacro crítico de Granilert' : 'Aviso de simulacro de Granilert', body: level === 'critical' ? 'Abrí Granilert: alerta de prueba activa.' : 'Hay un simulacro leve de granizo.', type: 'test', level, at: event.at, critical: level === 'critical' }).catch(() => {});
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ ok: true, id: event.id, minutes: event.minutes, level: event.level, at: event.at });
});

app.get('/api/hail-policy', (_, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(POLICY);
});
app.get('/api/vapid-public-key', (_, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ publicKey: vapidKeys.publicKey });
});
app.post('/api/push/subscribe', (req, res) => {
  const body = req.body || {}, sub = body.subscription || body;
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys) return res.status(400).json({ error: 'suscripcion_invalida' });
  const next = { ...sub, lat: Number(body.lat), lon: Number(body.lon), deviceId: String(body.deviceId || '').slice(0, 100) };
  const i = pushSubs.findIndex(s => s.endpoint === sub.endpoint);
  if (i === -1) pushSubs.push(next); else pushSubs[i] = next;
  savePushSubs(); res.json({ ok: true });
});
app.post('/api/push/unsubscribe', (req, res) => {
  const endpoint = req.body && req.body.endpoint;
  if (!endpoint) return res.status(400).json({ error: 'endpoint_requerido' });
  pushSubs = pushSubs.filter(s => s.endpoint !== endpoint); savePushSubs(); res.json({ ok: true });
});
app.get('/api/weather', async (req, res) => {
  const lat = Number(req.query.lat), lon = Number(req.query.lon);
  if (!validCoords(lat, lon)) return res.status(400).json({ error: 'coordenadas_invalidas' });
  const base = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(lat) + '&longitude=' + encodeURIComponent(lon) + '&timezone=GMT&forecast_days=2&past_minutely_15=2&wind_speed_unit=ms';
  const query = '&minutely_15=weather_code,cape,lifted_index,precipitation,wind_gusts_10m&hourly=freezing_level_height,convective_inhibition,temperature_850hPa,temperature_500hPa,wind_speed_850hPa,wind_speed_500hPa';
  try {
    const upstream = await fetch(base + query, { signal: AbortSignal.timeout(15000) });
    const text = await upstream.text();
    res.status(upstream.status).type('application/json').send(text);
  } catch (e) { res.status(502).json({ error: 'servicio_meteorologico_no_disponible' }); }
});
app.get('/api/hail-alerts', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const lat = Number(req.query.lat), lon = Number(req.query.lon), deviceId = String(req.query.device || '');
  if (!validCoords(lat, lon)) return res.status(400).json({ error: 'coordenadas_invalidas' });
  const sinceRaw = req.query.since;
  if (sinceRaw !== 'latest' && sinceRaw != null && (!Number.isSafeInteger(Number(sinceRaw)) || Number(sinceRaw) < 0)) {
    return res.status(400).json({ error: 'cursor_invalido' });
  }
  const now = Date.now();
  pruneEvents(now);
  // Devuelve todos los eventos todavía vigentes de esta zona, incluso si el
  // teléfono entró en ella después de la primera publicación.
  const events = hailEvents.filter(event => event.sourceDeviceId !== deviceId && event.at > now &&
    distanceKm(lat, lon, event.lat, event.lon) <= POLICY.radiusKm);
  res.json({ cursor: hailEventId, radiusKm: POLICY.radiusKm, events });
});
app.post('/api/hail-alerts', (req, res) => {
  const now = Date.now(), body = req.body || {};
  const lat = Number(body.lat), lon = Number(body.lon), score = Number(body.score), etaSec = Number(body.etaSec);
  const deviceId = String(body.deviceId || '').slice(0, 80);
  const weatherCode = body.weatherCode != null && Number.isInteger(Number(body.weatherCode)) ? Number(body.weatherCode) : null;
  if (body.lat == null || body.lon == null || !validCoords(lat, lon) || !deviceId || !Number.isFinite(score) || !Number.isFinite(etaSec)) {
    return res.status(400).json({ error: 'datos_invalidos' });
  }
  const decision = decideHailStage(score, etaSec);
  if (!decision) return res.json({ ok: true, published: false, reason: 'fuera_de_politica' });
  const previousPost = lastHailPostAt.get(deviceId) || 0;
  if (now - previousPost < 3000) return res.status(429).json({ error: 'espera_unos_segundos' });
  lastHailPostAt.set(deviceId, now);
  pruneEvents(now);
  const expectedAt = now + Math.round(etaSec * 1000);
  const duplicate = hailEvents.find(event => event.stage === decision.stage && event.createdAt > now - 8 * 60 * 1000 &&
    Math.abs(event.at - expectedAt) <= 10 * 60 * 1000 && distanceKm(lat, lon, event.lat, event.lon) <= POLICY.radiusKm);
  if (duplicate) {
    duplicate.score = Math.max(duplicate.score, Math.round(score));
    return res.json({ ok: true, published: true, duplicate: true, event: duplicate });
  }
  const event = {
    id: ++hailEventId, stage: decision.stage, level: decision.level, score: Math.round(score), weatherCode,
    lat, lon, at: expectedAt, createdAt: now, sourceDeviceId: deviceId
  };
  hailEvents.push(event);
  if (hailEvents.length > 200) hailEvents = hailEvents.slice(-200);
  sendPushToAll({ title: '🚨 Granizo inminente en tu zona', body: 'Abrí Granilert para ver la alerta en pantalla completa.', type: 'hail', stage: decision.stage, at: expectedAt, critical: decision.stage === 'critical' }, sub => validCoords(sub.lat, sub.lon) && distanceKm(sub.lat, sub.lon, lat, lon) <= POLICY.radiusKm && sub.deviceId !== deviceId).catch(() => {});
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ ok: true, published: true, duplicate: false, event });
});

app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
app.get('/health', (_, res) => res.json({ ok: true }));
const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, () => console.log('Granilert en puerto ' + PORT));
module.exports = { app, POLICY, decideHailStage, distanceKm };
