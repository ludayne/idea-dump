const CACHE = "idea-dump-v5";
const BASE = new URL("./", self.location.href);

function asset(path) {
  return new URL(path, BASE).href;
}

const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./og.jpg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
  "./icons/splash-1179x2556.png",
  "./icons/splash-1290x2796.png",
].map(asset);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function isIndexHtml(request, url) {
  if (request.mode === "navigate") return true;
  const path = url.pathname;
  return path === BASE.pathname || path.endsWith("/index.html") || path.endsWith("/");
}

function isFreshAsset(url) {
  return /\.(?:js|css|webmanifest)$/i.test(url.pathname) || url.pathname.endsWith("/sw.js");
}

async function networkFirst(request, fallbackPath) {
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response && response.ok) {
      const cache = await caches.open(CACHE);
      cache.put(request, response.clone());
      if (fallbackPath) cache.put(asset(fallbackPath), response.clone());
    }
    return response;
  } catch {
    return (
      (await caches.match(request)) ||
      (fallbackPath ? await caches.match(asset(fallbackPath)) : undefined) ||
      caches.match(asset("./"))
    );
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(BASE.pathname)) return;

  if (isIndexHtml(request, url)) {
    event.respondWith(networkFirst(request, "./index.html"));
    return;
  }

  if (isFreshAsset(url)) {
    event.respondWith(networkFirst(request));
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
