const VERSION = 'noet-2026-09-13-auto1';
// Every cache this worker makes starts with PREFIX, and it only ever deletes or reads those. The
// origin is shared with the other apps on noet.online (and an older worker on another path of it), so
// 'delete everything that is not mine' wiped their offline caches. (plan Phase 2, caveat 3)
const PREFIX = 'noet-';
const SHELL = ['./', './Notes.dc.html', './support.js', './noet-extras.js', './manifest.json', './pop.html'];
const ASSETS = ['./icon.svg', './react.production.min.js', './react-dom.production.min.js', './sync-config.js', './supabase-js.min.js', './noet-platform.js', './noet-sync-engine.js', './noet-auth.js', './noet-ai-crypt.js', './noet-theme.js', './noet-zip.js', './noet-attsearch.js', './noet-transcribe.js', './pdf.min.js', './pdf.worker.min.js', './nunito-latin-wght-normal.woff2', './nunito-latin-wght-italic.woff2'];

// Never touch the sync relay with cache logic — it must always hit the network.
const isRelay = (url) => new URL(url).pathname.endsWith('clipboard.php');

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.concat(ASSETS)).catch(() => {})));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || isRelay(req.url)) return;
  // Never cache the sync service's state endpoints: the cache-first branch below
  // served STALE GET /sync pages (found in the P2 web E2E — a repeated
  // since=<cursor> URL answered "nothing new" from cache). Attachments stay cached.
  { const u = new URL(req.url); if (u.origin !== self.location.origin && /^\/(sync|note|health)$/.test(u.pathname)) return; }
  // work-agents: the local service's API is same-origin under /api/ - never cached, never answered by the SW
  { const u = new URL(req.url); if (u.origin === self.location.origin && /^\/api\//.test(u.pathname)) return; }

  // App shell: network-first so a new build always wins; cache is the offline fallback.
  if (req.mode === 'navigate' || /\.(html|js)(\?|$)/.test(new URL(req.url).pathname)) {
    // {cache:'no-store'} matters: the origin sends no cache-control, so the
    // browser's heuristic HTTP cache would keep serving stale app files for
    // hours after a deploy even though the SW is network-first
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then((res) => {
        // a redirected response is the host's sign-in page, never the app shell: don't cache it
        if (res && res.status === 200 && !res.redirected) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req, { cacheName: VERSION }).then((hit) => hit || caches.match('./Notes.dc.html', { cacheName: VERSION })))
    );
    return;
  }

  // Static assets: cache-first, refreshed in the background.
  e.respondWith(
    caches.match(req, { cacheName: VERSION }).then((hit) => {
      const net = fetch(req, { cache: 'no-store' }).then((res) => {
        if (res && res.status === 200 && (res.type === 'basic' || res.type === 'cors')) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
