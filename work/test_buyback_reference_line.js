'use strict';
// カード検索の「参考のライン」：PSA10 の値段がないカードだけ、買取店の値段で試算する。計算・候補・設定は変えない（利用者 12-28）
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), { test } = require('node:test');
const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8').replace(/\r\n/g, '\n');
const code = app.slice(app.indexOf('const BUYBACK_REFERENCE_PLANS'), app.indexOf('function lineAnnualText('));
const plans = [{ id: 'priority', name: 'プライオリティ', declaredValueMax: 250000, total: 12000, lock: 70 }, { id: 'value', name: 'バリュー', declaredValueMax: 80000, total: 5000, lock: 112 }];
const quote = (shopId, price, extra = {}) => ({ shopId, shopName: shopId + '（郵送窓口）', price, ...extra });

function run(rows, { card = {}, withdrawn = [], broken = false, line, sold } = {}) {
  const raw = { id: 'a', price: 1000, snkPsa10Price: null }, seen = [];
  const state = { cards: [raw], buybackShops: Object.fromEntries(withdrawn.map(id => [id, { withdrawn: true }])), psaPlan: 'bulk', fee: 1, lockDays: 2,
    exitPolicy: 'buyback', buybackDeductionRate: 3, buybackStoreMode: 'selected', psa10StandIn: sold ? { a: sold } : null };
  const before = JSON.stringify(state);
  const calc = given => { if (broken) throw Error('broken'); seen.push({ ...given, state: { ...state } }); return given; };
  const threeLineLimits = given => ({ stress: line ? line(given, state) : given.snkPsa10Price / 2 - state.fee });
  const api = new Function('state', 'calc', 'threeLineLimits', 'availablePsaPlans', 'psaPlanCosts', 'psaPlanLockDays', 'buybackCardMatched', 'marketModel', 'fmt', 'escapeHtml',
    'let efficiencyRenderPass = "pass";' + code + ';return { buybackReference, buybackReferenceNote, pass: () => efficiencyRenderPass };')(
    state, calc, threeLineLimits, () => plans, plan => ({ total: plan.total }), plan => plan.lock, (_, row) => !row.mismatch,
    { buybackListingWithdrawn: meta => Boolean(meta?.withdrawn) }, new Intl.NumberFormat('ja-JP'), String);
  const given = { id: 'a', psa10: 0, buybackAnalysis: { rows: [], referenceRows: rows }, ...card };
  const call = name => { try { return api[name](given); } finally { assert.equal(JSON.stringify(state), before, 'settings and the card list are restored'); assert.equal(api.pass(), 'pass'); } };
  return { result: call('buybackReference'), note: call('buybackReferenceNote'), seen };
}

test('the highest fresh quote is tried with both plans and the digest exit settings', () => {
  const { result, note, seen } = run([quote('福', 47000), quote('ア', 48600)]);
  assert.deepEqual(result, { price: 48600, quotes: [{ shopId: 'ア', price: 48600 }, { shopId: '福', price: 47000 }], quote: 48600, shop: 'ア',
    plans: [{ id: 'priority', label: 'プライオリティ', line: 12300 }, { id: 'value', label: 'バリュー', line: 19300 }] });
  assert.match(note, /参考のライン：プライオリティ ¥12,300／バリュー ¥19,300</);
  assert.match(note, /買取店の値段 ¥48,600（ア）をPSA10の値段として計算。候補には入れていない。出たばかりのカードは値下がりが速く、/);
  assert.deepEqual(seen.slice(0, 2).map(x => [x.price, x.snkPsa10Price, x.state.psaPlan, x.state.lockDays, x.state.exitPolicy, x.state.buybackDeductionRate, x.state.buybackStoreMode]),
    [[1000, 48600, 'priority', 70, 'both', 5, 'all'], [1000, 48600, 'value', 112, 'both', 5, 'all']]);
});

test('a card with a PSA10 price, or without a usable quote, shows nothing', () => {
  assert.equal(run([quote('福', 47000)], { card: { psa10: 50000 } }).note, '');
  assert.equal(run([quote('福', 47000)], { card: { identityReviewRequired: true } }).note, '');
  assert.equal(run([]).note, '');
  const unusable = [quote('古', 60000, { stale: true }), quote('終', null, { listingActive: false }), quote('停', 60000, { listingActive: false }),
    quote('違', 60000, { mismatch: true }), quote('隔', 60000, { quarantined: true }), quote('催', 60000, { campaign: true }), quote('消', 60000)];
  assert.equal(run(unusable, { withdrawn: ['消'] }).note, '');
  assert.equal(run([...unusable, quote('福', 47000)], { withdrawn: ['消'] }).result.price, 47000);
});

