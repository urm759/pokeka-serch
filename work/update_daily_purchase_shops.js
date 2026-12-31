const fs = require('node:fs');
const path = require('node:path');
const {atomicWrite, lock} = require('./acquisition_retry');
const access = require('./daily_shop_access');
const {purchaseProductUrl} = require('../exploration-metrics');
const {nameReason} = require('./quarantine_shop_identity');
const ROOT = path.join(__dirname, '..');
const sources = {cardlabo: 'カードラボ', fukufuku: '福福トレカ通販'};
const file = (root, id) => path.join(root, 'data', id + '-stock-summary.json');
const read = target => fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : null;

function normalize(text) {
  return text.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, n) => String.fromCodePoint(Number(n[0].toLowerCase() === 'x' ? '0' + n : n)))
    .normalize('NFKC').trim();
}
function key(set, numerator, denominator) {
  const code = set?.toUpperCase().replace(/PLUS|\+/g, '').replace(/[^A-Z0-9]/g, '').replace(/([A-Z]+)0+(\d)/g, '$1$2');
  if (!code || !numerator) return null;
  return code + '|' + Number(numerator) + (denominator ? '/' + Number(denominator) : '');
}
function indexCards(cards) {
  const groups = new Map(), index = new Map();
  for (const card of cards) {
    const match = card.model?.match(/(\d+)(?:\/(\d+))?\s*$/);
    const k = match && key(card.setCode, match[1], match[2]);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(card);
  }
  for (const [k, matches] of groups) {
    const candidates = matches.length === 1 ? matches : matches.filter(c => !/:|語版|エラー|ミラー|箔押し/.test(c.name));
    const card = candidates[0];
    if (candidates.length === 1 && card.language === 'ja' && !card.identityReviewRequired
        && card.identityKey && !/エラー|ミラー|未開封/.test(card.name)) index.set(k, card);
  }
  return index;
}
function productKey(id, name) {
  if (id === 'cardlabo') {
    if (!name.includes('【ポケカ】')) return null;
    const promo = name.match(/(\d+)\/([a-z]+-P)$/i);
    if (promo) return key(promo[2], promo[1]);
    const m = name.match(/([a-z0-9+-]+)\s+(\d+)(?:\/(\d+))?$/i);
    return m && key(m[1], m[2], m[3]);
  }
  const m = name.match(/\((\d+)\/(\d+|[a-z]+-?P)\)/i);
  if (!m) return null;
  if (!/^\d+$/.test(m[2])) return key(m[2], m[1]);
  return key(name.match(/【([a-z0-9+-]+)】$/i)?.[1], m[1], m[2]);
}

