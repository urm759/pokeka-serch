'use strict';
// Owner 2027-01-01「新しいのってなんとかならない？…早めに仕入れ判断すると仕入れやすい」: a card of a new pack has no PSA10 price on
// みんトレ for months, so it can never be a candidate. Once the shops' buying prices have settled, it is shown in its own
// section of the digest (新しいパックの注目). It is never a candidate, never on the 早見表, and it makes no request.
// Review: node work/new_pack_watch.js
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'work/new-pack-watch.jsonl';
// Weekly buying prices from before these cards were linked (2027-01-01). Not needed after 2027-01-30.
const SEED = 'work/new-pack-buyback-seed.json';
const DAY = 86400000;
const MIN_SHOPS = 3, MIN_SAME_SHOPS = 2, MIN_GRADED = 100, NEW_DAYS = 365, OFFER_HOURS = 48;
// Two weeks alone is not enough: the 30th pack looked flat for two weeks in November and then more than halved.
const SPANS = [14, 28], MAX_FALL_PCT = 5, LOOKBACK_DAYS = 7;
const KEEP_DAYS = 400, GAP_DAYS = 3, SHOWN = 10;
const dayOf = date => Date.parse(String(date).slice(0, 10) + 'T00:00:00Z') / DAY;
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length ? sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2 : null;
};
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

// The cheapest shop that has it now; otherwise the last price seen, marked as such.
function shopOffer(card, now) {
  const compared = card.priceAggregation?.comparison || card.priceAggregation || {};
  const rows = [...(compared.included || []), ...(compared.excluded || [])].filter(row => row.kind === '販売価格' && row.value > 0
    && row.valid !== false && row.identityVerified !== false && !row.sourceBlocked && Number.isFinite(Date.parse(row.updatedAt)));
  const cheapest = list => list.sort((a, b) => a.value - b.value)[0];
  const fresh = row => now - Date.parse(row.updatedAt) <= OFFER_HOURS * 3600000;
  const row = cheapest(rows.filter(x => x.available && fresh(x))) || cheapest(rows.filter(x => x.available)) || cheapest(rows);
  return row ? {price: row.value, store: String(row.source).replace(/状態A$/, ''), at: row.updatedAt,
    ...(!row.available && {soldOut: true}), ...(row.available && !fresh(row) && {old: true})} : null;
}

// One card under one of the owner's two conditions. The line comes from the card search's own 参考のライン.
function entry(api, card, {plan, minimums, now}) {
  if (card.psa10 > 0 || (card.buybackAnalysis?.referenceRows || []).length < MIN_SHOPS) return null;
  const released = card.catalogCompletion?.rd || card.releaseDate;
  if (released && now - Date.parse(released) > NEW_DAYS * DAY) return null;
  const reference = api.buybackReference(card), own = reference?.plans.find(row => row.id === plan.id);
  if (!(own?.line > 0) || reference.quotes.length < MIN_SHOPS) return null;
  if (own.line < (plan.purchaseMin || 0) || !(own.profit >= minimums.profit) || !(own.annual >= minimums.annual)) return null;
  const offer = shopOffer(card, now);
  return {id: card.id, name: card.name, identity: card.identityKey || null, quotes: reference.quotes,
    psa10: reference.price, ...(reference.sold?.price === reference.price ? {sold: reference.sold.date} : {shop: reference.shop}), offer,
    plan: {plan: plan.id, label: own.label, line: own.line, profit: Math.round(own.profit), annual: Math.round(own.annual * 10) / 10,
      hitRate: own.hitRate, miss: Math.round(own.miss),
      buy: Boolean(offer && !offer.soldOut && !offer.old && offer.price <= Math.min(own.line, plan.purchaseMax || Infinity))}};
}

// How the same shops' buying price moved over the span, in percent. Null without two shops to compare.
function change(quotes, histories, date, span) {
  const end = dayOf(date) - span;
  const ratios = quotes.map(quote => {
    let found = null;
    for (const history of histories) (history?.shops?.[quote.shopId]?.[quote.id] || []).forEach((price, index) => {
      const day = dayOf(history.dates[index]);
      if (price > 0 && day <= end && day >= end - LOOKBACK_DAYS && !(found?.day >= day)) found = {day, price};
    });
    return found && quote.price / found.price;
  }).filter(Number.isFinite);
  return ratios.length < MIN_SAME_SHOPS ? null : Math.round((median(ratios) - 1) * 1000) / 10;
}

