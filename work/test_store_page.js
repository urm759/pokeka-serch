'use strict';
// 12-26 利用者「どのカードの情報が欲しいかは君が選ぶ、店舗に行ったら入力するから簡単な方法がいい」→ store.html（店で入力）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const root = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'store.html'), 'utf8');
const { efficiency } = require('../exploration-metrics.js');
const STORAGE = 'pokeka-store-prices-v1', SHOPS = 'pokeka-store-shops-v1';
const NOW = Date.parse('2026-12-26T05:00:00Z');

const DAYS = { priority: 80, value: 122 }, FEE = { priority: 12825, value: 5825 }, LABEL = { priority: 'プライオリティ', value: 'バリュー' };
const at = (plan, line, profit, price = line) => efficiency({ expectedSale: line + FEE[plan] + profit }, price, FEE[plan], 0, DAYS[plan] - 10, 7, 3);
const plan = (key, line, profit) => ({ plan: key, label: LABEL[key], minimumBuy: 5400, limits: { stress: line },
  stressProfit: profit, stressRoi: at(key, line, profit).roi, stressAnnual: at(key, line, profit).annual });
const row = (id, profit, more = {}) => ({ id, name: `カード${id} SR: SA[SM8 1/95](拡張パック「超爆インパクト」)`, psa10: 60000, risks: [], plans: [plan('value', 10000, profit)], ...more });
const above = { shopNow: { price: 12000, store: '晴れる屋2状態A' } };
const rows = [
  ...[1, 2, 3, 4, 5].map(i => row('pk-1' + i, 9000 - i * 100, above)),
  ...[1, 2, 3, 4].map(i => row('pk-2' + i, 8000 - i * 100)),
  row('pk-31', 20000, { buyNow: { plans: ['value'] }, shopNow: { price: 9000, store: 'カードラボ' } }),
  row('pk-41', 30000, { risks: ['サイト判定は見送り'] }),
];
const left = [1, 2, 3].map(i => ({ id: 'pk-5' + i, name: 'カード5' + i, price: 11000,
  plans: [{ plan: 'value', label: 'バリュー', line: 10000, minimumBuy: 5400, profit: 7000 - i, annual: 100 - i }] }))
  .concat({ id: 'pk-59', name: '条件に届かなくなったカード' });

async function open({ storage = new Map(), sheet = { rows, left }, offline = false, now = NOW, generatedAt = NOW } = {}) {
  const nodes = {}, changed = [], clock = { now }, doc = {};
  const node = id => nodes[id] ||= { innerHTML: '', textContent: '', value: '', hidden: false, on: {}, children: [],
    addEventListener(name, fn) { this.on[name] = fn; }, contains: () => false, focus() {}, setAttribute(k, v) { this[k] = v; } };
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [clock.now])); } static now() { return clock.now; } }
  let onSync, onStatus;
  node('more').hidden = true;
  const context = { console, Math, Number, String, Object, Array, Set, Map, JSON, Error, Date: FixedDate,
    document: Object.assign(doc, { getElementById: node, activeElement: null, visibilityState: 'visible', addEventListener(name, fn) { this[name] = fn; } }), window: { addEventListener() {} },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    PokekaSync: { changed: key => changed.push(key), start(fn, options) { onSync = fn; onStatus = options.status; } },
    fetch: async () => { if (offline) throw Error('offline'); return { ok: true, json: async () => ({ generatedAt: new Date(generatedAt).toISOString(), storeSheet: sheet }) }; } };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  await new Promise(resolve => setImmediate(resolve));
  const shown = () => [...nodes.cards.innerHTML.matchAll(/<li data-id="([^"]+)"/g)].map(m => m[1]);
  // One list row as the handlers see it.
  const line = id => {
    const parts = { '.result': { innerHTML: '' }, '[data-act=none]': { setAttribute(k, v) { this[k] = v; } }, '[data-act=more]': {}, '.name': { textContent: 'カード' } };
    const li = { dataset: { id }, querySelector: s => parts[s],
      querySelectorAll: () => Object.keys(parts).filter(k => /^sale\d/.test(k)).map(k => parts[k]) }, html = () => parts['.result'].innerHTML;
    const field = kind => parts[kind] ||= { value: '', dataset: { slot: kind }, closest: () => li, matches: () => true };
    return { parts, field, li,
      type(text, settled = true, kind = 'price') { field(kind).value = text; nodes.cards.on[settled ? 'change' : 'input']({ target: field(kind) }); return html(); },
      press(act, kind) { nodes.cards.on.click({ target: { closest: () => ({ dataset: { act, slot: kind }, closest: () => li, insertAdjacentHTML(place, markup) { const slot = markup.match(/data-slot="(\w+)"/)[1]; field(slot); this.previousElementSibling = { querySelector: () => ({ focus() { li.focused = slot; } }) }; } }) } }); return html(); } };
  };
  return { nodes, storage, changed, clock, shown, line, sync: keys => onSync(new Set(keys)), status: s => onStatus(s),
    leave: (field, relatedTarget = null) => nodes.cards.on.focusout?.({ target: field, relatedTarget }),
    look: state => { doc.visibilityState = state; doc.visibilitychange(); },
    // Cards filled in as 「なかった」 by the page itself are looked at on their own, in the tests made for them.
    all: () => JSON.parse(storage.get(STORAGE) || '{}'),
    saved: () => Object.fromEntries(Object.entries(JSON.parse(storage.get(STORAGE) || '{}')).filter(([, r]) => !r.auto)), shop: name => nodes.shops.on.click({ target: { closest: () => ({ dataset: { shop: name } }) } }),
    tap: (id, dataset = {}) => nodes[id].on.click({ target: { closest: () => ({ dataset }) } }),
    find: text => { nodes['shop-name'].value = text; nodes['shop-name'].on.input(); } };
}

