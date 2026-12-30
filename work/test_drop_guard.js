const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const decisionModel = require("../decision-model");
const releaseYearFilter = require("../release-year-filter");
const dropGuardRecovery = require("../drop-guard-recovery");
const searchControls = require("../search-controls");
const { build } = require("./build_drop_guard_thresholds");
const recoveryBuilder = require("./build_drop_guard_recovery");
const { forEachMarketChange } = require("./build_market_backtest");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const published = require("../data/drop-guard-thresholds.json");
const serialize = value => JSON.stringify(value, null, 2) + "\n";
const sourceCommit = "17c3a9c5888687ddbe07eacfe3ad297bb529f4b1";
const { execFileSync } = require("node:child_process");
// CI checks out one commit only. Fetch the pinned source commit on demand so the
// regeneration check reads the original committed input instead of failing.
function hasSourceCommit() {
  const has = () => { try { execFileSync("git", ["cat-file", "-e", sourceCommit + "^{commit}"], { cwd: root, stdio: "ignore" }); return true; } catch { return false; } };
  if (has()) return true;
  try { execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", sourceCommit], { cwd: root, stdio: "ignore", timeout: 120000 }); } catch {}
  return has();
}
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
if (published.horizonDays === 91 && published.sourceCommit === sourceCommit && !hasSourceCommit()) {
  throw new Error(`Pinned source commit ${sourceCommit} is unavailable; fetch it before running this test.`);
}
if (published.horizonDays === 91 && published.sourceCommit === sourceCommit) {
  assert.deepEqual(build(), published, 'default regeneration reads the original committed input, including exclusions');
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

const registered = year => ({ m: "set-number-variant", u: `https://www.psacard.com/pop/tcg-cards/${year}/pokemon-japanese-sm-promo/123` });
const registeredBand = (year, today, card = {}, held = false) => releaseYearFilter.dropGuardReleaseAgeBand(card, today, registered(year), held);
assert.deepEqual(registeredBand(2019, "2026-12-03"), { key: "atLeast72", date: null, registrationYear: 2019 });
assert.equal(registeredBand(2020, "2026-12-30").key, "unknown");
assert.equal(registeredBand(2020, "2026-12-31").key, "atLeast72");
assert.equal(registeredBand(2021, "2026-12-03").key, "unknown", "a registration year supplies no lower bound");
assert.equal(registeredBand(2019, "2026-12-03", { releaseDate: "2025-12-03" }).key, "under18");
assert.equal(registeredBand(2019, "2026-12-03", {}, true).key, "unknown");
assert.equal(registeredBand(2019, "2026-12-03", { identityReviewRequired: true }).key, "unknown");
assert.equal(releaseYearFilter.dropGuardReleaseAgeBand({}, "2026-12-03", { ...registered(2019), m: "unmatched" }).key, "unknown");

const asOf = "2026-12-03";
const september = [["2026-09-06", 1000], ["2026-09-09", 1100], ["2026-09-12", 990],
  ["2026-09-13", 900], ["2026-09-17", 910], ["2026-09-28", 950]];
const recovery = [["2026-10-12", 979], ["2026-10-13", 980]];
const held = [["2026-11-27", 980], ["2026-11-30", 981], [asOf, 980]];
const evaluate = rows => recoveryBuilder.evaluate(rows, asOf);
const boundary = evaluate([...september, ...recovery, ...held]);
assert.equal(boundary.before, 1000);
assert.equal(boundary.bottom, 900);
assert.equal(boundary.daysTo80, 30);
assert.equal(boundary.recoveryRate, 0.8);
assert.equal(boundary.judgment, "fast-held", "10%, 80%, 30 days and three recent days all pass at equality");
assert.equal(evaluate([...september.slice(0, 3), ["2026-09-13", 901], ...september.slice(4), ...recovery, ...held]).judgment, "drop-under-10");
assert.equal(evaluate([...september, ["2026-10-13", 979], ["2026-10-14", 980], ...held]).judgment, "recovery-over-30-days");
assert.equal(evaluate([...september, ...recovery, ["2026-11-26", 979], ...held]).judgment, "fast-held");
assert.equal(evaluate([...september, ...recovery, ...held.slice(0, 2), [asOf, 979]]).judgment, "recent-below-80");
assert.equal(evaluate([...september, ...recovery, ...held.slice(1)]).judgment, "insufficient-recent");
assert.equal(evaluate([...september.slice(1), ...recovery, ...held]).judgment, "insufficient-september");
assert.equal(evaluate([...september.slice(0, -1), ...recovery, ...held]).judgment, "insufficient-september");
const drawdown = price => evaluate([...september, ...recovery, ["2026-10-15", 1200], ["2026-10-16", price],
  ["2026-11-27", price], ["2026-11-30", price], [asOf, price]]);
assert.equal(drawdown(1020).maxDrawdown, 0.15);
assert.equal(drawdown(1020).judgment, "drawdown-at-least-15");
assert.equal(drawdown(1021).judgment, "fast-held");

const dailyRows = [...september.slice(0, -1), ...recovery, ...held].map(([day, price]) => [day, null, price]);
const backtestRows = [["2026-09-28", 950], ["2026-09-29", 1]];
const recoveryData = recoveryBuilder.build({ cards: { test: dailyRows } }, { cards: { test: backtestRows } });
assert.deepEqual(recoveryData.cards.test, boundary, "use the saved September 28 quote and leave other gaps empty");
assert.equal(recoveryBuilder.serialize(recoveryData), recoveryBuilder.serialize(
  recoveryBuilder.build({ cards: { test: [...dailyRows].reverse() } }, { cards: { test: backtestRows } })));
assert.deepEqual(recoveryBuilder.observations([["2026-09-28", null, 960]], backtestRows), [["2026-09-28", 960]]);

const liveRecovery = { version: 1, asOf, cards: { medium: [980, held], weak: [980, held] } };
assert(dropGuardRecovery.qualifies(liveRecovery, "medium", asOf));
assert(!dropGuardRecovery.qualifies(liveRecovery, "medium", "2026-12-02"), "future snapshots cannot qualify");
assert(!dropGuardRecovery.qualifies(liveRecovery, "medium", "2026-12-04"), "older observations expire at the JST day boundary");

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
  window: { location, ReleaseYearFilter: releaseYearFilter, PurchaseDecisionModel: decisionModel, DropGuardRecovery: dropGuardRecovery,
    CandidateVisibility: require("../candidate-visibility"),
    FloorLearningModel: require("../floor-learning-model"),
    CurrentMarketModel: require("../current-market-model"), ExplorationMetrics: require("../exploration-metrics") },
});
const api = vm.runInContext(source.split("// Browser event bindings start here;")[0] + `
  render = () => {};
  updateUrl = () => {};
  scheduleCatalogQueryLoad = () => {};
  searchProfitView = card => ({ purchasePrice: card.testBuy });
  psaPlanProblem = () => null;
  ({state, dropGuardRule, cardSearchExclusions, compactStatsHtml, dropGuardNoteHtml, marketDeclineWarning, marketDeclineScenario, dropGuardHolds, dropGuardExclusion,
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
const zeroBuyTolerance = downside({ ...card, psa9Audit: { ...card.psa9Audit, value: 6000 } }, { purchasePrice: 0 });
// The default 80% PSA10 rate and the capped PSA9 contribution are both proportional to PSA10 at this threshold.
assert(Math.abs(zeroBuyTolerance - (1 - 1000 / (11000 * (0.8 + 0.2 * 0.8))) * 100) < 1e-8);
assert.equal(downside(card, { purchasePrice: 6840 }, "2026-11-01"), null);
assert.equal(downside({ ...card, psa9Audit: {} }, { purchasePrice: 6840 }), null);
state.exitPolicy = "both";
assert.equal(downside(card, { purchasePrice: 6840 }), null);
const shopCard = { ...card, buybackAnalysis: { rows: ["a", "b"].map(shopId => ({
  shopId, valid: true, buybackPrice: 10000, fulfilment: "store",
})) } };
Object.assign(state, { saleExtraCost: 200, storeTravelCost: 50, buybackDeductionRate: 5 });
for (let buy = 5300; buy <= 6300; buy += 10) downside(shopCard, { purchasePrice: buy });
Object.assign(state, { exitPolicy: "buyback", dropGuard: "a" });
const plateau = api.marketDeclineScenario(shopCard, { purchasePrice: 0 }, at);
assert(plateau.profitAt(65) > plateau.profitAt(99.9), "PSA9 falls with the scenario even after the PSA10 buyback reaches its floor");
assert.equal(api.tolerableMarketDecline(plateau), 100);
const plateauNote = api.dropGuardNoteHtml(shopCard, { purchasePrice: 0 });
assert.match(api.compactStatsHtml(shopCard, {purchasePrice:0}, {}), /title="耐えられる下落"><dt>耐える下落<\/dt><dd>65%以上/);
assert.match(plateauNote, /65%下落以降の買取想定額は固定/);
assert.doesNotMatch(plateauNote, /100%まで/);
state.dropGuard = "off";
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
assert.equal(api.dropGuardHolds(card, 8600), true, "no guard is set");
state.dropGuard = "a";
// The buy lines use the quick check; it must agree with the search at every price.
let allowed = 0, blocked = 0;
for (const sample of [card, candidates.at(-2), candidates[3]]) for (let buy = 100; buy <= 9000; buy += 100) {
  const holds = api.dropGuardHolds(sample, buy);
  assert.equal(holds, api.dropGuardExclusion(sample, { purchasePrice: buy }) == null, `${sample.id} ${buy}`);
  if (holds) allowed++; else blocked++;
}
assert(allowed > 20 && blocked > 20);
assert.deepEqual(matches(), ["medium", "strong", "unknown", "no-date"]);
// Owner 2026-12-31: the fall is measured from the card's fair price (30-day average) when today's price is above it.
{
  const fair = price => { state.floorCalibration = { averages: { test: [9000, 100, price] } }; return api.dropGuardRule(card); };
  const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  near(fair(8800).threshold, 100 - 8800 * (1 - 0.447) / 11000 * 100);
  assert.deepEqual([fair(8800).base, fair(8800).fairPrice], [44.7, 8800]);
  let last = Infinity;
  for (const price of [6000, 8800, 10999, 11000, 14000]) {
    const { threshold } = fair(price);
    assert(threshold >= 44.7 && threshold <= last, "never looser than before, and stricter the further today is above the fair price");
    last = threshold;
  }
  assert.equal(fair(11000).threshold, 44.7, "at the fair price nothing changes");
  assert.equal(fair(14000).threshold, 44.7, "below the fair price the fall starts from today");
  assert.equal(fair(undefined).threshold, 44.7, "without enough days today's price is used");
  fair(8800);
  let held = 0, stopped = 0;
  for (let buy = 100; buy <= 9000; buy += 100) {
    const holds = api.dropGuardHolds(card, buy);
    assert.equal(holds, api.dropGuardExclusion(card, { purchasePrice: buy }) == null, `fair ${buy}`);
    if (holds) held++; else stopped++;
  }
  assert(held > 5 && stopped > 20);
  const at8800 = buy => api.dropGuardHolds(card, buy);
  const dearest = Array.from({ length: 90 }, (_, i) => 9000 - i * 100);
  const line = dearest.find(at8800);
  fair(undefined);
  assert(dearest.find(at8800) > line, "a price above the fair price lowers the line");
  fair(8800);
  assert.match(api.dropGuardExclusion(card, { purchasePrice: 6840 }), /基準 55\.8%・適正価格 ¥8,800 から 44\.7%/);
  assert.match(api.dropGuardNoteHtml(card, { purchasePrice: 6840 }), /基準 55\.8%・適正価格 ¥8,800 から 44\.7%/);
  state.floorCalibration = null;
  assert.doesNotMatch(api.dropGuardNoteHtml(card, { purchasePrice: 6840 }), /適正価格/);
}
state.dropGuard = "b";
assert.deepEqual(matches(), ["strong", "unknown"]);
assert.match(api.dropGuardNoteHtml(candidates[3], { purchasePrice: 6840 }), /下落ガード 基準 58\.6%/);
assert.match(api.dropGuardNoteHtml(candidates[4], { purchasePrice: 5850 }), /基準 35\.7%・発売日不明/);
state.dropGuardRecoveryRecent = liveRecovery;
assert.deepEqual(matches(), ["medium", "strong", "unknown"], "B uses A for a fast and held recovery");
assert.match(api.dropGuardNoteHtml(candidates[1], { purchasePrice: 4200 }), /基準 44\.7%.*すぐ戻って保っている（9月）→基準A/);
assert.match(api.cardSearchExclusions(candidates[0]).join(""), /下落に弱い.*すぐ戻って保っている（9月）→基準A/);
state.dropGuard = "a";
assert.deepEqual(matches(), ["medium", "strong", "unknown", "no-date"]);
assert.doesNotMatch(api.dropGuardNoteHtml(candidates[1], { purchasePrice: 4200 }), /→基準A/);
state.dropGuard = "off";
assert.deepEqual(matches(), normal);
assert.equal(api.dropGuardNoteHtml(candidates[1], { purchasePrice: 4200 }), "");
state.dropGuard = "b";
state.dropGuardRecoveryRecent = { ...liveRecovery, cards: { medium: [980, held.slice(1)] } };
assert.deepEqual(matches(), ["strong", "unknown"], "insufficient observations keep B");
state.dropGuardRecoveryRecent = null;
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
verifyRoundTrips().then(() => console.log("PASS deterministic thresholds and recovery, recovery boundaries, release bands, 20% warning, A/B/off search, diagnostics, saved URL/CSV and user settings"))
  .catch(error => { console.error(error); process.exitCode = 1; });
