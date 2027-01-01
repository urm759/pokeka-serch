'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require.resolve('../digest.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const url = 'https://checks.invalid';
const key = 'fixture checks + passphrase';
const keyStorage = 'pokeka-checks-key-v1';
const stateStorage = 'pokeka-checks-v1';
const now = Date.parse('2026-12-21T17:00:00Z');
const candidate = 'pk-999999996';
const multiPlan = 'pk-999999997';
const challengeOnly = 'pk-999999998';
const absent = 'pk-999999999';

const candidateCard = { id: candidate, name: 'マリィ（マリィの練習）: プロモ[S-P 140]', buy: 6500, cap: 7000, profit: 1500 };
const multiPlanCard = { id: multiPlan, name: 'ムサシとコジロウ SR[SM10b 062/054]', buy: 28000, cap: 30000, profit: 6500 };
const digest = {
  generatedAt: new Date(now).toISOString(),
  profiles: [
    { id: 'user-value', name: 'マイ条件・バリュー', count: 2, candidates: [candidateCard, multiPlanCard] },
    {
      id: 'user-priority', name: 'マイ条件・プライオリティ', count: 1, candidates: [multiPlanCard],
      // A candidate in the same profile would take precedence over the challenge row.
      challenge: { count: 2, candidates: [candidateCard, { id: challengeOnly, name: '挑戦枠のテストカード' }] },
    },
  ],
  storeSheet: {
    rows: [
      { ...candidateCard, reach: true, limits: { stress: 7000 } },
      {
        ...multiPlanCard, reach: true,
        plans: [
          { plan: 'priority', label: 'プライオリティ', limits: { stress: 32400 } },
          { plan: 'value', label: 'バリュー', limits: { stress: 30000 } },
        ],
      },
    ],
  },
  aiPicks: {
    picks: [{
      ...candidateCard, profile: 'マイ条件・バリュー', group: 'flat', groupLabel: '動きが小さい',
      psa10: 12000, horizon: 30, psa10Outlook: 12000, change30: 0, change7: 0, trades30: 10,
      outlookProfit: 1500, downsideProfit: 1000, rate: 0.9, rateSource: 'このカード',
    }],
  },
};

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
  element('details').append(elements['checked-list']);
  let buttons = [], time = now, timerId = 0, remote = {}, workerStatus, putResponse;
  let shownDigest = initialDigest;
  const reportRows = new Map();
  Object.defineProperty(elements.list, 'innerHTML', {
    get() { return this.markup; },
    set(markup) {
      this.markup = markup;
      buttons = [];
      reportRows.clear();
      this.replaceChildren();
      const stack = [this];
      // Track the report ancestors that can hold a check button or a jump target.
      const tags = /<(\/?)(section|details|li|div)\b([^>]*)>|<button type="button" class="check-toggle" data-check-id="([^"]+)" data-check-name="([^"]*)"(?: data-check-plan="([^"]*)")? aria-pressed="(true|false)">([^<]+)<\/button>/g;
      for (const [, closing, tag, attrs, id, name, plan, pressed, label] of markup.matchAll(tags)) {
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
          if (/^(?:sheet|new-pack)-/.test(node.id)) reportRows.set(node.id, node);
          if (node.id === 'headline') {
            reportRows.set(node.id, node);
            Object.defineProperty(node, 'outerHTML', {
              set: replacement => { this.innerHTML = markup.replace(/<section id="headline"[\s\S]*?<\/section>/, () => replacement); },
            });
          }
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
    throw new Error('Unexpected selector: ' + selector);
  };
  const addEventListener = (event, callback) => events.set(event, [...events.get(event) || [], callback]);
  const document = { addEventListener, getElementById: id => elements[id] || reportRows.get(id) || elements['checked-list'].children.find(row => row.id === id), createElement: element, visibilityState: 'visible' };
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
  assert.match(html, /<section id="checked-cards" hidden>\s*<details>\s*<summary><h2>✓ をつけたカード<span id="checked-count"><\/span><\/h2><\/summary>\s*<p id="check-image-bar"><button id="check-image" type="button">画像で保存（店用）<\/button>[^\n]*<\/div>\s*<ul id="checked-list"><\/ul>\s*<\/details>/,
    'the list starts folded and the count is in the summary');
  assert.doesNotMatch(html, /is-checked|li:has\(> \.name > \.check-toggle/);
  assert.match(html, /\.store-sheet li:has\(> \.sheet-body > \.name > \.check-toggle\[aria-pressed="true"\]\)/);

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
  const markup = first.elements.list.innerHTML;
  for (const list of ['candidates', 'challenge', 'ai-picks', 'store-near']) {
    assert.ok(markup.includes(`data-card-list="${list}" data-card-id="${candidate}"`), `the card is rendered in ${list}`);
  }
  assert.equal(copies.length, 1, 'one check toggle even when the card appears in several lists');
  const buttons = first.elements.list.querySelectorAll('button[data-check-id]');
  assert.equal((markup.match(/class="check-toggle"/g)||[]).length, buttons.length);
  for (const button of buttons) {
    assert.equal(button.closest('li')?.id, 'sheet-' + button.dataset.checkId);
    assert.equal(button.closest('section')?.id, 'store-sheet');
  }
  assert.equal(copies[0].textContent, '✓ 買う予定');
  await first.toggle(copies[0]);
  assert.ok(copies.every(button => button.textContent === '✓ 済み' && button.attributes['aria-pressed'] === 'true'));
  assert.equal(first.state().cards[candidate].on, true);
  assert.deepEqual(first.state().pending, [candidate]);
  assert.equal(first.elements['checked-count'].textContent, '（1枚）');
  const singleRow = first.elements['checked-list'].children[0];
  assert.equal(singleRow.children[0].tagName, 'A');
  assert.equal(singleRow.children[0].textContent, 'マリィ（マリィの練習） プロモ S-P 140');
  assert.equal(singleRow.children[0].href, '#sheet-' + candidate);
  assert.equal(singleRow.children.find(child => child.className === 'check-line').textContent.trim(), 'ギリギリライン ¥7,000');
  // Owner 12-24: a ticked row on the sheet leads back to its line in the ticked list, and only a ticked one.
  assert.equal((markup.match(/<a class="check-back"[^>]* hidden>/g)||[]).length, buttons.length, 'no way back before a tick');
  const redrawn = page({ storage: new Map([[stateStorage, first.storage.get(stateStorage)]]) });
  await settle();
  const back = redrawn.elements.list.innerHTML.match(/<a class="check-back" href="#([^"]+)" data-check-back="([^"]+)">/);
  assert.deepEqual([back[1], back[2]], ['checked-' + candidate, candidate]);
  const listed = redrawn.elements['checked-list'].children[0];
  assert.equal(listed.id, back[1]);
  assert.equal(listed.closest('details').open, false);
  let stopped = false;
  redrawn.elements.list.onclick({ target: { closest: () => ({ dataset: { checkBack: candidate }, hash: '#' + back[1] }) },
    preventDefault() { stopped = true; } });
  assert.ok(stopped && listed.closest('details').open && listed.classList.contains('check-here'));
  assert.equal(listed.scrollOptions?.block, 'center');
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
  {
    // Owner 12-30「外れたになってるけど理由がない」: the ✓ list says since when and why a card is no longer a target.
    const told = structuredClone(digest), at = '2026-12-21T16:00:00Z';
    (told.storeSheet ||= {rows: []}).left = [{ id: absent, name: '外れたカード', at, why: '在庫のある店がなくなった', closed: at, end: 'PSA10の出品が多すぎる' }];
    const toldPage = page({ initialDigest: told, storage: new Map([[stateStorage, JSON.stringify({ cards: { [absent]: { on: true, at: newer.at } }, pending: [] })]]) });
    await settle();
    assert.equal(toldPage.elements['checked-list'].children[0].children[1].textContent, '2026-12-22 ・ 今日は候補外（12/22から・PSA10の出品が多すぎる）');
  }
  {
    // Owner 2027-01-01: a card of the new-pack section can be ticked too, and the list says it is a trial.
    const fresh = structuredClone(digest), id = 'pk-999999995';
    fresh.newPackWatch = [{ id, name: 'メガレックウザex MUR [M6 113/076](拡張パック)', psa10: 185000, shop: '店', shops: 4, change: 1.8, graded: [51, 100], offer: null,
      plans: [{ plan: 'priority', label: 'プライオリティ', line: 56500, profit: 33845, annual: 219.8, miss: -30827, buy: false }] }];
    const freshPage = page({ initialDigest: fresh });
    await settle();
    const [tick] = freshPage.buttons(id);
    assert.equal(tick.closest('section').id, 'new-pack');
    assert.equal(tick.closest('li').id, 'new-pack-' + id);
    await freshPage.toggle(tick);
    const [row] = freshPage.elements['checked-list'].children;
    assert.equal(row.children[0].href, '#new-pack-' + id);
    assert.equal(row.children.find(child => child.className === 'check-line').textContent.trim(), 'ギリギリライン ¥56,500');
    assert.match(row.children.find(child => child.className === 'check-outside').textContent, / ・ 新しいパック（お試し・2枚まで）$/);
    row.children[0].onclick({ preventDefault() {} });
    assert.equal(tick.closest('details').open, true, 'the folded section opens');
    assert.equal(tick.closest('li').scrollOptions?.block, 'center');
    // Once the card is in the store sheet, the sheet's own line counts and the trial note goes.
    fresh.storeSheet.rows.push({ id, name: fresh.newPackWatch[0].name, limits: { stress: 50000 } });
    const grown = page({ initialDigest: fresh, storage: new Map([[stateStorage, freshPage.storage.get(stateStorage)]]) });
    await settle();
    const [grownRow] = grown.elements['checked-list'].children;
    assert.equal(grownRow.children[0].href, '#sheet-' + id);
    assert.equal(grownRow.children.find(child => child.className === 'check-line').textContent.trim(), 'ギリギリライン ¥50,000');
    assert.doesNotMatch(grownRow.children.find(child => child.className === 'check-outside').textContent, /お試し/);
  }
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
  assert.equal(multiRow.children[0].textContent, 'ムサシとコジロウ SR 062/054');
  assert.equal(multiRow.children.find(child => child.className === 'check-line').textContent.trim(),
    'ギリギリライン プライオリティ ¥32,400 ／ バリュー ¥30,000');
  await disabled.toggle(disabled.buttons(multiPlan)[0]);

  const farDigest = structuredClone(digest);
  farDigest.storeSheet.rows.find(row => row.id === candidate).reach = false;
  const saved = { cards: {
    [candidate]: { on: true, at: new Date(now).toISOString() },
    [challengeOnly]: { on: true, at: new Date(now).toISOString() },
  }, pending: [] };
  const farPage = page({ initialDigest: farDigest, storage: new Map([[stateStorage, JSON.stringify(saved)]]) });
  await settle();
  assert.match(farPage.elements.list.innerHTML, new RegExp('data-card-list="challenge" data-card-id="' + challengeOnly + '"'));
  assert.equal(farPage.buttons(challengeOnly).length, 0);
  const [farCheck, challengeCheck] = farPage.elements['checked-list'].children;
  assert.equal(challengeCheck.children[0].tagName, 'SPAN');
  assert.equal(challengeCheck.children[0].href, undefined);
  assert.match(challengeCheck.children[1].textContent, /今日は候補外/);
  assert.equal(challengeCheck.children[2].className, 'check-remove');
  const farLink = farCheck.children[0];
  const farButton = farPage.buttons(candidate)[0];
  assert.equal(farButton.attributes['aria-pressed'], 'true');
  const farRow = farButton.closest('li');
  assert.equal(farLink.href, '#' + farRow.id);
  const enclosingDetails = farRow.closest('details');
  assert.equal(enclosingDetails?.open, false, 'the destination starts folded');
  let prevented = false;
  farLink.onclick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(enclosingDetails.open, true);
  assert.equal(farRow.scrollOptions?.block, 'center');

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

// Owner 12-21: the ticked list shows only the card name and its number. Owner 12-23: and its rarity.
{
  const assertName = require('node:assert/strict');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'digest.html'), 'utf8');
  const checkName = new Function(html.replace(/\r\n/g, '\n').match(/function checkName\(full\)\{[\s\S]*?\n  \}\n  function checkParts\(full\)\{[\s\S]*?\n  \}/)[0] + ';return checkName;')();
  for (const [full, shown] of [
    ['ニンフィアVMAX CSR[S8b 232/184]', 'ニンフィアVMAX CSR 232/184'],
    ['ゼクロムex BWR [SV11B 174/086](拡張パック「ブラックボルト」)', 'ゼクロムex BWR 174/086'],
    ['ミュウV SR: SA[S8 106/100]', 'ミュウV SR SA 106/100'],
    ['マリィ（マリィの練習）: プロモ[S-P 140]', 'マリィ（マリィの練習） プロモ S-P 140'],
    ['ビクティニ P [SV-P 288](プロモーションカード「とても長い説明」)', 'ビクティニ プロモ SV-P 288'],
    ['カナザワのピカチュウ: プロモ (マークなし) [S-P 147]', 'カナザワのピカチュウ プロモ S-P 147'],
    ['レックウザ: プロモ[XY-P 232/XY-P](プロモーションカード「XY-P」)', 'レックウザ プロモ 232/XY-P'],
    ['チャンピオンズフェスティバル 2015: プロモ[XY-P](プロモーションカード「XY-P」)', 'チャンピオンズフェスティバル 2015 プロモ'],
    ['マリィのプライド[SI 419/414]', 'マリィのプライド 419/414'],
    ['別端末のカード', '別端末のカード'],
  ]) assertName.equal(checkName(full), shown);
  console.log('PASS ticked list short names');
}
// Owner 12-24: the ticked cards as one picture for the shops: photo, name with rarity, number and the line with its profit and yearly capital efficiency.
{
  const check = require('node:assert/strict');
  const code = html.replace(/\r\n/g, '\n').match(/  function checkName\(full\)\{[\s\S]*?(?=\n  async function loadCheckPhotos)/)[0];
  const at = n => '2026-12-2' + n + 'T00:00:00Z';
  const state = {cards: {'pk-1': {on: true, at: at(1), name: 'ギラティナVSTAR UR[s12a 261/172](ハイクラスパック)'}, 'pk-2': {on: false, at: at(4), name: '外した'},
    'pk-3': {on: true, at: at(3), name: '今日は無いカード[S8 001/100]'}, 'pk-4': {on: true, at: at(2), name: 'ウッウ: プロモ[S-P 226]'}}};
  const lines = new Map([['pk-1', [{label: 'バリュー', stress: 21000, profit: 14310, annual: 90, loss: true}]], ['pk-4', [{label: 'バリュー', stress: 30000, profit: 9990, annual: 80}, {label: 'プライオリティ', stress: 40698, profit: 12000, annual: 120}]], ['pk-3', []]]);
  const page = new Function('checkState', 'checkLines', 'checkPhotos', 'checkHold', 'checkTrials', code + ';return {checkImageCards, wrapText, photoBox, imageLayout, drawCheckImage, IMAGE};')(state, lines, new Map([['pk-1', 'pk-9']]), new Map(), new Set(['pk-4']));
  const cards = page.checkImageCards();
  check.deepEqual(cards.map(c => [c.id, c.name, c.number, c.photo]), [['pk-4', 'ウッウ プロモ', 'S-P 226', 'pk-4'], ['pk-1', 'ギラティナVSTAR UR', '261/172', 'pk-9'],
    ['pk-3', '今日は無いカード', '001/100', 'pk-3']], 'best capital efficiency first, cards without a line last, unticked never');
  const wide = text => text.length * 10;
  check.deepEqual(page.wrapText(wide, 'あいうえお かきく', 50, 3), ['あいうえお', 'かきく']);
  check.deepEqual(page.wrapText(wide, 'あいうえGX HR', 50, 3), ['あいうえ', 'GX HR'], 'GX is never cut in two');
  check.deepEqual(page.wrapText(wide, 'あいうえおかきくけこさしすせそ', 50, 2), ['あいうえお', 'かきくけ…'], 'a long name never runs into the next card');
  const pixels = new Uint8Array(10 * 10 * 4).fill(255);
  for (let y = 1; y < 9; y++) for (let x = 2; x < 8; x++) pixels[(y * 10 + x) * 4] = 0;
  check.deepEqual(page.photoBox(pixels, 10, 10), [.2, .1, .6, .8], 'the blank margin is cut off');
  check.deepEqual(page.photoBox(new Uint8Array(400).fill(255), 10, 10), [0, 0, 1, 1], 'a photo that cannot be told apart is used whole');
  let scaled;
  const texts = [], images = [], context = {measureText: text => ({width: text.length * 20}), fillRect() {}, scale: size => { scaled = size; }, fillText: (text, x, y) => texts.push([text, x, y]), drawImage: (...a) => images.push(a.slice(1))};
  const canvas = {getContext: () => context};
  page.drawCheckImage(canvas, cards, new Map([['pk-1', {image: 'photo', x: 20, y: 10, width: 100, height: 140}]]), '買う予定 3枚', '2026/12/24 14:07 の金額');
  const drawn = texts.map(t => t[0]);
  for (const text of ['買う予定 3枚', '番号＝資金効率（年%）の順・青字＝ギリギリライン　2026/12/24 14:07 の金額', '261/172', '¥21,000', '¥40,698', '¥30,000', 'P', 'V', '+1.2万', '+0.9万', '年120%', '年80%', '利益 +1.4万', '年90%', 'PSA9 注意', '今日は対象外']) check.ok(drawn.includes(text), text);
  check.ok(drawn.indexOf('¥40,698') < drawn.indexOf('¥30,000'), 'the two plans are always in the same order');
  check.ok(drawn.indexOf('年120%') < drawn.indexOf('¥30,000'), 'each plan carries its own capital efficiency');
  check.equal(drawn.filter(t => /^年-?\d+%$/.test(t)).length, 3, 'one capital efficiency per line, none for a card without a line today');
  check.equal(drawn.filter(t => t === 'PSA9 注意').length, 1, 'the red warning only where PSA9 costs half the price or more');
  check.deepEqual(texts.filter(t => /^\d+$/.test(t[0])), [['1', 42, texts.find(t => t[0] === '1')[2]], ['2', 395, texts.find(t => t[0] === '1')[2]]], 'the place on each photo, none for a card without a line today');
  check.equal(drawn.filter(t => t === 'お試し2枚まで').length, 1, 'only the card of the new-pack section is marked as a trial');
  check.equal(drawn.filter(t => t === '画像なし').length, 2, 'a card without its photo is still listed');
  check.deepEqual(images.map(a => a.map(n => Math.round(n * 10) / 10)), [[20, 10, 100, 140, 373, 54, 124, 173.6]], 'the photo keeps its shape inside its place');
  check.equal(drawn.filter(t => t.startsWith('¥')).length, 3, 'no line today: no price at all');
  check.ok(Math.abs(canvas.width / scaled - 726) < 1, 'the canvas and the drawing use one scale');
  check.deepEqual([1, 14, 15, 30, 31, 56, 57].map(n => page.imageLayout(n).columns), [2, 2, 3, 3, 4, 4, 5], 'the largest cards that need no scrolling');
  const many = {getContext: () => context};
  for (const length of [1, 14, 30, 56, 100, 2000]) {
    page.drawCheckImage(many, Array.from({length}, () => cards[1]), new Map(), '', '');
    check.ok(many.height <= many.width * 2 + 2, 'one phone screen for ' + length + ' cards');
    check.ok(many.width * many.height <= 16777216, 'under the iPhone canvas limit');
  }
  console.log('PASS ticked cards picture');
}
