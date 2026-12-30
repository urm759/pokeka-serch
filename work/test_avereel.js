const assert = require('node:assert/strict');
const {test} = require('node:test');
const avereel = require('./avereel');
const access = require('./daily_shop_access');
const {SHOPS, adapterRefreshDue} = require('./update_shop_buybacks');

const shop = SHOPS.find(s => s.id === 'avereel-mail');
const cards = [
  {id:'mew', name:'ミュウex SAR [SV4a 205/165]', model:'SV4a 205/165', language:'ja', setCode:'SV4a'},
  {id:'eevee', name:'イーブイ P [S8a-P 005/025]', model:'S8a-P 005/025', language:'ja', setCode:'S8a-P'},
];
const row = (name, extra = {}) => ({name, label:'', code:'', price:45000, image:'https://example.invalid/a.webp', cap:0, kind:'', genre:'ポケカ', out:false, ...extra});
// The same double wrapping as the real page: HTML in JSON in a JavaScript string with \x escapes.
function page(list, conf = {closed:false, closeHour:19}) {
  const html = '<!DOCTYPE html><script>\nvar CARDS = ' + JSON.stringify(list).replace(/\//g, '\\/') + ';\nvar CONF = ' + JSON.stringify(conf) + ';\n</script>';
  const inner = JSON.stringify(JSON.stringify({userHtml:html})).slice(1, -1)
    .replace(/\\"/g, '\\x22').replace(/[<>={}[\]]/g, c => '\\x' + c.charCodeAt(0).toString(16));
  return '<script>goog.script.init("' + inner + '", "", undefined);</script>';
}
const jst = (time, day = '23') => Date.parse('2026-12-' + day + 'T' + time + ':00+09:00');

test('reads Pokemon PSA rows only and keeps ended rows out of current prices', () => {
  const result = avereel.parse(page([row('ミュウex（205/165）'), row('イーブイ【P】{005/025} [S8a-P]', {out:true, price:9000}),
    row('ミュウex（205/165）', {kind:'BOX'}), row('ミュウex（205/165）', {genre:'ワンピ'}), row('ミュウex PSA9（205/165）'), row('番号なし')]), cards);
  assert.equal(result.sourceTotal, 6);
  assert.deepEqual(result.items.map(i => [i.verifiedCardId, i.price, i.active]), [['mew',45000,true], ['eevee',9000,false], [null,45000,true]]);
  assert(result.items.every(i => i.strictIdentity && i.fulfilment === 'mail'));
});

test('two prices for one card are held, an exact repeat counts once', () => {
  const held = avereel.parse(page([row('ミュウex（205/165）'), row('ミュウex SAR（205/165）', {price:30000})]), cards);
  assert.deepEqual(held.items.map(i => i.verifiedCardId), [null,null]);
  assert.equal(avereel.parse(page([row('ミュウex（205/165）'), row('ミュウex SAR（205/165）')]), cards).items.length, 1);
});

test('a closed, empty or changed page stops before replacing saved prices', () => {
  const list = [row('ミュウex（205/165）')];
  assert.throws(() => avereel.parse(page(list, {closed:true, closeHour:19}), cards), /受付は終了/);
  assert.throws(() => avereel.parse(page(list, {}), cards), /受付は終了/);
  assert.throws(() => avereel.parse(page([]), cards), /形式変更/);
  assert.throws(() => avereel.parse(page([{name:'ミュウex', price:1}]), cards), /形式変更/);
  assert.throws(() => avereel.parse('<html>工事中</html>', cards), /形式変更/);
  assert.throws(() => avereel.parse(page([row('BOX', {kind:'BOX'})]), cards), e => e.emptyListing === true);
});

test('a few odd rows lose only their own price, many stop the list and say which item changed', () => {
  const plain = Array.from({length:99}, (_, i) => row('番号なし' + i));
  const one = avereel.parse(page([...plain, row('ミュウex（205/165）', {price:null})]), cards);
  assert.equal(one.oddRows, 1); assert.equal(one.items.length, 100);
  assert.deepEqual(one.items.filter(i => i.verifiedCardId).map(i => [i.price, i.active]), [[null,false]]);
  const unknown = avereel.parse(page([...plain, row('ミュウex（205/165）', {out:undefined})]), cards).items.find(i => i.verifiedCardId);
  assert.deepEqual([unknown.price, unknown.active], [null,false], 'a price without an open or ended mark is not used');
  assert.equal(avereel.parse(page([...plain, row(null)]), cards).items.length, 99, 'a row without a name is left out');
  assert.throws(() => avereel.parse(page([...plain.slice(3), ...plain.slice(0,3).map(r => ({...r, price:'45,000'}))]), cards), /形式変更.*99行中 値段3/);
});

test('a list stopped by a changed page is read again only by a newer reader', () => {
  const hold = require('./buyback_hold_review'), stopped = {reviewStatus:'format-review', reviewAdapterVersion:null, lastAttempt:new Date(jst('14:02')).toISOString()};
  assert.equal(shop.adapterVersion, avereel.VERSION);
  const may = (review, id = shop.id) => hold.canAttempt(review, jst('14:02', '24'), false, id);
  assert(may(stopped)); assert(!may({...stopped, reviewAdapterVersion:avereel.VERSION}));
  assert(!may({...stopped, reviewStatus:'access-review'}), 'a refused access is never retried by a new reader');
  assert(!may(stopped, 'shinsoku'), 'no other shop restarts this way');
});

test('one good reading a day from 13:30, and a second try only after a failure', async () => {
  const iso = (...a) => new Date(jst(...a)).toISOString();
  for (const [time, open] of [['05:12',false], ['13:29',false], ['13:30',true], ['17:40',true], ['18:29',true], ['18:30',false], ['19:05',false]])
    assert.equal(adapterRefreshDue(shop, undefined, jst(time)), open, time);
  const good = {lastAttempt:iso('14:05'), lastSuccess:iso('14:05')};
  assert(!adapterRefreshDue(shop, good, jst('17:40')));
  assert(adapterRefreshDue(shop, good, jst('13:40', '24')));
  const failed = {lastAttempt:iso('14:05'), lastSuccess:iso('14:05', '22')};
  assert(!adapterRefreshDue(shop, failed, jst('16:20')));
  assert(adapterRefreshDue(shop, failed, jst('17:40')));
  const priority = require('node:fs').readFileSync(require('node:path').join(__dirname, 'run_priority_price_refresh.js'), 'utf8');
  assert.match(priority, /if \(avereelOnly\) run\('work\/update_shop_buybacks\.js',\[\],\{\.\.\.env,SHOP_BUYBACK_SOURCE_ONLY:'avereel-mail'\},'source'\)/);
  let calls = 0;
  const now = () => jst('17:40');
  const fetchImpl = async (url, options) => { calls++; assert.equal(url, avereel.URL); assert.equal(options.redirect, 'manual'); assert(!options.method); return new Response(page([row('ミュウex（205/165）')])); };
  assert.equal(avereel.parse(await access.readPage(shop.id, {fetchImpl, now}), cards).items.length, 1);
  assert.equal(calls, 1);
  await assert.rejects(access.readPage(shop.id, {now, fetchImpl:async () => new Response('', {status:429})}), /HTTP 429/);
});

test('the source stays off unless its permission is recorded', () => {
  assert.equal(require('./buyback-source-permissions.json').sources[shop.id].status, 'public-page');
});
