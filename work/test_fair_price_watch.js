'use strict';
// Owner 2026-12-31: the cards that measuring from the fair price holds back are kept behind the scenes, to count the cost later.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const watch = require('./fair_price_watch');

// A line of 10,000 yen from today's price, 8,000 yen from the fair price.
const row = [9000, 100, 8800];
const state = {floorCalibration: {averages: {a: row, plain: [9000, 100]}}};
const hidden = id => state.floorCalibration.averages[id].length === 2;
const api = {state, storeNearCapPct: 30, dropGuardFairPrice: card => state.floorCalibration.averages[card.id]?.[2] || null,
  dropGuardHolds: (card, buy) => buy <= (hidden(card.id) ? 10000 : 8000)};
const card = (id, price) => ({id, name: 'カード' + id, psa10: 11000, currentStoreOffer: price ? {value: price} : null});
const run = (price, extra = {}, id = 'a') => watch.entry(api, card(id, price), {candidate: false, reasons: [], buy: price || 9500,
  atPrice: () => ({regularReasons: []}), limitsOf: () => ({stress: hidden(id) ? 10000 : 8000}), ...extra});

assert.deepEqual(run(9500), {id: 'a', name: 'カードa', kind: 'candidate', psa10: 11000, fair: 8800, long: 9000, line: 8000, old: 10000, price: 9500});
assert.equal(state.floorCalibration.averages.a, row, 'the average is put back');
assert.throws(() => watch.fromToday(state, 'a', () => { throw Error('x'); }), /x/);
assert.equal(state.floorCalibration.averages.a, row, 'also after a failure');
assert.equal(run(7500, {candidate: true}).kind, 'lower', 'still a candidate, with a lower line');
assert.equal(run(12000, {reasons: ['利益条件']}).kind, 'sheet', 'near the old line only: it left the sheet');
assert.equal(run(13500, {reasons: ['利益条件']}), null, 'too far from either line');
assert.equal(run(null).kind, 'candidate', 'sold out: the price the search judged it at');
assert.equal(run(9500, {atPrice: () => ({regularReasons: ['検索ROI未達']})}).kind, 'lower', 'another condition also stops it');
assert.equal(run(9500, {}, 'plain'), null, 'a card at or below its fair price is not held back');
assert.equal(run(7500, {candidate: true, limitsOf: () => ({stress: 8000})}), null, 'the line did not move');

const wait = (id, kind, plan = 'user-value') => ({plan, id, kind, psa10: 11000, fair: 8800});
let rows = watch.merge([], [wait('a', 'lower')], '2026-12-31');
assert.deepEqual(rows, [{from: '2026-12-31', to: '2026-12-31', plan: 'user-value', id: 'a', kind: 'lower', psa10: 11000, fair: 8800}]);
rows = watch.merge(rows, [{...wait('a', 'candidate'), psa10: 12000}, wait('a', 'sheet', 'user-priority')], '2027-01-03');
assert.deepEqual(rows.map(x => [x.plan, x.from, x.to, x.kind, x.psa10]), [['user-value', '2026-12-31', '2027-01-03', 'candidate', 11000],
  ['user-priority', '2027-01-03', '2027-01-03', 'sheet', 11000]], 'the first day keeps its numbers; the strongest kind stays');
assert.deepEqual(watch.merge(rows, [], '2027-01-04'), rows, 'a wait that ended is kept');
assert.equal(watch.merge(rows, [wait('a', 'lower')], '2027-01-03')[0].kind, 'candidate', 'the same day again changes nothing');
assert.equal(watch.merge(rows, [wait('a', 'lower')], '2027-01-10').length, 3, 'a new wait after a break');
assert.equal(watch.merge(rows, [], '2027-12-31').length, 0, 'old waits are dropped');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fair-watch-'));
try {
  fs.mkdirSync(path.join(root, 'work'));
  assert.equal(watch.record(root, [{id: 'formal'}], '2026-12-31'), null);
  assert.equal(fs.existsSync(path.join(root, watch.FILE)), false, 'only the owner\'s own conditions are recorded');
  const personal = [{id: 'user-value', fairWaits: [run(9500)]}, {id: 'user-priority', fairWaits: []}];
  watch.record(root, personal, '2026-12-31');
  watch.record(root, personal, '2027-01-01');
  assert.deepEqual(watch.read(path.join(root, watch.FILE)).map(x => [x.plan, x.id, x.from, x.to]), [['user-value', 'a', '2026-12-31', '2027-01-01']]);
} finally { fs.rmSync(root, {recursive: true, force: true}); }

// Review: rising and falling fair prices are told apart, with what happened next.
const date = n => new Date(Date.UTC(2026, 10, 1 + n)).toISOString().slice(0, 10);
const series = (from, to, last) => Array.from({length: 76}, (_, n) => [date(n), 0, n === 75 ? last : n < 31 ? from : to]);
const begun = {from: date(60), to: date(62), plan: 'user-value', kind: 'candidate', psa10: 11000, fair: 10000};
const result = watch.review([{...begun, id: 'up'}, {...begun, id: 'down'}, {...begun, id: 'gone'}],
  {up: series(8000, 10000, 12100), down: series(12500, 10000, 9900)}, date(75));
assert.deepEqual(result.map(x => [x.key.split(' ')[2], x.waits, x.medianDays, x.medianChangePct, x.keptOrRose, x.fellToFair]),
  [['適正価格が上昇（月10%以上）', 1, 15, 10, 1, 0], ['適正価格が下落（月10%以上）', 1, 15, -10, 0, 1]]);

// The jobs that build the digest and publish only part of work/ must publish this record as well.
const workflows = path.join(__dirname, '..', '.github/workflows');
for (const name of ['update-pokemon-site.yml', 'update-cardrush-stock.yml'])
  assert.match(fs.readFileSync(path.join(workflows, name), 'utf8'), /git add work\/fair-price-watch\.jsonl/, name);
assert.match(fs.readFileSync(path.join(__dirname, 'build_daily_digest.js'), 'utf8'), /if \(!replay\) \{\s+try \{ require\('\.\/fair_price_watch'\)\.record/,
  'the GemRate job replays the digest and does not publish this record');
console.log('PASS fair price watch: only what the fair price holds back, one row per wait, no page reads it');
