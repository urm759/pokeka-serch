const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { SNAPSHOT_SCHEMA } = require('../backtest-model');
const { classifyTemperature, resolve: resolveFloor, VERSION: FLOOR_VERSION, MIN_PAIRS } = require('../floor-learning-model');
const { VERSION: RETURN_VERSION, quantile } = require('../return-horizon-model');
const { ratioBands } = require('./build_market_backtest');
const { readHistory } = require('./history_partitions');

const ROOT = path.resolve(__dirname, '..');
const STANDARD_START = '2026-09-01';
const LIMIT_START = '2026-12-01'; // #168
const FLOOR_START = '2026-12-11'; // #239
const FORECAST = 'work/market_backtest_history.json';
const MARKET = 'work/market_stability_history.json';
const ARCHIVES = ['665e30462556dff8cab830aec5fe8bd821adbcc9', '298bf86ca0725c0dba3d16ead8ea2a8bb3240dd6'];
const CHECK_DATES = ['2026-12-29', '2027-01-12', '2027-02-09'];
const GRADES = ['psa10', 'raw'];
const SERIES = ['standard-before-239', 'standard-after-239', 'limit-before-239', 'limit-after-239'];
const BAND_LABELS = ['2未満', '2〜3未満', '3〜5未満', '5〜10未満', '10以上'];
const BAND_KEYS = ['all', 'under30k', '30to100k', 'over100k'];
const positive = value => Number.isFinite(value) && value > 0;
const finite = value => Number.isFinite(value) ? value : null;
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && shift(date, 0) === date;
const jstDate = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(date);
const sha256 = text => createHash('sha256').update(text).digest('hex');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^\uFEFF/, '');
const json = file => JSON.parse(read(file));
const change = (base, later) => 100 * (later / base - 1);
const bucket = ratio => positive(ratio) ? ratioBands.findLastIndex(min => min <= ratio) : -1;

function marketByCard(history, asOf) {
  const diagnostics = { invalidDates: 0, duplicateRows: 0, conflictingDuplicates: 0 };
  const cards = new Map();
  for (const [id, rows] of Object.entries(history.cards)) {
    const daily = new Map();
    cards.set(id, daily);
    for (const [date, raw, psa10, , , , , , , , psaProof, rawProof] of rows) {
      if (!validDate(date)) { diagnostics.invalidDates++; continue; }
      if (date > asOf) continue;
      const values = { raw, psa10, identity: [psaProof?.[1] ?? null, rawProof?.[1] ?? null] };
      if (!daily.has(date)) daily.set(date, values);
      else {
        diagnostics.duplicateRows++;
        const previous = daily.get(date);
        if (previous && JSON.stringify(previous) !== JSON.stringify(values)) {
          diagnostics.conflictingDuplicates++;
          daily.set(date, null);
        }
      }
    }
  }
  return { cards, diagnostics };
}

function forecastsByCard(snapshots, asOf) {
  const diagnostics = { invalidDates: 0, incompatibleFiles: 0, duplicateRows: 0, differingRows: 0, archiveOnlyRows: 0 };
  const cards = new Map();
  for (const [sourceIndex, snapshot] of snapshots.entries()) {
    const schema = snapshot.schema || SNAPSHOT_SCHEMA;
    if (snapshot.version !== 3 || !['date', 'marketPrice', 'purchasePrice'].every(key => schema.includes(key))) {
      diagnostics.incompatibleFiles++;
      continue;
    }
    const columns = Object.fromEntries(schema.map((name, index) => [name, index]));
    const field = (row, key) => (Array.isArray(row) ? row[columns[key]] : row[key]) ?? null;
    for (const [id, rows] of Object.entries(snapshot.cards)) {
      if (!cards.has(id)) cards.set(id, new Map());
      const daily = cards.get(id);
      for (const row of rows) {
        const date = field(row, 'date');
        if (!validDate(date)) { diagnostics.invalidDates++; continue; }
        if (date < STANDARD_START || date > asOf) continue;
        const saved = {
          psa10: field(row, 'marketPrice'), raw: field(row, 'purchasePrice'),
          standard: [field(row, 'lockDays'), field(row, 'forecastCentral'), field(row, 'forecastBearish')],
          limit: [field(row, 'limitForecastHorizonDays'), field(row, 'forecastPrice'), field(row, 'stressPrice')],
        };
        const previous = daily.get(date);
        const inCurrent = sourceIndex === snapshots.length - 1;
        if (previous) {
          diagnostics.duplicateRows++;
          if (JSON.stringify(previous.saved) !== JSON.stringify(saved)) diagnostics.differingRows++;
          previous.inCurrent ||= inCurrent;
          continue;
        }
        // The pre-merge parent preserves the original 12-11 rows. New rows on
        // the same day that first appear in a later snapshot belong to #239.
        const era = date < FLOOR_START || (date === FLOOR_START && sourceIndex === 0) ? 'before-239' : 'after-239';
        daily.set(date, { saved, era, inCurrent });
      }
    }
  }
  for (const daily of cards.values()) {
    for (const row of daily.values()) if (!row.inCurrent) diagnostics.archiveOnlyRows++;
  }
  return { cards, diagnostics };
}

