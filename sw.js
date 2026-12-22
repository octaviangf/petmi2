/* PETMI · trabajador de servicio: primero la red (las actualizaciones llegan al momento)
   y, sin conexión, lo guardado. La partida vive en localStorage y no se toca aquí.
   También da los avisos: lee la agenda que el juego deja en IndexedDB y decide si toca uno
   (solo si están activados, como mucho uno al día y nunca de 21:30 a 9:30). Si hay servidor
   de avisos, los manda él (evento push) y este solo los enseña. */
const CACHE = 'petmi-v70';
const FILES = ['./', './index.html', './manifest.webmanifest', './privacidad.html', './petmi-icon-192.png', './petmi-icon-512.png', './petmi-icon-180.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  /* Los enlaces de cría (…?cria=XXXXXXXXC) no se guardan uno a uno: sin conexión abren el juego guardado. */
  /* Con mala cobertura (la red ni contesta ni falla) se esperaba sin fin: ahora, si en 4 s no llega,
     se abre lo guardado y la descarga sigue por detrás para la próxima vez. */
  const net = fetch(e.request).then(r => { if (!u.search && r.ok){ const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; });
  const cached = () => caches.match(e.request, { ignoreSearch: true }).then(m => m || caches.match('./index.html'));
  e.respondWith(new Promise(res => {
    let done = false; const give = r => { if (!done && r){ done = true; res(r); } };
    const t = setTimeout(() => cached().then(m => { if (m) give(m); }), 4000);
    net.then(r => { clearTimeout(t); give(r); }).catch(() => { clearTimeout(t); cached().then(m => give(m || Response.error())); });
  }));
  e.waitUntil(net.catch(() => {}));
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
