const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { decodeSnapshot } = require("../backtest-model");
const { releaseAgeBand, releaseAgeBands } = require("../release-year-filter");
const { forEachMarketChange, historyExclusions } = require("./build_market_backtest");
const { quantile } = require("./pokedata_analysis");

const ROOT = path.join(__dirname, "..");
const SOURCE_COMMIT = "17c3a9c5888687ddbe07eacfe3ad297bb529f4b1";
const DAY_MS = 86400000;

function savedBacktest(sourceCommit) {
  const read = file => JSON.parse(execFileSync("git", ["show", `${sourceCommit}:${file}`], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  }));
  const { updatedAt: asOf, retentionDays } = read("data/market-backtest-summary.json");
  return {
    asOf, retentionDays,
    history: read("work/market_backtest_history.json"),
    completion: read("data/card-catalog-completion.json").cards,
    catalog: read("data/pokemon-cards.json"),
    isExcluded: historyExclusions(read("data/state-a-price-evidence.json"), read("data/state-a-price-audit.json")).isExcluded,
  };
}

function build({ horizonDays = 91, sourceCommit, input } = {}) {
  if (![91, 147].includes(horizonDays)) throw new Error("Specify a 91- or 147-day horizon.");
  if (!input && horizonDays === 91) sourceCommit ??= SOURCE_COMMIT;
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error("Specify the full source commit SHA.");
  input ??= savedBacktest(sourceCommit);
  const { history, asOf, retentionDays, completion, catalog, isExcluded } = input;
  const releaseDates = new Map(catalog.map(card => [String(card.id), card.releaseDate]));
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isInteger(retentionDays) || retentionDays <= horizonDays) {
    throw new Error("Saved backtest coverage is too short for this horizon.");
  }
  const cutoff = end - (retentionDays - 1) * DAY_MS;
  const samples = Object.fromEntries(Object.keys(releaseAgeBands).map(key => [key, []]));
  const startDates = new Set(), dueDates = new Set();
  let observations = 0, missingOnDueDate = 0;
  for (const [id, rows] of Object.entries(history.cards)) {
    if (isExcluded(id)) continue;
    const card = { releaseDate: releaseDates.get(id), catalogCompletion: completion[id] };
    forEachMarketChange(rows.map(decodeSnapshot), end, cutoff, horizonDays, (snapshot, dueDate, change) => {
      if (change == null) {
        missingOnDueDate++;
        return;
      }
      samples[releaseAgeBand(card, snapshot.date).key].push(change);
      startDates.add(snapshot.date);
      dueDates.add(dueDate);
      observations++;
    });
  }
  if (!observations) throw new Error("No exact-date pairs are available for this horizon.");
  const initialTable = asOf === "2026-12-03" && horizonDays === 91;
  const range = dates => {
    const ordered = [...dates].sort();
    return { from: ordered[0], to: ordered.at(-1), observedDays: ordered.length };
  };
  const decline = (values, q) => values.length ? Number(Math.max(0, -quantile(values, q)).toFixed(1)) : null;
  return {
    version: 1, horizonDays, unit: "%", sourceCommit,
    source: "work/market_backtest_history.json",
    period: { asOf, retentionDays, start: range(startDates), due: range(dueDates) },
    observations, missingOnDueDate,
    method: "同一カードの起点と指定暦日後ちょうどの保存国内PSA10相場を比較。発売月数は起点日で判定。相場欠測・価格対立・裏付けなしは集計外。全変化率の分位点を線形補間し、下落率を小数1桁で表示。",
    note: initialTable ? "起点3日分が重なる実質1回の下落局面。91日データに基づく暫定基準。" : "期間が重なる観測を含む。",
    bands: Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, {
      label: releaseAgeBands[key], observations: values.length, a: decline(values, 0.25), b: decline(values, 0.1),
    }])),
  };
}

if (require.main === module) {
  const options = Object.fromEntries(process.argv.slice(2).map(arg => arg.split("=")));
  const result = build({
    horizonDays: options["--horizon-days"] == null ? undefined : Number(options["--horizon-days"]),
    sourceCommit: options["--source-commit"],
  });
  fs.writeFileSync(path.join(ROOT, "data/drop-guard-thresholds.json"), JSON.stringify(result, null, 2) + "\n");
}
module.exports = { build };
