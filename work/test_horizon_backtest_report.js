const assert = require('node:assert/strict');
const { args, bucket, marketByCard, forecastReport, calibrationEvidence, evaluateAtDays, compareEvaluation, render } = require('./horizon_backtest_report');

assert.deepEqual([1.99, 2, 2.99, 3, 4.99, 5, 9.99, 10].map(bucket), [0, 1, 1, 2, 2, 3, 3, 4]);
assert.equal(bucket(0), -1);
assert.equal(bucket(NaN), -1);
assert.throws(() => args(['--asof', '2026-02-30']), /実在/);
assert.throws(() => args(['--horizon', '91']), /119/);
assert.equal(args(['--horizon', '147']).horizon, '147');

const schema = ['date', 'purchasePrice', 'marketPrice', 'forecastCentral', 'forecastBearish', 'lockDays', 'forecastPrice', 'stressPrice', 'limitForecastHorizonDays'];
const row = (date, overrides = {}) => {
  const values = { date, purchasePrice: 50, marketPrice: 100, forecastCentral: 90, forecastBearish: 70, lockDays: 91, ...overrides };
  return schema.map(key => values[key] ?? null);
};
const pre = { version: 3, schema: schema.slice(0, -1), cards: {
  a: [row('2026-09-01').slice(0, -1)],
  b: [row('2026-09-02').slice(0, -1)],
  old: [row('2026-12-11', { forecastPrice: 80 }).slice(0, -1)],
} };
const checkpoint = { version: 3, schema, cards: {
  a: [row('2026-09-01', { forecastCentral: 50 })],
  post: [row('2026-12-11', { forecastPrice: 65, stressPrice: 50, limitForecastHorizonDays: 91 })],
} };
const current = { version: 3, schema, cards: {
  a: [row('2026-09-01')],
  b: [row('2026-09-02')],
  other: [row('2026-12-12', { lockDays: 119, forecastPrice: 60, limitForecastHorizonDays: 42 })],
  missing: [row('2026-09-01', { purchasePrice: null })],
} };
const history = { cards: {
  a: [['2026-12-01', 45, 80], ['2026-12-29', 40, 60], ['2026-12-29', 40, 60]],
  b: [['2026-12-02', 35, 70], ['2026-12-02', 30, 60], ['2026-12-30', null, 70]],
} };
const asOf = '2026-12-29';
const source = marketByCard(history, asOf);
const report = forecastReport([pre, checkpoint, current], source, asOf, [91, 119, 147]);
const standard = report.series['standard-before-239'];
const psa = standard.grades.psa10[1];
const raw = standard.grades.raw[1];
const near = (value, expected) => assert(Math.abs(value - expected) < 1e-10);

assert.equal(standard.eligible, 3);
assert.equal(standard.missingBase, 1);
assert.equal(report.series['standard-after-239'].eligible, 1);
assert.equal(report.series['standard-after-239'].otherDays, 1);
assert.equal(report.series['limit-before-239'].unknownDays, 1);
assert.equal(report.series['limit-after-239'].eligible, 1);
assert.equal(report.series['limit-after-239'].otherDays, 1);
assert.equal(report.series['limit-after-239'].firstSaved, '2026-12-11');
assert.equal(report.diagnostics.archiveOnlyRows, 2);
assert.equal(report.diagnostics.duplicateRows, 3);
assert.equal(report.diagnostics.differingRows, 1);
assert.equal(source.diagnostics.duplicateRows, 2);
assert.equal(source.diagnostics.conflictingDuplicates, 1);
near(psa.forecastCentralMedianPct, -10);
near(psa.forecastWeakMedianPct, -30);
assert.equal(psa.outcomes[91].matched, 1);
assert.equal(psa.outcomes[91].missing, 1);
assert.equal(psa.outcomes[119].pending, 2);
assert.equal(psa.outcomes[119].firstDue, '2026-12-30');
assert.equal(psa.outcomes[119].matched, 1);
near(psa.outcomes[119].medianPct, -40);
near(psa.outcomes[119].medianActualMinusCentralPp, -30);
assert.equal(psa.outcomes[147].pending, 3);
assert.equal(raw.forecastCentralMedianPct, null);
assert.equal(raw.missingGradeForecasts, 3);
near(raw.outcomes[119].medianPct, -20);
assert.deepEqual(standard.checkpoints[asOf][119], { total: 1, newlyDue: 1 });
assert.deepEqual(standard.checkpoints['2027-01-12'][119], { total: 2, newlyDue: 0 });

