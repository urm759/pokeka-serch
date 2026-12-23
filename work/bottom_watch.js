const { cardLabel } = require('./card_label');
const { readHistory } = require('./history_partitions');
// Bottom watch (AI-HANDOFF 4-J AE): a reference list for the daily report. It reads only saved
// observations (no source requests, no AI) and never changes candidates, conditions or calculations.
// It does not forecast a price. The PSA10/raw ratio is recorded for later checks but is not a signal.
const fs = require('node:fs');
const path = require('node:path');
const { dailyRows } = require('./build_psa10_period_statistics');
const { listingDays } = require('./build_market_trend');
const popModel = require('../gemrate-pop-model');

const DAY = 86400000;
const HISTORY_FILE = 'data/bottom-watch-history.json';
// Starting values. The bottom window and drop size are tuned later from the 30/60/91-day answer checks
// (owner 2026-12-05), so every recorded card also keeps the measured drop and range.
const RULE = {
  version: 1,
  stage2MinPsa10: 10000,
  dropFrom91dHighPct: 15, flatDays: 14, flatRangePct: 5, minFlatPoints: 8, minHistoryDays: 60,
  listingCompareDays: 14,
  tradeCompareDays: 30, tradeMin30: 2, tradeKeepRatio: 0.7,
  popMaxAgeDays: 30, popMinSpanDays: 7, popSlowRatio: 0.7,
  rawCompareDays: 14, rawMaxDropPct: 3,
  minSignals: 3, maxCards: 20, historyDays: 120,
};
const SIGNALS = ['bottom', 'listing', 'trades', 'pop', 'raw'];
const PLAN_LABELS = { 'user-priority': 'プライオリティ', 'user-value': 'バリュー' };

