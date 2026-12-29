'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./acquisition_retry');
const { readHistory } = require('./history_partitions');
const { listingDays, marketDays, TRADED, PRICE_BANDS } = require('./build_market_trend');
const { identity } = require('./psa10_observation_evidence');
const { dailyObservations } = require('./psa10_trade_statistics');

const ROOT = path.resolve(__dirname, '..');
const FILE = 'data/market-sales-history.json';
const START = '2026-11-11';
const totals = () => ({ cards: 0, listings: 0, sold7: 0, daysOfStock: null });

function add(row, listings, sold7) {
  row.cards++;
  row.listings += listings;
  row.sold7 += sold7;
}

// Owner 12-28 wants the plain counts on the chart. The set of cards with both records changes every day (1,485-1,858),
// which moves the plain totals by itself. `same` is each past day put on today's cards: today's total times
// (that day / today) over the cards both days have. Always measured against the newest day, never chained: chaining
// day by day drifted 2-3% a week.
const SAME_MIN_CARDS = 30;
function sameCards(then, now, ids) {
  const total = [0, 0], from = [0, 0], to = [0, 0];
  let cards = 0;
  for (const [id, today] of now) {
    if (ids && !ids(id)) continue;
    const past = then.get(id);
    if (past) cards++;
    for (const i of [0, 1]) {
      total[i] += today[i];
      if (past) { from[i] += past[i]; to[i] += today[i]; }
    }
  }
  if (cards < SAME_MIN_CARDS || !to[0] || !to[1]) return null;
  return { cards, listings: Math.round(total[0] * from[0] / to[0]), sold7: Math.round(total[1] * from[1] / to[1]) };
}

// Owner 12-29 「新規出品と成約が逆転したら合図」: no source publishes new listings, so they are estimated as
// (listings now - 7 days ago) + sold in those 7 days, on the cards seen on both days. Withdrawn listings stay
// subtracted, so `fresh` can be below zero for a thin group. Too few cards or sales give no figure.
const FLOW_MIN_SOLD = 70;
function weekFlow(now, before, ids) {
  let cards = 0, sold = 0, fresh = 0;
  for (const [id, [listed, sold7, proof]] of now) {
    if (ids && !ids(id)) continue;
    const past = before?.get(id);
    if (!past?.psa?.exact || past.proof !== proof) continue;
    cards++;
    sold += sold7;
    fresh += sold7 + listed - past.psa.lower;
  }
  return cards >= SAME_MIN_CARDS && sold >= FLOW_MIN_SOLD ? { cards, sold, fresh } : null;
}

