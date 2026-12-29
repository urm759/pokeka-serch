'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createSync } = require('../personal-sync.js');

const endpoint = 'https://sync.invalid';
const origin = 'https://urm759.github.io';
const key = 'fixture passphrase';
const keyStorage = 'pokeka-checks-key-v1';
const meta = 'pokeka-personal-sync-v1';
const favorites = 'pokeka-buy-favorites-v1';
const costs = 'pokeka-buy-favorite-costs-v1';
const results = 'pokeka-backtest-actual-results-v1';
const funds = 'pokeka-digest-funds';
const ownRate = 'pokeka-digest-own-psa10-rate';
const rate = 'pokeka-digest-buy-user-value';
const checks = 'pokeka-checks-v1';
const privateKeys = [keyStorage, meta, checks, 'pokeka-look-theme', 'pokeka-search-settings-open',
  'pokeka-performance-browser-v2', 'pokeka-candidate-boundary-v1', 'pokeka-price-cache',
  'pokeka-quick-filter-preferences-v1:median-main-v1'];

const snapshot = items => JSON.stringify({ v: 1, items });
const value = (at, value) => ({ at, value });
const tombstone = at => ({ at, deleted: true });

async function fixture() {
  const code = fs.readFileSync(require.resolve('../cloudflare/checks-worker.js'));
  const { default: worker } = await import('data:text/javascript;base64,' + code.toString('base64'));
  const saved = new Map();
  const writes = [];
  const CHECKS = {
    async get(key, format) { return format === 'json' ? JSON.parse(saved.get(key) || 'null') : saved.get(key) ?? null; },
    async put(key, value) { writes.push(key); saved.set(key, value); },
  };
  const request = (path, { method = 'GET', authorization = key, site = origin, body, headers = {} } = {}) => {
    if (authorization) headers.Authorization = 'Bearer ' + authorization;
    if (site) headers.Origin = site;
    return worker.fetch(new Request(endpoint + path, { method, headers, body }), { CHECKS });
  };
  assert.equal((await request('/claim', { method: 'POST' })).status, 201);
  return { request, saved, writes };
}

