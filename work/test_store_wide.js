'use strict';
// 店頭向け (2026-12-07): widen the search, not the purchase price. A card within operational cap +20% that fails
// only price-dependent conditions is checked again at the operational cap with the same thresholds.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
assert.match(app, /return storeWideExclusions\(card,reasons,mode\);/, 'the recheck sits in the search wrapper, outside the protected filter');
const start = app.indexOf('const STORE_WIDE_PRICE_REASONS'), end = app.indexOf('\nconst verifiedListingFields');
assert(start > 0 && end > start);

function run({ near = true, cap = 10000, buy = 11500, profit = 3000, investment = 21000, days = 157, rate = 1, state = {} } = {}) {
  const ctx = vm.createContext({
    state: { storeNearCap: true, purchaseMode: 'combined', minRoi: null, minExpectedRoiFilter: 20, minExpectedProfitFilter: 4500,
      minStressExpectedRoiFilter: null, minStressExpectedProfitFilter: null, efficiencyMin: 50, actualPurchaseMin: 0, actualPurchaseMax: 30000,
      purchaseHeadroomMin: null, purchaseHeadroomMax: null, purchaseBelowCurrentCap: false, psa9RatioMin: 60, psa9RatioMax: 120, fee: 5375, ...state },
    storeNearCapView: () => ({ near, cap }),
    searchProfitView: () => ({ purchasePrice: buy, purchaseKind: 'median', psa10Profit: profit, economics: { expectedProfit: profit, investment } }),
    cardEfficiency: () => ({ purchasePrice: buy, profit, investment, days, annual: profit / investment * 100 * 365 / days }),
    specifiedFilterEnabled: () => true, efficiencySearchValue: e => e.annual, psa9RatioOptions: () => ({}),
    explorationMetrics: { inRange: (v, a, b) => v != null && (a == null || v >= a) && (b == null || v <= b), percent: (a, b) => (a / b - 1) * 100 },
    stockWatchFilterPrice: () => ({ cap: 20000 }),
    purchaseRatioModel: { matches: r => r.ratio >= 60 && r.ratio <= 120 },
    purchasePsa9Ratio: (card, price) => ({ ratio: 9000 / price * 100 * rate }),
  });
  vm.runInContext(app.slice(start, end) + ';this.wide0=storeWideExclusions;this.rescued=storeWideRescued;', ctx);
  ctx.wide = (...args) => [...ctx.wide0(...args)]; // arrays from the vm realm compared as plain arrays
  const card = {};
  const out = ctx.wide(card, ['利益条件'], 'combined');
  return { out, rescued: ctx.rescued.has(card), ctx, card };
}
// Buying 1,500 cheaper: profit 3,000 -> 4,500 and investment 21,000 -> 19,500 (ROI 23%, annual 53.7%): all pass.
const ok = run();
assert.deepEqual(ok.out, [], 'passes every price condition at the cap');
assert.equal(ok.rescued, true, 'marked so the card says it is only inside the conditions at the cap');
// Same card, but the expected profit at the cap is still short: stays out.
assert.deepEqual(run({ profit: 2900 }).out, ['利益条件'], 'a profit still short at the cap keeps the card out');
// Not within +20%: unchanged.
assert.deepEqual(run({ near: false }).out, ['利益条件']);
// Any non-price reason keeps the card out.
assert.deepEqual(run().ctx.wide({}, ['利益条件', 'プリセット条件'], 'combined'), ['利益条件', 'プリセット条件']);
// Switch off: unchanged.
assert.deepEqual(run({ state: { storeNearCap: false } }).out, ['利益条件']);
// PSA9 ratio is checked at the cap too (a cheaper buy can push it over the maximum).
assert.deepEqual(run({ rate: 1.5 }).out, ['利益条件'], 'PSA9 ratio over the maximum at the cap keeps the card out');
// The purchase price range is checked at the cap.
assert.deepEqual(run({ state: { actualPurchaseMax: 9000 } }).out, ['利益条件'], 'a cap above the purchase price range keeps the card out');
// Current-market mode is not widened.
assert.deepEqual(run().ctx.wide({}, ['利益条件'], 'current-market'), ['利益条件']);
console.log('PASS store wide: price-only failures rechecked at the operational cap with the same thresholds; non-price reasons, PSA9 ratio and price range still apply');
