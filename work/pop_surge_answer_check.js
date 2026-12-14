'use strict';

// Local answer check for the PSA10 population warning. Only the report JSON is written.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { atomicWrite } = require('./acquisition_retry');
const { day } = require('../gemrate-pop-model');
const { POP_SURGE_MIN_PCT, popSurgeComparison } = require('./build_store_sheet');
const { readHistory } = require('./history_partitions');
const { dailyRows } = require('./build_psa10_period_statistics');
const { listingDays } = require('./build_market_trend');
const { RULE: { stage2MinPsa10 } } = require('./bottom_watch');

const SUMMARY_FILE = 'data/gemrate-reference-summary.json';
const MARKET_FILE = 'work/market_stability_history.json';
const OUTPUT_FILE = 'work/pop-surge-answer-check.json';
const DAY = 86400000;
const FOLLOW_UP_DAYS = 30;
const PRICE_MAX_AGE_DAYS = 3;
const GROUPS = ['fixed', 'percentile', 'other'];
const LABELS = {
  fixed: 'Fixed >= ' + POP_SURGE_MIN_PCT.toFixed(1) + '%',
  percentile: 'At or above P90',
  other: 'Below P90',
};

function shift(date, days) {
  return new Date(day(date) + days * DAY).toISOString().slice(0, 10);
}

function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position), upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function round(value, places) {
  return value === null ? null : Number(value.toFixed(places)) || 0;
}

function latestPrice(rows, date) {
  const oldest = shift(date, -PRICE_MAX_AGE_DAYS);
  return rows.findLast(row => row[0] <= date && row[0] >= oldest)?.[2] ?? null;
}

// One D per saved version: the latest observation that can measure a 30-day POP change.
function originDate(gemrate) {
  let date = null;
  for (const [id, summary] of Object.entries(gemrate?.population?.cards || {})) {
    const row = gemrate.cards?.[id];
    if (row && (date === null || row[3] > date) && popSurgeComparison(row, summary, day(row[3]))) {
      date = row[3];
    }
  }
  return date;
}

function stage2Prices(listings, date, pricesFor) {
  const latest = new Map();
  for (const listingDate of [...listings.keys()].filter(d => d <= date).sort()) {
    for (const [id, observation] of listings.get(listingDate)) latest.set(id, observation);
  }
  const prices = new Map();
  for (const [id, { psa, raw }] of latest) {
    if (!(psa?.lower > 0 || raw?.lower > 0)) continue;
    const price = latestPrice(pricesFor(id), date);
    if (price >= stage2MinPsa10) prices.set(id, price);
  }
  return prices;
}

function measure(gemrate, date, followUp, stage2, pricesFor) {
  const referenceDay = day(date);
  const classified = [];
  let measurablePop = 0;
  for (const [id, summary] of Object.entries(gemrate.population.cards)) {
    const recent = popSurgeComparison(gemrate.cards?.[id], summary, referenceDay);
    if (!recent) continue;
    measurablePop++;
    if (stage2.has(id)) classified.push({ id, rate: recent.rate });
  }

  const percentile90 = quantile(classified.map(card => card.rate), 0.9);
  const changes = { fixed: [], percentile: [], other: [] };
  for (const { id, rate } of classified) {
    const group = rate >= percentile90 ? 'percentile' : 'other';
    const aboveFixed = rate >= POP_SURGE_MIN_PCT;
    const before = stage2.get(id), after = latestPrice(pricesFor(id), followUp);
    const change = after === null ? null : (after - before) * 100 / before;
    changes[group].push(change);
    if (aboveFixed) changes.fixed.push(change);
  }
  return { measurablePop, percentile90, changes };
}

function summarize(changes) {
  const compared = changes.filter(change => change !== null);
  const up = compared.filter(change => change > 0).length;
  const down = compared.filter(change => change < 0).length;
  return { classified: changes.length, compared: compared.length, missingPrices: changes.length - compared.length,
    medianChangePct: round(quantile(compared, 0.5), 2), up, flat: compared.length - up - down, down };
}

function summarizeGroups(changes) {
  return Object.fromEntries(GROUPS.map(group => [group, summarize(changes[group])]));
}

