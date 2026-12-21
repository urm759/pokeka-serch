const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { summarize } = require('../gemrate-pop-model');
const { FILE: freshnessFile, frozenNote } = require('../market-source-freshness.mjs');
const { identity } = require('./psa10_observation_evidence');
const { build, marketFreshness, signalsFor, shift, HISTORY_FILE, GEMRATE_FILE, RULE, SIGNALS } = require('./ceiling_watch');
const { addCeilingWatch } = require('./build_daily_digest');

const asOf = '2026-12-21', now = Date.parse(`${asOf}T04:00:00Z`), id = 'test-card';
const card = { id, identityKey: 'identity', name: 'テストカード', language: 'ja' };
const dateAt = date => `${date}T03:00:00Z`;
const dates = Array.from({ length: 91 }, (_, i) => shift(asOf, i - 90));
const rows = dates.map((date, i) => [date, 5000, i < 65 ? 10000 : 12300, null, null, null, null,
  i < 65 ? 10 : 7, null, null, [dateAt(date), identity(card)]]);
const listingDay = (lower, exact = true, proof = 'identity') => new Map([[id, { proof, psa: { lower, exact } }]]);
const listingAgo = shift(asOf, -14);
const listingPair = (then, latest) => new Map([[listingAgo, then], [asOf, latest]]);
const listings = listingPair(listingDay(8), listingDay(14, false));
const buyback = new Map([[id, new Map([['shop', [[listingAgo, 0.80], [asOf, 0.73]]]])]]);
function pop(recent, earlier = 60, day = asOf) {
  const row = ['identity', 100 + earlier + recent, 300, day, 'https://example.invalid/'];
  const points = [[shift(day, -75), 100, 200], [shift(day, -30), 100 + earlier, 270], [day, row[1], row[2]]];
  return { cards: { [id]: row }, population: { cards: { [id]: summarize(row, points) } } };
}
const gemrate = pop(60);
const evaluate = (points = rows, input = {}) => signalsFor(id, points, { listings, gemrate, buyback, ...input }, asOf);
const values = result => SIGNALS.map(key => result.detail[key].value);

assert.deepEqual(values(evaluate()), [true, true, true, true, true, true]);
assert.equal(evaluate().count, 5, 'required rise is separate from the counted signals');
assert.equal(evaluate().bits, '111111');
assert.equal(evaluate().marked, true);
assert.deepEqual(values(evaluate(rows.map(row => [row[0], row[1], 10000, ...row.slice(3)]), {
  listings: listingPair(listingDay(8), listingDay(7)), gemrate: pop(20),
  buyback: new Map([[id, new Map([['shop', [[listingAgo, 0.80], [asOf, 0.76]]]])]]),
})), [false, true, false, false, false, false]);
assert.deepEqual(values(evaluate([], { listings: new Map(), gemrate: null, buyback: new Map() })), Array(6).fill(null));
assert.equal(evaluate(rows.slice(-60)).detail.rise.value, null, 'fewer than 60 days of history');
assert.equal(evaluate(rows.filter(row => row[0] <= shift(asOf, -14) || row[0] === asOf)).detail.stall.value, null);
assert.equal(evaluate(rows.map(row => row[0] === asOf ? [asOf, 5000, 11600, ...row.slice(3)] : row)).detail.stall.value, false);
assert.equal(evaluate(rows.map(row => row[0] === shift(asOf, -65) ? [row[0], 5000, 15000, ...row.slice(3)] : row)).detail.stall.value, false);
assert.equal(evaluate(rows.map(row => [row[0], row[1], row[2], ...row.slice(3, 7), 0])).detail.trades.value, false);
assert.equal(evaluate(rows.map(row => [row[0], row[1], row[2], ...row.slice(3, 7), null])).detail.trades.value, null);
assert.equal(evaluate(rows, { listings: listingPair(listingDay(8, false), listingDay(14)) }).detail.listing.value, null);
assert.equal(evaluate(rows, { listings: listingPair(listingDay(8, false), listingDay(7)) }).detail.listing.value, null);
assert.equal(evaluate(rows, { listings: listingPair(listingDay(8), listingDay(14, true, 'other')) }).detail.listing.value, null);
assert.equal(evaluate(rows, { gemrate: pop(60, 60, shift(asOf, 1)) }).detail.pop.value, null);
assert.equal(evaluate(rows, { gemrate: pop(60, 0) }).detail.pop.value, null);
assert.equal(evaluate(rows, { listings: new Map(), buyback: new Map() }).marked, true, 'three supporting signals suffice');
assert.equal(evaluate(rows, { listings: new Map(), buyback: new Map(), gemrate: null }).marked, false);
assert.deepEqual(values(evaluate(rows, { frozen: true })), [null, null, null, null, true, null]);

