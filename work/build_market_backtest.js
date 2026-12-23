const { readHistory } = require('./history_partitions');
const fs = require("fs");
const path = require("path");
const marketModel = require("../market-analysis.js");
const backtestModel = require("../backtest-model.js");
const gemRateModel = require("../gemrate-pop-model.js");
const { buildFloorCalibration } = require("./floor_calibration");
const psaPlanModel = require("../psa-plan-model");

const ROOT = path.join(__dirname, "..");
const HISTORY_PATH = path.join(__dirname, "market_backtest_history.json");
const LIMIT_HISTORY_PATH = path.join(ROOT, "data", "operational-limit-history.json");
const SUMMARY_PATH = path.join(ROOT, "data", "market-backtest-summary.json");
const DAY_MS = 86400000;
const MAX_DAILY_CARDS = 2500;
const HISTORY_VERSION = 3;
const LIMIT_FORECAST_COLUMNS = ["forecastPrice", "stressPrice"];
const FLOOR_FEATURE_COLUMNS = ["marketTemperature", "officialReprint", "gemRatePsa10Increase30PerTrade", "limitForecastHorizonDays"];
const HISTORY_SCHEMA = [...backtestModel.SNAPSHOT_SCHEMA, ...LIMIT_FORECAST_COLUMNS, ...FLOOR_FEATURE_COLUMNS];
const FORECAST_PRICE_INDEX = backtestModel.SNAPSHOT_SCHEMA.length;
const STRESS_PRICE_INDEX = FORECAST_PRICE_INDEX + 1;
const FLOOR_FEATURE_INDEX = STRESS_PRICE_INDEX + 1;
const LIMIT_HORIZON_INDEX = FLOOR_FEATURE_INDEX + 3;

function readJson(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return fallback; }
}

