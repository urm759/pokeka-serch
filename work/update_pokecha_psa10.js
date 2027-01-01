// ポケチャ (pokechafarm.com): Snkrdunk's daily average PSA10 sale prices, kept behind the scenes as a stand-in for みんトレ.
// Owner 2026-12-24「みんとれみたいに使える？サブとして使いたい」→「始めて」: one page, once a day, PSA10 only.
// No price, limit or candidate uses this record until the owner decides so from the daily comparison. Owner 2027-01-01「作って」: only the
// cards みんトレ has no PSA10 price for are passed on (STAND_IN), and only the card search's 参考のライン reads them.
const fs = require('node:fs');
const path = require('node:path');
const access = require('./daily_shop_access');

const ROOT = path.join(__dirname, '..');
const FILE = 'work/pokecha-psa10.json';
const HISTORY = 'work/pokecha-psa10-comparison.json';
const STAND_IN = 'data/psa10-stand-in.json';
const DAY = 86400000, STAND_IN_DAYS = 14;
const MIN_CARDS = 1000, RECENT_DAYS = 7, NEAR = 0.1;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const price = value => Number.isFinite(value) && value > 0;
const itemId = url => String(url || '').match(/^https:\/\/snkrdunk\.com\/apparels\/(\d+)/)?.[1] || null;
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

// The page carries every card in one line of script: var DATA = {...};
function parsePage(html) {
  const start = html.indexOf('var DATA = {');
  if (start < 0) throw Error('カードのデータが見つからない');
  const from = start + 'var DATA = '.length, line = html.slice(from, html.indexOf('\n', from)).trim();
  const data = JSON.parse(line.replace(/;$/, ''));
  if (!DATE.test(data.asOf) || !data.cards || typeof data.cards !== 'object') throw Error('カードのデータの形が違う');
  const rows = new Map();
  for (const card of Object.values(data.cards).flat()) {
    const id = itemId(card?.url);
    if (!id || !price(card.latestPrice) || !DATE.test(card.latestDate) || card.latestDate > data.asOf) continue;
    const before = price(card.prevPrice) && DATE.test(card.prevDate) && card.prevDate <= card.latestDate;
    rows.set(id, [card.latestPrice, card.latestDate, ...(before ? [card.prevPrice, card.prevDate] : [])]);
  }
  return {asOf: data.asOf, rows};
}

