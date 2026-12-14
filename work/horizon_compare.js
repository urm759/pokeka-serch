// Offline replay of saved inputs. The only output file is work/horizon-compare.json.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { DAYS, quantile } = require('../return-horizon-model');
const { SNAPSHOT_SCHEMA } = require('../backtest-model');
const { ratioBands } = require('./build_market_backtest');
const { readHistory } = require('./history_partitions');
const { searchModeProfiles } = require('./search_profile_variants');

const ROOT = path.join(__dirname, '..');
const FINGERPRINT = '13bd46c3a9d17c01b0eb5de83fb28ebba68125f464aaa6f0acbb6f2616e38ad9';
const START_DATE = '2026-09-01';
const PRICE_BANDS = ['all', 'under30k', '30to100k', 'over100k'];
const MIN_ORIGIN_DATES = 30;
const FORECAST_DAYS = 91;
const OUTCOME_DAYS = 119;
const CHECK_DATES = ['2026-12-29', '2027-01-12', '2027-02-09'];
const CALIBRATION_FILE = 'data/return-horizon-calibration.json';
const ACTUAL_FILE = 'work/market_stability_history.json';
const FORECAST_FILE = 'work/market_backtest_history.json';
const PROFILES_FILE = 'work/priority-search-profiles.json';
const USER_PROFILES_FILE = 'work/digest-user-profiles.json';
const AUDIT_FILE = 'data/purchase-limit-model-audit.json';
// Preserve September origins when the daily history rolls past its retention window.
const FORECAST_ARCHIVE_COMMIT = '9e1438df115a5301c38fb3983c2c5b8b09245a5f';

