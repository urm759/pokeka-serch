const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { weeklyPsa10Rises } = require('./build_ui_data');
const { identity } = require('./psa10_observation_evidence');
const currentMarketModel = require('../current-market-model');
const decisionModel = require('../decision-model');

const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const at = '2026-12-02T09:54:58.926Z';
const today = '2026-12-02';
const now = Date.parse('2026-12-02T13:22:41Z');
const state = { fee: 1000, saleFeeRate: 0, saleExtraCost: 0, lockDays: 91, exitPolicy: 'marketplace',
  buybackStoreMode: 'all', selectedBuybackStores: [], storeTravelCost: 0, buybackDeductionRate: 0 };
const context = vm.createContext({ state, currentMarketModel, decisionModel, releaseYearFilter: require('../release-year-filter'),
  Date: class extends Date { static now() { return now; } },
  csvJstDate: () => today, fmt: new Intl.NumberFormat('ja-JP'), escapeHtml: String,
  psaPlanProblem: () => null, guideConfig: () => ({ hitRate: 0.8, label: 'test' }) });
function section(from, until) {
  return source.slice(source.indexOf(`function ${from}(`), source.indexOf(`function ${until}(`));
}
vm.runInContext(section('buildScenarioInput', 'buildSupplyPipeline')
  + section('storeBuybackExitUsable', 'currentMarketView')
  + section('signedExpectedMoney', 'buyLimitText')
  + section('recentReleaseWarning', 'favoriteCards') + section('cardCautionsMarkup', 'lookVerdict'), context);
const { recentReleaseWarning, marketDeclineWarning, weeklyPsa10RiseWarning, cardMarketWarnings, cardCautionsMarkup } = context;

const release = (rd, date = today) => recentReleaseWarning({ catalogCompletion: { rd, ry: 2025 } }, date);
assert.equal(release('2025-06-02'), null);
assert.equal(release('2025-06-03').key, 'release');
assert.equal(release('2026-06-02').key, 'release');
assert.equal(release('2026-06-03').key, 'release-early');
assert.equal(release('2026-08-31', '2027-02-28').key, 'release');
assert.equal(release('2026-08-31', '2027-02-27').key, 'release-early');
assert.equal(release('2026-02-31'), null);
assert.equal(release('2026-12-03'), null);
assert.equal(release(null), null);

const card = { id: 'pk-test', identityKey: 'A|42|test|ja', language: 'ja', price: 5000, psa10: 11000, snkPsa10Price: 11000,
  catalogCompletion: { rd: '2026-07-01' }, psa10Audit: { measured: false }, buyLimits: { clean: {} },
  psa9Audit: { value: 4000, estimated: false, updatedAt: at }, currentStoreOffer: { value: 6840 },
  overallAssessment: { score: 70 } };
const row = (day, price, key = identity(card)) => [day, null, price, ...Array(7).fill(null), [`${day}T09:54:58.926Z`, key]];
const current = row(today, 11000), previous = row('2026-11-25', 10000);
const project = rows => weeklyPsa10Rises(today, [card], { cards: { [card.id]: rows } });
assert.deepEqual(project([previous, current])[card.id], [10000, 11000, at, card.identityKey]);
assert.deepEqual(project([row('2026-11-25', 10001), current]), {});
assert.deepEqual(project([row('2026-11-26', 10000), current]), {});
assert.deepEqual(project([row('2026-11-25', 10000, 'different-spec'), current]), {});
assert.deepEqual(project([previous.slice(0, 10), current]), {});
assert.deepEqual(project([previous, row(today, 12000)]), {});
assert.deepEqual(project([previous]), {});
state.psa10PeriodSummary = { asOf: today, weeklyPsa10Rises: project([previous, current]) };
assert.equal(weeklyPsa10RiseWarning(card, today, at).label, 'PSA10が7日で+10%急騰直後');
assert.equal(weeklyPsa10RiseWarning({ ...card, psa10Audit: { measured: true } }, today, at), null);
assert.equal(weeklyPsa10RiseWarning({ ...card, identityKey: 'different-spec' }, today, at), null);
assert.equal(weeklyPsa10RiseWarning(card, '2026-12-03', at), null);
assert.equal(weeklyPsa10RiseWarning(card, today, null), null);

// 80% × ¥8,800 + 20% × ¥4,000 − ¥1,000 − ¥6,840 = ¥0.
const downside = (purchasePrice, c = card, marketAt = at) => marketDeclineWarning(c, { purchasePrice }, marketAt);
assert.match(downside(6840).evidence, /期待利益 ¥0/);
assert.match(downside(6841).evidence, /期待利益 -¥1/);
assert.equal(downside(6839), null);
assert.match(downside(null).evidence, /買値 ¥6,840/);
assert.equal(downside(null, { ...card, currentStoreOffer: null }), null);
assert.equal(downside(6840, card, null), null);
assert.equal(downside(6840, { ...card, psa9Audit: {} }), null);
state.exitPolicy = 'both';
assert.equal(downside(6840), null, 'the configured store exit is missing');
const shopCard = { ...card, buybackAnalysis: { rows: ['a', 'b'].map(shopId => ({ shopId, valid: true, buybackPrice: 10000 })) } };
// The shop's gross price also falls by 20%. Fixed marketplace fees remain fixed.
state.saleExtraCost = 200;
assert.match(downside(6000, shopCard).evidence, /期待利益 ¥0/);
assert.equal(downside(5999, shopCard), null);
state.exitPolicy = 'marketplace';
state.saleExtraCost = 0;

const warnings = cardMarketWarnings(card, { purchasePrice: 6840 }, at);
assert.equal(warnings.length, 3);
const {header:warningMarkup, evidence} = cardCautionsMarkup("fixture", {buyWarnings:[], warnings:[], marketWarnings:warnings});
assert.doesNotMatch(warningMarkup, /<details\b/);
for (const warning of warnings) {
  assert(warningMarkup.includes(warning.label));
  assert(warningMarkup.includes(warning.evidence));
  assert(evidence.includes(warning.evidence));
}
assert.match(source, /const marketWarnings = rawMode \? \[\] : cardMarketWarnings\(card, chosenProfit, marketConfirmedAt\)/);
assert.match(source, /cardCautionsMarkup\(card.id,[\s\S]*?marketWarnings, psa9Loss[\s\S]*?\$\{cautions.header\}[\s\S]*?<details class="card-details"/);
assert.match(source, /for \(const warning of marketWarnings\) add\(warning.label, warning.evidence\)/);
assert.match(html, /styles\.css\?v=2026\d{4}-[a-z0-9-]+"/, 'the stylesheet carries a cache-busting version');
console.log('PASS market warning boundaries, missing and mismatched evidence, existing exit models, and card markup');
