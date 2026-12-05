/* Granilert — detección de granizo cliente (web + APK Capacitor) */
const $ = id => document.getElementById(id);
const DEF = {
  useGps: 0, name: 'Buenos Aires', lat: -34.6037, lon: -58.3816,
  minutes: 10, threshold: 50, bg: true, learn: true, pollSec: 30,
  sound: 'alerta', voice: true, volume: 80, repeat: true, vibrate: true, notify: true,
  wake: false, quiet: false, quietFrom: '23:00', quietTo: '07:00', cooldown: 30, flash: false
};
const FIX = { minutes: 15, pollSec: 30, cooldown: 20, voice: true, repeat: true, vibrate: true, notify: true, bg: true, learn: true, wake: true, quiet: false };
let S = Object.assign({}, DEF, JSON.parse(localStorage.getItem('granilert') || '{}'), FIX);
const save = () => localStorage.setItem('granilert', JSON.stringify(S));
const toast = m => { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2800); };
let checking = false, offline = false, browserCamStream = null, browserCamTrack = null, strobeTimer = null, strobeBusy = false, strobeState = false, vibrationRepeatTimer = null;
function setChip() {
  const c = $('chip');
  if (!monitoring) { c.textContent = 'Pausado'; c.className = 'chip'; }
  else if (offline) { c.textContent = navigator.onLine === false ? 'Sin conexión' : 'Sin datos'; c.className = 'chip off'; }
  else { c.textContent = 'Vigilando'; c.className = 'chip on'; }
}

const Cap = window.Capacitor, isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
if (isNative) {
  const testLink = document.getElementById('testPageLink'); if (testLink) testLink.remove();
  const audioUnlock = document.getElementById('btnAudioUnlock'); if (audioUnlock) audioUnlock.remove();
  const sensitivity = document.getElementById('sensitivityGroup'); if (sensitivity) sensitivity.remove();
  S.threshold = 50;
}
const LN = isNative && Cap.Plugins ? Cap.Plugins.LocalNotifications : null;
const GEO = isNative && Cap.Plugins ? Cap.Plugins.Geolocation : null;

