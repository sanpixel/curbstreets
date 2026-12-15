// Curbstreets: the page network-first, the car finder's model and engine cached (they're large and never change
// between versions), everything else (the identify API) left alone.
var CACHE = "curbstreets-v1";
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var req = e.request; if (req.method !== "GET") return;
  var url = new URL(req.url); if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(function (r) { var c = r.clone(); caches.open(CACHE).then(function (k) { k.put("/", c); }); return r; }).catch(function () { return caches.match("/"); }));
    return;
  }
  if (url.pathname.indexOf("/models/") === 0 || url.pathname.indexOf("/mediapipe/") === 0 || url.pathname.indexOf("/img/") === 0) {
    e.respondWith(caches.match(req).then(function (hit) { return hit || fetch(req).then(function (r) { if (r.ok) { var c = r.clone(); caches.open(CACHE).then(function (k) { k.put(req, c); }); } return r; }); }));
  }
});
