/* Granilert AI: regresión logística sobre predictores convectivos + aprendizaje online */
(function (r, f) { typeof module === 'object' && module.exports ? module.exports = f() : r.Detector = f(); })(typeof self !== 'undefined' ? self : this, function () {
  const K = (x, a, b) => Math.max(a, Math.min(b, x)), N = (v, d) => (v == null || isNaN(v) ? d : v);
  // pesos previos (criterio experto, NO entrenados con datos observados de granizo)
  const PRIOR = { b: -5.2, w: [1.3, .5, .4, .6, .4, -.4, .8, 2.6, .4, .3] };
  const prior = () => ({ b: PRIOR.b, w: PRIOR.w.slice(), n: 0 });
  // [cape, inestab., lapse 850-500, shear 850-500, nivel 0°C, CIN, tormenta, granizo modelo, lluvia, ráfaga]
  function feat(p) {
    const lapse = (N(p.t850, NaN) - N(p.t500, NaN)) / 4.0, sh = Math.abs(N(p.v500, NaN) - N(p.v850, NaN));
    return [K(N(p.cape, 0) / 1500, 0, 4), K(-N(p.li, 0) / 4, -1, 4), isNaN(lapse) ? 0 : K((lapse - 6) / 1.5, -1, 3),
      isNaN(sh) ? .8 : K(sh / 10, 0, 4), -K(Math.abs(N(p.fl, 3300) - 3300) / 1500, 0, 3), K(N(p.cin, 0) / 100, 0, 3),
      p.code >= 95 ? 1 : 0, p.code === 96 || p.code === 99 ? 1 : 0, K(N(p.precip, 0) / 3, 0, 3), K((N(p.gust, 0) - 8) / 8, 0, 3)];
  }
  const predict = (M, x) => 1 / (1 + Math.exp(-(M.b + x.reduce((s, v, i) => s + v * M.w[i], 0))));
  // Exige dos evaluaciones independientes del mismo slot de 15 min antes de alertar.
  // No modifica el score; solo evita disparos por un pico aislado del pronóstico.
  function confirmAlert(state, score, threshold, eventAt, now, pollSec) {
    if (score < threshold || !eventAt || eventAt <= now) { state.key = null; state.count = 0; state.lastAt = 0; return false; }
    const key = Math.floor(eventAt / 900000), elapsed = now - (state.lastAt || 0);
    const minGap = Math.max(30000, pollSec * 1000 * .75), maxGap = Math.max(180000, pollSec * 1000 * 3);
    if (state.key !== key || !state.lastAt || elapsed > maxGap) { state.key = key; state.count = 1; state.lastAt = now; return false; }
    if (elapsed < minGap) return false;
    state.count++; state.lastAt = now;
    return state.count >= 2;
  }
  function resetConfirmation(state) { state.key = null; state.count = 0; state.lastAt = 0; }
  function shouldCloseAlert(source, localScore, threshold, localPredictionAt, alertTargetAt, now) {
    if (source === 'remote') return !Number.isFinite(alertTargetAt) || alertTargetAt <= now;
    return localScore < threshold - 10 || localPredictionAt <= now;
  }
  function update(M, x, y, lr = .08, lam = .02) {
    const g = predict(M, x) - y;
    for (let i = 0; i < x.length; i++) M.w[i] -= lr * (g * x[i] + lam * (M.w[i] - PRIOR.w[i]));
    M.b -= lr * (g + lam * (M.b - PRIOR.b)); M.n = (M.n || 0) + 1; return M;
  }
  function contextScore(p) {
    const storm = p.code >= 95 ? 1 : 0, hail = p.code === 96 || p.code === 99 ? 1 : 0;
    const instability = K((N(p.cape, 0) - 900) / 1800, 0, 1) * .55 + K((-N(p.li, 0) - 2) / 6, 0, 1) * .45;
    const precip = K(N(p.precip, 0) / 4, 0, 1), precipProb = K(N(p.precipProb, 0) / 100, 0, 1);
    const gust = K((N(p.gust, 0) - 10) / 14, 0, 1), moisture = K((N(p.humidity, 50) - 60) / 35, 0, 1);
    return K(100 * (.25 * storm + .22 * hail + .20 * instability + .13 * precip + .10 * precipProb + .06 * gust + .04 * moisture), 0, 100);
  }
  function intelligentScore(M, p, nearby) {
    const base = 100 * predict(M, feat(p)), context = contextScore(p), agreement = 1 - Math.abs(base - context) / 100;
    const persistent = nearby && nearby.filter(x => x.p.code >= 95 || contextScore(x.p) >= 45).length >= 2 ? 8 : 0;
    const isolatedPenalty = nearby && nearby.length >= 3 && nearby.filter(x => contextScore(x.p) >= 35).length === 1 ? 7 : 0;
    return Math.round(K(base * (.56 + agreement * .12) + context * (.32 - agreement * .12) + persistent - isolatedPenalty, 0, 100));
  }
  function why(p, list) {
    const w = [];
    if (p.code === 99 || p.code === 96) w.push('Tormenta con granizo (modelo)'); else if (p.code >= 95) w.push('Tormenta eléctrica');
    if (p.cape >= 1500) w.push('CAPE ' + Math.round(p.cape));
    if (p.li != null && p.li <= -4) w.push('Atmósfera muy inestable');
    if (p.gust >= 18) w.push('Ráfagas ' + Math.round(p.gust * 3.6) + ' km/h');
    if (p.precip >= 2 || p.precipProb >= 70) w.push(p.precip >= 2 ? 'Lluvia intensa' : 'Alta probabilidad de precipitación');
    if (p.humidity >= 85) w.push('Humedad elevada');
    if (list && list.length >= 2 && list.filter(x => x.p.code >= 95).length >= 2) w.push('Señal persistente en varios tramos');
    return w;
  }
  const ft = u => { const c = new AbortController(), t = setTimeout(() => c.abort(), 15000); return fetch(u, { signal: c.signal }).finally(() => clearTimeout(t)); };
  async function fetchPoints(lat, lon) {
    const base = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&timezone=GMT&forecast_days=2&past_minutely_15=2&wind_speed_unit=ms';
    const mi = 'weather_code,cape,lifted_index,precipitation,wind_gusts_10m';
    let r = null;
    try { r = await ft(base + '&minutely_15=' + mi + '&hourly=freezing_level_height,convective_inhibition,temperature_850hPa,temperature_500hPa,wind_speed_850hPa,wind_speed_500hPa'); } catch (_) {}
    if (!r || !r.ok) {
      try { r = await ft('/api/weather?lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lon)); } catch (_) { r = null; }
    }
    if (!r || !r.ok) throw new Error('API ' + (r ? r.status : 'sin respuesta'));
    const d = await r.json(), m = d.minutely_15, h = d.hourly, H = {};
    h.time.forEach((t, i) => H[t.slice(0, 13)] = i);
    const g = (k, i) => (h[k] && i != null ? h[k][i] : null);
    return m.time.map((t, i) => { const j = H[t.slice(0, 13)]; return {
      t: Date.parse(t + ':00Z'), code: m.weather_code[i] ?? 0, cape: m.cape[i], li: m.lifted_index ? m.lifted_index[i] : null,
      precip: m.precipitation[i], gust: m.wind_gusts_10m[i], precipProb: g('precipitation_probability', j), humidity: g('relative_humidity_2m', j), temperature: g('temperature_2m', j), fl: g('freezing_level_height', j), cin: g('convective_inhibition', j),
      t850: g('temperature_850hPa', j), t500: g('temperature_500hPa', j), v850: g('wind_speed_850hPa', j), v500: g('wind_speed_500hPa', j) }; });
  }
  function analyze(pts, now, minutes, M) {
    const raw = pts.filter(p => p.t + 9e5 > now).slice(0, 4).map(p => ({ p, x: feat(p) }));
    const list = raw.map(item => ({ ...item, s: intelligentScore(M, item.p, raw), why: why(item.p, raw) }));
    const win = list.filter(e => e.p.t <= now + minutes * 6e4);
    const best = win.reduce((a, b) => (!a || b.s > a.s ? b : a), null) || { s: 0, why: [], p: { t: now }, x: list[0] ? list[0].x : null };
    const persistent = list.filter(x => x.s >= 50).length;
    return { list, best, ai: { confidence: Math.round(K(best.s * .72 + persistent * 7, 0, 100)), persistent, context: contextScore(best.p) } };
  }
  return { prior, feat, predict, contextScore, intelligentScore, update, fetchPoints, analyze, confirmAlert, resetConfirmation, shouldCloseAlert };
});
