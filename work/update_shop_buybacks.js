const { readHistory } = require('./history_partitions');
const mirrorNames = require('./buyback_mirror_names');
const newSetRows = require('./buyback_new_set_rows');
const fs = require("fs");
const path = require("path");
const decisionModel = require("../decision-model.js");
const marketModel = require("../market-analysis.js");

const ROOT = path.join(__dirname, "..");
const holdReview = require('./buyback_hold_review');
const bankSlots = require('./torecabank_slots');
const listingRefresh = require('./buyback_listing_refresh');
const printedNumber = require('./buyback_printed_number');
let responseCapture = null;
function preserveFailedResponses(shopId, capture, root = ROOT) {
  if(!capture?.responses?.length)return null;
  const crypto=require('node:crypto'),stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const folder=path.join(root,'work','.private','buyback-failed-responses',shopId,stamp);
  fs.mkdirSync(folder,{recursive:true});
  const responses=capture.responses.map((row,i)=>{
    const bytes=Buffer.from(row.body,'utf8'),file=String(i+1).padStart(3,'0')+'.txt';
    fs.writeFileSync(path.join(folder,file),bytes);
    return {url:row.url,finalUrl:row.finalUrl,status:row.status,confirmedAt:row.confirmedAt,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),file};
  });
  const manifest={version:1,shopId,recordedAt:new Date().toISOString(),responses,omittedResponses:capture.omitted||0,sourceRequestsDuringPreservation:0};
  fs.writeFileSync(path.join(folder,'manifest.json'),JSON.stringify(manifest));
  return {folder:path.relative(root,folder).replace(/\\/g,'/'),responses:responses.length,omittedResponses:manifest.omittedResponses};
}
function validateListingCount(previousCount,fetched){
  if (!fetched.items?.length) {
    const error = new Error("取得0件。正常データは保持");
    error.emptyListing = true;
    throw error;
  }
  if (previousCount >= 20 && fetched.items.length < previousCount * 0.5) {
    const error=new Error("取得件数が前回の半分未満。急減を隔離し正常データ保持");
    error.countDrop={previousCount,currentCount:fetched.items.length,pages:fetched.pages};throw error;
  }
}
const SHOPS = [
  {
    id: "torecabank",
    name: "トレカバンク",
    slotsJst: bankSlots.slotsJst,
    url: "https://store.torecabank.com/mail_buy_list?keyword=&category=1&types%5B%5D=1&min_price=0&max_price=&sort=price_asc",
    fetchItems: fetchTorecaBank,
  },
  {
    id: "toreca-lounge",
    name: "トレカラウンジ",
    url: "https://kaitori.toreca-lounge.com/pokemon",
    fetchItems: fetchTorecaLounge,
  },
  {
    id: "bluerocket",
    name: "ブルーロケット",
    url: "https://bluerocket-tcg.com/products?q%5Bproduct_sub_category_id_eq%5D=13&q%5Bproduct_sub_category_product_category_id_eq%5D=2",
    fetchItems: fetchBlueRocket,
  },
  {
    id: "shinsoku",
    name: "シンソク",
    url: "https://shinsoku-tcg.com/yuso-kaitori?title=%E3%83%9D%E3%82%B1%E3%83%A2%E3%83%B3",
    fetchItems: fetchShinsoku,
  },
  {
    id: "torecaclub",
    name: "トレカクラブ",
    url: "https://torecaclub.com/",
    fetchItems: fetchTorecaClub,
  },
  {
    id: "toreca-birth-mail",
    name: "トレカバース（郵送）",
    url: "https://birth-kaitori.vercel.app/",
    priceKey: "mailPrice",
    fetchItems: fetchTorecaBirth,
  },
  {
    id: "kaitori-homura-mail",
    adapterVersion: require('./homura_public_feed').VERSION,
    name: "買取ホムラ（郵送）",
    url: "https://kaitori-homura.com/products?q%5Bproduct_sub_category_id_eq%5D=182&q%5Bproduct_sub_category_product_category_id_eq%5D=21&sort=price_desc",
    fetchItems: shop => require('./homura_public_feed').fetchItems(shop,fetchJson,readJson(path.join(ROOT,'data/pokemon-cards.json'),[]),ROOT,
      count=>{ if(responseCapture) (responseCapture.pageCounts ||= []).push(count); }),
  },
  {
    id:'fukufuku-mail',name:'福福トレカ（郵送窓口）',fulfilment:'mail',
    branch:'中央郵送窓口（実店舗への持込不可）',merchantId:'fukufuku',
    acceptanceUrl:'https://fukufuku-toreka.com/faq/',
    conditions:'郵送申込後に発送・到着時価格で査定。指定窓口への持込不可',
    url:'https://fukufuku-toreka.com/tradingcard/pokemon-1/',
    adapterVersion:require('./public_mail_buybacks').VERSION,
    fetchItems:shop=>require('./public_mail_buybacks').fetchFukufuku(shop,fetchText,readJson(path.join(ROOT,'data/pokemon-cards.json'),[])),
  },
  {
    id: 'cardshop151-store', name: 'CardShop151', fulfilment: 'both', dailyOnly: true,
    url: 'https://cardshop151.com/', acceptanceUrl: 'https://cardshop151.com/kaitori-kiyaku',
    conditions: '店頭・郵送受付。掲載額は申込時の目安、到着後査定・発送と返送の送料は自己負担',
    fetchItems: shop => require('./cardshop151').fetchItems(shop, async url => {
      const body = await require('./daily_shop_access').readApi(url);
      try { return JSON.parse(body); } catch { throw Error('CardShop151: API形式変更'); }
    }, readJson(path.join(ROOT, 'data/pokemon-cards.json'), [])),
  },
  {
    id: 'avereel-mail', name: 'アヴィリール郵送', fulfilment: 'mail', dailyOnly: true, due: require('./avereel').due, adapterVersion: require('./avereel').VERSION,
    url: require('./avereel').URL, acceptanceUrl: require('./avereel').URL,
    conditions: '郵送のみ・毎日19時まで。当日中に追跡番号つきで発送した分だけ掲載額。申し込み時のフォームの金額が正式（日中に上下あり）・到着後査定',
    fetchItems: async () => require('./avereel').parse(await require('./daily_shop_access').readPage('avereel-mail'),
      readJson(path.join(ROOT, 'data/pokemon-cards.json'), [])),
  },
];
const HISTORY_DAYS = 365;
const DAY_MS = 86400000;
const SUMMARY_PATH = path.join(ROOT, "data", "shop-buyback-summary.json");

function readJson(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return fallback; }
}

function jstDate() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function normalize(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[＆&]/g, "and")
    .replace(/[^a-z0-9ぁ-んァ-ヶ一-龠]/g, "");
}

function normalizeNumber(value) {
  const match = String(value || "").normalize("NFKC").match(/(\d{1,3})\s*\/\s*([a-z0-9-]{1,8}|\d{1,3})/i);
  if (!match) return "";
  return `${Number(match[1])}/${/^\d+$/.test(match[2]) ? Number(match[2]) : match[2].toUpperCase()}`;
}

function setCode(value) {
  const bracket = String(value || "").match(/\[([^\]]+)\]/)?.[1] || "";
  const candidate = bracket.match(/\b((?:M|SV|S|SM|XY|BW|DP|CP)[A-Z0-9+-]*(?:-[A-Z])?)\b/i)?.[1] || "";
  return candidate.toUpperCase();
}

function coreName(value) {
  return normalize(String(value || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d{1,3}\s*\/\s*[A-Z0-9-]{1,8}\b/gi, " ")
    .replace(/\b(?:SAR|SR|UR|HR|AR|CHR|CSR|RRR|RR|R|U|C|PROMO|P)\b/gi, " ")
    .replace(/[:：]?\s*(?:1ED|EDなし|PSA10)/gi, " "));
}

function variant(value) {
  const text = String(value || "");
  if (/マスターボール/.test(text)) return "master";
  if (/モンスターボール/.test(text)) return "monster";
  if (/ミラー|ホイル加工/.test(text)) return "mirror";
  if (/(?:^|[^A-Z])SA(?:[^A-Z]|$)|スペシャルアート/i.test(text)) return "sa";
  return "base";
}