function parse(id, html) {
  const labo = id === 'cardlabo';
  const blocks = labo ? html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)
    : html.matchAll(/<li class="product-list__item">()([\s\S]*?)<\/li>/g);
  const rows = [];
  let products = 0;
  for (const [, href, block] of blocks) {
    if (labo && !block.includes('list_item_data')) continue;
    const name = normalize(block.match(labo ? /goods_name">([^<]+)/ : /title--name text-link"[^>]*>([^<]+)/)?.[1] || '');
    const price = Number(block.match(labo ? /class="figure">\s*([\d,]+)/ : /table--price">\s*[￥¥]?\s*([\d,]+)/)?.[1]?.replaceAll(',', ''));
    const link = labo ? href : block.match(/title--name text-link"[^>]*href="([^"]+)"/)?.[1];
    const detailUrl = purchaseProductUrl({source: sources[id], url: link});
    const sold = /品切れ|売り切れ|在庫なし|在庫切れ|SOLD OUT/i.test(block);
    if (!name || !detailUrl || (!sold && !(price > 0))) continue;
    products++;
    const qty = block.match(labo ? /class="stock">\s*在庫数\s*(\d+)/ : /<span>\/(\d+)<\/span>/)?.[1];
    const stock = sold ? 0 : Number(qty);
    if (!Number.isInteger(stock) || /状態\s*(?:A[-−]|[B-Z])|エラー|ミラー|傷|キズ|プレイ用|ジャンク|未開封|英語|海外|EN版|韓国|中国/i.test(name)) continue;
    const grade = name.match(/(PSA|BGS|CGC|ARS|PCG)\s*(\d+(?:\.\d+)?)?/i);
    if (grade && !(grade[1].toUpperCase() === 'PSA' && grade[2] === '10')) continue;
    const k = productKey(id, name);
    if (k) rows.push({key:k, grade:grade ? 'PSA10' : 'raw', price:price > 0 ? price : null, stock, detailUrl,
      title:id === 'cardlabo' ? name.replace(/^【ポケカ】/, '') : name});
  }
  if (!products) throw Error('形式変更・商品取得0件');
  return rows;
}

function addPage(summary, index, rows, observedAt) {
  for (const row of rows) {
    const card = index.get(row.key);
    // The key is only set + number. The product name must be this card's name too.
    if (!card || nameReason(card, row.title)) continue;
    const target = row.grade === 'raw' ? summary.cards : summary.psa10;
    const old = target[card.id], available = row.stock > 0;
    if (old && (old.available !== available ? old.available : (old.price ?? Infinity) <= (row.price ?? Infinity))) continue;
    target[card.id] = {grade:row.grade, price:row.price, stock:row.stock, available, detailUrl:row.detailUrl, title:row.title,
      observedAt, identityKey:card.identityKey, identityVerified:true, conditionAccepted:true};
  }
}

async function run(id, {root = ROOT, now = Date.now, fetchImpl, wait, claim = access.claim} = {}) {
  if (!Object.hasOwn(sources, id)) throw Error('未承認の取得先');
  const release = lock(path.join(root, 'work', id + '-acquisition.lock'));
  try {
    const target = file(root, id), previous = read(target);
    if (!access.due(previous?.lastAttemptAt, now())) return {status:'not-due'};
    if (!await claim(id, now())) return {status:'not-due'};
    const lastAttemptAt = new Date(now()).toISOString();
    const summary = {version:1, source:sources[id], lastAttemptAt, cards:{}, psa10:{}};
    const kept = {...(previous || summary), lastAttemptAt, lastStop:'取得中断・完了未確認'};
    const index = indexCards(read(path.join(root, 'data/pokemon-cards.json')));
    atomicWrite(target, kept, 0);
    try {
      summary.pages = await access.readPages(id, (html, at) => addPage(summary, index, parse(id, html), at),
        {fetchImpl, wait, now});
      if (!Object.keys(summary.cards).length) throw Error('素体照合0件');
    } catch (error) {
      atomicWrite(target, {...kept, lastStop:error.message}, 0);
      return {held:true, reason:error.message};
    }
    summary.updatedAt = new Date(now()).toISOString();
    atomicWrite(target, summary, 0);
    return {status:'success', pages:summary.pages, cards:Object.keys(summary.cards).length, psa10:Object.keys(summary.psa10).length};
  } finally { release(); }
}

function issues(root) {
  const result = [];
  for (const [id, label] of Object.entries(sources)) {
    const stop = read(file(root, id))?.lastStop;
    if (stop) result.push({key:'daily-shop:' + id, reason:label + ' 取得停止・' + stop, url:null});
  }
  const shop = read(path.join(root, 'data/shop-buyback-summary.json'))?.shops?.['cardshop151-store'];
  if (shop?.error) result.push({key:'daily-shop:cardshop151', reason:'CardShop151 取得停止・' + shop.error, url:null});
  return result;
}

if (require.main === module) run(process.argv[2]).then(result => console.log(JSON.stringify(result)))
  .catch(error => { console.error(error); process.exitCode = 1; });
module.exports = {parse, indexCards, addPage, run, issues};
