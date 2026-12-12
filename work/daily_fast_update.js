const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { appendRunHistory, updateRun } = require("./source_observability.js");

const ROOT = path.join(__dirname, "..");
const NODE = process.execPath;
const startedAt = Date.now();
const startedIso = new Date(startedAt).toISOString();

function run(script, env = {}, args = []) {
  const result = spawnSync(NODE, [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: Math.max(30000, Number(process.env.DAILY_RUNTIME_LIMIT_MS || 540000)),
  });
  process.stdout.write(result.stdout || "");
  process.stderr.write(result.stderr || "");
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout || "" };
}

function parseResult(output, prefix) {
  const line = String(output).split(/\r?\n/).find((row) => row.startsWith(prefix));
  return line ? JSON.parse(line.slice(prefix.length).trim()) : null;
}

function parseLastJsonLine(output) {
  const lines = String(output).trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    if (!line.startsWith("{")) continue;
    try { return JSON.parse(line); } catch { /* Keep looking. */ }
  }
  return null;
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

function recordSource(sourceId, record) {
  const execution = {
    executionEnvironment: process.env.GITHUB_ACTIONS === "true" ? "GitHub Actions" : "PCローカル",
    workflowRunId: process.env.GITHUB_RUN_ID || null,
    workflowTrigger: process.env.GITHUB_EVENT_NAME || 'manual-local',
  };
  updateRun(sourceId, { ...record, ...execution }, ROOT);
  appendRunHistory(sourceId, { ...record, ...execution }, ROOT);
}

function finalize() {
  // Priority owns a required finalization after all independent source updates.
  // Raw acquisition and observations stay saved here; lineage verification still
  // prevents publication until the parent's finalization has succeeded.
  if (['priority','daily'].includes(process.env.FAST_PARENT_FINALIZES)) return 'deferred-to-'+process.env.FAST_PARENT_FINALIZES;
  if (run('work/finalize_update_status.js').status !== 0) throw new Error('保存済み原票の最終検証・集計に失敗しました');
  return 'completed';
}

function recordMarketBacktest() {
  if (run("work/build_market_backtest.js", {}, ["--defer-limit-forecasts"]).status !== 0) {
    throw new Error("日次バックテストの保存に失敗しました");
  }
}