function parseTorecaBankItems(html) {
  const items = [];
  const itemPattern = /<li\s+class="item\s*([^"]*)"([^>]*)>([\s\S]*?)<\/li>/gi;
  for (const match of String(html || "").matchAll(itemPattern)) {
    const attrs = match[2] || "";
    const body = match[3] || "";
    const id = attrs.match(/data-id="([^"]+)"/i)?.[1] || "";
    const maxText = attrs.match(/data-max="([0-9]+)"/i)?.[1];
    const max = maxText == null ? null : Number(maxText);
    const name = decodeHtml(body.match(/<p\s+class="name"[^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    const tag = decodeHtml(body.match(/<p\s+class="tag"[^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    const price = Number(decodeHtml(body.match(/<p\s+class="price"[^>]*>([\s\S]*?)<\/p>/i)?.[1]).replace(/[^0-9]/g, ""));
    const imageUrl = body.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
    if (!id || !name || tag !== "PSA10") continue;
    items.push({ shopItemId: id, name, price, max, imageUrl, active: max == null ? null : max > 0 && price > 0,
      ...(max==null?{availabilityUnknown:true}: {}) });
  }
  return items;
}

// 12-16 (user approved): wait up to 30 s for a reply (was 15 s). トレカバンク missed 3 of 60 runs on slow
// replies, never on a refusal. Same requests and the same 3 attempts; only the wait per request is longer.
const PAGE_WAIT_MS = 30000;
async function fetchText(url, label) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "PokekaDataCollector/1.0" }, signal: AbortSignal.timeout(PAGE_WAIT_MS) });
      if (responseCapture) responseCapture.httpStatuses.push(response.status);
      if (!response.ok) { const error = new Error(`${label}: HTTP ${response.status}`); error.status = response.status; throw error; }
      const body=await response.text();
      if(responseCapture){
        responseCapture.pagesReceived++;
        const size=Buffer.byteLength(body);
        if(responseCapture.bytes+size<=16*1024*1024){responseCapture.bytes+=size;responseCapture.responses.push({url:String(url),finalUrl:response.url,status:response.status,confirmedAt:new Date().toISOString(),body});}
        else responseCapture.omitted++;
      }
      return body;
    } catch (error) {
      lastError = error;
      if (!(error.status === 429 || error.status >= 500 || /timeout|abort|fetch failed/i.test(error.message))) break;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    }
  }
  throw lastError;
}

async function fetchJson(url, label) {
  const text = await fetchText(url, label);
  try { return JSON.parse(text); } catch { throw new Error(`${label}: JSONの解析に失敗しました`); }
}

async function fetchHtmlPages(shop, parse, pagePattern) {
  const items = new Map(), pageCounts = [];
  let pageCount = 1, lastPageSeen = false;
  for (let page = 1; page <= pageCount; page++) {
    const url = new URL(shop.url);
    url.searchParams.set("page", String(page));
    const html = await fetchText(url, shop.name + ' page ' + page);
    const rows = parse(html, shop);
    pageCounts.push(rows.length);
    if (responseCapture) responseCapture.pageCounts = pageCounts;
    for (const row of rows) items.set(row.shopItemId, row);
    if (page === 1) pageCount = Math.max(1, ...Array.from(html.matchAll(pagePattern), m => Number(m[1])));
    if (page === pageCount) lastPageSeen = !Array.from(html.matchAll(/[?&](?:amp;)?page=(\d+)/g), m=>Number(m[1])).some(n=>n>page);
  }
  return {pages:pageCount, pageCounts, lastPageSeen, items:[...items.values()]};
}
function fetchTorecaBank(shop) {
  return fetchHtmlPages(shop, html => {
    const rows = parseTorecaBankItems(html);
    if (!rows.length && /cf-chl|challenge-platform|<title>\s*(?:Just a moment|Access Denied)|verify you are human/i.test(html)) {
      throw Object.assign(new Error('トレカバンク: アクセス確認ページのため停止'), {accessPage:true});
    }
    return rows;
  },/[?&]page=(\d+)/g);
}

async function fetchTorecaLounge(shop) {
  const html = await fetchText(shop.url, shop.name);
  const objects = html.match(/\{\\"productFormat\\":\\"PSA\\"[^{}]*?\}/g) || [];
  const items = objects.map((source) => {
    try { return JSON.parse(source.replace(/\\"/g, '"')); } catch { return null; }
  }).filter((raw) => raw?.brand === "POKEMON" && raw.grade === "PSA10").map((raw) => {
    const price = Number(raw.buyPrice || 0);
    return {
      shopItemId: String(raw.productId || ""),
      name: `${raw.productName || ""} ${raw.rarity || ""} [${raw.seriesCode || ""} ${raw.modelNumber || ""}]`.trim(),
      price,
      imageUrl: raw.imageUrl || "",
      itemUrl: "",
      active: price > 0,
    };
  }).filter((item) => item.shopItemId && item.name);
  return { pages: 1, items: [...new Map(items.map((item) => [item.shopItemId, item])).values()] };
}

function parseBlueRocketItems(html, shop) {
  const items = [];
  const pattern = /data-product-id="(\d+)"[\s\S]{0,1200}?data-product-name="([^"]+)"[\s\S]{0,600}?data-product-price="(\d+)"/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = decodeHtml(match[2]);
    if (!/^PSA\s*10\b/i.test(name)) continue;
    items.push({
      shopItemId: match[1],
      name: name.replace(/^PSA\s*10\s*/i, ""),
      price: Number(match[3]),
      imageUrl: "",
      itemUrl: `https://bluerocket-tcg.com/products/${match[1]}`,
      active: Number(match[3]) > 0,
    });
  }
  return items;
}

function fetchBlueRocket(shop) {
  return fetchHtmlPages(shop,parseBlueRocketItems,/[?&](?:amp;)?page=(\d+)/g);
}

async function fetchShinsoku(shop) {
  const items = [];
  let page = 0;
  let hasMore = true;
  const pageCounts = [];
  while (hasMore && page < 200) {
    const params = new URLSearchParams({
      postal_only: "true", sort: "price_desc", type: "PSA", brand: "ポケモン",
      page: String(page), limit: "100",
    });
    const response = await fetchJson(`https://shinsoku-tcg.com/api/items?${params}`, `${shop.name} page ${page}`);
    const data = response?.data || response || {};
    const before = items.length;
    for (const raw of data.items || []) {
      const isPsa10 = (raw.tags || []).some((tag) => String(tag.slug || tag.label).toLowerCase().replace(/\s/g, "") === "psa10");
      if (raw.brand !== "ポケモン" || raw.type !== "PSA" || !isPsa10) continue;
      const price = Number(raw.postal_purchase_price_s || 0);
      items.push({
        shopItemId: String(raw.item_id || raw.id || ""),
        name: `${raw.name_processed || raw.name || ""} ${raw.rarity || ""} ${raw.modelno || ""}`.trim(),
        price,
        imageUrl: raw.image_url_public || "",
        itemUrl: `${shop.url}&s=${encodeURIComponent(raw.name_processed || raw.name || "")}`,
        active: raw.is_postal_buy_target !== false && price > 0,
      });
    }
    pageCounts.push(items.length - before);
    hasMore = Boolean(data.has_more);
    page += 1;
  }
  return { pages: page, pageCounts, lastPageSeen:!hasMore, items: [...new Map(items.map((item) => [item.shopItemId, item])).values()] };
}

