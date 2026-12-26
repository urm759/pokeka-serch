const MAX_BYTES = 64 * 1024;
const MAX_SYNC_BYTES = 1024 * 1024;
const MAX_CARDS = 2000;
const FAILURE_LIMIT = 20;
const FAILURE_WINDOW = 600;
const TOMBSTONE_AGE = 180 * 24 * 60 * 60 * 1000;
const CARD_ID = /^[a-z]+-\d+$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const METHODS = ['GET', 'PUT', 'POST', 'OPTIONS'];
// The bucket the site already shows card images from. It sends no CORS header, so the page can show the images but
// cannot put them into the picture the owner saves for the shops. Only this address, and only with the passphrase.
const IMAGE_SOURCE = 'https://pub-8c3b3a58e57f45c9a1d47c28200ebfa4.r2.dev/img_snk/';
const IMAGE_PATH = /^\/img\/([a-z]{1,4}-\d{1,12})\.webp$/;
const IMAGE_AGE = 30 * 24 * 60 * 60;
const encoder = new TextEncoder();
const failures = new Map();
let pendingWrite = Promise.resolve();

function serializeWrite(write) {
  const next = pendingWrite.then(write);
  pendingWrite = next.catch(() => {});
  return next;
}

function allowedOrigin(origin) {
  return origin === 'https://urm759.github.io' ||
    (/^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(origin) && Number(origin.split(':').at(-1)) <= 65535);
}

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function equalHash(actual, expected) {
  if (crypto.subtle.timingSafeEqual) {
    return crypto.subtle.timingSafeEqual(encoder.encode(actual), encoder.encode(expected.padEnd(64).slice(0, 64))) && expected.length === 64;
  }
  let difference = expected.length ^ 64;
  for (let i = 0; i < 64; i++) difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

async function failureRecord(kv, key) {
  const now = Date.now();
  const cached = failures.get(key);
  if (cached?.until > now) return cached;
  if (cached) failures.delete(key);
  const [saved, blocked] = await Promise.all([kv.get(key, 'json'), kv.get(key + ':blocked', 'json')]);
  if (blocked?.until > now) return blocked;
  return failures.get(key) || (saved?.until > now ? saved : { count: 0, until: now + FAILURE_WINDOW * 1000 });
}

async function recordFailure(kv, key, failure) {
  failure = failures.get(key) || failure;
  failure.count++;
  failures.delete(key);
  failures.set(key, failure);
  if (failures.size > 1024) failures.delete(failures.keys().next().value);
  const now = Date.now();
  // Count bursts in the isolate while respecting KV's per-key write limit.
  if (failure.count === FAILURE_LIMIT) {
    await kv.put(key + ':blocked', JSON.stringify(failure), { expirationTtl: FAILURE_WINDOW }).catch(() => {});
  }
  if (now - (failure.savedAt || 0) >= 1100) {
    failure.savedAt = now;
    await kv.put(key, JSON.stringify(failure), { expirationTtl: FAILURE_WINDOW }).catch(() => {});
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validCard(card) {
  if (!isObject(card) || typeof card.on !== 'boolean' || typeof card.at !== 'string' || !ISO_TIME.test(card.at) ||
    !Number.isFinite(Date.parse(card.at))) return false;
  const wallTime = card.at.slice(0, 19);
  if (new Date(wallTime + 'Z').toISOString().slice(0, 19) !== wallTime) return false;
  return Object.keys(card).every(key => key === 'on' || key === 'at' ||
    ((key === 'name' || key === 'plan') && typeof card[key] === 'string'));
}

async function readJson(request, maxBytes) {
  if (Number(request.headers.get('Content-Length')) > maxBytes) return 413;
  if (!request.body) return 400;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return 413;
      }
      json += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(json + decoder.decode());
    return isObject(body) ? body : 400;
  } catch {
    return 400;
  } finally {
    reader.releaseLock();
  }
}

async function readCards(request) {
  const body = await readJson(request, MAX_BYTES);
  if (typeof body === 'number') return body;
  if (Object.keys(body).length !== 1 || !isObject(body.cards)) return 400;
  const entries = Object.entries(body.cards);
  if (entries.length > MAX_CARDS) return 413;
  return entries.every(([id, card]) => CARD_ID.test(id) && validCard(card)) ? body.cards : 400;
}

// day|shop|card: the prices the owner types in the shops (store.html). The same check as in personal-sync.js.
const storePrice = (value, id) => isObject(value) && /^\d{4}-\d{2}-\d{2}\|[^|]{1,40}\|[a-z]+-\d+$/.test(id) &&
  [value.price, ...(Array.isArray(value.sales ?? []) ? value.sales ?? [] : [{}]).map(copy => copy?.price)]
    .every(price => price === null || (Number.isSafeInteger(price) && price > 0));
const storeShop = (value, id) => isObject(value) && /^[^|]{1,40}$/.test(id);

// Storage keys have to be enabled here and in personal-sync.js.
const syncMaps = new Map([
  ['pokeka-buy-favorites-v1', value => value === true],
  ['pokeka-buy-favorite-quantities-v1', Number.isFinite],
  ['pokeka-buy-favorite-costs-v1', Number.isFinite],
  ['pokeka-buy-favorite-plans-v1', value => typeof value === 'string'],
  ['pokeka-fixed-purchase-anchor-v1', isObject],
  ['pokeka-backtest-actual-results-v1', isObject],
  ['pokeka-grade-observations-v1', isObject],
  ['pokeka-challenge-purchases-v1', (value, id) => isObject(value) && value.key === id],
  ['pokeka-store-prices-v1', storePrice],
  ['pokeka-store-shops-v1', storeShop],
]);
const syncScalars = new Map([
  ['pokeka-quick-filter-preferences-v1', isObject],
  ['pokeka-look-view', value => value === 'gallery' || value === 'list'],
  ['pokeka-digest-holdings', Array.isArray],
]);
const numericSyncKey = /^pokeka-digest-(?:funds|target|mixp|own-psa10-rate|buy-user-[a-z0-9-]+)$/;

function validSyncEntries(key, records) {
  const mapValue = syncMaps.get(key);
  const scalarValue = syncScalars.get(key) || (numericSyncKey.test(key) && (value =>
    typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))));
  if ((!mapValue && !scalarValue) || !isObject(records)) return false;
  return Object.entries(records).every(([id, record]) => {
    if (mapValue ? !id || ['__proto__', 'constructor', 'prototype'].includes(id) : id !== '') return false;
    if (!isObject(record) || !Number.isSafeInteger(record.at) || record.at < 0 || Object.keys(record).length !== 2) return false;
    if (Object.hasOwn(record, 'deleted')) return record.deleted === true;
    return Object.hasOwn(record, 'value') && (mapValue || scalarValue)(record.value, id);
  });
}

