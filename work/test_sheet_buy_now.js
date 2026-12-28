'use strict';
// "いま通販で買えるもの": in stock between a plan's lowest buy price and its ギリギリライン, one press to list, one press to the shop.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const sheet = require('./build_store_sheet'), lows = require('./shop_price_lows');
const plans = [{ plan: 'priority', minimumBuy: 600, limits: { stress: 1200 } }, { plan: 'value', minimumBuy: 500, limits: { stress: 1000 } }];
const now = '2026-12-23T12:00:00.000Z', buy = (price, previous, risks = []) => sheet.buyableNow(price && { price }, plans, risks, previous, now);
assert.deepEqual(buy(1000), { plans: ['priority', 'value'], since: null });
assert.deepEqual(buy(1100).plans, ['priority'], 'each plan keeps its own line');
assert.deepEqual(buy(550).plans, ['value'], 'below the lowest buy price is not a target');
for (const price of [1201, 499, null]) assert.equal(buy(price), null);
assert.equal(buy(1000, undefined, ['サイト判定は見送り']), null);
assert.deepEqual(buy(1000, { shopNow: null }), { plans: ['priority', 'value'], since: now, fresh: true }, 'was not buyable in the digest before');
assert.equal(buy(1000, {}).since, null, 'a digest from before this record says nothing about when it started');
assert.equal(buy(1000, { buyNow: { since: '2026-12-22T13:00:00.000Z' } }).fresh, true);
assert.deepEqual(buy(1000, { buyNow: { since: '2026-12-21T13:00:00.000Z' } }), { plans: ['priority', 'value'], since: '2026-12-21T13:00:00.000Z' });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buy-now-'));
fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
fs.writeFileSync(path.join(root, lows.SNAPSHOT), JSON.stringify({ rows: {
  yes: { price: 900, source: '晴れる屋2状態A', url: 'https://www.hareruya2.com/products/1' }, over: { price: 1300, source: 'カードラボ', url: 'https://www.c-labo-online.jp/product/2' },
  bad: { price: 900, source: 'カードラボ', url: 'javascript:alert(1)' }, none: { price: null } } }));
const ids = ['yes', 'over', 'bad', 'none'], limits = new Map([['user-value', Object.fromEntries(ids.map(id => [id, { stress: 1000, minimumBuy: 500, stressProfit: 300, stressRoi: 25 }]))]]);
const digest = { date: '2026-12-23', generatedAt: now, profiles: [{ id: 'user-value', url: '/?psaPlan=value', candidates: ids.map(id => ({ id, name: id + ' SR', buy: 1, cap: null })) }] };
const built = sheet.assemble(root, digest, limits, { rows: [{ id: 'yes', shopNow: null }] }, '2026-12-23');
fs.rmSync(root, { recursive: true });

const script = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1], elements = {}, rows = [], groups = [];
const dividers = [{ hidden: false }];
const page = vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) + 'return {storeSheetHtml,bindStoreSheet,pressedSheetMode,sheetGroup};})()',
  { URL, document: { getElementById: id => elements[id] || null, querySelectorAll: selector => selector === '.sheet-group' ? groups : selector === '.use-divider' ? dividers :
    selector.startsWith('#storeSheet-now') ? rows.filter(row => row.parentNode.id === 'now' && !row.hidden && row.withinOnline).map(row => ({ closest: () => row })) : rows } });
