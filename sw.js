// Service worker : l'appli s'ouvre instantanément et fonctionne hors connexion.
// Stratégie « stale-while-revalidate » : on sert la copie en cache tout de suite,
// puis on la met à jour en arrière-plan (la nouvelle version sert au lancement suivant).
const CACHE = "mynutriscale-v9";
const FILES = ["./", "index.html", "style.css", "app.js", "frigo.js", "ticket.js", "photo.js", "photo-labels.json", "ciqual.json", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("mynutriscale-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;   // Open Food Facts : pas de cache
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(req, {ignoreSearch: true});
    const network = fetch(req).then(res => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => cached);
    return cached || network;
  }));
});