function check(history, versions, readListings) {
  const dates = (history.dates || []).filter(date => day(date) !== null).sort();
  if (!dates.length) throw new Error('Saved market price history has no valid dates');
  const from = dates[0], through = dates.at(-1);
  const prices = new Map();
  const pricesFor = id => {
    if (!prices.has(id)) {
      prices.set(id, dailyRows(history.cards?.[id]).sort((a, b) => a[0].localeCompare(b[0], 'en')));
    }
    return prices.get(id);
  };
  const stage2ByDate = new Map();
  const pool = { fixed: [], percentile: [], other: [] };
  const origins = [], futureOrigins = [];
  let stage2Cards = 0, measurablePopCards = 0;
  for (const { sha, gemrate } of versions) {
    const date = originDate(gemrate);
    if (date === null || date < from) continue;
    const followUp = shift(date, FOLLOW_UP_DAYS);
    const origin = { sha, date, followUp };
    if (followUp > through) {
      futureOrigins.push(origin);
      continue;
    }

    if (!stage2ByDate.has(date)) {
      stage2ByDate.set(date, stage2Prices(readListings(date), date, pricesFor));
    }
    const stage2 = stage2ByDate.get(date);
    const { measurablePop, percentile90, changes } = measure(gemrate, date, followUp, stage2, pricesFor);
    for (const group of GROUPS) {
      for (const change of changes[group]) pool[group].push(change);
    }
    stage2Cards += stage2.size;
    measurablePopCards += measurablePop;
    origins.push({ ...origin, stage2Cards: stage2.size, measurablePopCards: measurablePop,
      missingStage2Pop: stage2.size - changes.percentile.length - changes.other.length,
      percentile90Pct: round(percentile90, 3), groups: summarizeGroups(changes) });
  }
  const byDateAndSha = (a, b) => a.date.localeCompare(b.date, 'en') || a.sha.localeCompare(b.sha, 'en');
  const groups = summarizeGroups(pool);
  return { version: 1, priceHistory: { from, through, days: dates.length }, followUpDays: FOLLOW_UP_DAYS,
    priceMaxAgeDays: PRICE_MAX_AGE_DAYS, fixedThresholdPct: POP_SURGE_MIN_PCT,
    origins: origins.sort(byDateAndSha), futureOrigins: futureOrigins.sort(byDateAndSha),
    total: { versions: origins.length, dates: stage2ByDate.size, stage2Cards, measurablePopCards,
      missingStage2Pop: stage2Cards - groups.percentile.classified - groups.other.classified, groups } };
}

function* savedVersions(root) {
  const git = (...args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  });
  const shas = git('log', '--format=%H', '--diff-filter=d', 'HEAD', '--', SUMMARY_FILE).trim().split(/\r?\n/).filter(Boolean);
  for (const sha of shas) {
    yield { sha, gemrate: JSON.parse(git('show', sha + ':' + SUMMARY_FILE)) };
  }
}

function formatTable(report) {
  const percent = (value, places) => value === null ? '-' : value.toFixed(places) + '%';
  const rows = [
    ['D', 'D+30', 'Version', 'P90', 'Group', 'Classified', 'Compared', 'Missing', 'Median', 'Up/Flat/Down'],
    ...report.origins.flatMap(origin => GROUPS.map(group => [
      origin.date, origin.followUp, origin.sha.slice(0, 9), percent(origin.percentile90Pct, 3), LABELS[group],
      ...formatGroup(origin.groups[group]),
    ])),
    ...GROUPS.map(group => ['TOTAL', '-', report.total.versions, '-', LABELS[group],
      ...formatGroup(report.total.groups[group])]),
  ];
  function formatGroup(group) {
    return [group.classified, group.compared, group.missingPrices, percent(group.medianChangePct, 2),
      [group.up, group.flat, group.down].join('/')];
  }
  const separator = rows[0].map(() => '---');
  rows.splice(1, 0, separator);
  return rows.map(row => '| ' + row.join(' | ') + ' |').join('\n');
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const report = check(readHistory(root, MARKET_FILE), savedVersions(root), date => listingDays(root, date));
  atomicWrite(path.join(root, OUTPUT_FILE), report);
  console.log(formatTable(report));
}

module.exports = { check, formatTable };
