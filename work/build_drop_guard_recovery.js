const { readHistory } = require('./history_partitions');
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { median } = require("../market-analysis");
const { recentHold, recentStart } = require("../drop-guard-recovery");

const ROOT = path.join(__dirname, "..");
const FIXED_FILE = "data/drop-guard-recovery.json";
const RECENT_FILE = "data/drop-guard-recovery-recent.json";
const HISTORY_FILE = "work/market_stability_history.json";
const BACKTEST_FILE = "work/market_backtest_history.json";
const AS_OF = "2026-12-03";
const SOURCE_COMMIT = "c08dac34e63f2227eb65301dab80a6672118306f";
const BEFORE = ["2026-09-06", "2026-09-12"];
const BOTTOM = ["2026-09-13", "2026-09-28"];
const DAY_MS = 86400000;

const read = (root, file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const validPrice = price => Number.isFinite(price) && price > 0;
const during = (rows, [start, end]) => rows.filter(([day]) => day >= start && day <= end);

function observations(dailyRows = [], backtestRows = [], start = BEFORE[0], end = AS_OF) {
  const byDay = new Map();
  for (const [day, , price] of dailyRows) {
    if (day >= start && day <= end && validPrice(price)) byDay.set(day, price);
  }
  // The daily history has no September 28 snapshot. Fill that date from the same card's saved backtest.
  if (start <= BOTTOM[1] && end >= BOTTOM[1] && !byDay.has(BOTTOM[1])) {
    const row = backtestRows.find(([day, price]) => day === BOTTOM[1] && validPrice(price));
    if (row) byDay.set(row[0], row[1]);
  }
  return [...byDay].sort(([a], [b]) => a.localeCompare(b));
}

function evaluate(rows, asOf) {
  const beforeRows = during(rows, BEFORE), bottomRows = during(rows, BOTTOM);
  const before = beforeRows.length >= 3 ? median(beforeRows.map(([, price]) => price)) : null;
  const [bottomDate, bottom] = bottomRows.length >= 3
    ? bottomRows.reduce((lowest, row) => row[1] < lowest[1] ? row : lowest) : [null, null];
  const drop = before != null && bottom != null ? before - bottom : null;
  const recoveryPrice = drop > 0 ? before - drop / 5 : null;
  const afterBottom = rows.filter(([day]) => day > bottomDate && day <= asOf);
  const recoveryIndex = recoveryPrice == null ? -1 : afterBottom.findIndex(([, price]) => price >= recoveryPrice);
  const recoveryDate = afterBottom[recoveryIndex]?.[0] ?? null;
  const daysTo80 = recoveryDate == null ? null : (Date.parse(recoveryDate) - Date.parse(bottomDate)) / DAY_MS;
  const asOfPrice = rows.find(([day]) => day === asOf)?.[1];
  const recoveryRate = drop > 0 && asOfPrice != null ? (asOfPrice - bottom) / drop : null;
  const recent = recentHold(rows, recoveryPrice ?? Infinity, asOf);
  let peak = 0, maxDrawdown = null, excessiveDrawdown = false;
  if (recoveryIndex >= 0) {
    maxDrawdown = 0;
    for (const [, price] of afterBottom.slice(recoveryIndex)) {
      peak = Math.max(peak, price);
      maxDrawdown = Math.max(maxDrawdown, (peak - price) / peak);
      if ((peak - price) * 100 >= peak * 15) excessiveDrawdown = true;
    }
  }
  const historicalFailure = drop == null ? "insufficient-september"
    : drop * 10 < before ? "drop-under-10"
    : daysTo80 == null ? "recovery-not-observed"
    : daysTo80 > 30 ? "recovery-over-30-days"
    : excessiveDrawdown ? "drawdown-at-least-15" : null;
  const judgment = historicalFailure || (recent.days < 3 ? "insufficient-recent"
    : recent.held ? "fast-held" : "recent-below-80");
  return { before, bottom, bottomDate, beforeDays: beforeRows.length, bottomDays: bottomRows.length,
    recoveryPrice, recoveryDate, recoveryRate, daysTo80, recent, maxDrawdown, historicalFailure, judgment };
}

function build(history, backtest) {
  const ids = [...new Set([...Object.keys(history.cards), ...Object.keys(backtest.cards)])].sort();
  const cards = Object.fromEntries(ids.map(id => [id, evaluate(observations(history.cards[id], backtest.cards[id]), AS_OF)]));
  return { version: 1, asOf: AS_OF, sourceCommit: SOURCE_COMMIT, sources: [HISTORY_FILE, BACKTEST_FILE],
    before: BEFORE, bottom: BOTTOM, cards };
}

function serialize(result) {
  // Keep one card on each line so the fixed assessment is easy to inspect in Git.
  const { cards, ...metadata } = result;
  const lines = Object.entries(cards).map(([id, row]) => `    ${JSON.stringify(id)}: ${JSON.stringify(row)}`);
  return `${JSON.stringify(metadata, null, 2).slice(0, -2)},\n  "cards": {\n${lines.join(",\n")}\n  }\n}\n`;
}

function buildRecent(root) {
  if (!fs.existsSync(path.join(root, FIXED_FILE))) return null;
  const fixed = read(root, FIXED_FILE);
  const summary = "data/market-stability-summary.json";
  const asOf = (fs.existsSync(path.join(root, summary)) ? read(root, summary).updatedAt : null) ?? fixed.asOf;
  const cards = {};
  if (!fs.existsSync(path.join(root, HISTORY_FILE))) return { version: 1, asOf, cards };
  const history = readHistory(root, HISTORY_FILE);
  const start = recentStart(asOf);
  for (const [id, assessment] of Object.entries(fixed.cards)) {
    if (assessment.historicalFailure !== null || !validPrice(assessment.recoveryPrice)) continue;
    const recent = observations(history.cards[id], [], start, asOf);
    if (recent.length >= 3) cards[id] = [assessment.recoveryPrice, recent];
  }
  return { version: 1, asOf, cards };
}

if (require.main === module) {
  // Rebuilding this fixed trial always replays the original saved inputs, even after history rolls forward.
  const saved = file => JSON.parse(execFileSync("git", ["cat-file", "blob", `${SOURCE_COMMIT}:${file}`], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 128 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  }));
  fs.writeFileSync(path.join(ROOT, FIXED_FILE), serialize(build(saved(HISTORY_FILE), saved(BACKTEST_FILE))));
}

module.exports = { observations, evaluate, build, serialize, buildRecent, RECENT_FILE };
