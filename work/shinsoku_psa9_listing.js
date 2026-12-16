// シンソクONLINE の PSA9 売り場（product-group/29）の一覧ページを読み解き、カードにひも付ける。
// 通信はしない（取得は update_shinsoku_psa9.js）。参考表示だけに使い、計算・条件・GO には使わない。
const shop = require('./update_hareruya2_stock.js');

const LIST_URL = 'https://www.cardshop-shinsoku.jp/product-group/29';
const decode = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const half = s => String(s || '').normalize('NFKC');

// 一覧ページから商品を取り出す。商品の区切りは Ocnk の list_item_cell。
function parseListPage(html) {
  return String(html || '').split('list_item_cell wrapped_item').slice(1).map(block => {
    const productId = (block.match(/\/product\/(\d+)/) || [])[1] || null;
    const title = decode(((block.match(/<span class="goods_name">([\s\S]*?)<\/span>/) || [])[1] || '').trim());
    const price = Number(((block.match(/<span class="figure">([\d,]+)/) || [])[1] || '').replace(/,/g, '')) || null;
    const stockText = ((block.match(/<p class="stock">([\s\S]*?)<\/p>/) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
    // 「在庫数 N点」（N≥1）と書かれたものだけを在庫ありとする。売り切れ・品切れ・表示なし・見慣れない書き方は 0（使わない）。
    const count = Number((stockText.match(/在庫数\s*(\d+)\s*点/) || [])[1]);
    const stock = Number.isSafeInteger(count) && count > 0 && !/売り?切|品切|在庫なし|SOLD/i.test(stockText) ? count : 0;
    return { productId, title, price, stockText, stock };
  }).filter(item => item.productId && item.title);
}

function lastPage(html) {
  const pages = [...String(html || '').matchAll(/product-group\/29\?page=(\d+)/g)].map(m => Number(m[1]));
  return Math.max(1, ...pages.filter(Number.isFinite));
}

// 【状態A-/PSA9鑑定済】名前《レア》{番号}[セット] を分ける。形が違うものは使わない。
function parseTitle(title) {
  const m = half(title).match(/^【([^】]*)】(.+?)《([^》]*)》\{([^}]*)\}(?:\[([^\]]*)\])?\s*$/);
  if (!m) return null;
  return { head: m[1], name: m[2].trim(), rarity: m[3].trim(), number: m[4].trim(), set: (m[5] || '').trim() };
}

const NON_POKEMON = /英語|海外|韓国|中国|中文|English|Korean|Chinese|ルフィ|ゾロ|ナミ|チョッパー|サンジ|ウタ|ヤマト|シャンクス|クリボー|ブラック・マジシャン|ドラゴンボール|悟空/i;
// 名前の比べ方：かっこ・Lv・1ED・名前に混ざった番号（007/012）・「開封済」・＆と・は見ない。★は別カードなので残す。
const baseName = s => half(s).replace(/\s+/g, '').replace(/[（(][^）)]*[）)]/g, '').replace(/\d+\/\d+/g, '')
  .replace(/LV\.?\d+|LV\.X/gi, '').replace(/1ED|アンリミ|☆|開封済/gi, '').replace(/[＆&・･]/g, '').toLowerCase();
// 遊戯王・ワンピースなどの番号の形（LOCH-JP002・OP05-119・EB02-003 など）。
const OTHER_GAME_NUMBER = /-(JP|EN|KR)[A-Z]?\d+$|^(OP|EB|ST|PRB)\d+-\d+$/i;
const isFirstEdition = row => row.sig.finish === 'first' || /1ED/i.test(row.card.name || '');
const plainNumber = s => String(s).split('/').map(n => /^\d+$/.test(n) ? String(Number(n)) : n.toLowerCase()).join('/');

// 店の番号を、カードの署名（setCode・cardNo）の形にそろえる。プロモは「121/XY-P」→ xy-p と 121。
function productKey(parsed) {
  const number = half(parsed.number).replace(/\s/g, '');
  const promo = number.match(/^(\d+)\/([A-Z]+(?:-[A-Z]+)?-P)$/i);
  if (promo) return { setCode: promo[2].toLowerCase(), cardNo: String(Number(promo[1])) };
  if (/^\d+\/\d+$/.test(number)) return { setCode: null, cardNo: plainNumber(number) };
  return null; // 旧裏・No.146・DPBP#… などは番号で一意にできないので使わない
}

// 1枚にだけひも付くときだけ使う。あやしいものは理由つきで保留にする。
function matchItem(item, cards, index = buildIndex(cards)) {
  const parsed = parseTitle(item.title);
  if (!parsed) return { status: 'held', reason: '題名の形が違う' };
  if (!/PSA9鑑定済/.test(parsed.head) || /PSA10/.test(parsed.head)) return { status: 'held', reason: 'PSA9 以外' };
  if (NON_POKEMON.test(item.title) || OTHER_GAME_NUMBER.test(half(parsed.number).replace(/\s/g, '')))
    return { status: 'held', reason: 'ポケカ日本語版以外の疑い' };
  const key = productKey(parsed);
  if (!key) return { status: 'held', reason: '番号で一意にできない' };
  const name = baseName(parsed.name), first = /1ED/i.test(parsed.name);
  const pool = (index.get(key.cardNo) || []).filter(row => (!key.setCode || row.sig.setCode === key.setCode));
  const hits = pool.filter(row => row.base === name && isFirstEdition(row) === first);
  if (hits.length !== 1) return { status: 'held', reason: hits.length ? '同じ番号・名前が複数' : '一致なし' };
  const rarity = parsed.rarity.replace(/^-/, '').toUpperCase();
  const cardRarity = String(hits[0].card.rarity || '').toUpperCase();
  if (/^(SR|AR|SAR|UR|HR|CHR|CSR|SSR|RRR|RR|R|U|C)$/.test(rarity) && cardRarity && /^(SR|AR|SAR|UR|HR|CHR|CSR|SSR|RRR|RR|R|U|C)$/.test(cardRarity) && rarity !== cardRarity)
    return { status: 'held', reason: 'レアリティ不一致' };
  return { status: 'matched', cardId: hits[0].card.id };
}

function buildIndex(cards) {
  const index = new Map();
  for (const card of cards || []) {
    if (/英語|海外|韓国|中国語|中文版|English|Korean|Chinese/i.test(card.name || '')) continue;
    const sig = shop.extractCardSignature(card);
    if (!sig.cardNo) continue;
    const row = { card, sig, base: baseName(String(sig.base || '').replace(/1ed$/i, '')) };
    const list = index.get(plainNumber(sig.cardNo)) || [];
    list.push(row);
    index.set(plainNumber(sig.cardNo), list);
  }
  return index;
}

module.exports = { LIST_URL, parseListPage, lastPage, parseTitle, productKey, matchItem, buildIndex };
