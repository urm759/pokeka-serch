'use strict';
// The cheapest in-stock shop price of each day, for the last 30 days (display only: no cap, verdict or condition uses it).
// It is kept inside work/purchase-price-observation-snapshot.json as `lows`; nothing extra is fetched.
// A run is [first day, last day, price, shop index]; equal neighbouring days share one run, days without stock have none.
const fs = require('node:fs'), path = require('node:path');
const SNAPSHOT = 'work/purchase-price-observation-snapshot.json';
// The 30 days before this record began, rebuilt from the saved snapshots. Used until the snapshot has its own record.
const SEED = 'work/shop-price-lows-seed.json';
const WINDOW_DAYS = 30, DAY = 86400000;
const jstDay = at => new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10);
const shift = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

function update(previous, at, rows) {
  const day = jstDay(at), start = shift(day, 1 - WINDOW_DAYS), shops = [...(previous?.shops || [])], cards = {};
  for (const [id, row] of Object.entries(rows)) {
    const runs = (previous?.cards?.[id] || []).filter(run => run[1] >= start).map(run => [run[0] < start ? start : run[0], ...run.slice(1)]);
    const last = runs.at(-1);
    // An observation older than the record (two jobs finishing out of order) must not rewrite a later day.
    if (row.price > 0 && row.source && (row.analyzable || last) && !(last?.[1] > day)) {
      let shop = shops.indexOf(row.source);
      if (shop < 0) shop = shops.push(row.source) - 1;
      if (last?.[1] === day) {
        if (row.price < last[2]) {
          if (last[0] === day) runs.pop(); else last[1] = shift(day, -1);
          runs.push([day, day, row.price, shop]);
        }
      } else if (last && last[1] === shift(day, -1) && last[2] === row.price && last[3] === shop) last[1] = day;
      else runs.push([day, day, row.price, shop]);
    }
    if (runs.length) cards[id] = runs;
  }
  return { version: 1, shops, cards };
}

// 晴れる屋2 put 状態A-D on one page from 2026-12-07, and until 2026-12-24 the cheapest (usually 状態D) was recorded as
// 状態A (see hareruya2_condition.js). Those days are left out unless the price is near what the card cost otherwise;
// with nothing to compare, the day is unknown. Has no effect once the period is older than the window.
const MIXED = { shop: '晴れる屋2状態A', from: '2026-12-07', to: '2026-12-24', least: 0.7 };
function withoutMixedConditions(lows, rows) {
  const shop = lows?.shops?.indexOf(MIXED.shop) ?? -1;
  if (shop < 0) return lows;
  const cards = {};
  for (const [id, runs] of Object.entries(lows.cards || {})) {
    const doubtful = run => run[3] === shop && run[0] >= MIXED.from && run[0] <= MIXED.to;
    const known = runs.filter(run => !doubtful(run)).map(run => run[2]);
    if (rows?.[id]?.price > 0) known.push(rows[id].price);
    const usual = known.sort((a, b) => a - b)[known.length >> 1];
    const kept = runs.filter(run => !doubtful(run) || run[2] >= usual * MIXED.least);
    if (kept.length) cards[id] = kept;
  }
  return { ...lows, cards };
}

function load(root) {
  const read = file => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch { return null; } };
  const snapshot = read(SNAPSHOT);
  return { rows: snapshot?.rows || null, lows: withoutMixedConditions(snapshot?.lows || read(SEED), snapshot?.rows) };
}

// The past days are compared with today's line, because the question is "how often could I have bought at this line".
function summary(lows, id, line, date) {
  if (!lows?.cards || !(line > 0)) return null;
  const start = shift(date, 1 - WINDOW_DAYS), result = { line, days: 0, hitDays: 0, lastHit: null, price: null, shop: null, day: null };
  for (const [first, last, price, shop] of lows.cards[id] || []) {
    if (last < start || first > date) continue;
    const from = first < start ? start : first, to = last > date ? date : last, days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
    result.days += days;
    if (price <= line) { result.hitDays += days; result.lastHit = to; }
    if (result.price === null || price <= result.price) Object.assign(result, { price, shop: lows.shops[shop], day: to });
  }
  return result;
}

module.exports = { update, withoutMixedConditions, load, summary, jstDay, SNAPSHOT, SEED, WINDOW_DAYS };