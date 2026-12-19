/* Service worker : l'app s'ouvre hors ligne.
   Page et ressources : réseau d'abord, copie locale si pas de réseau.
   Les données chiffrées sont aussi gardées par l'app dans localStorage. */
var CACHE = "topicks-6c000906700c";
var CORE = ["./", "index.html", "manifest.webmanifest", "fonts/plex-sans.woff2", "icons/icon-192.png", "icons/icon-180.png", "icons/tpicap-logo.png", "data/picks.enc.json", "data/prices.enc.json"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(CORE); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return;   // API GitHub : jamais en cache ici
  var key = url.pathname.endsWith("/data/picks.enc.json") || url.pathname.endsWith("/data/prices.enc.json") ? url.pathname : req;
  e.respondWith(fetch(req).then(function (res) {
    if (res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(key, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(key, { ignoreSearch: true }).then(function (hit) { return hit || caches.match("index.html"); });
  }));
});