const newOutcome = () => ({ matched: 0, missing: 0, versionMismatch: 0, pending: 0, firstDue: null, changes: [], errors: [] });

function recordOutcome(result, asOf, due, daily, grade, base, prediction, origin) {
  if (due > asOf) {
    result.pending++;
    if (!result.firstDue || due < result.firstDue) result.firstDue = due;
    return;
  }
  const actual = daily?.get(due);
  const index = grade === 'psa10' ? 0 : 1;
  if (origin?.identity[index] && actual?.identity[index] && origin.identity[index] !== actual.identity[index]) {
    result.versionMismatch++;
    return;
  }
  if (!positive(actual?.[grade])) { result.missing++; return; }
  const pct = change(base, actual[grade]);
  result.matched++;
  result.changes.push(pct);
  if (positive(prediction)) result.errors.push(pct - change(base, prediction));
}

function forecastReport(snapshots, market, asOf, days) {
  const { cards, diagnostics } = forecastsByCard(snapshots, asOf);
  const series = Object.fromEntries(SERIES.map(name => [name, {
    firstSaved: null, missingBase: 0, missingPrediction: 0, missingWeak: 0, unknownDays: 0, otherDays: 0, eligible: 0,
    checkpoints: Object.fromEntries(CHECK_DATES.map(date => [date, Object.fromEntries(days.map(day => [day, { total: 0, newlyDue: 0 }]))])),
    grades: Object.fromEntries(GRADES.map(grade => [grade, ratioBands.map(ratioMin => ({
      ratioMin, central: [], weak: [], samples: 0, outcomes: Object.fromEntries(days.map(day => [day, newOutcome()])),
    }))])),
  }]));
  const dateCache = new Map();
  for (const [id, origins] of cards) {
    const daily = market.cards.get(id);
    for (const [date, { saved, era }] of origins) {
      if (!dateCache.has(date)) dateCache.set(date, days.map(day => shift(date, day)));
      const dues = dateCache.get(date);
      for (const kind of ['standard', 'limit']) {
        if (kind === 'limit' && date < LIMIT_START) continue;
        const [period, central, weak] = saved[kind];
        const group = series[kind + '-' + era];
        if (positive(central) && (!group.firstSaved || date < group.firstSaved)) group.firstSaved = date;
        const band = positive(saved.psa10) && positive(saved.raw) ? bucket(saved.psa10 / saved.raw) : -1;
        if (band < 0) { group.missingBase++; continue; }
        if (!positive(central)) { group.missingPrediction++; continue; }
        if (period == null) { group.unknownDays++; continue; }
        if (period !== 91) { group.otherDays++; continue; }
        group.eligible++;
        if (!positive(weak)) group.missingWeak++;
        for (const [index, day] of days.entries()) {
          const due = dues[index];
          for (const checkpoint of CHECK_DATES) {
            const row = group.checkpoints[checkpoint][day];
            if (due <= checkpoint) row.total++;
            if (due === checkpoint) row.newlyDue++;
          }
        }
        for (const grade of GRADES) {
          const row = group.grades[grade][band];
          row.samples++;
          const predicted = grade === 'psa10' ? central : null;
          if (positive(predicted)) row.central.push(change(saved[grade], predicted));
          if (grade === 'psa10' && positive(weak)) row.weak.push(change(saved.psa10, weak));
          for (const [index, day] of days.entries()) {
            recordOutcome(row.outcomes[day], asOf, dues[index], daily, grade, saved[grade], predicted, daily?.get(date));
          }
        }
      }
    }
  }
  for (const group of Object.values(series)) {
    for (const [grade, bands] of Object.entries(group.grades)) {
      group.grades[grade] = bands.map(({ ratioMin, central, weak, samples, outcomes }, index) => ({
        ratioMin, ratioMaxExclusive: ratioBands[index + 1] ?? null,
        forecastCentralMedianPct: quantile(central, 0.5), forecastWeakMedianPct: quantile(weak, 0.5),
        missingGradeForecasts: samples - central.length,
        outcomes: Object.fromEntries(Object.entries(outcomes).map(([day, { changes, errors, ...counts }]) => [day, {
          ...counts, medianPct: quantile(changes, 0.5), p25Pct: quantile(changes, 0.25),
          medianActualMinusCentralPp: quantile(errors, 0.5),
        }])),
      }));
    }
  }
  return { diagnostics, series };
}