const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^\uFEFF/, '');
const json = file => JSON.parse(read(file));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const dateAt = (value, days) => new Date(Date.parse(value + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const finite = value => Number.isFinite(value) ? value : null;
const positive = value => Number.isFinite(value) && value > 0;
const metric = (values, q = 0.5) => {
  const result = quantile(values, q);
  return result == null ? null : Number(result.toFixed(2));
};

function summarizeCalibration(calibration) {
  return DAYS.flatMap(days => PRICE_BANDS.map(band => {
    const row = calibration.horizons[days]?.[band];
    const lastOrigin = row?.lastOutcome ? dateAt(row.lastOutcome, -days) : null;
    return { days, band, cards: row?.cards ?? 0, pairs: row?.pairs ?? 0, originDates: row?.originDates ?? 0,
      firstOrigin: row?.firstOrigin ?? null, lastOrigin, lastOutcome: row?.lastOutcome ?? null,
      calendarSpanDays: lastOrigin ? (Date.parse(lastOrigin) - Date.parse(row.firstOrigin)) / 86400000 + 1 : 0,
      central: row?.centralRatio ?? null, bearish: row?.bearishRatio ?? null,
      enoughIndependentEvidence: row?.enoughIndependentEvidence === true,
      reaches91DayOriginCount: row?.originDates >= (calibration.horizons[91]?.[band]?.originDates || Infinity),
      reaches30OriginDates: row?.originDates >= MIN_ORIGIN_DATES };
  }));
}

function compareForecasts(history, actual, asOfDate, archive) {
  if (archive && JSON.stringify(archive.schema) !== JSON.stringify(history.schema)) {
    throw Error('Forecast archive and current history schemas differ');
  }
  const schema = history.schema || SNAPSHOT_SCHEMA;
  const fields = Object.fromEntries(schema.map((name, index) => [name, index]));
  const field = (row, name) => Array.isArray(row) ? row[fields[name]] : row[name];
  const newBand = () => ({ actual: [], forecast: [], difference: [], missingOnDueDate: 0, pending: 0 });
  const series = Object.fromEntries(['standard', 'operational'].map(name => [name, {
    eligible: 0, missingOriginInputs: 0, missingForecast: 0, unknownHorizon: 0, otherHorizon: 0,
    bands: ratioBands.map(newBand), byDueDate: new Map(),
  }]));
  let originRows = 0, archivedOriginRows = 0;
  for (const id of new Set([...Object.keys(history.cards), ...Object.keys(archive?.cards || {})])) {
    const rows = [...(archive?.cards[id] || []), ...(history.cards[id] || [])];
    const byOrigin = new Map(rows.map(row => [field(row, 'date'), row]));
    const observed = new Map((actual.cards[id] || []).map(row => [row[0], row[2]]));
    const current = archive ? new Set((history.cards[id] || []).map(row => field(row, 'date'))) : null;
    for (const [date, row] of byOrigin) {
      if (!date || date < START_DATE || date > asOfDate) continue;
      originRows++;
      if (current && !current.has(date)) archivedOriginRows++;
      const dueDate = dateAt(date, OUTCOME_DAYS);
      const base = field(row, 'marketPrice'), raw = field(row, 'purchasePrice');
      const forecasts = {
        standard: { days: field(row, 'lockDays'), price: field(row, 'forecastCentral') },
        operational: { days: field(row, 'limitForecastHorizonDays'), price: field(row, 'forecastPrice') },
      };
      for (const [name, { days, price }] of Object.entries(forecasts)) {
        const result = series[name];
        if (!positive(base) || !positive(raw)) { result.missingOriginInputs++; continue; }
        if (!positive(price)) { result.missingForecast++; continue; }
        if (days == null) { result.unknownHorizon++; continue; }
        if (days !== FORECAST_DAYS) { result.otherHorizon++; continue; }
        const band = result.bands[ratioBands.findLastIndex(min => base / raw >= min)];
        result.eligible++;
        if (!result.byDueDate.has(dueDate)) result.byDueDate.set(dueDate,
          { dueDate, originDate: date, forecastCount: 0, matched: 0, missingOnDueDate: 0 });
        const due = result.byDueDate.get(dueDate);
        due.forecastCount++;
        if (dueDate > asOfDate) { band.pending++; continue; }
        const outcome = observed.get(dueDate);
        if (!positive(outcome)) { band.missingOnDueDate++; due.missingOnDueDate++; continue; }

        due.matched++;
        band.actual.push(100 * (outcome / base - 1));
        band.forecast.push(100 * (price / base - 1));
        band.difference.push(100 * (outcome - price) / base);
      }
    }
  }
  for (const result of Object.values(series)) {
    let cumulativeForecastCount = 0;
    result.byDueDate = [...result.byDueDate.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .map(row => ({ ...row, pending: row.dueDate > asOfDate, cumulativeForecastCount: cumulativeForecastCount += row.forecastCount }));
    result.bands = result.bands.map((band, index) => ({
      ratioMin: ratioBands[index], ratioMaxExclusive: ratioBands[index + 1] ?? null,
      matched: band.actual.length, pending: band.pending, missingOnDueDate: band.missingOnDueDate,
      medianActualChangePct: metric(band.actual), lowerQuartileActualChangePct: metric(band.actual, 0.25),
      medianForecastChangePct: metric(band.forecast), medianActualMinusForecastPp: metric(band.difference),
    }));
    result.matched = result.bands.reduce((sum, band) => sum + band.matched, 0);
    result.pending = result.bands.reduce((sum, band) => sum + band.pending, 0);
    result.missingOnDueDate = result.bands.reduce((sum, band) => sum + band.missingOnDueDate, 0);
  }
  return { startDate: START_DATE, asOfDate, forecastDays: FORECAST_DAYS, outcomeDays: OUTCOME_DAYS, originRows, archivedOriginRows, ...series };
}

function withTrialApproval(state, evaluate) {
  const original = state.returnCalibration;
  state.returnCalibration = { ...structuredClone(original), productionApproved: true };
  try {
    return evaluate();
  } finally {
    state.returnCalibration = original;
  }
}

function referenceTrial(api, card, days, purchasePrice) {
  return withTrialApproval(api.state, () => {
    const trial = api.buildReturnPeriodTrial(card, days, api.state.fee, purchasePrice);
    return { available: trial.available, approvedInTrial: trial.approved === true,
      centralTargetCap: finite(trial.limit?.economicMaxPrice),
      expectedProfit: finite(trial.centralProfit), stressProfit: finite(trial.stressProfit) };
  });
}

function compareSelections(before, after) {
  const afterById = new Map(after.map(row => [row.id, row]));
  const paired = before.filter(row => row.operationalCap != null && afterById.get(row.id)?.operationalCap != null);
  const beforeMedian = metric(before.map(row => row.operationalCap));
  const afterMedian = metric(after.map(row => row.operationalCap));
  return {
    candidates: after.length, go: after.filter(row => row.verdict === 'GO').length,
    candidateIdsEqual: before.length === after.length && before.every(row => afterById.has(row.id)),
    medianOperationalCap: afterMedian,
    operationalCapMedianDifference: beforeMedian != null && afterMedian != null ? afterMedian - beforeMedian : null,
    medianPairedOperationalCapDelta: metric(paired.map(row => afterById.get(row.id).operationalCap - row.operationalCap)),
    pairedCaps: paired.length,
    lower: paired.filter(row => afterById.get(row.id).operationalCap < row.operationalCap).length,
    higher: paired.filter(row => afterById.get(row.id).operationalCap > row.operationalCap).length,
  };
}

function compareProfile(profile, at, source) {
  const api = require('./audit_search_profit_consistency').load(source, at, { url: profile.url });
  const { state } = api;
  const params = new URL(profile.url).searchParams;
  const targetDays = { priority: 119, value: 147 }[params.get('psaPlan')] ?? null;
  const lockDays = Number(state.lockDays);
  const info = { id: profile.id, name: profile.reportName, urlSha256: sha256(profile.url),
    targetDays, lockDays, savedUrlLockDays: Number(params.get('lock')) || null };
  if (profile.id === 'user-xp' && lockDays === FORECAST_DAYS) return { ...info, status: 'xp-out-of-scope' };

  if (profile.formal) state.formalCandidateStockWatch = true;
  if (!profile.formal && state.dropGuard === 'b') {
    state.dropGuardRecoveryRecent = require('./build_drop_guard_recovery').buildRecent(ROOT);
  }
  if ([...params.keys()].some(key => /^(?:raw)?listing(?:Current|Mean)/i.test(key))) {
    const catalogHash = sha256(read('data/pokemon-cards.json').replace(/\r\n/g, '\n'));
    state.verifiedListingReferences = json('data/mintore-listing-summary.json');
    if (state.verifiedListingReferences.catalogHash !== catalogHash) throw Error('Listing counts and catalog versions differ');
    state.verifiedListingCatalogHash = catalogHash;
    state.verifiedListingStatus = 'ready';
  }

  const cards = api.prepareCalculatedCards(state.cards);
  const qualifies = card => !api.cardSearchExclusions(card).length;
  const selection = (card, index) => ({ id: card.id, rank: index + 1,
    operationalCap: finite(card.buyLimits?.clean?.finalMaxPrice),
    expectedProfit: finite(card.decisionScenarios?.[card.decisionScenarios?.adopted]?.economics?.expectedProfit),
    verdict: card.purchaseDecision?.verdict ?? null });
  const selected = cards.filter(qualifies).sort(api.resultSorter());
  const approved = withTrialApproval(state, () => api.prepareCalculatedCards(state.cards).filter(qualifies).sort(api.resultSorter()).map(selection));
  const approvalOnly = compareSelections(selected.map(selection), approved);
  const approvedById = new Map(approved.map(row => [row.id, row]));
  const canCompare = targetDays === lockDays;
  const rows = selected.map((card, index) => {
    const decision = card.decisionScenarios?.[card.decisionScenarios?.adopted];
    const purchasePrice = finite(decision?.purchasePrice);
    const before = { forecastDays: card.futurePriceForecast?.horizonDays ?? null,
      operationalCap: finite(card.buyLimits?.clean?.finalMaxPrice),
      centralTargetCap: finite(card.buyLimits?.clean?.economicMaxPrice),
      expectedProfit: finite(decision?.economics?.expectedProfit),
      verdict: card.purchaseDecision?.verdict ?? null };
    const reference = canCompare ? referenceTrial(api, card, targetDays, purchasePrice) : null;
    const delta = before.centralTargetCap != null && reference?.centralTargetCap != null
      ? reference.centralTargetCap - before.centralTargetCap : null;
    return { rank: index + 1, id: card.id, name: card.name, purchasePrice, before, approvalOnly: approvedById.get(card.id) ?? null, reference, centralTargetCapDelta: delta };
  });
  const paired = rows.filter(row => row.centralTargetCapDelta != null);
  const deltas = paired.map(row => row.centralTargetCapDelta);
  return { ...info, status: !canCompare ? 'saved-lock-differs' : rows.some(row => row.reference.available)
    ? 'reference-trial-only' : 'no-return-trial-data',
    catalogCards: cards.length,
    before: { candidates: rows.length, go: rows.filter(row => row.before.verdict === 'GO').length,
      forecastDays: [...new Set(rows.map(row => row.before.forecastDays))].sort(),
      medianOperationalCap: metric(rows.map(row => row.before.operationalCap)),
      medianCentralTargetCap: metric(rows.map(row => row.before.centralTargetCap)),
      missingOperationalCap: rows.filter(row => row.before.operationalCap == null).length,
      missingExpectedProfit: rows.filter(row => row.before.expectedProfit == null).length },
    approvalOnly,
    after: { candidates: null, go: null, operationalCap: null, reason: 'reference-trial-is-not-connected-to-purchase-decision' },
    reference: { availableCards: canCompare ? rows.filter(row => row.reference.available).length : null,
      approvedCards: canCompare ? rows.filter(row => row.reference.approvedInTrial).length : null,
      pairedCards: paired.length, missingPairs: rows.length - paired.length,
      missingExpectedProfit: canCompare ? rows.filter(row => row.reference.expectedProfit == null).length : null,
      medianCentralTargetCap: metric(paired.map(row => row.reference.centralTargetCap)),
      medianPairedBaselineCap: metric(paired.map(row => row.before.centralTargetCap)),
      medianPairedDifference: metric(deltas),
      differenceOfMedians: paired.length ? metric(paired.map(row => row.reference.centralTargetCap))
        - metric(paired.map(row => row.before.centralTargetCap)) : null,
      lower: paired.length ? deltas.filter(value => value < 0).length : null,
      higher: paired.length ? deltas.filter(value => value > 0).length : null,
      unchanged: paired.length ? deltas.filter(value => value === 0).length : null },
    top10: rows.slice(0, 10), top10AfterApprovalOnly: approved.slice(0, 10) };
}

function profiles(urlDir) {
  const formal = searchModeProfiles(json(PROFILES_FILE)).map(profile => ({ ...profile, formal: true }));
  const personal = json(USER_PROFILES_FILE).map(profile => {
    if (!urlDir) return profile;
    const file = path.join(urlDir, 'url-' + profile.id + '-fee-20261207.txt');
    return { ...profile, url: fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim() };
  });
  return [...formal, ...personal];
}

function checkpointSchedule(actual, forecasts) {
  return CHECK_DATES.map(date => ({
    date,
    calibrationOriginDateCeilings: Object.fromEntries([119, 147].map(days => {
      const latest = dateAt(date, -days);
      return [days, { latest, possibleFromSavedObservationDates: new Set(actual.dates.filter(day => day <= latest && day <= forecasts.asOfDate)).size }];
    })),
    standardForecastCountDue: forecasts.standard.byDueDate.filter(row => row.dueDate <= date).at(-1)?.cumulativeForecastCount ?? 0,
    operationalForecastCountDue: forecasts.operational.byDueDate.filter(row => row.dueDate <= date).at(-1)?.cumulativeForecastCount ?? 0,
  }));
}

function render(report) {
  const cell = value => value ?? '—';
  const lines = [
    '入力 ' + report.input.commit + ' / ' + report.input.asOfDate,
    '期間 | PSA10価格帯 | 枚数 | 起点数（最初～最後） | 中央 | 弱気 | 30起点',
  ];
  for (const row of report.calibration) {
    lines.push([row.days, row.band, row.cards, row.originDates + '（' + cell(row.firstOrigin) + '～' + cell(row.lastOrigin) + '）',
      row.central?.toFixed(3), row.bearish?.toFixed(3), row.reaches30OriginDates ? '到達' : '蓄積中'].map(cell).join(' | '));
  }
  lines.push('', '条件 | lock/比較 | 候補 現行→承認フラグのみ | GO 現行→承認フラグのみ | 運用上限中央値差 | 下/上 | 返却参考の状態');
  const states = { 'saved-lock-differs': '保存lockが比較期間と異なる', 'no-return-trial-data': '期間の履歴なし',
    'reference-trial-only': '参考試算あり', 'xp-out-of-scope': '対象外' };
  for (const row of report.simulation) {
    lines.push([row.id, row.lockDays + '/' + cell(row.targetDays),
      cell(row.before?.candidates) + '→' + cell(row.approvalOnly?.candidates),
      cell(row.before?.go) + '→' + cell(row.approvalOnly?.go),
      row.approvalOnly?.operationalCapMedianDifference, cell(row.approvalOnly?.lower) + '/' + cell(row.approvalOnly?.higher), states[row.status]].map(cell).join(' | '));
  }
  lines.push('', '91日予測 | 起点倍率（下限） | 119日照合 | 到達日欠測 | 未経過 | 実績中央% | 下位25% | 予測差pt');
  for (const name of ['standard', 'operational']) {
    for (const band of report.forecasts[name].bands) {
      lines.push([name, band.ratioMin, band.matched, band.missingOnDueDate, band.pending, band.medianActualChangePct,
        band.lowerQuartileActualChangePct, band.medianActualMinusForecastPp].map(cell).join(' | '));
    }
  }
  lines.push('', '確認日 | 累計で照合可能になる保存済み予測（標準/上限用） | 保存済み観測日の起点上限（119/147）');
  for (const row of report.schedule) {
    lines.push([row.date, row.standardForecastCountDue + '/' + row.operationalForecastCountDue,
      [119, 147].map(days => row.calibrationOriginDateCeilings[days].possibleFromSavedObservationDates).join('/')].join(' | '));
  }
  return lines.join('\n') + '\n';
}

function build(urlDir) {
  const fingerprint = require('./research_algorithm_fingerprint').at(__dirname);
  if (fingerprint !== FINGERPRINT) throw Error('Calculation fingerprint changed: ' + fingerprint);
  const gitEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file' };
  const commit = execFileSync('git', ['log', '-1', '--format=%H', 'HEAD', '--', 'data', CALIBRATION_FILE,
    ACTUAL_FILE, FORECAST_FILE, PROFILES_FILE, USER_PROFILES_FILE, 'app.js', 'index.html',
    'decision-model.js', 'return-horizon-model.js'], { cwd: ROOT, encoding: 'utf8', env: gitEnv }).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error('Saved input commit is unavailable');

  const { evaluationAt } = json(AUDIT_FILE);
  if (!Number.isFinite(Date.parse(evaluationAt))) throw Error('Saved evaluation timestamp is unavailable');
  const asOfDate = new Date(Date.parse(evaluationAt) + 9 * 3600000).toISOString().slice(0, 10);
  const calibration = json(CALIBRATION_FILE);
  if (calibration.asOfDate > asOfDate) throw Error('Return calibration is newer than the saved evaluation date');
  const actual = readHistory(ROOT, ACTUAL_FILE);
  const forecastSummary = json('data/market-backtest-summary.json');
  const archiveCommit = dateAt(forecastSummary.updatedAt, 1 - forecastSummary.retentionDays) > START_DATE
    ? FORECAST_ARCHIVE_COMMIT : null;
  const archive = archiveCommit ? JSON.parse(execFileSync('git', ['cat-file', 'blob', archiveCommit + ':' + FORECAST_FILE],
    { cwd: ROOT, encoding: 'utf8', env: gitEnv, maxBuffer: 64 * 1024 * 1024 })) : null;
  const forecasts = compareForecasts(json(FORECAST_FILE), actual, asOfDate, archive);
  const source = read('app.js');
  return {
    version: 1,
    input: { commit, evaluationAt, asOfDate, fingerprint, calibrationDate: calibration.asOfDate,
      calibrationProductionApproved: calibration.productionApproved, actualLatestDate: actual.dates.at(-1),
      forecastSource: FORECAST_FILE, forecastArchiveCommit: archiveCommit, actualSource: ACTUAL_FILE, profileSource: urlDir ? 'external-url-files' : USER_PROFILES_FILE },
    calibration: summarizeCalibration(calibration),
    simulation: profiles(urlDir).map(profile => compareProfile(profile, evaluationAt, source)),
    forecasts,
    schedule: checkpointSchedule(actual, forecasts),
  };
}

if (require.main === module) {
  const { values } = parseArgs({ options: { 'url-dir': { type: 'string' } } });
  const report = build(values['url-dir']);
  fs.writeFileSync(path.join(ROOT, 'work/horizon-compare.json'), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(render(report));
}

module.exports = { summarizeCalibration, compareForecasts, compareSelections, referenceTrial, withTrialApproval, checkpointSchedule };
