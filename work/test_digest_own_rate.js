const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const decision = require('../decision-model');
const currentMarket = require('../current-market-model');
const { efficiency } = require('../exploration-metrics');
const { ownRateEconomics } = require('./build_daily_digest');
const { missNetAt } = require('./digest_user_profiles');

const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
const script = page.match(/<script>([\s\S]*)<\/script>/)[1].replace(/\}\)\(\);\s*$/, `
  globalThis.calc = { allocation, averageProfit, monthly, needFor, profitAtRate };
})();`);
const now = Date.parse('2026-12-14T02:00:00Z');
const card = {
  psa10: 30000, overallAssessment: {score: 75}, official: {rate: 56},
  psa9Audit: {estimated: false, value: 29000, updatedAt: '2026-12-13T12:00:00Z'},
};
const marketUpdatedAt = '2026-12-13T12:00:00Z';
const stock = value => ({shopId: String(value), valid: true, fulfilment: 'store', buybackPrice: value});
const fee = 5375, saleFeeRate = 10, saleExtraCost = 450, lockDays = 147, buy = 10000;

function scenario(exitPolicy, rows, marketplaceFallback = false) {
  const state = {efficiencyScenario: 'current', exitPolicy, fee, saleFeeRate, saleExtraCost};
  const official = decision.gradeAssumptions({psa9Price: card.psa9Audit.value, officialRate: 56, forecastPrice: card.psa10});
  function siteAt(hitRate) {
    const assumptions = {...official, hitRate};
    const buybackExit = decision.conservativeBuybackExit({assumptions, rows, currentPsa10Price: card.psa10,
      buybackStoreMode: 'all', deductionRate: 5, storeTravelCost: 55, saleFeeRate, saleExtraCost, fee, lockDays});
    const view = currentMarket.evaluateReference({card, assumptions, now, marketUpdatedAt, exitPolicy,
      fee, feeRate: saleFeeRate, extraCost: saleExtraCost, lockDays, buybackExit, marketplaceFallback}, decision);
    assert.ok(view.eligible, view.reasons.join('／'));
    const result = efficiency({expectedSale: view.rawCap + fee}, buy, fee, saleExtraCost, lockDays, 7, 3);
    return {view, buybackExit, efficiency: {...result, purchasePrice: buy}};
  }
  const base = siteAt(official.hitRate);
  const calculated = {...card, buyLimits: {clean: {buybackExit: base.buybackExit}}};
  const data = ownRateEconomics({state, currentMarketView: () => base.view}, calculated, base.efficiency);
  assert.equal(data.hitRate, 0.56);
  assert.equal(data.lowerGradeNet, 24000 * 0.9 - 450, 'PSA9 is capped at 80% of PSA10');
  // 12-28: the guide shows the profit at lower PSA10 rates from the published miss proceeds. It must equal the site's own result.
  const miss = missNetAt({state, currentMarketView: () => base.view}, calculated, base.efficiency), e = base.efficiency;
  const hit = (e.investment + e.profit - (1 - official.hitRate) * miss) / official.hitRate;
  for (const rate of [0.5, 0.3, 0.1]) {
    const shown = rate * hit + (1 - rate) * miss - e.investment, site = siteAt(rate).efficiency.profit;
    assert.ok(Math.abs(shown - site) <= 2, `${exitPolicy} ${rate}: ${shown} / ${site}`);
  }
  return {data, siteAt, profit: Math.round(base.efficiency.profit)};
}

// The model rounds and compares the buyback exit after weighting by grade.
const market = scenario('marketplace', []);
const both = scenario('both', [stock(25631), stock(25634)]);
const store = scenario('buyback', [stock(25631), stock(25634)]);
const fallback = scenario('both', [], true);
const fixtures = [[market, both], [store, fallback]];
const profiles = fixtures.map((entries, i) => ({
  id: i ? 'user-value' : 'user-priority', name: i ? 'マイ条件・バリュー' : 'マイ条件・プライオリティ',
  plan: {lockDays: i ? 147 : 91, fee}, count: entries.length,
  candidates: entries.map(({data, profit}, j) => ({id: `${i}-${j}`, name: `候補 ${i}-${j}`, buy: 15000, profit,
    cap: 17000, verdict: '要確認', ownRateEconomics: data})),
}));
const digest = {generatedAt: new Date(now).toISOString(), profiles};
const key = 'pokeka-digest-own-psa10-rate';

