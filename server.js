const express = require('express');
const path = require('path');
const app = express();
app.disable('x-powered-by');
app.use((_, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
// Sonidos pesados y estáticos: cache de 7 días. El resto siempre fresco.
app.use('/sounds', express.static(path.join(__dirname, 'public', 'sounds'), { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
app.get('/health', (_, res) => res.json({ ok: true }));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Granilert en puerto ' + PORT));