function calibrationEvidence(market, dates, calibration, days) {
  const pairedOrigins = new Map(days.map(day => [day, new Set()]));
  const changesByOrigin = new Map();
  const evaluationDate = calibration.asOfDate;
  const offsets = new Map(dates.map(date => [date, [shift(date, -30), ...days.map(day => shift(date, day))]]));
  for (const daily of market.cards.values()) {
    for (const [origin, initial] of daily) {
      if (origin > evaluationDate || !positive(initial?.psa10) || !offsets.has(origin)) continue;
      const [past, ...outcomes] = offsets.get(origin);
      for (const [i, date] of outcomes.entries()) {
        if (date <= evaluationDate && positive(daily.get(date)?.psa10)) {
          pairedOrigins.get(days[i]).add(origin);
        }
      }
      const earlier = daily.get(past)?.psa10;
      if (!positive(earlier)) continue;
      if (!changesByOrigin.has(origin)) changesByOrigin.set(origin, []);
      changesByOrigin.get(origin).push(change(earlier, initial.psa10));
    }
  }
  return Object.fromEntries(days.map(day => {
    const origins = [...pairedOrigins.get(day)].sort();
    const phases = { down: 0, normal: 0, up: 0, unknown: 0 };
    for (const origin of origins) {
      const changes = changesByOrigin.get(origin) ?? [];
      const phase = changes.length >= MIN_PAIRS ? classifyTemperature(quantile(changes, 0.5)) : 'unknown';
      phases[phase]++;
    }
    return [day, {
      bands: Object.fromEntries(BAND_KEYS.map(key => [key, calibration.horizons?.[day]?.[key] ?? null])),
      checkedOriginDates: origins.length, firstOrigin: origins.at(0) ?? null, lastOrigin: origins.at(-1) ?? null, phases,
      checkpoints: Object.fromEntries(CHECK_DATES.map(date => [date, dates.filter(origin => shift(origin, day) <= date).length])),
    }];
  }));
}

function distribution(values) {
  const numbers = values.filter(Number.isFinite);
  return { count: numbers.length, min: quantile(numbers, 0), p25: quantile(numbers, 0.25), median: quantile(numbers, 0.5),
    p75: quantile(numbers, 0.75), max: quantile(numbers, 1) };
}

function compareCaps(before, after, field) {
  const afterById = new Map(after.map(row => [row.id, row]));
  const deltas = before.flatMap(row => {
    const next = afterById.get(row.id)?.[field];
    return Number.isFinite(row[field]) && Number.isFinite(next) ? [next - row[field]] : [];
  });
  return { before: distribution(before.map(row => row[field])), after: distribution(after.map(row => row[field])),
    delta: distribution(deltas), lower: deltas.filter(delta => delta < 0).length,
    equal: deltas.filter(delta => delta === 0).length, higher: deltas.filter(delta => delta > 0).length };
}

