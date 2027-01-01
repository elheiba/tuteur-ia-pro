// Garde l'application elle-même sur le téléphone. Les leçons sont gérées par app.js.
const COQUE = "coque-v8";
const PAGES = ["/", "/app.js", "/icones.js", "/lecteur.js", "/style.css", "/manifest.webmanifest", "/icone-192.png", "/icone-512.png", "/police/lexend.woff2"];
const LECTEUR = "lecteur-v2"; // lecteur de PDF, gardé à la première leçon
const FICHIERS = "fichiers-v1"; // même nom que dans app.js

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(COQUE).then((c) => c.addAll(PAGES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((noms) => Promise.all(noms.filter((n) => ![COQUE, LECTEUR, FICHIERS].includes(n)).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

/** Le téléphone d'abord : ces fichiers ne changent jamais à la même adresse. */
async function telephoneDabord(e, nom) {
  const cache = await caches.open(nom);
  const copie = await cache.match(e.request.url);
  if (copie) return copie;
  const r = await fetch(e.request);
  if (r.ok) e.waitUntil(cache.put(e.request.url, r.clone()));
  return r;
}

/** Internet d'abord, pour avoir la dernière version ; la copie seulement sans connexion. */
async function internetDabord(e, chemin) {
  try {
    const r = await fetch(e.request);
    if (r.ok) {
      const copie = r.clone();
      e.waitUntil(caches.open(COQUE).then((c) => c.put(chemin, copie)));
    }
    return r;
  } catch {
    return (await caches.match(chemin)) || Response.error();
  }
}

self.addEventListener("fetch", (e) => {
  const { pathname, origin } = new URL(e.request.url);
  if (e.request.method !== "GET" || origin !== location.origin) return;
  if (pathname.startsWith("/pdf/")) e.respondWith(telephoneDabord(e, LECTEUR));
  else if (/^\/api\/fichiers\/\d+\/vignette\//.test(pathname)) e.respondWith(telephoneDabord(e, FICHIERS));
  else if (PAGES.includes(pathname)) e.respondWith(internetDabord(e, pathname));
});
