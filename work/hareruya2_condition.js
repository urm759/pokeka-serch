// 晴れる屋2 began listing 状態A-D as choices on one product page (first seen 2026-12-07). The choice titles
// are plain "状態D", not "【状態D】", so the old reader took them all as 状態A and recorded the cheapest
// (状態D, about a fifth of the 状態A price) on 2,010 cards. Everything that reads choices goes through here.
const conditionOf = title => (String(title || '').normalize('NFKC').match(/^\s*[【〔\[]?\s*状態\s*([A-D]-?)/i) || [])[1]?.toUpperCase() || null;

// Pages with one unnamed choice keep it (the product title already proved 状態A).
function stateAVariants(product) {
  const variants = product?.variants || [];
  return variants.some(row => conditionOf(row.title)) ? variants.filter(row => conditionOf(row.title) === 'A') : variants;
}

// The quantity on the page belongs to the choice the shop selects first, i.e. the first one in stock.
function pageShowsStateA(product) {
  const first = (product?.variants || []).find(row => row.available === true);
  return !first || stateAVariants(product).includes(first);
}

// HTML of a page with several conditions: 状態A's own price and availability, or null when it cannot be isolated.
const MIXED_PAGE = /["'>]\s*状態\s*(?:[B-D]-?|A-)\s*["'<]/;
function stateAFromHtml(text) {
  if (!MIXED_PAGE.test(text)) return { mixed: false };
  const variants = [...text.matchAll(/\{"id":\d+,"title":"(状態[A-D]-?)"[^{}]*?"available":(true|false)[^{}]*?"price":(\d+)/g)]
    .map(match => ({ title: match[1], available: match[2] === 'true', price: Number(match[3]) / 100 }));
  const own = variants.filter(row => conditionOf(row.title) === 'A');
  return { mixed: true, stateA: own.length === 1 && own[0].price > 0 ? own[0] : null, showsStateA: pageShowsStateA({ variants }) };
}

// Put back prices already recorded from the wrong choice, using the saved shop responses. No request is made and
// the observation time stays that of the saved response. Does nothing once every row is right.
function repairSaved(catalog, summary, httpCache) {
  const repaired = [];
  for (const entry of catalog) {
    const saved = httpCache[entry?.detailUrl + '.js'];
    if (!saved?.body || !(entry.price > 0)) continue;
    let product; try { product = JSON.parse(saved.body); } catch { continue; }
    if (!(product.variants || []).some(row => conditionOf(row.title))) continue;
    const own = stateAVariants(product);
    if (own.length !== 1 || !(own[0].price > 0)) continue;
    const price = own[0].price / 100, wrong = entry.price;
    if (wrong === price || !product.variants.some(row => !own.includes(row) && row.price / 100 === wrong)) continue;
    if (!(Date.parse(entry.observedAt) >= Date.parse(saved.checkedAt) - 60000)) continue;
    const state = own[0].available === true ? { available: true } : { available: false, stock: 0 };
    Object.assign(entry, { price }, state);
    const row = summary.cards?.[entry.cardId];
    if (row?.hareruya2Price === wrong) Object.assign(row, { hareruya2Price: price }, state);
    repaired.push({ id: entry.cardId, from: wrong, to: price });
  }
  return repaired;
}

// /products/*.js gives prices in hundredths of a yen, /products.json gives yen. The card search used the first as
// yen, so cards linked by search kept a price 100 times too high until their page was read directly.
const inYen = product => ({ ...product, variants: (product?.variants || []).map(row => ({ ...row, price: Number(row.price) / 100 })) });

// Rows still holding such a price: linked by search, never read directly since. The right price is not known
// (状態D may have been picked as well), so the price is emptied and the normal refresh fills it.
function clearSearchPrices(catalog, summary, searchAttempts) {
  const cleared = [];
  for (const entry of catalog) {
    const attempt = searchAttempts?.[entry?.cardId];
    if (!attempt?.found || entry.priceUnit === 'yen' || !(entry.price > 0) || entry.stock !== null || entry.identityVerifiedAt) continue;
    if (!(Math.abs(Date.parse(entry.observedAt) - Date.parse(attempt.checkedAt)) < 30 * 60000)) continue;
    const row = summary.cards?.[entry.cardId];
    if (row?.hareruya2Price === entry.price) row.hareruya2Price = null;
    cleared.push({ id: entry.cardId, from: entry.price });
    entry.price = null;
  }
  return cleared;
}
module.exports = { inYen, clearSearchPrices, conditionOf, stateAVariants, pageShowsStateA, stateAFromHtml, repairSaved };
