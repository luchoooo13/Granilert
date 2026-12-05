const C = 'granilert-v11-push-audio';
const SHELL = ['/', '/index.html', '/style.css', '/app.js', '/detector.js', '/sound-engine.js', '/probar.html', '/manifest.json', '/icon.svg', '/sounds/alerta_inminente.wav'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});

self.addEventListener('push', event => {
  let data = { title: 'Granilert', body: 'Nueva alerta de granizo', critical: true };
  try { if (event.data) data = Object.assign(data, event.data.json()); } catch (_) {}
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body,
    icon: '/icon.svg',
    badge: '/icon.svg',
    tag: data.type === 'test' ? 'granilert-test' : 'granilert-hail',
    renotify: true,
    requireInteraction: true,
    silent: false,
    vibrate: data.critical ? [700, 120, 700] : [400, 200, 400],
    data: { url: '/', at: data.at || 0 }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    for (const client of clients) if ('focus' in client) return client.focus();
    return self.clients.openWindow('/');
  }));
});