const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const positive = n => Number.isFinite(n) && n > 0;
const round1 = n => Math.round(n * 10) / 10;
function read(root, file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
// Latest row at or before `date`, no older than `maxAge` days before it.
function rowNear(rows, date, maxAge) {
  const row = rows.findLast(r => r[0] <= date);
  return row && daysBetween(row[0], date) <= maxAge ? row : null;
}

// (1) Price stopped falling: well below the 91-day high, then a narrow range for the last flatDays.
function bottomSignal(rows, asOf) {
  const last = rowNear(rows, asOf, 3);
  if (!last || !rows.length || daysBetween(rows[0][0], asOf) < RULE.minHistoryDays) return { value: null };
  const window = rows.filter(r => r[0] > shift(asOf, -91) && r[0] <= asOf).map(r => r[2]);
  const flat = rows.filter(r => r[0] > shift(asOf, -RULE.flatDays) && r[0] <= asOf).map(r => r[2]);
  if (flat.length < RULE.minFlatPoints) return { value: null };
  const now = last[2], high = Math.max(...window);
  const dropPct = round1((high - now) * 100 / high), rangePct = round1((Math.max(...flat) - Math.min(...flat)) * 100 / now);
  return { value: dropPct >= RULE.dropFrom91dHighPct && rangePct <= RULE.flatRangePct, dropPct, rangePct };
}
// (2) Fewer Mintore PSA10 listings than listingCompareDays ago. A censored count is used only when it still proves a fall.
function listingSignal(id, listings, asOf) {
  const dates = [...listings.keys()].filter(d => d <= asOf).sort();
  const nowDate = dates.findLast(d => listings.get(d).get(id)?.psa && daysBetween(d, asOf) <= 3);
  if (!nowDate) return { value: null };
  const now = listings.get(nowDate).get(id);
  const target = shift(nowDate, -RULE.listingCompareDays);
  const thenDate = dates.findLast(d => d <= target && daysBetween(d, target) <= 7 && listings.get(d).get(id)?.psa);
  const then = thenDate && listings.get(thenDate).get(id);
  if (!then || then.proof !== now.proof) return { value: null, now: now.psa.lower };
  if (now.psa.exact && then.psa.lower > now.psa.lower) return { value: true, now: now.psa.lower, then: then.psa.lower };
  if (now.psa.exact && then.psa.exact) return { value: false, now: now.psa.lower, then: then.psa.lower };
  return { value: null, now: now.psa.lower };
}
// (3) Trading continues: the saved 30-day PSA10 trade count did not drop (no new trade acquisition).
function tradeSignal(rows, asOf) {
  const now = rowNear(rows, asOf, 3), then = rowNear(rows, shift(asOf, -RULE.tradeCompareDays), 7);
  if (!now || !then || !Number.isFinite(now[7]) || !Number.isFinite(then[7])) return { value: null };
  return { value: now[7] >= RULE.tradeMin30 && now[7] >= then[7] * RULE.tradeKeepRatio, now: now[7], then: then[7] };
}
// (4) PSA10 count grows more slowly: GemRate daily increase in the last 30 days vs the 30-75 days before.
function popSignal(id, gemrate, asOf) {
  const row = gemrate?.cards?.[id], summary = gemrate?.population?.cards?.[id];
  if (!row || !summary || !popModel.valid(row, summary) || daysBetween(row[3], asOf) > RULE.popMaxAgeDays) return { value: null };
  const w30 = summary[3][1], w75 = summary[3][2];
  if (!w30 || !w75 || w75[0] >= w30[0]) return { value: null };
  const recentSpan = daysBetween(w30[0], row[3]), earlierSpan = daysBetween(w75[0], w30[0]);
  if (recentSpan < RULE.popMinSpanDays || earlierSpan < RULE.popMinSpanDays) return { value: null };
  const recent = (row[1] - w30[1]) / recentSpan, earlier = (w30[1] - w75[1]) / earlierSpan;
  if (!(earlier > 0)) return { value: null };
  return { value: recent <= earlier * RULE.popSlowRatio, recentDaily: round1(recent), earlierDaily: round1(earlier) };
}
// (5) Raw price also stopped falling.
function rawSignal(rows, asOf) {
  const now = rowNear(rows, asOf, 3), then = rowNear(rows, shift(asOf, -RULE.rawCompareDays), 7);
  if (!now || !then || !positive(now[1]) || !positive(then[1])) return { value: null };
  const changePct = round1((now[1] - then[1]) * 100 / then[1]);
  return { value: changePct >= -RULE.rawMaxDropPct, changePct };
}

function signalsFor(id, rows, listings, gemrate, asOf) {
  const detail = { bottom: bottomSignal(rows, asOf), listing: listingSignal(id, listings, asOf), trades: tradeSignal(rows, asOf),
    pop: popSignal(id, gemrate, asOf), raw: rawSignal(rows, asOf) };
  const values = SIGNALS.map(key => detail[key].value);
  return { detail, values, count: values.filter(v => v === true).length, judged: values.filter(v => v !== null).length };
}
const bits = values => values.map(v => v === true ? '1' : v === false ? '0' : '-').join('');

// personal: the owner's evaluated profiles; each may carry `watch` rows (cards inside that URL's price window).
function build(root, now, personal) {
  const history = readHistory(root, 'work/market_stability_history.json');
  if (!history?.cards) return null;
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const asOf = (history.dates || []).filter(d => d <= today).sort().at(-1);
  if (!asOf) return null;
  const listings = listingDays(root, asOf);
  const gemrate = read(root, 'data/gemrate-reference-summary.json');
  // One entry per card: the first of the owner's plans whose price window holds it.
  const entries = new Map();
  for (const profile of personal) {
    if (!Object.hasOwn(PLAN_LABELS, profile.id)) continue;
    for (const w of profile.watch || []) if (!entries.has(w.id)) entries.set(w.id, { ...w, plan: profile.id });
  }
  let eligible = 0;
  const shown = [], recorded = {};
  for (const [id, entry] of entries) {
    const rows = dailyRows(history.cards[id]).sort((a, b) => a[0].localeCompare(b[0])).filter(r => r[0] <= asOf);
    const last = rowNear(rows, asOf, 3);
    const listingNow = [...listings.keys()].filter(d => d <= asOf && daysBetween(d, asOf) <= 3).sort()
      .map(d => listings.get(d).get(id)).filter(Boolean).at(-1);
    // Stage 2: PSA10 at least 10,000 yen and a Mintore listing (PSA10 or raw), as in the market trend.
    if (!last || last[2] < RULE.stage2MinPsa10 || !(listingNow?.psa?.lower > 0 || listingNow?.raw?.lower > 0)) continue;
    eligible++;
    const s = signalsFor(id, rows, listings, gemrate, asOf);
    const ratio = positive(last[1]) ? Math.round(last[2] / last[1] * 100) / 100 : null;
    // Near the bottom means the price itself stopped falling (signal 1) plus enough of the other signals.
    if (s.values[0] !== true || s.count < RULE.minSignals) continue;
    recorded[id] = [s.count, bits(s.values), last[2], positive(last[1]) ? last[1] : null, ratio,
      s.detail.bottom.dropPct ?? null, s.detail.bottom.rangePct ?? null, entry.cap ?? null, entry.plan];
    shown.push({ id, name: cardLabel(entry.name).slice(0, 60), plan: PLAN_LABELS[entry.plan],
      count: s.count, judged: s.judged, signals: bits(s.values), dropPct: s.detail.bottom.dropPct ?? null,
      psa10: last[2], buy: entry.buy ?? null, referenceBuy: entry.buy == null ? (positive(last[1]) ? last[1] : null) : null,
      cap: entry.cap > 0 ? entry.cap : null, candidate: entry.candidate === true, reasons: entry.candidate ? [] : (entry.reasons || []).slice(0, 2) });
  }
  // More signals first; among equals, cards with a calculable cap (a price that would pay) come before the rest.
  shown.sort((a, b) => b.count - a.count || Number(b.cap != null) - Number(a.cap != null) ||
    (b.dropPct ?? -1) - (a.dropPct ?? -1) || a.id.localeCompare(b.id));
  const counts = { eligible, listed: shown.length, atLeast4: shown.filter(c => c.count >= 4).length, all5: shown.filter(c => c.count === 5).length };
  writeHistory(root, asOf, recorded);
  return { asOf, rule: RULE, counts, cards: shown.slice(0, RULE.maxCards) };
}

// Answer-check record: every listed card per day, kept for historyDays. Unlisted cards can be
// re-derived from the saved market history, so they are not copied here.
// Columns: [signals, bits, psa10, raw, psa10/raw, dropPct, rangePct, cap, plan].
function writeHistory(root, asOf, cards) {
  const saved = read(root, HISTORY_FILE, null);
  const savedDays = saved?.version === 1 ? saved.days : [];
  const existing = savedDays.find(d => d.date === asOf);
  const planColumn = saved?.columns?.indexOf('plan') ?? -1;
  // Reruns may still use the same observation date after a plan is retired.
  // Preserve that day's original record and let the live report use the new calculation.
  if (planColumn >= 0 && Object.values(existing?.cards || {}).some(row => {
    const plan = row?.[planColumn];
    return typeof plan === 'string' && !Object.hasOwn(PLAN_LABELS, plan);
  })) return;
  const days = savedDays.filter(d => d.date !== asOf && d.date > shift(asOf, -RULE.historyDays));
  days.push({ date: asOf, cards });
  days.sort((a, b) => a.date.localeCompare(b.date));
  const file = path.join(root, HISTORY_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, rule: RULE, signals: SIGNALS,
    columns: ['signals', 'bits', 'psa10', 'raw', 'psa10RawRatio', 'dropPct', 'rangePct', 'cap', 'plan'], days }));
}

module.exports = { build, signalsFor, RULE, SIGNALS, HISTORY_FILE };
