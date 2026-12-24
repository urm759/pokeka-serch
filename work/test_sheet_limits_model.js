'use strict';
// The card search and the digest must show the same ギリギリライン. Fixtures only; no day's data.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const model = require('../sheet-limits-model');
const digest = require('./build_daily_digest');

assert.strictEqual(digest.checkedSheetLimits, model.checkedSheetLimits, 'the digest uses the shared line');
assert.strictEqual(digest.minimumAtPrice, model.minimumAtPrice);

const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8').replace(/\r\n/g, '\n');
const code = app.slice(app.indexOf('const sheetStressLines = new WeakMap();'), app.indexOf('function cardPriceRow('));
const minimums = {minExpectedProfit: 5000, minExpectedRoi: 20, minAnnualEfficiency: 40,
  minExpectedProfitFilter: 5000, minExpectedRoiFilter: 20, efficiencyMin: 30};
// Sale 60,000 yen, fee 10,000 yen: zero profit at 50,000 yen, 20% profit at 40,000 yen.
const state = {...minimums, fee: 10000, lockDays: 100, actualPurchaseMin: 20000, actualPurchaseMax: 99999, efficiencyManualPrice: null};
let searches = 0, challenge = false, guardLine = Infinity;
const context = vm.createContext({
  window: {SheetLimitsModel: model}, state, efficiencyRenderPass: new WeakMap(),
  cardEfficiency() {
    assert.equal(vm.runInContext('efficiencyRenderPass', context), null, 'one price must not reuse another price in the render pass');
    searches++;
    const cost = state.efficiencyManualPrice + state.fee, profit = 60000 - cost;
    return {profit, roi: profit / cost * 100, annual: profit / cost * 365};
  },
  purchasePsa9Ratio: () => ({ratio: 80, psa9Price: 30000}),
  purchaseExploration: () => ({cap: 45000}),
  threeLineLimits: () => ({store: 38000, online: 36000, stress: 50000}),
  dropGuardHolds: (card, buy) => !(buy > guardLine), // the plan's 下落ガード allows prices up to guardLine
  challengeMode: () => challenge, cardSearchExclusions: () => ['仕入れ余裕率条件'],
});
const line = vm.runInContext(code + 'sheetStressLine', context);
const card = {id: 'a', decisionScenarios: {adopted: 'market', market: {economics: {expectedSale: 60000}}}};

const pass = context.efficiencyRenderPass;
assert.equal(vm.runInContext('sheetLines', context)(card).online, 36000, '仕入れ上限 comes from the same search');
assert.equal(line(card), 40000, 'the line keeps 期待利益率20%, not the zero-profit 50,000 yen');
assert.strictEqual(context.efficiencyRenderPass, pass, 'the render pass is restored');
assert.equal(state.efficiencyManualPrice, null, 'the entered price is restored');
const counted = searches;
assert.equal(line(card), 40000);
assert.equal(searches, counted, 'one search per card and render');
const api = {state, ...Object.fromEntries(['cardEfficiency', 'purchasePsa9Ratio', 'purchaseExploration', 'threeLineLimits', 'dropGuardHolds'].map(k => [k, context[k]]))};
context.efficiencyRenderPass = null;
assert.equal(digest.checkedSheetLimits(api, card, digest.minimumAtPrice(api, card), false).stress, 40000, 'same number as the digest');

// A changed condition moves the line at once; no price inside the conditions gives null, not the higher line.
state.minExpectedRoi = state.minExpectedRoiFilter = 50;
assert.equal(line(card), 30000);
state.minExpectedRoi = state.minExpectedRoiFilter = 200;
assert.equal(line(card), null);
Object.assign(state, minimums);

