const CACHE = "lo-b11";
// Network first: always try to get the newest files (asking the server whether they changed),
// and only use the saved copies when offline or the network is very slow.
const SHELL = ["./", "index.html", "styles.css", "app.js", "logic.js", "store.js", "config.js", "version.js", "vendor/supabase.js", "manifest.webmanifest", "icons/icon-192.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))));
  self.skipWaiting();
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.includes("/scriptable/") || url.pathname.endsWith("/version.json")) return; // always fetch these fresh
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = url.pathname.endsWith("/") ? new Request(url.origin + url.pathname + "index.html") : e.request;
    const net = fetch(url.href, { cache: "no-cache", credentials: "same-origin" }).then(r => {
      if (r.ok) cache.put(key, r.clone());
      return r;
    });
    const hit = await cache.match(key, { ignoreSearch: true });
    if (!hit) return net;
    const slow = new Promise(res => setTimeout(() => res(hit), 4000));
    return Promise.race([net.catch(() => hit), slow]);
  })());
});