test('nothing is asked before the shop is tapped, and then the site has picked eight cards', async () => {
  const p = await open();
  assert.equal(p.nodes.entry.hidden, true);
  for (const name of ['晴れる屋2', 'カードラボ', 'トレカキャンプ']) assert(p.nodes.shops.innerHTML.includes(`data-shop="${name}" aria-pressed="false"`), name);
  p.shop('カードラボ');
  assert.equal(p.nodes.entry.hidden, false);
  assert.match(p.nodes.shops.innerHTML, /data-shop="カードラボ" aria-pressed="true"/);
  // 店で安ければ 3・在庫なし 3・表から外れた 2。確認が先のカード・条件に届かないカードは選ばない。
  assert.deepEqual(p.shown().sort(), ['pk-11', 'pk-12', 'pk-13', 'pk-21', 'pk-22', 'pk-23', 'pk-51', 'pk-52']);
  assert(!p.nodes.cards.innerHTML.includes('超爆インパクト') && p.nodes.cards.innerHTML.includes('カードpk-11 SR SA 1/95'));
});

test('ticked cards come first and a short sheet is filled up', async () => {
  const ticks = new Map([['pokeka-checks-v1', JSON.stringify({ cards: { 'pk-15': { on: true }, 'pk-14': { on: false } }, pending: [] })]]);
  const p = await open({ storage: ticks });
  p.shop('カードラボ');
  assert(p.shown().includes('pk-15') && !p.shown().includes('pk-14'));
  const few = await open({ sheet: { rows: [rows[0], rows[9], rows[5]] } });
  few.shop('カードラボ');
  assert.deepEqual(few.shown().sort(), ['pk-11', 'pk-21', 'pk-31']);
});

test('the price typed shows profit and efficiency by the formula of the site', async () => {
  const p = await open();
  p.shop('カードラボ');
  const card = p.line('pk-11'), check = (price, html) => {
    const expected = at('value', 10000, 8900, price);
    assert(html.includes('¥' + Math.round(8900 + 10000 - price).toLocaleString('ja-JP')), html);
    assert(html.includes('年' + Math.round(expected.annual) + '%'), html);
  };
  const under = card.type('８,０００'); check(8000, under); assert.match(under, /✓ ライン以下/);
  assert.equal(card.field('price').value, '8,000');
  const over = card.type('12500'); check(12500, over); assert.match(over, /美品 ¥12,500 あと20%引き/);
  assert.match(card.type('3000'), /下限 ¥5,400 未満・安い理由を確認/);
  assert.match(card.type('30000'), /class="loss">−¥/);
});

test('two plans: the better one at that price is named', async () => {
  const both = row('pk-61', 0, { ...above, plans: [plan('priority', 11000, 9000), plan('value', 10000, 9000)] });
  const p = await open({ sheet: { rows: [both] } });
  p.shop('カードラボ');
  assert.match(p.line('pk-61').type('10500'), /美品 ¥10,500 ✓ ライン以下<\/b>.*<\/span><span>プライオリティ /);
  const value = at('value', 10000, 9000, 9000).annual, priority = at('priority', 11000, 9000, 9000).annual;
  assert.match(p.line('pk-61').type('9000'), new RegExp('<span>' + (value > priority ? 'バリュー' : 'プライオリティ') + ' '));
});

test('one record per day, shop and card, with what the site said then', async () => {
  const p = await open();
  p.shop('カードラボ');
  const card = p.line('pk-11'), key = '2026-12-26|カードラボ|pk-11';
  card.type('9', false); assert.deepEqual(p.saved(), {}, 'a half-typed price is not kept');
  card.type('9800', false); assert.equal(p.saved()[key].price, 9800, 'kept while typing, in case the phone is locked');
  assert.match(p.nodes.saved.innerHTML, /✓ [^<]+ を保存<\/b>・<span>今日 値段 1枚<\/span>・<span>なかった 0枚/, 'the card just typed is named');
  assert.deepEqual(p.changed, [], 'sent only when the price is finished');
  card.type('9800'); assert.deepEqual(p.changed, [STORAGE]);
  const { lines, online, group, psa10 } = p.saved()[key];
  assert.deepEqual({ lines, online, group, psa10 }, { lines: [{ plan: 'value', line: 10000 }], online: 12000, group: 'shop', psa10: 60000 });
  assert.equal(card.parts['[data-act=none]'].hidden, true);
  const shown = card.parts['.result'].innerHTML; card.parts['.result'].innerHTML = shown + ' ';
  card.type('9800'); assert.equal(card.parts['.result'].innerHTML, shown + ' ', 'the row is not repainted while its button is being tapped');
  card.parts['.result'].innerHTML = shown;
  card.press('bought', 'price'); assert.equal(p.saved()[key].bought, true);
  assert.match(p.nodes['history-list'].innerHTML, /カードラボ<\/b> 美品 1件（ライン以下 1件）・特価品 0枚・買った 1枚・なかった 7件<br>美品の真ん中は ラインより 2%安い/);
  card.type(''); assert.match(card.press('none'), /なかった/);
  assert.deepEqual([p.saved()[key].price, p.saved()[key].sales, p.saved()[key].none], [null, [], true]);
  card.press('none'); assert.deepEqual(p.saved(), {}, 'a second tap takes it back');
  card.type('9800'); card.type(''); assert.deepEqual(p.saved(), {}, 'an emptied price is taken back');
  assert.equal(p.nodes.history.hidden, true);
});

