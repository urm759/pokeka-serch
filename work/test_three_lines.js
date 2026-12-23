'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
// Baseline from 1391b67b, the branch's origin/main starting point.
const protectedHashes = {
  computeCardSearchExclusions: '022c317dbbb117cf4a49aeca70d7730a369a502e8aeb1902723c5b0604713d75',
  buildShareUrl: 'b0da043cee0d750363877469a00996b840864c35c6e01db0a8a376c983a11908',
  calc: '82ae0e8cfce3bff92d0f5afea2fdaad1bd8607deb49b85e83e7357b21f9feddc',
  computeSearchProfitView: 'ddbb0b6d4a221c165d6b22e98a722e13d28053fceecb3270cab9e5faea5d5bab',
  prepareCalculatedCards: '42753a0a40dd7dab29cbcf19e283752e0d958471f35a3c15942fc7ad42b55572',
  buildBuyLimits: '42afeb1305afed426731f0c1873aad766502cfec21d0fbe0f5e00f556dac84bb',
  // The floor model gates GO on observed evidence for lock + sellDays instead of fixed 91-day equality.
  finalizeCardDecision: '5e37ae8bb6914c1cbf74ff009aee0317e54343aacac75d8103323264918e23f0',
};
function sourceOf(name) {
  const start = app.indexOf('function ' + name + '(');
  const end = app.indexOf('\nfunction ', start + 1);
  assert(start >= 0 && end > start, name);
  return app.slice(start, end);
}
for (const [name, hash] of Object.entries(protectedHashes)) {
  let source = sourceOf(name);
  if (name === 'calc') {
    // Only the purchase input changed on 12-20. Keep the reviewed hash for the full original body.
    const input = 'decisionModel.storeOffers(priceEntries.concat(purchaseOnlyOffers(card)), priceAggregation)';
    assert.equal(source.split(input).length, 2);
    source = source.replace(input, 'decisionModel.storeOffers(priceEntries, priceAggregation)');
  }
  if (name === 'buildShareUrl') {
    // The PSA defaults follow the plan JSON. Keep the remaining share behavior hash-pinned.
    source = source.replace(`  if (state.lockDays != null && (url.searchParams.has("lock") || state.lockDays !== psaPlanLockDays(selectedPsaPlan()))) {
    url.searchParams.set("lock", String(state.lockDays));
  } else url.searchParams.delete("lock");`, '  url.searchParams.set("lock", String(state.lockDays));')
      .replace(`  if (els.gradingReserveInput.value !== "") url.searchParams.set("reserve", String(state.gradingReserve));
  else url.searchParams.delete("reserve");`, '  url.searchParams.set("reserve", String(state.gradingReserve));');
  }
  assert.equal(createHash('sha256').update(source).digest('hex'), hash, name);
}

const capital = {};
const rates = [];
let caps = [];
const context = vm.createContext({
  state: { purchaseMode: 'low-risk', maxCapitalShare: 120000 },
  buildBuyLimitScenario(card, condition, rate) {
    assert.equal(card.buyLimits.capital, capital);
    assert.equal(condition, 'clean');
    rates.push(rate);
    return { economicMaxPrice: 35000, stressBreakEvenMaxPrice: 45000, ultraLowRiskMaxPrice: 32000 };
  },
  decisionModel: {
    purchaseCaps(input) {
      assert.equal(input.capital, capital);
      assert.equal(input.economicMaxPrice, 35000);
      assert.equal(input.stressBreakEvenMaxPrice, 45000);
      assert.equal(input.ultraLowRiskMaxPrice, 32000);
      assert.equal(input.lowRiskMode, true);
      assert.equal(input.maxCapitalShare, 120000);
      return { finalMaxPrice: caps.shift() };
    },
  },
});
vm.runInContext(sourceOf('floorToStep') + '\n' + app.slice(app.indexOf('const ONLINE_MISS_FACTOR'), app.indexOf('function cardPriceRow')) +
  '\nglobalThis.evaluate = threeLineLimits; globalThis.factor = ONLINE_MISS_FACTOR;', context);
assert.equal(context.factor, 1.2);
assert.deepEqual(rates, [], 'loading the display helper performs no calculations');

function card(hitRate, finalMaxPrice = 30000) {
  return { buyLimits: { capital, clean: { hitRate, finalMaxPrice, stressBreakEvenMaxPrice: 42000, stressForecastPrice: 85000 } } };
}
const example = card(52.9);
caps = [37000, 33600];
const limits = context.evaluate(example);
assert.equal(limits.store, 30000);
assert.equal(limits.online, 27000, 'applies the cap ratio to the operational limit and floors to ¥500');
assert.equal(limits.onlineDisplayPrice, 27000);
assert.equal(limits.stress, 42000);
assert.equal(limits.stressPrice, 85000);
assert.equal(rates[0], 52.9);
assert.ok(Math.abs(rates[1] - 43.48) < 1e-9);
assert.strictEqual(context.evaluate(example), limits);
assert.equal(rates.length, 2, 're-rendering the same card reuses its display calculation');