async function fetchTorecaClub(shop) {
  // The page HTML includes only its first 20 cards. The public API is paginated,
  // so follow its cursor to avoid undercounting this shop's active buyback list.
  const items = [];
  const pageCounts = [];
  let cursor = "";
  let pages = 0;
  do {
    const params = new URLSearchParams({ sort: "price_desc", limit: "50" });
    if (cursor) params.set("cursor", cursor);
    const response = await fetchJson(`https://torecaclub.com/api/cards/search?${params}`, `${shop.name} page ${pages + 1}`);
    const data = response?.data || {};
    const before = items.length;
    for (const raw of data.cards || []) {
      const cardId = String(raw.card_id || "");
      const cardCode = String(raw.card_code || "");
      const productId = String(raw.product_id || "");
      const cardName = String(raw.card_name || "");
      const imageUrl = String(raw.image_url || "");
      const rawPrice = raw.price;
      if (!cardId || !cardName) continue;
      const suffix = cardId.replace(/^ca\d+_/, "");
      const productParts = productId.split("/");
      const isPromo = productParts.length === 3 && /^[A-Z]{1,3}$/i.test(productParts[1]) && productParts[2].toUpperCase() === "P";
      const normalizedCode = isPromo ? `${productParts[0]}/${productParts[1]}-${productParts[2]}` : cardCode;
      const set = isPromo ? `${productParts[1]}-${productParts[2]}` : productParts.length >= 3 ? productParts[2] : "";
      const price = Number(rawPrice || 0);
      if (/wildcard/i.test(cardId) || /保証対象/.test(cardName)) continue;
      items.push({
        shopItemId: cardId,
        name: `${cardName} ${normalizedCode}${set ? ` [${set}]` : ""}`.trim(),
        price,
        imageUrl,
        itemUrl: `https://torecaclub.com/pokemon/cards/psa10/${encodeURIComponent(suffix)}/`,
        active: price > 0,
      });
    }
    pageCounts.push(items.length - before);
    pages += 1;
    cursor = data.pagination?.hasMore ? String(data.pagination.nextCursor || "") : "";
  } while (cursor && pages < 500);
  return { pages, pageCounts, lastPageSeen:!cursor, items: [...new Map(items.map((item) => [item.shopItemId, item])).values()] };
}

function parseTorecaBirthItems(html, shop) {
  // The site embeds its published buyback list in the Next.js response. Each
  // source entry carries both mail and in-store offers for the same card.
  const pattern = /\{\\"title\\":\\"pokemon\\"[^{}]*?\\"mailPrice\\":\d+[^{}]*?\}/g;
  const items = [];
  for (const match of String(html || "").matchAll(pattern)) {
    let raw;
    try {
      raw = JSON.parse(match[0].replace(/\\"/g, '"'));
    } catch {
      continue;
    }
    if (!Array.isArray(raw.features) || !raw.features.includes("PSA10")) continue;
    const price = Number(raw[shop.priceKey] || 0);
    const id = String(raw.id || raw.uid || "");
    if (!id || !raw.name) continue;
    items.push({
      shopItemId: id,
      name: String(raw.name),
      price,
      imageUrl: raw.imageUrl || "",
      itemUrl: shop.url,
      active: price > 0,
    });
  }
  return [...new Map(items.map((item) => [item.shopItemId, item])).values()];
}

async function fetchTorecaBirth(shop) {
  const html = await fetchText(shop.url, shop.name);
  return { pages: 1, items: parseTorecaBirthItems(html, shop) };
}

function parseKaitoriHomuraItems(html) {
  const items = [];
  const pattern = /data-product-id="(\d+)"[\s\S]{0,1400}?data-product-name="([^"]+)"[\s\S]{0,1400}?data-product-price="(\d+)"/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = decodeHtml(match[2]);
    if (!/^PSA\s*10\b/i.test(name)) continue;
    const shopItemId = String(match[1]);
    const price = Number(match[3]);
    items.push({
      shopItemId,
      name: name.replace(/^PSA\s*10\s*/i, ""),
      price,
      imageUrl: "",
      itemUrl: `https://kaitori-homura.com/products/${shopItemId}`,
      active: price > 0,
    });
  }
  return items;
}

async function fetchKaitoriHomura(shop) {
  const fetchPage = (page) => {
    const url = new URL(shop.url);
    url.searchParams.set("page", String(page));
    return fetchText(url, `${shop.name} page ${page}`);
  };
  const firstPage = await fetchPage(1);
  const pageNumbers = [...firstPage.matchAll(/[?&](?:amp;)?page=(\d+)/g)].map((match) => Number(match[1]));
  const maxPage = Math.max(1, ...pageNumbers);
  const pages = [firstPage];
  for (let page = 2; page <= maxPage; page += 1) pages.push(await fetchPage(page));
  const parsed = pages.flatMap(parseKaitoriHomuraItems);
  if (!parsed.length && pages.some(page=>page.includes('/_expo/static/js/'))) {
    throw new Error('形式変更・正規一覧にPSA10商品属性がない。自動確定せず取得経路の確認待ち・正常データ保持');
  }
  return { pages: maxPage, items: [...new Map(parsed.map((item) => [item.shopItemId, item])).values()] };
}

function buildMatcher(cards) {
  const prepared = cards.filter((card) => Number(card.snkPsa10Price) > 0 && !/未開封/.test(card.name || "")).map((card) => ({
    card,
    no: normalizeNumber(`${card.model || ""} ${card.name || ""}`),
    set: setCode(card.name),
    core: coreName(card.name),
    variant: variant(card.name),
  }));
  const byNumber = new Map();
  for (const entry of prepared) {
    if (!entry.no) continue;
    if (!byNumber.has(entry.no)) byNumber.set(entry.no, []);
    byNumber.get(entry.no).push(entry);
  }
  // Rows the priced cards cannot explain get one strict try over the whole catalogue (new sets have no PSA10 price yet).
  const leftover = newSetRows.matcher(cards);
  return (item) => matchPriced(item) || leftover(item);
  function matchPriced(item) {
    const name = mirrorNames.fullName(item.name);
    const no = normalizeNumber(name);
    const set = setCode(name);
    const core = coreName(name);
    const itemVariant = variant(name);
    let candidates = no ? byNumber.get(no) || [] : [];
    const sameSet = set ? candidates.filter((entry) => !entry.set || entry.set === set) : [];
    if (sameSet.length) candidates = sameSet;
    const compatible = candidates.filter((entry) => entry.variant === itemVariant);
    if (set && compatible.length === 1 && compatible[0].set === set) {
      return { card: compatible[0].card, score: 90 };
    }
    const scored = candidates.map((entry) => {
      if (entry.variant !== itemVariant) return { entry, score: -1 };
      let score = entry.core === core ? 100 : entry.core.includes(core) || core.includes(entry.core) ? 75 : 0;
      if (set && entry.set === set) score += 30;
      if (entry.variant === itemVariant) score += 10;
      return { entry, score };
    }).filter((result) => result.score >= 75).sort((a, b) => b.score - a.score);
    if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) return null;
    return { card: scored[0].entry.card, score: scored[0].score };
  }
}

function recentIndexes(dates, days, latestDate = dates.at(-1)) {
  const latest = Date.parse(`${latestDate}T00:00:00Z`);
  return dates.map((date, index) => ({ index, timestamp: Date.parse(`${date}T00:00:00Z`) }))
    .filter(({timestamp}) => timestamp <= latest && latest - timestamp < days * DAY_MS)
    .map((entry) => entry.index);
}

function countRecent(values, indexes) {
  return indexes.filter((index) => Number(values[index]) > 0).length;
}

function averagePrices(values) {
  const prices = values.filter((value) => Number(value) > 0).map(Number);
  return prices.length ? Math.round(prices.reduce((sum, value) => sum + value, 0) / prices.length) : null;
}

function averageRecent(values, indexes) {
  return averagePrices(indexes.map((index) => values[index]));
}

function observedRecent(observedDates, latestDate, days) {
  const latest = Date.parse(`${latestDate}T00:00:00Z`);
  return (observedDates || []).filter((date) => {
    const timestamp = Date.parse(`${date}T00:00:00Z`);
    return Number.isFinite(timestamp) && latest - timestamp < days * DAY_MS;
  }).length;
}

function demandLabel(count30, observedDays, shopCount, unobservedPausedDays = 0) {
  const slots = Math.min(30, observedDays) * Math.max(1, shopCount) - unobservedPausedDays;
  if (observedDays < 7 || slots === 0) return "買取掲載数：蓄積中";
  const rate = count30 / slots;
  if (rate >= 0.7) return "買取掲載数：多い";
  if (rate >= 0.3) return "買取掲載数：普通";
  return "買取掲載数：少ない";
}

function compareThirtyDayPrices(rows) {
  for (const row of rows) {
    const peerAverage = averagePrices(rows.filter((peer) => peer !== row).map((peer) => peer.avg30));
    const comparable = row.avg30 > 0 && peerAverage > 0;
    row.peerAvg30 = comparable ? peerAverage : null;
    row.diffPct = comparable ? Math.round((row.avg30 / peerAverage - 1) * 100) : null;
    row.comparison = !comparable ? "比較店舗蓄積中" : row.diffPct >= 10 ? "他店より高い" : row.diffPct <= -10 ? "他店より安い" : "他店平均くらい";
  }
}