function evaluateAtDays(api, days, includeReference) {
  const { state } = api;
  const previous = state.lockDays;
  state.lockDays = days;
  try {
    const floor = resolveFloor(state.floorCalibration, days + Number(state.efficiencySaleDays ?? 0));
    const rows = [];
    const seen = new Set();
    let duplicates = 0;
    for (const card of api.prepareCalculatedCards(state.cards)) {
      if (seen.has(card.id)) { duplicates++; continue; }
      seen.add(card.id);
      const cap = finite(card.buyLimits?.clean?.finalMaxPrice);
      const candidate = !api.cardSearchExclusions(card).length;
      const trial = includeReference && card.returnForecast?.available && cap != null
        ? api.buildReturnPeriodTrial(card, days) : null;
      rows.push({ id: card.id, cap, candidate, go: candidate && card.purchaseDecision?.verdict === 'GO',
        referenceCap: finite(trial?.normalLimit) });
    }
    return { rows, duplicates, floor: { requested: floor.requestedDays, used: floor.horizonDays,
      exact: state.floorCalibration?.version === FLOOR_VERSION && !floor.periodShortage } };
  } finally {
    state.lockDays = previous;
  }
}

function compareEvaluation(before, after) {
  const a = before.rows.filter(row => row.candidate);
  const b = after.rows.filter(row => row.candidate);
  const aIds = new Set(a.map(row => row.id));
  const bIds = new Set(b.map(row => row.id));
  const aGo = new Set(a.filter(row => row.go).map(row => row.id));
  const bGo = new Set(b.filter(row => row.go).map(row => row.id));
  return {
    candidates: [a.length, b.length], go: [aGo.size, bGo.size],
    candidatesEntered: b.filter(row => !aIds.has(row.id)).length,
    candidatesExited: a.filter(row => !bIds.has(row.id)).length,
    goEntered: [...bGo].filter(id => !aGo.has(id)).length, goExited: [...aGo].filter(id => !bGo.has(id)).length,
    duplicateCatalogRows: [before.duplicates, after.duplicates],
    missingCaps: [before.rows, after.rows].map(rows => rows.filter(row => row.cap == null).length),
    floor: [before.floor, after.floor],
    operationalCaps: compareCaps(before.rows, after.rows, 'cap'),
    commonCandidateCaps: compareCaps(a.filter(row => bIds.has(row.id)), b.filter(row => aIds.has(row.id)), 'cap'),
    exactPeriodReferenceCaps: compareCaps(before.rows, after.rows, 'referenceCap'),
  };
}

function evaluationReport(asOf, days, calibration) {
  const { evaluationAt } = json('data/purchase-limit-model-audit.json');
  if (!Number.isFinite(Date.parse(evaluationAt))) throw Error('保存評価時刻を確認できません');
  const savedDate = jstDate(new Date(evaluationAt));
  if (savedDate > asOf) return { evaluationAt, status: 'saved-input-newer-than-as-of', profiles: [] };

  const { load } = require('./audit_search_profit_consistency');
  const { searchModeProfiles } = require('./search_profile_variants');
  const formal = searchModeProfiles(json('work/priority-search-profiles.json')).map(profile => ({ ...profile, formal: true }));
  const profiles = [...formal, ...json('work/digest-user-profiles.json')];
  const source = read('app.js');
  const listing = json('data/mintore-listing-summary.json');
  const catalogHash = sha256(read('data/pokemon-cards.json').replace(/\r\n/g, '\n'));
  let recovery;
  const results = profiles.map(profile => {
    const params = new URL(profile.url).searchParams;
    const info = { id: profile.id, name: profile.reportName, urlSha256: sha256(profile.url), savedDays: Number(params.get('lock')) || null };
    const usesListing = [...params.keys()].some(key => /^(?:raw)?listing(?:Current|Mean)/i.test(key));
    if (usesListing && listing.catalogHash !== catalogHash) return { ...info, status: 'listing-catalog-version-mismatch' };
    const api = load(source, evaluationAt, { url: profile.url });
    api.state.formalCandidateStockWatch = profile.formal === true;
    if (!profile.formal && api.state.dropGuard === 'b') {
      recovery ??= require('./build_drop_guard_recovery').buildRecent(ROOT);
      api.state.dropGuardRecoveryRecent = recovery;
    }
    if (usesListing) {
      api.state.verifiedListingReferences = listing;
      api.state.verifiedListingCatalogHash = catalogHash;
      api.state.verifiedListingStatus = 'ready';
    }
    const includeReference = calibration.version === RETURN_VERSION && calibration.asOfDate <= savedDate;
    const baseline = evaluateAtDays(api, 91, includeReference);
    const comparisons = Object.fromEntries(days.filter(day => day !== 91).map(day =>
      [day, compareEvaluation(baseline, evaluateAtDays(api, day, includeReference))]));
    return { ...info, status: 'evaluated', comparisons };
  });
  return { evaluationAt, status: 'evaluated', profiles: results };
}

