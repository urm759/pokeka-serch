const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { mock } = require('node:test');
const { load } = require('./audit_search_profit_consistency');
const popModel = require('../gemrate-pop-model');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const marker = '// Browser event bindings start here;';
const at = '2026-12-21T13:06:21.355Z';
let now = Date.parse(at);
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}

const card = { id: 'gemrate-fixture', price: 10000, psa10: 25000, psaTx30d: 22, saleTx30d: 10,
  chg30: -15, buybackPrice: 20000, buybackShops: 2 };
const official = { f: '2026-12-10T00:00:00Z', ten: 1000, w30: { d10: 1 } };
const row = ['exact-print', 1000, 1400, '2026-12-19', 'https://www.gemrate.com/item-details'];
const recent = ['2026-12-13', 980, 1375];
const prior = ['2026-11-27', 920, 1320];
function reference(points) {
  const summary = popModel.summarize(row, [...points, [row[3], row[1], row[2]]]);
  return { source: 'GemRate', grader: 'PSA', cards: { [card.id]: row },
    population: { version: 1, rule: 'same-source-exact-print-dated-v1', cards: { [card.id]: summary } } };
}
const payload = reference([prior, recent]);
const forecastFields = ({ supplyPressure, supplySource, monthlyPsa10Increase, monthlyGrowthRate, reasons }) => ({
  supplyPressure, supplySource, monthlyPsa10Increase, monthlyGrowthRate,
  reason: reasons.find(text => text.includes('供給圧力')),
});

function nodeForecast() {
  const file = path.join(root, 'data/gemrate-reference-summary.json');
  const read = fs.readFileSync;
  const readMock = mock.method(fs, 'readFileSync', (target, ...args) =>
    target === file ? JSON.stringify(payload) : read(target, ...args));
  try {
    const source = app.replace(marker, `state.fixtureForecast = buildFuturePriceForecast;\n${marker}`);
    const { state } = load(source, at);
    assert.equal(readMock.mock.calls.filter(call => call.arguments[0] === file).length, 1);
    state.floorCalibration = null;
    return forecastFields(state.fixtureForecast(card, official, null));
  } finally {
    readMock.mock.restore();
  }
}

async function browserForecast() {
  let completeReference, startReference;
  const referenceStarted = new Promise(resolve => { startReference = resolve; });
  const referencePending = new Promise(resolve => { completeReference = resolve; });
  const firstRender = [];
  const context = vm.createContext({
    window: { location: { href: 'https://example.test/' },
      PurchaseDecisionModel: require('../decision-model'), PurchaseRatioModel: require('../purchase-ratio-model'),
      LimitDisplayModel: require('../limit-display-model'), CurrentMarketModel: require('../current-market-model'),
      ExplorationMetrics: require('../exploration-metrics'), FloorLearningModel: require('../floor-learning-model'),
      MarketAnalysisModel: require('../market-analysis'), GemRatePopModel: popModel,
      PsaPlanModel: require('../psa-plan-model') },
    document: { getElementById: () => null, querySelectorAll: () => [], createElement: () => ({ dataset: {} }) },
    Date: Clock, URL, URLSearchParams, console,
    card, official,
    record: forecast => firstRender.push(forecastFields(forecast)),
    fetch: async file => {
      assert.equal(file, './data/ui/manifest.json');
      return {ok: true, json: async () => ({version: 1, revision: 'fixture', hashes: {}})};
    },
    loadFixture: async file => {
      if (file === './data/gemrate-reference-summary.json') {
        startReference();
        return referencePending;
      }
      if (file === './data/card-catalog/manifest.json') return {};
      if (file === './data/card-catalog/analysis.json') return [card];
      if (file === './data/psa-population-summary.json') return {cards: {[card.id]: official}};
      return null;
    },
  });
  const browser = vm.runInContext(app.split(marker)[0] + `
    initializeLook = searchResultStatus = restoreQuickFilters = readUrl = captureConditionOrigins =
      initUsualConditions = persistExplicitSearchSettings = loadFavorites = loadActualResults =
      loadGradeObservations = loadCandidateEntry = loadDropGuardData = populatePsaPlans = migrateLegacyGradeResults = () => {};
    searchConditionElements = () => [];
    fetchJsonMaybe = loadFixture;
    syncFromUI = () => record(buildFuturePriceForecast(state.cards[0], state.psaPopulation[card.id], null));
    ({init, forecast: psa => buildFuturePriceForecast(card, psa, null),
      useReference(data) { state.gemrateSupply = gemRateSupplyWindows(data); }})
  `, context);
  const ready = browser.init();
  await Promise.race([referenceStarted, ready.then(() => { throw Error('boot skipped GemRate input'); })]);
  assert.deepEqual(firstRender, [], 'initial forecast must wait for GemRate');
  completeReference(payload);
  await ready;
  assert.deepEqual(firstRender, [nodeForecast()], 'the first browser result matches the Node harness');
  const forecast = firstRender[0];
  assert.equal(forecast.supplyPressure, '高い');
  assert.equal(forecast.supplySource, 'GemRate 30日（22日間の実測）で PSA10 +80枚');
  assert.equal(forecast.monthlyPsa10Increase, 80 / 22 * 30);
  assert.equal(forecast.monthlyGrowthRate, 80 / 22 * 30 / row[1] * 100);
  assert(forecast.reason.startsWith(forecast.supplySource));

  assert.equal(browser.forecast({...official, f: at}).supplyPressure, '低い');
  assert.equal(browser.forecast({...official, f: at}).supplySource, 'PSA公式 30日');
  assert.equal(browser.forecast({ f: at, ten: official.ten }).supplyPressure, '未判定');
  // Owner 12-25「増えすぎってあったから見てみたら全然だった」: a few days are never stretched into a month, in either direction.
  for (const short of [['2026-12-17', 986, 1390], ['2026-12-17', 1000, 1400], recent, ['2026-11-29', 920, 1320]]) {
    browser.useReference(reference([short]));
    assert.equal(browser.forecast(official).supplyPressure, '未判定', short[0]);
    assert.equal(browser.forecast(official).monthlyPsa10Increase, null);
  }
  browser.useReference(reference([['2026-11-28', 920, 1320]]));
  assert.equal(browser.forecast(official).supplySource, 'GemRate 30日（21日間の実測）で PSA10 +80枚');
  browser.useReference(reference([['2026-11-27', 1010, 1420], recent]));
  assert.equal(browser.forecast(official).supplyPressure, '未判定', 'a corrected month is not replaced by a few days');
  for (const correction of [['2026-12-13', 1010, 1375], ['2026-12-13', 980, 1410]]) {
    browser.useReference(reference([correction]));
    assert.equal(browser.forecast(official).supplyPressure, '未判定');
  }
  browser.useReference(payload);
  now = Date.parse('2026-12-26T00:00:00.001Z');
  assert.equal(browser.forecast(official).supplyPressure, '未判定', 'windows expire in an open session');
  browser.useReference(payload);
  assert.equal(browser.forecast(official).supplyPressure, '未判定', 'old windows are rejected at load');
}

browserForecast().then(() => console.log('PASS GemRate forecast supply, browser/Node parity and first-render ordering'))
  .catch(error => { console.error(error); process.exitCode = 1; });
