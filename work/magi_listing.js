const ORIGIN = 'https://www.magicardshop.jp';
const promoPattern = /^(\d+[A-Z]?)\/([A-Z]+-P|PPP)$/i;
const verification = /verifying (?:your connection|you are human)|just a moment|checking your browser|cf-chl-|\/cdn-cgi\/challenge-platform|request (?:blocked|rejected)|access denied|人間であることを確認|ロボットではないことを確認|接続を確認しています/i;
const excluded = /PSA|BGS|CGC|(?:^|[^A-Z])ARS(?:\d|[^A-Z]|$)|鑑定済|未開封|英語|中国語|韓国語|海外版|セット販売|まとめ売り/i;
const soldOut = /売り切れ|在庫(?:切れ|なし)|sold\s*out/i;
const entities = {amp:'&',nbsp:' ',lt:'<',gt:'>',quot:'"','#39':"'"};
const clean = html => html.replace(/<[^>]*>/g, '').replace(/&(amp|nbsp|lt|gt|quot|#39);/gi,
  (_, name) => entities[name.toLowerCase()]).normalize('NFKC').replace(/\s+/g, ' ').trim();
const fold = value => value.toUpperCase().replace(/[^\p{L}\p{N}+]/gu, '');
const cardNumber = value => value.split('/').map(part => part.replace(/^0+(?=\d)/, '')).join('/');
const key = (set, code) => set && code ? fold(set) + '|' + cardNumber(code.toUpperCase()) : null;

function variant(title) {
  return [
    /(?:^|[^A-Z])SA(?=$|[^A-Z])|スペシャルアート/i.test(title) && 'SA',
    /マスターボール/.test(title) ? 'MASTER' : /モンスターボール/.test(title) ? 'BALL' : /ミラー/.test(title) ? 'MIRROR' : '',
    /(?:1ST|初版)/i.test(title) ? '1ST' : /アンリミ|UNLIMITED/i.test(title) ? 'UNLIMITED' : '',
  ].filter(Boolean).join('/');
}

function catalogIndex(cards) {
  const index = new Map();
  for (const card of cards) {
    if (card.language !== 'ja' || card.identityReviewRequired || excluded.test(card.name)) continue;
    const title = clean(card.name);
    const head = title.split('[')[0];
    const bracket = /\[([\w+-]+)\s+(\d+[A-Z]?(?:\/[\w-]+)?)\]/i.exec(title);
    const model = clean(card.model || '');
    const promo = promoPattern.exec(model) || promoPattern.exec(bracket?.[2] || '');
    const set = promo?.[2] || bracket?.[1] || card.setCode || '';
    const code = promo?.[1] || bracket?.[2] || (/^\d+[A-Z]?(?:\/\d+)?$/i.test(model) ? model : null);
    const identity = key(set, code);
    const baseName = head.trim().replace(/(?:\s*[:：].*|\s*\([^)]*\)\s*|\s+(?:PROMO|SAR|SR|AR|HR|UR|RRR|RR|R|P|CHR|CSR|U|C|S|K|ACE|BWR|MUR|MA|H|☆))+$/i, '').trim();
    if (!identity || !baseName) continue;
    if (!index.has(identity)) index.set(identity, []);
    index.get(identity).push({id: card.id, name: fold(baseName), variant: variant(head + ' ' + (card.variant || ''))});
  }
  return index;
}

function product(classes, tile, index) {
  const name = /<p\b[^>]*class="item_name"[^>]*>([\s\S]*?)<\/p>/i.exec(tile);
  const url = /href="(https:\/\/www\.magicardshop\.jp\/product\/\d+)"/.exec(tile)?.[1];
  if (!name || !url) return null;
  const title = clean(name[1]);
  const identity = /\{([^{}]+)\}\s*\[([^\]]+)\]/.exec(title);
  const code = identity?.[1].trim();
  const promo = promoPattern.exec(code || '');
  const set = promo?.[2] || identity?.[2].split('/')[0].trim();
  const spec = variant(title);
  const ranks = [...title.matchAll(/【状態ランク\s*([A-Z][+-]?)\s*】/gi)];
  const rank = ranks.length === 1 ? ranks[0][1].toUpperCase() : null;
  const priceText = /<p\b[^>]*class="selling_price"[^>]*>([\s\S]*?)<\/p>/i.exec(tile)?.[1] || '';
  const price = Number(/(^|[^\d,])([1-9]\d*(?:,\d{3})*)\s*円/.exec(clean(priceText))?.[2].replaceAll(',', ''));
  const placeholder = /^9{5,}$/.test(String(price));
  const unavailable = /\blist_item_soldout\b/.test(classes) || soldOut.test(clean(tile));
  const available = unavailable ? false : /<button\b[^>]*class="[^"]*\bcartinput\b[^"]*"[^>]*>/i.test(tile)
    && !/<button\b[^>]*\bdisabled(?:\s|=|>)[^>]*>/i.test(tile) ? true : null;
  const head = fold(title.split('{')[0].replace(/【[^】]+】/g, ''));
  const matches = (index.get(key(set, promo?.[1] || code)) || []).filter(card =>
    card.variant === spec && head.startsWith(card.name));
  return {title, url, rank, price, available, placeholder, excluded: excluded.test(title),
    id: matches.length === 1 ? matches[0].id : null, ambiguous: matches.length > 1};
}

function parseListing(html, index) {
  const tiles = [...html.matchAll(/<li\b[^>]*class="([^"]*\blist_item_cell\b[^"]*)"[^>]*>([\s\S]*?)<\/li>/gi)];
  const empty = /class="[^\"]*\bempty_number_box\b[^\"]*"[^>]*>\s*<div[^>]*>\s*<span class="number">0<\/span>/i.test(html);
  const inventoryFilter = /<input\b[^>]*name="available"[^>]*value="1"[^>]*\bchecked(?:\s|=|\/|>)/i.test(html);
  const limit = /<option\b[^>]*value="120"\s+selected(?:\s|=|>)/i.test(html);
  const order = /<input\b[^>]*name="order"\s+value="price-desc"/i.test(html);
  const rows = tiles.map(([, classes, tile]) => product(classes, tile, index));
  if (!/class="[^\"]*\bitemlist_box\b/i.test(html) || !inventoryFilter || !limit || !order
      || tiles.length > 120 || (tiles.length === 0) !== empty || rows.some(row => !row)) {
    throw Error('magi の一覧形式または在庫あり・120件・価格順の指定を確認できません');
  }
  return rows;
}

function adoptable(row) {
  return row.id && row.rank === 'A' && row.available === true && !row.excluded
    && !row.placeholder && Number.isSafeInteger(row.price) && row.price > 0;
}

module.exports = {ORIGIN, verification, catalogIndex, parseListing, adoptable};