async function workerTests() {
  const { request, saved, writes } = await fixture();
  const put = items => request('/sync', { method: 'PUT', body: snapshot(items) });
  const get = async () => (await request('/sync')).json();
  const pk1 = 'pk-1:2026-12-19', pk2 = 'pk-2:2026-12-19';
  assert.deepEqual(await get(), { v: 1, items: {} });
  const checksState = { cards: { 'pk-1': { at: '2026-12-20T00:00:00Z', on: true } } };
  assert.equal((await request('/checks', { method: 'PUT', body: JSON.stringify(checksState) })).status, 200);
  assert.equal((await put({ [favorites]: { 'pk-1': value(10, true) }, [results]: { [pk1]: value(10, { grade: 'PSA9' }) } })).status, 200);
  const concurrent = await Promise.all([
    put({ [favorites]: { 'pk-1': tombstone(20) }, [results]: { [pk1]: value(20, { grade: 'PSA10' }) } }),
    put({ [favorites]: { 'pk-2': value(20, true) }, [results]: { [pk2]: value(20, { grade: 'PSA9' }) }, [funds]: { '': value(20, '4500000') } }),
  ]);
  assert.ok(concurrent.every(response => response.ok));
  const expected = {
    [favorites]: { 'pk-1': tombstone(20), 'pk-2': value(20, true) },
    [results]: { [pk1]: value(20, { grade: 'PSA10' }), [pk2]: value(20, { grade: 'PSA9' }) },
    [funds]: { '': value(20, '4500000') },
  };
  const count = writes.length;
  await put({ [favorites]: { 'pk-1': value(20, true) }, [funds]: { '': value(19, '100') } });
  assert.equal(writes.length, count, 'ties and stale edits do not cause a write');
  assert.deepEqual(await get(), { v: 1, items: expected });
  assert.deepEqual(JSON.parse(saved.get('state')), checksState);
  assert.deepEqual(await (await request('/checks')).json(), checksState);

  assert.equal((await request('/sync', { authorization: null })).status, 401);
  assert.equal((await request('/sync', { method: 'PUT', authorization: 'different phrase', body: snapshot({}) })).status, 401);
  assert.equal((await request('/sync', { method: 'POST' })).status, 405);
  for (const name of privateKeys) assert.equal((await put({ [name]: { '': value(20, 'private') } })).status, 400, name);
  // The prices typed in the shops: a good one is kept, and the page never sends one the worker would refuse.
  const prices = 'pokeka-store-prices-v1', seen = '2026-12-26|晴れる屋2 大阪|pk-1';
  const refused = { [seen]: { price: -1 }, '2026-12-26|a|b|pk-1': { price: 1 }, '12-26|a|pk-1': { price: 1 }, '2026-12-26|a|pk-2': { price: '9800' }, '2026-12-26|a|pk-5': { price: 1, sales: [{ price: 0 }] },
    '2026-12-26|a|pk-7': { price: 1, sales: {} }, '2026-12-26|a|pk-8': { price: 1, sales: [null] } };
  const shops = 'pokeka-store-shops-v1';
  assert.equal((await put({ [shops]: { '見本堂 1号店': value(20, { n: 3 }), 'ひとつ屋': value(20, { off: true }) } })).status, 200);
  for (const [id, record] of [['a|b', { n: 1 }], ['店'.repeat(41), { n: 1 }], ['a', 1]]) assert.equal((await put({ [shops]: { [id]: value(30, record) } })).status, 400, id);
  assert.equal((await put({ [prices]: { '2026-12-26|a|pk-6': value(20, { price: null, sales: [{ price: 700 }, { price: null, bought: false }, { price: 900, bought: true }] }), [seen]: value(20, { price: 9800, bought: true }), '2026-12-26|a|pk-3': value(20, { price: null, none: true }) } })).status, 200);
  for (const [id, record] of Object.entries(refused)) assert.equal((await put({ [prices]: { [id]: value(30, record) } })).status, 400, id);
  const phone = browser(request, new Map([[keyStorage, key]]));
  phone.start(); await phone.wait();
  assert.equal(JSON.parse(phone.storage.get(prices))[seen].price, 9800);
  const good = '2026-12-27|a|pk-4';
  phone.edit(prices, JSON.stringify({ ...JSON.parse(phone.storage.get(prices)), '2026-12-27|a|pk-2': { price: '9800' }, '12-26|a|pk-1': { price: 1 }, [good]: { price: 5000 } }));
  await phone.advance(2000);
  assert.deepEqual(Object.keys(phone.requests.at(-1).body.items[prices]), [good]);
  assert.equal((await get()).items[prices][good].value.price, 5000);
  for (const body of [
    '{"v":2,"items":{}}', '{"v":1,"items":[],"extra":0}',
    snapshot({ [funds]: { id: value(30, '100') } }),
    snapshot({ [favorites]: { 'pk-2': { at: 30, value: true, deleted: true } } }),
    snapshot({ [results]: { ['__proto__']: value(30, {}) } }),
  ]) assert.equal((await request('/sync', { method: 'PUT', body })).status, 400);
  const small = snapshot({});
  const max = 1024 * 1024;
  assert.equal((await request('/sync', { method: 'PUT', body: small.padEnd(max) })).status, 200);
  assert.equal((await request('/sync', { method: 'PUT', body: small.padEnd(max + 1) })).status, 413);
  assert.equal((await request('/sync', { method: 'PUT', body: small, headers: { 'Content-Length': String(max + 1) } })).status, 413);
  assert.equal((await put({ [results]: { [pk1]: value(30, { memo: '個'.repeat(350000) }) } })).status, 413);

  for (const site of [origin, 'http://localhost:8000', 'http://127.0.0.1:8000']) {
    const res = await request('/sync', { method: 'OPTIONS', site, authorization: null });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), site);
    assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'Authorization, Content-Type');
  }
  assert.equal((await request('/sync')).headers.get('Cache-Control'), 'no-store');
  for (const method of ['GET', 'OPTIONS']) {
    const res = await request('/sync', { method, site: 'https://untrusted.invalid' });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  }
  const ip = { 'CF-Connecting-IP': '192.0.2.23' };
  for (let i = 0; i < 20; i++) {
    assert.equal((await request(i % 2 ? '/checks' : '/sync', { authorization: null, headers: { ...ip } })).status, 401);
  }
  assert.equal((await request('/sync', { headers: ip })).status, 429, 'the brake is shared with checks');
}

const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };
let now = Date.parse('2026-12-21T12:00:00Z');

