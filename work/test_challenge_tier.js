const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const challenge = require('../challenge-tier-model');
const decision = require('../decision-model');
const config = require('../data/challenge-tier-config.json');
const { build, jstDate } = require('./build_daily_digest');
const { priceOnDate, summarize } = require('./digest_challenge_history');

for (const [ratio, minimum] of [[1.99, 0], [2, 2], [2.99, 2], [3, 3], [4.99, 3], [5, 5], [9.99, 5], [10, 10], [70, 10]]) {
  assert.equal(challenge.ratioBand(config, ratio * 100, 100).min, minimum);
}
assert.equal(challenge.ratioBand(config, 100, 0), null);
assert.deepEqual(config.bands.map(b => [b.lowPct, b.medianPct]), [[-19.5, -8.2], [-21.4, -11.5], [-23.9, -13.3], [-28.6, -17.4], [-34.4, -14.2]]);
assert.deepEqual(challenge.budget(config, 5000000), {total: 500000, perCard: 150000});

const basis = {buy: 10000, psa10: 40000, fee: 5000, saleFeeRate: 10, saleExtraCost: 450,
  hitRate: 0.83, lowerGradePrice: 9000, days: 91, exit: 'marketplace'};
const input = {eligible: true, verdict: '価格次第', trades30: 1, listings: 0, raw: 10000, basis};
const row = challenge.qualify(config, input);
for (const [price, actual] of [[30440, row.low], [34680, row.median]]) {
  const expected = decision.expectedEconomics({...basis, purchasePrice: basis.buy, forecastPrice: price,
    assumptions: {hitRate: 0.83, lowerGradePrice: 9000}});
  assert.ok(Math.abs(actual.profit - expected.expectedProfit) < 1e-9);
  assert.ok(Math.abs(actual.roi - 100 * expected.expectedProfit / 15450) < 1e-9);
}
assert.notEqual(row.low.profit, challenge.economics({...basis, hitRate: 0.7}, 30440).profit);
assert.equal(challenge.qualify(config, {...input, eligible: false}), null);
assert.equal(challenge.qualify(config, {...input, verdict: 'GO'}), null);
assert.equal(challenge.qualify(config, {...input, trades30: 0, listings: 0}), null);
assert.ok(challenge.qualify(config, {...input, trades30: 0, listings: 1}));

// Eye-selected tier: the required PSA10 rate is the lowest rate passing both tests, and a card may join
// only when that rate is within eyeUpliftPts of its own rate. Strict rows keep eye=false.
assert.equal(config.eyeUpliftPts, 10);
assert.equal(row.eye, false);
assert.ok(row.required > 0 && row.required <= basis.hitRate);
const band = challenge.ratioBand(config, basis.psa10, 10000);
const passesAt = rate => {
  const x = {...basis, hitRate: rate};
  const low = challenge.economics(x, basis.psa10 * (1 + band.lowPct / 100));
  const median = challenge.economics(x, basis.psa10 * (1 + band.medianPct / 100));
  return low.profit >= 0 && median.roi >= config.minMedianRoi;
};
assert.ok(passesAt(row.required) && !passesAt(row.required - 0.001));
const need = row.required;
const near = {...input, basis: {...basis, hitRate: need - 0.05}};
const nearRow = challenge.qualify(config, near);
assert.ok(nearRow && nearRow.eye === true && Math.abs(nearRow.required - need) < 1e-9);
assert.equal(challenge.qualify(config, {...input, basis: {...basis, hitRate: need - 0.15}}), null);
assert.equal(challenge.qualify({...config, eyeUpliftPts: 0}, near), null);
assert.equal(challenge.qualify(config, {...near, verdict: 'GO'}), null);
assert.equal(challenge.requiredHitRate(config, {...basis, buy: 1e7}, band), null);
assert.equal(challenge.validConfig({...config, eyeUpliftPts: 40}), false);
assert.equal(challenge.validConfig({...config, eyeUpliftPts: undefined}), true);

const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8').split('// Browser event bindings start here;')[0];
const exclusionFixture = vm.runInNewContext(app + `
  searchProfitView = () => ({basis: 'median'});
  stockWatchFilterPrice = () => ({price: 10000, headroom: -25});
  observationSearchExclusions = () => [];
  psa9GuideExclusion = buybackAdditionalExclusion = buybackHighestExclusion = () => null;
  purchasePsa9Ratio = () => ({ratio: 100});
  referenceSearchEnabled = () => false;
  state.purchaseMode = 'normal';
  state.catalogScope = 'all';
  state.purchaseHeadroomMin = -25;
  state.actualPurchaseMin = 10000;
  ({state, singleShopMedian, singleShopLabel, reasons: ignoreCap => computeCardSearchExclusions({name: 'fixture', purchaseDecision: {verdict: '価格次第'}}, {ignoreCap})})
`, {window: {PurchaseDecisionModel: decision, ReleaseYearFilter: require('../release-year-filter'),
  CandidateVisibility: {isVisible: () => true}, ExplorationMetrics: require('../exploration-metrics')},
  document: {getElementById: () => null, querySelectorAll: () => []}, URL, URLSearchParams, clearTimeout, setTimeout});