// Owner 12-23: every shown line also keeps the 下落ガード, for regular and challenge-only cards alike.
guardLine = 35000;
const both = () => [vm.runInContext('sheetLines', context)(card), digest.checkedSheetLimits(api, card, digest.minimumAtPrice(api, card), false)];
for (const lines of both()) assert.deepEqual([lines.store, lines.online, lines.stress, lines.stressProfit], [35000, 35000, 35000, 15000]);
challenge = true;
assert.equal(line(card), 35000);
challenge = false;
guardLine = 15000; // below the lowest allowed buy price
for (const lines of both()) assert.deepEqual([lines.store, lines.online, lines.stress], [null, null, null]);
guardLine = Infinity;
assert.equal(digest.minimumAtPrice(api, card)(40000).reasons.length, 0, 'the price check of the candidates is unchanged');
state.dropGuard = 'a';
assert.equal(line(card), null, 'no line while the thresholds are missing, instead of the higher one');
state.dropGuardThresholds = {version: 1};
assert.equal(line(card), 40000);
Object.assign(state, {dropGuard: 'off', dropGuardThresholds: undefined});
assert.match(app, /threeLineLimits, dropGuardHolds \};/);
assert.match(fs.readFileSync(path.join(__dirname, 'audit_search_profit_consistency.js'), 'utf8'), /searchApi\.dropGuardHolds = /, 'the digest reads the same rule');

// The headroom condition does not apply to challenge-only cards, as in the digest.
state.purchaseHeadroomMin = 50;
assert.equal(line(card), 30000);
challenge = true;
assert.equal(line(card), 40000);
challenge = false;
delete state.purchaseHeadroomMin;

// Without an owner link some minimums are unset: they are no condition in the search, but still fail in the digest.
state.efficiencyMin = null;
assert.equal(line(card), 40000);
assert.equal(digest.checkedSheetLimits(api, card, digest.minimumAtPrice(api, card), false).stress, null);
state.efficiencyMin = 30;

// 12-24: opened plainly, a 早見表 card shows the digest's line with its plan; other cards keep the page's own line.
{
  const read = vm.runInContext('readPublishedSheet', context), use = vm.runInContext('(lines, on) => { publishedSheetLines = lines; publishedSheetOn = on; }', context);
  const plan = (id, label, stress, profit, roi) => ({plan: id, label, limits: {stress}, stressProfit: profit, stressRoi: roi});
  const at = '2026-12-24T00:00:00Z', now = Date.parse('2026-12-24T06:00:00Z');
  const published = {auditAt: at, storeSheet: {rows: [{id: 'a', plans: [plan('priority', 'プライオリティ', 20500, 10479, 31.4), plan('value', 'バリュー', 25000, 12979, 42.1)]},
    {id: 'b', plans: [plan('value', 'バリュー', null, null, null)]}]}};
  const own = line(card), lines = read(published, now);
  assert.deepEqual([...lines.keys()], ['a'], 'a card without a line is not listed');
  use(lines, true);
  assert.equal(line(card), 25000, 'the highest plan, as in the digest');
  assert.deepEqual(lines.get('a').map(row => row.label).join(), 'バリュー,プライオリティ');
  assert.equal(line({...card, id: 'c'}), own, 'other cards are unchanged');
  use(lines, false); assert.equal(line(card), own, 'a condition changed by hand moves the line again');
  use(null, true); assert.equal(line(card), own);
  assert.equal(read(published, now + 48 * 3600000), null, 'an old digest is not used'); assert.equal(read(null, now), null);
  assert.match(app, /if \(plain\) \{\n    publishedSheetLines = readPublishedSheet\(await read\('daily-digest\.json'\)\);\n    return;/, 'links with conditions never use it');
}

context.window = {};
assert.equal(line(card), null, 'a missing model shows no number instead of the higher one');

// Every place that shows ギリギリライン uses the shared line.
assert.match(app, /cardComparisonHtml\(card, view, efficiency\.annual, rate, sheetStressLine\(card\), tolerance, efficiency\.reason, publishedSheetPlans\(card\), sheetLines\(card\)\)/);
assert.match(app, /<dt>ギリギリ<\/dt><dd>\$\{lookMoney\(sheetStressLine\(card\), "買値なし"\)\}/);
assert.doesNotMatch(app, /threeLineLimits\(card\)\.stress/);
assert.doesNotMatch(app, /上のギリギリライン/);

// A candidate opened alone from the digest is not 条件外: the label follows the search exclusions, never the
// always-filled diagnostic text (it also lists 現在価格が上限超過, which has its own chip).
assert.match(app, /const excludedBy = showDiagnostic \? cardSearchExclusions\(card,\{diagnostic:false\}\) : \[\];/);
assert.match(app, /const diagnostic = excludedBy\.some\(/);
assert.doesNotMatch(app, /card\.searchDiagnosticReasons = /);
console.log('PASS shared ギリギリライン: same line in the digest and the card search, conditions, cache and missing model');
