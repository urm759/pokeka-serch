const { readHistory, keepVerifiedParts } = require('./history_partitions');
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
// About twenty readers below open the same two histories. Verify each stored part once per run.
keepVerifiedParts();
const OUTPUT = path.join(ROOT, "data", "update-status.json");
require('./confirmed_camp_products').build(ROOT);
const HISTORY_OUTPUT = path.join(ROOT, "data", "update-history.json");
const { countCurrentRecords, psaAuthenticationRequired, taskStageFields } = require("./source_observability.js");
const { sourceTiming } = require("./workflow_schedule.js");
require('./refresh_candidate_shops').publishRunEvidence(ROOT, read('work/candidate-shop-refresh.json'));
const retainedRetailerLinks=require('./reconcile_saved_retailer_links').run(ROOT);
if(retainedRetailerLinks.changedCards)require('./audit_link_coverage');
// Optional PC receipts are independent of cloud access holds; no new request.
try { const received=require('./import_saved_yuyutei_products').run(ROOT); if(received.recovered)console.log(JSON.stringify({savedYuyuteiProducts:received})); } catch(error) { console.warn('遊々亭の保存原票は照合保留・他の正常更新を継続：'+error.message); }
require('./quarantine_shop_identity').build(ROOT);
require('./recover_saved_shop_rows').reconcileSavedLinks(ROOT);
// Price-only and full-crawl paths must publish the same saved stock evidence at the same evaluation date.
require('./stock_history_statistics').reconcile(ROOT);
// Correct saved authoritative inputs before deriving outputs and sealing the
// input snapshot. Keep the source-change guard strict for all later writers.
require('./apply_buyback_retirements').apply(ROOT);
require('./audit_purchase_issue_aliases.js').build(ROOT);
// Owner-stopped sources stay empty after every writer above (work/stopped-sources.json).
{ const stopped=require('./apply_stopped_sources').apply(ROOT); if(stopped.applied.length)console.log(JSON.stringify({stoppedSources:stopped.applied})); }
require('./build_raw_condition_reference').build(ROOT);
require('./build_psa9_provenance').build(ROOT);
require('./build_psa9_provenance').verify(ROOT);
const completionPriceMismatch=require('./completion_price_consistency').mismatches(read('data/pokemon-cards.json',[]),read('data/card-catalog-completion.json'),read('data/state-a-price-audit.json'),read('data/state-a-price-evidence.json'));
if(completionPriceMismatch.length){
  require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'build_card_completion.js')],{cwd:ROOT,timeout:120000,maxBuffer:8*1024*1024});
  if(require('./completion_price_consistency').mismatches(read('data/pokemon-cards.json',[]),read('data/card-catalog-completion.json'),read('data/state-a-price-audit.json'),read('data/state-a-price-evidence.json')).length)throw Error('Completion and current price audit disagree; publication stopped');
}
// Rebuild only when a saved reconciliation made an old pending row obsolete.
const linkagePending=read('work/psa-linkage-all.json'), linkedPopulation=read('data/psa-population-summary.json').cards||{};
if(require('./build_psa_linkage_queue').needsRebuild(linkagePending,linkedPopulation,read('data/pokemon-cards.json').length))require('./build_psa_linkage_queue').build(ROOT);
require('./build_linkage_evidence_audit').build(ROOT);
require('./build_high_rarity_readiness').build(ROOT);
const popCoverage=require('./build_psa_pop_glance').build(ROOT);
const publicationLineage=require('./publication_lineage');
require('./mintore_listing_observations').build(ROOT);
const finalizedSourceSnapshot=publicationLineage.snapshot(ROOT);

function read(relativePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function jstDate(value = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(value));
}

function validDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  if (Number.isFinite(parsed.getTime())) return jstDate(parsed);
  const match = text.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
}

