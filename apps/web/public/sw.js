/*
 * Edura Legal service worker (plain JavaScript, served from /sw.js).
 *
 * Caching policy (see classify):
 *  - /api/** and any other cross-origin or non-GET request: network only, never stored.
 *  - Page navigations (signed-in HTML included): network only, never stored. If the network is down,
 *    the public /offline page is shown instead.
 *  - Hashed Next.js assets (/_next/static/**), /icons/**, and the public offline assets: cache first.
 *
 * The cache is versioned. On activate, every older edura-static-* cache is deleted.
 * The new worker waits until the page asks it to take over (SKIP_WAITING), so the user sees an
 * "update available" prompt instead of a silent swap.
 */
(function () {
  'use strict';

  var VERSION = 'v1';
  var CACHE_PREFIX = 'edura-static-';
  var CACHE = CACHE_PREFIX + VERSION;
  var OFFLINE_PATH = '/offline';
  var PRECACHE = [OFFLINE_PATH, '/manifest.webmanifest', '/icon.png', '/apple-icon.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png'];
  var STATIC_PATHS = { '/offline': true, '/manifest.webmanifest': true, '/icon.png': true, '/apple-icon.png': true };

  /**
   * Pure policy: how to handle one request. Returns 'static' (cache first), 'navigate' (network with
   * offline fallback) or 'bypass' (let the browser handle it, nothing stored).
   * request: { method, url, mode, accept }, origin: the app origin.
   */
  function classify(request, origin) {
    if (!request || request.method !== 'GET') return 'bypass';
    var url;
    try { url = new URL(request.url, origin); } catch (e) { return 'bypass'; }
    if (url.origin !== origin) return 'bypass';
    var path = url.pathname;
    if (path === '/api' || path.indexOf('/api/') === 0) return 'bypass';
    if (path.indexOf('/_next/static/') === 0) return 'static';
    if (path.indexOf('/icons/') === 0 || STATIC_PATHS[path]) return 'static';
    if (request.mode === 'navigate' || String(request.accept || '').indexOf('text/html') >= 0) return 'navigate';
    return 'bypass';
  }

  /** A response may be stored only if it is a successful same-origin response that asks for no private storage. */
  function storable(response) {
    if (!response || !response.ok || response.type !== 'basic') return false;
    var cc = response.headers && response.headers.get ? (response.headers.get('cache-control') || '') : '';
    if (/no-store|private/i.test(cc)) return false;
    if (response.headers && response.headers.get && response.headers.get('set-cookie')) return false;
    return true;
  }

  var api = { classify: classify, storable: storable, CACHE: CACHE, CACHE_PREFIX: CACHE_PREFIX, PRECACHE: PRECACHE, OFFLINE_PATH: OFFLINE_PATH };
  if (typeof self === 'undefined' || typeof self.addEventListener !== 'function') return;
  self.eduraSw = api;

  function precache() {
    return caches.open(CACHE).then(function (cache) {
      // Each asset is added on its own, so one missing file does not fail the whole install.
      return Promise.all(PRECACHE.map(function (path) {
        return fetch(path, { credentials: 'same-origin' }).then(function (res) {
          if (storable(res)) return cache.put(path, res);
        }).catch(function () { /* offline during install: the static assets are fetched on demand */ });
      }));
    });
  }

  function cacheFirst(request) {
    return caches.open(CACHE).then(function (cache) {
      return cache.match(request).then(function (hit) {
        if (hit) return hit;
        return fetch(request).then(function (res) {
          if (storable(res)) cache.put(request, res.clone());
          return res;
        });
      });
    });
  }

  function networkOrOffline(request) {
    return fetch(request).catch(function () {
      return caches.match(OFFLINE_PATH).then(function (page) {
        return page || new Response('You are offline.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      });
    });
  }

  self.addEventListener('install', function (event) {
    event.waitUntil(precache());
  });

  self.addEventListener('activate', function (event) {
    event.waitUntil(
      caches.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE; })
          .map(function (k) { return caches.delete(k); }));
      }).then(function () { return self.clients.claim(); }),
    );
  });

  self.addEventListener('message', function (event) {
    if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  });

  self.addEventListener('fetch', function (event) {
    var request = event.request;
    var kind = classify({ method: request.method, url: request.url, mode: request.mode, accept: request.headers.get('accept') || '' }, self.location.origin);
    if (kind === 'static') event.respondWith(cacheFirst(request));
    else if (kind === 'navigate') event.respondWith(networkOrOffline(request));
  });
})();
