// The quick table keeps its morning order from 9:00 to 20:00 (owner 2026-12-28), and the lines stay the current ones.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const hold = require('./sheet_day_hold');
const at = text => Date.parse('2026-12-28T' + text + ':00+09:00');

const row = (id, stress, annual, extra = {}) => ({id, name: id + ' SR[s1 001/100]', cap: 9000, buy: 9000, reach: true, risks: [], from: ['マイ条件'],
  plans: [{plan: 'value', label: 'バリュー', cap: 9000, buy: 9000, limits: {stress, online: 9000}, stressProfit: 5000, stressRoi: 40, stressAnnual: annual}], ...extra});
const rows = [
  row('pk-1', 8000, 90), row('pk-2', 8000, 200), row('pk-3', 10000, 150, {buyNow: {plans: ['value']}}),
  row('pk-4', 8000, 300, {buy: null}), row('pk-5', 10000, 130), row('pk-6', 8000, 400, {risks: ['サイト判定は見送り']}),
  row('pk-7', 5000, 170, {reach: false}), row('pk-8', 5000, 160, {reach: false, caution: 9500}), row('pk-9', 5000, 155, {reach: false}),
];
const morning = {generatedAt: new Date(at('08:40')).toISOString(), date: '2026-12-28', cardWarnings: {'pk-9': {sell: {warning: true}}},
  storeSheet: {rows, left: [], joined: []}};

// When the morning is taken, handed on and dropped.
const held = hold.build(morning, at('09:10'));
assert.equal(held.date, '2026-12-28');
assert.equal(held.cards.length, rows.length);
assert.equal(hold.build(morning, at('08:59')), null, 'before 9:00 the table is worked out afresh');
assert.equal(hold.build(morning, at('20:00')), null, 'and again from 20:00');
const later = {...morning, generatedAt: new Date(at('12:00')).toISOString(), storeSheet: {rows: rows.slice(0, 2), hold: held}};
assert.equal(hold.build(later, at('14:00')), held, 'handed on unchanged through the day');
assert.equal(hold.build({...later, storeSheet: {rows}}, at('14:00')), null, 'a table made after 9:00 is not the morning one');
assert.equal(hold.build({...later, generatedAt: new Date(at('19:00')).toISOString()}, at('09:30') + 86400000)?.date, '2026-12-29', 'last evening serves when the night brought no update');
assert.equal(hold.build({...morning, generatedAt: new Date(at('08:40') - 2 * 86400000).toISOString()}, at('09:10')), null, 'an old table is never the morning one');
for (const previous of [null, {}, {generatedAt: 'x', storeSheet: {rows}}]) assert.equal(hold.build(previous, at('10:00')), null);

const page = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8');
const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
function open(clock) {
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [at(clock)])); } static now() { return at(clock); } }
  return vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) +
    'return {html:storeSheetHtml,warn:function(w){CARD_WARNINGS=w;},latest:function(v){sheetLatest=v;},hold:function(m){checkHold=m;},lines:function(m){checkLines=m;},state:checkState,checked:checkedCards};})()', {URL, Date: Clock});
}
const order = html => [...html.matchAll(/<div id="(storeSheet-\w+)"|<details id="(storeSheetFar)"|<div id="(storeSheetLeft)"|<li id="sheet-([\w-]+)"/g)].map(m => m[1] || m[2] || m[3] || m[4]);
const strip = html => html.replace(/<div class="sheet-hold">[\s\S]*?<\/div>/, '');

// The builder's order is the page's own: with nothing changed since, holding the morning changes nothing but the note.
const view = open('10:30');
view.warn(morning.cardWarnings);
const plain = view.html(morning.storeSheet, []), same = view.html({...morning.storeSheet, hold: held}, []);
assert.deepEqual(order(plain), ['storeSheet-now', 'pk-3', 'storeSheet-shop', 'pk-2', 'pk-8', 'pk-9', 'pk-1', 'pk-6', 'storeSheet-none', 'pk-4', 'storeSheet-check', 'pk-5', 'storeSheetFar', 'pk-7'], 'every way to buy is covered');
assert.equal(strip(same), plain);
assert.match(same, /朝の並びのまま<\/b>（20時まで）/);
assert.doesNotMatch(plain, /sheet-hold/);

