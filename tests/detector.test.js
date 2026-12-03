const assert = require('node:assert/strict');
const Detector = require('../public/detector.js');
const { app, decideHailStage, distanceKm } = require('../server.js');

function fresh() { return { key: null, count: 0, lastAt: 0 }; }
const threshold = 50;
const pollSec = 60;
const base = 1_800_000_000_000;

// Una muestra sobre umbral no basta; una segunda lectura separada del mismo slot sí.
{
  const state = fresh();
  const eventAt = base + 600_000;
  assert.equal(Detector.confirmAlert(state, 70, threshold, eventAt, base, pollSec), false);
  assert.equal(Detector.confirmAlert(state, 70, threshold, eventAt, base + 5_000, pollSec), false);
  assert.equal(state.count, 1, 'una lectura duplicada no suma una muestra');
  assert.equal(Detector.confirmAlert(state, 70, threshold, eventAt, base + 60_000, pollSec), true);
}

// Un score bajo, un cambio de tramo, un hueco largo o un pronóstico vencido reinician la racha.
{
  const state = fresh();
  const eventAt = base + 600_000;
  Detector.confirmAlert(state, 70, threshold, eventAt, base, pollSec);
  assert.equal(Detector.confirmAlert(state, 40, threshold, eventAt, base + 60_000, pollSec), false);
  assert.equal(state.count, 0);

  Detector.confirmAlert(state, 70, threshold, eventAt, base, pollSec);
  assert.equal(Detector.confirmAlert(state, 70, threshold, eventAt + 900_000, base + 60_000, pollSec), false);
  assert.equal(state.count, 1);

  Detector.resetConfirmation(state);
  Detector.confirmAlert(state, 70, threshold, eventAt, base, pollSec);
  assert.equal(Detector.confirmAlert(state, 70, threshold, eventAt, base + 240_000, pollSec), false);
  assert.equal(state.count, 1, 'un hueco largo inicia una nueva racha');

  assert.equal(Detector.confirmAlert(state, 70, threshold, base + 60_000, base + 90_000, pollSec), false);
  assert.equal(state.count, 0, 'un evento vencido no confirma');
}

console.log('OK: pruebas sintéticas de confirmación temporal del detector');

// Un pronóstico local bajo no debe cancelar una alerta zonal remota antes de su ETA del servidor.
{
  const nowTest = base;
  assert.equal(Detector.shouldCloseAlert('remote', 0, 50, nowTest, nowTest + 60_000, nowTest), false,
    'la evaluación meteorológica local no silencia una alerta remota vigente');
  assert.equal(Detector.shouldCloseAlert('remote', 100, 50, nowTest + 60_000, nowTest, nowTest), true,
    'una alerta remota se cierra al llegar su ETA');
  assert.equal(Detector.shouldCloseAlert('local', 39, 50, nowTest + 60_000, nowTest + 60_000, nowTest), true,
    'una alerta local se cierra cuando el riesgo cae bajo el umbral');
  assert.equal(Detector.shouldCloseAlert('local', 70, 50, nowTest, nowTest + 60_000, nowTest), true,
    'una alerta local se cierra al vencer su propia predicción');
  assert.equal(Detector.shouldCloseAlert('local', 70, 50, nowTest + 60_000, nowTest + 60_000, nowTest), false,
    'una alerta local vigente con riesgo alto permanece activa');
}
console.log('OK: ciclo de vida de alertas locales y zonales');

// El motor contextual debe distinguir una tormenta convectiva persistente de una señal seca aislada.
{
  const model = Detector.prior();
  const calm = { t: base + 600000, code: 2, cape: 150, li: 2, precip: 0, precipProb: 10, gust: 5, humidity: 45, t850: 285, t500: 250, v850: 4, v500: 8, fl: 3300, cin: 30 };
  const storm = { ...calm, code: 99, cape: 2200, li: -6, precip: 4, precipProb: 90, gust: 22, humidity: 92 };
  assert.ok(Detector.contextScore(storm) > Detector.contextScore(calm), 'el contexto convectivo aumenta el riesgo');
  assert.ok(Detector.intelligentScore(model, storm, [{ p: storm }, { p: storm }]) > Detector.intelligentScore(model, calm, [{ p: calm }, { p: calm }]), 'la decisión combina contexto y modelo base');
}
console.log('OK: motor contextual de precisión');