function select(entries, {histories, grades = {}, sales = {}, date}) {
  const cards = new Map();
  for (const {plan, quotes, identity, ...row} of entries) {
    if (cards.has(row.id)) { cards.get(row.id).plans.push(plan); continue; }
    const grade = grades[row.id];
    if (!grade || grade[0] !== identity || !(grade[2] >= MIN_GRADED)) continue;
    const moves = SPANS.map(span => change(quotes.map(quote => ({...quote, id: row.id})), histories, date, span));
    if (!moves.every(move => move != null && move >= -MAX_FALL_PCT)) continue;
    const sale = sales[row.id], known = sale && dayOf(date) - dayOf(sale[3]) <= 14;
    cards.set(row.id, {...row, shops: quotes.length, buyback: median(quotes.map(quote => quote.price)), change: moves.at(-1),
      graded: [grade[1], grade[2], grade[3]], ...(known && {sales: sale[2]}), plans: [plan]});
  }
  const gap = card => card.plans.some(plan => plan.buy) ? 0 : card.offer ? card.offer.price / Math.max(...card.plans.map(plan => plan.line)) : Infinity;
  return [...cards.values()].sort((a, b) => gap(a) - gap(b) || a.id.localeCompare(b.id)).slice(0, SHOWN);
}

function build(root, personal, date) {
  const entries = personal.flatMap(profile => profile.newPacks || []);
  if (!entries.length) return [];
  return select(entries, {date, histories: [require('./history_partitions').readHistory(root, 'work/shop_buyback_history.json'), readJson(path.join(root, SEED), null)],
    grades: readJson(path.join(root, 'data/gemrate-reference-summary.json'), {}).cards,
    sales: readJson(path.join(root, 'work/pokecanow-psa10.json'), {}).cards});
}

const read = file => fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : [];

// One row per stay in the section: the numbers of its first day, the last day, and the first day it could be bought at the line.
function merge(rows, cards, date) {
  const today = dayOf(date), kept = rows.filter(row => row.from <= date && today - dayOf(row.to) <= KEEP_DAYS).map(row => ({...row}));
  for (const card of cards) for (const plan of card.plans) {
    let open = kept.find(row => row.plan === plan.plan && row.id === card.id && today - dayOf(row.to) <= GAP_DAYS);
    if (!open) kept.push(open = {from: date, to: date, plan: plan.plan, id: card.id, name: card.name, psa10: card.psa10, buyback: card.buyback,
      line: plan.line, profit: plan.profit, price: card.offer?.price ?? null});
    open.to = date;
    if (plan.buy && !open.bought) open.bought = {date, price: card.offer.price, line: plan.line, psa10: card.psa10, buyback: card.buyback};
  }
  return kept;
}

function record(root, cards, date) {
  const file = path.join(root, FILE), rows = merge(read(file), cards, date), temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, rows.map(row => JSON.stringify(row) + '\n').join(''));
  fs.renameSync(temporary, file);
  return rows;
}

// What the shops pay now, and みんトレ's PSA10 price once it has one, against the day the card was first shown.
function review(rows, history, prices, date) {
  return rows.map(row => {
    const end = dayOf(date), latest = Object.values(history.shops).map(shop => {
      const values = shop[row.id] || [];
      for (let i = values.length - 1; i >= 0 && end - dayOf(history.dates[i]) <= LOOKBACK_DAYS; i--) if (values[i] > 0) return values[i];
      return null;
    });
    const buyback = median(latest), psa10 = prices.get(row.id) || null, pct = (now, then) => now > 0 && then > 0 ? Math.round((now / then - 1) * 1000) / 10 : null;
    return {card: row.name, plan: row.plan, from: row.from, days: end - dayOf(row.from), bought: row.bought?.date || null,
      buybackPct: pct(buyback, row.buyback), psa10Pct: pct(psa10, row.psa10)};
  });
}

if (require.main === module) {
  const root = path.join(__dirname, '..'), history = require('./history_partitions').readHistory(root, 'work/shop_buyback_history.json');
  const prices = new Map(readJson(path.join(root, 'data/pokemon-cards.json'), []).map(card => [card.id, card.snkPsa10Price]));
  const rows = read(path.join(root, FILE));
  console.log(`${rows.length}件 ${history.dates.at(-1)} 時点`);
  console.table(review(rows, history, prices, history.dates.at(-1)));
}
module.exports = {FILE, SEED, entry, shopOffer, change, select, build, merge, record, review, read};