function dateOnly(value) {
  return String(value || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
}

function positive(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function daysBetween(left, right) {
  return Math.round((Date.parse(`${right}T00:00:00Z`) - Date.parse(`${left}T00:00:00Z`)) / DAY_MS);
}

const ratioBands = [0,2,3,5,10];
function forEachMarketChange(snapshots, asOf, cutoff, horizonDays, visit) {
  const prices = new Map(snapshots.map(s => [s.date,s.marketPrice]));
  for (const s of snapshots) {
    const base = Date.parse(s.date+'T00:00:00Z'), due = base + horizonDays*DAY_MS;
    if (!Number.isFinite(base) || base < cutoff || due > asOf || !(s.marketPrice > 0 && s.purchasePrice > 0)) continue;
    const dueDate = new Date(due).toISOString().slice(0,10);
    const future = prices.get(dueDate);
    visit(s, dueDate, future > 0 ? 100*(future/s.marketPrice-1) : null);
  }
}

function record91Days(samples, snapshots, asOf, cutoff) {
  forEachMarketChange(snapshots, asOf, cutoff, 91, (s, dueDate, change) => {
    const ratio = s.marketPrice/s.purchasePrice;
    const band = samples[ratioBands.findLastIndex(min => ratio >= min)];
    if (change == null) band.missing++;
    else band.values.push(change);
  });
}

function ratioSummary(samples) {
  const {quantile} = require('./pokedata_analysis');
  const pct = (a,p) => a.length ? Number(quantile(a,p).toFixed(2)) : null;
  return {horizonDays:91, unit:'%', method:'予測日のPSA10相場÷素体価格で区分。同じカードの91暦日後のPSA10相場の変化率。1カード・基準日を1組とし、当日に観測がない組は除外。',
    bands:samples.map(({values,missing},i) => ({ratioMin:ratioBands[i],ratioMaxExclusive:ratioBands[i+1] ?? null,
      observations:values.length,missingOnDueDate:missing,medianChangePct:pct(values,0.5),lowerQuartileChangePct:pct(values,0.25)}))};
}

function readLimitForecastHorizonDays() {
  // Use the setting that produces the saved signals. Plan lock days are a separate input.
  const source = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  const days = Number(source.match(/^const FORECAST_HORIZON_DAYS\s*=\s*(\d+)\s*;/m)?.[1]);
  if (!Number.isSafeInteger(days) || days < 1) throw new Error("Invalid limit forecast horizon in app.js");
  return days;
}

function appendLimitForecasts(history, limitCards, date) {
  let changed = history.schema?.length !== HISTORY_SCHEMA.length;
  history.schema = HISTORY_SCHEMA;
  for (const [cardId, rows] of Object.entries(history.cards)) {
    const row = rows.at(-1);
    if (row?.[0] !== date || row.length < FORECAST_PRICE_INDEX || row[FORECAST_PRICE_INDEX] != null) continue;
    const clean = limitCards[cardId]?.clean;
    const signals = Array.isArray(clean) ? clean.find((entry) => entry.date === date)?.signals : null;
    if (row.length === FORECAST_PRICE_INDEX || signals) {
      for (const [offset, key] of LIMIT_FORECAST_COLUMNS.entries()) row[FORECAST_PRICE_INDEX + offset] = signals?.[key] ?? null;
      if (signals?.forecastHorizonDays != null) row[LIMIT_HORIZON_INDEX] = signals.forecastHorizonDays;
      changed = true;
    }
  }
  return changed;
}

function recordFloorFeatures(row, card, temperature, gemRate, date) {
  if (row.length > FLOOR_FEATURE_INDEX) return;
  while (row.length < FLOOR_FEATURE_INDEX) row.push(null);
  const reference = gemRate.cards?.[card.id];
  const window = reference?.[0] === card.identityKey && card.identityKey
    ? gemRateModel.compare(reference, gemRate.population?.cards?.[card.id], 30, gemRateModel.day(date)) : null;
  const trades = positive(card.p10tv30);
  const pressure = window?.available && !window.partial && !window.stale && !window.correction && trades
    ? window.delta / trades : null;
  const confirmed = card.officialReprint?.confirmed;
  row.push(temperature, typeof confirmed === "boolean" ? confirmed : null, pressure, null);
}

function recordLimitForecast(period, snapshots, initial, signals, start, asOf) {
  const marketPrice = positive(initial?.[1]);
  const purchasePrice = positive(initial?.[2]);
  if (!marketPrice || !purchasePrice) return false;

  const ratio = marketPrice / purchasePrice;
  const band = period.bands[ratioBands.findLastIndex((min) => ratio >= min)];
  const forecastPrice = positive(signals?.forecastPrice);
  const stressPrice = positive(signals?.stressPrice);
  if (!forecastPrice || !stressPrice) {
    band.missingForecast++;
    return true;
  }
  const due = start + period.horizonDays * DAY_MS;
  if (due > asOf) {
    band.pending++;
    return true;
  }
  const dueDate = new Date(due).toISOString().slice(0, 10);
  const actual = positive(snapshots.get(dueDate)?.[1]);
  if (!actual) {
    band.missingOnDueDate++;
    return true;
  }
  band.central.push(100 * (forecastPrice / marketPrice - 1));
  band.stress.push(100 * (stressPrice / marketPrice - 1));
  band.actual.push(100 * (actual / marketPrice - 1));
  if (actual < stressPrice) band.belowStress++;
  return true;
}

function buildLimitForecastCheck(limitCards, snapshotCards, updatedAt, forecastHorizonDays, isExcluded = () => false) {
  const asOf = Date.parse(`${updatedAt}T00:00:00Z`);
  const periods = [forecastHorizonDays, 30].map((horizonDays) => ({
    horizonDays,
    bands: ratioBands.map(() => ({ pending: 0, missingOnDueDate: 0, missingForecast: 0, belowStress: 0, central: [], stress: [], actual: [] })),
  }));
  let missingOnBaseDate = 0;
  const [forecastPeriod, interimPeriod] = periods;
  for (const cardId of new Set([...Object.keys(snapshotCards), ...Object.keys(limitCards)])) {
    if (isExcluded(cardId)) continue;
    const snapshots = new Map((snapshotCards[cardId] || []).map((entry) => {
      const row = Array.isArray(entry) ? entry : backtestModel.encodeSnapshot(backtestModel.decodeSnapshot(entry));
      return [row[0], row];
    }));
    for (const [date, row] of snapshots) {
      const start = Date.parse(`${date}T00:00:00Z`);
      if (!Number.isFinite(start) || start > asOf) continue;
      if (row[LIMIT_HORIZON_INDEX] != null && row[LIMIT_HORIZON_INDEX] !== forecastHorizonDays) continue;
      recordLimitForecast(forecastPeriod, snapshots, row, {
        forecastPrice: row[FORECAST_PRICE_INDEX] ?? null,
        stressPrice: row[STRESS_PRICE_INDEX] ?? null,
      }, start, asOf);
    }
    const clean = limitCards[cardId]?.clean;
    if (!Array.isArray(clean)) continue;
    const seenDates = new Set();
    for (const { date, signals } of clean) {
      const start = Date.parse(`${date}T00:00:00Z`);
      if (!Number.isFinite(start) || start > asOf || seenDates.has(date)) continue;
      seenDates.add(date);
      if (!recordLimitForecast(interimPeriod, snapshots, snapshots.get(date), signals, start, asOf)) missingOnBaseDate++;
    }
  }
  const pct = (values, q) => values.length ? Number(marketModel.quantile(values, q).toFixed(2)) : null;
  const [forecastHorizon, after30Days] = periods.map(({ horizonDays, bands }) => ({
    horizonDays,
    bands: bands.map(({ pending, missingOnDueDate, missingForecast, belowStress, central, stress, actual }, index) => ({
      ratioMin: ratioBands[index],
      ratioMaxExclusive: ratioBands[index + 1] ?? null,
      observations: actual.length,
      pending,
      missingOnDueDate,
      missingForecast,
      medianForecastChangePct: pct(central, 0.5),
      medianStressChangePct: pct(stress, 0.5),
      medianActualChangePct: pct(actual, 0.5),
      lowerQuartileActualChangePct: pct(actual, 0.25),
      actualBelowStressPct: actual.length ? Number((100 * belowStress / actual.length).toFixed(2)) : null,
    })),
  }));
  return { unit: "%", missingOnBaseDate, forecastHorizon, after30Days };
}

function findFuture(rows, index, days) {
  const start = backtestModel.decodeSnapshot(rows[index]).date;
  return rows.slice(index + 1).find((row) => daysBetween(start, backtestModel.decodeSnapshot(row).date) >= days) || null;
}

function buildDemand(card, buybackCard, buybackData) {
  const rows = Object.entries(buybackCard?.shops || {}).map(([shopId, shop]) => ({
    shopId,
    ...shop,
    ...marketModel.buybackMetrics({
      marketPrice: card.snkPsa10Price,
      buybackPrice: shop.price,
      priceDate: shop.priceDate,
      asOfDate: buybackData.updatedAt,
      cardMatched: shop.matchConfidence !== "low",
      dataQuarantined: shop.quarantined,
    }),
  }));
  return marketModel.evaluateStoreDemand({ rows, psaTx30: card.p10tv30 });
}

function standardSettings(services, now) {
  const plan = psaPlanModel.planById(services, "standard");
  if (psaPlanModel.problem(plan) || psaPlanModel.submissionProblem(plan, now)) return null;
  const {official: gradingFee} = psaPlanModel.costs(services, plan, psaPlanModel.defaultBatch, 1);
  if (gradingFee == null) return null;
  return {
    gradingFee,
    lockDays: psaPlanModel.lockDays(plan),
    saleFeeRate: 0,
    saleExtraCost: 0,
  };
}

function buildSnapshotCandidate(card, floor, demand, official, settings, date) {
  const marketPrice = positive(card.snkPsa10Price);
  const purchasePrice = positive(card.price);
  if (!marketPrice || !purchasePrice) return null;
  const psaRate = Number.isFinite(Number(official?.rate)) ? Math.max(0.01, Math.min(0.98, Number(official.rate) / 100)) : 0.7;
  const lowerGradePrice = positive(card.snkPsa9Price) || Math.round(purchasePrice * 0.75 / 500) * 500;
  const forecast = backtestModel.standardForecast({
    marketPrice,
    purchasePrice,
    change30: card.chg30,
    floorScore: floor?.score,
    demandScore: demand?.score,
    psaRate,
    psaTx30: card.p10tv30,
  });
  if (!forecast) return null;
  const base = {
    date, marketPrice, purchasePrice, psaRate, lowerGradePrice,
    gradingFee: settings.gradingFee, saleFeeRate: settings.saleFeeRate, saleExtraCost: settings.saleExtraCost,
    forecastBearish: forecast.bearish, forecastCentral: forecast.central, forecastBullish: forecast.bullish,
    floorScore: Number.isFinite(floor?.score) ? floor.score : null,
    demandScore: Number.isFinite(demand?.score) ? demand.score : null,
    futureScore: forecast.futureScore, exitScore: forecast.exitScore, qualityScore: forecast.qualityScore,
    verdict: "非GO", supportConfirmed: Boolean(floor?.supportConfirmed),
    supportCloseLow: positive(floor?.supportClose?.low), supportCloseHigh: positive(floor?.supportClose?.high),
    supportInstantLow: positive(floor?.supportInstant?.low), supportInstantHigh: positive(floor?.supportInstant?.high),
    buybackRatio: positive(demand?.ratioMedian), lockDays: settings.lockDays,
    expectedProfit: null, expectedRoi: null, predictedDirection: forecast.predictedDirection,
    dataCompleteness: forecast.dataCompleteness,
  };
  const economics = backtestModel.expectedProfit(base, forecast.central);
  base.expectedProfit = economics?.expectedProfit ?? null;
  base.expectedRoi = economics?.expectedRoi ?? null;
  if (economics && economics.expectedProfit >= 10000 && economics.expectedRoi >= 30 && forecast.qualityScore >= 60 && floor?.state !== "下値割れ") base.verdict = "GO";
  const activity = Math.max(0, Number(card.tv30 || 0)) + Math.max(0, Number(card.p10tv30 || 0)) * 2 + Number(demand?.trustedCount || 0) * 5;
  return { card, floor, demand, snapshot: base, priority: activity + Math.max(-100, Number(economics?.expectedRoi || -100)) };
}

function aggregateByHorizon(outcomes, type) {
  const rows = outcomes.filter((row) => row.horizonType === type);
  return {
    ...backtestModel.aggregate(rows),
    byPriceBand: backtestModel.grouped(rows, "priceBand"),
    byDemandBand: backtestModel.grouped(rows, "demandBand"),
    byFloorBand: backtestModel.grouped(rows, "floorBand"),
  };
}

function historyExclusions(
  priceEvidence = readJson(path.join(ROOT, "data", "state-a-price-evidence.json"), { cards: {} }),
  priceDisputes = readJson(path.join(ROOT, "data", "state-a-price-audit.json"), { cards: [] })
) {
  const disputedIds = new Set((priceDisputes.cards || []).map((row) => String(row.id)));
  return { disputedIds, isExcluded: (cardId) => disputedIds.has(cardId) || priceEvidence.cards?.[cardId]?.status === "unbacked" };
}

function recordSavedLimitForecasts() {
  const summary = readJson(SUMMARY_PATH, {});
  const updatedAt = summary.updatedAt;
  if (!updatedAt) return;
  const limitHistory = readJson(LIMIT_HISTORY_PATH, {});
  if (limitHistory.currentDataDate !== updatedAt) return;
  const history = readJson(HISTORY_PATH, {});
  if (history.version !== HISTORY_VERSION || !history.cards) return;

  const limitCards = limitHistory.cards || {};
  const changed = appendLimitForecasts(history, limitCards, updatedAt);
  const { isExcluded } = historyExclusions();
  const check = buildLimitForecastCheck(limitCards, history.cards, updatedAt, readLimitForecastHorizonDays(), isExcluded);
  if (changed) fs.writeFileSync(HISTORY_PATH, JSON.stringify(history), "utf8");
  if (JSON.stringify(summary.limitForecastCheckByInitialRatio) !== JSON.stringify(check)) {
    summary.limitForecastCheckByInitialRatio = check;
    fs.writeFileSync(SUMMARY_PATH, JSON.stringify(summary), "utf8");
  }
}

function main({ deferLimitForecasts = false } = {}) {
  const cards = readJson(path.join(ROOT, "data", "pokemon-cards.json"), []);
  const meta = readJson(path.join(ROOT, "data", "pokemon-cards-meta.json"), {});
  const floorData = readJson(path.join(ROOT, "data", "market-stability-summary.json"), {});
  const buybackData = readJson(path.join(ROOT, "data", "shop-buyback-summary.json"), {});
  const officialData = readJson(path.join(ROOT, "data", "psa-population-summary.json"), {});
  const { disputedIds, isExcluded: isHistoryExcluded } = historyExclusions();
  const services = readJson(path.join(ROOT, "data", "psa-japan-services.json"), {});
  const marketHistory = readHistory(ROOT, 'work/market_stability_history.json');
  const updatedAt = [dateOnly(meta.updatedAt || meta.generatedAt || floorData.updatedAt), dateOnly(marketHistory.dates?.at(-1))]
    .filter(Boolean).sort().at(-1);
  if (!updatedAt) throw new Error("更新日を特定できません");
  if (marketHistory.dates?.length) require('./build_return_reference').buildHorizon(marketHistory, services, { reuse: true });
  const settings = standardSettings(services, Date.parse(updatedAt + 'T23:59:59+09:00'));
  const { calibration, temperature } = buildFloorCalibration(cards, updatedAt, services, isHistoryExcluded, marketHistory);
  const gemRate = readJson(path.join(ROOT, "data", "gemrate-reference-summary.json"), {});
  // New snapshots record the same PSA10 rate as the profits (recent cards mixed in, 2026-12-23).
  gemRateModel.applyGradeRates(officialData.cards || {}, gemRate);

  let history = readJson(HISTORY_PATH, {});
  if (history.version !== HISTORY_VERSION || !history.cards || typeof history.cards !== "object") history = { version: HISTORY_VERSION, schema: HISTORY_SCHEMA, cards: {} };
  history.schema = HISTORY_SCHEMA;

  const demandCards = cards.map((card) => ({
    id: card.id, psa10: card.snkPsa10Price, source: card,
    buybackAnalysis: buildDemand(card, buybackData.cards?.[card.id], buybackData),
  }));
  marketModel.applyStoreDemandRelativeRanking(demandCards, { strongShare: 0.3 });
  const demandById = new Map(demandCards.map((entry) => [String(entry.id), entry.buybackAnalysis]));

  const candidates = (settings ? cards : []).filter((card) => !isHistoryExcluded(String(card.id))).map((card) => buildSnapshotCandidate(
    card, floorData.cards?.[card.id], demandById.get(String(card.id)), officialData.cards?.[card.id], settings, updatedAt
  )).filter(Boolean)
    .filter((entry) => Number(entry.card.tv30 || 0) >= 3 || Number(entry.card.p10tv30 || 0) >= 3 || entry.demand.trustedCount > 0)
    .sort((left, right) => right.priority - left.priority)
    .slice(0, MAX_DAILY_CARDS);

  const lockDaysColumn = backtestModel.SNAPSHOT_SCHEMA.indexOf('lockDays');
  let retentionDays = Math.max(100, (settings?.lockDays ?? 0) + 35);
  for (const rows of Object.values(history.cards)) {
    for (const row of rows) {
      const days = Number(Array.isArray(row) ? row[lockDaysColumn] : row.lockDays);
      if (Number.isFinite(days)) retentionDays = Math.max(retentionDays, days + 35);
    }
  }
  const cutoff = Date.parse(`${updatedAt}T00:00:00Z`) - (retentionDays - 1) * DAY_MS;
  for (const entry of candidates) {
    const cardId = String(entry.card.id);
    const previous = Array.isArray(history.cards[cardId]) ? history.cards[cardId] : [];
    const retained = previous.filter((row) => Date.parse(`${backtestModel.decodeSnapshot(row).date}T00:00:00Z`) >= cutoff);
    let current = retained.find((row) => backtestModel.decodeSnapshot(row).date === updatedAt);
    if (!current) {
      current = backtestModel.encodeSnapshot(entry.snapshot);
      retained.push(current);
    }
    if (Array.isArray(current)) recordFloorFeatures(current, entry.card, temperature, gemRate, updatedAt);
    history.cards[cardId] = retained.sort((a, b) => String(backtestModel.decodeSnapshot(a).date).localeCompare(String(backtestModel.decodeSnapshot(b).date)));
  }

  const cardNames = new Map(cards.map((card) => [String(card.id), card.name || card.id]));
  const outcomes = [];
  const samples91 = ratioBands.map(() => ({values:[],missing:0}));
  const asOf = Date.parse(updatedAt+'T00:00:00Z');
  for (const [cardId, rows] of Object.entries(history.cards)) {
    if (isHistoryExcluded(cardId)) continue;
    const snapshots = rows.map(backtestModel.decodeSnapshot);
    record91Days(samples91,snapshots,asOf,cutoff);
    for (let index = 0; index < rows.length; index += 1) {
      const initial = snapshots[index];
      const horizons = [{ type: "days7", days: 7 }, { type: "days30", days: 30 }];
      if (Number(initial.lockDays) > 0) horizons.push({ type: "exit", days: Number(initial.lockDays) });
      for (const horizon of horizons) {
        const future = findFuture(rows, index, horizon.days);
        const result = future ? backtestModel.buildOutcome(rows[index], future, horizon.days) : null;
        if (!result) continue;
        const { snapshot, ...publicResult } = result;
        outcomes.push({ cardId, cardName: cardNames.get(cardId) || cardId, horizonType: horizon.type, snapshot: backtestModel.encodeSnapshot(snapshot), ...publicResult });
      }
    }
  }
  outcomes.sort((a, b) => String(b.resultDate).localeCompare(String(a.resultDate)) || b.horizonDays - a.horizonDays);
  const exitPending = Object.entries(history.cards).filter(([id]) => !isHistoryExcluded(id))
    .flatMap(([, rows]) => rows.slice(0, 1)).map((row) => backtestModel.decodeSnapshot(row))
    .filter((row) => row.date && Number(row.lockDays) > 0)
    .map((row) => ({ date: row.date, readyAt: new Date(Date.parse(`${row.date}T00:00:00Z`) + Number(row.lockDays) * DAY_MS).toISOString().slice(0, 10) }));
  const nextExitReadyAt = exitPending.map((row) => row.readyAt).sort()[0] || null;
  const limitCards = readJson(LIMIT_HISTORY_PATH, {}).cards || {};
  if (!deferLimitForecasts) appendLimitForecasts(history, limitCards, updatedAt);
  // The public backtest keeps the original positional schema and values.
  const latestSnapshots = Object.fromEntries(Object.entries(history.cards).map(([cardId, rows]) => {
    const latest = rows.at(-1);
    return [cardId, Array.isArray(latest) ? latest.slice(0, FORECAST_PRICE_INDEX) : latest];
  }));
  const limitForecastCheckByInitialRatio = buildLimitForecastCheck(
    limitCards, history.cards, updatedAt, readLimitForecastHorizonDays(), isHistoryExcluded
  );
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(history), "utf8");
  fs.writeFileSync(SUMMARY_PATH, JSON.stringify({
    version: HISTORY_VERSION, updatedAt,
    method: "サイト標準条件の変更不可スナップショット。7日・30日は再評価期待利益、資金ロック後は想定出口利益を検証",
    retentionDays, maxDailyCards: MAX_DAILY_CARDS, schema: backtestModel.SNAPSHOT_SCHEMA,
    cards: Object.keys(history.cards).length,
    snapshots: Object.values(history.cards).reduce((sum, rows) => sum + rows.length, 0),
    psa10Change91ByInitialRatio: ratioSummary(samples91),
    floorCalibration: { temperature: calibration.temperature, targetBelowFloorPct: calibration.targetBelowFloorPct,
      horizons: Object.fromEntries(Object.entries(calibration.horizons).map(([days, period]) => [days, {
        ...period.dailyFloorCheck, k_f: period.all.k_f, pairs: period.all.pairs, provisional: period.all.provisional,
        checkedPairs: period.dailyFloorCheck.pairs,
      }])) },
    days7: aggregateByHorizon(outcomes, "days7"), days30: aggregateByHorizon(outcomes, "days30"), exit: aggregateByHorizon(outcomes, "exit"),
    exitReadiness: { nextEligibleDate: nextExitReadyAt, cardsTracked: exitPending.length, outcomeCount: outcomes.filter((row) => row.horizonType === "exit").length, disputedHistoryExcluded: [...disputedIds].filter((id) => history.cards[id]).length, note: "鑑定返却に近い資金ロック期間到達後だけ想定出口利益を評価。価格対立の過去記録は保持するが集計から除外。" },
    latestSnapshots, outcomes: outcomes.slice(0, 500),
    limitForecastCheckByInitialRatio,
  }), "utf8");
  console.log(JSON.stringify({ updatedAt, candidates: candidates.length, snapshots: Object.values(history.cards).reduce((sum, rows) => sum + rows.length, 0), outcomes: outcomes.length, lockDays: settings?.lockDays ?? null }));
}

if (require.main === module) {
  if (process.argv.includes("--record-limit-forecasts")) recordSavedLimitForecasts();
  else main({ deferLimitForecasts: process.argv.includes("--defer-limit-forecasts") });
}
module.exports = {forEachMarketChange,historyExclusions,record91Days,ratioSummary,ratioBands,buildLimitForecastCheck,appendLimitForecasts,recordSavedLimitForecasts,recordFloorFeatures,standardSettings};
