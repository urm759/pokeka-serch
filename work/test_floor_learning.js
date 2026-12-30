'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const floor = require('../floor-learning-model');
const { calibrate, horizonDays, summarizeRates, summarizeTemperature } = require('./floor_calibration');
const { appendLimitForecasts, buildLimitForecastCheck, recordFloorFeatures } = require('./build_market_backtest');
const { SNAPSHOT_SCHEMA, encodeSnapshot } = require('../backtest-model');

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
const day = index => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
const repeat = (count, item) => Array.from({ length: count }, () => item);

for (const [value, key] of [[-5.01, 'down'], [-5, 'down'], [-4.99, 'normal'], [4.99, 'normal'], [5, 'up'], [5.01, 'up'], [null, null]]) {
  assert.equal(floor.classifyTemperature(value), key);
}
assert.equal(summarizeTemperature(repeat(299, 10)), null);
assert.deepEqual(summarizeTemperature([...repeat(150, -10), ...repeat(150, 0)]),
  { key: 'down', medianPct: -5, risingPct: 0, cards: 300 });
close(summarizeTemperature([...repeat(225, 5), ...repeat(75, -1)]).risingPct, 75);
assert.deepEqual([1.99, 2, 3, 5, 10, null].map(floor.ratioBand), [0, 1, 2, 3, 4, -1]);
const nineteen = summarizeRates(repeat(299, [-0.01, 0.01]));
assert.deepEqual(nineteen, { k_c: 0.12, k_f: 0.23, k_now: 0, pairs: 299, nowPairs: 299, provisional: true, nowProvisional: true });
const onlyCurrent = summarizeRates(repeat(300, [null, -0.2]));
assert.deepEqual([onlyCurrent.k_f, onlyCurrent.pairs, onlyCurrent.nowPairs, onlyCurrent.nowProvisional], [0.23, 0, 300, false]);
close(onlyCurrent.k_now, 0.2);
const learned = summarizeRates([...repeat(75, [-0.4, -0.6]), ...repeat(75, [-0.2, -0.2]),
  ...repeat(75, [0.1, 0.2]), ...repeat(75, [0.3, 0.4])]);
close(learned.k_c, 0.05);
close(learned.k_f, 0.25);
close(learned.k_now, 0.3);
assert.equal(learned.provisional, false);
const rising = summarizeRates(repeat(300, [0.08, 0.05]));
close(rising.k_c, -0.08);

const group = (all, bands = []) => ({ all, bands });
const calibration = { temperature: { key: 'down' }, horizons: {
  42: group(learned), 91: { ...group(learned, [rising]), temperatures: { down: group({ ...rising, pairs: 299 }, [rising]) } },
  98: { ...group(learned, [learned]), temperatures: { down: group(rising, [learned, nineteen]) } },
  119: group(nineteen),
} };
assert.deepEqual(horizonDays({ plans: [{ calendarDays: 84 }, { calendarDays: 140 }] }), [42, 49, 91, 98, 119, 126, 147, 154]);
assert.equal(floor.resolve(calibration, 98, 1.9).k_f, learned.k_f, 'temperature band reaches threshold');
assert.equal(floor.resolve(calibration, 98, 2).k_f, rising.k_f, 'small temperature band uses all ratios in that temperature');
assert.equal(floor.resolve(calibration, 91, 1.9).k_f, rising.k_f, 'small temperature group uses the market-wide band');
assert.equal(floor.resolve(calibration, 91, 1.9).temperatureLearning, true);
assert.equal(floor.resolve(calibration, 98, 4).temperatureLearning, false);
assert.equal(floor.resolve(calibration, 98, 1.9, null).temperatureLearning, true);
const shorter = floor.resolve(calibration, 154, 4);
assert.deepEqual([shorter.horizonDays, shorter.requestedDays, shorter.provisional, shorter.periodShortage], [98, 154, true, true]);
assert.equal(floor.resolve(calibration, 98, 4).periodShortage, false);
assert.equal(floor.resolve({ horizons: { 42: group(learned) } }, 154).horizonDays, 91);
assert.equal(floor.resolve(calibration, 36).horizonDays, 36, 'short plans cannot use a longer learned period');
assert.equal(floor.resolve(calibration, 36).k_f, 0.23);