const today = jstDate();
const previous = read("data/update-status.json", {});
const meta = read("data/pokemon-cards-meta.json");
const stock = read("data/cardrush-stock-summary.json");
const hareruya2 = read("data/hareruya2-stock-summary.json");
const yuyutei = read("data/yuyutei-stock-summary.json");
const torecacamp = read("data/torecacamp-stock-summary.json");
const buyback = read("data/shop-buyback-summary.json");
const marketAnalysis = read("data/market-stability-summary.json");
const psa = read("data/psa-official-populations.json");
const services = read("data/psa-japan-services.json");
const pokedata = read("data/pokedata-summary.json");
const pokedataManifest = read("data/pokedata/manifest.json", { sets: [] });
const acquisitionAudit = read("data/acquisition-progress-audit.json", {});
const snkrRaw = read("data/snkr-raw-flip-summary.json", { coverage: {}, cards: {} });
const updatePerformance = read("data/update-performance.json", {});
const safeBackfill = read("work/safe-backfill-progress.json", {});
const runs = read("work/source-update-runs.json", { sources: {} });
const runHistory = read("work/source-update-history.json", { version: 1, sources: {} });
const localPsaStoredTask = read("work/psa_update_state.json", {});
const observedPsaTask = read("data/psa-pc-observation.json", {}).acquisitionState || {};
const psaStoredTask = Date.parse(observedPsaTask.lastAttemptAt || "") > Date.parse(localPsaStoredTask.lastAttemptAt || "") ? observedPsaTask : localPsaStoredTask;
const psaAcquisition = read("work/psa_acquisition_result.json", {});
const storedStartedAt = new Date(psaStoredTask.startedAt || psaStoredTask.lastAttemptAt || 0).getTime();
const acquisitionStartedAt = new Date(psaAcquisition.startedAt || 0).getTime();
const psaTaskBase = acquisitionStartedAt > storedStartedAt ? {
  ...psaStoredTask,
  ...psaAcquisition,
  lastAttemptAt: psaAcquisition.startedAt || null,
  lastSuccessAt: ['success','partial'].includes(psaAcquisition.status) && psaAcquisition.acquiredCount > 0 ? psaAcquisition.endedAt : psaStoredTask.lastSuccessAt || null,
  lastError: psaAcquisition.error || null,
  ...taskStageFields(psaAcquisition),
} : psaStoredTask;
const psaTrackedRun = runs.sources?.psaOfficial || {};
const trackedStartedAt = new Date(psaTrackedRun.startedAt || psaTrackedRun.lastAttemptAt || 0).getTime();
const taskStartedAt = new Date(psaTaskBase.startedAt || psaTaskBase.lastAttemptAt || 0).getTime();
const psaTask = trackedStartedAt > taskStartedAt ? {
  ...psaTaskBase,
  ...psaTrackedRun,
  lastSuccessAt: psaTrackedRun.lastSuccessAt || psaTaskBase.lastSuccessAt || null,
  ...taskStageFields(psaTrackedRun),
} : psaTaskBase;