// The Snkrdunk item number is the same on both sides, so names are never guessed at.
function match(rows, cards) {
  const byItem = new Map();
  for (const card of cards) {
    const id = card.language === 'ja' && !card.identityReviewRequired && itemId(card.snkUrl);
    if (id) byItem.set(id, byItem.has(id) ? null : card.id);
  }
  return Object.fromEntries([...rows].filter(([id]) => byItem.get(id)).map(([id, row]) => [byItem.get(id), row])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function compare(found, asOf, cards, sheet, previous) {
  const byId = new Map(cards.map(card => [card.id, card]));
  const recentFrom = new Date(Date.parse(asOf) - RECENT_DAYS * DAY).toISOString().slice(0, 10);
  const ratios = Object.entries(found).filter(([id, row]) => row[1] >= recentFrom && price(byId.get(id)?.snkPsa10Price))
    .map(([id, row]) => row[0] / byId.get(id).snkPsa10Price).sort((a, b) => a - b);
  const round = value => Math.round(value * 1000) / 1000, ids = sheet.map(row => row.id);
  return {asOf, cards: Object.keys(found).length, recent: ratios.length,
    near: ratios.filter(ratio => Math.abs(ratio - 1) <= NEAR).length,
    median: ratios.length ? round(ratios[Math.floor((ratios.length - 1) / 2)]) : null,
    changed: previous ? Object.entries(found).filter(([id, row]) => String(previous[id]) !== String(row)).length : null,
    sheet: [ids.filter(id => found[id]).length, ids.length]};
}

// Cards without a PSA10 price of their own: the lower of the last two sale days, so one high sale does not raise the line.
function standIn(found, asOf, cards) {
  const from = new Date(Date.parse(asOf) - STAND_IN_DAYS * DAY).toISOString().slice(0, 10), rows = {};
  for (const card of cards) {
    const row = found[card.id];
    if (!row || card.identityReviewRequired || price(card.snkPsa10Price)) continue;
    const sales = [[row[0], row[1]], [row[2], row[3]]].filter(([value, day]) => price(value) && day >= from);
    if (sales.length) rows[card.id] = sales.sort((a, b) => a[0] - b[0])[0];
  }
  return rows;
}

// One card a line, so a day's change stays small in the repository.
const stringify = ({cards, ...head}) => JSON.stringify(head).slice(0, -1) + ',"cards":{\n' +
  Object.entries(cards || {}).map(([id, row]) => JSON.stringify(id) + ':' + JSON.stringify(row)).join(',\n') + '\n}}\n';
const stringifyDays = days => '{\n' + Object.entries(days).map(([day, row]) => JSON.stringify(day) + ':' + JSON.stringify(row)).join(',\n') + '\n}\n';

function write(file, text) {
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
}

function save(root, html, at) {
  const data = file => read(path.join(root, file));
  const catalog = data('data/pokemon-cards.json'), cards = Array.isArray(catalog) ? catalog : catalog?.cards || [];
  const previous = data(FILE), {asOf, rows} = parsePage(html), day = access.day(Date.parse(at));
  if (asOf > day) throw Error('日付が先の日になっている');
  const found = match(rows, cards), count = Object.keys(found).length;
  if (count < MIN_CARDS) throw Error(`つながったカードが${count}枚しかない`);
  const summary = compare(found, asOf, cards, data('data/daily-digest.json')?.storeSheet?.rows || [], previous?.cards);
  write(path.join(root, FILE), stringify({version: 1, source: access.pages('pokecha')[0],
    fetch: {status: 'success', attemptedAt: at}, fetchedAt: at, date: day, asOf, cards: found}));
  write(path.join(root, HISTORY), stringifyDays({...data(HISTORY), [day]: summary}));
  write(path.join(root, STAND_IN), stringify({version: 1, asOf, cards: standIn(found, asOf, cards)}));
  return {status: 'success', ...summary};
}

async function run({root = ROOT, now = Date.now, readPage = access.readPage, claim = access.claim} = {}) {
  const target = path.join(root, FILE), previous = read(target), started = now();
  // Refused once: never asked again until a person has looked and cleared it.
  if (previous?.fetch?.status === 'blocked') return {status: 'held', reason: previous.fetch.reason};
  if (!access.due(previous?.fetch?.attemptedAt, started) || !await claim('pokecha', started)) return {status: 'not-due'};
  const attemptedAt = new Date(started).toISOString();
  try {
    return save(root, await readPage('pokecha', {now}), attemptedAt);
  } catch (error) {
    const status = [403, 429].includes(error.status) || /ボット確認/.test(error.message) ? 'blocked' : 'error';
    write(target, stringify({version: 1, cards: {}, ...previous, fetch: {status, attemptedAt, reason: error.message}}));
    return {status, reason: error.message};
  }
}

// For progress_watch: a refusal, three days without a good read, or a page whose own date stopped moving.
const STALE_DAYS = 3;
function watch(record, now) {
  if (!record) return {status: 'unknown'};
  const old = day => !DATE.test(day || '') || Date.parse(access.day(now)) - Date.parse(day) > STALE_DAYS * DAY;
  const reason = record.fetch?.status === 'blocked' ? `アクセスを断られた（${record.fetch.reason}）`
    : old(record.date) ? record.fetch?.reason || '3日より長く読めていない' : old(record.asOf) ? '向こうの更新が止まっている' : null;
  return {status: reason ? 'stopped' : 'ok', observationDate: record.asOf || null, reason};
}

if (require.main === module) {
  run().then(result => {
    console.log(JSON.stringify(result));
    if (!['success', 'not-due'].includes(result.status)) console.log('::warning::ポケチャ: ' + result.reason);
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = {FILE, HISTORY, STAND_IN, parsePage, match, compare, standIn, stringify, save, run, watch};
