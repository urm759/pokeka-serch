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
const multiPlan = 'pk-4376';
const challengeOnly = 'pk-999999998';
const absent = 'pk-999999999';
valuePlan.challenge.candidates.push({ id: challengeOnly, name: '挑戦枠のテストカード' });

function element(tag = 'div') {
  const classes = new Set();
  return {
    classList: {
      contains: name => classes.has(name),
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
    },
    tagName: tag.toUpperCase(), dataset: {}, children: [], attributes: {}, hidden: false, value: '', open: false,
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) {
      for (const child of children) {
        if (typeof child === 'string') continue;
        child.parentElement = this;
        this.children.push(child);
      }
    },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    contains(node) { return this === node || this.children.some(child => child.contains(node)); },
    closest(selector) {
      for (let node = this; node; node = node.parentElement) {
        if (node.tagName === selector.toUpperCase()) return node;
      }
      return null;
    },
    addEventListener(type, listener) { this['on' + type] = listener; },
    scrollIntoView(options) { this.scrollOptions = options; },
  };
}

function page({ storage = new Map(), online = true, enabled = true, hash = '', cached = false, initialDigest = digest } = {}) {
  const events = new Map(), timers = new Map(), requests = [], timeline = [];
  const elements = Object.fromEntries(['meta', 'list', 'offline-banner', 'checks-key', 'checks-claim',
    'checks-connect', 'checks-forget', 'check-status', 'checked-cards', 'checked-list', 'checked-count',
    'holdings-list', 'holdings-market', 'holdings-retry'].map(id => [id, element()]));
  elements['checks-claim'].disabled = elements['checks-connect'].disabled = true;
  let buttons = [], time = now, timerId = 0, remote = {}, workerStatus, putResponse;
  let shownDigest = initialDigest;
  const headlineCards = [];
  const reportRows = new Map();
  Object.defineProperty(elements.list, 'innerHTML', {
    get() { return this.markup; },
    set(markup) {
      this.markup = markup;
      buttons = [];
      headlineCards.length = 0;
      reportRows.clear();
      this.replaceChildren();
      const stack = [this];
      // Track the report ancestors that can hold a check button or a jump target.
      const tags = /<(\/?)(section|details|li|div)\b([^>]*)>|<button type="button" class="check-toggle" data-check-id="([^"]+)" data-check-name="([^"]*)"(?: data-check-plan="([^"]*)")? aria-pressed="(true|false)">([^<]+)<\/button>|<span\b[^>]* data-card-id="([^"]+)"[^>]*>/g;
      for (const [, closing, tag, attrs, id, name, plan, pressed, label, cardId] of markup.matchAll(tags)) {
        if (closing) {
          stack.pop();
        } else if (tag) {
          const node = element(tag);
          node.id = attrs.match(/\sid="([^"]+)"/)?.[1] || '';
          for (const name of attrs.match(/\sclass="([^"]+)"/)?.[1].split(/\s+/) || []) {
            node.classList.toggle(name, true);
          }
          node.open = /\sopen(?:\s|$)/.test(attrs);
          stack.at(-1).append(node);
          stack.push(node);
          if (node.id.startsWith('sheet-')) reportRows.set(node.id, node);
          if (node.id === 'headline') {
            reportRows.set(node.id, node);
            node.querySelectorAll = selector => this.querySelectorAll(selector).filter(child => node.contains(child));
            Object.defineProperty(node, 'outerHTML', {
              set: replacement => { this.innerHTML = markup.replace(/<section id="headline"[\s\S]*?<\/section>/, () => replacement); },
            });
          }
        } else if (cardId && stack.at(-1).classList.contains('change-line')) {
          const card = element('span');
          card.dataset.cardId = cardId;
          stack.at(-1).append(card);
          headlineCards.push(card);
        } else if (id) {
          const button = Object.assign(element('button'), {
            dataset: { checkId: id, checkName: name, checkPlan: plan }, attributes: { 'aria-pressed': pressed }, textContent: label,
          });
          stack.at(-1).append(button);
          buttons.push(button);
        }
      }
    },
  });
  elements.list.querySelectorAll = selector => {
    if (selector === 'button[data-check-id]') return buttons;
    if (selector === '.change-line > span[data-card-id]') return headlineCards;
    throw new Error('Unexpected selector: ' + selector);
  };
  elements.list.querySelector = selector => {
    const id = selector.match(/^button\[data-check-id="([^"]+)"\]$/)?.[1];
    return buttons.find(button => button.dataset.checkId === id) || null;
  };
  const addEventListener = (event, callback) => events.set(event, [...events.get(event) || [], callback]);
  const document = { addEventListener, getElementById: id => elements[id] || reportRows.get(id), createElement: element, visibilityState: 'visible' };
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
  assert.match(html, /<section id="checked-cards" hidden>\s*<details>\s*<summary><h2>✓ をつけたカード<span id="checked-count"><\/span><\/h2><\/summary>\s*<ul id="checked-list"><\/ul>\s*<\/details>/,
    'the list starts folded and the count is in the summary');
  assert.doesNotMatch(html, /\.change-line:has\(/, 'checking a card never frames the headline line');
  const headlineDigest = structuredClone(digest);
  for (const profile of headlineDigest.profiles) {
    profile.gained = (profile.gained || []).filter(card =>
      profile.id === 'user-value' && ['pk-78744', 'pk-2242'].includes(card.id));
  }
  const headline = page({ initialDigest: headlineDigest });
  await settle();
  function headlinePair(page) {
    const spans = page.elements.list.querySelectorAll('.change-line > span[data-card-id]');
    const checkedSpan = spans.find(card => card.dataset.cardId === 'pk-78744');
    assert.ok(checkedSpan);
    const pair = spans.filter(card => card.parentElement === checkedSpan.parentElement);
    assert.deepEqual(pair.map(card => card.dataset.cardId), ['pk-78744', 'pk-2242']);
    return pair;
  }
  const [checkedSpan, uncheckedSpan] = headlinePair(headline);
  const line = checkedSpan.parentElement;
  const headlineButton = headline.buttons(checkedSpan.dataset.cardId).find(button => button.parentElement === line);
  await headline.toggle(headlineButton);
  assert.ok(checkedSpan.classList.contains('is-checked'));
  assert.ok(!uncheckedSpan.classList.contains('is-checked'));
  assert.ok(!line.classList.contains('is-checked'));
  const savedState = { cards: { 'pk-78744': { on: true, at: new Date(now).toISOString() } }, pending: [] };
  const savedHeadline = page({ initialDigest: headlineDigest, online: false,
    storage: new Map([[stateStorage, JSON.stringify(savedState)], [keyStorage, key]]) });
  await settle();
  assert.equal(savedHeadline.buttons('pk-78744')[0].attributes['aria-pressed'], 'true');
  assert.deepEqual(headlinePair(savedHeadline).map(card => card.classList.contains('is-checked')), [true, false],
    'saved checks highlight the headline after the holdings render replaces it');
  const remoteAt = new Date(now + 1000).toISOString();
  savedHeadline.setRemote({ 'pk-78744': { on: false, at: remoteAt }, 'pk-2242': { on: true, at: remoteAt } });
  savedHeadline.navigator.onLine = true;
  await savedHeadline.emit('online');
  await settle();
  assert.deepEqual(headlinePair(savedHeadline).map(card => card.classList.contains('is-checked')), [false, true]);
  assert.equal(savedHeadline.buttons('pk-78744')[0].attributes['aria-pressed'], 'false');
  assert.equal(savedHeadline.buttons('pk-2242')[0].attributes['aria-pressed'], 'true');
  await headline.toggle(headlineButton);
  assert.ok(!checkedSpan.classList.contains('is-checked'));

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
  assert.equal(first.elements['checked-count'].textContent, '（1枚）');
  const singleRow = first.elements['checked-list'].children[0];
  assert.equal(singleRow.children[0].tagName, 'A');
  assert.equal(singleRow.children[0].textContent, 'マリィ（マリィの練習） S-P 140');
  assert.equal(singleRow.children[0].href, '#sheet-' + candidate);
  assert.equal(singleRow.children.find(child => child.className === 'check-line').textContent.trim(), 'ギリギリライン ¥7,000');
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
  assert.equal(checkedRow.children[0].textContent, '別端末のカード');
  assert.equal(checkedRow.children[0].tagName, 'SPAN');
  assert.equal(checkedRow.children[0].href, undefined);
  assert.ok(!checkedRow.children.some(child => child.className === 'check-line'));
  assert.equal(checkedRow.children[1].textContent, '2026-12-22 ・ 今日は候補外');
  assert.equal(reloaded.elements['checked-cards'].hidden, false);
  reloaded.setRemote({ [candidate]: newer, [absent]: newer });
  await reloaded.emit('visibilitychange');
  await settle();
  assert.equal(reloaded.state().cards[candidate].on, true, 'the newer remote mark wins');
  assert.equal(reloaded.buttons(candidate)[0].textContent, '✓ 済み');
  assert.equal(reloaded.elements['checked-list'].children[0].children.find(child => child.className === 'check-outside').textContent, '2026-12-22');
  assert.equal(reloaded.elements['checked-count'].textContent, '（2枚）');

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
  await disabled.toggle(disabled.buttons(multiPlan)[0]);
  const multiRow = disabled.elements['checked-list'].children.find(row => row.children[0].href === '#sheet-' + multiPlan);
  assert.ok(multiRow);
  assert.equal(multiRow.children[0].textContent, 'ムサシとコジロウ 062/054');
  assert.equal(multiRow.children.find(child => child.className === 'check-line').textContent.trim(),
    'ギリギリライン プライオリティ ¥32,400 ／ バリュー ¥30,000');
  await disabled.toggle(disabled.buttons(multiPlan)[0]);

  const challengeButton = disabled.buttons(challengeOnly)[0];
  const fallbackRow = challengeButton.closest('li') || challengeButton.parentElement;
  const fallbackId = 'check-at-' + challengeOnly;
  await disabled.toggle(challengeButton);
  const fallbackLink = disabled.elements['checked-list'].children.find(row => row.children.at(-1).dataset.checkId === challengeOnly).children[0];
  assert.equal(fallbackLink.tagName, 'A');
  assert.equal(fallbackLink.href, '#' + fallbackId);
  assert.equal(fallbackRow.id, fallbackId);
  const enclosingDetails = fallbackRow.closest('details');
  assert.equal(enclosingDetails?.open, false, 'the destination starts folded');
  let prevented = false;
  fallbackLink.onclick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(enclosingDetails.open, true);
  assert.equal(fallbackRow.scrollOptions?.block, 'center');
  await disabled.toggle(challengeButton);

  disabled.setDigest({ profiles: [], generatedAt: '2026-12-22T10:00:00Z' });
  await disabled.emit('online');
  const departedRow = disabled.elements['checked-list'].children[0];
  assert.equal(departedRow.children[0].tagName, 'SPAN');
  assert.equal(departedRow.children[0].href, undefined);
  assert.ok(!departedRow.children.some(child => child.className === 'check-line'));
  assert.match(departedRow.children[1].textContent, /今日は候補外/);
  await disabled.toggle(disabled.elements['checked-list'].children[0].children[2]);
  assert.equal(disabled.elements['checked-cards'].hidden, true, 'a departed card can be unmarked from the retained list');
  assert.equal(disabled.elements['checked-count'].textContent, '（0枚）');
  console.log('PASS digest checks local-first, debounce, offline reload, merge, settings, fragment and checked list');
}

run().catch(error => { console.error(error); process.exitCode = 1; });

// Owner 12-21: the ticked list shows only the card name and its number.
{
  const assertName = require('node:assert/strict');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'digest.html'), 'utf8');
  const checkName = new Function(html.match(/function checkName\(full\)\{[\s\S]*?\n  \}/)[0] + ';return checkName;')();
  assertName.equal(checkName('ニンフィアVMAX CSR[S8b 232/184]'), 'ニンフィアVMAX 232/184');
  assertName.equal(checkName('マリィ（マリィの練習）: プロモ[S-P 140]'), 'マリィ（マリィの練習） S-P 140');
  assertName.equal(checkName('ビクティニ P [SV-P 288](プロモーションカード「とても長い説明」)'), 'ビクティニ SV-P 288');
  assertName.equal(checkName('ミュウV SR: SA[S8 106/100]'), 'ミュウV 106/100');
  assertName.equal(checkName('別端末のカード'), '別端末のカード');
  console.log('PASS ticked list short names');
}
