/* Granilert — detección de granizo cliente (web + APK Capacitor) */
const $ = id => document.getElementById(id);
const DEF = {
  useGps: 0, name: 'Buenos Aires', lat: -34.6037, lon: -58.3816,
  minutes: 10, threshold: 50, bg: true, learn: true, pollSec: 120,
  sound: 'alerta', voice: true, volume: 80, repeat: true, vibrate: true, notify: true,
  wake: false, quiet: false, quietFrom: '23:00', quietTo: '07:00', cooldown: 30
};
let S = Object.assign({}, DEF, JSON.parse(localStorage.getItem('granilert') || '{}'));
const save = () => localStorage.setItem('granilert', JSON.stringify(S));
const toast = m => { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2800); };
let checking = false, offline = false;
function setChip() {
  const c = $('chip');
  if (!monitoring) { c.textContent = 'Pausado'; c.className = 'chip'; }
  else if (offline) { c.textContent = 'Sin conexión'; c.className = 'chip off'; }
  else { c.textContent = 'Vigilando'; c.className = 'chip on'; }
}

const Cap = window.Capacitor, isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const LN = isNative && Cap.Plugins ? Cap.Plugins.LocalNotifications : null;
const GEO = isNative && Cap.Plugins ? Cap.Plugins.Geolocation : null;

let monitoring = false, timer = null, wakeLock = null;
let audioCtx = null, sirenNodes = null, sirenTimer = null, muted = false;
let activeKey = null, dismissedUntil = 0, etaTimer = null, lastCoords = null;

/* ---------- IA ---------- */
let M = JSON.parse(localStorage.getItem('granilert_model') || 'null') || Detector.prior(), lastFeat = null;
const saveM = () => localStorage.setItem('granilert_model', JSON.stringify(M));
const NAT = isNative && Cap.Plugins ? Cap.Plugins.Granilert : null;
function pushNative() {
  if (!NAT || !monitoring || !S.bg || S.lastLat == null) return;
  NAT.start({ cfg: JSON.stringify({ lat: S.lastLat, lon: S.lastLon, minutes: S.minutes, threshold: S.threshold, pollSec: S.pollSec, sound: S.sound, voice: S.voice, volume: S.volume, vibrate: S.vibrate, quiet: S.quiet, quietFrom: S.quietFrom, quietTo: S.quietTo, cooldown: S.cooldown, w: M.w, b: M.b }) }).catch(() => {});
}
function showModel() { $('modelInfo').textContent = M.n ? 'Modelo ajustado con ' + M.n + ' reporte' + (M.n === 1 ? '' : 's') + '.' : 'Todavía sin reportes: usa los pesos iniciales.'; }
function learn(y) {
  if (!lastFeat) return toast('Activá la vigilancia primero para poder reportar');
  if (!S.learn) return toast('El aprendizaje está desactivado en Ajustes');
  Detector.update(M, lastFeat, y); saveM(); showModel(); pushNative();
  toast('Gracias. Modelo ajustado (' + M.n + ' reporte' + (M.n === 1 ? '' : 's') + ')');
}
async function check() {
  if (checking) return; checking = true;
  try {
    const { lat, lon } = await getLocation(); S.lastLat = lat; S.lastLon = lon; save();
    const r = await Detector.fetchPoints(lat, lon), a = Detector.analyze(r, Date.now(), S.minutes, M), best = a.best;
    lastFeat = best.x; renderTimeline(a.list);
    $('lastCheck').textContent = 'Act. ' + new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    renderStatus(best);
    if (best.s >= S.threshold) triggerAlert(best, Math.max(0, best.p.t - Date.now()));
    else if (activeKey && best.s < S.threshold - 10) closeAlert();
    pushNative(); offline = false; setChip();
  } catch (e) {
    offline = e.message !== 'coords'; setChip();
    $('stSub').textContent = e.message === 'coords' ? 'Coordenadas inválidas. Revisá la ubicación en Ajustes.' : 'Sin conexión con el servicio meteorológico. Reintentando…';
    console.error(e);
  } finally { checking = false; }
}