const html = page.storeSheetHtml(built, digest.profiles), item = id => html.match(new RegExp('<li id="sheet-' + id + '"[\\s\\S]*?</li>'))[0];
// Owner 12-25「項目ごとに分けれない？」: one heading for each way to buy, and a link to each heading.
const under = key => [...(html.match(new RegExp('<div id="storeSheet-' + key + '"[\\s\\S]*?</ul></div>'))?.[0] || '').matchAll(/<li id="sheet-([^"]+)"/g)].map(m => m[1]);
assert.deepEqual([under('now'), under('shop'), under('none'), under('check')], [['bad', 'yes'], ['over'], ['none'], []], 'every card is under one heading, and an empty heading is not shown');
assert.match(html, /<h2>店頭用の上限早見表（4枚）<\/h2>/); assert.match(html, /<h3>通販で今買える 2枚<\/h3>/);
for (const [, id] of html.match(/<div class="sheet-groups">.*?<\/div>/)[0].matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes('<div id="' + id + '" class="sheet-group">'), id + ' has its place');
assert.equal(html.match(/<div class="sheet-groups">.*?<\/div>/)[0].match(/<a /g).length, 3);
const where = extra => page.sheetGroup({ plans, ...extra });
assert.equal(where({ shopNow: { price: 1100 } }), 'check', 'within the line but not judged buyable: check the reason first');
assert.equal(where({ shopNow: { price: 1300 } }), 'shop'); assert.equal(where({ shopNow: null, buy: null }), 'none');
assert.equal(where({ storeOnly: { price: 1300 } }), 'shop'); assert.equal(where({ storeOnly: { price: 1300, soldOut: true } }), 'none', 'a sold-out price is not on sale');
assert.equal(where({ plans: [], limits: {}, buy: 500 }), 'check', 'no line to compare with');
{ // the best use of the money first under each heading, doubtful cards last
  const row = (id, annual, risks = []) => ({ id, name: id, risks, limits: { stress: 1000 }, shopNow: { price: 1300 }, plans: [{ plan: 'value', stressAnnual: annual, limits: { stress: 1000 } }] });
  const sorted = page.storeSheetHtml({ rows: [row('low', 50), row('doubt', 300, ['条件から外れかけ（境目）']), row('high', 200), row('left-out')] }, []);
  assert.deepEqual([...sorted.matchAll(/<li id="sheet-([^"]+)"/g)].map(m => m[1]), ['high', 'low', 'left-out', 'doubt']);
  assert.doesNotMatch(sorted, /sheet-groups/, 'one heading needs no links');
}
assert.match(item('yes'), /<span class="within">✓ 今の最安 ¥900 <a class="shop-link" href="https:\/\/www\.hareruya2\.com\/products\/1" target="_blank" rel="noopener">晴れる屋2<\/a><\/span>・<b>新しくライン以下<\/b>/);
assert.match(item('over'), /<a class="shop-link" href="https:\/\/www\.c-labo-online\.jp\/product\/2"[^>]*>カードラボ<\/a> <span class="need-off">あと\d+%引きで届く<\/span>/);
// Owner 12-25: green only for a price that can be bought now, blue for the discount still needed; never both on one price.
assert.doesNotMatch(item('yes') + item('none'), /need-off/); assert.doesNotMatch(item('over') + item('none'), /class="[^"]*within/);
assert.doesNotMatch(item('bad'), /<a class="shop-link"|javascript:|新しくライン以下/);
assert.doesNotMatch(page.storeSheetHtml({ ...built, rows: built.rows.filter(row => !row.buyNow) }, digest.profiles), /storeSheet-now|通販で今買える/, 'no empty heading');

{ // The cap changes the price mark. The group and order still follow buyNow.
  const row = (id, caps, stressAnnual) => ({ id, name: id, buyNow: { plans: ['priority', 'value'], fresh: true },
    shopNow: { price: 9980, store: 'カードラボ' }, plans: caps.map((online, i) => ({
      plan: ['priority', 'value'][i], label: ['プライオリティ', 'バリュー'][i], limits: { stress: 10000, online }, stressAnnual
    })) });
  const marked = page.storeSheetHtml({ rows: [row('no-cap', [null], 150), row('over-cap', [7000], 250),
    row('two-ticks', [9980, 11000], 200), row('one-tick', [7000, 9980], 175)] }, []);
  const group = marked.match(/<div id="storeSheet-now"[\s\S]*?<\/ul><\/div>/)[0];
  const cards = [...group.matchAll(/<li id="sheet-([^"]+)"[\s\S]*?<\/li>/g)];
  assert.deepEqual(cards.map(card => card[1]), ['over-cap', 'two-ticks', 'one-tick', 'no-cap']);
  assert.match(cards[0][0], /<div class="sheet-lines sheet-now sheet-over-line">今の最安 ¥9,980 カードラボ（ライン以下・通販で買うなら ¥7,000 まで）<\/div>/);
  assert.deepEqual(cards.map(card => (card[0].match(/class="within">✓ 今の最安/g) || []).length), [0, 2, 1, 1]);
  assert.match(group, /ギリギリライン以下で売っています・うち通販の上限以内 <span id="storeSheetWithinOnline">3<\/span>枚（✓）/);
}

