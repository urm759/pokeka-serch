const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const decisionModel = require("../decision-model");
const releaseYearFilter = require("../release-year-filter");
const searchControls = require("../search-controls");
const { build } = require("./build_drop_guard_thresholds");
const { forEachMarketChange } = require("./build_market_backtest");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const published = require("../data/drop-guard-thresholds.json");
const serialize = value => JSON.stringify(value, null, 2) + "\n";
const sourceCommit = "17c3a9c5888687ddbe07eacfe3ad297bb529f4b1";
const rows = [["2026-09-01", 100, 50], ["2026-12-01", 60, 50], ["2027-01-26", 40, 50]];
const input = {
  asOf: "2027-01-26", retentionDays: 154,
  history: { cards: { included: rows, excluded: rows } },
  catalog: [{ id: "included", releaseDate: "2026-08-01" }],
  completion: {},
  isExcluded: id => id === "excluded",
};
const first = build({ input, sourceCommit });
assert.equal(serialize(first), serialize(build({ input, sourceCommit })), "repeated runs must produce identical bytes");
assert.equal(first.horizonDays, 91);
assert.equal(first.observations, 1);
assert.deepEqual(first.bands.under6, { label: "発売6か月未満", observations: 1, a: 40, b: 40 });
const longer = build({ input, sourceCommit, horizonDays: 147 });
assert.equal(longer.horizonDays, 147);
assert.equal(longer.observations, 1);
assert.equal(longer.bands.under6.a, 60);
assert.throws(() => build({ input: { ...input, asOf: "2026-12-03" }, sourceCommit, horizonDays: 147 }), /No exact-date pairs/);
assert([91, 147].includes(published.horizonDays));
assert.equal(published.observations, Object.values(published.bands).reduce((total, row) => total + row.observations, 0));
const reference = [[90, 44.7, 58.6], [598, 29.7, 40], [2039, 25.7, 35.9], [858, 17.8, 28.2], [1754, 24.7, 35.7]];
if (published.horizonDays === 91 && published.sourceCommit === sourceCommit) {
  assert.equal(published.observations, 5339);
  assert.equal(published.missingOnDueDate, 1256);
  assert.deepEqual(Object.values(published.bands).map(row => [row.observations, row.a, row.b]), reference);
}
const thresholds = { version: 1, horizonDays: 147, bands: { under6: { a: 44.7, b: 58.6 }, unknown: { a: 24.7, b: 35.7 } } };
const visits = [];
forEachMarketChange([
  { date: "2026-09-01", marketPrice: 100, purchasePrice: 50 },
  { date: "2026-12-02", marketPrice: 10, purchasePrice: 50 },
], Date.parse("2026-12-03"), Date.parse("2026-09-01"), 91, (_, due, change) => visits.push([due, change]));
assert.deepEqual(visits, [["2026-12-01", null]], "the later observation does not replace a missing due date");

const { releaseAgeBand } = releaseYearFilter;
const age = (rd, today) => releaseAgeBand({ catalogCompletion: { rd }, releaseDate: "2010-01-01" }, today).key;
assert.equal(age("2026-08-31", "2027-02-27"), "under6");
assert.equal(age("2026-08-31", "2027-02-28"), "under18");
assert.equal(age("2025-06-03", "2026-12-03"), "under72");
assert.equal(age("2020-12-03", "2026-12-03"), "atLeast72");
assert.equal(age("2026-02-31", "2026-12-03"), "unknown");
assert.equal(age("2026-12-04", "2026-12-03"), "unknown");
assert.equal(releaseAgeBand({ releaseYear: 2020 }, "2026-12-03").key, "unknown");

