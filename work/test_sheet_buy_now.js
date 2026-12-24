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

const script = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1], elements = {}, rows = [];
const page = vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) + 'return {storeSheetHtml,bindStoreSheet,pressedSheetMode};})()',
  { URL, document: { getElementById: id => elements[id] || null, querySelectorAll: () => rows } });
const html = page.storeSheetHtml(built, digest.profiles), item = id => html.match(new RegExp('<li id="sheet-' + id + '"[\\s\\S]*?</li>'))[0];
assert.match(html, /id="storeSheetNow" type="button" aria-pressed="false">いま通販で買えるものだけ（2枚）</);
assert.match(item('yes'), / data-buy-now>/); assert.doesNotMatch(item('over') + item('none'), /data-buy-now/);
assert.match(item('yes'), /<span class="within">✓ 今の最安 ¥900 <a class="shop-link" href="https:\/\/www\.hareruya2\.com\/products\/1" target="_blank" rel="noopener">晴れる屋2<\/a><\/span>・<b>新しくライン以下<\/b>/);
assert.match(item('over'), /<a class="shop-link" href="https:\/\/www\.c-labo-online\.jp\/product\/2"[^>]*>カードラボ<\/a> <span class="need-off">あと\d+%引きで届く<\/span>/);
// Owner 12-25: green only for a price that can be bought now, blue for the discount still needed; never both on one price.
assert.doesNotMatch(item('yes') + item('none'), /need-off/); assert.doesNotMatch(item('over') + item('none'), /class="[^"]*within/);
assert.doesNotMatch(item('bad'), /<a class="shop-link"|javascript:|新しくライン以下/);
assert.doesNotMatch(page.storeSheetHtml({ ...built, rows: built.rows.filter(row => !row.buyNow) }, digest.profiles), /storeSheetNow/, 'no empty button');

{ // at most one button is on; pressing it again, or another one, switches; the far group opens only while it has hits
  const listen = extra => { const e = { attributes: { 'aria-pressed': 'false' }, on: {}, addEventListener: (k, f) => { e.on[k] = f; }, click: () => e.on.click(),
    setAttribute: (k, v) => { e.attributes[k] = v; }, getAttribute: k => e.attributes[k] ?? null, hasAttribute: k => k in e.attributes, ...extra }; return e; };
  for (const id of ['storeSheetNow', 'storeSheetNew', 'storeSheetShop']) elements[id] = listen();
  elements.storeSheetFilter = listen({ value: '' }); elements.storeSheetFar = { open: false }; elements.storeSheetNone = {};
  const add = (name, attribute, list) => { const li = listen({ parentNode: { id: list } }); li.attributes = { 'data-name': name, ...(attribute && { [attribute]: '' }) }; rows.push(li); };
  add('a', 'data-buy-now', 'storeSheetList'); add('b', 'data-gained', 'storeSheetFarList'); add('c', 'data-store-only', 'storeSheetList'); add('d', null, 'storeSheetList');
  const shown = () => rows.filter(li => !li.hidden).map(li => li.attributes['data-name']).join('');
  page.bindStoreSheet({ query: '', farOpen: false, mode: 'storeSheetNow' });
  assert.deepEqual([shown(), page.pressedSheetMode(), elements.storeSheetFar.open], ['a', 'storeSheetNow', false], 'the choice survives a refresh of the page data');
  elements.storeSheetNew.click(); assert.deepEqual([shown(), page.pressedSheetMode(), elements.storeSheetFar.open], ['b', 'storeSheetNew', true]);
  elements.storeSheetShop.click(); assert.equal(shown(), 'c');
  elements.storeSheetShop.click(); assert.deepEqual([shown(), page.pressedSheetMode(), elements.storeSheetFar.open], ['abcd', null, false]);
}
console.log('PASS buy now: within the plan range, one filter at a time, safe shop links');