// A workflow-level timeout can terminate the tracker before it writes its final
// state. Finalization runs after every source step, so any remaining "running"
// entry is an interrupted run rather than an active one.
let recoveredInterruptedRun = false;
for (const [sourceId, run] of Object.entries(runs.sources || {})) {
  if (run?.terminationReason === "timeout_or_forced_exit" && run.lastAttemptAt && run.startedAt !== run.lastAttemptAt) {
    const endedAt = new Date(run.endedAt || Date.now());
    const startedAt = new Date(run.lastAttemptAt);
    run.startedAt = run.lastAttemptAt;
    run.durationMs = Math.max(0, endedAt - startedAt);
    const latestHistory = (runHistory.sources?.[sourceId] || []).findLast((entry) => entry.terminationReason === "timeout_or_forced_exit");
    if (latestHistory) {
      latestHistory.startedAt = run.startedAt;
      latestHistory.durationMs = run.durationMs;
    }
    recoveredInterruptedRun = true;
  }
  if (run?.status !== "running") continue;
  const endedAt = new Date();
  const startedAt = new Date(run.lastAttemptAt || run.startedAt || endedAt);
  const recovered = {
    ...run,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: Math.max(0, endedAt - startedAt),
    status: "failed",
    sourceState: "取得処理が異常終了",
    fetchFailureCount: Math.max(1, Number(run.fetchFailureCount || 0)),
    timedOut: true,
    terminationReason: "timeout_or_forced_exit",
    lastError: "終了記録がないため、タイムアウトまたは強制終了として記録しました",
  };
  runs.sources[sourceId] = recovered;
  runHistory.sources ||= {};
  const history = Array.isArray(runHistory.sources[sourceId]) ? runHistory.sources[sourceId] : [];
  if (!history.some((entry) => entry.startedAt === recovered.startedAt)) {
    history.push({ sourceId, ...recovered });
    runHistory.sources[sourceId] = history.slice(-60);
  }
  recoveredInterruptedRun = true;
}
if (recoveredInterruptedRun) {
  const updatedAt = new Date().toISOString();
  runs.updatedAt = updatedAt;
  runHistory.updatedAt = updatedAt;
  fs.writeFileSync(path.join(ROOT, "work", "source-update-runs.json"), JSON.stringify(runs), "utf8");
  fs.writeFileSync(path.join(ROOT, "work", "source-update-history.json"), JSON.stringify(runHistory), "utf8");
}
const psaRowDates = (psa.rows || []).map((row) => validDate(row.fetchedAt)).filter(Boolean);
const psaDateCounts = {};
for (const date of psaRowDates) psaDateCounts[date] = (psaDateCounts[date] || 0) + 1;
const dominantPsaDate = Object.entries(psaDateCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
const latestPsaDate = Object.keys(psaDateCounts).sort().at(-1) || null;
const latestPsaCount = psaDateCounts[latestPsaDate] || 0;
const psaTotalRows = Array.isArray(psa.rows) ? psa.rows.length : 0;

const sources = {
  toreca: { label: "みんトレ", date: validDate(meta.updatedAt || meta.generatedAt), automatic: true },
  cardrush: { label: "カードラッシュ", date: validDate(stock.updatedAt), automatic: true },
  hareruya2: { label: "晴れる屋2", date: validDate(hareruya2.updatedAt), automatic: true },
  yuyutei: { label: "遊々亭", date: validDate(yuyutei.updatedAt), automatic: true, diagnostics: yuyutei.crawl || null },
  torecacamp: { label: "トレカキャンプ", date: validDate(torecacamp.updatedAt), automatic: true, diagnostics: torecacamp.crawl || null },
  shopBuyback: { label: "Web買取表", date: validDate(buyback.updatedAt), automatic: true },
  marketAnalysis: { label: "下値安定・買取率分析", date: validDate(marketAnalysis.updatedAt), automatic: true },
  psaOfficial: { label: "PSA公式枚数", date: latestPsaDate, automatic: true, note: "PC起動時にPSA専用Chromeで自動取得", coverageRows: latestPsaCount, dominantDate: dominantPsaDate, totalRows: psaTotalRows },
  psaJapan: { label: "PSA Japan料金", date: validDate(services.checkedAt || services.updatedAt), automatic: true, status: services.checkStatus || "unknown" },
  pokedata: { label: "PokeDATA海外相場", date: validDate(pokedataManifest.updatedAt || pokedata.updatedAt), automatic: false, note: "段階検証中。全カード完了とは別管理", diagnostics: { setCount: Number(pokedataManifest.sets?.length || 0), ...(pokedataManifest.acquisition || {}) } },
  snkrRaw: { label: "スニダン素体A相場", date: validDate(snkrRaw.updatedAt), automatic: true, note: "PSA相場とは分離した状態A価格・成約履歴", diagnostics: snkrRaw.coverage || null },
};
sources.toreca.rawPriceGuard = require('./mintore_raw_price_guard').health(
  read('data/pokemon-cards.json', []), read('data/psa10-observation-receipt.json').observedAt);

for (const [sourceId, source] of Object.entries(sources)) {
  const run = sourceId === "psaOfficial" ? {
    lastAttemptAt: psaTask.lastAttemptAt,
    lastSuccessAt: psaTask.lastSuccessAt,
    startedAt: psaTask.startedAt || psaTask.lastAttemptAt,
    endedAt: psaTask.endedAt,
    durationMs: psaTask.durationMs,
    status: psaTask.status,
    acquiredCount: Number.isFinite(psaTask.acquiredCount) ? psaTask.acquiredCount : source.coverageRows,
    fetchFailureCount: psaTask.fetchFailureCount,
    lastError: psaTask.lastError,
    updatedCount: psaTask.updatedCount,
    sourceState: psaTask.sourceState,
    syncStatus: psaTask.syncStatus,
    syncError: psaTask.syncError,
    publishStatus: psaTask.publishStatus,
    publishError: psaTask.publishError,
  } : (runs.sources?.[sourceId] || {});
  source.lastAttemptAt = run.lastAttemptAt || null;
  source.startedAt = run.startedAt || source.lastAttemptAt;
  source.endedAt = run.endedAt || null;
  source.durationMs = Number.isFinite(run.durationMs) ? run.durationMs : null;
  source.status = run.status || source.status || (source.date ? "success" : "unknown");
  source.lastSuccessAt = run.lastSuccessAt || (source.status === "success" && source.date ? `${source.date}T00:00:00+09:00` : null);
  const fallbackCount = source.coverageRows || countCurrentRecords(sourceId, ROOT);
  source.acquiredCount = Number.isFinite(run.acquiredCount) ? run.acquiredCount : (Number.isFinite(fallbackCount) ? fallbackCount : null);
  source.fetchFailureCount = Number.isFinite(run.fetchFailureCount) ? run.fetchFailureCount : null;
  source.updatedCount = Number.isFinite(run.updatedCount) ? run.updatedCount : null;
  source.acquisitionAudit = acquisitionAudit.sources?.[sourceId] || null;
  source.sourceState = run.sourceState || (source.status === "failed" ? "取得処理失敗" : "過去データ・処理履歴未記録");
  source.syncStatus = run.syncStatus || null;
  source.syncError = run.syncError || null;
  source.publishStatus = run.publishStatus || null;
  source.publishError = run.publishError || null;
  source.lastError = run.lastError || null;
  const timing = sourceTiming(sourceId, { ...run, diagnostics:source.diagnostics, lastSuccessAt: source.lastSuccessAt, startedAt: source.startedAt, status: source.status }, runHistory.sources?.[sourceId] || []);
  Object.assign(source, timing);
  source.fresh = !source.stale && source.status === "success";
  if (sourceId === "psaOfficial" && latestPsaCount > 0 && latestPsaCount < psaTotalRows) {
    const latestRowAttempt = (psa.rows || []).map((row) => row.fetchedAt).filter(Boolean).sort().at(-1) || null;
    if (psaTask.status !== "failed") source.lastAttemptAt = latestRowAttempt || source.lastAttemptAt;
    source.lastSuccessAt = latestRowAttempt || source.lastSuccessAt;
    const latestAttemptFailed = psaTask.status === "failed";
    source.status = "partial";
    source.sourceState = latestAttemptFailed
      ? `前回データ保持・最新再取得失敗（最新日 ${latestPsaDate}：${latestPsaCount}件 / 全${psaTotalRows}件）`
      : `一部セット更新（最新日 ${latestPsaDate}：${latestPsaCount}件 / 全${psaTotalRows}件）`;
    source.acquiredCount = psaTotalRows;
    source.latestDayRows = latestPsaCount;
    source.fresh = false;
  }
  if (sourceId === "pokedata" && Number(pokedataManifest.totalCards || pokedata.coverage?.linkedDomesticCards || 0) < 12033) {
    source.acquiredCount = Number(pokedataManifest.totalLinkageRecords || pokedata.coverage?.acquired || 0);
    source.cumulativeLinkedCards = Number(pokedataManifest.totalCards || pokedata.coverage?.linkedDomesticCards || 0);
    source.status = "partial";
    source.sourceState = `検証中／部分取得（${Number(pokedataManifest.sets?.length || 0)}セット・照合${source.acquiredCount}件・国内${source.cumulativeLinkedCards}枚）${run.status === "no-progress" ? "・前回は処理成功／進捗なし" : ""}`;
    source.fresh = false;
  }
  if (sourceId === "snkrRaw" && Number(snkrRaw.coverage?.exactMatchedCards || 0) < Number(snkrRaw.coverage?.directProductLinks || 0)) {
    source.acquiredCount = Number(snkrRaw.coverage?.attemptedCards || 0);
    source.updatedCount = Number(snkrRaw.coverage?.exactMatchedCards || 0);
    source.status = "partial";
    source.sourceState = `段階取得中（完全一致 ${source.updatedCount}枚 / 直リンク ${Number(snkrRaw.coverage?.directProductLinks || 0)}枚・30日成約 ${Number(snkrRaw.coverage?.sold30Cards || 0)}枚）`;
    source.fresh = false;
  }
  if (sourceId === "yuyutei" && Number(yuyutei.crawl?.remainingSearchCount || 0) > 0) {
    source.status = source.acquisitionStopped ? "manual-wait" : "partial";
    source.sourceState = `${source.acquisitionStopped?'アクセス停止・正規復旧確認待ち':'巡回中／部分成功'}（検索済み ${Number(yuyutei.crawl?.searchedCurrentCount || 0)}件・残り ${Number(yuyutei.crawl.remainingSearchCount)}件）`;
    if(source.acquisitionStopped) source.scheduleLabel='定期処理は設定あり・遊々亭の取得は403停止中';
    source.fresh = false;
  }
  if (sourceId === "torecacamp" && !torecacamp.crawl?.crawlComplete) {
    source.status = "partial";
    source.sourceState = torecacamp.crawl?.paginationMode === "sitemap"
      ? `巡回中／部分成功（${Number(torecacamp.crawl?.processedSitemapCount || 0)}/${Number(torecacamp.crawl?.totalSitemaps || 44)}サイトマップ完了・次は${Number(torecacamp.crawl?.currentSitemapIndex || 1)}）`
      : `巡回中／部分成功（${Number(torecacamp.crawl?.processedPageCount || 0)}ページ完了・次は${Number(torecacamp.crawl?.currentCursor || 1)}ページ）`;
    source.fresh = false;
  }
}
// A completed refresh requires both cloud sources and the login-dependent
// PSA task on the user's PC to be current.
if (psaAuthenticationRequired(psaTask)) {
  Object.assign(sources.psaOfficial, { acquisitionStopped: true, fresh: false,
    note: "定期タスクは登録済み。取得は認証対応待ち、PC側の保存・公開は別工程で監視",
    scheduleLabel: "定期起動あり・取得は認証対応待ち" });
}
if (!require("./snkr_access_policy.js").permitted(ROOT) && sources.snkrRaw) {
  Object.assign(sources.snkrRaw, {status:"manual-action-required", fresh:false, acquisitionStopped:true,
    sourceState:"許諾なし・自動取得はしない（過去の正常データを保持）", note:"直接取得の許諾なし。保存済み値の日時は更新しない",
    nextScheduledAt:null, scheduleLabel:"自動取得なし", acquiredCount:0, updatedCount:0});
}
const psaAccess = require('./psa_access_policy').decision(require('./psa_access_policy').read(ROOT));
if (!psaAccess.allowed) Object.assign(sources.psaOfficial, {
  automatic:false, acquisitionStopped:true, fresh:false, status:'manual-action-required',
  sourceState:'許諾確認待ち・新規自動取得/公開保留', lastError:psaAccess.reason,
  note:psaAccess.resumeCondition, nextScheduledAt:null, scheduleLabel:'起動設定は保持・許諾待ち（ログインだけでは解除不可）',
});
const overseasAccess=require('./overseas_access_policy');
if(!overseasAccess.allowed(ROOT))Object.assign(sources.pokedata,{
  automatic:false,acquisitionStopped:true,status:'manual-action-required',fresh:false,
  sourceState:'公式API優先・用途/契約/再公開の許諾確認待ち',lastError:overseasAccess.read(ROOT)?.reason,
  nextScheduledAt:null,scheduleLabel:'取得保留・他取得元は独立継続',publicationAllowed:false,
});
if(overseasAccess.cancelled(ROOT))Object.assign(sources.pokedata,{
  status:'cancelled',cancelledByUser:true,sourceState:'利用者判断で中止',lastError:null,note:'保存済みデータは非公開保持。補完・通知・再開提案の対象外',
  scheduleLabel:'中止・自動再開なし',nextScheduledAt:null,remaining:null,
});
const automaticSources = Object.values(sources).filter((source) => source.automatic);
const complete = automaticSources.length > 0 && automaticSources.every((source) => source.fresh);
// These sources directly drive the visible sourcing decision. Yu-Yu-Tei and
// Toreca Camp are supplemental shop exits, so a partial crawl must not make
// otherwise-current core data appear several days old.
const majorSourceIds = ["toreca", "cardrush", "hareruya2", "shopBuyback", "marketAnalysis", "psaOfficial", "psaJapan"];
const majorComplete = majorSourceIds.every((sourceId) => sources[sourceId]?.fresh);
const manualPending = Object.entries(sources)
  .filter(([, source]) => !source.automatic && !source.fresh && source.status!=='cancelled')
  .map(([key]) => key);
const payload = {
  checkedAt: new Date().toISOString(),
  complete,
  majorComplete,
  majorDataCompleteDate: majorComplete ? today : previous.majorDataCompleteDate || previous.completeDate || null,
  allDataCompleteDate: complete ? today : previous.allDataCompleteDate || previous.completeDate || null,
  // Keep the old field while deployed clients and bookmarked cached pages age out.
  completeDate: complete ? today : previous.allDataCompleteDate || previous.completeDate || null,
  manualPending,
  pipelines: {
    isolation: {
      label: "取得元ごとの失敗局所化",
      status: read("data/daily-source-isolation.json").status === 'partial-with-failure' ? "一部取得元停止・独立更新継続" : read("data/daily-source-isolation.json").endedAt ? "処理完了（取得成果は別）" : "未実行",
      updatedAt: read("data/daily-source-isolation.json").endedAt || null,
      durationMs: read("data/daily-source-isolation.json").endedAt ? Date.parse(read("data/daily-source-isolation.json").endedAt)-Date.parse(read("data/daily-source-isolation.json").startedAt) : null,
      sourceStages: Object.fromEntries((read("data/daily-source-isolation.json").sources || []).map(row=>[row.source,{status:row.status,reason:row.error,durationMs:row.durationMs,batches:1}])),
      checkpoint: "失敗取得元の前回正常値を保持。独立取得は継続、検証失敗は公開不可",
      llmCalls: 0, codexCalls: 0,
    },
    fast: {
      label: "日次高速更新",
      runClass: updatePerformance.runClass || "高速更新",
      updatedAt: updatePerformance.updatedAt || null,
      processedCards: Number.isFinite(updatePerformance.processedCards) ? updatePerformance.processedCards : null,
      changedCards: Number.isFinite(updatePerformance.changedCards) ? updatePerformance.changedCards : null,
      externalFetchedCards: Number.isFinite(updatePerformance.externalFetchedCards) ? updatePerformance.externalFetchedCards : null,
      externalChangedCards: Number.isFinite(updatePerformance.externalChangedCards) ? updatePerformance.externalChangedCards : null,
      recalculatedCards: Number.isFinite(updatePerformance.recalculatedCards) ? updatePerformance.recalculatedCards : null,
      unchangedCards: Number.isFinite(updatePerformance.unchangedCards) ? updatePerformance.unchangedCards : null,
      fetchFailures: Number.isFinite(updatePerformance.fetchFailures) ? updatePerformance.fetchFailures : null,
      httpRequests: Number.isFinite(updatePerformance.httpRequests) ? updatePerformance.httpRequests : null,
      cacheHits: Number.isFinite(updatePerformance.cacheHits) ? updatePerformance.cacheHits : null,
      cacheRatePct: Number.isFinite(updatePerformance.cacheRatePct) ? updatePerformance.cacheRatePct : null,
      durationMs: Number.isFinite(updatePerformance.durationMs) ? updatePerformance.durationMs : null,
      regeneratedFiles: Number.isFinite(updatePerformance.regeneratedFiles) ? updatePerformance.regeneratedFiles : null,
      checkpoint: updatePerformance.checkpoint || null,
      llmCalls: Number.isFinite(updatePerformance.llmCalls) ? updatePerformance.llmCalls : 0,
      codexCalls: Number.isFinite(updatePerformance.codexCalls) ? updatePerformance.codexCalls : 0,
    },
    backfill: {
      label: "バックフィル",
      status: sources.yuyutei?.status === "partial" || sources.torecacamp?.status === "partial" || sources.pokedata?.status === "partial" ? "巡回中" : "完了",
      updatedAt: safeBackfill.endedAt || null,
      durationMs: Number.isFinite(safeBackfill.durationMs) ? safeBackfill.durationMs : null,
      sourceStages: safeBackfill.sources || null,
      checkpoint: `遊々亭 ${Number(yuyutei.crawl?.searchedCurrentCount || 0)}件 / トレカキャンプ ${Number(torecacamp.crawl?.currentSitemapIndex || 1)}/${Number(torecacamp.crawl?.totalSitemaps || 44)}`,
      llmCalls: 0,
      codexCalls: 0,
    },
    authenticated: {
      label: "認証取得",
      status: psaTask.status === "success" ? "成功" : "手動対応待ちまたは部分取得",
      updatedAt: psaTask.lastSuccessAt || null,
      checkpoint: "PSA専用Chrome（許諾待ち方針を維持）",
      llmCalls: 0,
      codexCalls: 0,
    },
  },
  sources,
};
payload.unifiedMonitor = require("./source_monitor.js").build(ROOT, sources, previous.unifiedMonitor || {});
payload.acquisitionResilience = require("./acquisition_resilience_audit.js").build(ROOT);
payload.acquisitionResilience.psaOnly.cards = undefined;
payload.taskOperations = require("./task_operations.js").build(ROOT, payload.unifiedMonitor.pc);
payload.psa9Provenance = { ...read('data/psa9-provenance-audit.json'), inputs:undefined };
payload.linkageEvidence = { ...read('data/linkage-evidence-audit.json'), inputs:undefined };
require('./build_one_item_completion_audit.js').build(ROOT);
payload.focusMonitor = require("./focus_monitor.js").write(ROOT);
  payload.priorityPriceMonitor = require("./priority_price_queue.js").write(ROOT);
  payload.purchasePriceRecovery = read('data/purchase-price-recovery.json');
  const recoveredCompletion = read('data/recovery-completion-audit.json');
  payload.specificationRecheck = read('data/specification-recheck-audit.json')?.summary || null;
  payload.recoveredCompletion = recoveredCompletion?.after ? {
    generatedAt:recoveredCompletion.generatedAt, baselineCommit:recoveredCompletion.baselineCommit,
    recoveredRun:recoveredCompletion.recovery.runId, recoveredChecks:recoveredCompletion.recovery.checks,
    filledCards:recoveredCompletion.filledCards.length,newlyAnalyzable:recoveredCompletion.newlyAnalyzable.length,
    psaBefore:recoveredCompletion.psa.beforeLinked,psaAfter:recoveredCompletion.psa.afterLinked,
    psaNewLinked:recoveredCompletion.psa.newLinkedIds.length,psaHeld:recoveredCompletion.psa.heldMappingIds.length,
    lostAnalyzable:recoveredCompletion.lostAnalyzable.length,
    urlDiscovery:recoveredCompletion.urlDiscovery,newShopPrices:recoveredCompletion.newShopAcquisition.newAcquiredCount
  } : null;
  const purchaseFreshness = read('data/purchase-price-freshness-audit.json');
  payload.purchasePriceFreshness = purchaseFreshness ? {...purchaseFreshness, freshVsOld:undefined, freshVsOldCount:purchaseFreshness.freshVsOld?.length || 0} : null;
  payload.sourceAccessPolicy = JSON.parse(fs.readFileSync(path.join(ROOT, "data/snkr-access-policy.json"), "utf8"));
  require("child_process").execFileSync(process.execPath, [path.join(ROOT,"work/audit_proactive_refresh.js")], {cwd:ROOT});
if(payload.sources?.psaOfficial)payload.sources.psaOfficial.popComparison=popCoverage;
const { publicJson } = require('./publication_privacy');
fs.writeFileSync(OUTPUT, publicJson(payload), "utf8");
const publishedHistory = { version: 1, updatedAt: runHistory.updatedAt || null, sources: {} };
for (const sourceId of Object.keys(sources)) {
  publishedHistory.sources[sourceId] = (runHistory.sources?.[sourceId] || []).slice(-30);
  if (sourceId === "psaOfficial" && psaTask.startedAt && !publishedHistory.sources[sourceId].length) {
    publishedHistory.sources[sourceId].push({
      sourceId,
      startedAt: psaTask.startedAt,
      endedAt: psaTask.endedAt || null,
      status: psaTask.status || "unknown",
      acquiredCount: psaTask.acquiredCount || sources[sourceId].acquiredCount,
      updatedCount: psaTask.updatedCount ?? null,
      fetchFailureCount: psaTask.fetchFailureCount ?? null,
      sourceState: psaTask.sourceState || null,
      lastError: psaTask.lastError || null,
      syncStatus: psaTask.syncStatus || null,
      syncError: psaTask.syncError || null,
      publishStatus: psaTask.publishStatus || null,
      publishError: psaTask.publishError || null,
    });
  }
}
fs.writeFileSync(HISTORY_OUTPUT, publicJson(publishedHistory), "utf8");
const gemrateRefresh=require('./build_gemrate_public_reference').refreshIfAvailable(ROOT);
if(gemrateRefresh.status==='held')console.warn('GemRate参考要約は検証保留・正常な国内取得は継続：'+gemrateRefresh.errorCode);
require('./build_camp_deadline_plan').build(ROOT);
require('./build_camp_deadline_plan').writeFormalDeadlines(ROOT);
{
  // Acquisition and merge have already saved the market history. These two
  // projections only read it. Buyback support still reads its own observations
  // after the observation builder saves them below.
  const periodNow = new Date();
  const marketHistory = readHistory(ROOT, 'work/market_stability_history.json');
  require('./build_psa10_period_statistics.js').build(ROOT, periodNow, { marketHistory });
  require('./build_overseas_price_glance').build(ROOT);
  require('./build_buyback_posting_coverage.js').build(ROOT);
  require('./build_buyback_observation_summary.js').build(ROOT);
  require('./build_buyback_support.js').build(ROOT, { marketHistory });
}
require('./supply_demand_validation.js').build(ROOT);
// Source provenance/identity finalization can change inputs after the earlier audit.
// Rebuild from finalized saved data before required verification; never bypass it.
require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'build_purchase_limit_audit.js')],{cwd:ROOT,timeout:60000,maxBuffer:32*1024*1024});
// The backtest's original columns are saved earlier. The final audit supplies the same day's limit forecasts.
// Additive record only: a failure here must not stop publication (11-30 lesson), so it warns instead.
try { require('./build_market_backtest.js').recordSavedLimitForecasts(); }
catch (error) { console.log(`::warning::limit forecast record skipped: ${String(error && error.message || error).slice(0, 300)}`); }
require('./build_priority_search_targets.js').build(ROOT);
try{require('./build_gemrate_collector_config').build(ROOT);}catch(error){console.warn('GemRate取得設定の更新を保留・既存設定と国内取得を維持: '+error.message);}
require('./audit_25th_promo.js').build(ROOT);
require('./monitor_observation').banner(ROOT);
require('./build_runtime_availability').build(ROOT);
require('./coverage_capacity').build(ROOT);
publicationLineage.seal(ROOT,finalizedSourceSnapshot);
require('./build_ui_data.js').build(ROOT);
console.log(JSON.stringify({ complete, completeDate: payload.completeDate, sources }));
