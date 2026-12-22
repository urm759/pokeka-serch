const fs = require('node:fs');
const path = require('node:path');
const { FILE: FRESHNESS_FILE, SOURCE, frozenNote } = require('../market-source-freshness.mjs');
const { valid: validPop } = require('../gemrate-pop-model');
const { readHistory } = require('./history_partitions');
const { dailyRows } = require('./build_psa10_period_statistics');
const { listingDays } = require('./build_market_trend');
const { atomicWrite, lock } = require('./acquisition_retry');
const { calendarDay } = require('./psa10_observation_evidence');

const DAY = 86400000;
const HISTORY_FILE = 'data/ceiling-watch-history.json';
const GEMRATE_FILE = 'data/gemrate-reference-summary.json';
const RULE = {
  version: 1, priceWindowDays: 91, riseFrom91dLowPct: 15, minHistoryDays: 60,
  flatDays: 14, flatRangePct: 5, nearHighPct: 5, minFlatPoints: 8, minSnapshotCards: 200,
  listingCompareDays: 14, tradeCompareDays: 30, tradeDropRatio: 0.7,
  popMaxAgeDays: 30, popMinSpanDays: 7, popFastRatio: 1.3,
  buybackCompareDays: 14, buybackDropPct: 5, minSignals: 3, historyDays: 120,
};
const SIGNALS = ['rise', 'stall', 'listing', 'trades', 'pop', 'buyback'];
const UNKNOWN = Object.freeze({ value: null });
const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const span = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const round = value => Math.round(value * 100) / 100;
const positive = value => Number.isFinite(value) && value > 0;
const byDate = (a, b) => a[0].localeCompare(b[0]);
function read(root, file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function rowNear(rows, date, maxAge) {
  const oldest = shift(date, -maxAge);
  return rows.findLast(row => row[0] <= date && row[0] >= oldest);
}

function copiedSnapshotDays(cards, dates, receiptDays) {
  const previous = new Map(dates.map(date => [date, shift(date, -1)]));
  const totals = new Map(), unchanged = new Map();
  const increment = (counts, date) => counts.set(date, (counts.get(date) || 0) + 1);
  const fields = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (const rows of cards.values()) {
    let prior;
    for (const row of rows) {
      const [date] = row;
      if (!previous.has(date)) continue;
      increment(totals, date);
      if (prior?.[0] === previous.get(date) && !receiptDays.has(date) &&
          fields.every(i => (row[i] ?? null) === (prior[i] ?? null))) increment(unchanged, date);
      prior = row;
    }
  }
  return new Set([...unchanged].filter(([date, count]) => count >= RULE.minSnapshotCards &&
    count === totals.get(date) && count === totals.get(previous.get(date))).map(([date]) => date));
}

function marketFreshness(receipts, current, cards, dates, now) {
  const observations = receipts.map(([at, , hash]) => ({ at, hash }));
  if (current?.version === 1 && current.source === SOURCE) {
    for (const at of [current.firstSeenAt, current.lastCheckedAt]) observations.push({ at, hash: current.payloadHash });
  }
  const checked = observations.map(({ at, hash }) => ({ time: Date.parse(at), date: calendarDay(at), hash }))
    .filter(({ time, hash }) => time <= now && typeof hash === 'string' && hash.length > 0)
    .sort((a, b) => a.time - b.time);
  const receiptDays = new Set(checked.map(row => row.date));
  const runs = [];
  for (const row of checked) {
    const previous = runs.at(-1);
    if (previous?.hash === row.hash) previous.last = row;
    else runs.push({ hash: row.hash, first: row, last: row });
  }
  const periods = [], duplicates = new Map(), byDay = new Map();
  function index(map, start, end, period) {
    for (let date = start; date <= end; date = shift(date, 1)) {
      if (!map.has(date)) map.set(date, []);
      map.get(date).push(period);
    }
  }
  for (const [i, run] of runs.entries()) {
    const end = runs[i + 1]?.first.time ?? Infinity;
    const period = { first: run.first.time, last: run.last.time, end, hash: run.hash };
    if (period.last - period.first >= DAY) {
      periods.push(period);
      const through = calendarDay(new Date(Math.min(now, end - 1)).toISOString());
      index(byDay, run.first.date, through, period);
    } else if (run.first.date < run.last.date) {
      index(duplicates, shift(run.first.date, 1), run.last.date, period);
    }
  }
  const copiedDays = copiedSnapshotDays(cards, dates, receiptDays);
  function matches(map, date, at) {
    const windows = map.get(date);
    if (!windows) return false;
    const time = Date.parse(at);
    return windows.some(period => !Number.isFinite(time) || (time >= period.first && time < period.end));
  }
  const frozenPoint = (date, at) => copiedDays.has(date) || matches(byDay, date, at);
  return { periods, copiedDays, frozenPoint,
    frozenAt: at => periods.find(period => at >= period.first && at < period.end),
    copiedPoint: (date, at) => frozenPoint(date, at) || matches(duplicates, date, at) };
}

function priceSignals(rows, asOf, now, market) {
  if (!now || market?.frozenPoint(now[0], now[10]?.[0]) || rows[0][0] > shift(asOf, -RULE.minHistoryDays)) {
    return { rise: UNKNOWN, stall: UNKNOWN };
  }
  const start = shift(asOf, -RULE.priceWindowDays), flatStart = shift(asOf, -RULE.flatDays);
  let low = Infinity, high = 0, flatLow = Infinity, flatHigh = 0, flatPoints = 0;
  for (const row of rows) {
    const [date, , price] = row;
    if (date <= start) continue;
    if (date > asOf) break;
    low = Math.min(low, price);
    high = Math.max(high, price);
    if (date <= flatStart || market?.copiedPoint(date, row[10]?.[0])) continue;
    flatLow = Math.min(flatLow, price);
    flatHigh = Math.max(flatHigh, price);
    flatPoints++;
  }
  const price = now[2], risePct = (price - low) * 100 / low;
  const rise = { value: risePct >= RULE.riseFrom91dLowPct, pct: round(risePct), low };
  if (flatPoints < RULE.minFlatPoints) return { rise, stall: { value: null, flatPoints } };
  const rangePct = (flatHigh - flatLow) * 100 / price, fromHighPct = (high - price) * 100 / high;
  return { rise, stall: { value: rangePct <= RULE.flatRangePct && fromHighPct <= RULE.nearHighPct,
    rangePct: round(rangePct), fromHighPct: round(fromHighPct), high, flatPoints } };
}

function listingSignal(id, listings, asOf, market) {
  const at = date => listings.get(date)?.get(id);
  function latest(date, maxAge) {
    for (let age = 0; age <= maxAge; age++) {
      const day = shift(date, -age), row = at(day);
      if (row?.psa) return [day, row];
    }
    return [];
  }
  const [nowDate, now] = latest(asOf, 3);
  if (!now || market?.frozenPoint(nowDate, now.psa.observedAt)) return UNKNOWN;
  const [thenDate, then] = latest(shift(nowDate, -RULE.listingCompareDays), 7);
  const current = { now: now.psa.lower, nowExact: now.psa.exact, nowDate };
  if (!then || then.proof !== now.proof || market?.frozenPoint(thenDate, then.psa.observedAt)) return { value: null, ...current };
  // As in bottom watch, a censored count can prove the signal but cannot establish an exact comparison.
  const value = then.psa.exact && now.psa.lower > then.psa.lower ? true
    : now.psa.exact && then.psa.exact ? false : null;
  return { value, ...current, then: then.psa.lower, thenExact: then.psa.exact, thenDate };
}

function tradeSignal(rows, now, market) {
  if (!now || market?.frozenPoint(now[0], now[10]?.[0]) || !Number.isSafeInteger(now[7]) || now[7] < 0) return UNKNOWN;
  const then = rowNear(rows, shift(now[0], -RULE.tradeCompareDays), 7);
  if (!then || market?.frozenPoint(then[0], then[10]?.[0]) || !Number.isSafeInteger(then[7]) || then[7] < 0) return UNKNOWN;
  return { value: then[7] > 0 && now[7] * 100 <= then[7] * (RULE.tradeDropRatio * 100) && now[2] > then[2],
    now: now[7], then: then[7], nowDate: now[0], thenDate: then[0], priceThen: then[2] };
}

function popSignal(id, gemrate, asOf) {
  const row = gemrate?.cards?.[id], summary = gemrate?.population?.cards?.[id];
  if (!validPop(row, summary) || row[3] > asOf || span(row[3], asOf) > RULE.popMaxAgeDays) return UNKNOWN;
  const [, w30, w75] = summary[3];
  if (!w30 || !w75) return UNKNOWN;
  const recentSpan = span(w30[0], row[3]), earlierSpan = span(w75[0], w30[0]);
  if (recentSpan < RULE.popMinSpanDays || earlierSpan < RULE.popMinSpanDays) return UNKNOWN;
  const recent = (row[1] - w30[1]) / recentSpan, earlier = (w30[1] - w75[1]) / earlierSpan;
  if (earlier <= 0 || recent < 0 || row[2] < w30[2] || w30[2] < w75[2]) return UNKNOWN;
  return { value: recent >= earlier * RULE.popFastRatio, recentDaily: round(recent), earlierDaily: round(earlier),
    ratio: round(recent / earlier), dates: [w75[0], w30[0], row[3]] };
}

function buybackSignal(shops, asOf) {
  const pairs = [];
  for (const [shop, rows] of shops || []) {
    const now = rowNear(rows, asOf, 3);
    const then = now && rowNear(rows, shift(now[0], -RULE.buybackCompareDays), 7);
    if (then) pairs.push({ shop, thenDate: then[0], nowDate: now[0], then: then[1] * 100, now: now[1] * 100 });
  }
  if (!pairs.length) return UNKNOWN;
  const drops = pairs.map(pair => pair.then - pair.now).sort((a, b) => a - b);
  const drop = (drops[Math.floor((drops.length - 1) / 2)] + drops[Math.floor(drops.length / 2)]) / 2;
  return { value: drop >= RULE.buybackDropPct, dropPctPoints: round(drop),
    pairs: pairs.map(pair => ({ ...pair, then: round(pair.then), now: round(pair.now) })) };
}

function signalsFor(id, rows, { listings, gemrate, buyback, frozen, market }, asOf) {
  const now = rowNear(rows, asOf, 3);
  const paused = frozen || market?.copiedDays.has(asOf);
  const price = paused ? { rise: UNKNOWN, stall: UNKNOWN } : priceSignals(rows, asOf, now, market);
  const detail = { ...price, listing: paused ? UNKNOWN : listingSignal(id, listings, asOf, market),
    trades: paused ? UNKNOWN : tradeSignal(rows, now, market), pop: popSignal(id, gemrate, asOf),
    buyback: paused ? UNKNOWN : buybackSignal(buyback.get(id), asOf) };
  const values = SIGNALS.map(signal => detail[signal].value);
  const count = values.slice(1).filter(value => value === true).length;
  return { now, detail, count, marked: values[0] === true && count >= RULE.minSignals,
    bits: values.map(value => value === true ? '1' : value === false ? '0' : '-').join('') };
}

function buybackRows(root, history, catalog, now) {
  const source = read(root, 'data/shop-buyback-summary.json');
  if (!source?.shops || !catalog.length) return new Map();
  const observations = readHistory(root, 'work/buyback-price-observations.json');
  const permissions = read(root, 'work/buyback-source-permissions.json');
  for (const [shop, permission] of Object.entries(permissions?.sources || {})) {
    if (source.shops[shop]) source.shops[shop].acquisitionPermission = permission.status;
  }
  const { rows } = require('./build_buyback_support').joined(observations, history, catalog, source, now, 200);
  const cards = new Map();
  for (const row of rows) {
    if (row.timeSkewHours > 6 || row.priceDate !== row.date) continue;
    if (!cards.has(row.id)) cards.set(row.id, new Map());
    const shops = cards.get(row.id);
    if (!shops.has(row.shop)) shops.set(row.shop, []);
    shops.get(row.shop).push([row.date, row.ratio]);
  }
  for (const shops of cards.values()) for (const quotes of shops.values()) quotes.sort(byDate);
  return cards;
}

function load(root, now) {
  const history = readHistory(root, 'work/market_stability_history.json');
  const asOf = (history.dates || []).filter(date => date <= calendarDay(new Date(now).toISOString())).sort().at(-1);
  if (!asOf || !history.cards) return null;
  const savedCatalog = read(root, 'data/pokemon-cards.json');
  const catalog = Array.isArray(savedCatalog) ? savedCatalog : savedCatalog?.cards || [];
  const byId = new Map(catalog.map(card => [card.id, card]));
  const cards = new Map(Object.entries(history.cards).map(([id, rows]) => [id, dailyRows(rows, byId.get(id)).sort(byDate)]));
  const receipts = [], listings = listingDays(root, asOf, receipts);
  const dates = history.dates.filter(date => date <= asOf);
  return { asOf, dates, cards, catalog: byId, listings,
    market: marketFreshness(receipts, read(root, FRESHNESS_FILE), cards, dates, now),
    gemrate: read(root, GEMRATE_FILE), buyback: buybackRows(root, history, catalog, now) };
}

function title({ detail: { rise, stall, listing, trades, pop, buyback } }) {
  const count = (n, exact) => n + (exact ? '' : '以上');
  return [`91日安値から+${rise.pct}%`,
    stall.value && `14日の幅${stall.rangePct}%（更新${stall.flatPoints}日）・91日高値から${stall.fromHighPct}%下`,
    listing.value && `出品 ${count(listing.then, listing.thenExact)}→${count(listing.now, listing.nowExact)}`,
    trades.value && `取引 30日 ${trades.then}→${trades.now}`,
    pop.value && `PSA10増加 ${pop.earlierDaily}→${pop.recentDaily}枚/日（${pop.ratio}倍）`,
    buyback.value && `買取/PSA10比 ${buyback.dropPctPoints}ポイント低下（${buyback.pairs.length}店）`,
  ].filter(Boolean).join('・');
}

function writeHistory(root, asOf, cards) {
  const file = path.join(root, HISTORY_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const unlock = lock(file + '.lock');
  try {
    const saved = read(root, HISTORY_FILE);
    const latest = [asOf, ...(saved?.days || []).map(day => day.date)].sort().at(-1);
    const cutoff = shift(latest, -RULE.historyDays);
    const days = (saved?.version === 1 ? saved.days : []).filter(day => day.date !== asOf && day.date > cutoff);
    if (asOf > cutoff) days.push({ date: asOf, cards });
    days.sort((a, b) => a.date.localeCompare(b.date));
    const result = { version: 1, rule: RULE, signals: SIGNALS,
      columns: ['signals', 'bits', 'psa10', 'raw', 'psa10RawRatio', 'detail'], days };
    if (JSON.stringify(result) !== JSON.stringify(saved)) atomicWrite(file, result, 0);
  } finally { unlock(); }
}

function build(root, now) {
  const note = frozenNote(read(root, FRESHNESS_FILE));
  if (note) return { frozenNote: note, marks: {} };
  const input = load(root, now);
  if (!input) return null;
  const active = input.market.frozenAt(now);
  if (active) return { frozenNote: frozenNote({ version: 1, source: SOURCE, payloadHash: active.hash,
    firstSeenAt: new Date(active.first).toISOString(), lastCheckedAt: new Date(active.last).toISOString() }), marks: {} };
  const marks = {}, recorded = {}, cards = [];
  for (const [id, rows] of input.cards) {
    const result = signalsFor(id, rows, input, input.asOf);
    if (!result.marked) continue;
    const [, raw, psa10] = result.now;
    recorded[id] = [result.count, result.bits, psa10, positive(raw) ? raw : null,
      positive(raw) ? round(psa10 / raw) : null, result.detail];
    marks[id] = title(result);
    cards.push({ id, name: input.catalog.get(id)?.name || id, psa10, risePct: result.detail.rise.pct });
  }
  writeHistory(root, input.asOf, recorded);
  return { asOf: input.asOf, marks, cards };
}

module.exports = { build, load, listingSignal, marketFreshness, rowNear, signalsFor, shift, RULE, SIGNALS, HISTORY_FILE, GEMRATE_FILE };
