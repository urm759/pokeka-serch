const assert = require("assert");
const model = require("../backtest-model.js");
const {record91Days,ratioSummary,ratioBands,buildLimitForecastCheck,appendLimitForecasts} = require('./build_market_backtest');
{
  const samples = ratioBands.map(() => ({values:[],missing:0}));
  const asOf = Date.parse('2026-12-01T00:00:00Z');
  for (const end of [90,110]) record91Days(samples,[
    {date:'2026-09-01',marketPrice:100,purchasePrice:50},{date:'2026-12-01',marketPrice:end,purchasePrice:1}
  ],asOf,0);
  record91Days(samples,[{date:'2026-09-01',marketPrice:500,purchasePrice:100},
    {date:'2026-12-02',marketPrice:600,purchasePrice:100}],asOf,0);
  const bands = ratioSummary(samples).bands;
  assert.equal(bands[1].observations,2);
  assert.equal(Math.abs(bands[1].medianChangePct),0);
  assert.equal(bands[1].lowerQuartileChangePct,-5);
  assert.equal(bands[3].missingOnDueDate,1);
  assert.equal(bands[3].medianChangePct,null);
}

{
  const forecastRow = (date, forecastPrice, stressPrice) => ({
    date, signals: { marketPrice: 999, forecastPrice, stressPrice },
  });
  const snapshot = (date, marketPrice, purchasePrice, ...forecasts) => [
    ...model.encodeSnapshot({ date, marketPrice, purchasePrice }), ...forecasts,
  ];
  const base = "2026-09-01", after30 = "2026-10-01", asOf = "2026-12-01";
  const limitCards = {
    a: { clean: [forecastRow(base, 80, 60), forecastRow(base, 80, 60), forecastRow("2026-10-02", 90, 70)] },
    b: { clean: [forecastRow(base, 110, 80)] },
    low: { clean: [forecastRow("2026-09-02", 90, 80)] },
    three: { clean: [forecastRow("2026-08-31", 250, 200)] },
    five: { clean: [forecastRow("2026-11-01", 400, 350)] },
    ten: { clean: [forecastRow("2026-11-02", 800, 600), forecastRow("2026-11-03", null, 600)] },
    untracked: { clean: [forecastRow(base, 90, 70)] },
    noPurchase: { clean: [forecastRow(base, 90, 70)] },
    ignored: { clean: [forecastRow("2026-12-02", 90, 70)], scratch: [forecastRow(base, 90, 70)] },
    excluded: { clean: [forecastRow(base, 90, 70)] },
  };
  const snapshotCards = {
    a: [snapshot(base, 100, 50, 80, 60), snapshot(after30, 90), snapshot("2026-10-02", 100, 50, 90, 70), snapshot(asOf, 50)],
    b: [snapshot(base, 100, 50, 100, 80), snapshot(after30, 80), snapshot(asOf, 90)],
    low: [snapshot("2026-09-02", 100, 51)],
    three: [snapshot("2026-08-31", 300, 100, 250, 200), snapshot("2026-09-30", 280), snapshot(asOf, 260)],
    five: [snapshot("2026-11-01", 500, 100, 400, 350), snapshot(asOf, 250)],
    ten: [snapshot("2026-11-02", 1000, 100, 800, 600), snapshot("2026-11-03", 1000, 100, null, 600)],
    noPurchase: [snapshot(base, 100, null)],
    excluded: [snapshot(base, 100, 50, 90, 70), snapshot(asOf, 80)],
  };
  const result = buildLimitForecastCheck(limitCards, snapshotCards, asOf, 91, (id) => id === "excluded");
  assert.strictEqual(result.missingOnBaseDate, 2);
  assert.strictEqual(result.forecastHorizon.horizonDays, 91);
  assert.strictEqual(result.after30Days.horizonDays, 30);
  const bands = result.forecastHorizon.bands;
  assert.deepStrictEqual(bands.map((band) => band.ratioMin), [0, 2, 3, 5, 10]);
  assert.deepStrictEqual(bands.map((band) => band.ratioMaxExclusive), [2, 3, 5, 10, null]);
  assert.deepStrictEqual(bands.map((band) => band.pending), [0, 1, 0, 1, 1]);
  assert.deepStrictEqual(bands.map((band) => band.missingOnDueDate), [0, 0, 1, 0, 0]);
  assert.deepStrictEqual(bands.map((band) => band.missingForecast), [1, 0, 0, 0, 1]);
  assert.strictEqual(bands[3].medianForecastChangePct, null);
  assert.deepStrictEqual(bands[1], {
    ratioMin: 2, ratioMaxExclusive: 3, observations: 2, pending: 1, missingOnDueDate: 0, missingForecast: 0,
    medianForecastChangePct: -10, medianStressChangePct: -30,
    medianActualChangePct: -30, lowerQuartileActualChangePct: -40, actualBelowStressPct: 50,
  });
  const interim = result.after30Days.bands;
  assert.strictEqual(interim[1].observations, 2);
  assert.strictEqual(interim[1].missingOnDueDate, 1);
  assert.strictEqual(interim[1].medianForecastChangePct, -5);
  assert.strictEqual(interim[1].medianActualChangePct, -15);
  assert.strictEqual(interim[1].lowerQuartileActualChangePct, -17.5);
  assert.strictEqual(interim[1].actualBelowStressPct, 0);
  assert.strictEqual(interim[3].medianActualChangePct, -50);
  assert.strictEqual(interim[3].actualBelowStressPct, 100);
  assert.strictEqual(interim[4].pending, 1);
}