const receipt = (date, hash) => [dateAt(date), null, hash];
const profile = receipts => marketFreshness(receipts, null, new Map([[id, rows]]), dates, now);
const runStart = shift(asOf, -7), runLast = shift(asOf, -1);
const recentFreeze = profile([receipt(runStart, 'held'), receipt(runLast, 'held'), receipt(asOf, 'new')]);
assert.equal(recentFreeze.frozenAt(Date.parse(dateAt(asOf))), undefined, 'new payload ends the freeze at its receipt time');
assert.equal(recentFreeze.frozenPoint(asOf, `${asOf}T02:00:00Z`), true, 'the same JST date can contain frozen and fresh observations');
assert.equal(recentFreeze.frozenPoint(runStart, `${runStart}T02:00:00Z`), false, 'observations before the confirmed run stay usable');
assert.deepEqual(evaluate(rows, { market: recentFreeze }).detail.stall, { value: null, flatPoints: 7 });
const eightDays = profile([receipt(shift(asOf, -6), 'held'), receipt(runLast, 'held'), receipt(asOf, 'new')]);
assert.equal(evaluate(rows, { market: eightDays }).detail.stall.flatPoints, RULE.minFlatPoints);
assert.equal(evaluate(rows, { market: eightDays }).detail.stall.value, true);
const overnightCopy = profile([[`${runLast}T13:00:00Z`, null, 'same'], receipt(asOf, 'same')]);
assert.equal(overnightCopy.frozenPoint(asOf, dateAt(asOf)), false);
assert.equal(overnightCopy.copiedPoint(asOf, dateAt(asOf)), true, 'a repeated receipt on a new date adds no stall point');

const frozenTradeThen = shift(asOf, -30);
const oldFreeze = profile([receipt(frozenTradeThen, 'old-trade'), receipt(shift(frozenTradeThen, 1), 'old-trade'),
  receipt(shift(frozenTradeThen, 2), 'fresh-trade'), receipt(listingAgo, 'old-listing'),
  receipt(shift(listingAgo, 1), 'old-listing'), receipt(shift(listingAgo, 2), 'fresh-listing')]);
const oldSignals = evaluate(rows, { market: oldFreeze });
assert.equal(oldSignals.detail.listing.value, null, 'frozen listing comparator is not replaced by an earlier fresh count');
assert.equal(oldSignals.detail.trades.value, null, 'frozen trade comparator is not replaced by an earlier fresh count');
const laggingRows = rows.slice(0, -1);
const laggingListings = new Map([[listingAgo, listingDay(8)], [runLast, listingDay(14)]]);
assert.deepEqual(values(evaluate(laggingRows, { listings: laggingListings, market: recentFreeze })).slice(0, 4),
  [null, null, null, null], 'a recovered source does not validate the endpoints of a lagging card');

const legacyDates = [shift(asOf, -2), shift(asOf, -1), asOf];
const legacy = new Map(Array.from({ length: RULE.minSnapshotCards }, (_, i) => [`card-${i}`,
  legacyDates.map((date, j) => [date, i, 10000, null, null, null, null, i === 0 && j === 2 ? 8 : 7])]));
const legacyMarket = marketFreshness([], null, legacy, legacyDates, now);
assert.deepEqual([...legacyMarket.copiedDays], [runLast], 'one changed card makes the full saved snapshot distinct');
assert.equal(legacyMarket.frozenPoint(runLast), true);
const knownHashes = marketFreshness([receipt(legacyDates[0], 'same-card-values-a'), receipt(runLast, 'same-card-values-b')],
  null, legacy, legacyDates, now);
