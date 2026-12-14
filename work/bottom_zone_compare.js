'use strict';

// Saved daily reports freeze the origins. The only persistent output is work/bottom-zone-compare.json.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { quantile } = require('../return-horizon-model');
const { calendarDay, identity } = require('./psa10_observation_evidence');
const { readHistory, from: historyFrom } = require('./history_partitions');
const { dailyRows } = require('./build_psa10_period_statistics');
const { atomicWrite } = require('./acquisition_retry');

const ROOT = path.join(__dirname, '..');
const DIGEST = 'data/daily-digest.json';
const WATCH = 'data/bottom-watch-history.json';
const TREND = 'data/market-trend.json';
const FLOOR = 'data/floor-calibration.json';
const MARKET = 'work/market_stability_history.json';
const OUTPUT = 'work/bottom-zone-compare.json';
const SINCE = '2026-12-03'; // First mainline release of the market trend.
const DAYS = [30, 60, 91];
const DAY_MS = 86400000;
const MAX_ORIGIN_AGE = 3; // Same origin window as bottom_watch and pop_surge_answer_check.
const SIGNALS = ['bottom', 'listing', 'trades', 'pop', 'raw'];
const shift = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
const rounded = value => value == null ? null : Number(value.toFixed(2)) || 0;
const read = (root, file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, ''));
const proof = row => row[10]?.[1] || null;

function priceRows(rows, date) {
  return dailyRows(rows).filter(row => row[0] <= date).sort((a, b) => a[0].localeCompare(b[0]));
}

function freezeVersions(versions) {
  const dates = new Map();
  for (const version of versions) {
    const { digest, committedAt } = version;
    const date = digest.date;
    if (calendarDay(digest.generatedAt) !== date || calendarDay(committedAt) !== date ||
        Date.parse(digest.generatedAt) > Date.parse(committedAt)) continue;
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(version);
  }
  return [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, sameDay]) => {
    // A tie keeps the first-parent version nearest to the input commit.
    sameDay.sort((a, b) => Date.parse(b.digest.generatedAt) - Date.parse(a.digest.generatedAt));
    const fresh = sameDay.filter(({ digest }) => digest.market?.asOf === date && digest.market.phase?.key);
    const watch = sameDay.filter(({ digest }) => digest.bottomWatch?.asOf === date);
    return {
      date, phase: fresh[0] || null, watch: watch[0] || null,
      versions: sameDay.length,
      phaseVersions: fresh.map(({ sha, digest }) => ({ sha, phase: digest.market.phase.key })),
      watchVersions: watch.map(({ sha, digest }) => ({ sha, counts: digest.bottomWatch.counts })),
    };
  });
}