function browser(request, storage = new Map(), online = true) {
  const timers = new Map(), events = new Map(), requests = [], paints = [], statuses = [];
  const pending = new Set();
  let id = 0, holdPut, failNextPut, metaFull;
  const host = {
    document: { addEventListener: (name, fn) => events.set(name, fn), visibilityState: 'visible' },
    addEventListener: (name, fn) => events.set(name, fn),
    navigator: { onLine: online },
    localStorage: {
      get length() { return storage.size; },
      key: i => [...storage.keys()][i] ?? null,
      getItem: key => storage.get(key) ?? null,
      setItem(key, val) {
        if (key === meta && metaFull) throw new DOMException('Storage full', 'QuotaExceededError');
        storage.set(key, val);
      },
      removeItem: key => storage.delete(key),
    },
    setTimeout: (fn, delay) => { timers.set(++id, [now + delay, fn]); return id; },
    clearTimeout: id => timers.delete(id),
    async fetch(url, options) {
      assert.equal(url, endpoint + '/sync');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      const body = options.body;
      requests.push({ method: options.method, body: body && JSON.parse(body) });
      if (options.method === 'PUT' && failNextPut) {
        failNextPut = false;
        return new Response(null, { status: 503 });
      }
      const response = request('/sync', { method: options.method, body, authorization: options.headers.Authorization.slice(7) });
      pending.add(response);
      await response;
      pending.delete(response);
      if (options.method === 'PUT' && holdPut) await holdPut;
      return response;
    },
  };
  const sync = createSync(host);
  const wait = async () => { await Promise.all(pending); await settle(); };
  return {
    storage, requests, paints, statuses, host, wait, sync,
    start() { sync.start(keys => paints.push([...keys]), { url: endpoint, status: value => statuses.push(value) }); },
    metaFull(value) { metaFull = value; },
    edit(key, raw) { if (raw === null) storage.delete(key); else storage.set(key, raw); sync.changed(key); },
    emit(name, event) { events.get(name)?.(event); },
    holdPut(promise) { holdPut = promise; },
    failNextPut() { failNextPut = true; },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1][0] - b[1][0])[0];
        if (!next || next[1][0] > end) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1][0]);
        next[1][1]();
        await wait();
      }
      now = end;
    },
  };
}

async function clientTests() {
  const { request, saved } = await fixture();
  const pk1 = 'pk-1:2026-12-19', pk2 = 'pk-2:2026-12-19';
  const desktop = browser(request, new Map([
    ...privateKeys.filter(name => name !== meta).map(name => [name, 'desktop only']), [keyStorage, key],
    [favorites, '["pk-1"]'], [costs, '{"pk-1":10000}'], [funds, '4500000'], [rate, '12000'],
    [results, JSON.stringify({ [pk1]: { grade: 'PSA9' } })],
  ]));
  desktop.start();
  await desktop.wait();
  await desktop.advance(1999);
  assert.deepEqual(desktop.requests.map(row => row.method), ['GET']);
  await desktop.advance(1);
  assert.deepEqual(desktop.requests.map(row => row.method), ['GET', 'PUT']);
  for (const name of privateKeys) assert.ok(!Object.hasOwn(desktop.requests[1].body.items, name), name);

  const phone = browser(request, new Map([[keyStorage, key], ['pokeka-look-theme', 'light'], [funds, '5000000']]));
  phone.start();
  await phone.wait();
  assert.deepEqual(phone.paints.flat().sort(), [costs, favorites, results, rate, funds].sort());
  assert.equal(phone.storage.get(favorites), '["pk-1"]');
  assert.deepEqual(JSON.parse(phone.storage.get(results)), { [pk1]: { grade: 'PSA9' } });
  assert.equal(phone.storage.get(funds), '4500000', 'the server wins ties with old local data');
  assert.equal(phone.storage.get('pokeka-look-theme'), 'light');

  desktop.host.navigator.onLine = false;
  desktop.edit(favorites, '[]');
  desktop.edit(costs, '{}');
  desktop.edit(results, JSON.stringify({ [pk1]: { grade: 'PSA10' } }));
  desktop.edit(funds, null);
  await desktop.advance(2500);
  assert.equal(desktop.requests.length, 2);

  phone.edit(favorites, '["pk-1","pk-2"]');
  phone.edit(results, JSON.stringify({ [pk1]: { grade: 'PSA9' }, [pk2]: { grade: 'PSA10' } }));
  phone.edit(ownRate, '0');
  await phone.advance(2000);
  assert.deepEqual(phone.requests[1].body.items[favorites], { 'pk-2': value(now - 2000, true) });
  assert.deepEqual(Object.keys(phone.requests[1].body.items[results]), [pk2]);

  const reloaded = browser(request, desktop.storage, false);
  reloaded.start();
  await reloaded.wait();
  assert.equal(reloaded.requests.length, 0);
  reloaded.host.navigator.onLine = true;
  reloaded.emit('online');
  await reloaded.wait();
  assert.equal(reloaded.storage.get(favorites), '["pk-2"]', 'a pending removal survives reload and a pull');
  assert.deepEqual(JSON.parse(reloaded.storage.get(results)), { [pk1]: { grade: 'PSA10' }, [pk2]: { grade: 'PSA10' } });
  assert.equal(reloaded.storage.get(ownRate), '0');
  assert.equal(reloaded.storage.has(funds), false);
  reloaded.failNextPut();
  await reloaded.advance(2000);
  await reloaded.advance(5000);
  await reloaded.advance(2000);
  assert.deepEqual(reloaded.requests.map(row => row.method), ['GET', 'PUT', 'GET', 'PUT']);
  phone.emit('visibilitychange');
  await phone.wait();
  assert.equal(phone.storage.get(favorites), '["pk-2"]');
  assert.equal(phone.storage.get(costs), '{}');
  assert.equal(phone.storage.has(funds), false);
  assert.equal(JSON.parse(saved.get('sync')).items[funds][''].deleted, true);

  const legacy = browser(request, new Map([[keyStorage, key], [favorites, '["pk-1"]'], [funds, '1200000']]));
  legacy.start();
  await legacy.wait();
  assert.equal(legacy.storage.get(favorites), '["pk-2"]', 'old local data cannot revive a removed favorite');
  assert.equal(legacy.storage.has(funds), false);

  let release;
  phone.holdPut(new Promise(resolve => { release = resolve; }));
  phone.edit(funds, '5000000');
  await phone.advance(2000);
  phone.edit(funds, '6000000');
  release();
  await phone.wait();
  assert.equal(phone.storage.get(funds), '6000000', 'an older acknowledgment cannot overwrite a newer edit');
  await phone.advance(2000);
  assert.equal(JSON.parse(saved.get('sync')).items[funds][''].value, '6000000');

  const unconnected = browser(request);
  unconnected.start();
  unconnected.edit(funds, '8000000');
  await unconnected.advance(2000);
  assert.equal(unconnected.requests.length, 0);
  unconnected.storage.set(keyStorage, key);
  unconnected.sync.connectionChanged();
  await unconnected.wait();
  await unconnected.advance(2000);
  assert.equal(JSON.parse(saved.get('sync')).items[funds][''].value, '8000000');

  const olderReplica = JSON.parse(saved.get('sync'));
  delete olderReplica.items[results][pk2];
  saved.set('sync', JSON.stringify(olderReplica));
  phone.emit('visibilitychange');
  await phone.wait();
  await phone.advance(2000);
  assert.deepEqual(Object.keys(phone.requests.at(-1).body.items[results]), [pk2]);
  assert.equal(JSON.parse(saved.get('sync')).items[results][pk2].value.grade, 'PSA10');
}

