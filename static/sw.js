// Service worker estándar del ecosistema (§3): navegación network-first (los
// deploys se ven al instante; offline cae a caché), resto cache-first con refresco
// en segundo plano. Subir N de CACHE en cada cambio de assets cacheados.
// `self` es el ServiceWorkerGlobalScope; el lib WebWorker de TypeScript lo tipa como el
// ámbito genérico de un worker, así que se dice aquí una vez.
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

const CACHE = 'qrshare-v12';
// Lo que llega por «Compartir» espera aquí hasta que la página lo recoge (src/inbox.js).
const INBOX = 'qrshare-inbox';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

sw.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).catch(() => {}));
  sw.skipWaiting();
});

sw.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE && k !== INBOX).map(k => caches.delete(k)))
    ).then(() => sw.clients.claim())
  );
});

/**
 * COMPARTIR (share_target del manifest): el sistema manda un POST con los archivos y el texto. Se
 * guardan en el disco (Cache Storage) y se abre la app, que los recoge por su id. Solo se guarda lo
 * último compartido.
 * @param {Request} request @returns {Promise<Response>}
 */
async function receiveShare (request) {
  try {
    const form = await request.formData();
    const id = crypto.randomUUID();
    await caches.delete(INBOX);
    const box = await caches.open(INBOX);
    /** @type {{ name: string, type: string, lastModified: number }[]} */
    const files = [];
    for (const file of form.getAll('files')) {
      if (!(file instanceof File)) continue;
      await box.put(`./inbox/${id}/${files.length}`, new Response(file));
      files.push({ name: file.name, type: file.type, lastModified: file.lastModified });
    }
    /** @param {string} key */
    const field = key => { const v = form.get(key); return typeof v === 'string' ? v.trim() : ''; };
    const index = { files, title: field('title'), text: field('text'), url: field('url') };
    await box.put(`./inbox/${id}`, new Response(JSON.stringify(index)));
    return Response.redirect(`./#share=${id}`, 303);
  } catch (err) {
    // La página no encuentra ese id y lo dice en pantalla.
    console.error('[qrshare] could not take what was shared:', err);
    return Response.redirect('./#share=failed', 303);
  }
}

sw.addEventListener('fetch', e => {
  if (e.request.method === 'POST' && e.request.url === new URL('./share', sw.registration.scope).href) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  // Nunca interceptar otros orígenes (store.dotrino.com, jsDelivr, GoatCounter…).
  if (url.origin !== sw.location.origin) return;

  const isNavigation = e.request.mode === 'navigate' || e.request.destination === 'document';
  if (isNavigation) {
    e.respondWith(
      fetch(e.request).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return res;
      }).catch(() => caches.match(e.request).then(c => c || caches.match('./index.html')).then(c => c || Response.error()))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then(cached => {
      const network = fetch(e.request).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return res;
      }).catch(() => cached || Response.error());
      return cached || network;
    })
  );
});