const adjustedRate = rate => {
  caps = [10000, 11000];
  assert.equal(context.evaluate(card(rate)).online, 30000, 'online limit is capped at the store limit');
  return rates.at(-1);
};
const easyRate = adjustedRate(86);
const hardRate = adjustedRate(54);
assert.ok(Math.abs(easyRate - 83.2) < 1e-9);
assert.ok(Math.abs(hardRate - 44.8) < 1e-9);
assert.ok(86 - easyRate < 54 - hardRate);
assert.equal(adjustedRate(15), 1);
caps = [1000, 400];
const roundedToZero = context.evaluate(card(60, 500));
assert.equal(roundedToZero.online, 0, 'preserve the rounded value for established warning logic');
assert.equal(roundedToZero.onlineDisplayPrice, null, 'a rounded zero had no online quote in the old display');
caps = [0];
assert.equal(context.evaluate(card(60)).online, null);
assert.equal(context.evaluate(card(60, 0)).online, null);
assert.equal(context.evaluate(card(null)).online, null);
assert.equal(context.evaluate({}).online, null);

// Exercise the real efficiency calculation with a hypothetical price and no online offer.
const decision = require('../decision-model');
const explorationMetrics = require('../exploration-metrics');
const {storeSheetPlanLimits} = require('./build_daily_digest');
const input = {assumptions: {hitRate: 0.8, lowerGradePrice: 40000}, forecastPrice: 85000,
  fee: 10000, saleFeeRate: 10, saleExtraCost: 450, lockDays: 91};
const stressCap = decision.targetProfitMaxBuyPrice(input);
const stressCard = {buyLimits: {clean: {stressBreakEvenMaxPrice: stressCap}}};
const state = {efficiencyManualPrice: 37000, efficiencyScenario: 'current', exitPolicy: 'marketplace',
  fee: input.fee, saleExtraCost: input.saleExtraCost, lockDays: 91, efficiencySaleDays: 7, efficiencyPayoutDays: 3,
  sourceUpdates: {}};
const current = decision.expectedEconomics({...input, forecastPrice: 110000, purchasePrice: 0});
const efficiencyContext = vm.createContext({
  state, explorationMetrics, efficiencyRenderPass: null, efficiencyDataKey: () => '',
  efficiencyCache: new WeakMap(), observationEfficiencyCache: new WeakMap(), candidateStockPolicy: () => '',
  efficiencyFields: [['effManual', 'efficiencyManualPrice']], freshnessDeadline: () => Infinity,
  currentMarketView: () => ({eligible: true, rawCap: current.expectedSale - input.fee}),
});
const cardEfficiency = vm.runInContext(app.slice(app.indexOf('let settingsPass = null;'), app.indexOf('function searchMemoFor('))
  + sourceOf('efficiencyDataText') + sourceOf('cardEfficiency') + '\ncardEfficiency', efficiencyContext);
const api = {state, cardEfficiency, threeLineLimits: context.evaluate};
const result = storeSheetPlanLimits(api, stressCard);
assert.equal(state.efficiencyManualPrice, 37000, 'restore the configured manual price');
state.efficiencyManualPrice = stressCap;
const expected = cardEfficiency(stressCard, undefined, undefined, undefined, 'manual');
assert.ok(expected.profit > 0);
assert.equal(result.stressProfit, expected.profit);
assert.equal(result.stressRoi, expected.roi);
assert.ok(stressCap > 0);
const downside = decision.expectedEconomics({...input, purchasePrice: stressCap});
assert.ok(Math.abs(downside.expectedProfit) <= 500, `downside profit ${downside.expectedProfit}`);

// The 12-14 Cynthia Value inputs put the capped PSA9 price below the observed aggregate in the stress scenario.
const cynthiaInput = {
  currentPsa10Price: 56000, stressPsa10Price: 43533.8596, deductionRate: 5, saleFeeRate: 8, fee: 5375,
  rows: ['a','b'].map(shopId => ({shopId, buybackPrice:51000, valid:true, fulfilment:'mail'})),
  buybackStoreMode: 'all',
  assumptions: decision.gradeAssumptions({condition:'clean', officialRate:77.53895754970447, psa9Price:38500}),
};
const cynthiaExit = decision.conservativeBuybackExit(cynthiaInput);
assert.equal(cynthiaExit.scenarios.stress.lowerGradeNet, 32041);
const cynthiaStress = decision.exitPolicyCaps({
  policy:'both', buyback:cynthiaExit, marketplaceStressBreakEvenCap:32500,
}).stressBreakEvenCap;
assert.equal(context.evaluate({buyLimits:{clean:{stressBreakEvenMaxPrice:cynthiaStress}}}).stress, 31000);

console.log('PASS three lines: display cap sources, miss-rate adjustment, cap ratio, rounding, per-card cache, protected functions');