async function syncData(request, kv, reply) {
  const load = async () => {
    const saved = await kv.get('sync', 'json');
    if (!saved) return { v: 1, items: {} };
    if (saved.v !== 1 || !isObject(saved.items)) throw new Error('Unsupported sync state');
    return saved;
  };
  if (request.method === 'GET') return reply(200, await load());
  const body = await readJson(request, MAX_SYNC_BYTES);
  if (typeof body === 'number') return reply(body);
  if (body.v !== 1 || Object.keys(body).length !== 2 || !isObject(body.items) ||
      !Object.entries(body.items).every(([key, records]) => validSyncEntries(key, records))) return reply(400);
  return await serializeWrite(async () => {
    const sync = await load();
    let changed = false;
    for (const [key, incoming] of Object.entries(body.items)) {
      for (const [id, record] of Object.entries(incoming)) {
        const current = sync.items[key]?.[id];
        if (current && record.at <= current.at) continue;
        (sync.items[key] ||= {})[id] = record;
        changed = true;
      }
    }
    if (changed) await kv.put('sync', JSON.stringify(sync));
    return reply(200, sync);
  });
}

function prune(cards) {
  const cutoff = Date.now() - TOMBSTONE_AGE;
  for (const [id, card] of Object.entries(cards)) {
    if (!card.on && Date.parse(card.at) <= cutoff) delete cards[id];
  }
  return cards;
}

async function cardImage(id, headers, reply) {
  const source = await fetch(IMAGE_SOURCE + id + '.webp', { redirect: 'manual', cf: { cacheEverything: true, cacheTtl: IMAGE_AGE } });
  if (source.status === 404) return reply(404);
  if (!source.ok || !source.headers.get('Content-Type')?.startsWith('image/')) return reply(502);
  headers.set('Content-Type', source.headers.get('Content-Type'));
  headers.set('Cache-Control', 'private, max-age=' + IMAGE_AGE);
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(source.body, { headers });
}

export default {
  async fetch(request, { CHECKS }) {
    const origin = request.headers.get('Origin');
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    const reply = (status, data) => data ? Response.json(data, { status, headers }) : new Response(null, { status, headers });
    if (origin !== null) {
      if (!allowedOrigin(origin)) return reply(403);
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Methods', METHODS.join(', '));
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
    const { method } = request;
    if (method === 'OPTIONS') return reply(204);
    const path = new URL(request.url).pathname;
    const image = path.match(IMAGE_PATH)?.[1];
    const route = image ? ['GET'] : { '/health': ['GET'], '/claim': ['POST'], '/checks': ['GET', 'PUT'], '/sync': ['GET', 'PUT'] }[path];
    if (!route) return reply(404);
    if (!route.includes(method)) return reply(405);
    try {
      const owner = await CHECKS.get('owner');
      if (path === '/health') return reply(200, { ok: true, claimed: Boolean(owner) });
      const passphrase = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const failureKey = 'fail:' + await hash(ip);
      const failure = await failureRecord(CHECKS, failureKey);
      if (failure.count >= FAILURE_LIMIT) {
        headers.set('Retry-After', String(Math.max(1, Math.ceil((failure.until - Date.now()) / 1000))));
        return reply(429);
      }
      const actual = passphrase && Array.from(passphrase).length >= 12 ? await hash(passphrase) : null;
      if (path === '/claim' && owner) return reply(409);
      if (!actual || (path !== '/claim' && (!owner || !equalHash(actual, owner)))) {
        await recordFailure(CHECKS, failureKey, failure);
        return reply(401);
      }
      if (path === '/claim') {
        return await serializeWrite(async () => {
          if (await CHECKS.get('owner')) return reply(409);
          await CHECKS.put('owner', actual);
          return reply(201, { ok: true });
        });
      }
      if (image) return await cardImage(image, headers, reply);
      if (path === '/sync') return await syncData(request, CHECKS, reply);
      if (method === 'GET') return reply(200, { cards: prune((await CHECKS.get('state', 'json'))?.cards || {}) });
      const incoming = await readCards(request);
      if (typeof incoming === 'number') return reply(incoming);
      return await serializeWrite(async () => {
        const cards = (await CHECKS.get('state', 'json'))?.cards || {};
        const previous = JSON.stringify(cards);
        for (const [id, card] of Object.entries(incoming)) {
          if (!Object.hasOwn(cards, id) || Date.parse(card.at) > Date.parse(cards[id].at)) cards[id] = card;
        }
        prune(cards);
        if (previous !== JSON.stringify(cards)) await CHECKS.put('state', JSON.stringify({ cards }));
        return reply(200, { cards });
      });
    } catch {
      return reply(503);
    }
  },
};