function build(asOf, horizon) {
  const days = horizon === 147 ? [91, 119, 147] : [91, 119];
  const history = readHistory(ROOT, MARKET);
  const market = marketByCard(history, asOf);
  const dates = [...new Set(history.dates.filter(date => validDate(date) && date <= asOf))].sort();
  const git = args => execFileSync('git', args, {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file' },
  });
  const snapshots = [...ARCHIVES.map(ref => JSON.parse(git(['cat-file', 'blob', ref + ':' + FORECAST]))), json(FORECAST)];
  const savedCalibration = json('data/return-horizon-calibration.json');
  const calibration = savedCalibration.asOfDate <= asOf && savedCalibration.version === RETURN_VERSION
    ? savedCalibration : null;
  return {
    asOf, days, inputs: {
      dataCommit: git(['log', '-1', '--format=%H', '--', 'data', MARKET, FORECAST]).trim(),
      forecasts: FORECAST, forecastArchives: ARCHIVES, market: MARKET, marketLatestDate: dates.at(-1) ?? null,
      calibrationAsOf: savedCalibration.asOfDate, calibrationVersion: savedCalibration.version,
      calibrationVersionMismatch: savedCalibration.version !== RETURN_VERSION, productionApproved: savedCalibration.productionApproved,
      researchFingerprint: require('./research_algorithm_fingerprint').at(__dirname),
      searchCodeHash: require('./profile_departure_audit').codeHash(ROOT),
    },
    marketDiagnostics: market.diagnostics,
    forecasts: forecastReport(snapshots, market, asOf, days),
    evidence: calibration ? calibrationEvidence(market, dates, calibration, days) : null,
    evaluation: evaluationReport(asOf, days, savedCalibration),
  };
}

const number = value => value == null ? '—' : new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 }).format(value);
const spread = stats => [stats.min, stats.p25, stats.median, stats.p75, stats.max].map(number).join(' / ');
const arrow = pair => pair.map(number).join(' → ');
const total = (bands, day, field) => bands.reduce((sum, band) => sum + band.outcomes[day][field], 0);
const cell = row => '| ' + row.join(' | ') + ' |';

