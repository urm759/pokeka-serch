'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { atomicWrite } = require('./acquisition_retry');
const { gradingPace } = require('./build_market_trend');
const { calendarDay } = require('./psa10_observation_evidence');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = 'data/gemrate-reference-summary.json';
const HISTORY = 'data/market-grading-history.json';

function record(days, date, grading) {
  if (!grading) return;
  days.set(date, {
    date, cards: grading.cards,
    submitted: { pacePct: grading.submitted.pacePct }, psa10: { pacePct: grading.pacePct },
    gemRate: { recent: grading.gemRate.week, long: grading.gemRate.month },
  });
}

function backfill(root, days) {
  const git = args => execFileSync('git', ['--no-lazy-fetch', ...args], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
  const log = git(['log', '--format=%H %ct', '--', SOURCE]).toString().trim();
  const snapshots = new Map();
  for (const line of log.split(/\r?\n/).filter(Boolean)) {
    const [hash, seconds] = line.split(' ');
    const now = Number(seconds) * 1000;
    const date = calendarDay(new Date(now).toISOString());
    if (!snapshots.has(date) || now > snapshots.get(date).now) snapshots.set(date, { hash, now });
  }

  // gradingPace reads its input relative to a root. Keep each historical blob private and transient.
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'market-grading-'));
  try {
    fs.mkdirSync(path.join(staging, 'data'));
    for (const [date, { hash, now }] of snapshots) {
      fs.writeFileSync(path.join(staging, SOURCE), git(['show', hash + ':' + SOURCE]));
      record(days, date, gradingPace(staging, now));
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function build(root = ROOT, includeHistory = false) {
  const file = path.join(root, HISTORY);
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { days: [] };
  const days = new Map(previous.days.map(row => [row.date, row]));
  if (includeHistory) backfill(root, days);
  const trend = JSON.parse(fs.readFileSync(path.join(root, 'data/market-trend.json'), 'utf8'));
  // Use the daily report's own date and evaluated pace, including on same-day retries.
  const reports = includeHistory ? trend.days : trend.days.slice(-1);
  for (const report of reports) record(days, report.date, report.grading);
  const output = { version: 1, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  if (JSON.stringify(previous) !== JSON.stringify(output)) atomicWrite(file, output);
  return output;
}

if (require.main === module) {
  const history = build(ROOT, process.argv.includes('--backfill'));
  console.log('Grading history: ' + history.days.length + ' days');
}
module.exports = { build };
