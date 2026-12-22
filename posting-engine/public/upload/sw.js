// Runs on the phone while the app is closed: shows notifications. It keeps no copy of the app, so every opening gets the newest one.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let n = {};
  try { n = e.data.json(); } catch { /* Shown anyway: iOS stops the notifications of an app that stays silent */ }
  e.waitUntil(Promise.all([
    self.registration.showNotification(n.title ?? 'Diez Studio', { body: n.body ?? 'Something changed. Open the app to see it.', tag: n.tag, renotify: Boolean(n.tag), icon: '/upload/icon-192.png', data: { url: n.url ?? '/upload#home' } }),
    n.kind === 'bad' && self.navigator.setAppBadge?.().catch(() => {}),
  ]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url ?? '/upload#home', self.location.origin);
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find(c => new URL(c.url).pathname.startsWith('/upload'));
    if (!open) return self.clients.openWindow(url.href);
    open.postMessage({ go: url.hash });
    return open.focus();
  })());
});

self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate' || new URL(e.request.url).pathname !== '/upload') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta name="viewport" content="width=device-width"><title>Diez Studio</title><body style="font:600 17px/1.5 system-ui;display:grid;place-content:center;min-height:90vh;text-align:center;background:#f5f4fb;color:#17132a"><p>No internet connection.<br>Your posts still go out.</p><a href="/upload" style="color:#6d28d9">Try again</a>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