function aggregate(listings, trades, catalog) {
  const bands = new Map();
  for (const card of catalog) {
    const price = card.snkPsa10Price;
    if (!Number.isFinite(price) || price <= 0 || card.identityReviewRequired) continue;
    bands.set(card.id, { proof: identity(card), key: PRICE_BANDS.find(([max]) => price < max)[1] });
  }

  const days = new Map(), perCard = new Map();
  for (const [id, rows] of Object.entries(trades.cards)) {
    const band = bands.get(id);
    for (const [date, proof, sold7] of dailyObservations(rows)) {
      if (date < START || !Number.isSafeInteger(sold7) || sold7 < 0) continue;
      const listing = listings.get(date)?.get(id);
      if (!listing?.psa?.exact || listing.proof !== proof) continue;
      if (!days.has(date)) {
        const groups = Object.fromEntries(PRICE_BANDS.map(([, key]) => [key, totals()]));
        days.set(date, { date, ...totals(), groups });
        perCard.set(date, new Map());
      }
      perCard.get(date).set(id, [listing.psa.lower, sold7, proof]);
      const day = days.get(date);
      add(day, listing.psa.lower, sold7);
      if (band?.proof === proof) add(day.groups[band.key], listing.psa.lower, sold7);
    }
  }
  const newest = perCard.get([...days.keys()].sort().at(-1));
  for (const day of days.values()) {
    const then = perCard.get(day.date);
    const weekBefore = listings.get(new Date(Date.parse(day.date) - 7 * 86400000).toISOString().slice(0, 10));
    day.same = sameCards(then, newest);
    day.flow = weekFlow(then, weekBefore);
    for (const [, key] of PRICE_BANDS) {
      const inBand = id => bands.get(id)?.key === key;
      day.groups[key].same = sameCards(then, newest, inBand);
      day.groups[key].flow = weekFlow(then, weekBefore, inBand);
    }
    for (const row of [day, ...Object.values(day.groups)]) {
      if (row.sold7 > 0) row.daysOfStock = Math.round(row.listings * 70 / row.sold7) / 10;
    }
  }
  return { version: 1, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

// Owner 12-29 「予測はしなくていい。過去のデータから把握したい」: the past of raw cards beside PSA10. Each day is compared
// with the newest day on the cards both have, never chained day by day, and put on a scale where the first day is 100.
// The cards are chosen as in the headline (1万円以上 then, 30日5件以上 now): asking for sales on both days keeps only the
// survivors and turned PSA10's 91 days from +5% into +17% on 12-29. Four in five raw prices stand still for a week, so the middle card is always
// 0%; the average of log changes without the outer tenths shows the slow moves.
const LEVEL_MIN_CARDS = 200;
function middleLevel(logs) {
  const sorted = logs.sort((a, b) => a - b), cut = Math.floor(sorted.length / 10);
  const kept = sorted.slice(cut, sorted.length - cut);
  return Math.exp(kept.reduce((sum, value) => sum + value, 0) / kept.length);
}
function rawHistory({ dates, byDate }, listings) {
  const days = new Map(), newest = byDate.get(dates.at(-1));
  const base = {};
  for (const date of dates) {
    const raw = [], psa10 = [];
    for (const [id, then] of byDate.get(date)) {
      const now = newest.get(id);
      if (!now || !(then.raw > 0) || !(now.raw > 0) || !(now.price > 0) || !(then.price >= TRADED.minPrice) || !(now.trades30 >= TRADED.minTrades30) || (then.proof && now.proof && then.proof !== now.proof)) continue;
      raw.push(Math.log(then.raw / now.raw));
      psa10.push(Math.log(then.price / now.price));
    }
    if (raw.length < LEVEL_MIN_CARDS) continue;
    const level = { raw: middleLevel(raw), psa10: middleLevel(psa10) };
    base.raw ??= level.raw;
    base.psa10 ??= level.psa10;
    days.set(date, { date, cards: raw.length, raw: Math.round(level.raw / base.raw * 10000) / 100, psa10: Math.round(level.psa10 / base.psa10 * 10000) / 100 });
  }
  // Owner 12-29 「PSA10と素体の出品数の比較」: listings of both on the same cards, put on today's cards as in `sameCards`.
  // A card whose raw count is only a lower bound is left out of both.
  const listed = [...listings.keys()].sort(), today = listings.get(listed.at(-1));
  for (const date of listed) {
    const from = [0, 0], to = [0, 0], total = [0, 0];
    let cards = 0;
    for (const [id, now] of today) {
      if (!now.raw?.exact || !now.psa?.exact) continue;
      total[0] += now.raw.lower;
      total[1] += now.psa.lower;
      const then = listings.get(date).get(id);
      if (!then?.raw?.exact || !then.psa?.exact || then.proof !== now.proof) continue;
      cards++;
      from[0] += then.raw.lower;
      to[0] += now.raw.lower;
      from[1] += then.psa.lower;
      to[1] += now.psa.lower;
    }
    if (cards < LEVEL_MIN_CARDS || !to[0] || !to[1]) continue;
    const [rawListings, psaListings] = total.map((sum, i) => Math.round(sum * from[i] / to[i]));
    days.set(date, { ...(days.get(date) || { date }), listings: rawListings, psaListings, listed: cards });
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const OPEN_DAYS = 3;
function keepPublished(fresh, kept) {
  const cut = fresh.days.at(-OPEN_DAYS)?.date;
  const frozen = new Map(kept.filter(d => cut && d.date < cut).map(d => [d.date, d]));
  // The published totals of a finished day stay; `same` follows the newest day, so it is always the fresh one.
  // `flow` was added on 12-29: a day published before that takes the fresh one once, then keeps it.
  const flow = (old, now) => (old.flow === undefined ? now.flow : old.flow) ?? null;
  return { version: 1, days: fresh.days.map(d => {
    const old = frozen.get(d.date);
    return old ? { ...old, same: d.same, flow: flow(old, d), groups: Object.fromEntries(Object.entries(old.groups || {})
      .map(([key, row]) => [key, { ...row, same: d.groups[key].same, flow: flow(row, d.groups[key]) }])) } : d;
  }) };
}

function build(root = ROOT) {
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const through = read('data/market-trend.json').date;
  const listings = listingDays(root, through), prices = readHistory(root, 'work/market_stability_history.json', null);
  const fresh = aggregate(listings, read('work/psa10-trade-observations.json'), read('data/pokemon-cards.json'));
  const target = path.join(root, FILE);
  // Price bands use the catalog price of the day the history was written. Keep days already published so later
  // price moves do not rewrite them, except the newest three days: a day's trades and listings keep arriving until
  // that day ends (and a daily run can be missed), so those are rebuilt from the then-final records.
  const history = { ...keepPublished(fresh, fs.existsSync(target) ? read(FILE).days : []),
    ...(prices && { raw: rawHistory(marketDays(prices, through), listings) }) };
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== JSON.stringify(history)) atomicWrite(target, history, 0);
  return history;
}

if (require.main === module) console.log('Sales history: ' + build().days.length + ' days');
module.exports = { build, aggregate, keepPublished, sameCards, weekFlow, rawHistory };
