'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { webcrypto, createHash } = require('node:crypto');

class KV {
  values = new Map();

  async get(key, type) {
    const entry = this.values.get(key);
    if (!entry || entry.expires <= Date.now()) return null;
    return type === 'json' ? JSON.parse(entry.value) : entry.value;
  }

  async put(key, value, options) {
    const expires = options ? Date.now() + options.expirationTtl * 1000 : Infinity;
    this.values.set(key, { value, expires, options });
  }
}

async function run() {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  const code = fs.readFileSync(require.resolve('../cloudflare/checks-worker.js'));
  const { default: worker } = await import('data:text/javascript;base64,' + code.toString('base64'));
  const CHECKS = new KV();
  const originalNow = Date.now;
  let now = Date.parse('2026-12-21T12:00:00Z');
  Date.now = () => now;
  const passphrase = 'fixture passphrase';
  const site = 'https://urm759.github.io';
  const request = (path, { method = 'GET', key = passphrase, origin = site, body, headers = {} } = {}) => {
    if (key) headers.Authorization = 'Bearer ' + key;
    if (origin) headers.Origin = origin;
    if (body) headers['Content-Type'] = 'application/json';
    return worker.fetch(new Request('https://checks.invalid' + path, { method, headers, body }), { CHECKS });
  };
  const put = cards => request('/checks', { method: 'PUT', body: JSON.stringify({ cards }) });
  const get = () => request('/checks');
  try {
    assert.deepEqual(await (await request('/health', { key: null })).json(), { ok: true, claimed: false });
    assert.equal((await request('/claim', { method: 'POST', key: 'too short' })).status, 401);
    const firstClaims = await Promise.all([request('/claim', { method: 'POST' }), request('/claim', { method: 'POST' })]);
    assert.deepEqual(firstClaims.map(response => response.status).sort(), [201, 409]);
    assert.equal(await CHECKS.get('owner'), createHash('sha256').update(passphrase).digest('hex'));
    assert.equal((await request('/claim', { method: 'POST', key: 'different phrase' })).status, 409);
    assert.deepEqual(await (await request('/health', { key: null })).json(), { ok: true, claimed: true });
    assert.equal((await request('/checks', { key: 'incorrect passphrase' })).status, 401);

    const preflight = await request('/checks', { method: 'OPTIONS', key: null,
      headers: { 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization, content-type' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, PUT, POST, OPTIONS');
    assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Authorization, Content-Type');
    assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), null);
    for (const origin of ['https://urm759.github.io.invalid', 'http://localhost.invalid:8080', 'https://localhost:42', 'null']) {
      for (const method of ['GET', 'OPTIONS']) {
        const denied = await request('/checks', { method, origin });
        assert.equal(denied.status, 403);
        assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
      }
    }
    for (const origin of ['http://localhost:8080', 'http://127.0.0.1:8000']) {
      assert.equal((await request('/checks', { origin })).headers.get('Access-Control-Allow-Origin'), origin);
    }
    assert.equal((await get()).headers.get('Cache-Control'), 'no-store');

    const old = { on: true, at: '2026-12-21T10:00:00Z', name: 'カード', plan: 'value' };
    const off = { on: false, at: '2026-12-21T20:00:00+09:00' };
    assert.deepEqual(await (await put({ 'pk-1': old })).json(), { cards: { 'pk-1': old } });
    const concurrent = await Promise.all([put({ 'pk-1': off }), put({ 'x-2': old })]);
    assert.ok(concurrent.every(response => response.ok));
    assert.deepEqual(await (await put({ 'pk-1': old })).json(), { cards: { 'pk-1': off, 'x-2': old } });
    assert.deepEqual(await (await get()).json(), { cards: { 'pk-1': off, 'x-2': old } });
    assert.deepEqual(await (await put({ 'pk-1': { ...off, on: true } })).json(), { cards: { 'pk-1': off, 'x-2': old } });

    for (const cards of [
      { 'bad/id': old }, { 'pk-1\n': old }, { constructor: old },
      { 'pk-1': { ...old, unknown: 1 } }, { 'pk-1': { ...old, on: 1 } },
      { 'pk-1': { ...old, name: null } }, { 'pk-1': { ...old, at: 'yesterday' } },
      { 'pk-1': { ...old, at: '2026-02-30T00:00:00Z' } }, [],
    ]) assert.equal((await put(cards)).status, 400);
    for (const body of ['{', '{"cards":{},"unknown":1}', '{"foo":{}}']) {
      assert.equal((await request('/checks', { method: 'PUT', body })).status, 400);
    }
    const empty = JSON.stringify({ cards: {} });
    assert.equal((await request('/checks', { method: 'PUT', body: empty.padEnd(65536) })).status, 200);
    assert.equal((await request('/checks', { method: 'PUT', body: empty.padEnd(65537) })).status, 413);
    assert.equal((await request('/checks', { method: 'PUT', body: empty, headers: { 'Content-Length': '65537' } })).status, 413);
    assert.equal((await put(Object.fromEntries(Array.from({ length: 2001 }, (_, i) => ['pk-' + i, null])))).status, 413);

    const ip = '192.0.2.1';
    const wrongKey = () => request('/checks', { key: 'incorrect passphrase', headers: { 'CF-Connecting-IP': ip } });
    for (let i = 0; i < 20; i++) assert.equal((await wrongKey()).status, 401);
    const braked = await wrongKey();
    assert.equal(braked.status, 429);
    assert.equal(braked.headers.get('Retry-After'), '600');
    assert.equal((await get()).status, 200, 'other IPs work during the brake');
    const counter = CHECKS.values.get('fail:' + createHash('sha256').update(ip).digest('hex'));
    assert.equal(counter.options.expirationTtl, 600);
    now += 600 * 1000;
    assert.equal((await wrongKey()).status, 401);

    now += 180 * 24 * 60 * 60 * 1000;
    assert.deepEqual(await (await get()).json(), { cards: { 'x-2': old } });
    await put({});
    assert.deepEqual(await CHECKS.get('state', 'json'), { cards: { 'x-2': old } });
    CHECKS.values.delete('owner');
    assert.equal((await request('/claim', { method: 'POST', key: 'new fixture passphrase' })).status, 201);
    assert.deepEqual(await CHECKS.get('state', 'json'), { cards: { 'x-2': old } });
  } finally {
    Date.now = originalNow;
  }
  console.log('PASS checks worker claim, authentication, brake, merge, tombstones, validation and CORS');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
