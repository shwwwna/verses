// Bump VERSION whenever the app shell files change.
const VERSION = 'v22';
const SHELL = `shell-${VERSION}`;
const BIBLE = 'bible-v2'; // Survives app updates; bump only when files in data/bible/ change.
const DATA = 'data';

const SHELL_FILES = [
  './',
  'index.html',
  'css/app.css',
  'fonts/AtkinsonHyperlegibleNext.woff2',
  'js/app.js',
  'js/bible.js',
  'js/config.js',
  'js/books.js',
  'js/spotify.js',
  'js/memory.js',
  'js/practice.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'data/songs.json',
  'data/fighter-verses.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![SHELL, BIBLE, DATA].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Bible books: cache first, they never change.
  if (url.pathname.includes('/data/bible/')) {
    e.respondWith(
      caches.open(BIBLE).then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok) c.put(e.request, res.clone());
        return res;
      }),
    );
    return;
  }

  // Song lists: network first so new songs show up, cache as fallback offline.
  if (/\/data\/(songs|fighter-verses)\.json$/.test(url.pathname)) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) caches.open(DATA).then((c) => c.put(url.pathname, res.clone()));
          return res;
        })
        .catch(async () => (await caches.match(url.pathname, { ignoreSearch: true })) || caches.match(url.pathname.replace(/^.*\/data\//, 'data/'))),
    );
    return;
  }

  // App shell: cache first, fall back to network, then to index.html for navigations.
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).catch(() => {
      if (e.request.mode === 'navigate') return caches.match('index.html');
      return Response.error();
    })),
  );
});
