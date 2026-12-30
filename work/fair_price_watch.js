'use strict';
// Owner 2026-12-31「出遅れ…この考え方の弱点だと思う。それをこれからの課題として」: the fall is measured from the fair price
// (30-day average), so a card that is really going up is held back until its average follows. This keeps, behind the
// scenes, every card that measuring from today's price would have put on the 早見表 with a higher line, so that the cost of
// waiting can be counted later. Nothing on the site reads it, and it makes no request.
// Review: node work/fair_price_watch.js
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'work/fair-price-watch.jsonl';
const DAY = 86400000;
const KEEP_DAYS = 240;
// A card that is back within these days is the same wait, not a new one.
const GAP_DAYS = 3;
const KINDS = ['lower', 'sheet', 'candidate'];
const dayOf = date => Date.parse(date + 'T00:00:00Z') / DAY;

// The same calculation, with the card's 30-day average hidden for the moment.
function fromToday(state, id, run) {
  const averages = state.floorCalibration?.averages, row = averages?.[id];
  if (!row) return run();
  averages[id] = row.slice(0, 2);
  try { return run(); } finally { averages[id] = row; }
}

// reasons: why the search leaves the card out today, without the drop guard's own reason.
function entry(api, card, {reasons, candidate, buy, atPrice, limitsOf}) {
  const fair = api.dropGuardFairPrice?.(card);
  if (!fair) return null;
  const line = limitsOf().stress, old = fromToday(api.state, card.id, () => limitsOf().stress);
  const wouldBe = !candidate && !reasons.length && buy > 0 && !atPrice(buy).regularReasons.length
    && fromToday(api.state, card.id, () => api.dropGuardHolds(card, buy));
  const offer = card.currentStoreOffer, price = offer && offer.available !== false && offer.value > 0 ? offer.value : buy;
  const near = value => value > 0 && price > 0 && price <= value * (1 + api.storeNearCapPct / 100);
  if (!wouldBe && !(near(old) && old > (line || 0))) return null;
  const long = api.state.floorCalibration.averages[card.id][0];
  return {id: card.id, name: card.name, kind: wouldBe ? 'candidate' : near(line) ? 'lower' : 'sheet',
    psa10: card.psa10, fair, long, line: line > 0 ? line : null, old: old > 0 ? old : null, price: price > 0 ? price : null};
}

const read = file => fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : [];

// One row per wait: the numbers of its first day, and the last day it was still held back.
function merge(rows, entries, date) {
  const today = dayOf(date);
  const kept = rows.filter(row => row.from <= date && today - dayOf(row.to) <= KEEP_DAYS).map(row => ({...row}));
  for (const {plan, ...found} of entries) {
    const open = kept.find(row => row.plan === plan && row.id === found.id && today - dayOf(row.to) <= GAP_DAYS);
    if (!open) kept.push({from: date, to: date, plan, ...found});
    else {
      open.to = date;
      if (KINDS.indexOf(found.kind) > KINDS.indexOf(open.kind)) open.kind = found.kind;
    }
  }
  return kept;
}

function record(root, personal, date) {
  const profiles = personal.filter(profile => Array.isArray(profile.fairWaits));
  if (!profiles.length) return null;
  const file = path.join(root, FILE);
  const rows = merge(read(file), profiles.flatMap(profile => profile.fairWaits.map(row => ({plan: profile.id, ...row}))), date);
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, rows.map(row => JSON.stringify(row) + '\n').join(''));
  fs.renameSync(temporary, file);
  return rows;
}

const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length ? sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2 : null;
};
// How PSA10 moved after each wait began, by the direction of the fair price in the month before it.
function review(rows, history, date) {
  const today = dayOf(date), groups = new Map();
  const average = (days, end) => {
    const prices = days.filter(row => row[2] > 0 && dayOf(row[0]) <= end && dayOf(row[0]) > end - 30).map(row => row[2]);
    return prices.length >= 15 ? prices.reduce((sum, price) => sum + price, 0) / prices.length : null;
  };
  for (const row of rows) {
    const days = history[row.id] || [], start = dayOf(row.from);
    const before = average(days, start - 30), move = before ? (row.fair / before - 1) * 100 : null;
    const last = days.filter(day => day[2] > 0 && dayOf(day[0]) <= today).at(-1);
    if (!last) continue;
    const direction = move == null ? '不明' : move >= 10 ? '適正価格が上昇（月10%以上）' : move <= -10 ? '適正価格が下落（月10%以上）' : '適正価格は横ばい';
    const key = `${row.plan} ${row.kind} ${direction}`;
    if (!groups.has(key)) groups.set(key, []);
    // Kept its height: buying at the old line would have been right. Back at the fair price: waiting was right.
    groups.get(key).push({days: today - start, changePct: (last[2] / row.psa10 - 1) * 100, belowFair: last[2] <= row.fair});
  }
  return [...groups].sort(([a], [b]) => a < b ? -1 : 1).map(([key, list]) => ({key, waits: list.length,
    medianDays: median(list.map(x => x.days)), medianChangePct: Math.round(median(list.map(x => x.changePct)) * 10) / 10,
    keptOrRose: list.filter(x => x.changePct >= 0).length, fellToFair: list.filter(x => x.belowFair).length}));
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const history = require('./history_partitions').readHistory(root, 'work/market_stability_history.json');
  const rows = read(path.join(root, FILE));
  console.log(`${rows.length}件 ${history.dates.at(-1)} 時点`);
  console.table(review(rows, history.cards, history.dates.at(-1)));
}
module.exports = {FILE, entry, fromToday, merge, record, review, read};
