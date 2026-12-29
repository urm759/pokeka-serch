'use strict';

const cachePrefix = 'pokeka-digest-';
const cacheVersion = 3;
const cacheName = cachePrefix + 'v' + cacheVersion;
const pageUrl = new URL('digest.html', self.registration.scope).href;
const dataUrl = new URL('data/daily-digest.json', self.registration.scope).href;
// store.html registers this file for itself. In a shop the signal is often there but hopeless, so that page
// does not wait for it longer than this when it has a saved copy, and waits in full only once per opening.
const storeUrl = new URL('store.html', self.registration.scope).href;
const PATIENCE = self.registration.scope === storeUrl ? 4000 : null;
let hopelessUntil = 0;
const syncPath = new URL('personal-sync.js', self.registration.scope).href;
const syncUrl = syncPath + '?v=3';
let pendingSave = Promise.resolve();
const digestCacheVersion = name => {
  const version = name.startsWith(cachePrefix) && name.slice(cachePrefix.length).match(/^v(\d+)$/);
  return version ? Number(version[1]) : null;
};

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    if (!await cache.match(pageUrl)) await cache.add(new Request(pageUrl, { cache: 'reload' }));
    if (!await cache.match(storeUrl)) await cache.add(new Request(storeUrl, { cache: 'reload' })).catch(() => {});
    if (!await cache.match(syncUrl)) await cache.add(new Request(syncUrl, { cache: 'reload' })).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  const page = event.source?.url ? new URL(event.source.url) : null;
  if (!page || ![pageUrl, storeUrl].includes(page.origin + page.pathname) || event.data?.type !== 'save-digest') return;
  event.waitUntil(saveDigest(event.data.digest).catch(() => {}));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers?.has('Authorization')) return;
  const url = new URL(request.url);
  // Cached pages can still reference the previous script URL.
  const script = url.origin + url.pathname === syncPath && /^\?v=\d+$/.test(url.search);
  url.search = '';
  url.hash = '';
  const key = script ? request.url : url.href;
  if (!script && ![pageUrl, storeUrl, dataUrl].includes(key)) return;
  if ((key === pageUrl || key === storeUrl) && request.mode !== 'navigate') return;
  const answer = networkFirst(request, key);
  if (PATIENCE !== null) event.waitUntil(answer.then(() => {}, () => {}));
  event.respondWith(PATIENCE === null ? answer : withoutLongWait(answer, key));
});

async function withoutLongWait(answer, key) {
  const late = new Promise(resolve => setTimeout(resolve, Date.now() < hopelessUntil ? 300 : PATIENCE));
  const inTime = await Promise.race([answer, late]);
  if (!inTime) hopelessUntil = Date.now() + 20000;
  return inTime || await savedCopy(key) || answer;
}

async function deleteOlderCaches(cache) {
  if (!await cache.match(pageUrl) || !await cache.match(dataUrl)) return;
  const old = (await caches.keys()).filter(name => {
    const version = digestCacheVersion(name);
    return version !== null && version < cacheVersion;
  });
  await Promise.all(old.map(name => caches.delete(name)));
}

function validDigest(digest) {
  return Array.isArray(digest?.profiles) && Number.isFinite(Date.parse(digest.generatedAt));
}

function saveDigest(digest) {
  const next = pendingSave.then(() => cacheDigest(digest));
  pendingSave = next.catch(() => {});
  return next;
}

async function cacheDigest(digest) {
  if (!validDigest(digest)) throw new Error('日報の形式が不正');
  const cache = await caches.open(cacheName);
  const previous = await cache.match(dataUrl);
  if (previous && Date.parse((await previous.clone().json()).generatedAt) > Date.parse(digest.generatedAt)) return previous;
  await cache.put(dataUrl, new Response(JSON.stringify(digest), { headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Digest-Saved-At': new Date().toISOString(),
  } }));
  await deleteOlderCaches(cache);
}

async function networkFirst(request, key) {
  try {
    const response = await fetch(request, { cache: key === dataUrl ? 'no-store' : 'no-cache' });
    if (!response.ok) throw new Error('日報の取得に失敗');
    if (key === dataUrl) {
      const digest = await response.clone().json();
      if (!validDigest(digest)) throw new Error('日報の形式が不正');
      return (await saveDigest(digest).catch(() => null)) || response;
    }
    try {
      const cache = await caches.open(cacheName);
      await cache.put(key, response.clone());
      await deleteOlderCaches(cache);
    } catch (error) {
      // 保存領域が使えない端末でも、通信で取得できた日報は表示する。
    }
    return response;
  } catch (error) {
    return await savedCopy(key) || Response.error();
  }
}

async function savedCopy(key) {
  const names = await caches.keys();
  const old = names.filter(n => digestCacheVersion(n) !== null && digestCacheVersion(n) < cacheVersion)
    .sort((a,b) => digestCacheVersion(b) - digestCacheVersion(a));
  for (const name of [cacheName, ...old]) {
    if (!names.includes(name)) continue;
    const cached = await (await caches.open(name)).match(key);
    if (cached) return cached;
  }
}