async function openPage(storage = new Map(), data = digest, PokekaSync) {
  const requests = [], elements = {list: {innerHTML: ''}, meta: {}, 'offline-banner': {}};
  const details = [{open: false}, {open: false}];
  const input = {addEventListener(event, callback) { assert.equal(event, 'change'); this.change = callback; }};
  const capacity = {querySelectorAll: () => details};
  Object.defineProperty(capacity, 'outerHTML', {set(html) { this.html = html; details.forEach(detail => {detail.open = false;}); }});
  elements['own-rate'] = input;
  elements.capacity = capacity;
  const context = {URL, PokekaSync, document: {getElementById: id => elements[id], querySelectorAll: () => []},
    localStorage: {getItem: key => storage.get(key) ?? (key === 'pokeka-digest-funds' ? '4500000' : null), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)},
    fetch: async (...request) => {requests.push(request); return {ok: true, json: async () => data};}};
  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  const initial = elements.list.innerHTML.match(/<section class="capacity"[\s\S]*?<\/section>/)[0];
  const change = value => {input.value = value; input.change(); return capacity.html;};
  return {calc: context.calc, initial, change, requests, details, capacity};
}

(async () => {
  const storage = new Map();
  const {calc, initial, change, requests, details} = await openPage(storage);
  assert.match(initial, /<summary>条件を変える<\/summary>[\s\S]*自分の PSA10 率（%）/);
  assert.match(initial, /id="own-rate"[^>]*value=""/);
  assert.match(initial, /見込みだけに使う。買う判断は公式の率のまま/);
  assert.doesNotMatch(initial, /自分の率 .*%で計算/);
  assert.equal(initial.match(/id="own-rate"/g).length, 1);
  const blank = calc.allocation(profiles, 4500000, 2);
  assert.equal(blank.profitP.value, (market.profit + both.profit) / 2);
  assert.equal(blank.profitV.value, (store.profit + fallback.profit) / 2);
  for (const rate of [0, 56, 70, 80, 81.25, 100]) {
    for (const entry of [market, both, store, fallback]) {
      assert.ok(Math.abs(calc.profitAtRate(entry.data, rate) - entry.siteAt(rate / 100).efficiency.profit) < 1e-9, `PSA10 rate ${rate}%`);
    }
  }
  const custom = calc.allocation(profiles, 4500000, 2, 80);
  assert.equal(custom.profitP.value, (market.siteAt(.8).efficiency.profit + both.siteAt(.8).efficiency.profit) / 2);
  assert.notEqual(calc.monthly(custom, custom.mix.p, custom.mix.v), calc.monthly(blank, blank.mix.p, blank.mix.v));
  assert.notEqual(calc.needFor(custom, 500000, 2).funds, calc.needFor(blank, 500000, 2).funds);

  const originalDigest = JSON.stringify(digest);
  details[0].open = true;
  assert.match(change('80'), /自分の率 80%で計算/);
  assert.equal(details[0].open, true);
  assert.deepEqual([...storage], [[key, '80']]);
  const reopened = await openPage(storage);
  assert.match(reopened.initial, /id="own-rate"[^>]*value="80"/);
  assert.match(reopened.initial, /自分の率 80%で計算/);
  assert.match(change('0'), /自分の率 0%で計算/);
  assert.equal(storage.get(key), '0');
  assert.doesNotMatch(change('101'), /自分の率 .*%で計算/);
  assert.equal(storage.size, 0);
  change('70');
  assert.equal(change(''), initial, 'clearing restores the original calculator output');
  assert.equal(storage.size, 0);
  assert.equal(JSON.stringify(digest), originalDigest);
  assert.equal(requests.length, 1, 'editing uses no fetch');
  assert.match(requests[0][0], /^\.\/data\/daily-digest\.json\?ts=\d+$/);

  const legacy = structuredClone(digest);
  delete legacy.profiles[0].candidates[0].ownRateEconomics;
  const legacyPage = await openPage(new Map([[key, '80']]), legacy);
  assert.match(legacyPage.initial, /算出できない見込みは日報の更新後に表示/);
  assert.equal(legacyPage.calc.allocation(legacy.profiles, 4500000, 2, 80).profitP.value, null);
  let applyRemote;
  const writes = [];
  const connected = await openPage(storage, digest, {
    start: fn => { applyRemote = fn; },
    changed: key => writes.push(key),
  });
  connected.details[0].open = true;
  storage.set(key, '81.25');
  storage.set('pokeka-digest-funds', '6300000');
  applyRemote(new Set([key, 'pokeka-digest-funds']));
  assert.match(connected.capacity.html, /id="funds"[^>]*value="6300000"/);
  assert.match(connected.capacity.html, /自分の率 81\.25%で計算/);
  assert.equal(connected.details[0].open, true);
  assert.deepEqual(writes, [], 'redrawing on a pull does not publish an edit');
  connected.change('75');
  assert.deepEqual(writes, [key]);
  console.log('PASS digest own-rate calculations, offline storage and synchronized calculator refresh');
})().catch(error => { console.error(error); process.exitCode = 1; });