function updatePausedHistory(summary, history, pausedShops, today) {
  if (!pausedShops.size) return;
  const calendar7 = recentIndexes(history.dates, 7, today);
  const calendar30 = recentIndexes(history.dates, 30, today);
  const windowByShop = new Map();
  const nominalDays = Math.min(30, history.dates.length);
  const latest = Date.parse(today);
  for (const [shopId, pausedFrom] of pausedShops) {
    const observed = new Set(history.observedByShop?.[shopId]);
    const indexes7 = calendar7.filter((index) => observed.has(history.dates[index]));
    const indexes30 = calendar30.filter((index) => observed.has(history.dates[index]));
    const elapsedPausedDays = Math.min(30, (latest - Date.parse(pausedFrom)) / DAY_MS + 1);
    const observedAfterPause = indexes30.filter((index) => history.dates[index] >= pausedFrom).length;
    // Sparse history can have fewer nominal slots than elapsed calendar days.
    const unobservedPausedDays = Math.min(elapsedPausedDays - observedAfterPause, nominalDays - indexes30.length);
    windowByShop.set(shopId, {indexes7, indexes30, unobservedPausedDays});
    const meta = summary.shops[shopId];
    if (meta) Object.assign(meta, {acquisitionPausedFrom:pausedFrom, refreshed:false, observed7:indexes7.length, observed30:indexes30.length});
  }
  for (const [cardId, card] of Object.entries(summary.cards)) {
    let affected = false;
    let unobservedPausedDays = 0;
    for (const [shopId, {indexes7, indexes30, unobservedPausedDays:missing}] of windowByShop) {
      const row = card.shops?.[shopId];
      if (!row) continue;
      const saved = history.shops[shopId]?.[cardId] || [];
      const values = printedNumber.countedValues(saved, history.dates, row.numberHeldThrough, null);
      Object.assign(row, {
        c7:indexes7.length ? countRecent(values, indexes7) : null,
        avg7:averageRecent(values, indexes7), observed7:indexes7.length,
        c30:countRecent(values, indexes30), avg30:averageRecent(values, indexes30), observed30:indexes30.length,
      });
      affected = true;
      unobservedPausedDays += missing;
    }
    if (!affected) continue;
    const rows = Object.values(card.shops);
    const unobserved7 = rows.every((row) => row.c7 === null);
    card.total7 = unobserved7 ? null : rows.reduce((total, row) => total + Number(row.c7 || 0), 0);
    card.shop7 = unobserved7 ? null : rows.filter((row) => Number(row.c7) > 0).length;
    card.avg7 = averagePrices(rows.map((row) => row.avg7));
    card.total30 = rows.reduce((total, row) => total + Number(row.c30 || 0), 0);
    card.shop30 = rows.filter((row) => Number(row.c30) > 0).length;
    card.avg30 = averagePrices(rows.map((row) => row.avg30));
    card.demand = demandLabel(card.total30, history.dates.length, rows.length, unobservedPausedDays);
    compareThirtyDayPrices(rows);
  }
}

function archivePausedHistory(history, pausedShops) {
  let changed = false;
  for (const [shopId, pausedFrom] of pausedShops) {
    const prices = history.shops[shopId];
    if (!prices || history.pausedShopSnapshots?.[shopId]) continue;
    const observations = readHistory(ROOT, 'work/buyback-price-observations.json').shops?.[shopId];
    // The tracked history file is carried forward by scheduled runs, including
    // after these originals leave either rolling history.
    (history.pausedShopSnapshots ||= {})[shopId] = structuredClone({pausedFrom, dates:history.dates, prices,
      observedDays:history.observedByShop[shopId] || [], confirmedCompleteDays:history.confirmedCompleteByShop?.[shopId] || [],
      identityIncompleteDays:history.identityIncompleteByShop?.[shopId] || [], observations:observations || {}});
    changed = true;
  }
  return changed;
}

function savedMatchConfidence(match) {
  if (!match) return null;
  const score = match.matchScore;
  if (score == null || score === "" || !Number.isFinite(Number(score))) return null;
  return decisionModel.matchConfidenceLabel(score);
}
function freshUsablePrice(row,meta,now=Date.now()) {
  return row?.listingActive===true && row.price>0 && row.matchConfidence==='high' && !row.quarantined
    && !meta?.reviewStatus && !['pending','retired'].includes(meta?.acquisitionPermission)
    && listingRefresh.withinPriceWindow(row, now);
}

function buildPriceTrust(history, cards, results) {
  const cardById = new Map(cards.map((card) => [String(card.id), card]));
  const quarantine = {};
  const stats = {};
  for (const [shopId, entries] of Object.entries(history.shops || {})) {
    const shopStats = { priceObservations: 0, outliers: 0, quarantinedPairs: 0 };
    for (const [cardId, values] of Object.entries(entries || {})) {
      const marketPrice = Number(cardById.get(String(cardId))?.snkPsa10Price || 0);
      if (!(marketPrice > 0)) continue;
      for (let index = 0; index < values.length; index += 1) {
        const observedPrice = Number(values[index] || 0);
        if (!(observedPrice > 0)) continue;
        shopStats.priceObservations += 1;
        const state = marketModel.extremePriceState(marketPrice, observedPrice);
        if (state.ratio < 0.4 || state.ratio > 1.35) shopStats.outliers += 1;
      }
    }
    stats[shopId] = shopStats;
  }
  for (const result of results || []) {
    const shopId = result.shop.id;
    if (!stats[shopId]) stats[shopId] = { priceObservations: 0, outliers: 0, quarantinedPairs: 0 };
    const pairs = new Set();
    for (const item of result.matched || []) {
      if (decisionModel.matchConfidenceLabel(item.score) !== "low" && item.cardMismatchSuspected !== true) continue;
      const key = `${shopId}:${item.cardId}`;
      quarantine[key] = {
        shopId,
        cardId: item.cardId,
        shopItemId: item.shopItemId,
        reason: "カード番号・セット・レアリティの紐付けを要確認",
      };
      pairs.add(key);
    }
    stats[shopId].quarantinedPairs = pairs.size;
  }
  return { quarantine, stats };
}