assert.equal(knownHashes.frozenPoint(runLast), false, 'a different source hash overrides identical projected card values');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ceiling-watch-'));
function write(file, value) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(value));
}
function read(file) { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }

try {
  write('work/market_stability_history.json', { dates, cards: { [id]: rows } });
  write('work/mintore-listing-history/2026-12.json', { version: 1, source: 'MINTORE', receipts: [dateAt(listingAgo), dateAt(asOf)].map(at => [at]),
    cards: { [id]: { identityKey: card.identityKey, days: { [listingAgo]: [0, 8, 1], [asOf]: [1, 14, 0] } } } });
  write('data/pokemon-cards.json', [card]);
  write('data/shop-buyback-summary.json', { shops: { testShop: {}, staleShop: {} } });
  const quote = (date, price, priceDate = date) => ({ grade: 'PSA10', currency: 'JPY', identity: card.identityKey,
    identityAuditVersion: 3, observedAt: dateAt(date), price, priceDate });
  write('work/buyback-price-observations.json', { shops: { testShop: { [id]: {
    [listingAgo]: quote(listingAgo, 10000), [asOf]: quote(asOf, 9000),
  } }, staleShop: { [id]: { [listingAgo]: quote(listingAgo, 8000), [asOf]: quote(asOf, 9000, listingAgo) } } } });
  write(GEMRATE_FILE, gemrate);
  const prior = shift(asOf, -1);
  write(HISTORY_FILE, { version: 1, days: [{ date: shift(asOf, -120), cards: { expired: [] } },
    { date: prior, cards: { retained: [] } }, { date: asOf, cards: { replaced: [] } }] });
  const fresh = { version: 1, source: 'toreca-souba', payloadHash: 'fresh', firstSeenAt: dateAt(asOf), lastCheckedAt: dateAt(asOf) };
  write(freshnessFile, fresh);
  const result = build(root, now);
  assert.deepEqual(Object.keys(result.marks), [id]);
  assert.match(result.marks[id], /91日安値から\+23%.*14日の幅0%（更新14日）.*出品 8→14以上.*取引 30日 10→7.*買取\/PSA10比 8.13ポイント低下/);
  const history = read(HISTORY_FILE);
  assert.deepEqual(history.days.map(day => day.date), [prior, asOf]);
  assert.deepEqual(Object.keys(history.days[1].cards), [id]);
  const saved = history.days[1].cards[id];
  assert.deepEqual(saved.slice(0, 5), [5, '111111', 12300, 5000, 2.46]);
  assert.equal(saved[5].buyback.pairs[0].shop, 'testShop');
  assert.deepEqual(build(root, now), result);
  assert.deepEqual(read(HISTORY_FILE), history);

  const digest = { cardWarnings: {} };
  addCeilingWatch(root, digest, now);
  assert.deepEqual(digest.cardWarnings, { [id]: { ceiling: result.marks[id] } });
  const frozen = { ...fresh, firstSeenAt: dateAt(shift(asOf, -2)) };
  write(freshnessFile, frozen);
  assert.deepEqual(build(root, now), { frozenNote: frozenNote(frozen), marks: {} });
  addCeilingWatch(root, digest, now);
  assert.deepEqual(digest.cardWarnings, {});
  assert.equal(digest.ceilingWatch.frozenNote, frozenNote(frozen));
  assert.deepEqual(build(root, now + 86400000).marks, {});
  assert.deepEqual(read(HISTORY_FILE), history, 'freeze preserves saved days and never writes fresh marks');

  write(freshnessFile, null);
  write('work/mintore-listing-history/2026-12.json', { version: 1, source: 'MINTORE',
    receipts: [receipt(runLast, 'held'), receipt(asOf, 'held')], cards: {} });
  assert.match(build(root, now).frozenNote, /元サイトの更新停止中/);
  assert.deepEqual(read(HISTORY_FILE), history, 'the saved receipt run can independently stop a refresh');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('ceiling watch signals, freeze, registry and answer-check record passed');