const final = '2026-12-30';
const complete = forecastReport([pre, checkpoint, current], marketByCard(history, final), final, [91, 119]);
const completedBand = complete.series['standard-before-239'].grades.psa10[1].outcomes[119];
assert.equal(completedBand.pending, 1);
assert.equal(completedBand.matched, 2);
near(completedBand.medianPct, -35);
near(completedBand.p25Pct, -37.5);
assert.equal(complete.series['standard-before-239'].grades.raw[1].outcomes[119].missing, 1);

const identified = marketByCard({ cards: {
  a: [['2026-09-01', 50, 100, null, null, null, null, null, null, null, ['stamp', 'old']],
    ['2026-12-29', 40, 80, null, null, null, null, null, null, null, ['stamp', 'new']]],
} }, asOf);
const mismatch = forecastReport([pre, checkpoint, current], identified, asOf, [91, 119]);
assert.equal(mismatch.series['standard-before-239'].grades.psa10[1].outcomes[119].versionMismatch, 1);
assert.equal(mismatch.series['standard-before-239'].grades.raw[1].outcomes[119].matched, 1);

const markdown = render({ asOf, days: [91, 119, 147], inputs: {}, marketDiagnostics: source.diagnostics,
  forecasts: report, evidence: null, evaluation: { profiles: [] } });
assert.match(markdown, /未到来 2組（2026-12-30）/);
assert.match(markdown, /2026-12-29 \| 119 \| 1（1）/);

const dated = marketByCard({ cards: { x: [['2026-09-01', 50, 100], ['2026-12-29', 40, 90]] } }, asOf);
const evidence = calibrationEvidence(dated, ['2026-09-01', asOf], { asOfDate: asOf, horizons: {} }, [91, 119]);
assert.equal(evidence[91].checkedOriginDates, 0);
assert.equal(evidence[119].checkedOriginDates, 1);
assert.equal(evidence[119].phases.unknown, 1);

const state = { lockDays: 147, efficiencySaleDays: 7, cards: [{ id: 'lower' }, { id: 'higher' }, { id: 'missing' }] };
const make = (card, finalMaxPrice, candidate, go) => ({
  ...card, candidate, buyLimits: { clean: { finalMaxPrice } }, returnForecast: { available: true },
  purchaseDecision: { verdict: go ? 'GO' : '保留' },
});
const api = {
  state,
  prepareCalculatedCards(cards) {
    if (state.lockDays === 91) return [make(cards[0], 1000, true, true), make(cards[1], 2000, true, false), cards[2]];
    assert.equal(state.lockDays, 119);
    return [make(cards[0], 500, true, false), make(cards[1], 2200, false, true), cards[2]];
  },
  cardSearchExclusions: card => card.candidate ? [] : ['条件外'],
  buildReturnPeriodTrial(card, period) {
    assert.equal(period, state.lockDays);
    return { normalLimit: card.buyLimits.clean.finalMaxPrice + 500 };
  },
};
const before = evaluateAtDays(api, 91, true);
const after = evaluateAtDays(api, 119, true);
assert.equal(state.lockDays, 147);
const compared = compareEvaluation(before, after);
assert.deepEqual(compared.candidates, [2, 1]);
assert.deepEqual(compared.go, [1, 0]);
assert.equal(compared.goExited, 1);
assert.equal(compared.candidatesExited, 1);
assert.deepEqual(compared.missingCaps, [1, 1]);
assert.equal(compared.commonCandidateCaps.delta.median, -500);
assert.equal(compared.operationalCaps.delta.median, -150);
assert.equal(compared.operationalCaps.lower, 1);
assert.equal(compared.operationalCaps.higher, 1);
assert.equal(compared.exactPeriodReferenceCaps.delta.median, -150);
console.log('Horizon backtest report: ratio boundaries, vintages, missing outcomes, origin counts and signed cap comparisons passed');
