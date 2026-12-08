// Jede Offline-Version wird mit allen zugehörigen Dateien gemeinsam installiert.
const VERSION = "team-v158";
const CACHE = "ksv-bewerbe-" + VERSION;
const FILES = [
  "./", "./index.html", "./ksv-sync.js?v=" + VERSION, "./manifest.webmanifest",
  "./apple-touch-icon.png", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png",
  "./FFWGK/FFWGK.pdf", "./OSCHO/OSCHO.pdf"
].map(path => new URL(path, self.registration.scope).href);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(FILES.map(url => new Request(url, { cache: "reload" })))
  ).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(names => Promise.all(
    names.filter(name => name.startsWith("ksv-bewerbe-") && name !== CACHE).map(name => caches.delete(name))
  )).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") url.search = "";
  if (!FILES.includes(url.href)) return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(url.href)).then(hit => hit || fetch(event.request)));
});
