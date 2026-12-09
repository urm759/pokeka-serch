const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const integrity = require("../price-integrity.js");

const root = path.join(__dirname, "..");
const asOfDate = JSON.parse(fs.readFileSync(path.join(root, "data", "pokemon-cards-meta.json"), "utf8")).updatedAt.slice(0, 10);
const shop = (source, value) => ({ source, kind: "販売価格", value, updatedAt: asOfDate, conditionAccepted: true, valid: true });
const mew = integrity.audit(2550, [shop("晴れる屋2", 190000), shop("カードラッシュ", 198000), shop("遊々亭", 198000)], { asOfDate });
assert.equal(mew.disputed, true);
assert.equal(mew.shopMedian, 198000);
assert.equal(mew.corroboratingShopCount, 3);
assert.equal(integrity.audit(800000, [shop("A", 190000), shop("B", 198000)], { asOfDate }).disputed, true, "high reference prices are held too");
assert.equal(integrity.audit(190000, [shop("A", 190000), shop("B", 198000)], { asOfDate }).disputed, false);
assert.equal(integrity.audit(2550, [shop("A", 190000)], { asOfDate }).disputed, false, "one shop is not independent corroboration");
assert.equal(integrity.audit(2550, [shop("A", 190000), { ...shop("B", 198000), updatedAt: "2026-01-01" }], { asOfDate }).disputed, false, "stale shops do not corroborate");
assert.equal(integrity.classifyReference("美品の参考価格（実売の裏付けなし）"), "unbacked");
assert.equal(integrity.classifyReference("直近30日の取引53件に基づく"), "unknown", "all-condition trades do not prove state-A sales");

const evidence = JSON.parse(fs.readFileSync(path.join(root, "data", "state-a-price-evidence.json"), "utf8"));
const audit = JSON.parse(fs.readFileSync(path.join(root, "data", "state-a-price-audit.json"), "utf8"));
assert.equal(evidence.cards["pk-22204"]?.status, "unbacked");
assert.equal(audit.totalCards, JSON.parse(fs.readFileSync(path.join(root, "data", "pokemon-cards.json"), "utf8")).length);
const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
const window = {
  PurchaseDecisionModel: require("../decision-model.js"), PriceIntegrity: integrity,
  MarketAnalysisModel: require("../market-analysis.js"), BacktestModel: require("../backtest-model.js"),
  SnkrRawFlipModel: require("../snkr-raw-flip-model.js"), POKEMON_CARDS_META: { updatedAt: asOfDate },
};
const context = vm.createContext({ window, document: { getElementById: () => null, querySelectorAll: () => [] }, console, URL, URLSearchParams, setTimeout, clearTimeout });
vm.runInContext(`${appSource.split("// Browser event bindings start here; the audit runner evaluates the same model above this line.")[0]}\nglobalThis.testApi = { state, calc, hasCardMismatchSignal, classifyDecisionData };`, context, { filename: "app.js" });
const { state, calc } = context.testApi;
const isolated={quarantined:true,matchConfidence:'low',matchScore:0,quarantineReason:'仕様照合保留'};
const recordScoped={psa10:10000,priceAggregation:{value:1000,included:[{value:1000},{value:1100}]},
  buyback:{shops:{bad:isolated,good:{matchConfidence:'high',matchScore:100}}},
  buybackAnalysis:{rows:[{shopId:'bad',valid:false},{shopId:'good',valid:true}]},
  futurePriceForecast:{},official:{rate:70},psa10Audit:{confidence:'高'}};
assert.equal(context.testApi.hasCardMismatchSignal(recordScoped),false,'isolated shop must not contaminate other verified exits');
const scopedQuality=context.testApi.classifyDecisionData(recordScoped);
assert.equal(scopedQuality.manualReview,false);
assert.equal(scopedQuality.dataAnomaly,true,'quarantine warning remains visible');
assert.equal(window.PurchaseDecisionModel.hasBlockingDataAnomaly(scopedQuality),false);
assert.equal(window.PurchaseDecisionModel.hasBlockingDataAnomaly({dataAnomaly:true}),true,'legacy/unknown isolation remains blocking');
assert.equal(context.testApi.classifyDecisionData({...recordScoped,buybackAnalysis:{rows:[{shopId:'bad',valid:true}]}}).manualReview,true,
  'a quarantined record still present in an adopted path remains blocking');
assert.equal(context.testApi.hasCardMismatchSignal({...recordScoped,cardMismatchSuspected:true}),true,'card-level mismatch remains blocking');
assert.equal(context.testApi.hasCardMismatchSignal({...recordScoped,buyback:{shops:{bad:{...isolated,quarantined:false}}}}),true,'unisolated mismatch remains blocking');
assert.equal(context.testApi.classifyDecisionData({...recordScoped,psa10:NaN}).manualReview,true,'missing PSA10 is not repaired by ignoring a quarantined source');
const validBuyback={marketPrice:10000,buybackPrice:9000,priceDate:asOfDate,asOfDate,saleFeeRate:8,saleExtraCost:0,cardMatched:true};
assert.equal(window.MarketAnalysisModel.buybackMetrics(validBuyback).valid,true,'verified non-isolated exit remains usable');
assert.equal(window.MarketAnalysisModel.buybackMetrics({...validBuyback,buybackPrice:999999,dataQuarantined:true}).valid,false,
  'quarantined high quote remains unavailable to demand and economics');
state.priceEvidence = evidence;
for (const [key, field] of [["cardrush", "cardrushStock"], ["hareruya2", "hareruya2Stock"], ["yuyutei", "yuyuteiStock"], ["torecacamp", "torecacampStock"]]) {
  const payload = JSON.parse(fs.readFileSync(path.join(root, "data", `${key}-stock-summary.json`), "utf8"));
  state[field] = payload.cards;
  state.sourceUpdates[key] = payload.updatedAt;
}
state.sourceUpdates.toreca = asOfDate;
// Keep the two live shop quotes as fresh corroboration for this fixture. Live rows age past the 48-hour shop TTL
// (e.g. an out-of-stock row that is not re-observed), which must not turn this regression into a clock test.
const fixtureObservedAt = new Date(Date.now() - 3600000).toISOString();
for (const field of ["hareruya2Stock", "torecacampStock"]) {
  assert(state[field]["pk-22204"], `fixture shop row missing: ${field}/pk-22204`);
  state[field]["pk-22204"] = { ...state[field]["pk-22204"], priceObservedAt: fixtureObservedAt, inventoryObservedAt: fixtureObservedAt };
}
// Owner-stopped SNKR raw rows: use the archived original as this regression fixture.
state.snkrRawFlipSummary = require("./stopped_source_archive").rows(root, "data/snkr-raw-flip-summary.json", "snkrRaw");
const sourceCard = JSON.parse(fs.readFileSync(path.join(root, "data", "pokemon-cards.json"), "utf8")).find((row) => row.id === "pk-22204");
const calculatedMew = calc({ ...sourceCard, price: 2550 });
assert(Number.isNaN(calculatedMew.price), "neither the low quote nor high shop prices may become the adopted market price");
assert.equal(calculatedMew.dataQuality.manualReview, true);
assert.equal(calculatedMew.purchaseDecision, null, "conflicted price cannot enter GO");
assert.equal(calculatedMew.stateATx30d, null, "all-condition trades may not become state-A trades");
assert.equal(calculatedMew.snkrRawFlip.domesticAveragePrice, null, "the raw-flip panel must not repeat an unbacked reference quote");
console.log(JSON.stringify({ disputed: audit.disputedCount, mewEvidence: evidence.cards["pk-22204"].status }));
