const express = require('express');
const path = require('path');
const app = express();
app.disable('x-powered-by');
app.use((_, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
// Sonidos pesados y estáticos: cache de 7 días. El resto siempre fresco.
app.use('/sounds', express.static(path.join(__dirname, 'public', 'sounds'), { maxAge: '7d' }));
app.use(express.json({ limit: '2kb' }));
let testEventId = 0;
let testEvents = [];
let lastTestBroadcastAt = 0;
app.get('/api/test-alert', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sinceRaw = req.query.since;
  if (sinceRaw === 'latest' || sinceRaw == null) return res.json({ cursor: testEventId, events: [] });
  const since = Number(sinceRaw);
  if (!Number.isSafeInteger(since) || since < 0) return res.status(400).json({ error: 'cursor_invalido' });
  const now = Date.now();
  testEvents = testEvents.filter(event => event.createdAt > now - 20 * 60 * 1000);
  res.set('Cache-Control', 'no-store');
  res.json({ cursor: testEventId, events: testEvents.filter(event => event.id > since) });
});
app.post('/api/test-alert', (req, res) => {
  const now = Date.now();
  if (now - lastTestBroadcastAt < 5000) return res.status(429).json({ error: 'espera_unos_segundos' });
  const minutes = Number(req.body && req.body.minutes);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 30) return res.status(400).json({ error: 'minutos_invalidos' });
  lastTestBroadcastAt = now;
  const event = { id: ++testEventId, minutes, at: now + minutes * 60000, createdAt: now };
  testEvents.push(event);
  if (testEvents.length > 100) testEvents = testEvents.slice(-100);
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ ok: true, id: event.id, minutes: event.minutes, at: event.at });
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
app.get('/health', (_, res) => res.json({ ok: true }));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Granilert en puerto ' + PORT));