const at = "2026-12-02T21:31:37.011Z";
const host = "https://example.invalid/";
const storageKey = "pokeka-quick-filter-preferences-v1";
const store = new Map();
let savedCsv, importedUrl;
class TestURL extends URL {
  static createObjectURL(blob) { savedCsv = blob; return "blob:test"; }
  static revokeObjectURL() {}
}
const inputs = new Map();
const getElementById = id => {
  if (!inputs.has(id)) inputs.set(id, { value: "", checked: false, dataset: {}, classList: { toggle() {} } });
  return inputs.get(id);
};
const location = { href: host, origin: new URL(host).origin, assign: href => { importedUrl = href; } };
const context = vm.createContext({
  Date: class extends Date { static now() { return Date.parse(at); } },
  URL: TestURL, URLSearchParams, Blob, console, setTimeout, clearTimeout,
  localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
  document: { getElementById, querySelectorAll: () => [], createElement: () => ({ click() {} }) },
  window: { location, ReleaseYearFilter: releaseYearFilter, PurchaseDecisionModel: decisionModel,
    CandidateVisibility: require("../candidate-visibility"),
    CurrentMarketModel: require("../current-market-model"), ExplorationMetrics: require("../exploration-metrics") },
});
const api = vm.runInContext(source.split("// Browser event bindings start here;")[0] + `
  render = () => {};
  updateUrl = () => {};
  scheduleCatalogQueryLoad = () => {};
  searchProfitView = card => ({ purchasePrice: card.testBuy });
  psaPlanProblem = () => null;
  ({state, cardSearchExclusions, dropGuardNoteHtml, marketDeclineWarning, marketDeclineScenario,
    tolerableMarketDecline, buildShareUrl, readUrl, restoreQuickFilters, persistExplicitSearchSettings,
    syncFromUI, exportSearchCsv, importSearchCsv})
`, context);

const { state } = api;
const card = { id: "test", name: "Card", psa10: 11000, price: 5000, buyLimits: { clean: {} },
  catalogCompletion: { rd: "2026-08-01" }, currentStoreOffer: { value: 6840 }, psa10ObservedAt: at,
  psa9Audit: { value: 4000, estimated: false, updatedAt: at }, overallAssessment: { score: 70 },
  purchaseDecision: { verdict: "GO" } };
Object.assign(state, { fee: 1000, saleFeeRate: 0, saleExtraCost: 0, lockDays: 91, exitPolicy: "marketplace",
  buybackStoreMode: "all", selectedBuybackStores: [], storeTravelCost: 0, buybackDeductionRate: 0,
  catalogScope: "all", purchaseMode: "normal", dropGuardThresholds: thresholds });
const downside = (input, view, checkedAt = at) => {
  const scenario = api.marketDeclineScenario(input, view, checkedAt);
  const tolerance = api.tolerableMarketDecline(scenario);
  const warning = api.marketDeclineWarning(input, view, checkedAt);
  assert.equal(tolerance != null && tolerance <= 20, Boolean(warning));
  return tolerance;
};
assert.equal(downside(card, { purchasePrice: 6840 }), 20);
assert(downside(card, { purchasePrice: 6841 }) < 20);
assert(downside(card, { purchasePrice: 6839 }) > 20);
assert.equal(downside(card, {}), 20, "the existing store fallback is shared");
assert.equal(downside(card, { purchasePrice: 8600 }), 0);
assert.equal(downside({ ...card, psa9Audit: { ...card.psa9Audit, value: 6000 } }, { purchasePrice: 0 }), 100);
assert.equal(downside(card, { purchasePrice: 6840 }, "2026-11-01"), null);
assert.equal(downside({ ...card, psa9Audit: {} }, { purchasePrice: 6840 }), null);
state.exitPolicy = "both";
assert.equal(downside(card, { purchasePrice: 6840 }), null);
const shopCard = { ...card, buybackAnalysis: { rows: ["a", "b"].map(shopId => ({
  shopId, valid: true, buybackPrice: 10000, fulfilment: "store",
})) } };
Object.assign(state, { saleExtraCost: 200, storeTravelCost: 50, buybackDeductionRate: 5 });
for (let buy = 5300; buy <= 6300; buy += 10) downside(shopCard, { purchasePrice: buy });
Object.assign(state, { exitPolicy: "marketplace", saleExtraCost: 0, storeTravelCost: 0, buybackDeductionRate: 0 });

