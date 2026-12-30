const { readHistory } = require('./history_partitions');
const fs = require("node:fs");
const path = require("node:path");
const model = require("../floor-learning-model");
const { DAYS, quantile } = require("../return-horizon-model");
const { lockDays } = require("../psa-plan-model");
const { dailyRows } = require("./build_psa10_period_statistics");

const ROOT = path.join(__dirname, "..");
const DAY = 86400000;
const BASE_DAYS = 90;
const TEMPERATURE_LOOKBACK = 7;
const TARGET = 0.25;
const dateOf = day => new Date(day * DAY).toISOString().slice(0, 10);
const dayOf = date => Date.parse(date + "T00:00:00Z") / DAY;
const read = (file, fallback) => {
  const target = path.join(ROOT, file);
  return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, "utf8")) : fallback;
};

function returnDays(services) {
  const plans = (services?.plans || []).map(lockDays).filter(Number.isSafeInteger);
  return [...new Set([...DAYS, ...plans])].sort((a, b) => a - b);
}

function horizonDays(services) {
  const base = returnDays(services);
  return [...new Set([...base, ...base.map(days => days + model.DEFAULT_SALE_DAYS)])].sort((a, b) => a - b);
}

function summarizeTemperature(changes) {
  if (changes.length < model.MIN_PAIRS) return null;
  const medianPct = quantile(changes, 0.5);
  return { key: model.classifyTemperature(medianPct), medianPct,
    risingPct: 100 * changes.filter(change => change > 0).length / changes.length, cards: changes.length };
}

function temperaturesFor(changesByDay, days) {
  const result = new Map();
  for (const day of days) {
    const changes = new Map();
    for (let offset = 0; offset < TEMPERATURE_LOOKBACK; offset++) {
      for (const [id, change] of changesByDay.get(day - offset) || []) {
        if (!changes.has(id)) changes.set(id, change);
      }
      if (changes.size >= model.MIN_PAIRS) {
        result.set(day, { ...summarizeTemperature([...changes.values()]), days: offset + 1 });
        break;
      }
    }
  }
  return result;
}

function summarizeRates(pairs) {
  const relativeToAverage = pairs.map(pair => pair[0]).filter(Number.isFinite);
  const provisional = relativeToAverage.length < model.MIN_PAIRS;
  const nowProvisional = pairs.length < model.MIN_PAIRS;
  return { k_c: provisional ? model.PRIOR.k_c : -quantile(relativeToAverage, 0.5),
    k_f: provisional ? model.PRIOR.k_f : -quantile(relativeToAverage, TARGET),
    k_now: nowProvisional ? model.PRIOR.k_now : -quantile(pairs.map(pair => pair[1]), TARGET),
    pairs: relativeToAverage.length, nowPairs: pairs.length, provisional, nowProvisional };
}

function summarizeGroup(pairs) {
  return { all: summarizeRates(pairs), bands: model.RATIO_BANDS.map((ratioMin, index) => ({
    ratioMin, ratioMaxExclusive: model.RATIO_BANDS[index + 1] ?? null,
    ...summarizeRates(pairs.filter(pair => model.ratioBand(pair[2]) === index)),
  })) };
}