test('a card seen today stays in the list, and rests for two weeks in that shop only', async () => {
  const p = await open();
  p.shop('カードラボ'); p.line('pk-11').type('9800');
  p.shop('カードラボ'); assert(p.shown().includes('pk-11'));
  assert(!p.nodes.shops.innerHTML.includes('トレカキャンプ'), 'the list of shops is put away once one is chosen');
  p.nodes.shops.on.click({ target: { closest: () => ({ dataset: { change: '' } }) } });
  assert(p.nodes.shops.innerHTML.includes('トレカキャンプ'));
  const same = await open({ storage: p.storage });
  assert.equal(same.nodes.entry.hidden, false, 'the shop of today is still chosen after a reload');
  assert.match(same.nodes.cards.innerHTML, /value="9,800"/);
  const next = async days => {
    const key = new Date(NOW + 9 * 3600000 - days * 86400000).toISOString().slice(0, 10) + '|カードラボ|pk-11';
    const q = await open({ storage: new Map([[STORAGE, JSON.stringify({ [key]: { at: new Date(NOW - days * 86400000).toISOString(), price: 9800 } })]]) });
    assert.equal(q.nodes.entry.hidden, true, 'another day asks for the shop again');
    q.shop('カードラボ'); const there = q.shown(); q.shop('晴れる屋2');
    return [there.includes('pk-11'), there.length, q.shown().includes('pk-11')];
  };
  assert.deepEqual(await next(14), [false, 8, true]);
  assert.deepEqual(await next(15), [true, 8, true]);
});

test('a shop of the owner\'s own becomes a button, and other cards can be added', async () => {
  const p = await open();
  p.tap('shops', { other: '' });
  assert.equal(p.nodes.more.hidden, false);
  p.find(' まちの｜カード屋 ');
  assert.equal(p.nodes['shop-new'].textContent, '＋「まちの カード屋」を足して選ぶ', 'the separator of the key never gets into a name');
  p.tap('shop-new');
  assert.match(p.nodes.shops.innerHTML, /data-shop="まちの カード屋" aria-pressed="true"/);
  assert(p.changed.includes(SHOPS), 'the list is shared');
  p.line('pk-12').type('9900');
  const again = await open({ storage: p.storage, now: NOW + 86400000 });
  assert.match(again.nodes.shops.innerHTML, /^<button type="button" data-shop="まちの カード屋"/, 'the shops used come first');
  p.nodes.search.value = 'カードｐｋ14';
  p.nodes.search.on.input();
  assert.match(p.nodes.found.innerHTML, /data-add="pk-14"/);
  p.nodes.found.on.click({ target: { closest: () => ({ dataset: { add: 'pk-14' } }) } });
  assert.equal(p.shown().at(-1), 'pk-14');
});

test('card search finds the number with or without separators and a name with its number', async () => {
  const blue = row('pk-blue', 7000, { ...above, name: 'ブルーの探索 SR[SM9b 061/054]' });
  const p = await open({ sheet: { rows: [...rows, blue], left } });
  p.shop('カードラボ');
  for (const query of ['061054', '061/054', '０６１／０５４', '061‑054', 'ブルーの探索 061', 'ブルーの探索 SR', 'SM9b 061/054']) {
    p.nodes.search.value = query;
    p.nodes.search.on.input();
    assert.match(p.nodes.found.innerHTML, /data-add="pk-blue"/, query);
  }
  p.nodes.search.value = 'ブルーの探索 999';
  p.nodes.search.on.input();
  assert.doesNotMatch(p.nodes.found.innerHTML, /data-add="pk-blue"/);
});

test('clean and marked-down cards have their own price and their own 買った', async () => {
  const p = await open();
  p.shop('カードラボ');
  const card = p.line('pk-11'), key = '2026-12-26|カードラボ|pk-11';
  assert.match(p.nodes.cards.innerHTML, /<label>美品<input class="price" data-slot="price"[^>]*><\/label><label>特価品<input class="price" data-slot="sale0"/);
  card.type('11000');
  const both = card.type('8000', true, 'sale0');
  assert.match(both, /美品 ¥11,000 あと10%引き/);
  assert.match(both, /特価品 ¥8,000 ✓ ライン以下.*PSA10の率が美品と同じなら/);
  assert.equal((both.match(/>買った</g) || []).length, 2);
  card.press('bought', 'sale0');
  assert.deepEqual([p.saved()[key].price, p.saved()[key].bought, p.saved()[key].sales], [11000, undefined, [{ price: 8000, bought: true }]]);
  assert.match(p.nodes['history-list'].innerHTML, /美品 1件（ライン以下 0件）・特価品 1枚・買った 1枚・なかった 7件<br>美品の真ん中は ラインより 10%高い<br>特価品の真ん中は ラインより 20%安い/);
  assert(!card.type('').includes('美品 ¥'), 'one price can be taken back alone');
  assert.deepEqual([p.saved()[key].price, p.saved()[key].sales[0].price], [null, 8000]);
  card.type('', true, 'sale0'); assert.deepEqual(p.saved(), {});
});

