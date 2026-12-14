const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DAYS, resolve } = require('../return-horizon-model');
const { SNAPSHOT_SCHEMA } = require('../backtest-model');
const { summarizeCalibration, compareForecasts, compareSelections, referenceTrial, withTrialApproval, checkpointSchedule } = require('./horizon_compare');

const calibrationFile = path.join(__dirname, '..', 'data/return-horizon-calibration.json');
const savedBytes = fs.readFileSync(calibrationFile);
const evidence = { cards: 40, pairs: 80, originDates: 3, firstOrigin: '2026-08-16', lastOutcome: '2026-12-15',
  centralRatio: 0.9, bearishRatio: 0.55, enoughIndependentEvidence: true };
const calibration = { productionApproved: false, horizons: {
  91: { all: { ...evidence, originDates: 30, lastOutcome: '2026-12-15' } },
  119: { all: evidence, under30k: evidence, '30to100k': { ...evidence, enoughIndependentEvidence: false } },
} };
const snapshot = JSON.stringify(calibration);
const state = { fee: 12000, lockDays: 119, returnCalibration: calibration };
const api = { state, buildReturnPeriodTrial(card, days, fee, purchasePrice) {
  assert.equal(fee, 12000);
  assert.equal(purchasePrice, 8000);
  assert.notEqual(state.returnCalibration, calibration);
  const trial = resolve({ currentPrice: card.psa10, days, calibration: state.returnCalibration });
  return { ...trial, ...(trial.available && { limit: { economicMaxPrice: 11000 }, centralProfit: 4000, stressProfit: -3000 }) };
} };
assert.equal(resolve({ currentPrice: 20000, days: 119, calibration }).approved, false);
assert.deepEqual(referenceTrial(api, { psa10: 20000 }, 119, 8000),
  { available: true, approvedInTrial: true, centralTargetCap: 11000, expectedProfit: 4000, stressProfit: -3000 });
assert.equal(referenceTrial(api, { psa10: 40000 }, 119, 8000).approvedInTrial, false);
assert.equal(referenceTrial(api, { psa10: 20000 }, 147, 8000).available, false);
assert.throws(() => withTrialApproval(state, () => {
  state.returnCalibration.horizons[119].all.centralRatio = 100;
  throw Error('fixture');
}), /fixture/);
assert.equal(state.returnCalibration, calibration);
assert.equal(JSON.stringify(calibration), snapshot);
assert.deepEqual(fs.readFileSync(calibrationFile), savedBytes);

const summary = summarizeCalibration(calibration);
assert.equal(summary.length, DAYS.length * 4);
const all119 = summary.find(row => row.days === 119 && row.band === 'all');
assert.equal(all119.lastOrigin, '2026-08-18');
assert.equal(all119.calendarSpanDays, 3);
assert.equal(all119.reaches30OriginDates, false);
assert.equal(all119.reaches91DayOriginCount, false);
assert.equal(summary.find(row => row.days === 147 && row.band === 'all').central, null);

const schema = [...SNAPSHOT_SCHEMA, 'forecastPrice', 'limitForecastHorizonDays'];
function origin(date, fields = {}) {
  const row = { date, marketPrice: 100, purchasePrice: 40, lockDays: 91, forecastCentral: 90, ...fields };
  return schema.map(key => row[key] ?? null);
}
const history = { schema, cards: {
  a: [origin('2026-08-31'), origin('2026-09-01', { forecastPrice: 70, limitForecastHorizonDays: 91 }),
    origin('2026-09-02'), origin('2026-09-04'), origin('2027-01-05')],
  b: [origin('2026-09-01', { forecastCentral: 80, forecastPrice: 70 })],
  c: [origin('2026-09-01', { forecastPrice: 70, limitForecastHorizonDays: 42 })],
  d: [origin('2026-09-01', { lockDays: 42, forecastCentral: 100 })],
  e: [origin('2026-09-01', { purchasePrice: null })],
  f: [{ date: '2026-09-01', marketPrice: 100, purchasePrice: 100, lockDays: 91, forecastCentral: 90 }],
} };
const actual = { dates: ['2026-08-16', '2026-08-17', '2026-12-29', '2026-12-30', '2026-12-31'], cards: {
  a: [['2026-12-28', 500, 500], ['2026-12-29', 10, 60], ['2026-12-31', 10, 200], ['2027-01-01', 10, 300]],
  b: [['2026-12-29', 99, 100]],
  f: [['2026-12-29', 100, 80]],
} };
const early = compareForecasts(history, actual, '2026-12-28');
assert.equal(early.standard.matched, 0, 'saved outcome cannot be used before the exact due date');
assert.equal(early.standard.pending, 6);
assert.equal(early.standard.missingOnDueDate, 0);
const result = compareForecasts(history, actual, '2026-12-30');
const band = result.standard.bands[1];
assert.equal(band.matched, 2);
assert.equal(band.medianActualChangePct, -20);
assert.equal(band.lowerQuartileActualChangePct, -30);
assert.equal(band.medianActualMinusForecastPp, -5);
assert.equal(band.missingOnDueDate, 2, 'neighboring observations cannot fill an exact-date gap');
assert.equal(band.pending, 1);
assert.equal(result.standard.matched, 3);
assert.equal(result.standard.missingOriginInputs, 1);
assert.equal(result.standard.otherHorizon, 1);
assert.equal(result.operational.matched, 1);
assert.equal(result.operational.unknownHorizon, 1, 'do not infer operational horizon from standard lock days');
assert.equal(result.operational.otherHorizon, 1);
assert.equal(result.standard.byDueDate[0].cumulativeForecastCount, 4);
assert.equal(result.standard.byDueDate.at(-1).dueDate, '2027-01-01');
assert.equal(JSON.stringify(result), JSON.stringify(compareForecasts(history, actual, '2026-12-30')));
const archive = { schema, cards: {
  a: [origin('2026-09-01', { forecastCentral: 10 }), origin('2026-09-03')],
} };
const withArchive = compareForecasts(history, actual, '2026-12-31', archive);
assert.equal(withArchive.archivedOriginRows, 1);
assert.equal(withArchive.standard.bands[1].matched, 3);
assert.equal(withArchive.standard.bands[1].medianActualMinusForecastPp, 20,
  'current forecast wins the overlap and saved archive fills past retention');
assert.throws(() => compareForecasts(history, actual, '2026-12-31', { ...archive, schema: [] }), /schemas differ/);

const before = [{ id: 'a', operationalCap: 3000 }, { id: 'b', operationalCap: 4500 }, { id: 'c', operationalCap: null }];
const after = [{ id: 'a', operationalCap: 1000 }, { id: 'b', operationalCap: 5000, verdict: 'GO' }, { id: 'd', operationalCap: 9000 }];
assert.deepEqual(compareSelections(before, after), {
  candidates: 3, go: 1, candidateIdsEqual: false, medianOperationalCap: 5000,
  operationalCapMedianDifference: 1250, medianPairedOperationalCapDelta: -750,
  pairedCaps: 2, lower: 1, higher: 1,
});
const schedule = checkpointSchedule(actual, result);
assert.equal(schedule[0].standardForecastCountDue, 4);
assert.equal(schedule[1].standardForecastCountDue, 6);
assert.equal(schedule[1].calibrationOriginDateCeilings[119].possibleFromSavedObservationDates, 2);
console.log('Horizon compare: in-memory approval, independent evidence, date boundaries, missing observations and reproducibility passed');
