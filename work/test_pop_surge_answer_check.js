'use strict';

const assert = require('node:assert/strict');
const { summarize } = require('../gemrate-pop-model');
const { check, formatTable } = require('./pop_surge_answer_check');

const date = '2026-11-13', followUp = '2026-12-13';
const history = { dates: ['2026-10-13', date, followUp], cards: {} };
const listings = new Map();
const gemrate = { cards: {}, population: { cards: {} } };

function observePop(input, id, rateTimes100, end, start) {
  const row = [id, 10000 + rateTimes100, 20000, end, ''];
  input.cards[id] = row;
  input.population.cards[id] = summarize(row, [[start, 10000, 19000], [end, row[1], row[2]]]);
}
function pop(id, rateTimes100, end = date, start = '2026-10-23') {
  observePop(gemrate, id, rateTimes100, end, start);
}
function price(id, ...rows) {
  history.cards[id] = rows.map(([d, amount]) => [d, null, amount]);
}
function listing(id, d, count = 1, grade = 'psa') {
  if (!listings.has(d)) listings.set(d, new Map());
  listings.get(d).set(id, { [grade]: { lower: count, exact: true } });
}

pop('fixed', 490);
price('fixed', ['2026-12-14', 50000], ['2026-11-10', 10000], ['2026-12-10', 12000], ['2026-11-14', 40000]);
listing('fixed', '2026-11-12', 1, 'raw');

pop('top-missing', 800);
price('top-missing', [date, 20000], ['2026-12-09', 22000], ['2026-12-14', 24000]);
listing('top-missing', date);

pop('down', 200);
price('down', [followUp, 18000], [date, 20000], ['2026-12-12', 18500], ['2026-11-12', 12500]);
listing('down', date);

pop('flat', 100);
price('flat', [date, 11000], [followUp, 11000]);
listing('flat', date);

pop('small-rise', 0);
price('small-rise', [date, 15000], [followUp, 15001]);
listing('small-rise', date);

pop('older-pop', 300, '2026-10-14', '2026-09-23');
price('older-pop', [date, 10000], [followUp, 9000]);
listing('older-pop', '2026-11-09');

for (const id of ['late-price', 'price-too-old', 'late-listing', 'zeroed-listing', 'low-price']) {
  pop(id, 900);
  price(id, [date, 20000], [followUp, 30000]);
  if (id !== 'late-listing') listing(id, date);
}
price('late-price', ['2026-11-14', 20000], [followUp, 30000]);
price('price-too-old', ['2026-11-09', 20000], [followUp, 30000]);
price('low-price', [date, 9999], ['2026-11-14', 20000], [followUp, 30000]);
listing('late-listing', '2026-11-14');
listing('zeroed-listing', '2026-11-12');
listing('zeroed-listing', date, 0);
listing('zeroed-listing', '2026-11-14');

pop('short', 900, date, '2026-10-24');
pop('stale', 900, '2026-10-13', '2026-09-22');
pop('new-short', 900, '2026-11-14', '2026-11-05');
for (const id of ['short', 'stale', 'new-short']) {
  price(id, [date, 20000], [followUp, 30000]);
  listing(id, date);
}

const early = { cards: {}, population: { cards: {} } };
observePop(early, 'fixed', 500, '2026-10-12', '2026-09-21');
const future = { cards: {}, population: { cards: {} } };
observePop(future, 'fixed', 500, '2026-11-14', '2026-10-24');
const versions = [{ sha: 'b', gemrate }, { sha: 'a', gemrate }, { sha: 'c', gemrate: future },
  { sha: 'd', gemrate: early }, { sha: 'e', gemrate: { cards: {} } }];
const readDates = [];
const readListings = asOf => {
  readDates.push(asOf);
  return listings;
};

const report = check(history, versions, readListings);
assert.deepEqual(readDates, [date], 'listing history is requested as of D once per date');
assert.deepEqual(report.futureOrigins, [{ sha: 'c', date: '2026-11-14', followUp: '2026-12-14' }]);
assert.deepEqual(report.origins.map(origin => origin.sha), ['a', 'b']);
assert.deepEqual(report.origins[0], {
  sha: 'a', date, followUp, stage2Cards: 9, measurablePopCards: 11, missingStage2Pop: 3, percentile90Pct: 6.45,
  groups: {
    fixed: { classified: 2, compared: 1, missingPrices: 1, medianChangePct: 20, up: 1, flat: 0, down: 0 },
    percentile: { classified: 1, compared: 0, missingPrices: 1, medianChangePct: null, up: 0, flat: 0, down: 0 },
    other: { classified: 5, compared: 5, missingPrices: 0, medianChangePct: 0, up: 2, flat: 1, down: 2 },
  },
});
assert.equal(report.total.versions, 2);
assert.equal(report.total.dates, 1);
assert.equal(report.total.groups.percentile.missingPrices, 2);
assert.deepEqual(report.total.groups.other,
  { classified: 10, compared: 10, missingPrices: 0, medianChangePct: 0, up: 4, flat: 2, down: 4 });

const repeated = check(history, [...versions].reverse(), readListings);
assert.equal(JSON.stringify(repeated), JSON.stringify(report));
assert.equal(formatTable(repeated), formatTable(report));
assert.match(formatTable(report), /\| TOTAL \| - \| 2 \| - \| At or above P90 \| 2 \| 0 \| 2 \| - \| 0\/0\/0 \|/);

const ties = { cards: {}, population: { cards: {} } };
for (const id of ['fixed', 'down']) observePop(ties, id, 490, date, '2026-10-23');
const tied = check(history, [{ sha: 'tie', gemrate: ties }], readListings).origins[0];
assert.equal(tied.percentile90Pct, 4.9);
assert.equal(tied.groups.percentile.classified, 2, 'include ties at the percentile cutoff');
assert.equal(tied.groups.fixed.classified, 2, 'include equality at the fixed threshold');
assert.equal(tied.groups.other.classified, 0);
assert.equal(tied.groups.percentile.medianChangePct, 5);

console.log('PASS PSA10 population answer check: as-of inputs, price windows, group cutoffs, missing prices, and repeatability');
