const assert = require('node:assert/strict');
const Detector = require('../public/detector.js');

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
