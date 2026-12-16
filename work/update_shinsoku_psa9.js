// シンソクONLINE の PSA9 売り場を1日1回だけ読み、カードごとの店の売値を参考として残す（12-16 利用者承認）。
// 決まり：1日1回・最大19ページ・3秒以上あける・1ページ1回だけ（読み直さない）。403・429・確認画面・
// 形の違うページが出たら、その日はそこでやめて前の値を残す。回避はしない。計算・条件・GO には使わない。
const fs = require('node:fs');
const path = require('node:path');
const {atomicWrite} = require('./acquisition_retry');
const listing = require('./shinsoku_psa9_listing');

const ROOT = path.join(__dirname, '..');
const FILE = 'data/shinsoku-psa9-reference.json';
const HISTORY = 'work/shinsoku-psa9-history.json';
const MAX_PAGES = 19;
const INTERVAL_MS = 3000;
const PAGE_WAIT_MS = 30000;
const KEEP_DAYS = 60;
const JST = 9 * 3600000, DAY = 86400000;
const dayAt = now => new Date(now + JST).toISOString().slice(0, 10);
const read = (root, file, fallback) => {
  try { let t = fs.readFileSync(path.join(root, file), 'utf8'); if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1); return JSON.parse(t); }
  catch { return fallback; }
};
const loadCards = root => { const j = read(root, 'data/pokemon-cards.json', []); return Array.isArray(j) ? j : (j.cards || Object.values(j).find(Array.isArray) || []); };

// 同じ日本時間の日にもう読みに行っていれば読まない（1日1回。止まった日も1回と数える）。
function due(previous, now) {
  const times = [previous?.lastAttemptAt, previous?.observedAt].map(Date.parse).filter(Number.isFinite);
  return !times.length || dayAt(Math.max(...times)) !== dayAt(now);
}

async function fetchPages({fetchImpl = fetch, wait = ms => new Promise(r => setTimeout(r, ms)), maxPages = MAX_PAGES} = {}) {
  const pages = [];
  let last = 1, requests = 0;
  for (let page = 1; page <= Math.min(last, maxPages); page++) {
    if (page > 1) await wait(INTERVAL_MS);
    const url = page === 1 ? listing.LIST_URL : `${listing.LIST_URL}?page=${page}`;
    requests++;
    let response;
    try { response = await fetchImpl(url, {headers: {'user-agent': 'PokekaDataCollector/1.0'}, redirect: 'follow', signal: AbortSignal.timeout(PAGE_WAIT_MS)}); }
    catch (error) { return {pages, requests, stop: `page ${page}: ${error.name === 'TimeoutError' ? '返事が30秒以内に来ない' : error.message}`}; }
    if (response.status !== 200) return {pages, requests, stop: `page ${page}: HTTP ${response.status}`};
    const html = await response.text();
    const items = listing.parseListPage(html);
    if (!items.length) return {pages, requests, stop: `page ${page}: 商品が読めない（確認画面や形の変更の疑い）`};
    if (page === 1) last = listing.lastPage(html);
    pages.push({page, items});
  }
  return {pages, requests, stop: null, lastPage: last};
}

// 読めた商品をカードにひも付ける。同じカードに複数あれば、在庫ありの最安を使う。
function build(pages, cards, now) {
  const index = listing.buildIndex(cards), held = {}, out = {}, heldSamples = [];
  let items = 0, matched = 0, inStock = 0;
  for (const {items: rows} of pages) for (const item of rows) {
    items++;
    // 在庫を先に見る。保留の内訳は「在庫ありなのにひも付かなかったもの」だけを数える。
    if (!(item.price > 0) || !(item.stock > 0)) { held['在庫なし・値段なし'] = (held['在庫なし・値段なし'] || 0) + 1; continue; }
    inStock++;
    const result = listing.matchItem(item, cards, index);
    if (result.status !== 'matched') {
      held[result.reason] = (held[result.reason] || 0) + 1;
      // 照合を直すための手がかり（ポケカの外れだけ・最大40件）。通信は増えない。
      if (/一致なし|同じ番号・名前が複数|レアリティ不一致/.test(result.reason) && heldSamples.length < 40) heldSamples.push(`${result.reason}｜${item.title}`);
      continue;
    }
    matched++;
    const offer = {price: item.price, stock: item.stock, url: `https://www.cardshop-shinsoku.jp/product/${item.productId}`, title: item.title, observedAt: new Date(now).toISOString()};
    const previous = out[result.cardId];
    if (!previous || offer.price < previous.price) out[result.cardId] = offer;
  }
  return {items, inStock, matched, held, heldSamples, cards: out};
}

// みんトレの PSA9 と並べた日ごとの記録（答え合わせ用・60日分）。
function writeHistory(root, reference, cards, now) {
  const history = read(root, HISTORY, {version: 1, days: {}});
  const mintore = new Map(cards.map(card => [card.id, card.snkPsa9Price]));
  history.days[dayAt(now)] = Object.fromEntries(Object.entries(reference.cards).map(([id, offer]) =>
    [id, [offer.price, Number.isFinite(mintore.get(id)) ? mintore.get(id) : null]]));
  const cutoff = dayAt(now - (KEEP_DAYS - 1) * DAY);
  history.days = Object.fromEntries(Object.entries(history.days).filter(([date]) => date >= cutoff).sort());
  atomicWrite(path.join(root, HISTORY), history, 0);
}

async function run({root = ROOT, now = Date.now(), fetchImpl, wait, force = false} = {}) {
  const previous = read(root, FILE, null);
  if (!force && !due(previous, now)) return {status: 'not-due', observedAt: previous?.observedAt || null};
  const cards = loadCards(root);
  const fetched = await fetchPages({fetchImpl, wait});
  const attemptAt = new Date(now).toISOString();
  if (fetched.stop) {
    // その日はやめる。前の正常な値は消さない。
    const kept = previous?.version === 1 ? previous : {version: 1, observedAt: null, cards: {}};
    atomicWrite(path.join(root, FILE), {...kept, lastAttemptAt: attemptAt, lastStop: {at: attemptAt, reason: fetched.stop, requests: fetched.requests}}, 0);
    return {status: 'stopped', reason: fetched.stop, requests: fetched.requests};
  }
  const built = build(fetched.pages, cards, now);
  const reference = {version: 1, source: 'シンソクONLINE PSA9 売り場', url: listing.LIST_URL, observedAt: attemptAt, lastAttemptAt: attemptAt,
    pages: fetched.pages.length, lastPage: fetched.lastPage, requests: fetched.requests, items: built.items, inStock: built.inStock, matched: built.matched,
    held: built.held, heldSamples: built.heldSamples, lastStop: null, cards: built.cards};
  atomicWrite(path.join(root, FILE), reference, 0);
  writeHistory(root, reference, cards, now);
  return {status: 'success', pages: reference.pages, requests: reference.requests, items: built.items, cards: Object.keys(built.cards).length};
}

if (require.main === module) {
  run({force: process.argv.includes('--force')}).then(result => console.log(JSON.stringify({source: 'shinsokuPsa9', ...result})))
    .catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = {FILE, HISTORY, MAX_PAGES, INTERVAL_MS, PAGE_WAIT_MS, due, fetchPages, build, run};