async function main({ rebuildSaved = false } = {}) {
  const cards = readJson(path.join(ROOT, "data", "pokemon-cards.json"), []);
  const historyPath = path.join(__dirname, "shop_buyback_history.json");
  const catalogPath = path.join(__dirname, "shop_buyback_catalog.json");
  const unmatchedPath = path.join(__dirname, "shop_buyback_unmatched.json");
  const itemMatchesPath = path.join(__dirname, "shop_buyback_item_matches.json");
  const imageMatchesPath = path.join(__dirname, "shop_buyback_image_matches.json");
  const quarantinePath = path.join(__dirname, "shop_buyback_quarantine.json");
  const imageMatches = readJson(imageMatchesPath, {});
  const itemMatches = readJson(itemMatchesPath, {});
  const history = readJson(historyPath, { dates: [], shops: {}, observedByShop: {} });
  const previousSummary = readJson(SUMMARY_PATH, { shops: {}, cards: {} });
  if (process.env.SHOP_BUYBACK_PRESERVE_REF) {
    const baseline = JSON.parse(require("child_process").execFileSync("git", ["show", `${process.env.SHOP_BUYBACK_PRESERVE_REF}:data/shop-buyback-summary.json`], { cwd: ROOT, maxBuffer: 30000000, encoding: "utf8" }));
    for (const [id, card] of Object.entries(baseline.cards || {})) {
      previousSummary.cards[id] ||= { shops: {} };
      for (const [shopId, row] of Object.entries(card.shops || {})) if (shopId !== process.env.SHOP_BUYBACK_SOURCE_ONLY) previousSummary.cards[id].shops[shopId] = row;
    }
  }
  const previousCatalog = readJson(catalogPath, { shops: {} }).shops || {};
  const previousUnmatched = readJson(unmatchedPath, { shops: {} }).shops || {};
  const permissions = readJson(path.join(__dirname, 'buyback-source-permissions.json'), {}).sources || {};
  const acquisitionDate = jstDate();
  const pausedShops = new Map();
  for (const {id} of SHOPS) {
    const pausedFrom = permissions[id]?.acquisitionPausedFrom;
    if (/^\d{4}-\d{2}-\d{2}$/.test(pausedFrom) && acquisitionDate >= pausedFrom) pausedShops.set(id, pausedFrom);
  }
  const failures = [];
  const attempts = new Map(), recheck = [];
  if (!history.observedByShop || typeof history.observedByShop !== "object") history.observedByShop = {};
  // Older history predates per-shop success tracking. Seed once from the known daily runs,
  // then future refreshes maintain exact successful observation dates per shop.
  for (const shopId of Object.keys(history.shops || {})) {
    if (!pausedShops.has(shopId) && !Array.isArray(history.observedByShop[shopId])) history.observedByShop[shopId] = [...(history.dates || [])];
  }
  const pausedHistoryArchived = archivePausedHistory(history, pausedShops);
  const activeShopIds = new Set(SHOPS.map((shop) => shop.id));
  // Preserve removed origins' raw history; only active origins enter new summaries.
  const retiredPath=path.join(__dirname,'.private','retired-buyback-history.json');
  fs.mkdirSync(path.dirname(retiredPath),{recursive:true});
  const retired=readJson(retiredPath,{version:1,shops:{}});
  for(const id of Object.keys(history.shops||{})) if(!activeShopIds.has(id) && !retired.shops[id]) {
    retired.shops[id]={archivedAt:new Date().toISOString(),dates:[...history.dates],
      history:history.shops[id],observedDays:history.observedByShop[id],metadata:previousSummary.shops?.[id],
      quotes:Object.fromEntries(Object.entries(previousSummary.cards||{}).filter(([,c])=>c.shops?.[id]).map(([k,c])=>[k,c.shops[id]]))};
  }
  require('./acquisition_retry').atomicWrite(retiredPath,retired);
  for (const cache of [imageMatches, itemMatches]) {
    for (const sourceKey of Object.keys(cache)) {
      if (sourceKey.startsWith("toreca-birth-store:")) delete cache[sourceKey];
    }
  }
  const matchCard = buildMatcher(cards);
  const mirrorMoved = mirrorNames.repairSaved({ catalog: previousCatalog, history, itemMatches, matchCard });
  if (mirrorMoved.length) console.log(JSON.stringify({ status: 'buyback-mirror-names-repaired', moved: mirrorMoved }));
  const results = [];
  const adapterTiming=require('./priority_price_queue').timingConfig(ROOT);
  for (const shop of SHOPS) {
    if (process.env.SHOP_BUYBACK_SOURCE_ONLY && process.env.SHOP_BUYBACK_SOURCE_ONLY !== shop.id) continue;
    if (pausedShops.has(shop.id)) continue;
    const permission = permissions[shop.id];
    if (rebuildSaved) {
      // Never replay the retired catalogue before the first new listing was confirmed.
      if (shop.dailyOnly && !previousSummary.shops?.[shop.id]?.lastSuccess) continue;
      const saved=['pending','retired'].includes(permission?.status)?{matched:previousCatalog[shop.id]||[],unmatched:previousUnmatched[shop.id]||[],recovered:[]}:
        require('./reconcile_saved_buyback_items').reconcile(previousCatalog[shop.id]||[],previousUnmatched[shop.id]||[],cards);
      if (previousCatalog[shop.id]) results.push({shop, savedReplay:true, savedIdentityRecovered:saved.recovered,
        fullListing:previousSummary.shops?.[shop.id]?.coverageComplete === true,
        items:saved.matched, matched:saved.matched, unmatched:saved.unmatched});
      continue;
    }
    if (['pending','retired'].includes(permission?.status)) {
      failures.push({ source: shop.id, error: permission.reason, permissionWait: true, permissionStatus:permission.status });
      continue;
    }
    const review=previousSummary.shops?.[shop.id];
    // A shop with its own clock may be read by whichever scheduled run comes first in its hours.
    if (shop.dailyOnly && ((!shop.due && process.env.NEW_SHOPS_DAILY !== '1') || permission?.status !== 'public-page')) continue;
    const now = Date.now();
    if (shop.due && !shop.due(review, now)) {
      console.log(JSON.stringify({shopId:shop.id,status:'adapter-recheck-not-due',lastSuccess:review?.lastSuccess||null,attempted:0,reason:'受付時間外、または本日取得済み'}));
      continue;
    }
    const slot = shop.slotsJst && bankSlots.slotAt(now);
    if (shop.slotsJst && !adapterRefreshDue(shop,review,now,adapterTiming)) {
      console.log(JSON.stringify({shopId:shop.id,status:'adapter-recheck-not-due',lastSuccess:review?.lastSuccess||null,attempted:0,
        reason:slot ? 'トレカバンクは日本時間のこの時間帯で取得試行済み' : 'トレカバンクは1日3回の決まった時間帯だけ取得'}));
      if (review?.reviewStatus) failures.push({source:shop.id,error:review.error,reviewWait:true});
      continue;
    }
    const legacyHomura=shop.adapterVersion?.startsWith('homura-public-') && (shop.adapterVersion!==review?.reviewAdapterVersion
      || /公開一覧の欠落・重複/.test(review?.error||'') && readJson(path.join(__dirname,'homura-public-checkpoint.json'),{}).nextPage>readJson(path.join(__dirname,'homura-public-checkpoint.json'),{}).pages);
    if (!holdReview.canAttempt(review, now, legacyHomura, shop.id)) {
      failures.push({source:shop.id,error:review.error,reviewWait:true});
      continue;
    }
    if(!shop.slotsJst && !adapterRefreshDue(shop,review,Date.now(),adapterTiming)){
      console.log(JSON.stringify({shopId:shop.id,status:'adapter-recheck-not-due',lastSuccess:review?.lastSuccess||null,attempted:0,reason:shop.dailyOnly ? '日本時間で本日取得試行済み' : '既存の期限前更新と2時間再試行間隔。日付だけで終日skipしない'}));
      continue;
    }
    if (shop.dailyOnly && !shop.due) {
      try {
        if (!await require('./daily_shop_access').claim(shop.id, Date.now())) continue;
      } catch (error) {
        failures.push({source:shop.id, error:'日次取得枠を確認できず停止・' + error.message});
        continue;
      }
    }
    const priorDrop = review?.reviewStatus === 'count-drop-review';
    const at = new Date(slot ? now : Date.now()).toISOString();
    const slotGoodCounts = slot ? bankSlots.goodCounts(review) : null;
    const previousCount = slot ? bankSlots.goodCount(slotGoodCounts, slot)
      : priorDrop ? (review.countDropReview?.lastGoodCount ?? review.fetched) : review?.fetched;
    const slotEvidence = slot ? {slot, slotPreviousCount:previousCount} : {};
    let fetched;
    let lowReview;
    if (slot || priorDrop || shop.dailyOnly) {
      // Persist the attempted window before I/O so a killed worker cannot immediately retry it.
      previousSummary.shops[shop.id] = {...review, holdStartedAt:priorDrop ? review.holdStartedAt || review.lastAttempt : null,
        lastAttempt:at, refreshed:false, ...(slot ? {slotGoodCounts, slotAttempts:{...review?.slotAttempts,[slot]:{at,status:'started'}}} : {})};
      require('./acquisition_retry').atomicWrite(SUMMARY_PATH,previousSummary,0);
    }
    try {
      responseCapture={responses:[],bytes:0,omitted:0,httpStatuses:[],pagesReceived:0};
      fetched = await shop.fetchItems(shop);
      if (shop.dailyOnly) responseCapture.httpStatuses.push(200);
      if (priorDrop && fetched.recoveredSavedPages) {
        failures.push({source:shop.id,error:review.error,reviewWait:true});
        continue;
      }
      const evidence = pageEvidence(fetched,responseCapture);
      try {
        validateListingCount(previousCount,fetched);
      } catch (error) {
        if (!slot || !error.countDrop) throw error;
        lowReview = bankSlots.reviewLow(review || {},slot,at,fetched.items.length,evidence);
        if (!lowReview.accepted) throw error;
        console.log(bankSlots.acceptedReason + '（' + slot + '枠、' + fetched.items.length + '件）');
      }
      const matched = [];
      const unmatched = [];
      newSetRows.recoverStrict(fetched.items, cards);
      for (const item of fetched.items) {
        item.observedAt ||= new Date().toISOString();
        const sourceKey = `${shop.id}:${item.shopItemId}`;
        if (item.strictIdentity && !item.verifiedCardId) { unmatched.push(item); continue; }
        const verifiedCard = item.verifiedCardId ? cards.find((card) => card.id === item.verifiedCardId) : null;
        const manualCardId = imageMatches[sourceKey];
        const imageCard = manualCardId ? cards.find((card) => card.id === manualCardId) : null;
        const cachedCardId = itemMatches[sourceKey];
        const cachedCard = cachedCardId ? cards.find((card) => card.id === cachedCardId) : null;
        const freshMatch = verifiedCard || imageCard ? null : matchCard(item);
        const cacheConflict = cachedCard && freshMatch && freshMatch.card.id !== cachedCard.id;
        const result = verifiedCard || imageCard || (cachedCard && !cacheConflict) ? null : freshMatch;
        if (verifiedCard) {
          itemMatches[sourceKey] = verifiedCard.id;
          matched.push({ ...item, cardId: verifiedCard.id, score: 100, matchMethod: item.matchMethod || "image-reviewed" });
        } else if (imageCard) {
          itemMatches[sourceKey] = imageCard.id;
          matched.push({ ...item, cardId: imageCard.id, score: 100, matchMethod: "image-reviewed" });
        } else if (cacheConflict) {
          delete itemMatches[sourceKey];
          if (freshMatch.score >= 90) {
            itemMatches[sourceKey] = freshMatch.card.id;
            matched.push({ ...item, cardId: freshMatch.card.id, score: freshMatch.score, matchMethod: "text-cache-corrected" });
          } else {
            unmatched.push({ ...item, previousCardId: cachedCard.id, candidateCardId: freshMatch.card.id, mismatchReason: "保存済み紐付けと最新照合が不一致" });
          }
        } else if (cachedCard) matched.push({ ...item, cardId: cachedCard.id, score: 100, matchMethod: "confirmed-cache" });
        else if (result) {
          if (result.score >= 90) itemMatches[sourceKey] = result.card.id;
          matched.push({ ...item, cardId: result.card.id, score: result.score, matchMethod: "text" });
        }
        else unmatched.push(item);
      }
      const outcome = {at,success:true,status:null,count:fetched.items.length,pageEvidence:evidence,...slotEvidence,
        ...(lowReview?.accepted ? {accepted:true} : {})};
      attempts.set(shop.id, outcome);
      if (priorDrop) recheck.push({source:shop.id,at,result:'released',count:outcome.count});
      results.push({ shop, ...fetched, matched, unmatched });
      console.log(`${shop.name}: pages=${fetched.pages}, items=${fetched.items.length}, matched=${matched.length}, activeMatched=${matched.filter((item) => item.active).length}, unmatched=${unmatched.length}`);
    } catch (error) {
      const empty = error.emptyListing === true;
      if (shop.dailyOnly && error.status) responseCapture.httpStatuses.push(error.status);
      const access = error.accessPage || [401,403].includes(error.status) || /HTTP\s+(401|403)/.test(error.message);
      const drop = error.countDrop || (empty && priorDrop);
      const format = /形式変更/.test(error.message) && !drop;
      const status = access ? 'access-review' : format ? 'format-review' : drop || priorDrop ? 'count-drop-review' : null;
      const count = empty ? 0 : fetched?.items?.length ?? null;
      const evidence = pageEvidence(fetched,responseCapture);
      if (empty && evidence.pages > 0 && !evidence.pageCounts) evidence.pageCounts = Array(evidence.pages).fill(0);
      if (drop || empty) preserveFailedResponses(shop.id,responseCapture);
      const attempt = {at,status,count,pageEvidence:evidence,...slotEvidence,
        ...(slot ? {low:lowReview?.low} : {})};
      if (slot) {
        // Save the quarantined observation before a different store can time out.
        previousSummary.shops[shop.id] = {...previousSummary.shops[shop.id], ...holdReview.transition(previousSummary.shops[shop.id], attempt),
          error:String(error.message || error)};
        require('./acquisition_retry').atomicWrite(SUMMARY_PATH,previousSummary,0);
      } else attempts.set(shop.id,attempt);
      failures.push({source:shop.id,attemptedAt:at,error:String(error.message || error),knownDrop:Boolean(priorDrop && drop && !access && !format)});
      if (priorDrop) recheck.push({source:shop.id,at,result:access || format ? status : drop ? 'still-low' : 'failed',count});
      console.warn(`${shop.name}: existing data was preserved: ${error.message || error}`);
    } finally {
      responseCapture=null;
    }
  }
  const today = jstDate();
  const numberHeld = printedNumber.hold(results,cards);
  const outcome = holdReview.receipt(results,failures,recheck);
  if (!results.length) {
    for (const failure of failures) {
      const previous = previousSummary.shops[failure.source] || {};
      previousSummary.shops[failure.source] = {...previous, refreshed:false,error:failure.error,
        ...(failure.permissionWait ? {acquisitionPermission:failure.permissionStatus} : {}),
        ...holdReview.transition(previous,attempts.get(failure.source)),
        reviewAdapterVersion:SHOPS.find(s=>s.id===failure.source)?.adapterVersion || null};
    }
    const beforePauseUpdate = pausedShops.size ? JSON.stringify(previousSummary) : null;
    updatePausedHistory(previousSummary, history, pausedShops, today);
    if (pausedHistoryArchived) require('./acquisition_retry').atomicWrite(historyPath, history, 0);
    const summaryText = JSON.stringify(previousSummary);
    if (failures.length || (beforePauseUpdate !== null && beforePauseUpdate !== summaryText)) {
      fs.writeFileSync(SUMMARY_PATH, summaryText, "utf8");
    }
    if (!failures.length) outcome.status = '正常取得済み・日次再取得不要';
    return outcome;
  }

  const previousDates = [...history.dates];
  const observedDates = results.filter(result=>!result.savedReplay).flatMap((result) => result.items.map((item) => item.observedDate || today));
  const targetDates = [...new Set([...previousDates, ...(rebuildSaved ? [] : [today, ...observedDates])])]
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort()
    .slice(-HISTORY_DAYS);
  if (targetDates.join("|") !== previousDates.join("|")) {
    for (const entries of Object.values(history.shops || {})) {
      for (const [cardId, values] of Object.entries(entries)) {
        const previous = new Map(previousDates.map((date, index) => [date, values[index] ?? null]));
        entries[cardId] = targetDates.map((date) => previous.get(date) ?? null);
      }
    }
    history.dates = targetDates;
  }
  // Retain historical observations, but never revive a retired quote on an unrelated refresh.
  for (const shop of SHOPS) if (shop.dailyOnly && !previousSummary.shops?.[shop.id]?.lastSuccess
      && !results.some(r => r.shop.id === shop.id)) activeShopIds.delete(shop.id);
  const currentLinksByShop = {};
  for (const result of results) {
    currentLinksByShop[result.shop.id] = listingRefresh.refresh(history, result, today, previousCatalog[result.shop.id]);
  }

  const priceTrust = buildPriceTrust(history, cards, results);
  const quarantine = priceTrust.quarantine;

  const summaryCards = {};
  const observedDays = history.dates.length;
  const latestHistoryDate = history.dates.at(-1) || today;
  const indexes7 = recentIndexes(history.dates, 7);
  const indexes30 = recentIndexes(history.dates, 30);
  const indexes90 = recentIndexes(history.dates, 90);
  for (const card of cards) {
    const shops = {};
    let total7 = 0;
    let total30 = 0;
    let total90 = 0;
    for (const [shopId, entries] of Object.entries(history.shops)) {
      if(!activeShopIds.has(shopId)) continue;
      const savedValues = entries[card.id] || [];
      const priorQuote = previousSummary.cards?.[card.id]?.shops?.[shopId];
      const heldNow = numberHeld.has(`${shopId}:${card.id}`) && !currentLinksByShop[shopId]?.get(card.id)?.active;
      const numberHeldThrough = heldNow ? history.dates.at(-1) : priorQuote?.numberHeldThrough;
      const relinkedDay = numberHeldThrough && currentLinksByShop[shopId]?.get(card.id)?.active ? currentLinksByShop[shopId].get(card.id).date : null;
      const values = printedNumber.countedValues(savedValues, history.dates, numberHeldThrough, relinkedDay);
      const c7 = countRecent(values, indexes7);
      const c30 = countRecent(values, indexes30);
      const c90 = countRecent(values, indexes90);
      const preserved = previousSummary.cards?.[card.id]?.shops?.[shopId];
      if (!results.some((result) => result.shop.id === shopId) && preserved) {
        shops[shopId] = { ...preserved, fulfilment: SHOPS.find((s) => s.id === shopId)?.fulfilment || "mail" };
        total7 += Number(preserved.c7 || 0); total30 += Number(preserved.c30 || 0); total90 += Number(preserved.c90 || 0);
        continue;
      }
      if (!c7 && !c30 && !c90 && !(numberHeldThrough && countRecent(savedValues, indexes90))) continue;
      const latestPriceIndex = values.findLastIndex((value) => Number(value) > 0);
      const latestLink = currentLinksByShop[shopId]?.get(card.id);
      const currentListingAbsent = (shopId === 'cardshop151-store' && !latestLink)
        || listingRefresh.unavailable(results.find(result => result.shop.id === shopId), currentLinksByShop[shopId], card.id, preserved);
      const priceDate = latestPriceIndex >= 0 ? history.dates[latestPriceIndex] : null;
      const currentMatch = latestLink || preserved;
      // The day's peak stays in history. The usable quote carries the price seen at its own timestamp.
      const bankQuote = shopId === 'torecabank';
      const currentPrice = currentListingAbsent ? null : bankQuote ? currentMatch?.price ?? null
        : latestPriceIndex >= 0 ? Number(values[latestPriceIndex]) : null;
      const identityHeld=heldNow || currentMatch?.identityHeld === true || !currentLinksByShop[shopId]?.has(card.id) && preserved?.identityHeld === true;
      const availabilityHeld=currentMatch?.availabilityHeld === true;
      const quarantined = quarantine[`${shopId}:${card.id}`] || (identityHeld && numberHeldThrough ? {reason:'商品名のカード番号が不一致・照合保留。旧対応を価格・平均へ採用しない'} : identityHeld ? {reason:'最新取得で商品照合が変更・保留。旧対応を価格へ再採用しない'} : availabilityHeld ? {reason:'受付数量の項目未取得・0件や買取終了とは別保留'} : null);
      shops[shopId] = {
        c7, c30, c90, price: currentPrice,
        listingActive: identityHeld || availabilityHeld ? null : currentListingAbsent ? false : currentPrice > 0 ? true : null,
        fulfilment: SHOPS.find((s) => s.id === shopId)?.fulfilment || "mail",
        priceDate: bankQuote ? latestLink?.date || preserved?.priceDate || priceDate : priceDate,
        observedAt:currentMatch?.observedAt || null,
        sourceUpdatedAt:currentMatch?.sourceUpdatedAt || null,
        ...(currentMatch?.pageUpdatedAt ? {pageUpdatedAt:currentMatch.pageUpdatedAt,quoteUpdatedAt:currentMatch.quoteUpdatedAt || null} : {}),
        url: currentMatch?.url || "",
        matchMethod: currentMatch?.matchMethod || null,
        matchScore: currentMatch?.matchScore || null,
        matchConfidence: savedMatchConfidence(currentMatch),
        quarantined: Boolean(quarantined),
        quarantineReason: quarantined?.reason || null,
        ...(identityHeld ? {identityHeld:true} : {}),
        ...(numberHeldThrough ? {numberHeldThrough} : {}),
        ...(availabilityHeld ? {availabilityHeld:true} : {}),
        observed7: observedRecent(history.observedByShop[shopId], latestHistoryDate, 7),
        observed30: observedRecent(history.observedByShop[shopId], latestHistoryDate, 30),
        observed90: observedRecent(history.observedByShop[shopId], latestHistoryDate, 90),
        avg7: averageRecent(values, indexes7),
        avg30: averageRecent(values, indexes30),
        avg90: averageRecent(values, indexes90),
      };
      total7 += c7;
      total30 += c30;
      total90 += c90;
    }
    if (!Object.keys(shops).length) continue;
    const shopEntries = Object.entries(shops);
    compareThirtyDayPrices(Object.values(shops));
    summaryCards[card.id] = {
      shops,
      total7,
      total30,
      total90,
      shop7: shopEntries.filter(([, shop]) => shop.c7 > 0).length,
      shop30: shopEntries.filter(([, shop]) => shop.c30 > 0).length,
      shop90: shopEntries.filter(([, shop]) => shop.c90 > 0).length,
      currentShops: shopEntries.filter(([, shop]) => Number(shop.price) > 0).length,
      demand: demandLabel(total30, observedDays, shopEntries.length),
    };
  }

  for (const [id, card] of Object.entries(previousSummary.cards || {})) {
    for (const [shopId, row] of Object.entries(card.shops || {})) {
      if (!activeShopIds.has(shopId) || results.some((result) => result.shop.id === shopId) || summaryCards[id]?.shops?.[shopId]) continue;
      summaryCards[id] ||= { shops: {}, total7: 0, total30: 0, total90: 0 };
      summaryCards[id].shops[shopId] = { ...row, fulfilment: SHOPS.find((s) => s.id === shopId)?.fulfilment || "mail" };
      for (const days of [7, 30, 90]) summaryCards[id][`total${days}`] += Number(row[`c${days}`] || 0);
    }
  }
  for (const card of Object.values(summaryCards)) {
    const rows = Object.values(card.shops);
    for (const days of [7, 30, 90]) {
      card[`shop${days}`] = rows.filter((row) => Number(row[`c${days}`]) > 0).length;
      card[`avg${days}`] = averagePrices(rows.map((row) => row[`avg${days}`]));
    }
    card.currentShops = rows.filter((row) => Number(row.price) > 0).length;
  }

  const shopMeta = {};
  for (const shop of SHOPS) {
    const result = results.find((entry) => entry.shop.id === shop.id);
    if (shop.dailyOnly && !result && !previousSummary.shops?.[shop.id] && !failures.some(f => f.source === shop.id)) continue;
    const confirmedAt = result?.recoveredSavedPages ? result.confirmedAt : new Date().toISOString();
    const previous = previousSummary.shops?.[shop.id] || {};
    if (rebuildSaved && pausedShops.has(shop.id) && previousSummary.shops?.[shop.id]) {
      shopMeta[shop.id] = { ...previous };
      continue;
    }
    if (result?.savedReplay) {
      shopMeta[shop.id] = {...previous,matched:result.matched.length,
        activeMatched:result.matched.filter(item=>item.active===true).length,unmatched:result.unmatched.length};
      continue;
    }
    const trustStats = priceTrust.stats[shop.id] || { priceObservations: 0, outliers: 0, quarantinedPairs: 0 };
    const matchedItems = result ? result.matched.length : Number(previous.matched || 0);
    const mismatchSuspicions = result
      ? result.matched.filter((item) => decisionModel.matchConfidenceLabel(item.score) === "low").length
      : Number(previous.mismatchSuspicions || 0);
    const reliability = marketModel.sourceReliability({
      scheduledDays: history.dates.filter((date) => date >= (history.observedByShop[shop.id]?.[0] || date)).length,
      successfulDays: (history.observedByShop[shop.id] || []).length,
      priceObservations: trustStats.priceObservations,
      outliers: trustStats.outliers,
      matchedItems,
      mismatchSuspicions,
    });
    shopMeta[shop.id] = {
      name: shop.name,
      url: shop.url,
      fulfilment: shop.fulfilment || "mail",
      merchantId: shop.merchantId || shop.id.replace(/-(?:store|mail)$/, ''),
      branch:shop.branch || previous.branch || null,
      acceptanceUrl:shop.acceptanceUrl || previous.acceptanceUrl || null,
      conditions:shop.conditions || previous.conditions || null,
      acquisitionPermission: permissions[shop.id]?.status || null,
      permissionCheckedAt: permissions[shop.id]?.checkedAt || null,
      lastAttempt:previous.lastAttempt || null,
      reviewStatus:previous.reviewStatus || null, holdStartedAt:previous.holdStartedAt || null,
      ...(previous.lastGoodPages ? {lastGoodPages:previous.lastGoodPages} : {}),
      ...(previous.countDropReview ? {countDropReview:previous.countDropReview} : {}),
      ...(previous.slotGoodCounts ? {slotGoodCounts:previous.slotGoodCounts} : {}),
      ...(previous.slotLowCounts ? {slotLowCounts:previous.slotLowCounts} : {}),
      ...(previous.slotAttempts ? {slotAttempts:previous.slotAttempts} : {}),
      ...holdReview.transition(previous,attempts.get(shop.id)),
      adapterVersion:result?.adapterVersion || previous.adapterVersion || null,
      coverageComplete:result?result.fullListing===true:previous.coverageComplete ?? null,
      duplicateSourceIds:result?.duplicateSourceIds ?? previous.duplicateSourceIds ?? null,
      reviewAdapterVersion:shop.adapterVersion || null,
      lastSuccess: result ? confirmedAt : previous.lastSuccess || null,
      fullListingConfirmedAt: result?.fullListing === true ? null : previous.fullListingConfirmedAt || null,
      sourceTotal: result?.sourceTotal ?? previous.sourceTotal ?? null,
      fetched: result?.items?.length ?? previous.fetched ?? null,
      attempted: result?.items?.length ?? null,
      newAcquired: result ? result.items.filter((item) => ![...(previousCatalog[shop.id] || []), ...(previousUnmatched[shop.id] || [])].some((old) => old.shopItemId === item.shopItemId)).length : null,
      newLinked: result ? new Set(result.matched.filter((item) => !previousSummary.cards?.[item.cardId]?.shops?.[shop.id]).map((item) => item.cardId)).size : null,
      usableNet: result ? new Set(result.matched.filter((item) => item.active && !quarantine[`${shop.id}:${item.cardId}`] && decisionModel.matchConfidenceLabel(item.score)==='high').map((item) => item.cardId)).size
        - Object.values(previousSummary.cards || {}).filter(card=>freshUsablePrice(card.shops?.[shop.id],previous)).length : null,
      unmatched: result?.unmatched?.length ?? previous.unmatched ?? null,
      sourceUpdatedAt: result ? null : previous.sourceUpdatedAt || null,
      pagination: result?.pagination || previous.pagination || null,
      ...sourceErrorState(result, failures.find((f) => f.source === shop.id), previous, permissions[shop.id]),
      observedDays: (history.observedByShop[shop.id] || []).length,
      matched: result ? result.matched.length : Number(previous.matched || 0),
      activeMatched: result ? result.matched.filter((item) => item.active).length : Number(previous.activeMatched || 0),
      refreshed: Boolean(result),
      observed7: observedRecent(history.observedByShop[shop.id], latestHistoryDate, 7),
      observed30: observedRecent(history.observedByShop[shop.id], latestHistoryDate, 30),
      observed90: observedRecent(history.observedByShop[shop.id], latestHistoryDate, 90),
      priceObservations: trustStats.priceObservations,
      outliers: trustStats.outliers,
      mismatchSuspicions,
      quarantinedPairs: trustStats.quarantinedPairs,
      reliability,
    };
  }
  const catalog = { ...readJson(catalogPath, {}).shops, ...Object.fromEntries(results.map((result) => [result.shop.id, result.matched])) };
  const unmatched = { ...readJson(unmatchedPath, {}).shops, ...Object.fromEntries(results.map((result) => [result.shop.id, result.unmatched])) };
  for (const result of results) if (!result.savedReplay && (result.fullListing === true || result.coverageComplete === true)) {
    shopMeta[result.shop.id].fullListingConfirmedAt = shopMeta[result.shop.id].lastSuccess;
    history.identityIncompleteByShop ||= {};
    const dates = new Set(history.identityIncompleteByShop[result.shop.id] || []);
    if (result.unmatched.length) dates.add(today); else dates.delete(today);
    history.identityIncompleteByShop[result.shop.id] = [...dates].sort();
  }
  fs.writeFileSync(historyPath, JSON.stringify(history), "utf8");
  fs.writeFileSync(catalogPath, JSON.stringify({ updatedAt: today, shops: catalog }), "utf8");
  fs.writeFileSync(unmatchedPath, JSON.stringify({ updatedAt: today, shops: unmatched }), "utf8");
  fs.writeFileSync(itemMatchesPath, JSON.stringify(itemMatches), "utf8");
  fs.writeFileSync(imageMatchesPath, JSON.stringify(imageMatches), "utf8");
  fs.writeFileSync(quarantinePath, JSON.stringify({ updatedAt: today, pairs: quarantine }), "utf8");
  const summary = { updatedAt: today, dates: history.dates, shops: shopMeta, cards: summaryCards };
  updatePausedHistory(summary, history, pausedShops, today);
  fs.writeFileSync(SUMMARY_PATH, JSON.stringify(summary), "utf8");
  return outcome;
}

