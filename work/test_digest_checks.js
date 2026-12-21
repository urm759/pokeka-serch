'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require.resolve('../digest.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const digest = structuredClone(require('../data/daily-digest.json'));
const url = 'https://checks.invalid';
const key = 'fixture checks + passphrase';
const keyStorage = 'pokeka-checks-key-v1';
const stateStorage = 'pokeka-checks-v1';
const now = Date.parse('2026-12-21T17:00:00Z');
const valuePlan = digest.profiles.find(p => p.id === 'user-value');
const candidate = valuePlan.candidates[0].id;
const absent = 'pk-999999999';
valuePlan.challenge.candidates.push({ id: 'pk-999999998', name: '挑戦枠のテストカード' });

function element() {
  return {
    dataset: {}, children: [], attributes: {}, hidden: false, value: '',
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    contains(node) { return Boolean(node && this.children.includes(node)); },
  };
}

function page({ storage = new Map(), online = true, enabled = true, hash = '', cached = false } = {}) {
  const events = new Map(), timers = new Map(), requests = [], timeline = [];
  const elements = Object.fromEntries(['meta', 'list', 'offline-banner', 'checks-key', 'checks-claim',
    'checks-connect', 'checks-forget', 'check-status', 'checked-cards', 'checked-list'].map(id => [id, element()]));
  elements['checks-claim'].disabled = elements['checks-connect'].disabled = true;
  let buttons = [], time = now, timerId = 0, remote = {}, workerStatus, putResponse;
  let shownDigest = digest;
  Object.defineProperty(elements.list, 'innerHTML', {
    get() { return this.markup; },
    set(markup) {
      this.markup = markup;
      buttons = Array.from(markup.matchAll(/<button type="button" class="check-toggle" data-check-id="([^"]+)" data-check-name="([^"]*)"(?: data-check-plan="([^"]*)")? aria-pressed="(true|false)">([^<]+)<\/button>/g),
        ([, id, name, plan, pressed, label]) => Object.assign(element(), {
          dataset: { checkId: id, checkName: name, checkPlan: plan }, attributes: { 'aria-pressed': pressed }, textContent: label,
        }));
    },
  });
  elements.list.querySelectorAll = () => buttons;
  const addEventListener = (event, callback) => events.set(event, [...events.get(event) || [], callback]);
  const document = { addEventListener, getElementById: id => elements[id], createElement: element, visibilityState: 'visible' };
  const location = { hash, pathname: '/digest.html', search: '?test=1' };
  const navigator = { onLine: online };
  const fetch = async (target, options) => {
    if (target.startsWith('./data/daily-digest.json?ts=')) {
      return Response.json(shownDigest, { headers: cached ? { 'X-Digest-Saved-At': digest.generatedAt } : {} });
    }
    assert.ok(target === url + '/checks' || target === url + '/claim', 'only the mocked Worker may be called');
    timeline.push('fetch');
    requests.push({ target, ...options, body: options.body && JSON.parse(options.body) });
    if (!navigator.onLine) throw new Error('offline');
    if (workerStatus) return new Response(null, { status: workerStatus });
    if (target.endsWith('/claim')) return new Response(null, { status: 201 });
    if (options.method === 'PUT') {
      for (const [id, card] of Object.entries(JSON.parse(options.body).cards)) {
        if (!remote[id] || Date.parse(card.at) > Date.parse(remote[id].at)) remote[id] = card;
      }
      if (putResponse) await putResponse;
    }
    return Response.json({ cards: remote });
  };
  const code = script.replace(/const CHECKS_URL = '[^']*';/, `const CHECKS_URL = '${enabled ? url : ''}';`)
    .replace("import('./market-source-freshness.mjs')", 'marketSourceModule');
  vm.runInNewContext(code, {
    URL, TextEncoder, fetch, document, navigator, location, window: { addEventListener },
    marketSourceModule: Promise.resolve({ loadFrozenNote: () => '' }),
    history: { replaceState(_state, _title, path) { timeline.push(path); location.hash = ''; } },
    localStorage: { getItem: name => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, value),
      removeItem: name => storage.delete(name) },
    Date: class extends Date { static now() { return time; } },
    setTimeout(callback, delay) { timers.set(++timerId, { callback, at: time + delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  const emit = (type, event) => Promise.all((events.get(type) || []).map(callback => callback(event)));
  return {
    elements, requests, storage, timeline, location, navigator, document, emit,
    setRemote(cards) { remote = cards; }, setWorkerStatus(status) { workerStatus = status; },
    setDigest(value) { shownDigest = value; }, holdPut(promise) { putResponse = promise; },
    state() { return JSON.parse(storage.get(stateStorage)); },
    buttons(id) { return buttons.filter(button => button.dataset.checkId === id); },
    toggle(button) { return emit('click', { target: { closest: selector => selector === 'button[data-check-id]' ? button : null } }); },
    async advance(ms) {
      time += ms;
      for (const [id, timer] of timers) {
        if (timer.at <= time) { timers.delete(id); timer.callback(); }
      }
      await settle();
    },
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

async function run() {
  const first = page({ hash: '#checks-key=' + encodeURIComponent(key) });
  await settle();
  assert.equal(first.storage.get(keyStorage), key);
  assert.equal(first.location.hash, '');
  assert.deepEqual(first.timeline, ['/digest.html?test=1', 'fetch'], 'the fragment disappears before sync');
  assert.equal(first.requests[0].headers.Authorization, 'Bearer ' + key);
  assert.equal(first.requests[0].cache, 'no-store');
  assert.equal(first.requests[0].credentials, 'omit');
  assert.match(first.elements['check-status'].textContent, /^最終同期 \d\d:\d\d$/);

  const copies = first.buttons(candidate);
  assert.ok(copies.length > 1, 'the same card is shown in multiple lists');
  const markup = first.elements.list.innerHTML;
  for (const list of ['candidates', 'challenge', 'ai-picks', 'store-near']) {
    assert.ok(new RegExp('data-card-list="' + list + '"[^>]*>(?:(?!</li>).)*data-check-id=').test(markup), `✓ on ${list}`);
  }
  assert.ok(/data-card-list="headline-gained"(?:(?!<\/div>).)*data-check-id=/.test(markup), '✓ on headline gained cards');
  assert.equal(copies[0].textContent, '✓ 買う予定');
  await first.toggle(copies[0]);
  assert.ok(copies.every(button => button.textContent === '✓ 済み' && button.attributes['aria-pressed'] === 'true'));
  assert.equal(first.state().cards[candidate].on, true);
  assert.deepEqual(first.state().pending, [candidate]);
  await first.advance(999);
  assert.equal(first.requests.length, 1);
  await first.advance(1);
  assert.equal(first.requests[1].method, 'PUT');
  assert.deepEqual(first.requests[1].body, { cards: { [candidate]: first.state().cards[candidate] } });
  assert.deepEqual(first.state().pending, []);

  first.navigator.onLine = false;
  await first.toggle(copies[0]);
  await first.advance(1000);
  assert.equal(first.requests.length, 2, 'offline toggle causes no request');
  assert.equal(first.state().cards[candidate].on, false);
  const reloaded = page({ storage: first.storage, online: false, cached: true });
  await settle();
  assert.equal(reloaded.elements['offline-banner'].hidden, false);
  assert.equal(reloaded.buttons(candidate)[0].textContent, '✓ 買う予定');
  assert.deepEqual(reloaded.state().pending, [candidate]);
  reloaded.navigator.onLine = true;
  await reloaded.emit('online');
  await settle();
  assert.deepEqual(reloaded.requests.map(request => request.method), ['PUT']);
  assert.equal(reloaded.requests[0].body.cards[candidate].on, false);
  assert.deepEqual(reloaded.state().pending, []);

  const older = { on: true, at: '2026-12-20T00:00:00Z' };
  const newer = { on: true, at: '2026-12-22T00:00:00Z', name: '別端末のカード' };
  reloaded.setRemote({ [candidate]: older, [absent]: newer });
  reloaded.document.visibilityState = 'hidden';
  await reloaded.emit('visibilitychange');
  assert.equal(reloaded.requests.length, 1);
  reloaded.document.visibilityState = 'visible';
  await reloaded.emit('visibilitychange');
  await settle();
  assert.equal(reloaded.state().cards[candidate].on, false, 'a remote older mark cannot replace a local tombstone');
  const checkedRow = reloaded.elements['checked-list'].children[0];
  assert.equal(checkedRow.children[0], '別端末のカード ');
  assert.equal(checkedRow.children[1].textContent, '2026-12-22 ・ 今日は候補外');
  assert.equal(reloaded.elements['checked-cards'].hidden, false);
  reloaded.setRemote({ [candidate]: newer, [absent]: newer });
  await reloaded.emit('visibilitychange');
  await settle();
  assert.equal(reloaded.state().cards[candidate].on, true, 'the newer remote mark wins');
  assert.equal(reloaded.buttons(candidate)[0].textContent, '✓ 済み');
  assert.equal(reloaded.elements['checked-list'].children[0].children[1].textContent, '2026-12-22');

  let finishPut;
  reloaded.holdPut(new Promise(resolve => { finishPut = resolve; }));
  await reloaded.toggle(reloaded.buttons(candidate)[0]);
  await reloaded.advance(1000);
  assert.equal(reloaded.requests.at(-1).method, 'PUT');
  await reloaded.toggle(reloaded.buttons(candidate)[0]);
  finishPut();
  await settle();
  assert.equal(reloaded.state().cards[candidate].on, true, 'an acknowledgement leaves a newer local edit pending');
  assert.deepEqual(reloaded.state().pending, [candidate]);
  await reloaded.advance(1000);
  assert.equal(reloaded.requests.at(-1).body.cards[candidate].on, true);

  const settings = page();
  await settle();
  assert.equal(settings.requests.length, 0);
  settings.elements['checks-key'].value = key;
  settings.setWorkerStatus(401);
  await settings.elements['checks-connect'].onclick();
  assert.equal(settings.elements['check-status'].textContent, '合言葉が違います');
  assert.deepEqual(settings.requests.map(request => request.method), ['GET']);
  settings.setWorkerStatus(null);
  settings.elements['checks-key'].value = key;
  await settings.elements['checks-claim'].onclick();
  assert.deepEqual(settings.requests.map(request => request.method), ['GET', 'POST', 'GET']);
  settings.elements['checks-forget'].onclick();
  await settings.emit('online');
  assert.equal(settings.storage.has(keyStorage), false);
  assert.equal(settings.requests.length, 3);

  const disabled = page({ enabled: false, storage: new Map([[keyStorage, key]]), cached: true });
  await settle();
  assert.match(disabled.elements['check-status'].textContent, /共有先は準備中/);
  assert.equal(disabled.elements['checks-connect'].disabled, true);
  await disabled.toggle(disabled.buttons(candidate)[0]);
  await disabled.advance(2000);
  await disabled.emit('online');
  assert.equal(disabled.requests.length, 0);
  assert.equal(disabled.state().cards[candidate].on, true, 'local checks work with no published Worker URL');
  disabled.setDigest({ profiles: [], generatedAt: '2026-12-22T10:00:00Z' });
  await disabled.emit('online');
  assert.match(disabled.elements['checked-list'].children[0].children[1].textContent, /今日は候補外/);
  await disabled.toggle(disabled.elements['checked-list'].children[0].children[2]);
  assert.equal(disabled.elements['checked-cards'].hidden, true, 'a departed card can be unmarked from the retained list');
  console.log('PASS digest checks local-first, debounce, offline reload, merge, settings, fragment and checked list');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