const candidates = [
  { ...card, id: "weak", testBuy: 6840 },
  { ...card, id: "medium", testBuy: 4200 },
  { ...card, id: "strong", testBuy: 2500 },
  { ...card, id: "unknown", testBuy: 6840, psa9Audit: {} },
  { ...card, id: "no-date", testBuy: 5850, catalogCompletion: undefined },
  { ...card, id: "other-filter", purchaseDecision: { verdict: "見送り" } },
];
const matches = () => candidates.filter(candidate => !api.cardSearchExclusions(candidate).length).map(candidate => candidate.id);
assert.equal(state.dropGuard, "off");
assert.deepEqual(matches(), ["weak", "medium", "strong", "unknown", "no-date"]);
const normal = matches();
state.dropGuard = "a";
assert.deepEqual(matches(), ["medium", "strong", "unknown", "no-date"]);
state.dropGuard = "b";
assert.deepEqual(matches(), ["strong", "unknown"]);
assert.match(api.dropGuardNoteHtml(candidates[3], { purchasePrice: 6840 }), /算出不可（基準 58\.6%/);
assert.match(api.dropGuardNoteHtml(candidates[4], { purchasePrice: 5850 }), /基準 35\.7%・発売日不明/);
const sameLimit = { ...thresholds, bands: { under6: { a: 20, b: 20 } } };
state.dropGuardThresholds = sameLimit;
assert.equal(api.cardSearchExclusions(candidates[0]).length, 0, "exact equality passes");
state.dropGuardThresholds = thresholds;
Object.assign(state, { q: "Card", diagnosticSearch: true });
assert.equal(api.cardSearchExclusions(candidates[0]).length, 0, "diagnostic search retains the result");
assert.match(api.cardSearchExclusions(candidates[0], { diagnostic: false }).join(""), /下落に弱い（耐えられる下落 20\.0% ＜ 基準 58\.6%）/);
Object.assign(state, { q: "", diagnosticSearch: false, dropGuard: "off" });
assert.deepEqual(matches(), normal);

async function verifyRoundTrips() {
  const open = href => {
    location.href = href;
    getElementById("dropGuardInput").value = "off";
    api.restoreQuickFilters();
    api.readUrl();
    api.persistExplicitSearchSettings();
    api.syncFromUI();
  };
  for (const mode of ["a", "b", "off"]) {
    open(host + "?dropGuard=" + mode);
    assert.equal(state.dropGuard, mode);
    const url = api.buildShareUrl();
    assert.equal(url.searchParams.get("dropGuard"), mode);
    assert.equal(JSON.parse(store.get(storageKey)).dropGuard, mode);
    open(host);
    assert.equal(state.dropGuard, mode);
    api.exportSearchCsv();
    await api.importSearchCsv(savedCsv);
    assert.equal(new URL(importedUrl).searchParams.get("dropGuard"), mode, "CSV carries explicit off as well");
    open(importedUrl);
    assert.equal(state.dropGuard, mode);
  }
  getElementById("dropGuardInput").value = "b";
  api.syncFromUI();
  assert.equal(JSON.parse(store.get(storageKey)).dropGuard, "b", "manual choice is saved");
  open(host + "?savedFilters=ignore");
  assert.equal(state.dropGuard, "off");
  open(host + "?dropGuard=invalid");
  assert.equal(state.dropGuard, "off");
}

const profiles = require("./digest-user-profiles.json");
assert.deepEqual(Object.fromEntries(profiles.map(profile => [profile.id, new URL(profile.url).searchParams.get("dropGuard")])),
  { "user-priority": "a", "user-value": "b" });
assert.match(html, /id="dropGuardInput">\s*<option value="off" selected>しない<\/option>/);
const select = { id: "dropGuardInput", value: "b", tagName: "SELECT", options: [{ value: "off" }] };
assert(searchControls.active(select));
assert(searchControls.clear(select));
assert(!searchControls.active(select));
verifyRoundTrips().then(() => console.log("PASS deterministic thresholds, exact dates, release bands, 20% warning, A/B/off search, diagnostics, saved URL/CSV and user settings"))
  .catch(error => { console.error(error); process.exitCode = 1; });