function pageEvidence(fetched,capture) {
  const pages = fetched?.pages ?? capture.pagesReceived;
  const pageCounts = fetched?.pageCounts ?? capture.pageCounts ?? (pages === 1 && fetched ? [fetched.items.length] : null);
  return {pages,pageCounts,lastPageSeen:fetched?.lastPageSeen ?? (pages === 1 && fetched ? true : null),
    httpStatuses:capture.httpStatuses};
}

if (require.main === module) main({rebuildSaved:process.argv.includes('--rebuild-saved')}).then(shopBuyback=>{
  if (shopBuyback.newFailures.length) {
    console.error(shopBuyback.newFailures.map(f=>f.source+' '+f.reason).join('; '));
    process.exitCode = 1;
  }
  console.log(JSON.stringify({shopBuyback}));
}).catch((error) => {
  console.log(JSON.stringify({shopBuyback:{completionStatus:'partial-with-failure',acquiredCount:0,
    acquiredStores:[],heldStores:[],newFailures:[{source:'shopBuyback',reason:String(error.message)}],recheck:[]}}));
  if (fs.existsSync(SUMMARY_PATH)) {
    console.warn(`shop buyback refresh skipped; existing data was preserved: ${error.message || error}`);
    process.exitCode = 1;
    return;
  }
  console.error(error);
  process.exitCode = 1;
});
function adapterRefreshDue(shop,review,now=Date.now(),config={}){
  if (shop.slotsJst) return bankSlots.due(review,now);
  if (shop.due) return shop.due(review, now);
  if (shop.dailyOnly) return require('./daily_shop_access').due(review?.lastAttempt, now);
  if(!shop.adapterVersion||shop.adapterVersion!==review?.adapterVersion)return true;
  const success=Date.parse(review.lastSuccess),attempt=Date.parse(review.lastAttempt);
  if(success>now||attempt>now)return false;
  if(Number.isFinite(attempt)&&now-attempt<2*3600000)return false;
  return !Number.isFinite(success)||require('./proactive_refresh').eligibleDeadline(success+6*3600000,true,now,config);
}
function sourceErrorState(result, failure, previous = {}, permission = {}) {
  const acquisitionNote = permission.reason || null;
  if (result) return {error: result.coverageWarning || null, acquisitionNote, errorSource: result.coverageWarning ? 'coverage-warning' : null};
  if (failure?.error) return {error: failure.error, acquisitionNote, errorSource: 'acquisition-failure'};
  // Exact metadata repair only. Never clear access/format/count-drop review holds
  // or a different saved failure, and never manufacture a new observation.
  if (permission.status === 'public-page' && !previous.reviewStatus && previous.error === acquisitionNote && acquisitionNote)
    return {error: null, acquisitionNote, errorSource: null, metadataCorrection: {previousError: previous.error, reason: 'Public-page policy description was copied into the error field; no acquisition or hold was cleared'}};
  return {error: previous.error || (permission.status !== 'public-page' ? acquisitionNote : null), acquisitionNote, errorSource: previous.error ? 'saved-failure' : permission.status !== 'public-page' && acquisitionNote ? 'access-policy' : null};
}
module.exports = { main, SHOPS, buildMatcher, fetchText, PAGE_WAIT_MS, savedMatchConfidence, freshUsablePrice, parseTorecaBankItems, validateListingCount, preserveFailedResponses,adapterRefreshDue,sourceErrorState,updatePausedHistory };
