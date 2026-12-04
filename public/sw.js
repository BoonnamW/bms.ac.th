// Service worker: ให้เว็บติดตั้งเป็นแอปได้ และเปิดหน้าที่เคยเข้าชมได้แม้ไม่มีอินเทอร์เน็ต
// หน้าเว็บใช้ "เครือข่ายก่อน" — ออนไลน์อยู่จะได้ข้อมูลล่าสุดทุกครั้ง แคชใช้เฉพาะตอนออฟไลน์
// ไฟล์ที่มีเลขเวอร์ชัน (?v=) และฟอนต์ใช้ "แคชก่อน" เพราะเนื้อหาไม่เปลี่ยน (เวอร์ชันใหม่ = ที่อยู่ใหม่)
const VERSION = 'v2';
const CORE = `core-${VERSION}`, PAGES = `pages-${VERSION}`, ASSETS = `assets-${VERSION}`;
const CORE_FILES = ['/offline.html', '/theme.css', '/css/site.css', '/js/site.js', '/img/icon-192.png', '/img/favicon-32.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CORE).then((c) => c.addAll(CORE_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => !k.endsWith(VERSION)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trim(name, max) {
  const c = await caches.open(name);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

async function networkFirst(req, cacheName, max) {
  try {
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(cacheName).then((c) => c.put(req, copy)).then(() => trim(cacheName, max));
    }
    return res;
  } catch (err) {
    const hit = await caches.match(req);
    if (hit) return hit;
    if (req.mode === 'navigate') return caches.match('/offline.html');
    throw err;
  }
}

async function cacheFirst(req, cacheName, max) {
  return (await caches.match(req)) || networkFirst(req, cacheName, max);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // ไม่เก็บหน้าหลังบ้าน และหน้าติดตามคำขอจองห้อง (ลิงก์ลับของผู้จอง) ไว้ในเครื่อง
  if (url.pathname.startsWith('/admin') || url.pathname.startsWith('/api/') || url.pathname.startsWith('/meeting-rooms/b/') || url.pathname.endsWith('.ics')) return;
  if (req.mode === 'navigate') return e.respondWith(networkFirst(req, PAGES, 40));
  if (url.searchParams.has('v') || url.pathname.startsWith('/fonts/')) return e.respondWith(cacheFirst(req, ASSETS, 120));
  if (/\.(css|js|png|jpe?g|webp|gif|svg|woff2?)$/i.test(url.pathname)) e.respondWith(networkFirst(req, ASSETS, 120));
});
