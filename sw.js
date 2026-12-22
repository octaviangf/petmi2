/* PETMI · trabajador de servicio: primero lo guardado (se abre al instante) y las novedades,
   por detrás. La partida vive en localStorage y no se toca aquí.
   También da los avisos: lee la agenda que el juego deja en IndexedDB y decide si toca uno
   (solo si están activados, como mucho uno al día y nunca de 21:30 a 9:30). Si hay servidor
   de avisos, los manda él (evento push) y este solo los enseña. */
const CACHE = 'petmi-v76';
const FILES = ['./', './index.html', './manifest.webmanifest', './privacidad.html', './petmi-icon-192.png', './petmi-icon-512.png', './petmi-icon-180.png'];
const tell = async () => { for (const c of await self.clients.matchAll({ type:'window', includeUncontrolled:true })) c.postMessage({ type:'nueva' }); };
self.addEventListener('install', e => {
  /* cache:'reload': siempre lo último del servidor, nunca una copia vieja del navegador */
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache:'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter(k => k !== CACHE && k.startsWith('petmi-'));
    await Promise.all(old.map(k => caches.delete(k)));
    await self.clients.claim(); if (old.length) await tell();
  })());
});
/* Primero lo guardado (se abre al instante, con o sin cobertura) y, por detrás, se mira si hay algo nuevo.
   Los enlaces de cría o de amigos (…?cria=…) abren el mismo juego: no se guardan uno a uno. */
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const page = e.request.mode === 'navigate' && (u.pathname.endsWith('/') || u.pathname.endsWith('/index.html'));
  const key = page ? './index.html' : u.origin + u.pathname;
  const look = async (c, had) => {                                     // busca novedades y las guarda para la próxima
    const r = await fetch(page ? new Request('./index.html', { cache:'no-cache' }) : new Request(key, { cache:'no-cache' }));
    if (!r.ok || r.redirected) return r;
    if (!had){ await c.put(key, r.clone()); return r; }
    const tag = r.headers.get('etag'); if (tag && tag === had.headers.get('etag')) return r;
    const [a, b] = await Promise.all([r.clone().arrayBuffer(), had.arrayBuffer()]);
    const A = new Uint8Array(a), B = new Uint8Array(b); let same = A.length === B.length; for (let i = 0; same && i < A.length; i++) same = A[i] === B[i];
    if (!same || tag) await c.put(key, r.clone());
    if (!same && page) await tell();
    return r;
  };
  const done = (async () => {
    const c = await caches.open(CACHE), hit = await c.match(key);
    if (hit) return { res: hit.clone(), bg: look(c, hit).catch(() => {}) };
    return { res: await look(c, null).catch(async () => (page && await c.match('./')) || Response.error()) };
  })();
  e.respondWith(done.then(d => d.res));
  e.waitUntil(done.then(d => d.bg).catch(() => {}));
});

/* --- Avisos --------------------------------------------------------------------------------- */
const DB = 'petmi-avisos';
function withStore(mode, fn){
  return new Promise(res => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => { try { r.result.createObjectStore('kv'); } catch(e){} };
      r.onerror = () => res(null);
      r.onsuccess = () => { const db = r.result;
        try { const tx = db.transaction('kv', mode); fn(tx.objectStore('kv'), res); tx.oncomplete = () => db.close(); tx.onerror = () => { db.close(); res(null); }; }
        catch(e){ try { db.close(); } catch(_){} res(null); } };
    } catch(e){ res(null); }
  });
}
const get = key => withStore('readonly', (st, res) => { const q = st.get(key); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
const put = (key, v) => withStore('readwrite', (st, res) => { const q = st.put(v, key); q.onsuccess = () => res(true); q.onerror = () => res(false); });
const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const quiet = t => { const d = new Date(t), h = d.getHours() + d.getMinutes() / 60; return h >= 21.5 || h < 9.5; };
/* Mira la agenda y, si toca, da UN aviso: el primero que ya ha llegado (en las últimas 24 h). */
async function avisosCheck(now){
  now = now || Date.now();
  const ag = await get('agenda'); if (!ag || !ag.on || !Array.isArray(ag.events)) return 'apagados';
  if (ag.push) return 'los manda el servidor';                         /* con servidor, él decide: así nunca llegan dos */
  if (quiet(now)) return 'noche';
  const last = await get('ultimo');
  if (last && last.day === dayKey(now)) return 'ya hubo uno hoy';
  const wins = await self.clients.matchAll({ type:'window', includeUncontrolled:true });
  if (wins.some(c => c.visibilityState === 'visible')) return 'la app está a la vista';
  const due = ag.events.filter(x => x.at <= now && x.at > now - 24 * 3600000).sort((a, b) => ((a.pri ?? 9) - (b.pri ?? 9)) || (a.at - b.at));
  const e = due[0];
  if (!e) return 'nada pendiente';
  const m = e.late && now - e.at > 30 * 60000 ? e.late : e;               /* si llega tarde, lo dice como ya pasado */
  await self.registration.showNotification(m.title, { body: m.body, icon:'petmi-icon-192.png', badge:'petmi-icon-192.png', tag:'petmi-' + e.k, data:{ k: e.k } });
  await put('ultimo', { day: dayKey(now), k: e.k, at: now });
  return 'aviso: ' + e.k;
}
/* Un aviso que llega del servidor (también en iPhone): se enseña siempre, como pide el sistema. */
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch(err){}
  const title = d.title || 'PETMI', body = d.body || 'Tu mascota te espera.';
  e.waitUntil(self.registration.showNotification(title, { body, icon:'petmi-icon-192.png', badge:'petmi-icon-192.png', tag:'petmi-' + (d.k || 'aviso'), data:{ k: d.k } })
    .then(() => put('ultimo', { day: dayKey(Date.now()), k: d.k, at: Date.now() })));
});
self.addEventListener('periodicsync', e => { if (e.tag === 'petmi-avisos') e.waitUntil(avisosCheck()); });
self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'avisos-check') e.waitUntil(avisosCheck(d.now).then(r => { try { e.source && e.source.postMessage({ type:'avisos-result', r }); } catch(err){} }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type:'window', includeUncontrolled:true }).then(cs => {
    const c = cs.find(x => 'focus' in x); if (c) return c.focus();
    return self.clients.openWindow ? self.clients.openWindow('./') : null;
  }));
});