assert.deepEqual([...exclusionFixture.reasons(false)], []);
exclusionFixture.state.purchaseHeadroomMin = -24;
assert.deepEqual([...exclusionFixture.reasons(false)], ['仕入れ余裕率条件']);
assert.ok(challenge.qualify(config, {...input, eligible: exclusionFixture.reasons(true).length === 0}));
exclusionFixture.state.actualPurchaseMin = 10001;
assert.deepEqual([...exclusionFixture.reasons(true)], ['現在買える状態A価格範囲']);
assert.equal(challenge.qualify(config, {...input, eligible: exclusionFixture.reasons(true).length === 0}), null);

// oneShopBuy=1 (owner approval 2026-12-01): one fresh shop price becomes the purchase price; the Mintore
// reference is only compared, never averaged; any other evidence gap still blocks the calculation.
{
  const {singleShopMedian: one, singleShopLabel: label, state: s} = exclusionFixture;
  const at = Date.parse('2026-12-01T00:00:00Z'), fresh = '2026-11-30T20:00:00Z';
  const evidence = {value: null, displayValue: 60000, independent: 1,
    reasons: ['新鮮な採用根拠が1元以下・過去の複数元を単一店舗で代用しない'],
    rows: [{source: '晴れる屋2状態A', origin: 'hareruya2.com', price: 60000, fresh: true}]};
  const card = {priceAggregation: {included: [{source: 'みんトレ状態A', value: 43800, updatedAt: fresh}]}};
  s.singleShopBuy = false;
  assert.equal(one(evidence, card, at), evidence, 'off by default');
  s.singleShopBuy = true;
  const r = one(evidence, card, at);
  assert.equal(JSON.stringify([r.value, r.independent, r.reasons.length]), JSON.stringify([60000, 1, 0]));
  assert.equal(JSON.stringify(r.singleShop), JSON.stringify({source: '晴れる屋2', price: 60000, mintore: 43800, gapPct: 37}));
  assert.equal(label(r.singleShop), '1店の値段・晴れる屋2（他店と未比較・みんトレより+37%）');
  assert.equal(label({...r.singleShop, gapPct: -36}), '1店の値段・晴れる屋2（他店と未比較・みんトレより36%安い）');
  assert.equal(one(evidence, {}, at).singleShop.gapPct, null, 'no Mintore price: still calculated, gap unknown');
  assert.equal(one({...evidence, reasons: [...evidence.reasons, '中央値の価格対立・仕様照合保留']}, card, at).value, null, 'disputes stay blocked');
  assert.equal(one({...evidence, independent: 2}, card, at).value, null, 'two shops: unchanged');
  assert.equal(one({...evidence, rows: [{...evidence.rows[0], fresh: false}]}, card, at).value, null, 'needs a fresh shop row');
  // 12-24: a price without stock never becomes the purchase price, with or without the stockWatch evidence.
  const listed = available => ({priceAggregation: {comparison: {excluded: [], included: [...card.priceAggregation.included,
    {source: '晴れる屋2状態A', value: 60000, updatedAt: fresh, available}]}}});
  assert.equal(one(evidence, listed(true), at).value, 60000, 'in stock: calculated');
  for (const available of [false, null, undefined]) assert.equal(one(evidence, listed(available), at), evidence, 'no stock: not calculated');
  assert.equal(one({...evidence, rows: [{...evidence.rows[0], soldOut: true}]}, card, at).value, null, 'marked sold out: not calculated');
  s.singleShopBuy = false;
}

const lowOnly = { ...config, minMedianRoi: 0, bands: [{min: 0, maxExclusive: null, lowPct: -50, medianPct: 0}] };
const simple = { ...basis, buy: 5000, fee: 5000, psa10: 20000, hitRate: 1, saleFeeRate: 0, saleExtraCost: 0 };
assert.equal(challenge.qualify(lowOnly, {...input, basis: simple}).low.profit, 0);
assert.equal(challenge.qualify(lowOnly, {...input, basis: {...simple, buy: 5001}}), null);
const thirty = {...simple, psa10: 13000};
assert.equal(challenge.qualify({...config, bands: [{min: 0, maxExclusive: null, lowPct: -20, medianPct: 0}]}, {...input, basis: thirty}).median.roi, 30);
assert.equal(challenge.qualify({...config, bands: [{min: 0, maxExclusive: null, lowPct: -20, medianPct: 0}]}, {...input, basis: {...thirty, psa10: 12999}}), null);

