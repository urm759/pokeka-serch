'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build, aggregate, keepPublished } = require('./build_market_sales_history');
const { listingDays } = require('./build_market_trend');
const { identity } = require('./psa10_observation_evidence');

const root = path.resolve(__dirname, '..');
const published = require('../data/market-sales-history.json');
const through = require('../data/market-trend.json').date;
const rebuilt = aggregate(listingDays(root, through), require('./psa10-trade-observations.json'), require('../data/pokemon-cards.json'));
const total = ({ date, cards, listings, sold7, daysOfStock }) => ({ date, cards, listings, sold7, daysOfStock });
// Whole-market totals do not depend on price bands, so every published day must be reproducible from local records.
// Price-band rows keep the catalog price of the day they were written and are not rebuilt later.
// The newest published day is still filling: price refreshes add that day's trades and listings between daily
// builds, so it is rebuilt on the next daily run. Every finished day must match exactly.
const finished = published.days.slice(0, -1);
assert.deepEqual(rebuilt.days.slice(0, finished.length).map(total), finished.map(total), 'reproduce the published totals of finished days from local records');
assert(rebuilt.days.length >= published.days.length, 'local records keep every published day');
assert.deepEqual(Object.keys(published).sort(), ['days', 'version']);
assert.deepEqual(published.days.map(d => d.date), [...new Set(published.days.map(d => d.date))].sort());
const fields = ['cards', 'daysOfStock', 'listings', 'sold7'];
for (const { date, groups, ...day } of published.days) {
  assert.match(date, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(Object.keys(groups).sort(), ['atLeast100k', 'under100k', 'under10k', 'under30k']);
  assert(day.cards > 0);
  for (const row of [day, ...Object.values(groups)]) {
    assert.deepEqual(Object.keys(row).sort(), fields);
    for (const key of ['cards', 'listings', 'sold7']) assert(Number.isSafeInteger(row[key]) && row[key] >= 0);
    assert.equal(row.daysOfStock, row.sold7 ? Math.round(row.listings * 70 / row.sold7) / 10 : null);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-history-'));
try {
  const write = (file, value) => {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value));
  };
  const dates = ['2026-11-10', '2026-11-11', '2026-11-12'];
  const receipts = dates.map(date => [date + 'T00:00:00Z']);
  const cards = {}, trades = {}, catalog = [];
  function card(id, price, listings, sold7, exact = 1) {
    const identityKey = 'fixture-' + id;
    const proof = identity({ id, identityKey });
    cards[id] = { identityKey, days: Object.fromEntries(dates.map((date, i) => [date, [i, listings, exact, i, 999, 1]])) };
    trades[id] = dates.map((date, i) => [date, proof, sold7, 76, receipts[i][0], 'fixture']);
    catalog.push({ id, identityKey, snkPsa10Price: price });
  }
  card('a', 9999, 20, 7);
  card('b', 10000, 0, 3);
  card('c', 30000, 15, 0);
  card('d', 100000, 3, 1);
  card('unpriced', null, 1, 1);
  card('lower bound', 99, 50, 8, 0);
  card('different identity', 99, 50, 8);
  for (const row of trades['different identity']) row[1] = 'old-proof';
  card('no sales data', 99, 50, null);
  card('different days', 99, 50, 8);
  delete cards['different days'].days[dates[1]];
  trades['different days'] = [trades['different days'][1]];
  card('unconfirmed receipt date', 99, 50, 8);
  for (const row of Object.values(cards['unconfirmed receipt date'].days)) row[0] = 0;
  card('wrong trade date', 99, 50, 8);
  for (const row of trades['wrong trade date']) row[4] = receipts[0][0];
  trades.a.push([...trades.a[1].slice(0, 2), 9, 76, dates[1] + 'T01:00:00Z', 'fixture']);
  write('data/market-trend.json', { date: dates[2] });
  write('data/pokemon-cards.json', catalog);
  write('work/psa10-trade-observations.json', { version: 1, cards: trades });
  write('work/mintore-listing-history/2026-11.json', { version: 1, source: 'MINTORE', receipts, cards });
  const first = build(dir);
  assert.deepEqual(build(dir), first, 'same-day retries reproduce every day');
  assert.deepEqual(first.days.map(d => d.date), dates.slice(1));
  const [before, after] = first.days;
  assert.deepEqual([before.cards, before.listings, before.sold7, before.daysOfStock], [5, 39, 14, 19.5]);
  assert.deepEqual([after.cards, after.listings, after.sold7, after.daysOfStock], [5, 39, 12, 22.8]);
  assert.deepEqual(Object.values(before.groups).map(g => [g.cards, g.listings, g.sold7, g.daysOfStock]),
    [[1, 20, 9, 15.6], [1, 0, 3, 0], [1, 15, 0, null], [1, 3, 1, 21]]);
  for (const c of catalog) if (c.snkPsa10Price > 0) c.snkPsa10Price = 200000;
  write('data/pokemon-cards.json', catalog);
  const later = build(dir);
  assert.deepEqual(Object.values(later.days[1].groups).map(g => g.cards), [0, 0, 0, 4], 'open days follow today\'s prices');
  // Days older than the newest three keep what was published (price bands of that day); the newest three are rebuilt.
  const day = (date, cards) => ({ date, cards });
  const fresh = { days: ['11-11', '11-12', '11-13', '11-14', '11-15'].map(d => day(d, 9)) };
  const kept = ['11-11', '11-12', '11-13', '11-14'].map(d => day(d, 1));
  assert.deepEqual(keepPublished(fresh, kept).days.map(d => d.cards), [1, 1, 9, 9, 9]);
  assert.deepEqual(keepPublished({ days: fresh.days.slice(0, 2) }, kept).days.map(d => d.cards), [9, 9]);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('PASS daily sales backfill, exact paired observations, identities, price bands and public totals');