/* ---------- UI ---------- */
function renderStatus(b) {
  const st = $('status'), pct = b.s;
  st.className = pct >= S.threshold ? 'bad' : pct >= S.threshold * 0.6 ? 'warn' : 'ok';
  $('stIcon').textContent = st.className === 'bad' ? '!' : st.className === 'warn' ? '≈' : '✓';
  $('stTitle').textContent = st.className === 'bad' ? '¡Granizo inminente!' : st.className === 'warn' ? 'Vigilancia' : 'Sin granizo';
  $('stSub').textContent = st.className === 'ok' ? 'Sin riesgo en los próximos ' + S.minutes + ' min' : (b.why[0] || 'Condiciones inestables');
  st.style.setProperty('--p', pct);
  $('scoreTxt').textContent = 'Riesgo ' + pct + ' / 100 · umbral ' + S.threshold;
}
function renderTimeline(arr) {
  const el = $('timeline'), lb = $('tlLabels'); el.innerHTML = ''; lb.innerHTML = '';
  const line = document.createElement('i'); line.className = 'thr'; line.style.bottom = S.threshold + '%'; el.appendChild(line);
  arr.forEach(x => {
    const b = document.createElement('span'), hm = new Date(x.p.t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    b.style.height = Math.max(4, x.s) + '%';
    b.style.background = x.s >= S.threshold ? 'var(--bad)' : x.s >= S.threshold * 0.6 ? 'var(--warn)' : 'var(--ok)';
    b.title = hm + ' · ' + x.s; el.appendChild(b);
    const d = document.createElement('div'), t = document.createElement('b');
    t.textContent = x.s; d.append(t, hm); lb.appendChild(d);
  });
}

/* ---------- Alerta ---------- */
function inQuiet() {
  if (!S.quiet) return false;
  const n = new Date(), m = n.getHours() * 60 + n.getMinutes();
  const f = S.quietFrom.split(':'), t = S.quietTo.split(':');
  const a = +f[0] * 60 + +f[1], b = +t[0] * 60 + +t[1];
  return a <= b ? m >= a && m < b : m >= a || m < b;
}
function triggerAlert(best, etaMs, force) {
  if (!force && (Date.now() < dismissedUntil || activeKey)) { if (activeKey) updateEta(best.p.t); return; }
  activeKey = String(best.p.t); muted = false; etaTarget = best.p.t;
  $('alert').classList.remove('hidden'); $('fbRow').classList.remove('hidden');
  $('alWhy').textContent = best.why.slice(0, 3).join(' · ') || 'Condiciones de granizo detectadas';
  updateEta(best.p.t, force);
  if (!inQuiet() && (force || !(NAT && S.bg))) { startSound(); if (S.vibrate && navigator.vibrate) navigator.vibrate([600, 200, 600, 200, 600]); }
  if (S.notify && !(NAT && S.bg)) notify('¡GRANIZO en ~' + Math.max(1, Math.round(etaMs / 60000)) + ' min!', $('alWhy').textContent);
}
function updateEta(t, force) {
  clearInterval(etaTimer);
  const tick = () => {
    const ms = force ? 0 : t - Date.now();
    $('alEta').textContent = ms <= 0 ? 'AHORA' : Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  };
  tick(); etaTimer = setInterval(tick, 1000);
}
function closeAlert() {
  $('alert').classList.add('hidden'); stopSound(); clearInterval(etaTimer);
  activeKey = null; if (navigator.vibrate) navigator.vibrate(0); if (NAT) NAT.mute();
}
$('alOk').onclick = () => { dismissedUntil = Date.now() + S.cooldown * 60000; closeAlert(); };
$('alMute').onclick = () => { muted = true; stopSound(); if (NAT) NAT.mute(); if (navigator.vibrate) navigator.vibrate(0); };

async function notify(title, body) {
  try {
    if (LN) {
      await LN.requestPermissions();
      await LN.schedule({ notifications: [{ id: Math.floor(Date.now() % 2147483647), title, body, schedule: { at: new Date(Date.now() + 300) } }] });
    } else if ('Notification' in window) {
      if (Notification.permission === 'default') await Notification.requestPermission();
      if (Notification.permission === 'granted') new Notification(title, { body, icon: 'icon.svg', requireInteraction: true });
    }
  } catch (e) { console.warn(e); }
}

/* ---------- Sonido (WAV + voz) ---------- */
const SOUNDS = ['alerta', 'sismica', 'sirena', 'pulso'];
if (!SOUNDS.includes(S.sound)) S.sound = 'alerta';
const bufs = {}; let ringing = false, src = null, token = 0, etaTarget = 0;
function ctx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
async function buf(n) {
  if (!bufs[n]) { const r = await fetch('sounds/' + n + '.wav'); bufs[n] = await ctx().decodeAudioData(await r.arrayBuffer()); }
  return bufs[n];
}
function speakText() {
  return new Promise(res => {
    if (!S.voice || !('speechSynthesis' in window)) return res();
    const m = Math.max(0, Math.round((etaTarget - Date.now()) / 60000));
    const u = new SpeechSynthesisUtterance(m <= 1 ? 'Granizo inminente. Busque refugio ahora.' : 'Alerta de granizo. Granizo en ' + m + ' minutos. Busque refugio.');
    u.lang = 'es-AR'; u.volume = S.volume / 100; u.onend = u.onerror = res;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  });
}
async function startSound() {
  stopSound(); ringing = true; const my = token, c = ctx(), b = await buf(S.sound);
  do {
    if (!ringing || my !== token) break;
    await new Promise(res => {
      src = c.createBufferSource(); src.buffer = b; const g = c.createGain(); g.gain.value = S.volume / 100;
      src.connect(g); g.connect(c.destination); src.onended = res; src.start();
    });
    if (!ringing || my !== token) break;
    await speakText();
  } while (S.repeat && ringing && my === token);
}
function stopSound() {
  ringing = false; token++;
  try { src && src.stop(); } catch (e) {} src = null;
  try { speechSynthesis.cancel(); } catch (e) {}
}

/* ---------- Ubicación ---------- */
async function getLocation() {
  if (!+S.useGps) {
    const lat = +S.lat, lon = +S.lon;
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('coords');
    return { lat, lon };
  }
  if (lastCoords && Date.now() - lastCoords.t < 300000) return lastCoords;
  try {
    let c;
    if (GEO) { await GEO.requestPermissions(); c = (await GEO.getCurrentPosition({ enableHighAccuracy: false, timeout: 10000 })).coords; }
    else c = (await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(p => ok(p.coords), no, { timeout: 10000 }))) ;
    lastCoords = { lat: c.latitude, lon: c.longitude, t: Date.now() };
    $('locName').textContent = 'GPS ' + c.latitude.toFixed(2) + ', ' + c.longitude.toFixed(2);
    return lastCoords;
  } catch (e) { return { lat: +S.lat, lon: +S.lon }; }
}