test('a recent flea-market sale is used as well, and the lower of the two counts', () => {
  const day = ago => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10), today = day(0), label = Number(today.slice(5, 7)) + '/' + Number(today.slice(8));
  const lower = run([quote('ア', 47500)], { sold: [42000, today] });
  assert.equal(lower.result.price, 42000);
  assert.ok(lower.note.includes('フリマの売値 ¥42,000（ポケチャ・' + label + '）と買取店の値段 ¥47,500（ア）の低いほうをPSA10の値段として計算。候補には入れていない'));
  assert.equal(run([quote('ア', 40000)], { sold: [42000, today] }).result.price, 40000);
  const alone = run([], { sold: [42000, day(3)] });
  assert.deepEqual([alone.result.price, alone.result.shop, alone.result.plans[0].line], [42000, undefined, 9000]);
  assert.match(alone.note, /<br>フリマの売値 ¥42,000（ポケチャ・[0-9/]+）をPSA10の値段として計算/);
  assert.equal(run([], { sold: [42000, day(20)] }).note, '', 'an old sale is not used');
  assert.equal(run([], { sold: [42000, today], card: { psa10: 50000 } }).note, '', 'a card with its own price is left alone');
});

test('a plan over its declared value, a zero line and a missing line are told apart', () => {
  assert.match(run([quote('福', 170000)]).note, /プライオリティ ¥73,000／バリュー 対象外（PSA10が8万円超）</);
  assert.match(run([quote('福', 9000)], { line: () => 0 }).note, /プライオリティ 赤字にならない買値なし／バリュー 赤字にならない買値なし/);
  assert.equal(run([quote('福', 9000)], { line: () => undefined }).note, '', 'no line can be worked out');
});

test('settings come back even when the trial fails', () => { assert.throws(() => run([quote('福', 47000)], { broken: true }), /broken/); });

test('the line comes with what buying at it brings in: the lower of the two exits, and the loss at PSA9', () => {
  const code = app.slice(app.indexOf('function referenceEconomics('), app.indexOf('function buybackReference('));
  const state = { fee: 5000, saleFeeRate: 10, saleExtraCost: 450, lockDays: 112, efficiencySaleDays: 7, efficiencyPayoutDays: 3 };
  const run = new Function('state', 'decisionModel', 'explorationMetrics', code + ';return referenceEconomics;')(state, require('../decision-model'), require('../exploration-metrics'));
  const card = shop => ({ psa10: 50000, buyLimits: { clean: { assumptions: { hitRate: .8, lowerGradePrice: 20000 }, ...(shop && { buybackExit: { usable: true, scenarios: { current: { expectedSale: shop, travelCost: 0 } } } }) } } });
  const flea = .8 * (50000 * .9 - 450) + .2 * (20000 * .9 - 450), alone = run(card(), 20000);
  assert.ok(Math.abs(alone.profit - (flea - 25000)) < 1 && alone.hitRate === .8 && alone.miss === 20000 * .9 - 450 - 25000);
  assert.ok(Math.abs(alone.annual - alone.profit / 25450 * 36500 / 122) < .1);
  assert.equal(run(card(30000), 20000).profit, 5000);
  assert.equal(run(card(90000), 20000).profit, alone.profit);
  assert.equal(run(card(), 0), null);
  assert.match(app, /期待利益 \$\{fmt\.format\(Math\.round\(plan\.profit \/ 100\) \* 100\)\}円・資金効率 年/);
});

test('display only: the trial is used by the card face alone', () => {
  assert.equal(app.split('buybackReference(').length - 1, 2, 'its own definition and the note');
  assert.equal(app.split('buybackReferenceNote(').length - 1, 2, 'its own definition and the card face');
  const face = app.slice(app.indexOf('function cardComparisonHtml('), app.indexOf('function compactCardName('));
  assert.match(face, /noPsa10 \? "PSA10の値段なし" : "条件内の買値なし"/);
  assert.match(face, /PSA10の値段がまだない（元のみんトレに出ていない）<\/p>\$\{buybackReferenceNote\(card\)\}/);
});