{ // Owner 12-25「付けて」: a card new on the table says so and answers the 新規 button, whichever way it can be bought
  const shop = id => ({ id, name: id, storeOnly: { price: 1300, offPct: 24 }, shopNow: { price: 1300 }, limits: { stress: 1000 }, plans: [{ plan: 'value', label: 'バリュー', limits: { stress: 1000 }, storeOnly: { price: 1300, offPct: 24 } }] });
  const rows = [shop('came'), shop('back'), shop('stay'), { ...shop('blink'), singleSourceAdded: true }, shop('candidate')];
  const own = { id: 'user-value', name: 'マイ条件・バリュー', url: 'https://example.test/?psaPlan=value', candidates: [] };
  const marked = page.storeSheetHtml({ rows, joined: [{ id: 'came', at: now }, { id: 'back', at: now, last: '2026-12-20' }, { id: 'candidate', at: now }] },
    [own], null, new Map([['candidate', new Map([['user-value', { card: {}, profile: own }]])]]));
  const line = id => marked.match(new RegExp('<li id="sheet-' + id + '"[\\s\\S]*?</li>'))[0], count = (id, text) => line(id).split(text).length - 1;
  assert.deepEqual(['came', 'back', 'stay', 'blink', 'candidate'].filter(id => /^[^>]* data-gained/.test(line(id))), ['came', 'back', 'candidate'], 'away for less than a day is not new, as in the headline');
  assert.match(line('came'), />✓ 新しく入った</); assert.match(line('back'), /title="早見表に12\/20まで載っていた"[^>]*>↩ 戻った</);
  assert.equal(count('candidate', '新しく入った'), 1, 'said once');
  assert.doesNotMatch(line('stay') + line('blink'), /新しく入った|戻った|早見表に追加/);
}
{ // pressing the button again releases it; the far group opens, and a heading stays, only while it has hits
  const listen = extra => { const e = { attributes: { 'aria-pressed': 'false' }, on: {}, addEventListener: (k, f) => { e.on[k] = f; }, click: () => e.on.click(),
    setAttribute: (k, v) => { e.attributes[k] = v; }, getAttribute: k => e.attributes[k] ?? null, hasAttribute: k => k in e.attributes, ...extra }; return e; };
  elements.storeSheetNew = listen();
  elements.storeSheetFilter = listen({ value: '' }); elements.storeSheetFar = { open: false }; elements.storeSheetNone = {};
  elements.storeSheetWithinOnline = {};
  const add = (name, attribute, list) => { const li = listen({ parentNode: { id: list } }); li.attributes = { 'data-name': name, ...(attribute && { [attribute]: '' }) }; rows.push(li); };
  add('a', null, 'now'); add('b', 'data-gained', 'storeSheetFarList'); add('c', 'data-gained', 'shop'); add('d', null, 'shop');
  rows[0].withinOnline = true;
  for (const key of ['now', 'shop']) groups.push({ key, hidden: false, querySelector: () => rows.find(li => li.parentNode.id === key && !li.hidden) || null });
  const headings = () => groups.filter(g => !g.hidden).map(g => g.key).join(' ');
  const shown = () => rows.filter(li => !li.hidden).map(li => li.attributes['data-name']).join('');
  page.bindStoreSheet({ query: '', farOpen: false, mode: 'storeSheetNew' });
  assert.deepEqual([shown(), page.pressedSheetMode(), elements.storeSheetFar.open, headings()], ['bc', 'storeSheetNew', true, 'shop'], 'the choice survives a refresh of the page data');
  assert.equal(dividers[0].hidden, true, 'the ◎ divider counts the whole list, so it goes while only some cards are shown');
  assert.equal(elements.storeSheetWithinOnline.textContent, 0);
  elements.storeSheetNew.click(); assert.deepEqual([shown(), page.pressedSheetMode(), elements.storeSheetFar.open, headings()], ['abcd', null, false, 'now shop']);
  assert.equal(dividers[0].hidden, false);
  assert.equal(elements.storeSheetWithinOnline.textContent, 1);
  const named = page.storeSheetHtml({ rows: [{ id: 'blue', name: 'ブルーの探索 SR[SM9b 061/054]',
    plans: [{ plan: 'value', label: 'バリュー', limits: { stress: 10000 } }] }] }, []);
  rows.length = 0;
  const name = named.match(/<li id="sheet-blue"[^>]* data-name="([^"]+)"/)[1];
  add(name, null, 'shop');
  for (const query of ['061054', '061/054', '０６１／０５４', '061‑054', 'ブルーの探索 061', 'ブルーの探索 SR', 'SM9b 061/054', 'バリュー']) {
    elements.storeSheetFilter.value = query;
    elements.storeSheetFilter.on.input();
    assert.equal(rows[0].hidden, false, query);
  }
  elements.storeSheetFilter.value = 'ブルーの探索 999';
  elements.storeSheetFilter.on.input();
  assert.equal(rows[0].hidden, true);
}
console.log('PASS buy now: within the plan range, one heading for each way to buy, safe shop links');