const storeBasis = {...basis, exit: 'both', buyback: {grossCurrent: 27000, deductionRate: 5, travelCost: 800}};
const store = challenge.economics(storeBasis, 20000);
const storeNet = 27000 * .5 * .95 - 450 - 800;
const lowerNet = 9000 * .9 - 450;
assert.equal(store.profit, Math.round(.83 * storeNet + .17 * lowerNet) - 15000);
assert.equal(store.investment, 16250);
assert.equal(challenge.economics(storeBasis, 20000, true).profit, Math.round(storeNet) - 15000);
assert.equal(challenge.economics(storeBasis, 20000, false).profit, lowerNet - 15000);
assert.equal(challenge.economics({...storeBasis, buyback: null}, 20000), null);

const snapshots = ['win', 'loss', 'even', 'missing'].map(id => ({id, identity: 'same-id', name: id, date: '2026-12-01', plan: 'priority',
  buy: simple.buy, psa10: simple.psa10, band: 2, lowProfit: 0, medianProfit: 2000, basis: simple}));
const maturity = '2027-03-02';
const observation = (price, time = '01:00', key = 'same-id') => {
  const entry = [maturity, null, price];
  entry[10] = [maturity+'T'+time+':00Z', key];
  return entry;
};
const prices = {win: [observation(20_000), observation(21_000, '02:00'), observation(150_000, '03:00', 'wrong')],
  loss: [observation(9_000)], even: [observation(10_000)], missing: [observation(11_000, '15:00')]};
assert.equal(priceOnDate(prices.win, maturity, 'same-id'), 21000);
assert.deepEqual(summarize(snapshots, prices, '2027-03-01'), {pending: 4, settled: 0, wins: 0, losses: 0, even: 0, profit: 0, missing: 0});
assert.deepEqual(summarize(snapshots, prices, maturity), {pending: 0, settled: 3, wins: 1, losses: 1, even: 1, profit: 10000, missing: 1});
assert.equal(challenge.addDays('2026-12-01', 112), '2027-03-23');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-challenge-'));
const historyFile = path.join(root, 'work/challenge-tier-history.jsonl');
const history = () => fs.readFileSync(historyFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
try {
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'work'));
  fs.writeFileSync(path.join(root, 'data/priority-search-profile-audit.json'), JSON.stringify({profiles: [{urlOnly: {id: 'formal'}}]}));
  fs.writeFileSync(path.join(root, 'work/market_stability_history.json'), JSON.stringify({cards: prices}));
  const run = (when, choices) => build(root, Date.parse(when), () => [{id: 'user-priority', challengeUrl: 'https://example.com/?challenge=1', challengeRows: choices}]).profiles[1].challenge;
  const [win, loss] = snapshots;
  assert.equal(run('2026-12-01T01:00Z', [win]).previousCount, null);
  run('2026-12-01T02:00Z', [win, loss]);
  assert.equal(history().length, 2);
  assert.equal(jstDate(Date.parse('2026-12-01T15:00Z')), '2026-12-02');
  const changed = run('2026-12-01T15:00Z', [loss]);
  assert.deepEqual([changed.previousCount, changed.gained, changed.lost], [2, [], ['win']]);
  const rerun = run('2026-12-02T01:00Z', []);
  assert.deepEqual([rerun.previousCount, rerun.gained, rerun.lost], [2, [], ['win', 'loss']]);
  assert.equal(history().length, 2);
  assert.deepEqual(run(maturity+'T02:00Z', []).answer, {pending: 0, settled: 2, wins: 1, losses: 1, even: 0, profit: 10000, missing: 0});
  run('2027-04-07T02:00Z', []);
  assert.equal(history().length, 0);
  // Eye rows publish the card's own PSA10 rate beside the required one (owner request 2026-12-01: make it stand out).
  const eyeRun = run('2027-04-08T02:00Z', [{...win, id: 'eye', eye: true, required: 0.6}, loss]);
  assert.deepEqual(eyeRun.candidates.map(({id, eye, required, nowRate}) => ({id, eye, required, nowRate})),
    [{id: 'eye', eye: true, required: 0.6, nowRate: simple.hitRate}, {id: 'loss', eye: undefined, required: undefined, nowRate: undefined}]);
  assert.ok(!('basis' in eyeRun.candidates[0]), 'the public digest row stays small: no calculation basis');
} finally {
  fs.rmSync(root, {recursive: true, force: true});
}