/* ---------- Monitoreo ---------- */
async function setWake() {
  try {
    if (S.wake && monitoring && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (wakeLock) { wakeLock.release(); wakeLock = null; }
  } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { setWake(); if (monitoring) check(); } });

function start() {
  ctx(); // desbloquea audio con el gesto
  monitoring = true; offline = false; setChip(); localStorage.setItem('granilert_on', '1');
  $('btnStart').textContent = 'VIGILANCIA ACTIVA · TOCAR PARA PAUSAR'; $('btnStart').classList.add('on');
  $('stSub').textContent = 'Consultando…';
  if (NAT && S.bg) { if (LN) LN.requestPermissions(); NAT.ignoreBattery(); }
  setWake(); check(); clearInterval(timer); timer = setInterval(check, S.pollSec * 1000);
  if (S.notify && !LN && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
}
function stop() {
  monitoring = false; offline = false; setChip(); localStorage.removeItem('granilert_on'); if (NAT) NAT.stop(); clearInterval(timer); closeAlert(); setWake();
  $('btnStart').textContent = 'ACTIVAR VIGILANCIA'; $('btnStart').classList.remove('on');
  $('stSub').textContent = 'Vigilancia pausada';
}
$('btnStart').onclick = () => monitoring ? stop() : start();
$('btnTest').onclick = () => { ctx(); etaTarget = Date.now() + 8 * 60000; triggerAlert({ p: { t: etaTarget }, why: ['Prueba de alerta'] }, 8 * 60000, true); $('alEta').textContent = '8:00'; };

/* ---------- Ajustes ---------- */
const bind = (id, key, fmt) => {
  const el = $(id), v = $(id + 'V');
  const apply = () => { if (v) v.textContent = fmt ? fmt(el.value) : el.value; if (el.type === 'range') el.style.setProperty('--v', (el.value - el.min) / (el.max - el.min) * 100 + '%'); };
  if (el.type === 'checkbox') el.checked = !!S[key]; else el.value = S[key];
  apply();
  el.oninput = el.onchange = () => {
    S[key] = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? +el.value : el.value;
    apply(); save(); onChange(key);
  };
};
function onChange(key) {
  if (key === 'pollSec' && monitoring) { clearInterval(timer); timer = setInterval(check, S.pollSec * 1000); }
  if (key === 'wake') setWake();
  if (['useGps', 'lat', 'lon', 'locNameIn', 'name'].includes(key)) { lastCoords = null; showLoc(); if (monitoring) check(); }
  if (key === 'quiet') $('quietRow').style.display = S.quiet ? '' : 'none';
  if (key === 'minutes' || key === 'threshold') { if (monitoring) check(); }
}
function showLoc() { $('locName').textContent = +S.useGps ? 'GPS' : S.name; $('manualLoc').style.display = +S.useGps ? 'none' : ''; }
function initSettings() {
  bind('useGps', 'useGps'); bind('locNameIn', 'name'); bind('lat', 'lat'); bind('lon', 'lon');
  bind('minutes', 'minutes'); bind('threshold', 'threshold'); bind('pollSec', 'pollSec');
  bind('sound', 'sound'); bind('volume', 'volume'); bind('repeat', 'repeat'); bind('vibrate', 'vibrate');
  bind('notify', 'notify'); bind('wake', 'wake'); bind('quiet', 'quiet');
  bind('voice', 'voice'); bind('bg', 'bg'); bind('learn', 'learn'); bind('quietFrom', 'quietFrom'); bind('quietTo', 'quietTo'); bind('cooldown', 'cooldown');
  $('useGps').value = String(S.useGps);
  $('useGps').onchange = () => { S.useGps = +$('useGps').value; save(); onChange('useGps'); };
  $('quietRow').style.display = S.quiet ? '' : 'none';
  showLoc();
}
$('btnSettings').onclick = () => $('settings').classList.remove('hidden');
$('btnClose').onclick = () => $('settings').classList.add('hidden');
$('btnReset').onclick = () => { if (confirm('¿Restablecer ajustes?')) { S = Object.assign({}, DEF); save(); initSettings(); toast('Ajustes restablecidos'); } };
$('sound').addEventListener('change', () => { ctx(); startSound(); setTimeout(stopSound, 1800); });

initSettings();
if ('serviceWorker' in navigator && !isNative) navigator.serviceWorker.register('sw.js').catch(() => {});
if (localStorage.getItem('granilert_on')) { $('btnStart').textContent = 'TOCAR PARA REANUDAR VIGILANCIA'; }

const fb = y => { learn(y); $('fbRow').classList.add('hidden'); };
$('fbYes').onclick = () => fb(1); $('fbNo').onclick = () => fb(0);
$('btnReport').onclick = () => learn(1);

/* ---------- Buscar ciudad ---------- */
async function searchCity() {
  const q = $('citySearch').value.trim(), box = $('cityResults');
  if (q.length < 2) return;
  box.textContent = 'Buscando…';
  try {
    const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=5&language=es&format=json&name=' + encodeURIComponent(q));
    if (!r.ok) throw new Error(r.status);
    const d = await r.json(); box.textContent = '';
    if (!d.results || !d.results.length) { box.textContent = 'Sin resultados'; return; }
    d.results.forEach(c => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'opt';
      b.textContent = [c.name, c.admin1, c.country].filter(Boolean).join(', ');
      b.onclick = () => {
        S.name = c.name; S.lat = +c.latitude.toFixed(4); S.lon = +c.longitude.toFixed(4); save();
        $('locNameIn').value = S.name; $('lat').value = S.lat; $('lon').value = S.lon;
        box.textContent = ''; $('citySearch').value = ''; onChange('lat'); toast('Ubicación: ' + S.name);
      };
      box.appendChild(b);
    });
  } catch (e) { box.textContent = 'No se pudo buscar. Revisá la conexión.'; }
}
$('btnCity').onclick = searchCity;
$('citySearch').onkeydown = e => { if (e.key === 'Enter') searchCity(); };

/* ---------- Extras ---------- */
$('btnResetModel').onclick = () => { if (confirm('¿Reiniciar lo que aprendió la IA?')) { M = Detector.prior(); saveM(); showModel(); pushNative(); toast('Aprendizaje reiniciado'); } };
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('settings').classList.add('hidden'); });
window.addEventListener('online', () => { if (monitoring) check(); });
showModel(); setChip();