function calibrate({ history, cards, updatedAt, days = DAYS, isExcluded = () => false, previous }) {
  const asOf = dayOf(updatedAt);
  if (!Number.isSafeInteger(asOf)) throw Error("Invalid floor calibration date");
  const historyDays = [...new Set((history.dates || []).map(dayOf))]
    .filter(day => Number.isSafeInteger(day) && day <= asOf).sort((a, b) => a - b);
  const baseDays = new Map(days.map(horizon => [horizon,
    new Set(historyDays.filter(day => day <= asOf - horizon).slice(-BASE_DAYS))]));
  const earliestBase = Math.min(asOf, ...[...baseDays.values()].map(dates => dates.values().next().value ?? asOf));
  const changesByDay = new Map();
  const samples = new Map(days.map(horizon => [horizon, []]));
  const averages = {};

  for (const card of cards) {
    const id = String(card.id);
    if (card.identityReviewRequired || isExcluded(id)) continue;
    const daily = new Map(dailyRows(history.cards?.[id], card)
      .map(row => [dayOf(row[0]), row]).filter(([day]) => day <= asOf).sort(([a], [b]) => a - b));
    const sequence = [...daily];
    let start = 0, sum = 0, currentSum = 0, currentCount = 0, fairSum = 0, fairCount = 0;
    for (const [index, [day, row]] of sequence.entries()) {
      const price = row[2];
      sum += price;
      if (day > asOf - model.AVERAGE_DAYS) {
        currentSum += price;
        currentCount++;
      }
      if (day > asOf - model.FAIR_DAYS) {
        fairSum += price;
        fairCount++;
      }
      while (sequence[start][0] <= day - model.AVERAGE_DAYS) sum -= sequence[start++][1][2];
      if (day >= earliestBase - TEMPERATURE_LOOKBACK + 1) {
        const monthAgo = daily.get(day - 30);
        if (monthAgo) {
          if (!changesByDay.has(day)) changesByDay.set(day, []);
          changesByDay.get(day).push([id, 100 * (price / monthAgo[2] - 1)]);
        }
      }
      const observations = index - start + 1;
      const average = observations >= model.MIN_AVERAGE_DAYS ? Math.round(sum / observations * 100) / 100 : null;
      const raw = row[1];
      const ratio = raw > 0 ? price / raw : null;
      for (const horizon of days) {
        if (!baseDays.get(horizon).has(day)) continue;
        const later = daily.get(day + horizon)?.[2];
        if (later > 0) samples.get(horizon).push([average === null ? null : later / average - 1, later / price - 1, ratio, day, later, price, average]);
      }
    }
    if (currentCount >= model.MIN_AVERAGE_DAYS) averages[id] = [Math.round(currentSum / currentCount * 100) / 100, currentCount,
      ...(fairCount >= model.MIN_FAIR_DAYS ? [Math.round(fairSum / fairCount)] : [])];
  }

  const temperatures = temperaturesFor(changesByDay, [...new Set([...historyDays, asOf])]);
  const out = { version: model.VERSION, updatedAt, minimumPairs: model.MIN_PAIRS, averageDays: model.AVERAGE_DAYS,
    minimumObservationDays: model.MIN_AVERAGE_DAYS, baseDays: BASE_DAYS, targetBelowFloorPct: 100 * TARGET,
    prior: model.PRIOR, temperature: temperatures.get(asOf) || null,
    method: "国内PSA10日次観測の基準日・満期日を照合。長い平均が30観測日未満の組は現値基準のk_nowだけに使用。kは割合、底割れは百分率。",
    horizons: {}, averages };
  const priorDay = previous?.version === model.VERSION ? dayOf(previous.updatedAt) : NaN;
  for (const [horizon, pairs] of samples) {
    const period = out.horizons[horizon] = { ...summarizeGroup(pairs),
      temperatures: Object.fromEntries(Object.keys(model.TEMPERATURE_LABELS).map(key =>
        [key, summarizeGroup(pairs.filter(pair => temperatures.get(pair[3])?.key === key))])) };
    if (priorDay === asOf && previous.horizons[horizon]?.dailyFloorCheck) {
      period.dailyFloorCheck = previous.horizons[horizon].dailyFloorCheck;
      continue;
    }
    // Score newly matured pairs with rates available before their outcome date.
    let checked = 0, belowFloor = 0, belowAverageFloor = 0;
    for (const [, , ratio, day, actual, current, average] of pairs) {
      if (average === null || !(day + horizon > priorDay)) continue;
      const rates = model.resolve(previous, horizon, ratio, temperatures.get(day)?.key ?? null);
      checked++;
      if (actual < model.predict(current, average, rates).bearishPrice) belowFloor++;
      if (actual < average * (1 - rates.k_f)) belowAverageFloor++;
    }
    period.dailyFloorCheck = { calibratedOn: Number.isSafeInteger(priorDay) ? dateOf(priorDay) : null,
      pairs: checked, belowFloorPct: checked ? 100 * belowFloor / checked : null,
      belowAverageFloorPct: checked ? 100 * belowAverageFloor / checked : null, targetPct: 100 * TARGET };
  }
  return { calibration: out, temperature: temperatures.get(asOf)?.key ?? null };
}

function buildFloorCalibration(cards, updatedAt, services, isExcluded, history = readHistory(ROOT, 'work/market_stability_history.json')) {
  const file = path.join(ROOT, "data", "floor-calibration.json");
  const previous = read("data/floor-calibration.json", null);
  const result = calibrate({ cards, updatedAt, days: horizonDays(services), isExcluded, previous, history });
  fs.writeFileSync(file + ".tmp", JSON.stringify(result.calibration), "utf8");
  fs.renameSync(file + ".tmp", file);
  return result;
}

module.exports = { calibrate, buildFloorCalibration, returnDays, horizonDays, summarizeRates, summarizeTemperature };
