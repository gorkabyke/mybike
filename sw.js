// Service worker: guarda la app para que abra sin conexión.
const VERSION = 'mybike-v26';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/store.js', 'js/onboarding.js', 'js/profile.js', 'js/backup.js', 'js/ui.js', 'js/workouts.js', 'js/plan.js', 'js/planui.js', 'js/export.js', 'js/chat.js', 'js/analysis.js', 'js/progress.js', 'js/strava.js', 'js/routes.js', 'js/climbs.js', 'js/planner.js', 'js/cities.js', 'js/urban.js', 'js/session.js', 'js/adapt.js', 'js/coachai.js', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Red primero (para recibir actualizaciones), caché si no hay conexión.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