{
  const base = "2026-12-01";
  const oldRow = model.encodeSnapshot({ date: "2026-11-30", marketPrice: 100, purchasePrice: 50 });
  const baseRow = model.encodeSnapshot({ date: base, marketPrice: 100, purchasePrice: 50 });
  const savedRow = baseRow.slice();
  const missingRow = baseRow.slice();
  const history = { schema: model.SNAPSHOT_SCHEMA, cards: { saved: [oldRow.slice(), savedRow], missing: [missingRow] } };
  const limitCards = {
    saved: { clean: [
      { date: oldRow[0], signals: { forecastPrice: 70, stressPrice: 50 } },
      { date: base, signals: { forecastPrice: 90, stressPrice: 75 } },
    ] },
    missing: { clean: [{ date: oldRow[0], signals: { forecastPrice: 70, stressPrice: 50 } }],
      scratch: [{ date: base, signals: { forecastPrice: 70, stressPrice: 50 } }] },
  };
  assert.strictEqual(appendLimitForecasts(history, limitCards, base), true);
  assert.deepStrictEqual(history.schema, [...model.SNAPSHOT_SCHEMA, "forecastPrice", "stressPrice",
    "marketTemperature", "officialReprint", "gemRatePsa10Increase30PerTrade", "limitForecastHorizonDays"]);
  assert.deepStrictEqual(history.cards.saved[0], oldRow);
  assert.deepStrictEqual(savedRow, [...baseRow, 90, 75]);
  assert.deepStrictEqual(missingRow, [...baseRow, null, null]);
  assert.deepStrictEqual(model.decodeSnapshot(savedRow), model.decodeSnapshot(baseRow));
  limitCards.saved.clean[1].signals.forecastPrice = 120;
  assert.strictEqual(appendLimitForecasts(history, limitCards, base), false);
  assert.deepStrictEqual(savedRow, [...baseRow, 90, 75]);

  // On maturity the clean entry is already outside the short history, but the saved forecast is still usable.
  const due = "2027-03-02";
  history.cards.saved.push(model.encodeSnapshot({ date: due, marketPrice: 70 }));
  const before = buildLimitForecastCheck({}, history.cards, "2027-03-01", 91);
  assert.strictEqual(before.forecastHorizon.bands[1].pending, 1);
  const mature = buildLimitForecastCheck({}, history.cards, due, 91);
  assert.deepStrictEqual(mature.forecastHorizon.bands[1], {
    ratioMin: 2, ratioMaxExclusive: 3, observations: 1, pending: 0, missingOnDueDate: 0, missingForecast: 2,
    medianForecastChangePct: -10, medianStressChangePct: -25,
    medianActualChangePct: -30, lowerQuartileActualChangePct: -30, actualBelowStressPct: 100,
  });
  assert.strictEqual(mature.after30Days.bands[1].observations, 0);
}

