const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const explorationMetrics = require('../exploration-metrics');
const {load, specifiedUrl} = require('./audit_search_profit_consistency');

const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const at = '2026-11-29T10:34:51.970Z';
const now = Date.parse(at);
const watchLabel = '在庫なし・今は買えない';
const state = {stockWatchReference: false, actualPurchaseMax: 16000};
const actual = {price: null, cap: 20000, headroom: null, referenceOnly: true};
const shopQuote = (host, value, updatedAt = at) => ({url: `https://${host}/test`, value, updatedAt});
const first = shopQuote('cardrush-pokemon.jp', 12000);
const second = shopQuote('hareruya2.com', 18000);
const card = {priceAggregation: {value: 15000, included: [first, second]}};
const available = {
  ...card, currentStoreOffer: {available: true, fresh: true, value: 13000, updatedAt: at, inventoryAt: at},
};
const availableComparison = {...actual, price: 13000, headroom: explorationMetrics.percent(actual.cap, 13000)};

const helpers = app.slice(app.indexOf('function candidateStockPolicy('), app.indexOf('function computeCardSearchExclusions('));
const stockNote = app.match(/const stockNote = ([^\r\n]+);/);
const stockNoteMarkup = app.match(/(\$\{stockNote \? `<p class="look-stock-note">[^\r\n]+)/);
assert(stockNote && stockNoteMarkup, 'stock watch appears in the shared card body outside the folded details');
const {filterPrice, renderBadge} = vm.runInNewContext(
  helpers + '\n({filterPrice: stockWatchFilterPrice, renderBadge: (card, soldBasis = null) => { const stockNote = '
    + stockNote[1] + '; return `' + stockNoteMarkup[1] + '`; }})',
  {state, explorationMetrics, escapeHtml: String, Date: {now: () => now}, purchaseExploration: row => row === available ? availableComparison : actual},
);
assert.equal(filterPrice(card), actual);
assert.equal(renderBadge(card), '');
state.stockWatchReference = true;
const reference = filterPrice(card);
assert.equal(reference.price, 15000);
assert.equal(reference.cap, actual.cap);
assert.equal(reference.headroom, explorationMetrics.percent(actual.cap, 15000));
assert.equal(renderBadge(card), `<p class="look-stock-note">${watchLabel}</p>`);
assert.equal(renderBadge(card, {onlineUnavailable: true}), '<p class="look-stock-note">通販在庫なし・店頭で確認</p>');
assert.equal(filterPrice(available), availableComparison);
assert.equal(renderBadge(available), '');
for (const included of [
  [first],
  [first, shopQuote('cardrush-pokemon.jp', 18000)],
  [first, shopQuote('hareruya2.com', 18000, '2026-11-26T10:34:51.970Z')],
]) {
  const insufficient = {priceAggregation: {value: 15000, included}};
  assert.equal(filterPrice(insufficient), actual);
  assert.equal(renderBadge(insufficient), '');
}
state.actualPurchaseMax = null;
assert.equal(renderBadge(card), '', 'no badge without a purchase price or headroom filter');

const url = new URL(specifiedUrl);
url.searchParams.set('purchaseMax', '16000');
const off = load(app, at, {url: url.href});
assert.equal(off.state.stockWatchReference, false);
const offUrl = off.buildShareUrl();
assert.equal(offUrl.searchParams.has('stockWatch'), false);
url.searchParams.set('stockWatch', '1');
const on = load(app, at, {url: url.href});
assert.equal(on.state.stockWatchReference, true);
const shared = on.buildShareUrl();
assert.equal(shared.searchParams.get('stockWatch'), '1');
assert.equal(load(app, at, {url: shared.href}).state.stockWatchReference, true);
shared.searchParams.delete('stockWatch');
assert.equal(shared.href, offUrl.href);
on.state.stockWatchReference = false;
assert.equal(on.buildShareUrl().searchParams.has('stockWatch'), false);
on.state.stockWatchReference = true;

const before = off.prepareCalculatedCards(off.state.cards.slice(0, 40));
const after = on.prepareCalculatedCards(on.state.cards.slice(0, 40));
const decisions = rows => JSON.stringify(rows.map(row => [row.id, row.buyLimits, row.purchaseDecision]));
assert.equal(decisions(before), decisions(after), 'purchase limits and decisions are independent of stock watch');
const sample = {...before[0], currentStoreOffer: null, priceAggregation: card.priceAggregation};
const missingPurchase = api => api.cardSearchExclusions(sample).some(reason => reason.startsWith('購入価格条件・'));
assert(missingPurchase(off), 'without stock watch a missing purchase price is excluded');
assert(!missingPurchase(on), 'stock watch supplies a price for the purchase range check');

console.log('PASS stock watch: default off, independent fresh prices, real offer priority, badge, unchanged decisions and share URL round trip');