function watchRows(date, entries, history, listings, gemrate, { signalsFor, RULE }, saved) {
  const eligible = new Map();
  const earliest = shift(date, -MAX_ORIGIN_AGE);
  const recentListings = [...listings.keys()].filter(d => d >= earliest && d <= date).sort();
  for (const entry of entries) {
    const { id, plan, tolerance } = entry;
    if (eligible.has(id)) continue;
    const rows = priceRows(history.cards[id], date);
    const last = rows.at(-1);
    const listing = recentListings.map(d => listings.get(d).get(id)).filter(Boolean).at(-1);
    if (!last || last[0] < earliest || last[2] < RULE.stage2MinPsa10 ||
        !(listing?.psa?.lower > 0 || listing?.raw?.lower > 0)) continue;
    const knownPop = gemrate?.cards?.[id]?.[3] > date ? null : gemrate;
    const { values, count } = signalsFor(id, rows, listings, knownPop, date);
    const bits = values.map(value => value === null ? '-' : value ? '1' : '0').join('');
    eligible.set(id, { id, plan, tolerance, date, priceDate: last[0], price: last[2], proof: proof(last),
      bits, count, listed: Object.hasOwn(saved, id), replayListed: values[0] === true && count >= RULE.minSignals });
  }
  return [...eligible.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function verifyWatch(rows, saved, expected, signalOrder, savedRule, rule) {
  const differences = rows.filter(row => row.listed !== row.replayListed ||
    (row.listed && (row.bits !== saved[row.id][1] || row.price !== saved[row.id][2] || row.plan !== saved[row.id][8])))
    .map(row => row.id);
  const ids = new Set(rows.map(row => row.id));
  differences.push(...Object.keys(saved).filter(id => !ids.has(id)));
  const sameRule = signalOrder?.join() === SIGNALS.join() &&
    Object.entries(rule).every(([key, value]) => savedRule?.[key] === value);
  return { expected, replayed: rows.length, expectedListed: Object.keys(saved).length, sameRule, differences,
    verified: expected === rows.length && differences.length === 0 && sameRule };
}

function phaseRows(date, key, history, catalog) {
  const versions = new Map(catalog.map(card => [card.id, card.identityKey || card.id]));
  return Object.keys(history.cards).sort().flatMap(id => {
    const row = priceRows(history.cards[id], date).at(-1);
    return row?.[0] === date ? [{ id, date, priceDate: date, price: row[2], proof: proof(row),
      catalogIdentity: versions.get(id) || null, phase: key }] : [];
  });
}

function outcomes(origins, actual, through, catalog = new Map()) {
  const prices = new Map();
  return Object.fromEntries(DAYS.map(days => [days, origins.map(origin => {
    const due = shift(origin.date, days);
    if (!prices.has(origin.id)) {
      prices.set(origin.id, new Map(priceRows(actual.cards[origin.id], through).map(row => [row[0], row])));
    }
    const end = prices.get(origin.id).get(due);
    if (due > through) return { origin, due, result: 'pending' };
    if (!end) return { origin, due, result: 'missing' };
    const startIdentity = origin.proof || (origin.catalogIdentity && identity({ identityKey: origin.catalogIdentity }));
    const endIdentity = proof(end);
    const currentIdentity = catalog.get(origin.id);
    if ((startIdentity && endIdentity && startIdentity !== endIdentity) ||
        (!endIdentity && origin.catalogIdentity && currentIdentity && origin.catalogIdentity !== currentIdentity)) {
      return { origin, due, result: 'versionMismatch' };
    }
    return { origin, due, result: 'matched', legacyIdentity: !origin.proof || !proof(end),
      change: (end[2] - origin.price) * 100 / origin.price };
  })]));
}

function summarize(rows) {
  const changes = rows.filter(row => row.result === 'matched').map(row => row.change);
  const pendingDates = rows.filter(row => row.result === 'pending').map(row => row.due).sort();
  const ids = new Set(rows.map(({ origin }) => origin.id));
  const up = changes.filter(value => value > 0).length;
  return {
    origins: rows.length, cards: ids.size, repeatedRows: rows.length - ids.size,
    dates: new Set(rows.map(({ origin }) => origin.date)).size,
    matched: changes.length, pending: pendingDates.length, missingOnDueDate: rows.filter(row => row.result === 'missing').length,
    versionMismatch: rows.filter(row => row.result === 'versionMismatch').length,
    legacyIdentity: rows.filter(row => row.legacyIdentity).length,
    medianPct: rounded(quantile(changes, 0.5)), lowerQuartilePct: rounded(quantile(changes, 0.25)),
    upPct: changes.length ? rounded(up * 100 / changes.length) : null,
    firstPendingDue: pendingDates[0] ?? null, lastPendingDue: pendingDates.at(-1) ?? null,
  };
}

function firstByCard(rows) {
  const seen = new Set();
  return rows.filter(row => {
    const id = row.catalogIdentity || row.proof || row.id;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function withToleranceBands(rows) {
  // Fix the median separately for each day's plan, using both groups and all finite origin tolerances.
  const plans = Map.groupBy(rows, row => row.plan);
  const thresholds = Object.fromEntries([...plans].map(([plan, cards]) =>
    [plan, quantile(cards.map(card => card.tolerance), 0.5)]));
  return { thresholds, rows: rows.map(row => ({ ...row,
    toleranceBand: !Number.isFinite(row.tolerance) ? 'unknown' : row.tolerance >= thresholds[row.plan] ? 'high' : 'low' })) };
}

function comparison(origins, actual, through, groups, catalog) {
  return Object.fromEntries(Object.entries(outcomes(origins, actual, through, catalog)).map(([days, rows]) =>
    [days, Object.fromEntries(Object.entries(groups).map(([key, select]) =>
      [key, summarize(rows.filter(({ origin }) => select(origin)))]))]));
}

function check(daily, actual, through, catalog) {
  const watch = daily.flatMap(day => day.watch?.rows || []);
  const phase = daily.flatMap(day => day.phase?.rows || []);
  const watchGroups = { listed: row => row.listed, other: row => !row.listed };
  const phaseGroups = { lit: row => row.phase === 'bottom', unlit: row => row.phase !== 'bottom' };
  const toleranceGroups = Object.fromEntries(['high', 'low', 'unknown'].flatMap(band => Object.entries(watchGroups)
    .map(([key, select]) => [key + '_' + band, row => select(row) && row.toleranceBand === band])));
  const signals = Object.fromEntries(SIGNALS.flatMap((name, index) => ['1', '0', '-'].map(bit =>
    [name + '_' + bit, row => row.bits?.[index] === bit])));
  const byDay = (day, groups) => comparison(day?.rows || [], actual, through, groups, catalog);
  return {
    watch: comparison(watch, actual, through, watchGroups, catalog),
    watchFirstByCard: comparison(firstByCard(watch), actual, through, watchGroups, catalog),
    phase: comparison(phase, actual, through, phaseGroups, catalog),
    phaseFirstByCardPerGroup: Object.fromEntries(Object.entries(phaseGroups).map(([key, select]) =>
      [key, comparison(firstByCard(phase.filter(select)), actual, through, { [key]: () => true }, catalog)])),
    tolerance: comparison(watch, actual, through, toleranceGroups, catalog),
    signals: comparison(watch, actual, through, signals, catalog),
    byDay: daily.map(({ date, watch, phase }) => ({ date, watch: byDay(watch, watchGroups), phase: byDay(phase, phaseGroups) })),
  };
}

const OFFLINE = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_ALLOW_PROTOCOL: '' };
const git = (...args) => execFileSync('git', ['-c', 'safe.directory=' + ROOT.replace(/\\/g, '/'), ...args],
  { cwd: ROOT, encoding: 'utf8', env: OFFLINE, maxBuffer: 64 * 1024 * 1024 });
const blob = (sha, file) => JSON.parse(git('show', sha + ':' + file));
const savedMarket = sha => historyFrom(MARKET, file => git('show', sha + ':' + file));
function inputVersions(ref) {
  return git('log', '--first-parent', '--since=' + SINCE + 'T00:00:00+09:00', '--diff-filter=d',
    '--format=%H%x09%cI', ref, '--', DIGEST).trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [sha, committedAt] = line.split('\t');
    return { sha, committedAt, digest: blob(sha, DIGEST) };
  });
}

// Source and input snapshots live in an isolated temporary directory. Neither archive
// replay nor the audit loader rewrites the repository or uses a network transport.
const REPLAY_INPUTS = new Set([
  DIGEST, WATCH, TREND, FLOOR, MARKET, 'index.html', 'work/digest-user-profiles.json',
  ...('buyback-observation-summary card-catalog-completion cardrush-stock-summary challenge-tier-config ' +
    'drop-guard-recovery drop-guard-recovery-recent drop-guard-thresholds evaluation-governance evaluation-model ' +
    'fixed-price-reference-index gemrate-reference-summary hareruya2-stock-summary magi-stock-summary ' +
    'market-research-summary market-stability-summary mintore-listing-summary operational-limit-history ' +
    'pokemon-cards pokemon-cards-meta psa10-period-summary psa-japan-services psa-population-summary ' +
    'regulation-policy return-horizon-calibration shop-buyback-summary snkr-listing-summary snkr-raw-flip-summary ' +
    'state-a-price-evidence torecacamp-stock-summary update-status yuyutei-stock-summary buyback-posting-coverage')
    .split(' ').map(name => 'data/' + name + '.json'),
]);

function snapshot(sha, run, code = true) {
  const temp = path.resolve(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'bottom-zone-replay-'));
  if (path.dirname(root) !== temp || !path.basename(root).startsWith('bottom-zone-replay-')) {
    throw Error('Unexpected archive replay directory');
  }
  try {
    const files = git('ls-tree', '-r', '--name-only', sha).split(/\r?\n/).filter(file =>
      (code ? REPLAY_INPUTS.has(file) : file === MARKET || file === 'data/pokemon-cards.json') ||
      file.startsWith('work/market_stability_history-parts/') ||
      (code && (file.startsWith('work/mintore-listing-history/') || /^[\w-]+\.js$/.test(file) ||
        /^work\/(?!test_)[\w-]+\.js$/.test(file))));
    const archive = path.join(root, 'input.tar');
    git('archive', '--output=' + archive, sha, '--', ...files);
    execFileSync('tar', ['-xf', archive, '-C', root], { env: OFFLINE });
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function replayWatch({ sha, digest }, date) {
  return snapshot(sha, root => {
    const saved = read(root, WATCH);
    const day = saved.days.find(row => row.date === date);
    if (!day) return { sha, rows: [], issue: 'missing-watch-record' };
    const replay = JSON.parse(execFileSync(process.execPath, [__filename, '--replay', root],
      { env: OFFLINE, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
    const verifier = verifyWatch(replay.rows, day.cards, digest.bottomWatch.counts.eligible,
      saved.signals, saved.rule, replay.rule);
    const listedCountMatches = Object.keys(day.cards).length === digest.bottomWatch.counts.listed;
    const confirmed = listedCountMatches && verifier.verified;
    return { sha, floorDate: replay.floorDate, generatedAt: digest.generatedAt, auditAt: digest.auditAt,
      verifier, listedCountMatches, listedSaved: Object.keys(day.cards).sort(), confirmed,
      ...withToleranceBands(confirmed ? replay.rows : []) };
  });
}

function replayArchivedWatch(root) {
  const digest = read(root, DIGEST);
  const date = digest.bottomWatch.asOf;
  const at = digest.auditAt;
  if (!Number.isFinite(Date.parse(at)) || Date.parse(at) > Date.parse(digest.generatedAt)) {
    throw Error('Invalid saved profile audit time');
  }
  const NativeDate = Date;
  globalThis.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [at])); }
    static now() { return NativeDate.parse(at); }
  };
  const saved = read(root, WATCH).days.find(row => row.date === date);
  const floorFile = path.join(root, FLOOR);
  const floorDate = fs.existsSync(floorFile) ? read(root, FLOOR).updatedAt : null;
  if (floorDate && floorDate > date) throw Error('Floor calibration newer than the watch origin');
  const load = require(path.join(root, 'work/audit_search_profit_consistency.js'));
  const originalLoad = load.load;
  let api, cards;
  // Expose the existing display calculation only in the archived audit VM.
  const marker = '// Browser event bindings start here;';
  load.load = (source, ...args) => {
    if (!source.includes(marker)) throw Error('Archived app binding marker missing');
    const observer = 'state.bottomZoneTolerance = card => dropGuardAssessment(card, searchProfitView(card)).tolerance;\n';
    api = originalLoad(source.replace(marker, observer + marker), ...args);
    const prepare = api.prepareCalculatedCards;
    api.prepareCalculatedCards = (...args) => {
      const result = prepare(...args);
      cards = new Map(result.map(card => [card.id, card]));
      return result;
    };
    return api;
  };
  const watch = require(path.join(root, 'work/bottom_watch.js'));
  const { evaluate } = require(path.join(root, 'work/digest_user_profiles.js'));
  const history = readHistory(root, MARKET);
  const listings = require(path.join(root, 'work/build_market_trend.js')).listingDays(root, date);
  const gemrateFile = 'data/gemrate-reference-summary.json';
  const gemrate = fs.existsSync(path.join(root, gemrateFile)) ? read(root, gemrateFile) : null;
  const definitions = read(root, 'work/digest-user-profiles.json');
  const entries = new Map();
  for (const profile of definitions) {
    const entry = evaluate(root, profile, at, digest.baselineState?.ids?.[profile.id] || []);
    const newEntries = entry.watch.filter(row => !entries.has(row.id)).map(({ id }) => ({ id, plan: profile.id }));
    const eligible = watchRows(date, newEntries, history, listings, gemrate, watch, saved.cards);
    const tolerances = new Map(eligible.map(row => [row.id, api.state.bottomZoneTolerance(cards.get(row.id))]));
    for (const row of newEntries) {
      const card = cards.get(row.id);
      entries.set(row.id, { ...row, tolerance: tolerances.get(row.id) ?? null,
        catalogIdentity: card?.identityKey || card?.id || null });
    }
  }
  const rows = watchRows(date, entries.values(), history, listings, gemrate, watch, saved.cards)
    .map(row => ({ ...row, catalogIdentity: entries.get(row.id).catalogIdentity }));
  return { floorDate, rule: watch.RULE, rows };
}

function replayPhase({ sha, digest }, date) {
  const phase = digest.market.phase;
  const from = (history, catalog) => ({ sha, key: phase.key, since: phase.since,
    generatedAt: digest.generatedAt, rows: phaseRows(date, phase.key, history, catalog) });
  return snapshot(sha, root => from(readHistory(root, MARKET), read(root, 'data/pokemon-cards.json')), false);
}

function build(ref) {
  const input = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const actual = savedMarket(input);
  const latestPriceDate = [...actual.dates].sort().at(-1);
  if (!latestPriceDate) throw Error('Saved market price history has no valid dates');
  const through = [latestPriceDate, blob(input, DIGEST).date].sort().at(-1);
  const reported = freezeVersions(inputVersions(input)).filter(day => day.date <= through);
  const daily = reported.map(day => ({ date: day.date, versions: day.versions, phaseVersions: day.phaseVersions,
    watchVersions: day.watchVersions, phase: day.phase ? replayPhase(day.phase, day.date) : null,
    watch: day.watch ? replayWatch(day.watch, day.date) : null }));
  const trend = blob(input, TREND);
  const catalog = new Map(blob(input, 'data/pokemon-cards.json').map(card => [card.id, card.identityKey || card.id]));
  const shown = new Set(daily.filter(day => day.phase?.key === 'bottom').map(day => day.date));
  return {
    version: 1, input, through, latestPriceDate,
    fingerprint: require('./research_algorithm_fingerprint').at(__dirname),
    codeHash: require('./profile_departure_audit').codeHash(ROOT), originFrom: SINCE, followUpDays: DAYS, originPriceMaxAgeDays: MAX_ORIGIN_AGE,
    historicalTrendOnly: trend.days.filter(row => row.phase?.key === 'bottom' && row.date <= through && !shown.has(row.date))
      .map(row => ({ date: row.date, asOf: row.asOf, since: row.phase.since })),
    daily, ...check(daily, actual, through, catalog),
  };
}

function format(report) {
  const lines = ['| Group | Days | Origins | Cards | Compared | Pending | Missing date | Version mismatch | Median % | P25 % | Up % | Next due | Last due |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |'];
  for (const section of ['watch', 'phase', 'tolerance', 'signals']) {
    for (const [days, groups] of Object.entries(report[section])) {
      for (const [key, g] of Object.entries(groups)) {
        lines.push('| ' + [section + '/' + key, days, g.origins, g.cards, g.matched, g.pending,
          g.missingOnDueDate, g.versionMismatch, g.medianPct, g.lowerQuartilePct, g.upPct,
          g.firstPendingDue, g.lastPendingDue].map(value => value ?? '—').join(' | ') + ' |');
      }
    }
  }
  return lines.join('\n');
}

if (require.main === module) {
  const { values } = parseArgs({ options: { ref: { type: 'string' }, replay: { type: 'string' } } });
  if (values.replay) {
    process.stdout.write(JSON.stringify(replayArchivedWatch(values.replay)));
  } else {
    // Output-only commits leave the default frozen input unchanged.
    const ref = values.ref || git('log', '-1', '--first-parent', '--format=%H', 'HEAD', '--', 'data', MARKET).trim();
    const report = build(ref);
    atomicWrite(path.join(ROOT, OUTPUT), report, 0);
    console.log(format(report));
  }
}

module.exports = { freezeVersions, watchRows, verifyWatch, phaseRows, outcomes, summarize, withToleranceBands, check };