// El servidor centraliza niveles y vencimiento: leve 5–10 min, crítico hasta 5 min.
assert.deepEqual(decideHailStage(55, 600), { stage: 'mild', level: 'leve' });
assert.deepEqual(decideHailStage(64, 301), { stage: 'mild', level: 'leve' });
assert.deepEqual(decideHailStage(55, 300), { stage: 'critical', level: 'leve' });
assert.deepEqual(decideHailStage(70, 299), { stage: 'critical', level: 'moderado' });
assert.deepEqual(decideHailStage(95, 10), { stage: 'critical', level: 'fuerte' });
assert.equal(decideHailStage(55, 601), null, 'fuera de la ventana de preaviso');
assert.equal(decideHailStage(55, 0), null, 'no publicar cuando la ETA venció');
assert.equal(decideHailStage(49, 120), null, 'descartar score bajo');
const km = distanceKm(-34.6037, -58.3816, -34.6037, -58.3816);
assert.ok(km < 0.001, 'distancia cero para coordenadas iguales');
assert.ok(distanceKm(-34.6037, -58.3816, -34.6037, -58.0816) > 25, 'distancia supera radio predeterminado');
console.log('OK: niveles, ETA, distancias y política geográfica de alertas');

(async () => {
  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    const send = (deviceId, etaSec, score = 60) => fetch(baseUrl + '/api/hail-alerts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: -34.6037, lon: -58.3816, score, etaSec, deviceId })
    });
    const first = await send('test-zone-a', 480);
    assert.equal(first.status, 201);
    const firstData = await first.json();
    assert.equal(firstData.event.stage, 'mild');
    const duplicate = await send('test-zone-b', 450, 62);
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true, 'combinar candidatos del mismo frente');
    const critical = await send('test-zone-c', 300, 72);
    assert.equal((await critical.json()).event.stage, 'critical');
    const nearby = await fetch(baseUrl + '/api/hail-alerts?lat=-34.6037&lon=-58.3816&device=receiver&since=0');
    const nearbyData = await nearby.json();
    assert.equal(nearbyData.events.length, 2, 'recibe los dos niveles por estar dentro del radio');
    const repeat = await fetch(baseUrl + '/api/hail-alerts?lat=-34.6037&lon=-58.3816&device=receiver&since=' + nearbyData.cursor);
    assert.deepEqual((await repeat.json()).events.map(event => event.id), nearbyData.events.map(event => event.id),
      'un teléfono que sigue en la zona obtiene los mismos IDs activos para deduplicar persistentemente');
    const distant = await fetch(baseUrl + '/api/hail-alerts?lat=-34.6037&lon=-58.0816&device=receiver&since=0');
    assert.equal((await distant.json()).events.length, 0, 'no recibe eventos fuera del radio');
    const expired = await send('test-zone-expired', 0, 99);
    assert.equal((await expired.json()).published, false, 'ETA vencida no activa alerta');
    console.log('OK: API de publicación, deduplicación y geocerca');

    const testCursorResponse = await fetch(baseUrl + '/api/test-alert?since=latest');
    const testCursor = (await testCursorResponse.json()).cursor;
    const testPost = await fetch(baseUrl + '/api/test-alert', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minutes: 0, level: 'critical' }) });
    assert.equal(testPost.status, 201, 'el simulacro crítico se publica');
    const tests = await fetch(baseUrl + '/api/test-alert?since=' + testCursor);
    const testData = await tests.json();
    assert.equal(testData.events.length, 1, 'el simulacro remoto se difunde a los dispositivos que sondean');
    assert.equal(testData.events[0].level, 'critical', 'el nivel crítico se conserva en la difusión');
    console.log('OK: difusión remota del simulacro crítico');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
})();