function render({ asOf, days, inputs, marketDiagnostics, forecasts, evidence, evaluation }) {
  const lines = ['# 91日予測と返却期間の比較', '',
    '集計基準日 ' + asOf + ' JST。保存相場の最終日 ' + (inputs.marketLatestDate ?? '不明') + '。評価は保存時刻 ' + evaluation.evaluationAt + ' に固定。入力データの最終コミット ' + inputs.dataCommit + '。',
    '', '## A. 保存した91日予測と実績',
    '', '予測・実績とも起点価格比の変化率（負は下落）。実績は同じカードの満期日の日次相場を使用。中央差は、照合できた組での実績−中央予測（pt）の中央値。素体の予測値は保存されていないため、同じ対象カードの素体実績のみ集計。',
    '', '標準は保存時のlockが91日の行。上限用は保存された予測期間が91日の行。#239 は標準予測式を変更していないが、保存版と上限用モデルの切り替わりを追えるよう版を分けた。同じカード・起点日は最初に保存された値を採用。',
    '', '| 系列 | 最初の予測保存 | 91日対象 | 起点価格欠測 | 中央欠測 | 91日の弱気欠測 | 期間不明 | 別期間 |',
    '|---|---|---:|---:|---:|---:|---:|---:|'];
  const names = ['標準 #239前', '標準 #239後', '上限用 #239前', '上限用 #239後'];
  for (const [i, key] of SERIES.entries()) {
    const g = forecasts.series[key];
    lines.push(cell([names[i], g.firstSaved ?? '—', ...[g.eligible, g.missingBase, g.missingPrediction, g.missingWeak, g.unknownDays, g.otherDays].map(number)]));
  }
  const f = forecasts.diagnostics;
  const m = marketDiagnostics;
  lines.push('', '予測の重複 ' + number(f.duplicateRows) + ' 行（保存版の重なりを含む。値違い ' + number(f.differingRows) + ' 行、固定履歴で補った行 ' + number(f.archiveOnlyRows) + '）。非対応の予測履歴 ' + number(f.incompatibleFiles) + ' ファイル。日付不正は予測 ' + number(f.invalidDates) +
    ' 行、相場 ' + number(m.invalidDates) + ' 行。相場の重複 ' + number(m.duplicateRows) + ' 行（値・識別子の競合 ' + number(m.conflictingDuplicates) + ' 行は実績対象から除外）。');
  lines.push('', '| 系列・等級 | 実績日 | 照合 | 欠測 | 版違い | 未到来 | 予測なし |',
    '|---|---:|---:|---:|---:|---:|---:|');
  for (const [i, key] of SERIES.entries()) {
    const group = forecasts.series[key];
    if (!group.eligible) continue;
    for (const [grade, bands] of Object.entries(group.grades)) {
      for (const day of days) {
        const counts = ['matched', 'missing', 'versionMismatch', 'pending'].map(field => total(bands, day, field));
        lines.push(cell([names[i] + (grade === 'raw' ? '・素体' : '・PSA10'), day, ...counts.map(number),
          number(bands.reduce((sum, band) => sum + band.missingGradeForecasts, 0))]));
      }
    }
  }
  for (const [i, key] of SERIES.entries()) {
    const group = forecasts.series[key];
    if (!group.eligible) continue;
    lines.push('', '### ' + names[i], '',
      '| 等級 | 倍率 | 予測中央 / 弱気（%） | 実績日 | 到来・照合 | 実績欠測 | 版違い | 未到来（最初の日） | 実績中央 / 下位25%（%） | 中央差（pt） |',
      '|---|---|---:|---:|---:|---:|---:|---|---:|---:|');
    for (const grade of GRADES) {
      for (const [index, band] of group.grades[grade].entries()) {
        for (const days of Object.keys(band.outcomes)) {
          const o = band.outcomes[days];
          lines.push(cell([grade === 'raw' ? '素体' : 'PSA10', BAND_LABELS[index],
            [band.forecastCentralMedianPct, band.forecastWeakMedianPct].map(number).join(' / '),
            days, number(o.matched), number(o.missing), number(o.versionMismatch),
            '未到来 ' + number(o.pending) + '組' + (o.firstDue ? '（' + o.firstDue + '）' : ''),
            [o.medianPct, o.p25Pct].map(number).join(' / '), number(o.medianActualMinusCentralPp)]));
        }
      }
    }
  }
  lines.push('', '### 確認日の到来見込み', '',
    '今回保存済みの91日予測で、確認日までに満期を迎えるカード×起点日。括弧はその日ちょうどの件数。実際の照合数は当日の観測次第。',
    '', '| 確認日 | 実績期限 | 標準 #239前 | 標準 #239後 | 上限用 #239前 | 上限用 #239後 | 観測起点の上限 |',
    '|---|---:|---:|---:|---:|---:|---:|');
  for (const date of CHECK_DATES) {
    for (const day of days) {
      const groups = SERIES.map(key => forecasts.series[key].checkpoints[date][day]);
      lines.push(cell([date, day, ...groups.map(row => number(row.total) + '（' + number(row.newlyDue) + '）'),
        number(evidence?.[day]?.checkpoints[date])]));
    }
  }
  lines.push('', '## B. 同じ保存値・URLで返却日数を変更', '',
    '現行評価は各URLの返却日数だけ91日／比較日に上書き。候補・GOは検索適合カード内の件数。運用上限差は美品の上限を同じカードで引き算（長い期間から91日を引く）。分布は最小 / 下位25% / 中央 / 上位25% / 最大（円）。',
    '', '同期間の観測による参考上限は既存の返却参考試算の中央採算上限。参考試算の採用フラグは保存値のまま。候補・GOには現行評価の期間判定が適用される。',
    '', '運用上限は、返却日数を含む保存設定が一致した場合に既存の上限履歴を使う。返却参考の保存版 ' + inputs.calibrationVersion + '（' + inputs.calibrationAsOf + '、承認 ' +
    (inputs.productionApproved ? '済み' : 'なし') + '、版違い ' + Number(inputs.calibrationVersionMismatch) + '）。');
  if (evidence) {
    lines.push('', '基準日の局面は、その起点日に観測されたカードの30日前比の中央値で分類（300枚以上。−5%以下は下げ、+5%以上は上げ）。',
      '', '| 期間 | 保存版の起点数 / 組 / 枚 | 照合した起点範囲 | 下げ / 普通 / 上げ / 不明 | 中央 / 弱気（%） | 独立した根拠 |',
      '|---|---:|---|---:|---:|---|');
    for (const [day, e] of Object.entries(evidence)) {
      const all = e.bands.all;
      lines.push(cell([day, [all?.originDates, all?.pairs, all?.cards].map(number).join(' / '),
        (e.firstOrigin ?? '—') + ' ～ ' + (e.lastOrigin ?? '—') + '（' + number(e.checkedOriginDates) + '日）',
        Object.values(e.phases).map(number).join(' / '),
        [all?.centralRatio, all?.bearishRatio].map(ratio => number(positive(ratio) ? change(1, ratio) : null)).join(' / '),
        all?.enoughIndependentEvidence ? 'あり' : '蓄積中']));
    }
  } else lines.push('', '基準日集計は、指定日以前の対応する保存版がそろい次第表示。');
  if (!evaluation.profiles.length) lines.push('', '保存評価時刻が指定日より後のため、比較は保留。');

  for (const day of days.filter(day => day !== 91)) {
    if (!evaluation.profiles.length) break;
    lines.push('', '### 91日 → ' + day + '日', '',
      '| 条件 | 保存日数 | 候補 前後（増 / 減） | GO 前後（増 / 減） | 現行モデルの要求→採用日数（91日側 / 比較側） | 上限を照合した枚数 | 上限差の分布 | 下 / 同 / 上 | 上限欠測 | 重複 |',
      '|---|---:|---:|---:|---|---:|---:|---:|---:|---:|');
    for (const profile of evaluation.profiles) {
      const r = profile.comparisons?.[day];
      const label = profile.name + '（' + profile.id + '）';
      if (!r) {
        lines.push(cell([label, number(profile.savedDays), '保留（出品数・カード原票の版違い）', '—', '—', '—', '—', '—', '—', '—']));
        continue;
      }
      const cap = r.operationalCaps;
      const floor = r.floor.map(f => f.requested + '→' + f.used + (f.exact ? '' : '（期間不足）')).join(' / ');
      lines.push(cell([label, number(profile.savedDays), arrow(r.candidates) + '（+' + r.candidatesEntered + ' / −' + r.candidatesExited + '）',
        arrow(r.go) + '（+' + r.goEntered + ' / −' + r.goExited + '）', floor, number(cap.delta.count), spread(cap.delta),
        [cap.lower, cap.equal, cap.higher].map(number).join(' / '), arrow(r.missingCaps), arrow(r.duplicateCatalogRows)]));
    }
    lines.push('', '| 条件 | 共通候補の上限差中央値（枚数） | 同期間の参考上限を照合した枚数 | 参考上限差の分布 |',
      '|---|---:|---:|---:|');
    for (const profile of evaluation.profiles) {
      const r = profile.comparisons?.[day];
      if (!r) continue;
      const common = r.commonCandidateCaps.delta;
      const reference = r.exactPeriodReferenceCaps.delta;
      lines.push(cell([profile.id, number(common.median) + '（' + number(common.count) + '）', number(reference.count), spread(reference)]));
    }
  }
  lines.push('', '使用した研究指紋 ' + inputs.researchFingerprint + '。検索 codeHash ' + inputs.searchCodeHash + '。');
  return lines.join('\n') + '\n';
}

function args(argv) {
  const { values } = parseArgs({ args: argv, options: {
    asof: { type: 'string', default: jstDate(new Date()) },
    horizon: { type: 'string', default: '119' }, json: { type: 'boolean' },
  } });
  if (!validDate(values.asof)) throw Error('--asof は YYYY-MM-DD の実在する日付を指定してください');
  if (!['119', '147'].includes(values.horizon)) throw Error('--horizon は 119 または 147 を指定してください');
  return values;
}

if (require.main === module) {
  try {
    const options = args(process.argv.slice(2));
    const report = build(options.asof, Number(options.horizon));
    process.stdout.write(options.json ? JSON.stringify(report, null, 2) + '\n' : render(report));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { args, bucket, marketByCard, forecastReport, calibrationEvidence, evaluateAtDays, compareEvaluation, render };
