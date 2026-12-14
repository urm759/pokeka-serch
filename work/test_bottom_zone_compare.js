'use strict';

const assert = require('node:assert/strict');
const {
  freezeVersions, watchRows, verifyWatch, phaseRows, outcomes, summarize, withToleranceBands, check,
} = require('./bottom_zone_compare');

const date = '2026-12-07';
const version = (sha, at, phase, asOf = date, watchAsOf = date, committedAt = at) => ({
  sha, committedAt, digest: { date, generatedAt: at,
    market: { asOf, phase: { key: phase } }, bottomWatch: { asOf: watchAsOf, counts: {} } },
});
const [frozen] = freezeVersions([
  version('future-commit', '2026-12-07T14:30:00Z', 'bottom', date, date, '2026-12-07T15:00:00Z'),
  version('latest-stale', '2026-12-07T14:20:00Z', 'bottom', '2026-12-06'),
  version('same-day', '2026-12-07T14:10:00Z', 'slowing'),
  version('early', '2026-12-07T05:00:00Z', 'bottom'),
]);
assert.equal(frozen.versions, 3);
assert.equal(frozen.phase.sha, 'same-day');
assert.equal(frozen.watch.sha, 'latest-stale');
assert.deepEqual(frozen.phaseVersions.map(row => row.phase), ['slowing', 'bottom']);

const price = (d, value, proof = 'same', hour = '01') =>
  [d, null, value, null, null, null, null, null, null, null, [d + 'T' + hour + ':00:00Z', proof]];
const origin = {
  cards: {
    marked: [price(date, 19000), price(date, 20000, 'same', '02'), price('2026-12-08', 99000)],
    control: [price('2026-12-04', 10000)],
    mismatch: [price(date, 30000)],
    unlisted: [price(date, 20000)],
    noPrice: [price('2026-12-03', 90000)],
  },
};
const listings = new Map([
  ['2026-12-04', new Map([['control', { raw: { lower: 1 } }]])],
  [date, new Map(['marked', 'mismatch', 'noPrice'].map(id => [id, { psa: { lower: 1 } }]))],
  ['2026-12-08', new Map([['unlisted', { raw: { lower: 4 } }]])],
]);
const saved = { marked: [3, '11-10', 20000, null, null, null, null, null, 'priority'] };
const RULE = { stage2MinPsa10: 10000, minSignals: 3 };
const rows = watchRows(date, [
  { id: 'marked', plan: 'priority', tolerance: 20 }, { id: 'marked', plan: 'value', tolerance: 90 },
  { id: 'control', plan: 'priority', tolerance: 10 }, { id: 'mismatch', plan: 'priority', tolerance: null },
  { id: 'unlisted', plan: 'priority' }, { id: 'noPrice', plan: 'priority' },
], origin, listings, { cards: { marked: [null, 1, 2, '2026-12-08'] } }, { RULE, signalsFor(id, rows, listings, pop) {
  if (id === 'marked') assert.equal(pop, null);
  assert(rows.every(row => row[0] <= date));
  return id === 'marked' ? { values: [true, true, null, true, false], count: 3 }
    : { values: [false, null, null, null, null], count: 0 };
} }, saved);
assert.deepEqual(rows.map(row => [row.id, row.price, row.listed]),
  [['control', 10000, false], ['marked', 20000, true], ['mismatch', 30000, false]]);
assert.equal(rows[1].plan, 'priority');
const signalOrder = ['bottom', 'listing', 'trades', 'pop', 'raw'];
assert(verifyWatch(rows, saved, 3, signalOrder, RULE, RULE).verified);
assert(!verifyWatch(rows, saved, 4, signalOrder, RULE, RULE).verified);
assert(!verifyWatch(rows, saved, 3, signalOrder, { ...RULE, minSignals: 4 }, RULE).verified);
const tolerance = withToleranceBands(rows);
assert.deepEqual(tolerance.thresholds, { priority: 15 });
assert.deepEqual(tolerance.rows.map(row => row.toleranceBand), ['low', 'high', 'unknown']);

const actual = { cards: {
  marked: [price('2027-01-06', 18000), price('2027-02-05', 22000), price('2027-03-08', 23000)],
  control: [price('2027-01-05', 15000), price('2027-01-07', 8000)],
  mismatch: [price('2027-01-06', 40000, 'other edition')],
} };
const result = outcomes(rows, actual, '2027-01-06');
assert.deepEqual(result[30].map(row => row.result), ['missing', 'matched', 'versionMismatch']);
assert(result[60].every(row => row.result === 'pending'));
assert.equal(result[91][0].due, '2027-03-08');
const legacy = { cards: { marked: [['2027-01-06', null, 15000]] } };
const oldEdition = { ...rows[1], proof: null, catalogIdentity: 'original edition' };
assert.equal(outcomes([oldEdition], legacy, '2027-01-06', new Map([['marked', 'other edition']]))[30][0].result, 'versionMismatch');
assert.equal(outcomes([oldEdition], legacy, '2027-01-06')[30][0].legacyIdentity, true);
assert.equal(summarize(result[30]).medianPct, -10);
assert.equal(summarize(result[30]).upPct, 0);
assert.equal(summarize(result[60]).medianPct, null);
assert.equal(summarize([{ origin: rows[0], result: 'matched', change: 1 },
  { origin: rows[1], result: 'matched', change: -7 }]).lowerQuartilePct, -5);
assert.deepEqual(phaseRows(date, 'bottom', origin, []).map(row => row.id), ['marked', 'mismatch', 'unlisted']);

const daily = [{ date, watch: { rows: tolerance.rows } },
  { date: '2026-12-08', watch: { rows: [{ ...rows[1], date: '2026-12-08', listed: false }] } }];
const report = check(daily, actual, '2027-01-06');
assert.equal(report.watch[30].other.pending, 1);
assert.equal(report.watchFirstByCard[30].other.pending, 0);
assert.equal(report.signals[30]['pop_1'].matched, 1);
assert.equal(report.tolerance[30].other_unknown.versionMismatch, 1);
assert.deepEqual(check(daily, actual, '2027-01-06'), report);
console.log('bottom zone: archived day, frozen groups, exact maturity, identity, repeated cards and tolerance passed');