async function quotaTests() {
  const { request, saved } = await fixture();
  const store = 'pokeka-store-prices-v1', id = '2026-12-19|カードラボ|pk-1';
  const phone = browser(request, new Map([[keyStorage, key]]));
  phone.start();
  await phone.wait();
  assert.equal(phone.statuses.at(-1), 'synced');
  phone.metaFull(true);
  phone.edit(store, JSON.stringify({ [id]: { price: 8900 } }));
  assert.equal(phone.statuses.at(-1), 'waiting');
  assert.equal(JSON.parse(phone.storage.get(store))[id].price, 8900);
  await phone.advance(5000);
  assert.deepEqual(phone.requests.map(row => row.method), ['GET']);
  phone.metaFull(false);
  await phone.advance(15000);
  assert.equal(JSON.parse(saved.get('sync')).items[store][id].value.price, 8900);
  assert.equal(phone.statuses.at(-1), 'synced');

  let release;
  phone.holdPut(new Promise(resolve => { release = resolve; }));
  phone.edit(store, JSON.stringify({ [id]: { price: 9000 } }));
  await phone.advance(2000);
  phone.metaFull(true);
  phone.edit(store, '{}');
  release();
  await phone.wait();
  assert.equal(phone.statuses.at(-1), 'waiting');
  assert.deepEqual(JSON.parse(phone.storage.get(store)), {});
  phone.metaFull(false);
  await phone.advance(15000);
  assert.equal(JSON.parse(saved.get('sync')).items[store][id].deleted, true);
  assert.equal(phone.statuses.at(-1), 'synced');
}

async function run() {
  const originalNow = Date.now;
  Date.now = () => now;
  try {
    await workerTests();
    await clientTests();
    await quotaTests();
    console.log('PASS personal sync record merges, tombstones, auth, CORS, size, debounce, offline retry and device-local keys');
  } finally { Date.now = originalNow; }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
