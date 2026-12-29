'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build, aggregate, keepPublished, sameCards, weekFlow, rawHistory } = require('./build_market_sales_history');
const { listingDays } = require('./build_market_trend');
const { identity } = require('./psa10_observation_evidence');

const root = path.resolve(__dirname, '..');
const published = require('../data/market-sales-history.json');
const through = require('../data/market-trend.json').date;
const rebuilt = aggregate(listingDays(root, through), require('./psa10-trade-observations.json'), require('../data/pokemon-cards.json'));
const total = ({ date, cards, listings, sold7, daysOfStock, flow }) => ({ date, cards, listings, sold7, daysOfStock, flow });
// Whole-market totals do not depend on price bands, so every published day must be reproducible from local records.
// Price-band rows keep the catalog price of the day they were written and are not rebuilt later.
// The newest published day is still filling: price refreshes add that day's trades and listings between daily
// builds, so it is rebuilt on the next daily run. Every finished day must match exactly.
const finished = published.days.slice(0, -1);
assert.deepEqual(rebuilt.days.slice(0, finished.length).map(total), finished.map(total), 'reproduce the published totals of finished days from local records');
assert(rebuilt.days.length >= published.days.length, 'local records keep every published day');
assert.deepEqual(Object.keys(published).sort(), ['days', 'raw', 'version']);
assert.deepEqual(published.raw.map(d => d.date), [...new Set(published.raw.map(d => d.date))].sort());
for (const d of published.raw) {
  assert(d.raw === undefined ? d.listings > 0 && d.psaListings > 0 : d.raw > 0 && d.psa10 > 0 && d.cards >= 200);
  if (d.listings !== undefined) assert(Number.isSafeInteger(d.listings) && Number.isSafeInteger(d.psaListings) && d.listed >= 200);
}
{ // Raw cards: always against the newest day, on the headline's cards; a card joining later does not move the line.
  const row = (raw, price, trades30 = 5, proof = 'p') => ({ raw, price, trades30, proof });
  const fill = make => new Map(Array.from({ length: 220 }, (_, i) => ['c' + i, make(i)]));
  const byDate = new Map([['2026-12-01', fill(() => row(1000, 20000, 0))], ['2026-12-02', fill(() => row(900, 10000))], ['2026-12-03', fill(() => row(800, 30000))]]);
  byDate.get('2026-12-03').set('new', row(9e9, 9e9));
  byDate.get('2026-12-01').set('new', row(1, 9999));
  for (let i = 0; i < 21; i++) byDate.get('2026-12-02').set('c' + i, row(1, 10000));
  const count = (lower, exact = true) => ({ raw: { lower, exact }, psa: { lower: lower * lower, exact: true }, proof: 'p' });
  const listings = new Map([['2026-12-02', fill(() => count(3))], ['2026-12-03', fill(() => count(2))]]);
  listings.get('2026-12-03').set('today only', count(44));
  listings.get('2026-12-03').set('lower bound', count(999, false));
  listings.get('2026-12-03').set('no psa', { raw: { lower: 5, exact: true }, proof: 'p' });
  assert.deepEqual(rawHistory({ dates: [...byDate.keys()], byDate }, listings), [
    { date: '2026-12-01', cards: 220, raw: 100, psa10: 100 },
    { date: '2026-12-02', cards: 220, raw: 90, psa10: 50, listings: 726, psaListings: 6336, listed: 220 },
    { date: '2026-12-03', cards: 221, raw: 80, psa10: 150, listings: 484, psaListings: 2816, listed: 221 }]);
  for (const r of byDate.get('2026-12-03').values()) r.trades30 = 4;
  assert.deepEqual(rawHistory({ dates: [...byDate.keys()], byDate }, new Map([['2026-12-03', new Map()]])), [], 'cards that no longer sell are not the market');
}
assert.deepEqual(published.days.map(d => d.date), [...new Set(published.days.map(d => d.date))].sort());
const fields = ['cards', 'daysOfStock', 'flow', 'listings', 'same', 'sold7'];
for (const { date, groups, ...day } of published.days) {
  assert.match(date, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(Object.keys(groups).sort(), ['atLeast100k', 'under100k', 'under10k', 'under30k']);
  assert(day.cards > 0);
  for (const row of [day, ...Object.values(groups)]) {
    assert.deepEqual(Object.keys(row).sort(), fields);
    for (const key of ['cards', 'listings', 'sold7']) assert(Number.isSafeInteger(row[key]) && row[key] >= 0);
    assert.equal(row.daysOfStock, row.sold7 ? Math.round(row.listings * 70 / row.sold7) / 10 : null);
    if (row.flow) {
      assert.deepEqual(Object.keys(row.flow), ['cards', 'sold', 'fresh']);
      assert(Object.values(row.flow).every(Number.isSafeInteger) && row.flow.cards >= 30 && row.flow.sold >= 70);
      // Price bands of a finished day may differ from the bands `flow` was first counted with; the whole market cannot.
      if (row === day) assert(row.flow.cards <= row.cards && row.flow.sold <= row.sold7);
    }
    if (row.same) {
      assert.deepEqual(Object.keys(row.same), ['cards', 'listings', 'sold7']);
      assert(Object.values(row.same).every(v => Number.isSafeInteger(v) && v >= 0) && row.same.cards >= 30);
    }
  }
}

{ // The newest day is its own yardstick; a card that is missing on one of the two days does not move the line.
  const newest = published.days.at(-1);
  assert.deepEqual(newest.same, { cards: newest.cards, listings: newest.listings, sold7: newest.sold7 });
  const cards = (n, listings, sold7) => new Map(Array.from({ length: n }, (_, i) => ['c' + i, [listings, sold7]]));
  const now = cards(40, 10, 4), then = cards(40, 20, 2);
  assert.deepEqual(sameCards(then, now), { cards: 40, listings: 800, sold7: 80 });
  then.delete('c0'); then.set('gone', [9999, 9999]);
  assert.deepEqual(sameCards(then, now), { cards: 39, listings: 800, sold7: 80 }, 'coverage changes alone do not move it');
  assert.deepEqual(sameCards(then, now, id => id !== 'c1'), { cards: 38, listings: 780, sold7: 78 }, 'one price band');
  assert.equal(sameCards(cards(29, 1, 1), now), null, 'too few shared cards');
  assert.equal(sameCards(cards(40, 1, 1), cards(40, 1, 0)), null, 'nothing sold today');
}

{ // New listings of a week = change in listings + sold, on cards seen on both days with the same identity and an exact count.
  const now = new Map(Array.from({ length: 40 }, (_, i) => ['c' + i, [10, 4, 'p']]));
  const before = new Map(Array.from({ length: 40 }, (_, i) => ['c' + i, { psa: { lower: 12, exact: true }, proof: 'p' }]));
  assert.deepEqual(weekFlow(now, before), { cards: 40, sold: 160, fresh: 80 });
  before.set('c0', { psa: { lower: 999, exact: false }, proof: 'p' });
  before.set('c1', { psa: { lower: 999, exact: true }, proof: 'other' });
  before.set('c2', { psa: null, proof: 'p' });
  before.delete('c3');
  assert.deepEqual(weekFlow(now, before), { cards: 36, sold: 144, fresh: 72 });
  assert.deepEqual(weekFlow(now, before, id => id !== 'c9'), { cards: 35, sold: 140, fresh: 70 }, 'one price band');
  assert.equal(weekFlow(new Map([...now].slice(0, 33)), before), null, 'too few cards');
  assert.equal(weekFlow(new Map([...now].map(([id, r]) => [id, [r[0], 1, r[2]]])), before), null, 'too few sales');
  assert.equal(weekFlow(now, undefined), null, 'no record a week before');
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
  const day = (date, cards) => ({ date, cards, same: cards, groups: { under10k: { cards, same: cards } } });
  const fresh = { days: ['11-11', '11-12', '11-13', '11-14', '11-15'].map(d => day(d, 9)) };
  const kept = ['11-11', '11-12', '11-13', '11-14'].map(d => day(d, 1));
  assert.deepEqual(keepPublished(fresh, kept).days.map(d => d.cards), [1, 1, 9, 9, 9]);
  assert.deepEqual(keepPublished(fresh, kept).days[0], { date: '11-11', cards: 1, same: 9, flow: null, groups: { under10k: { cards: 1, same: 9, flow: null } } });
  { // A finished day published before `flow` existed takes it once; afterwards the published one stays.
    const flowed = structuredClone(fresh), old = structuredClone(kept);
    for (const d of flowed.days) d.flow = d.groups.under10k.flow = 7;
    old[1].flow = old[1].groups.under10k.flow = 3;
    assert.deepEqual(keepPublished(flowed, old).days.map(d => [d.flow, d.groups.under10k.flow]), [[7, 7], [3, 3], [7, 7], [7, 7], [7, 7]]);
  }
  assert.deepEqual(keepPublished({ days: fresh.days.slice(0, 2) }, kept).days.map(d => d.cards), [9, 9]);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('PASS daily sales backfill, exact paired observations, identities, price bands and public totals');
