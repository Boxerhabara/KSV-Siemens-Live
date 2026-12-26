// Jede Offline-Version wird mit allen zugehörigen Dateien gemeinsam installiert.
const VERSION = "team-v223";
const CACHE = "ksv-bewerbe-" + VERSION;
const RULEBOOKS = ["./FFWGK/FFWGK.pdf", "./OSCHO/OSCHO.pdf"]
  .map(path => new URL(path, self.registration.scope).href);
const FILES = [
  "./", "./index.html", "./ksv-sync.js?v=" + VERSION, "./manifest.webmanifest",
  "./ksv-planung.js?v=" + VERSION, "./ksv-planung-verein.js?v=" + VERSION,
  "./anmeldung.html", "./anmeldung.css", "./anmeldung.js?v=" + VERSION, "./anmeldung-config.js?v=" + VERSION,
  "./apple-touch-icon.png", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png"
].map(path => new URL(path, self.registration.scope).href).concat(RULEBOOKS);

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
self.addEventListener("message", event => {
  if (event.data?.type === "KSV_APP_VERSION") {
    event.source?.postMessage({ type: "KSV_APP_VERSION", version: VERSION });
  }
});
async function loadRulebook(request, url) {
  const cache = await caches.open(CACHE).catch(() => null);
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.status === 200 && cache) await cache.put(url, response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const saved = await cache?.match(url);
    if (saved) return saved;
    throw error;
  }
}
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") url.search = "";
  if (!FILES.includes(url.href)) return;
  event.respondWith(RULEBOOKS.includes(url.href)
    ? loadRulebook(event.request, url.href)
    : caches.open(CACHE).then(cache => cache.match(url.href)).then(hit => hit || fetch(event.request)));
});