function main() {
  const source = run("work/update_pokemon_site.js", { FAST_UPDATE: "1", SNKR_BATCH: "0" });
  if (source.status !== 0) throw new Error(`みんトレ差分取得に失敗しました（exit ${source.status}）`);
  const sourceMetrics = parseResult(source.stdout, "FAST_UPDATE_RESULT ");
  if (!sourceMetrics) throw new Error("差分取得メトリクスを読み取れませんでした");
  const sourceEndedAt = new Date().toISOString();
  const currentCatalog = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "pokemon-cards.json"), "utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(currentCatalog) || !currentCatalog.length) throw new Error('保存済みカタログが空または不正です。公開を停止します');
  const acquiredPrices = Number(sourceMetrics.processedCards || 0);
  recordSource("toreca", {
    lastAttemptAt: startedIso, startedAt: startedIso, endedAt: sourceEndedAt,
    durationMs: Date.parse(sourceEndedAt) - startedAt, status: acquiredPrices > 0 ? "success" : "no-progress",
    ...(acquiredPrices > 0 ? {lastSuccessAt:sourceEndedAt} : {}),
    acquiredCount: acquiredPrices, updatedCount: Number(sourceMetrics.changedCards || 0),
    fetchFailureCount: Number(sourceMetrics.fetchFailures || 0),
    sourceState: acquiredPrices === 0 ? "ページキャッシュ確認のみ・価格未再確認（最終価格成功日時を保持）" : sourceMetrics.changed ? "外部取得成功・変更カードを差分更新" : "外部取得成功・変更なし",
  });
  if (!sourceMetrics.changed) {
    // An unchanged real payload can still add today's observation and mature a forecast pair.
    writeJson(path.join(ROOT,'work','changed-card-ids.json'),{updatedAt:sourceEndedAt,ids:[]});
    const observation = run('work/build_market_analysis.js',{CHANGED_CARD_IDS_PATH:'work/changed-card-ids.json'});
    if (observation.status !== 0) throw new Error('再確認済み価格の観測保存に失敗しました');
    const observedDate = parseLastJsonLine(observation.stdout)?.latestObservationDate;
    const floorFile = path.join(ROOT, "data", "floor-calibration.json");
    const floorDate = fs.existsSync(floorFile) ? JSON.parse(fs.readFileSync(floorFile, "utf8")).updatedAt : null;
    if (observedDate && (!floorDate || observedDate > floorDate)) recordMarketBacktest();
    const unchangedMetrics = {
      version: 2, updatedAt: sourceEndedAt, runClass: "高速更新",
      processedCards: sourceMetrics.processedCards, changedCards: 0,
      externalFetchedCards: sourceMetrics.processedCards, externalChangedCards: 0,
      recalculatedCards: 0, unchangedCards: sourceMetrics.processedCards,
      fetchFailures: Number(sourceMetrics.fetchFailures || 0), httpRequests: sourceMetrics.httpRequests,
      cacheHits: sourceMetrics.cacheHits, cacheRatePct: sourceMetrics.httpRequests > 0 ? Number((sourceMetrics.cacheHits / sourceMetrics.httpRequests * 100).toFixed(1)) : null,
      durationMs: Date.now() - startedAt, regeneratedFiles: 0, checkpoint: "変更なし", llmCalls: 0, codexCalls: 0,
    };
    writeJson(path.join(ROOT, "data", "update-performance.json"), unchangedMetrics);
    const finalization = finalize();
    console.log(`DAILY_FAST_RESULT ${JSON.stringify({ ...unchangedMetrics, finalization, committed: false })}`);
    return;
  }

  const changedFile = "work/changed-card-ids.json";
  const marketStartedAt = new Date().toISOString();
  const marketResult = run("work/build_market_analysis.js", { CHANGED_CARD_IDS_PATH: changedFile });
  if (marketResult.status !== 0) throw new Error("市場分析の差分再計算に失敗しました");
  const marketEndedAt = new Date().toISOString();
  recordSource("marketAnalysis", {
    lastAttemptAt: marketStartedAt, startedAt: marketStartedAt, endedAt: marketEndedAt,
    durationMs: Date.parse(marketEndedAt) - Date.parse(marketStartedAt), status: "success", lastSuccessAt: marketEndedAt,
    acquiredCount: Number(sourceMetrics.changedCards || 0), updatedCount: Number(sourceMetrics.changedCards || 0), fetchFailureCount: 0,
    sourceState: "既存・新規取得データから変更カードだけ再計算",
  });
  const chunkResult = run("work/update_changed_catalog_chunks.js");
  let regeneratedFiles = sourceMetrics.regeneratedFiles || 0;
  if (chunkResult.status === 2) {
    const full = run("work/build_card_completion.js");
    if (full.status !== 0) throw new Error("全カードカタログの再生成に失敗しました");
    regeneratedFiles += 51;
  } else if (chunkResult.status !== 0) {
    throw new Error("変更チャンクの再生成に失敗しました");
  } else {
    const chunkMetrics = parseLastJsonLine(chunkResult.stdout) || {};
    regeneratedFiles += Number(chunkMetrics.regeneratedFiles || 0);
  }
  run("work/audit_state_a_prices.js");
  recordMarketBacktest();

  const metrics = {
    version: 2,
    updatedAt: new Date().toISOString(),
    runClass: "高速更新",
    processedCards: sourceMetrics.processedCards,
    changedCards: sourceMetrics.changedCards,
    externalFetchedCards: sourceMetrics.processedCards,
    externalChangedCards: sourceMetrics.changedCards,
    recalculatedCards: sourceMetrics.changedCards,
    unchangedCards: Math.max(0, Number(sourceMetrics.processedCards || 0) - Number(sourceMetrics.changedCards || 0)),
    fetchFailures: Number(sourceMetrics.fetchFailures || 0),
    httpRequests: sourceMetrics.httpRequests,
    cacheHits: sourceMetrics.cacheHits,
    cacheRatePct: sourceMetrics.httpRequests > 0 ? Number((sourceMetrics.cacheHits / sourceMetrics.httpRequests * 100).toFixed(1)) : null,
    durationMs: Date.now() - startedAt,
    regeneratedFiles,
    checkpoint: changedFile,
    llmCalls: 0,
    codexCalls: 0,
  };
  writeJson(path.join(ROOT, "data", "update-performance.json"), metrics);
  const finalization = finalize();
  console.log(`DAILY_FAST_RESULT ${JSON.stringify({ ...metrics, finalization, committed: true })}`);
}

try {
  main();
} catch (error) {
  console.error(error.stack || error.message || error);
  process.exit(1);
}