const rates = { k_c: 0.12, k_f: 0.23, k_now: 0.2 };
assert.deepEqual(floor.predict(11000, 10000, rates), { centralPrice: 8800, bearishPrice: 7700, floorBasis: 'average' });
assert.deepEqual(floor.predict(7000, 10000, rates), { centralPrice: 7000, bearishPrice: 5600, floorBasis: 'current' });
assert.deepEqual(floor.predict(7000, 10000, { k_c: 0.12, k_f: 0.23, k_now: -0.1 }),
  { centralPrice: 7000, bearishPrice: 7000, floorBasis: 'central' });
assert.equal(floor.observationAverage({ averages: { a: [1000, 29] } }, 'a'), null);

const history = { dates: Array.from({ length: 142 }, (_, i) => day(i)), cards: {} };
const cards = [{ id: 'good' }, { id: 'excluded' }, { id: 'missing' }];
const rows = history.dates.map((date, index) => [date, 50, index === 141 ? 80 : 100]);
history.cards.good = rows;
history.cards.excluded = rows;
history.cards.missing = rows.slice(0, 29);
const input = { history, cards, updatedAt: day(141), days: [4, 112, 113], isExcluded: id => id === 'excluded' };
const current = calibrate(input).calibration;
assert.deepEqual(current.averages, { good: [99.86, 142, 99] }, 'the fair price is the average of the last 30 days, today included');
assert.equal(floor.fairPrice(current, 'good'), 99);
assert.equal(floor.fairPrice(current, 'missing'), null);
assert.equal(floor.fairPrice(null, 'good'), null);
{
  // 40 old observations and only 14 (then 15) within the last 30 days.
  const sparse = recent => calibrate({ ...input, cards: [{ id: 'few' }],
    history: { ...history, cards: { few: [...rows.slice(0, 40), ...rows.slice(142 - recent)] } } }).calibration;
  assert.equal(sparse(14).averages.few.length, 2, 'too few recent observations give no fair price');
  assert.equal(floor.fairPrice(sparse(14), 'few'), null);
  assert.equal(floor.fairPrice(sparse(15), 'few'), 99);
}
assert.equal(current.horizons[4].all.pairs, 90, 'count the last 90 eligible base dates');
assert.equal(current.horizons[112].all.pairs, 1, 'the 30th observation is the first eligible base');
assert.equal(current.horizons[113].all.pairs, 0, '29 prior observations do not suffice');
const previous = calibrate({ ...input, updatedAt: day(140) }).calibration;
const checked = calibrate({ ...input, previous }).calibration.horizons[112].dailyFloorCheck;
assert.equal(checked.pairs, 1);
assert.equal(checked.belowFloorPct, 0);
assert.equal(checked.targetPct, 25);
history.cards.good = rows.filter(row => row[0] !== day(141));
assert.equal(calibrate(input).calibration.horizons[112].all.pairs, 0, 'no observation on the exact due date');
const temperatureCards = Array.from({ length: 300 }, (_, id) => ({ id }));
const temperatures = { dates: [day(0), day(30), day(31)], cards: Object.fromEntries(temperatureCards.map(c => [c.id, [[day(0), 50, 100], [day(30), 50, 95]]])) };
const temperature = calibrate({ history: temperatures, cards: temperatureCards, updatedAt: day(31), days: [42] }).calibration.temperature;
assert.equal(temperature.key, 'down');
assert.equal(temperature.days, 2, 'sparse days use distinct cards from recent days');

const gemRate = { cards: { good: ['id', 110, 130, day(30), 'source'] },
  population: { cards: { good: [2, day(0), 30, [null, [day(0), 100, 120, 2], [day(0), 100, 120, 2], [day(0), 100, 120, 2]]] } } };
const saved = encodeSnapshot({ date: day(30), marketPrice: 100, purchasePrice: 50 });
recordFloorFeatures(saved, { id: 'good', identityKey: 'id', p10tv30: 5, officialReprint: { confirmed: false } }, 'down', gemRate, day(30));
const signals = { forecastPrice: 90, stressPrice: 80, forecastHorizonDays: 98 };
const snapshotHistory = { cards: { good: [saved] } };
appendLimitForecasts(snapshotHistory, { good: { clean: [{ date: day(30), signals }] } }, day(30));
assert.deepEqual(saved.slice(SNAPSHOT_SCHEMA.length), [90, 80, 'down', false, 2, 98]);
recordFloorFeatures(saved, { id: 'good' }, 'up', {}, day(30));
assert.deepEqual(saved.slice(SNAPSHOT_SCHEMA.length), [90, 80, 'down', false, 2, 98]);
assert.equal(buildLimitForecastCheck({}, snapshotHistory.cards, day(30), 91).forecastHorizon.bands[1].pending, 0);
const absent = encodeSnapshot({ date: day(30) });
recordFloorFeatures(absent, { id: 'good', identityKey: 'id', p10tv30: 0 }, null, gemRate, day(30));
assert.deepEqual(absent.slice(SNAPSHOT_SCHEMA.length), [null, null, null, null, null, null]);

