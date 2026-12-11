// Only this app's own caches. Every CleartrackApps app shares cleartrackapps.com, so they all share one cache store.
const isOwnCache = k => k.startsWith('pet-care-planner-') && !k.startsWith('pet-care-planner-demo');
const CACHE_NAME = 'pet-care-planner-249';const ASSETS = [
  './',
  './index.html',
  './sitter.html',
  './doses.html',
  './doses.webmanifest',
  './chores.html',
  './chores.webmanifest',
  './chores-core.js?v=3.63.0',
  './tailwind.css',
  './intake-crypto.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-192-maskable.png',
  './icon-512-maskable.png',
  // v3.42.0: Leaflet for the Clients map (vendored, loaded only when the map opens)
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
  './vendor/leaflet/images/layers.png',
  './vendor/leaflet/images/layers-2x.png',
  // v3.49.0: html2canvas for the sitter-sheet PDF (loaded only when needed)
  './vendor/html2canvas/html2canvas.min.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => isOwnCache(k) && k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ---- v3.6.0: notification click + periodic reminder check ----
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      // Prefer a window already on the target page (the app or the sitter's
      // doses page); otherwise open the target rather than the wrong page.
      const page = u => { const p = new URL(u, self.registration.scope).pathname; return p.endsWith('/') ? p + 'index.html' : p; };
      const want = page(target);
      for (const c of clients) {
        if ('focus' in c && page(c.url) === want) { c.postMessage({ type: 'pawfolio-open', url: target }); return c.focus(); }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    })
  );
});

// Best-effort background reminder check on installed PWAs that support Periodic Background Sync.
self.addEventListener('periodicsync', event => {
  if (event.tag === 'pawfolio-reminder-check') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
        // Wake any open client to run its due-check; if none, the page-side visibility
        // handler will catch up the next time the app is opened.
        clients.forEach(c => c.postMessage({ type: 'pawfolio-reminder-check' }));
      })
    );
  }
});

// ---- v3.8.0: Web Push (server-based phone reminders) ----
// Payload shape sent by the send-pet-reminders Edge Function:
//   { title, body, tag, url, source, sourceId }
self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    payload = { title: 'Pawfolio reminder', body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'Pawfolio reminder';
  const options = {
    body: payload.body || '',
    tag: payload.tag || ((payload.source || 'reminder') + '-' + (payload.sourceId || Date.now())),
    icon: './icon-192.png',
    badge: './icon-192.png',
    renotify: true,
    requireInteraction: true,
    data: {
      url: payload.url || './index.html',
      source: payload.source || null,
      sourceId: payload.sourceId || null,
      doseEventId: payload.doseEventId || null,
      // v3.44.0: a combined "N doses due" push lists every dose it covers.
      doseEventIds: Array.isArray(payload.doseEventIds) ? payload.doseEventIds : null
    }
  };
  // v3.43.0 — "✓ … given" replaces the "Dose due" reminder. iPhones don't replace by
  // tag, so close the old one first (best effort; some iOS versions ignore close()).
  const isFollowUp = /^\u2713/.test(title) && /^dose-/.test(options.tag);
  const clearOld = isFollowUp && self.registration.getNotifications
    ? self.registration.getNotifications({ tag: options.tag }).then(list => (list || []).forEach(n => { try { n.close(); } catch (_) {} })).catch(() => {})
    : Promise.resolve();
  event.waitUntil(clearOld.then(() => self.registration.showNotification(title, options)));
});

// Subscription rotated by the browser/push service. The page-side enable flow
// re-creates and re-registers the subscription the next time the app opens.
self.addEventListener('pushsubscriptionchange', () => {});

// v3.17.0 — compare the app-version meta of the cached page against the freshly
// fetched one. If they differ, ping any open client so it can run its own
// version check immediately instead of waiting for tomorrow's daily check.
function versionOf(html) {
  const m = /<meta\s+name=["']app-version["']\s+content=["']([^"']+)["']/i.exec(html || '');
  return m ? m[1] : null;
}
function notifyIfChanged(cachedRes, freshRes) {
  Promise.all([cachedRes.text(), freshRes.text()]).then(([oldHtml, newHtml]) => {
    const a = versionOf(oldHtml), b = versionOf(newHtml);
    if (!a || !b || a === b) return;
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      clients.forEach(c => c.postMessage({ type: 'pawfolio-new-version-cached', version: b }));
    });
  }).catch(() => {});
}

self.addEventListener('fetch', event => {
  // Only handle same-origin GET requests
  if (event.request.method !== 'GET') return;
  if (!event.request.url.startsWith(self.location.origin)) return;

  const req = event.request;
  const url = new URL(req.url);
  // v3.60.0: the sitter dose page asks the network directly for its newest copy.
  if (url.searchParams.has('pf-fresh')) return;

  // Treat the app page itself as a "navigation" / document request.
  const isPageDocument =
    req.mode === 'navigate' ||
    (req.destination === 'document') ||
    url.pathname === '/' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('/index.html');

  if (isPageDocument) {
    // v3.17.0 — STALE-WHILE-REVALIDATE for the page.
    //
    // This used to be network-first, which meant every single open sat waiting on a
    // ~130 KB download of index.html before the phone could paint anything. On a weak
    // signal that is the difference between "instant" and "several seconds of white".
    //
    // Now the cached copy is served immediately and a fresh copy is fetched in the
    // background for next time. Staying current is still covered, three ways:
    //   1. the page's own daily version.json check prompts when a newer build exists,
    //   2. the "stuck update" banner + Force Refresh path is untouched,
    //   3. if the background fetch lands a genuinely different page, we tell the open
    //      client so it can run its version check right away.
    event.respondWith(
      caches.match(req).then(cached => {
        const network = fetch(req).then(response => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(req, clone));
            if (cached) notifyIfChanged(cached.clone(), response.clone());
          }
          return response;
        }).catch(() => cached || caches.match('./index.html'));
        return cached || network;
      })
    );
    return;
  }

  // CACHE-FIRST for static assets (icons, manifest, etc.): fast + offline,
  // while still refreshing the cached copy in the background.
  event.respondWith(
    caches.match(req).then(cached => {
      const fetchPromise = fetch(req).then(response => {
        if (response && response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, clone));
        }
        return response;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