function unsafe(value) {
  if (typeof value === "number") return !Number.isFinite(value);
  if (Array.isArray(value)) return value.some(unsafe);
  if (value && typeof value === "object") return Object.values(value).some(unsafe);
  return false;
}

const forecast = model.standardForecast({
  marketPrice: 100000, purchasePrice: 50000, change30: -5,
  floorScore: 72, demandScore: 78, psaRate: 0.7, psaTx30: 20,
});
assert(forecast.central > 0);
assert(forecast.bearish <= forecast.central);
assert(forecast.central <= forecast.bullish);

const initial = model.encodeSnapshot({
  date: "2026-01-01", marketPrice: 100000, purchasePrice: 50000, psaRate: 0.7,
  lowerGradePrice: 37500, gradingFee: 13000, saleFeeRate: 10, saleExtraCost: 0,
  forecastBearish: 90000, forecastCentral: 105000, forecastBullish: 115000,
  floorScore: 72, demandScore: 78, futureScore: 70, exitScore: 75, qualityScore: 73,
  verdict: "GO", supportConfirmed: true, supportCloseLow: 88000, supportCloseHigh: 92000,
  supportInstantLow: 85000, supportInstantHigh: 90000, buybackRatio: 0.85, lockDays: 91,
  expectedProfit: 20000, expectedRoi: 31, predictedDirection: "上昇", dataCompleteness: "高",
});
const future = model.encodeSnapshot({
  date: "2026-01-08", marketPrice: 108000, purchasePrice: 50000, psaRate: 0.7,
  lowerGradePrice: 37500, gradingFee: 13000, saleFeeRate: 10, saleExtraCost: 0,
  buybackRatio: 0.83,
});
const outcome = model.buildOutcome(initial, future, 7);
assert.strictEqual(outcome.directionMatched, true);
assert.strictEqual(outcome.rangeHit, true);
assert.strictEqual(outcome.supportBroken, false);
assert.strictEqual(outcome.buybackMaintained, true);
assert(Number.isFinite(outcome.reevaluatedExpectedProfit));
assert(Number.isFinite(outcome.predictionErrorPct));
assert(Number.isFinite(outcome.baselineErrorPct));

const actual = model.actualProfit({ grade: "PSA10", salePrice: 108000 }, initial);
assert(Number.isFinite(actual.realizedProfit));
assert.strictEqual(model.actualProfit({ grade: "", salePrice: 108000 }, initial), null);

assert.strictEqual(model.goConfidence({ verdict: "GO", floorScore: 70, demandScore: 75, floorState: "形成中", demandLabel: "強い" }), "GO・確認済み");
assert.strictEqual(model.goConfidence({ verdict: "GO", floorScore: null, demandScore: 75, floorState: "蓄積中", demandLabel: "強い" }), "暫定GO");
assert.strictEqual(model.goConfidence({ verdict: "GO", floorScore: 70, demandScore: 75, floorState: "下値割れ", demandLabel: "強い" }), "GO・高リスク");

const missing = model.buildOutcome(
  model.encodeSnapshot({ date: "2026-01-01", marketPrice: 100000, purchasePrice: 50000 }),
  model.encodeSnapshot({ date: "2026-01-08", marketPrice: 90000 }),
  7
);
assert.strictEqual(missing.reevaluatedExpectedProfit, null);
assert.strictEqual(missing.supportBroken, null);

const aggregate = model.aggregate([outcome, missing]);
assert.strictEqual(aggregate.evaluated, 2);
assert(Number.isFinite(aggregate.predictionErrorMedian));

for (const result of [forecast, outcome, actual, missing, aggregate]) assert.strictEqual(unsafe(result), false);

console.log(JSON.stringify({ forecast, outcome, actual, aggregate }, null, 2));