let monitoring = false, timer = null, wakeLock = null;
let audioCtx = null, legacyBufs = {}, src = null, muted = false, audioNeedsGesture = false;
let webSirenAudio = null, webVoiceAudio = null, webVoiceTimer = null, webAudioEnabled = false;
let activeKey = null, activeAlertSource = 'local', dismissedUntil = 0, etaTimer = null, etaGuardTimer = null, lastCoords = null, idleMuteTimer = null, expiredKey = null, alertIsTest = false, alertMaxVolume = false, etaSpan = 0;
let audioPromptDismissed = false;
function setAudioBanner(enabled) {
  if (isNative) return;
  try {
    let o = document.getElementById('audioBanner');
    if (!o && !enabled && !audioPromptDismissed) {
      o = document.createElement('div');
      o.id = 'audioBanner'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Activar alertas con sonido');
      o.style.cssText = 'position:fixed;inset:0;z-index:95;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;background:rgba(9,11,22,.93);color:var(--md-on-surface,#e6e1e9)';
      o.innerHTML = '<div style="font-size:56px" aria-hidden="true">🔔</div>'
        + '<div style="font-size:22px;font-weight:700">Activar alertas con sonido</div>'
        + '<div style="font-size:15px;max-width:320px;opacity:.85">Tocá la pantalla una vez para que las alertas suenen solas mientras esta página esté abierta.</div>'
        + '<button type="button" id="audioPromptSkip" style="margin-top:12px;background:none;border:0;color:inherit;opacity:.6;text-decoration:underline;font-size:13px">Continuar sin sonido</button>';
      document.body.appendChild(o);
      const skip = o.querySelector('#audioPromptSkip');
      skip.addEventListener('click', e => { e.stopPropagation(); audioPromptDismissed = true; o.style.display = 'none'; });
    }
    if (o) o.style.display = (enabled || audioPromptDismissed) ? 'none' : 'flex';
  } catch (_) {}
}
function setAudioButton(enabled) {
  setAudioBanner(enabled);
  const button = $('btnAudioUnlock');
  if (!button) return;
  button.textContent = enabled ? '🔊' : '🔇';
  button.title = enabled ? 'Sonido habilitado en este navegador' : 'Tocá para habilitar y probar el sonido crítico';
  button.setAttribute('aria-label', enabled ? 'Sonido habilitado' : 'Habilitar y probar sonido');
}
const soundEngine = isNative ? null : new GranilertSoundEngine({ audio: $('alertAudio'), onState: (state, info) => {
  if (state === 'playing' || (state === 'ready' && info && info.unlocked)) {
    audioNeedsGesture = false; setAudioButton(true);
  } else if (state === 'blocked' || state === 'locked') {
    if (state === 'blocked') audioNeedsGesture = true;
    setAudioButton(false);
  }
} });
function unlockWebAudio() {
  if (isNative || ringing) return;
  const audio = ensureWebAudio('alerta_inminente', true);
  const voice = ensureWebVoiceAudio();
  // Igual que myrepository: el play ocurre durante el gesto, no después de
  // una cadena async, que es lo que Safari/Chrome suelen bloquear.
  try {
    audio.muted = true; audio.volume = 0;
    const p = audio.play();
    Promise.resolve(p).then(() => { webAudioEnabled = true; audioNeedsGesture = false; setAudioButton(true); }).catch(() => { audioNeedsGesture = true; setAudioButton(false); });
  } catch (_) { audioNeedsGesture = true; setAudioButton(false); }
  warmUpWebAudio(voice);
  if (soundEngine && !soundEngine.unlocked) soundEngine.unlock().catch(() => {});
}
['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach(type => document.addEventListener(type, unlockWebAudio, { passive: true }));
// Muchos navegadores permiten reproducir una pista silenciada automáticamente.
// Aprovechamos ese permiso para que una alerta remota no dependa del primer toque.
// Si la política del navegador lo rechaza, los gestos anteriores siguen siendo el respaldo.
window.addEventListener('pageshow', unlockWebAudio);

/* ---------- IA ---------- */
let M = JSON.parse(localStorage.getItem('granilert_model') || 'null') || Detector.prior(), lastFeat = null;
const riskConfirmation = { key: null, count: 0, lastAt: 0 };
const saveM = () => localStorage.setItem('granilert_model', JSON.stringify(M));
const NAT = isNative && Cap.Plugins ? Cap.Plugins.Granilert : null;
function pushNative() {
  if (!NAT || !monitoring || !S.bg || S.lastLat == null) return;
  NAT.start({ cfg: JSON.stringify({ lat: S.lastLat, lon: S.lastLon, minutes: S.minutes, threshold: S.threshold, pollSec: S.pollSec, sound: S.sound, voice: S.voice, volume: S.volume, vibrate: S.vibrate, quiet: S.quiet, quietFrom: S.quietFrom, quietTo: S.quietTo, cooldown: S.cooldown, flash: !!S.flash, w: M.w, b: M.b }) }).catch(() => {});
}
function webDeviceId() {
  let id = localStorage.getItem('granilert_device_id');
  if (!id) { id = 'web-' + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)); localStorage.setItem('granilert_device_id', id); }
  return id;
}
function publishWebHail(best) {
  if (NAT || S.lastLat == null || S.lastLon == null) return;
  const etaSec = Math.round((Number(best && best.p && best.p.t) - Date.now()) / 1000);
  if (!Number.isFinite(etaSec)) return;
  fetch('/api/hail-alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: S.lastLat, lon: S.lastLon, score: Number(best.s), etaSec, deviceId: webDeviceId(), weatherCode: best.p.code }) }).catch(() => {});
}
function showModel() {}
function learn(y) {
  if (!lastFeat) return toast('Activá la vigilancia primero para poder reportar');
  if (!S.learn) return toast('El aprendizaje está desactivado en Ajustes');
  Detector.update(M, lastFeat, y); Detector.resetConfirmation(riskConfirmation); saveM(); showModel(); pushNative();
  toast('Gracias. Modelo ajustado (' + M.n + ' reporte' + (M.n === 1 ? '' : 's') + ')');
}
async function check() {
  if (checking) return; checking = true;
  try {
    const { lat, lon } = await getLocation(); S.lastLat = lat; S.lastLon = lon; save();
    const r = await Detector.fetchPoints(lat, lon), a = Detector.analyze(r, Date.now(), S.minutes, M), best = a.best;
    lastFeat = best.x; renderTimeline(a.list);
    $('lastCheck').textContent = 'Act. ' + new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    renderStatus(best, a.ai);
    if (!alertIsTest && !NAT) {
      const now = Date.now();
      if (activeKey) {
        if (Detector.shouldCloseAlert(activeAlertSource, best.s, S.threshold, best.p.t, etaTarget, now)) {
          const activeTargetAt = activeAlertSource === 'remote' ? etaTarget : best.p.t;
          if (activeTargetAt <= now) expiredKey = activeKey;
          Detector.resetConfirmation(riskConfirmation); closeAlert();
        }
      } else if (Detector.confirmAlert(riskConfirmation, best.s, S.threshold, best.p.t, now, S.pollSec)) {
        publishWebHail(best);
        triggerAlert(best, best.p.t - now);
      }
    }
    pushNative(); offline = false; setChip();
  } catch (e) {
    offline = e.message !== 'coords'; setChip();
    $('stSub').textContent = e.message === 'coords' ? 'Coordenadas inválidas. Revisá la ubicación en Ajustes.' : (navigator.onLine === false ? 'Sin conexión a internet. Reintentando…' : 'El servicio meteorológico no responde. Reintentando…');
    console.error(e);
  } finally { checking = false; }
}

/* ---------- UI ---------- */
function renderStatus(b, ai) {
  const st = $('status'), pct = b.s;
  st.className = pct >= S.threshold ? 'bad' : pct >= S.threshold * 0.6 ? 'warn' : 'ok';
  $('stIcon').textContent = pct + '%';
  $('statusBadge').textContent = st.className === 'bad' ? 'ALERTA' : st.className === 'warn' ? 'VIGILANCIA' : 'ESTABLE';
  $('scoreBarFill').style.width = Math.max(2, pct) + '%';
  $('stTitle').textContent = st.className === 'bad' ? '¡Granizo inminente!' : st.className === 'warn' ? 'Vigilancia' : 'Sin granizo';
  $('stSub').textContent = st.className === 'ok' ? 'Sin riesgo en los próximos ' + S.minutes + ' min' : (b.why[0] || 'Condiciones inestables');
  st.style.setProperty('--p', pct);
  $('scoreTxt').textContent = 'IA: ' + (ai ? ai.confidence : pct) + '% confianza · alerta desde ' + S.threshold + '%';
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
function setNativeAlertBrightness(on) {
  if (!NAT || !NAT.setAlertBrightness) return;
  try { const p = NAT.setAlertBrightness({ enabled: !!on }); if (p && p.catch) p.catch(() => {}); } catch (e) {}
}
let alertMap = null, alertZone = null, alertPoint = null, alertRadar = null, alertModelLayers = [], alertMapToken = 0;
async function renderModelOverlay(lat, lon, token) {
  if (!alertMap || token !== alertMapToken) return;
  alertModelLayers.forEach(layer => alertMap.removeLayer(layer)); alertModelLayers = [];
  const step = .14, coords = [];
  for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) coords.push([lat + y * step, lon + x * step]);
  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + coords.map(c => c[0].toFixed(3)).join(',') + '&longitude=' + coords.map(c => c[1].toFixed(3)).join(',') + '&current=precipitation,weather_code&timezone=GMT';
    const response = await fetch(url, { cache: 'no-store' }), data = await response.json(), rows = Array.isArray(data) ? data : [data];
    if (token !== alertMapToken) return;
    rows.forEach((row, i) => {
      const current = row.current || {}, rain = Number(current.precipitation) || 0, code = Number(current.weather_code) || 0;
      if (rain < .05 && code < 95) return;
      const color = code >= 95 ? '#ef233c' : rain >= 2 ? '#ff8c00' : rain >= .5 ? '#ffd166' : '#5bc0eb';
      const layer = L.circle(coords[i], { radius: 9000, color, fillColor: color, fillOpacity: .28, weight: 1.5 }).addTo(alertMap)
        .bindPopup('<b>Modelo Open-Meteo</b><br>Precipitación estimada: ' + rain.toFixed(1) + ' mm<br>Código meteorológico: ' + code);
      alertModelLayers.push(layer);
    });
  } catch (e) { /* El mapa base sigue funcionando sin la capa de modelo. */ }
}
async function renderAlertMap(lat, lon, hasCoords) {
  const token = ++alertMapToken, box = $('alMap'), fallback = $('mapFallback');
  if (!window.L) { box.classList.add('hidden'); fallback.textContent = 'El mapa no está disponible sin conexión.'; fallback.classList.remove('hidden'); return; }
  box.classList.remove('hidden'); fallback.classList.add('hidden');
  if (!alertMap) {
    alertMap = L.map(box, { zoomControl: true, attributionControl: true }).setView([lat, lon], 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(alertMap);
  } else alertMap.setView([lat, lon], 11);
  if (alertZone) alertMap.removeLayer(alertZone);
  if (alertPoint) alertMap.removeLayer(alertPoint);
  if (alertRadar) { alertMap.removeLayer(alertRadar); alertRadar = null; }
  alertModelLayers.forEach(layer => alertMap.removeLayer(layer)); alertModelLayers = [];
  alertZone = L.circle([lat, lon], { radius: 25000, color: '#ff4152', weight: 2, fillColor: '#ff4152', fillOpacity: .1 }).addTo(alertMap);
  alertPoint = L.circleMarker([lat, lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#ed1c2e', fillOpacity: 1 }).addTo(alertMap).bindPopup(hasCoords ? 'Tu ubicación GPS · zona analizada' : 'Ubicación configurada · zona analizada');
  alertMap.invalidateSize();
  renderModelOverlay(lat, lon, token);
  try {
    const r = await fetch('https://api.rainviewer.com/public/weather-maps.json', { cache: 'no-store' });
    const data = await r.json(), frames = data && data.radar && data.radar.past;
    const frame = frames && frames[frames.length - 1];
    if (token !== alertMapToken || !frame || !data.host) return;
    alertRadar = L.tileLayer(data.host + frame.path + '/256/{z}/{x}/{y}/2/1_1.png', { opacity: .62, maxZoom: 7, attribution: 'Radar: <a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>' }).addTo(alertMap);
  } catch (e) { /* El mapa base y la zona siguen funcionando si el radar no responde. */ }
}
function updateAlertDetails(best) {
  const lat = Number(lastCoords && lastCoords.lat), lon = Number(lastCoords && lastCoords.lon);
  const fallbackLat = Number(S.lat), fallbackLon = Number(S.lon);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const mapLat = hasCoords ? lat : fallbackLat, mapLon = hasCoords ? lon : fallbackLon;
  $('detailRisk').textContent = Number.isFinite(Number(best.s)) ? Number(best.s) + '%' : '—';
  $('detailTime').textContent = new Date(best.p.t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  $('detailWhy').textContent = best.why.slice(0, 2).join(' · ') || 'Condiciones de granizo detectadas';
  if (!Number.isFinite(mapLat) || !Number.isFinite(mapLon)) {
    $('alMap').classList.add('hidden'); $('mapFallback').classList.remove('hidden'); $('mapLink').classList.add('hidden'); return;
  }
  renderAlertMap(mapLat, mapLon, hasCoords);
  $('mapLink').href = 'https://www.openstreetmap.org/?mlat=' + encodeURIComponent(mapLat) + '&mlon=' + encodeURIComponent(mapLon) + '#map=13/' + encodeURIComponent(mapLat) + '/' + encodeURIComponent(mapLon);
  $('mapCaption').textContent = hasCoords ? 'Punto rojo: tu ubicación GPS. Radar RainViewer cuando hay cobertura; círculos del modelo Open-Meteo cuando no la hay. No es una coordenada exacta de granizo.' : 'Punto rojo: ubicación configurada. Radar RainViewer cuando hay cobertura; círculos del modelo Open-Meteo cuando no la hay. No es una coordenada exacta de granizo.';
  $('mapLink').classList.remove('hidden');
}
function triggerAlert(best, etaMs, force, isTest, fromNotification, silent, criticalOverride, source = 'local') {
  const suppliedAt = Number(best && best.p && best.p.t), suppliedEta = Number(etaMs);
  const targetAt = Number.isFinite(suppliedAt) && suppliedAt > Date.now() - 30000 ? suppliedAt : Date.now() + Math.max(5000, Number.isFinite(suppliedEta) ? suppliedEta : 5000);
  best = Object.assign({}, best, { p: Object.assign({}, best.p, { t: targetAt }) });
  const key = String(targetAt);
  if (!force && !fromNotification && (Date.now() < dismissedUntil || activeKey || key === expiredKey || best.p.t <= Date.now())) {
    if (activeKey) updateEta(etaTarget);
    return;
  }
  activeKey = key; activeAlertSource = source === 'remote' ? 'remote' : 'local'; alertIsTest = !!isTest; alertMaxVolume = criticalOverride == null ? (!!isTest || suppliedEta <= 5 * 60 * 1000) : !!criticalOverride; muted = false; etaTarget = targetAt; etaSpan = Math.max(1000, suppliedEta > 0 ? suppliedEta : targetAt - Date.now());
  $('alert').classList.remove('hidden', 'detailsOpen');
  $('alert').classList.toggle('is-test', !!isTest);
  $('alert').classList.toggle('is-critical', !!alertMaxVolume);
  $('alert').classList.toggle('is-mild', !alertMaxVolume);
  $('alTag').textContent = isTest ? 'SIMULACRO' : 'ALERTA DE GRANIZO';
  const score = Number(best.s);
  $('alRisk').textContent = Number.isFinite(score) && score > 0 ? score + '%' : '—';
  $('alTime').textContent = new Date(best.p.t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  $('alPlace').textContent = S.name || 'Tu ubicación';
  $('alWhy').textContent = best.why.slice(0, 3).join(' · ') || 'Condiciones de granizo detectadas';
  updateEta(targetAt);
  try { updateAlertDetails(best); } catch (e) { console.warn('No se pudo cargar el detalle del mapa', e); }
  $('alertDetails').classList.add('hidden'); $('alMore').setAttribute('aria-expanded', 'false'); $('alMore span').textContent = 'Ver más información';
  setNativeAlertBrightness(alertMaxVolume && !silent);
  clearInterval(etaGuardTimer);
  etaGuardTimer = setInterval(() => {
    const el = $('alEta');
    if (!$('alert').classList.contains('hidden') && el && el.textContent.trim() === '--') {
      if (!(etaTarget > 0)) etaTarget = Date.now() + 5000;
      updateEta(etaTarget);
    }
  }, 250);
  startStrobe(alertIsTest && alertMaxVolume);
  armIdleMute();
  const shouldPlayAlertSound = isNative ? (!silent && (!inQuiet() || alertMaxVolume) && (force || !NAT || alertMaxVolume)) : (!inQuiet() || alertMaxVolume);
  if (shouldPlayAlertSound) startSound(alertMaxVolume, alertMaxVolume || alertIsTest ? 'alerta_inminente' : S.sound).catch(e => {
    console.warn('No se pudo iniciar el sonido de alerta', e);
    if (alertMaxVolume) toast(audioNeedsGesture ? 'El navegador bloqueó el audio: tocá 🔇 arriba para habilitarlo.' : 'No se pudo cargar el audio. Revisá la conexión y tocá 🔊 para probarlo.');
  });
  if (!silent && (alertMaxVolume || S.vibrate) && navigator.vibrate) {
    if (alertMaxVolume) {
      clearInterval(vibrationRepeatTimer); navigator.vibrate([700, 120]);
      vibrationRepeatTimer = setInterval(() => { if (!muted && activeKey) navigator.vibrate([700, 120]); }, 850);
    } else navigator.vibrate([600, 200, 600, 200, 600]);
  }
  if (S.notify && !(NAT && S.bg)) notify('¡GRANIZO en ~' + Math.max(1, Math.round((targetAt - Date.now()) / 60000)) + ' min!', $('alWhy').textContent);
}
document.getElementById('alert').addEventListener('pointerdown', () => {
  if (!isNative && activeKey && !muted && !ringing) startSound(alertMaxVolume, alertMaxVolume ? 'alerta_inminente' : S.sound).catch(() => {});
}, { passive: true });
document.addEventListener('click', e => {
  if (e.target.closest('#alMore')) {
    const details = $('alertDetails'), open = details.classList.toggle('hidden') === false;
    $('alert').classList.toggle('detailsOpen', open);
    if (open && alertMap) setTimeout(() => alertMap.invalidateSize(), 80);
    $('alMore').setAttribute('aria-expanded', String(open)); $('alMore span').textContent = open ? 'Ocultar información' : 'Ver más información';
  }
  if (e.target.closest('#detailsBack')) {
    $('alertDetails').classList.add('hidden'); $('alert').classList.remove('detailsOpen');
    $('alMore').setAttribute('aria-expanded', 'false'); $('alMore span').textContent = 'Ver más información';
  }
});
function updateEta(t) {
  clearInterval(etaTimer);
  const target = Number(t);
  if (!Number.isFinite(target) || !$('alEta')) return;
  const tick = () => {
    const ms = target - Date.now();
    if (ms <= 0) {
      $('alEta').textContent = 'AHORA';
      $('alert').style.setProperty('--eta-ring', '0deg');
      setNativeAlertBrightness(false);
      return;
    }
    $('alEta').textContent = Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    $('alert').style.setProperty('--eta-ring', Math.max(0, Math.min(360, ms / Math.max(1000, etaSpan) * 360)) + 'deg');
  };
  tick(); if (target > Date.now()) etaTimer = setInterval(tick, 1000);
}
async function requestBrowserFlashPermission() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Este navegador no permite usar el flash de cámara');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
  const track = stream.getVideoTracks()[0], caps = track && track.getCapabilities ? track.getCapabilities() : {};
  stream.getTracks().forEach(t => t.stop());
  if (!caps.torch) throw new Error('La cámara de este dispositivo no ofrece control de flash');
}
async function getBrowserTorchTrack() {
  if (!browserCamTrack || browserCamTrack.readyState !== 'live') {
    browserCamStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
    browserCamTrack = browserCamStream.getVideoTracks()[0];
    const caps = browserCamTrack && browserCamTrack.getCapabilities ? browserCamTrack.getCapabilities() : {};
    if (!caps.torch) { stopStrobe(); throw new Error('El dispositivo no ofrece flash de cámara'); }
  }
  return browserCamTrack;
}
async function browserTorch(on) {
  const track = await getBrowserTorchTrack();
  await track.applyConstraints({ advanced: [{ torch: !!on }] });
}
function stopStrobe() {
  clearInterval(strobeTimer); strobeTimer = null; strobeBusy = false; strobeState = false;
  if (browserCamTrack) { try { browserCamTrack.applyConstraints({ advanced: [{ torch: false }] }); } catch (e) {} }
  if (browserCamStream) browserCamStream.getTracks().forEach(t => t.stop());
  browserCamStream = null; browserCamTrack = null;
}
function startStrobe(force = false) {
  stopStrobe();
  if (!S.flash && !force) return;
  if (NAT) return; // Android HailService owns the LED while its alarm rings.
  strobeTimer = setInterval(async () => {
    if (strobeBusy) return;
    strobeBusy = true;
    try { strobeState = !strobeState; await browserTorch(strobeState); }
    catch (e) { stopStrobe(); toast(e.message || 'No se pudo activar el flash de cámara'); }
    finally { strobeBusy = false; }
  }, force ? 140 : 200);
}
function silenceAlert() {
  muted = true; stopSound(); stopStrobe(); clearInterval(vibrationRepeatTimer); vibrationRepeatTimer = null;
  if (NAT) { try { const p = NAT.mute(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
  if (navigator.vibrate) navigator.vibrate(0);
}
function armIdleMute() {
  clearTimeout(idleMuteTimer);
  if (NAT && NAT.touchAlert) NAT.touchAlert().catch(() => {});
  idleMuteTimer = setTimeout(silenceAlert, 30000);
}
function closeAlert() {
  const wasMuted = muted;
  $('alert').classList.add('hidden'); $('alert').classList.remove('detailsOpen'); $('alertDetails').classList.add('hidden'); stopSound(); clearInterval(etaTimer); clearInterval(etaGuardTimer); clearTimeout(idleMuteTimer); clearInterval(vibrationRepeatTimer); vibrationRepeatTimer = null;
  activeKey = null; activeAlertSource = 'local'; alertIsTest = false; alertMaxVolume = false; $('alert').classList.remove('is-test', 'is-critical', 'is-mild'); setNativeAlertBrightness(false); stopStrobe(); if (navigator.vibrate) navigator.vibrate(0);
  if (NAT) {
    try {
      if (NAT.dismissAlert) { const p = NAT.dismissAlert(); if (p && p.catch) p.catch(() => {}); }
      else if (!wasMuted) { const p = NAT.mute(); if (p && p.catch) p.catch(() => {}); }
    } catch (e) {}
  }
}
$('alClose').onclick = () => { dismissedUntil = Date.now() + S.cooldown * 60000; closeAlert(); };
['pointerdown', 'touchstart', 'keydown'].forEach(type => document.addEventListener(type, () => {
  if (!$('alert').classList.contains('hidden') && !muted && !alertMaxVolume) armIdleMute();
}, { passive: true }));
async function notify(title, body) {
  try {
    if (LN) {
      await LN.requestPermissions();
      await LN.schedule({ notifications: [{ id: Math.floor(Date.now() % 2147483647), title, body, schedule: { at: new Date(Date.now() + 300) } }] });
    } else if ('Notification' in window) {
      if (Notification.permission === 'default') await Notification.requestPermission();
      if (Notification.permission === 'granted') new Notification(title, { body, icon: 'icon.svg', requireInteraction: true, silent: false, renotify: true, tag: 'granilert-alert', vibrate: [700, 120, 700] });
    }
  } catch (e) { console.warn(e); }
}

/* ---------- Sonido (WAV + voz) ---------- */
const SOUNDS = ['alerta', 'sismica', 'sirena', 'pulso'];
if (!SOUNDS.includes(S.sound)) S.sound = 'alerta';
let ringing = false, token = 0, etaTarget = 0;
function ensureWebAudio(name = 'alerta_inminente', maxVolume = false) {
  if (isNative) return null;
  const wanted = new URL('sounds/' + name + '.wav', document.baseURI).href;
  if (!webSirenAudio) { webSirenAudio = new Audio(wanted); webSirenAudio.preload = 'auto'; webSirenAudio.playsInline = true; webSirenAudio.setAttribute('playsinline', ''); webSirenAudio.__src = wanted; }
  else if (webSirenAudio.__src !== wanted) { try { webSirenAudio.pause(); } catch (_) {} webSirenAudio.src = wanted; webSirenAudio.load(); webSirenAudio.__src = wanted; }
  webSirenAudio.loop = true; webSirenAudio.muted = false; webSirenAudio.volume = maxVolume ? 1 : S.volume / 100;
  return webSirenAudio;
}
function ensureWebVoiceAudio() {
  if (isNative || !('speechSynthesis' in window)) return null;
  if (!webVoiceAudio) { webVoiceAudio = new Audio(); webVoiceAudio.preload = 'auto'; webVoiceAudio.playsInline = true; }
  return webVoiceAudio;
}
function warmUpWebAudio(audio) {
  if (!audio) return Promise.resolve();
  return new Promise(resolve => {
    const oldMuted = audio.muted, oldVolume = audio.volume;
    try { audio.muted = true; audio.volume = 0; const p = audio.play(); Promise.resolve(p).then(() => { try { audio.pause(); audio.currentTime = 0; } catch (_) {} audio.muted = oldMuted; audio.volume = oldVolume; resolve(); }).catch(() => { audio.muted = oldMuted; audio.volume = oldVolume; resolve(); }); }
    catch (_) { audio.muted = oldMuted; audio.volume = oldVolume; resolve(); }
  });
}
function startWebVoice(maxVolume) {
  if (!S.voice || !('speechSynthesis' in window)) return;
  const say = () => { if (!ringing) return; const m = Math.max(0, Math.round((etaTarget - Date.now()) / 60000)); const u = new SpeechSynthesisUtterance(m <= 1 ? 'Granizo inminente. Busque refugio ahora.' : 'Alerta de granizo. Granizo en ' + m + ' minutos. Busque refugio.'); u.lang = 'es-AR'; u.volume = maxVolume ? 1 : S.volume / 100; speechSynthesis.cancel(); speechSynthesis.speak(u); };
  say(); clearInterval(webVoiceTimer); webVoiceTimer = setInterval(say, 5000);
}
function speakText(maxVolume) {
  return new Promise(res => {
    if (!S.voice || !('speechSynthesis' in window)) return res();
    const m = Math.max(0, Math.round((etaTarget - Date.now()) / 60000));
    const u = new SpeechSynthesisUtterance(m <= 1 ? 'Granizo inminente. Busque refugio ahora.' : 'Alerta de granizo. Granizo en ' + m + ' minutos. Busque refugio.');
    u.lang = 'es-AR'; u.volume = maxVolume ? 1 : S.volume / 100; u.onend = u.onerror = res;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  });
}
function ctx() {
  if (!isNative) throw new Error('AudioContext está reservado al reproductor Android');
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
  return audioCtx;
}
async function buf(name) {
  if (!legacyBufs[name]) {
    const response = await fetch('sounds/' + name + '.wav');
    if (!response.ok) throw new Error('No se pudo cargar el WAV');
    legacyBufs[name] = await ctx().decodeAudioData(await response.arrayBuffer());
  }
  return legacyBufs[name];
}
async function startNativeSound(maxVolume, soundName, my) {
  const audio = ctx();
  if (audio.state !== 'running') audioNeedsGesture = true;
  for (let tries = 0; audio.state !== 'running' && tries < 6; tries++) {
    try { await audio.resume(); } catch (error) { console.warn('El audio de Android requiere una interacción', error); }
    if (audio.state === 'running') break;
    await new Promise(r => setTimeout(r, 250));
    if (my !== token || !ringing) return;
  }
  if (my !== token || !ringing) return;
  if (audio.state !== 'running') { audioNeedsGesture = true; throw new Error('El navegador requiere una interacción para habilitar el audio'); }
  const buffer = await buf(soundName);
  if (my !== token || !ringing) return;
  audioNeedsGesture = false;
  do {
    if (!ringing || my !== token) break;
    await new Promise(resolve => {
      src = audio.createBufferSource(); src.buffer = buffer;
      const gain = audio.createGain(); gain.gain.value = maxVolume ? 1 : S.volume / 100;
      src.connect(gain); gain.connect(audio.destination); src.onended = resolve; src.start();
    });
    if (!ringing || my !== token) break;
    await speakText(maxVolume);
  } while (S.repeat && ringing && my === token);
}
function startSound(maxVolume = false, soundName = S.sound) {
  stopSound(); ringing = true; const my = token;
  const selectedSound = maxVolume ? 'alerta_inminente' : soundName;
  if (isNative) return startNativeSound(maxVolume, selectedSound, my);
  if (!webAudioEnabled && soundEngine) return soundEngine.start({
    sound: selectedSound, volume: maxVolume ? 1 : S.volume / 100,
    repeat: () => S.repeat && ringing && my === token, speak: () => speakText(maxVolume)
  }).catch(error => { if (my === token && ringing) { ringing = false; audioNeedsGesture = true; setAudioButton(false); } throw error; });
  const audio = ensureWebAudio(selectedSound, maxVolume);
  // La llamada queda deliberadamente síncrona, como en myrepository: cuando
  // viene de un toque de Activar sonido, el navegador la considera gesto.
  try { audio.currentTime = 0; const playback = audio.play(); webAudioEnabled = true; audioNeedsGesture = false; setAudioButton(true); startWebVoice(maxVolume); return Promise.resolve(playback).then(() => true).catch(error => { if (my === token && ringing) { ringing = false; webAudioEnabled = false; audioNeedsGesture = true; setAudioButton(false); } throw error; }); }
  catch (error) { if (my === token && ringing) { ringing = false; audioNeedsGesture = true; setAudioButton(false); } return Promise.reject(error); }
}
function stopSound() {
  ringing = false; token++;
  if (soundEngine) soundEngine.stop();
  clearInterval(webVoiceTimer); webVoiceTimer = null;
  try { if (webSirenAudio) { webSirenAudio.pause(); webSirenAudio.currentTime = 0; } } catch (_) {}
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

/* Android 14+ puede bloquear las alertas a pantalla completa hasta que el
   usuario concede este acceso especial en Ajustes del sistema. */
const FULL_SCREEN_PROMPT = 'granilert_full_screen_prompt_v1';
function renderFullScreenIntentStatus(allowed) {
  const row = $('fullScreenIntentRow'), hint = $('fullScreenIntentHint');
  if (!row || !hint) return;
  row.classList.toggle('hidden', !NAT || allowed);
  hint.classList.toggle('hidden', !NAT || allowed);
}
async function checkFullScreenIntent(openSettings) {
  if (!NAT || !NAT.fullScreenIntentStatus) return;
  try {
    const r = await NAT.fullScreenIntentStatus();
    const allowed = !r || r.allowed !== false;
    renderFullScreenIntentStatus(allowed);
    if (!allowed && openSettings && NAT.openFullScreenIntentSettings) {
      toast('Habilitá “Permitir pantalla completa” para no perder alertas con el teléfono bloqueado.');
      localStorage.setItem(FULL_SCREEN_PROMPT, '1');
      setTimeout(() => { try { const p = NAT.openFullScreenIntentSettings(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }, 500);
    }
  } catch (e) {}
}

function start() {
  monitoring = true; offline = false; setChip();
  if (NAT) {
    if (LN) LN.requestPermissions();
    checkFullScreenIntent(!localStorage.getItem(FULL_SCREEN_PROMPT));
    if (!localStorage.getItem('granilert_batt')) { localStorage.setItem('granilert_batt', '1'); NAT.ignoreBattery(); }
  }
  setWake(); check(); pendingAlert(); clearInterval(timer); timer = setInterval(check, S.pollSec * 1000);
}
/* Alerta que abrió la app desde la notificación (pantalla bloqueada o app cerrada) */
async function pendingAlert() {
  if (!NAT || !NAT.pendingAlert) return;
  try {
    const r = await NAT.pendingAlert();
    if (r && r.eta) {
      const critical = r.critical !== undefined ? !!r.critical : !!r.test;
      etaTarget = r.eta;
      triggerAlert({ p: { t: r.eta }, s: Number(r.pct) || 0, why: [r.test ? 'Prueba remota de alerta' : 'Riesgo ' + (r.pct || '') + '% en tu zona'] }, Math.max(0, r.eta - Date.now()), false, !!r.test, true, !critical, critical);
    }
  } catch (e) {}
}
window.addEventListener('granilert-alert', pendingAlert);
/* Alertas de prueba publicadas por el servidor, visibles entre dispositivos conectados. */
let remoteTestCursor = null, remoteTestBusy = false;
async function pollRemoteTests() {
  if (isNative || remoteTestBusy || !navigator.onLine) return;
  remoteTestBusy = true;
  try {
    const since = remoteTestCursor === null ? 'latest' : encodeURIComponent(remoteTestCursor);
    const r = await fetch('/api/test-alert?since=' + since, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    remoteTestCursor = data.cursor;
    for (const event of (data.events || [])) {
      const target = Number(event.at) || (Date.now() + Math.max(0, Number(event.minutes) || 0) * 60000);
      etaTarget = target;
      const mild = event.level === 'mild';
      if (mild) { notify('Simulacro leve de granizo', 'Prueba enviada desde otro dispositivo; no activa la alarma crítica.'); continue; }
      triggerAlert({ p: { t: target }, s: Number(event.score) || 100, why: ['Prueba de alerta enviada desde otro dispositivo'] }, Math.max(0, target - Date.now()), true, true, false, false, true);
    }
  } catch (e) { /* La vigilancia meteorológica continúa si el canal de prueba no está disponible. */ }
  finally { remoteTestBusy = false; }
}
if (!isNative) { pollRemoteTests(); setInterval(pollRemoteTests, 4000); }
let remoteHailBusy = false, seenHailIds = new Set();
try { JSON.parse(localStorage.getItem('granilert_hail_seen') || '[]').forEach(id => seenHailIds.add(String(id))); } catch (e) {}
async function pollRemoteHail() {
  if (isNative || !monitoring || remoteHailBusy || !navigator.onLine || S.lastLat == null || S.lastLon == null || !Number.isFinite(Number(S.lastLat)) || !Number.isFinite(Number(S.lastLon))) return;
  remoteHailBusy = true;
  try {
    const q = new URLSearchParams({ lat: S.lastLat, lon: S.lastLon, device: webDeviceId(), since: '0' });
    const r = await fetch('/api/hail-alerts?' + q.toString(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    for (const event of data.events || []) {
      const id = String(event.id || '');
      if (!id || seenHailIds.has(id)) continue;
      seenHailIds.add(id);
      const etaMs = Math.max(0, Number(event.at) - Date.now());
      if (event.stage === 'mild' || event.level === 'leve') {
        notify('Aviso leve de granizo', 'Posible granizo leve en aproximadamente ' + Math.max(1, Math.ceil(etaMs / 60000)) + ' min.');
        continue;
      }
      const score = Number(event.score) || 100;
      triggerAlert({ p: { t: Number(event.at) }, s: score, why: ['Alerta crítica de granizo para tu zona'] }, etaMs, false, false, false, false, true, 'remote');
    }
    if (seenHailIds.size > 120) seenHailIds = new Set(Array.from(seenHailIds).slice(-80));
    localStorage.setItem('granilert_hail_seen', JSON.stringify(Array.from(seenHailIds)));
  } catch (e) { /* La recepción zonal es adicional; la vigilancia meteorológica local continúa. */ }
  finally { remoteHailBusy = false; }
}
if (!isNative) { pollRemoteHail(); setInterval(pollRemoteHail, 10000); }
function unlockCriticalAudio() {
  if (activeKey && !muted && audioNeedsGesture) {
    startSound(alertMaxVolume, alertMaxVolume ? 'alerta_inminente' : S.sound).catch(e => console.warn('No se pudo reanudar el audio de la alerta', e));
  }
}
['pointerdown', 'pointerup', 'touchend', 'click'].forEach(type => document.addEventListener(type, unlockCriticalAudio, { passive: true }));
document.addEventListener('keydown', unlockCriticalAudio);
if ($('btnAudioUnlock')) $('btnAudioUnlock').onclick = async () => {
  if (activeKey) {
    if (alertMaxVolume && audioNeedsGesture) unlockCriticalAudio();
    toast(audioNeedsGesture ? 'Tocá nuevamente para reintentar el sonido crítico.' : 'Hay una alerta activa; el sonido crítico está habilitado.');
    return;
  }
  try {
    const audio = ensureWebAudio('alerta_inminente', true);
    audio.loop = false; audio.muted = false; audio.volume = 1; audio.currentTime = 0;
    // Play directo y síncrono: patrón usado por myrepository para Chrome/iOS.
    const playback = audio.play();
    webAudioEnabled = true; audioNeedsGesture = false; setAudioButton(true);
    Promise.resolve(playback).catch(() => {});
    setTimeout(() => { try { audio.pause(); audio.currentTime = 0; } catch (_) {} }, 1800);
    toast('Prueba del sonido crítico iniciada en este navegador.');
  } catch (e) {
    audioNeedsGesture = true; setAudioButton(false);
    toast('El navegador bloqueó el audio. Tocá otra vez y revisá el volumen del dispositivo.');
  }
};
/* ---------- Ajustes ---------- */
const bind = (id, key, fmt) => {
  const el = $(id), v = $(id + 'V');
  const apply = () => { if (v) v.textContent = fmt ? fmt(el.value) : el.value; if (el.type === 'range') el.style.setProperty('--v', (el.value - el.min) / (el.max - el.min) * 100 + '%'); };
  if (el.type === 'checkbox') el.checked = !!S[key]; else el.value = S[key];
  apply();
  const changed = () => {
    S[key] = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? +el.value : el.value;
    apply(); save(); onChange(key);
  };
  if (el.type === 'checkbox') el.onchange = changed;
  else el.oninput = el.onchange = changed;
};
function onChange(key) {
  if (['volume', 'sound', 'voice', 'repeat', 'vibrate'].includes(key)) pushNative();
  if (['useGps', 'lat', 'lon', 'minutes', 'threshold'].includes(key)) Detector.resetConfirmation(riskConfirmation);
  if (key === 'pollSec' && monitoring) { clearInterval(timer); timer = setInterval(check, S.pollSec * 1000); }
  if (key === 'wake') setWake();
  if (key === 'flash') {
    if (!S.flash) { stopStrobe(); if (NAT && NAT.flashOff) NAT.flashOff().catch(() => {}); pushNative(); }
    else if (NAT && NAT.requestFlashPermission) {
      NAT.requestFlashPermission().then(() => NAT.checkFlash()).then(r => { if (!r || !r.available) throw new Error('Este dispositivo no tiene flash LED disponible'); pushNative(); toast('Flash de cámara habilitado para las alertas'); }).catch(e => { S.flash = false; save(); $('flash').checked = false; toast(e.message || 'No se concedió el permiso de cámara'); });
    } else {
      requestBrowserFlashPermission().then(() => toast('Flash disponible para las alertas')).catch(e => { S.flash = false; save(); $('flash').checked = false; toast(e.message); });
    }
  }
  if (['useGps', 'lat', 'lon', 'name'].includes(key)) { lastCoords = null; showLoc(); if (monitoring) check(); }
  if (key === 'quiet') $('quietRow').style.display = S.quiet ? '' : 'none';
  if (key === 'minutes' || key === 'threshold') { if (monitoring) check(); }
}
function showLoc() { $('locName').textContent = +S.useGps ? 'Mi ubicación' : S.name; $('manualLoc').style.display = +S.useGps ? 'none' : ''; }
function initSettings() {
  bind('sound', 'sound'); bind('volume', 'volume'); bind('flash', 'flash');
  $('useGps').checked = !!+S.useGps;
  $('useGps').onchange = () => { S.useGps = $('useGps').checked ? 1 : 0; save(); onChange('useGps'); };
  const sens = () => document.querySelectorAll('#sens button').forEach(b => b.classList.toggle('on', +b.dataset.th === +S.threshold));
  document.querySelectorAll('#sens button').forEach(b => b.onclick = () => { S.threshold = +b.dataset.th; save(); sens(); onChange('threshold'); });
  sens(); showLoc();
}
$('btnSettings').onclick = () => $('settings').classList.remove('hidden');
$('btnClose').onclick = () => $('settings').classList.add('hidden');
$('sound').addEventListener('change', () => {
  if (isNative) {
    startSound(false, S.sound).catch(() => toast('No se pudo previsualizar el sonido.'));
    setTimeout(stopSound, 1800);
    return;
  }
  soundEngine.sample(S.sound, S.volume / 100, 1800).then(() => setAudioButton(true)).catch(() => {
    audioNeedsGesture = true; setAudioButton(false); toast('El navegador bloqueó la previsualización del sonido.');
  });
});

initSettings();
if (NAT) {
  $('btnFullScreenIntent').onclick = () => checkFullScreenIntent(true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkFullScreenIntent(false); });
  checkFullScreenIntent(false);
}
if ('serviceWorker' in navigator && !isNative) navigator.serviceWorker.register('sw.js').catch(() => {});

function pushKeyBytes(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const raw = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function setupWebPush() {
  const button = $('btnPush'), status = $('pushStatus');
  if (!button || isNative) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    status.textContent = 'Este navegador no admite alertas push.'; button.disabled = true; return;
  }
  const markReady = () => { button.textContent = '🔔 Alertas del sistema activadas'; button.disabled = true; status.textContent = 'El celular podrá avisar aunque la página esté cerrada.'; };
  try {
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    if (Notification.permission === 'granted' && existing) { markReady(); return; }
  } catch (_) {}
  button.onclick = async () => {
    button.disabled = true; status.textContent = 'Solicitando permiso de notificaciones…';
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Permiso de notificaciones denegado');
      const registration = await navigator.serviceWorker.ready;
      const keyResponse = await fetch('/api/vapid-public-key', { cache: 'no-store' });
      if (!keyResponse.ok) throw new Error('El servidor no tiene Web Push disponible');
      const { publicKey } = await keyResponse.json();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKeyBytes(publicKey) });
      const payload = subscription.toJSON ? subscription.toJSON() : JSON.parse(JSON.stringify(subscription));
      const r = await fetch('/api/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: payload, lat: S.lastLat ?? S.lat, lon: S.lastLon ?? S.lon, deviceId: webDeviceId() }) });
      if (!r.ok) throw new Error('No se pudo registrar el dispositivo');
      markReady();
    } catch (e) { button.disabled = false; status.textContent = e.message || 'No se pudieron activar las alertas push.'; }
  };
  // Si el usuario ya concedió notificaciones desde los permisos del sitio,
  // no debe tener que repetir el botón: todavía hay que crear la suscripción.
  if (Notification.permission === 'granted') button.onclick();
}
setupWebPush();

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
        box.textContent = ''; $('citySearch').value = ''; onChange('lat'); showLoc(); toast('Ubicación: ' + S.name);
      };
      box.appendChild(b);
    });
  } catch (e) { box.textContent = 'No se pudo buscar. Revisá la conexión.'; }
}
$('btnCity').onclick = searchCity;
$('citySearch').onkeydown = e => { if (e.key === 'Enter') searchCity(); };

/* ---------- Extras ---------- */
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('settings').classList.add('hidden'); });
window.addEventListener('online', () => { if (monitoring) check(); });
setChip();
// Siempre activa: arranca sola al abrir; el primer toque desbloquea audio y notificaciones web
start();
unlockWebAudio();
if (isNative) { try { buf('alerta_inminente').catch(() => {}); } catch (_) {} }
document.addEventListener('pointerdown', () => { if (!LN && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission(); }, { once: true });