const purchase = {key: 'record-1', id: 'pk-1', name: 'カード', date: '2026-12-01', plan: 'priority', identity: '', basis, result: null};
assert.deepEqual(challenge.mergeRecords([], {version: 1, records: [purchase]}, '2026-12-01'), [purchase]);
assert.throws(() => challenge.mergeRecords([], {version: 1, records: [{...purchase, result: true}]}, '2027-03-01'));
const settled = challenge.mergeRecords([purchase], {version: 1, records: [{...purchase, result: false}]}, maturity);
assert.equal(settled[0].result, false);
assert.equal(challenge.mergeRecords(settled, {version: 1, records: [{...purchase, result: true}]}, maturity)[0].result, false);
console.log('PASS challenge bands, eligibility, card economics, JST daily cohorts, exact maturity price and local record import');

// 2026-12-24 owner decision: a plainly opened card search counts one fresh shop; links with conditions keep their own meaning.
{
  const check = require('node:assert/strict'), source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../app.js'), 'utf8').replace(/\r\n/g, '\n');
  {
    // 12-24: opened plainly, the search uses the digest's selling costs and flea exit together; condition links do not change.
    const part = source.match(/const PLAIN_SELLING_COSTS = [\s\S]*?\nfunction fleaFallbackSetting[\s\S]*?\n\}/)[0];
    const flea = (query, saved, choice) => new Function('url', 'saved', 'choice', part + ';if(choice!==undefined)fleaFallbackChoice=choice;return [fleaFallbackSetting(url,saved),plainSearchUrl(url),PLAIN_SELLING_COSTS]')(new URL('https://example.invalid/' + query), saved, choice);
    for (const query of ['', '?q=a', '?card=pk-1', '?card=pk-1&catalog=1']) assert.deepEqual(flea(query), [true, true, {feeRate: 10, extraCost: 450}]);
    assert.equal(flea('', {marketplaceFallback: false})[0], true, 'a value saved by a condition link is not a choice');
    assert.equal(flea('', {marketplaceFallbackChosen: false})[0], false);
    assert.equal(flea('', {marketplaceFallbackChosen: true}, false)[0], false);
    assert.deepEqual(flea('?psaPlan=value&card=pk-1', {marketplaceFallbackChosen: true}).slice(0, 2), [false, false]);
    assert.equal(flea('?psaPlan=value&fleaFallback=1')[0], true); assert.equal(flea('?fleaFallback=0')[0], false);
    assert.match(source, /url\.searchParams\.get\("sellFee"\)\) \?\? plainCosts\?\.feeRate;/);
    assert.match(source, /const plainCosts = plainSearchUrl\(filterUrl\) \? PLAIN_SELLING_COSTS : null;/);
    // The owner's plans in the digest use the same costs.
    for (const profile of [].concat(JSON.parse(fs.readFileSync('work/digest-user-profiles.json', 'utf8')).profiles || JSON.parse(fs.readFileSync('work/digest-user-profiles.json', 'utf8')))) {
      const text = JSON.stringify(profile); if (!/sellFee/.test(text)) continue;
      assert(/sellFee=10(?!\d)|"sellFee":"?10\b/.test(text) && /extraCost=450(?!\d)|"extraCost":"?450\b/.test(text));
    }
  }
  const body = source.match(/let singleShopChoice = null;\nfunction singleShopSetting[\s\S]*?\n\}/)[0];
  const setting = (query, saved, choice) => new Function('url', 'saved', 'choice', body + ';if(choice!==undefined)singleShopChoice=choice;return singleShopSetting(url,saved)')(new URL('https://example.invalid/' + query), saved, choice);
  for (const plain of ['', '?q=%E3%83%AA%E3%83%BC%E3%83%AA%E3%82%A8', '?card=pk-71719', '?card=pk-71719&catalog=all']) check.equal(setting(plain), true, 'plain: ' + plain);
  check.equal(setting('', { singleShopBuy: false }), true, 'the old default saved on the device is not a choice');
  check.equal(setting('', { singleShopBuyChosen: false }), false, "the owner's own switch is remembered");
  check.equal(setting('', { singleShopBuyChosen: false }, true), true);
  check.equal(setting('?card=pk-1&oneShopBuy=0'), false);
  for (const profile of require('../data/daily-digest.json').profiles.filter(row => row.url)) {
    const url = new URL(profile.url, 'https://example.invalid/');
    check.equal(setting(url.search, { singleShopBuyChosen: true }, true), url.searchParams.get('oneShopBuy') === '1', profile.id);
  }
  check.equal(setting('?psaPlan=value&exitPolicy=both'), false, 'a condition link without the parameter needs two shops');
}
