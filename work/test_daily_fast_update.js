const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const daily = fs.readFileSync(path.join(__dirname, "daily_fast_update.js"), "utf8");
const update = fs.readFileSync(path.join(__dirname, "update_pokemon_site.js"), "utf8");
const market = fs.readFileSync(path.join(__dirname, "build_market_analysis.js"), "utf8");
const fastWorkflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "daily-fast-update.yml"), "utf8");
const backfillWorkflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "backfill-data.yml"), "utf8");
const safeBackfillWorkflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "safe-checkpoint-backfill.yml"), "utf8");
const deepResolveWorkflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "resolve-unmatched-cards.yml"), "utf8");
const fullWorkflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "refresh-all-site-data.yml"), "utf8");

assert(update.includes('response.status === 304'));
assert.match(fs.readFileSync('work/daily_fast_update.js','utf8'),/acquiredCount: acquiredPrices/,'HTML gate must not report the whole saved catalog as newly confirmed prices');
assert.match(fs.readFileSync('work/daily_fast_update.js','utf8'),/acquiredPrices > 0 \? \{lastSuccessAt:sourceEndedAt\} : \{\}/,'zero price confirmations preserve the previous success timestamp');
assert(update.includes('content hash unchanged'));
assert(update.includes('FAST_DEEP_SCAN === "1"'));
assert(update.includes('みんトレ掲載数急減'));
assert(update.indexOf('fs.writeFileSync(HTTP_CACHE_PATH') > update.indexOf('fs.writeFileSync(jsonPath'), "HTTPキャッシュは更新成功後に確定する");
assert(update.includes('changed-card-ids.json'));
assert(market.includes('CHANGED_CARD_IDS_PATH'));
assert(market.includes('targetCards'));
assert(daily.includes('llmCalls: 0'));
assert(daily.includes('codexCalls: 0'));
assert(daily.includes('if (!sourceMetrics.changed)'));
assert(fastWorkflow.includes('30 19 * * *'));
assert(fastWorkflow.includes('0 8 * * *'));
assert(fastWorkflow.includes('git add work/candidate-cohort-current.json'), 'derived candidate cohort must be saved before publication merge');
assert(fastWorkflow.includes("github.event.schedule == '30 19 * * *'"));
assert(!backfillWorkflow.includes('update_yuyutei_torecacamp.js'), "05:30はPokeDATA専用");
assert(backfillWorkflow.includes('run_pokedata_backfill.js'));
assert(fs.readFileSync('work/run_pokedata_backfill.js', 'utf8').includes('update_pokedata_batch.js'));
assert(safeBackfillWorkflow.includes('0 17 * * *') && safeBackfillWorkflow.includes('run_safe_backfill.js'), "02:00が店舗巡回を担当");
assert(!deepResolveWorkflow.includes('update_yuyutei_torecacamp.js'), "09:00に店舗を重複巡回しない");
// It writes the same store files as the price refresh, so it takes its turn in the same queue and starts
// from the data published while it waited (2026-12-24: 5 of 16 runs had stopped on conflicting files).
assert.match(deepResolveWorkflow, /concurrency:\s+(?:#.*\s+)*group: all-site-data-refresh\s+queue: max\s+cancel-in-progress: false/);
assert.match(deepResolveWorkflow, /uses: actions\/checkout@v\d+\s+with:\s+(?:#.*\s+)*ref: main\s/);
assert(Number(deepResolveWorkflow.match(/timeout-minutes: (\d+)/)[1]) <= 45, "止まった照合が価格の更新を長く待たせない");
assert(!fullWorkflow.includes('schedule:'), "巨大な全件更新は日次スケジュールから外す");
assert(!/openai|anthropic|gemini|llm/i.test(fastWorkflow), "高速更新にLLMを含めない");

function unchangedObservation(latestObservationDate, updatedAt, backtestStatus = 0) {
  const vm = require("node:vm");
  const commands = [];
  const process = {
    env: { FAST_PARENT_FINALIZES: "daily" }, execPath: "node",
    stdout: { write() {} }, stderr: { write() {} }, exit: code => { throw Error("exit " + code); },
  };
  const localFs = {
    existsSync: () => Boolean(updatedAt), writeFileSync() {},
    readFileSync: file => JSON.stringify(file.endsWith("floor-calibration.json") ? { updatedAt } : [{ id: "saved" }]),
  };
  const spawnSync = (node, [file]) => {
    const script = path.basename(file);
    commands.push(script);
    if (script === "update_pokemon_site.js") return { status: 0, stdout: 'FAST_UPDATE_RESULT {"changed":false,"processedCards":0}' };
    if (script === "build_market_analysis.js") return { status: 0, stdout: JSON.stringify({ latestObservationDate }) };
    return { status: backtestStatus };
  };
  const imports = { fs: localFs, path, child_process: { spawnSync }, "./source_observability.js": { appendRunHistory() {}, updateRun() {} } };
  vm.runInNewContext(daily, { __dirname, process, console: { log() {}, error() {} }, require: name => imports[name] });
  return commands;
}
const unchangedCommands = ["update_pokemon_site.js", "build_market_analysis.js"];
assert.deepEqual(unchangedObservation("2026-12-10", "2026-12-09"), [...unchangedCommands, "build_market_backtest.js"]);
assert.deepEqual(unchangedObservation("2026-12-10", "2026-12-10"), unchangedCommands);
assert.deepEqual(unchangedObservation(null, null), unchangedCommands);
assert.throws(() => unchangedObservation("2026-12-10", "2026-12-09", 1), /exit 1/);

const os=require('node:os'),fixture=fs.mkdtempSync(path.join(os.tmpdir(),'price-gate-success-'));
try {
  fs.mkdirSync(path.join(fixture,'work'));
  const {updateRun}=require('./source_observability');
  updateRun('toreca',{status:'success',acquiredCount:10,lastSuccessAt:'2026-10-12T00:00:00Z'},fixture);
  const row=updateRun('toreca',{status:'no-progress',acquiredCount:0,lastAttemptAt:'2026-10-13T00:00:00Z'},fixture);
  assert.equal(row.lastSuccessAt,'2026-10-12T00:00:00Z');assert.equal(row.acquiredCount,0);
  assert.equal(updateRun('toreca',{status:'success',acquiredCount:10,lastSuccessAt:'2026-10-13T01:00:00Z'},fixture).lastSuccessAt,'2026-10-13T01:00:00Z');
} finally {
  assert.equal(path.dirname(fixture),path.resolve(os.tmpdir()));assert(path.basename(fixture).startsWith('price-gate-success-'));
  fs.rmSync(fixture,{recursive:true,force:true});
}

console.log("daily fast update separation tests passed");