const app = fs.readFileSync('app.js', 'utf8').replace(/\r\n/g, '\n');
const sourceOf = name => {
  const start = app.indexOf('function ' + name + '(');
  return app.slice(start, app.indexOf('\nfunction ', start + 1));
};
const context = vm.createContext({ floorLearningModel: floor, FORECAST_HORIZON_DAYS: 91,
  state: { lockDays: 91, efficiencySaleDays: 7, floorCalibration: { ...calibration, version: floor.VERSION, averages: { good: [10000, 200] } } },
  marketModel: {
    evaluateDowntrendRegime: () => ({ active: true, maxCentralPrice: 1000, reasons: [] }),
    supplyStressPrice: () => ({ price: 500, legacy: true }),
  },
  sourceAgeDays: () => 0, releaseMaturityFromOfficial: () => ({ ageYears: 0, score: 50 }),
  buildOverallAssessment: card => ({ score: card.futurePriceForecast.score }),
  fmt: new Intl.NumberFormat('ja-JP'),
});
vm.runInContext(['clamp', 'roundToStep', 'legacyFuturePrices', 'floorCalibrationForPlan', 'floorDescription', 'forecastDownsideScore',
  'forecastPeriodMismatch', 'forecastPeriodWarning', 'buildFuturePriceForecast', 'buildSupplyStress']
  .map(sourceOf).join('\n'), context);
const card = { id: 'good', price: 5000, psa10: 20000, buybackShops: 0, saleTx30d: 1, psaTx30d: 1,
  supplyLifecycle: { forecastPenaltyPct: 99 } };
const forecast = context.buildFuturePriceForecast(card, { ten: 1, w30: { d10: 100 } }, null);
assert.equal(forecast.horizonDays, 98, 'use lock plus selling days');
assert.equal(forecast.predictedPrice, Math.min(20000, 10000 * (1 - rising.k_c)));
assert.equal(context.buildSupplyStress({ futurePriceForecast: forecast, supplyPipeline: { reservePipeline: true } }).price, forecast.bearishPrice);
assert.match(context.floorDescription(forecast), /200日平均 ¥10,000.*300組.*長い平均から/);
assert.equal(context.forecastPeriodMismatch(forecast), false, 'the matching priority/XP period qualifies regardless of 91-day lock');
const originalCalibration = context.state.floorCalibration;
const gateCard = { ...card, psa10: 12000 };
const gateForecast = context.buildFuturePriceForecast(gateCard, { ten: 1, w30: { d10: 100 } }, null);
context.state.floorCalibration = null;
const legacy = context.buildFuturePriceForecast(gateCard, { ten: 1, w30: { d10: 100 } }, null);
context.state.floorCalibration = originalCalibration;
assert.notEqual(legacy.score, gateForecast.score);
assert.equal(gateForecast.currentMarketQualityScore(), legacy.score, 'preserve the quality gate for the current-price search cap');
context.state.lockDays = 147;
const value = context.buildFuturePriceForecast(card, null, null);
assert.equal(value.horizonDays, 98);
assert.equal(context.forecastPeriodMismatch(value), true);
assert.match(context.forecastPeriodWarning(value), /154日.*98日.*仮・期間不足/);
assert.match(context.floorDescription(value), /仮・期間不足/);
const missing = context.buildFuturePriceForecast({ ...card, id: 'missing' }, null, null);
assert.equal(missing.horizonDays, 91);
assert.equal(context.floorDescription(missing), '平均なし');
assert.equal(context.buildSupplyStress({ futurePriceForecast: missing }).legacy, true);
console.log('PASS floor learning, date coverage, temperature and ratio bands, period fallback, forecast formula and snapshot compatibility');