// Noon: pk-2 rose in efficiency terms, pk-1 fell 10%, pk-4 came into stock, pk-5 left only by price, pk-6 left for good, pk-10 is new.
const noon = {hold: held, joined: [], rows: [
  row('pk-10', 8000, 999), row('pk-1', 7200, 500), row('pk-2', 8100, 60), row('pk-3', 9000, 10), row('pk-4', 10000, 300, {buyNow: {plans: ['value']}}), ...rows.slice(6)],
left: [
  {id: 'pk-5', name: 'five', at: new Date(at('11:00')).toISOString(), plans: [{plan: 'value', label: 'バリュー', line: 10000, minimumBuy: 1, profit: 5000, annual: 130}], price: 12000},
  {id: 'pk-6', name: 'six', at: new Date(at('11:00')).toISOString(), why: '値下がりに弱い', closed: 'x'},
  {id: 'pk-11', name: 'eleven', at: new Date(at('08:00')).toISOString(), plans: [{plan: 'value', label: 'バリュー', line: 10000, minimumBuy: 1}], price: 12000}]};
const html = view.html(noon, []);
assert.deepEqual(order(html), ['storeSheet-now', 'pk-3', 'storeSheet-shop', 'pk-2', 'pk-8', 'pk-9', 'pk-1', 'pk-6', 'storeSheet-none', 'pk-4', 'storeSheet-check', 'pk-5', 'storeSheet-late', 'pk-10', 'storeSheetFar', 'pk-7', 'storeSheetLeft', 'pk-11'], 'every morning card keeps its place, new ones follow');
const part = id => html.match(new RegExp('<li id="sheet-' + id + '"[\\s\\S]*?</li>'))[0];
assert.match(part('pk-1'), /ギリギリライン <strong>¥7,200<\/strong><\/span> <span class="sheet-morning">朝の ¥8,000 から下がった/, 'the line is always the current one');
assert.doesNotMatch(part('pk-2'), /sheet-morning/, 'a move under 3% is not worth a word');
assert.match(part('pk-6'), /途中で対象外になった・買わない<\/b><br>値下がりに弱い/);
assert.doesNotMatch(part('pk-6'), /ギリギリライン/, 'no line to buy at for a card that fails the conditions');
assert.match(part('pk-5'), /ギリギリライン <strong>¥10,000/);
// The place is the morning's, the count is what can be bought now.
const heading = (view, title) => Number(view.match(new RegExp('<h3>' + title + ' (\\d+)枚</h3>'))[1]);
assert.equal(heading(html, '通販で今買える'), 0, 'pk-3 is no longer sold under its line');
assert.match(html, /朝は買えたが今は買えない 1枚も、朝の場所に残しています/);
assert.equal(heading(html, '店で安ければ買える'), 4, 'pk-6 no longer meets the conditions');
assert.match(html, /途中で対象外になった 1枚も、朝の場所に残しています/);
assert.match(html, /早見表（8枚）/, 'nor does it count in the whole table');
assert.doesNotMatch(same, /朝の場所に残しています/); assert.equal(heading(same, '通販で今買える'), 1);
assert.match(html, /通販で買えるようになった：<a class="sheet-jump" href="#sheet-pk-4">/);

// The button, the evening and the next day show the current order.
view.latest(true);
assert.equal(order(view.html(noon, [])).indexOf('storeSheet-late'), -1);
assert.match(view.html(noon, []), /aria-pressed="true">最新の並びで見る/);
assert.ok(!/sheet-hold|storeSheet-late/.test(open('20:00').html(noon, [])), 'the evening shows the current order');
assert.ok(!/sheet-hold/.test(open('10:00').html({...noon, hold: {...held, date: '2026-12-27'}}, [])), 'a saved page never shows the order of another day');

// The ticked list and its picture: the numbers stay those of the morning, also when a card drops out.
for (const [id, card] of Object.entries({'pk-1': 1, 'pk-2': 1, 'pk-6': 1})) view.state.cards[id] = {on: !!card, at: new Date(at('09:00')).toISOString()};
view.lines(new Map([['pk-1', [{annual: 500}]], ['pk-2', [{annual: 60}]]]));
view.hold(new Map(held.cards.map(c => [c.id, {annual: c.annual}])));
assert.deepEqual([...view.checked()].map(e => e[0]), ['pk-6', 'pk-2', 'pk-1']);
view.hold(new Map());
assert.deepEqual([...view.checked()].map(e => e[0]), ['pk-1', 'pk-2', 'pk-6']);

assert.match(fs.readFileSync(path.join(__dirname, 'build_daily_digest.js'), 'utf8'), /require\('\.\/sheet_day_hold'\)\.build\(previous, now\)/);
console.log('sheet day hold ok');