test('several marked-down copies of one card, each with its price', async () => {
  const p = await open();
  p.shop('カードラボ');
  const card = p.line('pk-11'), key = '2026-12-26|カードラボ|pk-11', more = () => card.parts['[data-act=more]'].hidden;
  card.type('8000', true, 'sale0'); assert.equal(more(), false);
  card.press('more'); assert.equal(card.li.focused, 'sale1');
  card.type('8000', true, 'sale1');
  card.press('more'); card.type('12500', true, 'sale2');
  assert.equal((card.press('bought', 'sale1').match(/>買った</g) || []).length, 3);
  assert.deepEqual(p.saved()[key].sales.map(s => [s.price, !!s.bought]), [[8000, false], [8000, true], [12500, false]]);
  assert.equal(p.saved()[key].price, null);
  assert.match(p.nodes['history-list'].innerHTML, /美品 0件（ライン以下 0件）・特価品 3枚・買った 1枚/);
  const html = card.type('', true, 'sale0');
  assert.equal(more(), true, 'the emptied field is used first');
  assert.deepEqual([...html.matchAll(/特価品 ¥([\d,]+) /g)].map(m => m[1]), ['8,000', '12,500']);
  assert.equal((html.match(/<small>/g) || []).length, 1, 'the note is said once');
  assert.match(html, /data-slot="sale1" aria-pressed="true"/, 'the other copies keep their own 買った');
  const again = await open({ storage: p.storage }), row = again.nodes.cards.innerHTML.split('<li ').find(part => part.includes('"pk-11"'));
  assert.deepEqual([...row.matchAll(/<input class="price" data-slot="(\w+)"[^>]*value="([^"]*)"/g)].map(m => [m[1], m[2]]), [['price', ''], ['sale0', ''], ['sale1', '8,000'], ['sale2', '12,500']]);
});

test('the owner\'s list of branches: the usual ones first, the rest by chain, found by name, added and removed', async () => {
  const list = Object.fromEntries([...Array.from({ length: 9 }, (_, i) => ['見本堂 ' + (i + 1) + '号店', { n: 9 - i }]), ['ひとつ屋', { n: 0 }], ['Two word 東店', { n: 0 }], ['Two word 西店', { n: 0 }]]);
  const p = await open({ storage: new Map([[SHOPS, JSON.stringify(list)]]) });
  const names = html => [...html.matchAll(/data-shop="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(names(p.nodes.shops.innerHTML), Array.from({ length: 8 }, (_, i) => '見本堂 ' + (i + 1) + '号店'), 'bought at most often');
  p.tap('shops', { other: '' });
  assert.match(p.nodes.chains.innerHTML, /<details><summary>見本堂 9店<\/summary>/);
  assert.match(p.nodes.chains.innerHTML, /<summary>Two word 2店<\/summary>/);
  assert(p.nodes.chains.innerHTML.endsWith('>ひとつ屋</button></div>') && !p.nodes.chains.innerHTML.includes('トレカキャンプ'));
  p.find('見本堂９'); assert.deepEqual(names(p.nodes.chains.innerHTML), ['見本堂 9号店']);
  p.find('ひとつ屋'); assert.equal(p.nodes['shop-new'].hidden, true, 'a shop on the list is not offered again');
  p.find('');
  p.tap('shop-remove'); assert.match(p.nodes.chains.innerHTML, />✕ ひとつ屋</);
  p.tap('chains', { shop: 'ひとつ屋' }); assert(!p.nodes.chains.innerHTML.includes('ひとつ屋'));
  p.tap('shop-remove');
  p.tap('chains', { shop: '見本堂 9号店' });
  assert.match(p.nodes.shops.innerHTML, /data-shop="見本堂 9号店" aria-pressed="true"/);
  assert.equal(p.nodes.entry.hidden, false);
  // Without a list of one's own the first shop added keeps the general chains.
  const fresh = await open(); fresh.tap('shops', { other: '' }); fresh.find('新しい店'); fresh.tap('shop-new');
  assert(JSON.parse(fresh.storage.get(SHOPS))['晴れる屋2'] && JSON.parse(fresh.storage.get(SHOPS))['新しい店']);
});

// 12-28 利用者「金額を入力したら、他金額入力がなかったら自動的になかったにする」「ピックアップされてるやつ」
test('one price fills the picked cards left empty as なかった, and only those', async () => {
  const p = await open(), auto = () => Object.entries(p.all()).filter(([, r]) => r.auto).map(([k]) => k.split('|')[2]).sort();
  p.shop('カードラボ'); const picked = p.shown();
  p.line('pk-11').press('none'); assert.deepEqual(auto(), [], 'a card not found says nothing about the others');
  p.line('pk-12').type('9900', false); assert.deepEqual(auto(), [], 'not while a price is being typed');
  p.line('pk-12').type('9900');
  assert.deepEqual(auto(), picked.filter(id => !['pk-11', 'pk-12'].includes(id)).sort());
  assert.deepEqual(p.changed.slice(-1), [STORAGE]);
  const filledIn = p.all()['2026-12-26|カードラボ|pk-13'];
  assert.deepEqual([filledIn.none, filledIn.price, filledIn.lines], [true, null, [{ plan: 'value', line: 10000 }]]);
  assert.match(p.nodes.saved.innerHTML, /値段 1枚<\/span>・<span>なかった 7枚/);
  p.shop('カードラボ');
  const row = p.nodes.cards.innerHTML.split('<li ').find(part => part.includes('"pk-13"'));
  assert.match(row, /data-act="none" aria-pressed="true"/);
  assert(!row.includes('この店には なかった'), 'no new line of text: the rows must not move under the finger');
  // A price typed later takes its place, one emptied goes back, and a card not looked for can be left out.
  p.line('pk-13').type('9000'); assert.deepEqual([p.all()['2026-12-26|カードラボ|pk-13'].none, p.all()['2026-12-26|カードラボ|pk-13'].auto], [false, undefined]);
  p.line('pk-13').type(''); assert(auto().includes('pk-13'));
  p.line('pk-13').press('none'); assert(!Object.keys(p.all()).some(k => k.endsWith('pk-13')));
  p.line('pk-12').type('9800'); assert(!auto().includes('pk-13'), 'left out for good');
  // The wrong shop: with the last price taken back nothing of it remains, the card marked by hand does.
  p.line('pk-12').type(''); assert.deepEqual(Object.keys(p.all()), ['2026-12-26|カードラボ|pk-11']);
});

// 2027-01-02 利用者「一括なかったのボタンないから、ピックアップのだけ一括なかったボタンが欲しい」
test('one tap says なかった for the picked cards still empty, and the same button takes back only those', async () => {
  const p = await open(), button = p.nodes['none-all'], tap = () => button.on.click(), key = id => '2026-12-26|カードラボ|' + id;
  const bulk = () => Object.entries(p.all()).filter(([, r]) => r.bulk).map(([k]) => k.split('|')[2]).sort();
  p.shop('カードラボ'); const picked = p.shown();
  assert.equal(button.hidden, false); assert.equal(button.textContent, `ピックアップ${picked.length}枚 全部なかった`);
  p.line('pk-11').press('none'); p.line('pk-12').press('none'); p.line('pk-12').press('none');
  assert.equal(button.textContent, `残り${picked.length - 2}枚 全部なかった`, 'neither the one already marked nor the one not looked for');
  p.tap('found', { add: 'pk-15' });
  p.changed.length = 0; tap();
  assert.deepEqual(bulk(), picked.filter(id => !['pk-11', 'pk-12'].includes(id)).sort());
  assert.deepEqual([p.all()[key('pk-12')], p.all()[key('pk-15')]], [undefined, undefined], 'not looked for, and added by hand');
  assert.deepEqual([p.all()[key('pk-13')].none, p.all()[key('pk-13')].price, p.all()[key('pk-13')].auto, p.all()[key('pk-13')].lines], [true, null, undefined, [{ plan: 'value', line: 10000 }]]);
  assert.deepEqual(p.changed, [STORAGE], 'shared once, not card by card');
  assert.match(p.nodes.saved.innerHTML, new RegExp(`✓ ${picked.length - 2}枚の「なかった」を保存<\\/b>.*なかった ${picked.length - 1}枚`));
  assert(!p.nodes.cards.innerHTML.split('<li ').find(part => part.includes('"pk-13"')).includes('この店には なかった'), 'no new line of text: the button stays under the finger');
  assert.equal(button.textContent, `${picked.length - 2}枚の「なかった」を取り消す`);
  tap(); assert.deepEqual(Object.keys(p.all()), [key('pk-11')], 'the one marked by hand stays');
  assert.equal(button.textContent, `残り${picked.length - 2}枚 全部なかった`);
  // A card found after all: its price replaces the mark, the others stay, and the button has nothing left to say.
  tap(); p.line('pk-13').type('9000');
  assert.deepEqual([p.all()[key('pk-13')].none, p.all()[key('pk-13')].bulk, button.hidden], [false, undefined, true]);
  assert.equal(bulk().length, picked.length - 3);
  p.line('pk-13').type(''); assert.equal(button.textContent, '残り1枚 全部なかった');
});

test('the button for all なかった is not offered where nobody was asked to look, or before a shop is chosen', async () => {
  const p = await open(); assert(p.nodes['none-all'].hidden || p.nodes.entry.hidden);
  p.shop('カードラボ'); p.tap('days', { day: '2026-12-25' });
  assert.equal(p.nodes['none-all'].hidden, true, 'a past day whose list this phone never had');
  p.nodes['none-all'].on.click(); assert.deepEqual(p.all(), {});
});

test('a price edited across JST midnight stays on the painted day until the field loses focus', async () => {
  const p = await open({ now: Date.parse('2026-12-31T14:59:59Z') });
  p.shop('カードラボ');
  const card = p.line('pk-11'), key = '2026-12-31|カードラボ|pk-11';
  card.type('9800', false);
  p.clock.now += 2000;
  card.type('9900', false);
  assert.match(p.nodes.days.innerHTML, /今日 12\/31/);
  assert.deepEqual(Object.keys(p.all()), [key]);
  card.type('9900');
  p.leave(card.field('price'));
  assert.equal(p.all()[key].price, 9900);
  assert(Object.keys(p.all()).every(key => key.startsWith('2026-12-31|')));
  assert.equal(p.nodes.entry.hidden, true, 'the overnight switch is made after editing');
});

test('card buttons act on the painted day across JST midnight', async () => {
  for (const act of ['bought', 'none', 'more']) {
    const p = await open({ now: Date.parse('2026-12-31T14:59:59Z') });
    p.shop('カードラボ');
    const card = p.line('pk-11'), key = '2026-12-31|カードラボ|pk-11';
    if (act === 'bought') card.type('9800');
    if (act === 'more') card.type('8000', true, 'sale0');
    p.clock.now += 2000;
    card.press(act, 'price');
    if (act === 'bought') assert.equal(p.all()[key].bought, true);
    if (act === 'none') assert.equal(p.all()[key].none, true);
    if (act === 'more') {
      assert.equal(card.li.focused, 'sale1');
      card.type('7500', true, 'sale1');
      p.leave(card.field('sale1'));
      assert.equal(p.all()[key].sales[1].price, 7500);
    }
    assert(Object.keys(p.all()).every(key => key.startsWith('2026-12-31|')));
    assert.equal(p.nodes.entry.hidden, true);
  }
});

test('clearing a saved price shares the deletion on change or when the page is hidden', async () => {
  for (const finish of ['change', 'hidden']) {
    for (const slot of ['price', 'sale0']) {
      const p = await open({ storage: new Map([[STORAGE, JSON.stringify({
        '2026-12-25|カードラボ|pk-11': { name: 'カード', price: null, at: new Date(NOW).toISOString(), none: true }
      })]]) });
      p.tap('history-list', { visit: '2026-12-25|カードラボ' });
      const card = p.line('pk-11');
      card.type('9800', true, slot);
      assert.deepEqual(p.changed.splice(0), [STORAGE]);
      card.type('', false, slot);
      assert.deepEqual(p.all(), {});
      assert.deepEqual(p.changed, []);
      if (finish === 'change') {
        card.type('', true, slot);
        assert.deepEqual(p.changed, [STORAGE]);
      }
      p.look('hidden');
      assert.deepEqual(p.changed, [STORAGE]);
    }
  }
});

test('a phone put away with the last price still open fills the rest in', async () => {
  const p = await open(); p.shop('カードラボ');
  p.look('hidden'); assert.deepEqual(p.all(), {});
  p.line('pk-11').type('9800', false); assert.equal(Object.keys(p.all()).length, 1);
  p.look('hidden'); assert.equal(Object.keys(p.all()).length, 8);
  assert.deepEqual(p.changed, [STORAGE]);
  p.look('visible'); assert.equal(p.nodes.entry.hidden, false);
  p.clock.now += 86400000; p.look('visible');
  assert.equal(p.nodes.entry.hidden, true, 'left open overnight: the shop is asked for again');
});

// 12-29: a card picked in the morning can be passed over by the site later in the day. Its price is still compared, never in green.
test('a card the site now passes over is not shown as a buy', async () => {
  const p = await open(); p.shop('カードラボ'); assert.match(p.line('pk-11').type('9000'), /class="within"[^<]*✓ ライン以下/);
  const later = rows.map(r => r.id === 'pk-11' ? { ...r, risks: ['サイト判定は見送り'] } : r);
  const q = await open({ storage: p.storage, sheet: { rows: later, left }, now: NOW + 5 * 3600000 }); q.shop('カードラボ');
  const html = q.line('pk-11').type('9000');
  assert.match(html, /今は見送りの判定/); assert.match(html, /ライン以下・ただし見送りの判定/); assert.doesNotMatch(html, /✓|within/);
});

// 12-28 利用者「ピックアップされてるカードって同じ日でいきなり変更されることある？」
test('the cards picked for a shop stay the same all day, with the newest line', async () => {
  const p = await open(); p.shop('カードラボ'); const morning = p.shown();
  const better = [...rows.filter(r => r.id !== 'pk-21').map(r => r.id === 'pk-11' ? { ...r, plans: [plan('value', 9500, 8900)] } : r), row('pk-19', 15000, above)];
  const evening = { storage: p.storage, sheet: { rows: better, left }, now: NOW + 5 * 3600000 };
  const q = await open(evening); q.shop('カードラボ');
  assert.deepEqual(q.shown().sort(), [...morning].sort());
  const row11 = q.nodes.cards.innerHTML.split('<li ').find(part => part.includes('"pk-11"')), row21 = q.nodes.cards.innerHTML.split('<li ').find(part => part.includes('"pk-21"'));
  assert.match(row11, /¥9,500/); assert.doesNotMatch(row11, /今は対象外/);
  assert.match(row21, /¥10,000.*今は対象外（買わない）/);
  const gone = q.line('pk-21');
  for (const price of ['9000', '3000', '13000']) {
    const html = gone.type(price);
    assert.match(html, /今は対象外（買わない）/);
    assert.doesNotMatch(html, /✓|下限|あと\d+%引き|期待利益|資金効率/);
    assert.match(html, /data-act="bought" data-slot="price"/);
  }
  gone.type('8000', true, 'sale0');
  gone.press('more');
  const sale = gone.type('7500', true, 'sale1');
  assert.match(sale, /data-act="bought" data-slot="sale1"/);
  gone.press('bought', 'sale1');
  const record = q.saved()['2026-12-26|カードラボ|pk-21'];
  assert.equal(record.price, 13000);
  assert.deepEqual(record.sales[1], { price: 7500, bought: true });
  q.shop('晴れる屋2'); assert(q.shown().includes('pk-19'), 'another shop has a list of its own');
  const next = await open({ ...evening, now: NOW + 86400000 }); next.shop('カードラボ');
  assert(next.shown().includes('pk-19'), 'a new day, a new list');
  next.tap('days', { day: '2026-12-26' });
  const past = next.line('pk-21').type('9000');
  assert.match(past, /✓ ライン以下.*期待利益/);
  assert.doesNotMatch(past, /今は対象外/);
});

// 12-28 利用者「その日は途中で消えないようにできない？仕入れしてる最中に消えたら嫌だし」
test('nothing on the screen is lost when the phone reloads the page, with or without a signal', async () => {
  const p = await open(); p.shop('カードラボ');
  p.nodes.found.on.click({ target: { closest: () => ({ dataset: { add: 'pk-14' } }) } });
  const shown = p.shown(); assert.equal(shown.length, 9);
  for (const more of [{}, { offline: true }, { sheet: { rows: [], left: [] } }]) {
    const q = await open({ storage: p.storage, ...more });
    assert.equal(q.nodes.entry.hidden, false, 'the shop is still chosen, with no price typed yet');
    assert.match(q.nodes.shops.innerHTML, /data-shop="カードラボ" aria-pressed="true"/);
    assert.deepEqual(q.shown(), shown);
    if (more.offline) {
      assert.match(q.nodes.status.textContent, /前に出した一覧でそのまま入力できます/);
      assert.doesNotMatch(q.nodes.cards.innerHTML, /今は対象外/);
      assert.match(q.nodes.status.textContent, /電波のある所で開き直してください/);
      const html = q.line('pk-11').type('9800');
      assert.match(html, /ライン以下（古い計算・要確認）.*期待利益 <b>¥9,100/);
      assert.doesNotMatch(html, /class="within"|✓/);
      assert.equal(Object.values(q.all()).filter(r => r.auto).length, 7, 'the card added by hand is not filled in');
      q.line('pk-11').type('');
    }
  }
  // The day being corrected survives as well, or yesterday's prices would go under today.
  const late = { storage: p.storage, now: NOW + 86400000 };
  assert.equal((await open(late)).nodes.entry?.hidden ?? true, true, 'the next day asks for the shop');
  const q = await open(late); q.shop('カードラボ'); q.tap('days', { day: '2026-12-26' });
  const again = await open(late);
  assert.match(again.nodes.saved.innerHTML, /12\/26の分/); assert.deepEqual(again.shown(), shown);
});

test('only today warns about calculations older than 24 hours', async () => {
  const hour = 3600000;
  const current = await open({ generatedAt: NOW - 24 * hour });
  current.shop('カードラボ');
  assert.equal(current.nodes.status.textContent, 'ラインは 12-25 14:00 の計算。見てほしいカードは店ごとに自動で選んでいます');
  assert.match(current.line('pk-11').type('9800'), /class="within">美品 ¥9,800 ✓ ライン以下/);
  const stale = await open({ storage: current.storage, generatedAt: NOW - 25 * hour });
  assert.match(stale.nodes.status.textContent, /・25時間前の計算です。電波のある所で開き直してください$/);
  const result = stale.nodes.cards.innerHTML.split('<li ').find(row => row.startsWith('data-id="pk-11"'));
  assert.match(result, /美品 ¥9,800 ライン以下（古い計算・要確認）/);
  assert.doesNotMatch(result, /class="within"|✓/);
  assert.match(stale.line('pk-11').type('12500'), /あと20%引き/);
  stale.tap('days', { day: '2026-12-25' });
  assert.doesNotMatch(stale.nodes.status.textContent, /電波のある所で開き直してください/);
  assert.match(stale.line('pk-11').type('9800'), /class="within">美品 ¥9,800 ✓ ライン以下/);
  stale.tap('days', { day: '2026-12-26' });
  assert.match(stale.nodes.status.textContent, /・25時間前の計算です/);
});

// 12-28 利用者「次の日に前日のを入力したい場合とか修正したいときは？」
test('yesterday can be filled in and corrected the next day, with the lines of that day', async () => {
  const p = await open(); p.shop('カードラボ'); const picked = p.shown(); p.line('pk-11').type('9800'); p.shop('晴れる屋2');
  const later = { storage: p.storage, now: NOW + 86400000, sheet: { rows: rows.map(r => ({ ...r, plans: [plan('value', 7000, 3000)] })), left } };
  const q = await open(later), day = value => q.tap('days', { day: value });
  assert.match(q.nodes['history-list'].innerHTML, /直す<button type="button" data-visit="2026-12-26\|カードラボ">12\/26</);
  q.tap('history-list', { visit: '2026-12-26|カードラボ' });
  assert.match(q.nodes.saved.innerHTML, /12\/26の分<\/b>・<b>✓ 保存ずみ<\/b>・<span>値段 1枚/);
  assert.match(q.nodes.days.innerHTML, /data-day="2026-12-26" aria-pressed="true">昨日 12\/26/);
  assert.deepEqual(q.shown().sort(), [...picked].sort());
  assert.match(q.line('pk-11').type('9000'), /✓ ライン以下/, 'judged by the line of that day, 10,000');
  assert.deepEqual([q.all()['2026-12-26|カードラボ|pk-11'].price, q.all()['2026-12-26|カードラボ|pk-11'].lines[0].line], [9000, 10000]);
  // Opened yesterday, nothing typed there: the list of that day is still the one to fill in.
  q.shop('晴れる屋2'); q.line('pk-12').type('8000');
  assert.equal(Object.keys(q.all()).filter(k => k.startsWith('2026-12-26|晴れる屋2|')).length, 8);
  assert(!q.all()['2026-12-26|晴れる屋2|pk-12'].late);
  day('2026-12-27'); assert(!q.nodes.saved.innerHTML.includes('の分'));
  q.line('pk-11').type('6000'); assert.equal(q.all()['2026-12-27|晴れる屋2|pk-11'].price, 6000);
  // A shop not opened that day: nobody was asked to look for these cards, so nothing is filled in by itself.
  q.shop('トレカキャンプ'); day('2026-12-26'); assert(q.shown().length > 0);
  assert.match(q.nodes['auto-note'].textContent, /自動では入りません。ラインは今日の計算です/);
  q.line('pk-11').type('6500');
  assert.deepEqual(Object.keys(q.all()).filter(k => k.includes('トレカキャンプ')), ['2026-12-26|トレカキャンプ|pk-11']);
  assert.equal(q.all()['2026-12-26|トレカキャンプ|pk-11'].late, true);
  // Other days by the calendar; a day to come is refused.
  day('other'); assert.equal(q.nodes['day-other'].hidden, false);
  q.nodes['day-other'].on.change({ target: { value: '2026-12-20' } }); assert.match(q.nodes.days.innerHTML, />12\/20</);
  q.nodes['day-other'].on.change({ target: { value: '2027-01-20' } }); assert.match(q.nodes.days.innerHTML, />12\/20</);
});

test('a day recorded before the lists were kept shows its records, judged by their own line', async () => {
  const key = '2026-12-25|カードラボ|pk-11';
  const p = await open({ storage: new Map([[STORAGE, JSON.stringify({ [key]: { at: '2026-12-25T05:00:00Z', name: 'カードpk-11', price: 8500, lines: [{ plan: 'value', line: 8000 }], online: 9000, psa10: 50000, group: 'shop' } })]]) });
  p.tap('history-list', { visit: '2026-12-25|カードラボ' });
  assert.deepEqual(p.shown(), ['pk-11']);
  assert.match(p.line('pk-11').type('8200'), /あと3%引き/);
  assert.deepEqual([p.all()[key].lines, p.all()[key].online, p.all()[key].late, Object.keys(p.all()).length], [[{ plan: 'value', line: 8000 }], 9000, undefined, 1]);
});

test('records from the other device are shown, and a lost connection keeps the typed ones', async () => {
  const p = await open();
  p.shop('カードラボ');
  p.storage.set(STORAGE, JSON.stringify({ '2026-12-26|カードラボ|pk-12': { at: new Date(NOW).toISOString(), price: 7777 } }));
  p.sync([STORAGE]); assert.match(p.nodes.cards.innerHTML, /value="7,777"/);
  p.status('synced'); assert.match(p.nodes.saved.innerHTML, /✓ 保存ずみ<\/b>・<span>今日 値段 1枚<\/span>・<span>なかった 0枚<\/span>・<span>共有ずみ/);
  p.status('waiting'); assert.match(p.nodes.saved.innerHTML, /保存ずみ<.*共有待ち（つながると自動で送る）/);
  const off = await open({ offline: true });
  assert.match(off.nodes.status.textContent, /読み込めませんでした/);
  assert.match(page, /<section id="entry"[^>]* hidden>/);
  assert.equal(off.nodes.entry.hidden, true, 'the list stays closed');
});

test('published, linked from every page, and private', () => {
  const files = [...require('./build_pages_site.js').collectFiles(root)];
  assert(files.includes('store.html') && files.includes('personal-sync.js'));
  for (const file of ['digest.html', 'market.html', 'index.html', 'guide.html', 'store.html']) {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(html, /<a href="\.\/store\.html"( aria-current="page")?>店で入力<\/a>/, file);
  }
  // The only addresses the page talks to are its own data file and the owner's store in personal-sync.js.
  assert.deepEqual(page.match(/fetch\('[^']+/g), ["fetch('./data/daily-digest.json?ts="]);
  assert.match(page, /打つと自動で保存します（保存ボタンはありません）/);
  assert.match(page, /#saved\{position:sticky;top:0/, 'the line stays in view while the cards scroll');
  // Branches tell where the owner goes: the public file names chains only.
  assert.doesNotMatch(page.match(/var SHOPS=(\[[^\]]*\])/)[1], /店'| /);
});
