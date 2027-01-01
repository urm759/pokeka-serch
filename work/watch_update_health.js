const { readHistory } = require('./history_partitions');
const fs = require("node:fs");
const path = require("node:path");
const { evaluate, issueCategory, isMarketSourceCaution } = require("../update-health-model.js");
const backfillModel = require("./backfill_health_model.js");
const backfillRate = require("./backfill_rate.js");
const { listPublishedRuns } = require('./pages_release_runs');
const verifier = require('./verify_update_publication');

const ROOT = path.join(__dirname, "..");
const REPO = "urm759/pokeka-serch";
const API = "https://api.github.com/repos/" + REPO;
const PUBLIC = "https://urm759.github.io/pokeka-serch/";
const headers = { "User-Agent": "pokeka-update-watchdog", Accept: "application/vnd.github+json" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

const apiCache=new Map();
// GitHub API only (never a shop). A connection dropped before any reply ("fetch failed",
// e.g. an idle keep-alive socket closed after long local work) is retried once; HTTP errors are not.
async function fetchGithubOnce(url, options, fetchImpl=fetch, waitMs=2000) {
  try{return await fetchImpl(url, options());}
  catch(error){
    if(!(error instanceof TypeError))throw error;
    await new Promise(resolve=>setTimeout(resolve,waitMs));
    try{return await fetchImpl(url, options());}
    catch(retryError){const cause=retryError.cause?.code||retryError.cause?.message;
      throw new Error(retryError.message+(cause?'（'+cause+'）':'')+'・再試行後も失敗');}
  }
}
async function api(url) {
  if(apiCache.has(url))return apiCache.get(url);
  const request=(async()=>{
  const response = await fetchGithubOnce(url, ()=>({ headers: url.startsWith(API + '/') ? headers : {"User-Agent":"pokeka-update-watchdog"}, signal: AbortSignal.timeout(15000) }));
  if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}: ${url}`);
  return response.json();
  })();apiCache.set(url,request);
  try{return await request;}catch(error){apiCache.delete(url);throw error;}
}

async function getText(url) {
  const response=await fetch(url,{signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error('Publication verification HTTP '+response.status);
  return response.text();
}

async function main() {
  const observation=require('./monitor_observation');
  if(process.argv.includes('--report-alerts')) {
    const saved=JSON.parse(fs.readFileSync(path.join(ROOT,'data/monitor-observation.json'),'utf8'));
    const failureIssueCount = saved.newFailureIssueCount ?? saved.newIssueCount;
    if(String(saved.runId||'')===String(process.env.GITHUB_RUN_ID||'') && failureIssueCount>0) {
      console.error(`::error::New monitor alerts: ${failureIssueCount}. See saved health details.`);process.exitCode=1;
    }
    return;
  }
  observation.record(ROOT,'running');
  const overseasCancelled=require('./overseas_access_policy').cancelled(ROOT);
  const [runs, safeRuns, pokeRuns, priceRuns, catchupRuns] = await Promise.all([
    api(`${API}/actions/workflows/daily-fast-update.yml/runs?per_page=30`),
    api(`${API}/actions/workflows/safe-checkpoint-backfill.yml/runs?per_page=10`),
    overseasCancelled?Promise.resolve({workflow_runs:[]}):api(`${API}/actions/workflows/backfill-data.yml/runs?per_page=10`),
    api(`${API}/actions/workflows/priority-price-refresh.yml/runs?per_page=10`),
    api(`${API}/actions/workflows/watch-data-health.yml/runs?per_page=10`),
  ]);
  const status = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "update-status.json"), "utf8"));
  // Reuse the run inventories already fetched by this independent observer.
  // Four bounded job reads also serve later verification through apiCache.
  const pipelines={daily:runs.workflow_runs||[],safe:safeRuns.workflow_runs||[],priority:priceRuns.workflow_runs||[],watch:catchupRuns.workflow_runs||[]},jobsByRun={},jobReadErrors=[];
  const latest=Object.values(pipelines).map(rows=>rows[0]).filter(Boolean);
  await Promise.all(latest.map(async run=>{try{jobsByRun[run.id]=(await api(`${API}/actions/runs/${run.id}/jobs`)).jobs||[];}catch(error){jobReadErrors.push({runId:run.id,error:error.message});}}));
  const executionFile=path.join(ROOT,'data/priority-price-execution.json');
  const priceExecution=fs.existsSync(executionFile)?JSON.parse(fs.readFileSync(executionFile)):null;
  const timing=require('./multi_pipeline_timing').build(pipelines,{jobsByRun,execution:priceExecution});
  timing.jobReadErrors=jobReadErrors;
  fs.writeFileSync(path.join(ROOT,'data/workflow-stage-audit.json'),JSON.stringify(timing));
  fs.writeFileSync(path.join(ROOT,'work/automatic-workflow-evidence.json'), JSON.stringify({checkedAt:new Date().toISOString(),
    runs:Object.entries({daily:runs,safe:safeRuns,pokedata:pokeRuns,priority:priceRuns}).filter(([key])=>key!=='pokedata'||!overseasCancelled).map(([key,list])=>({key,...list.workflow_runs?.[0]}))}));
  fs.writeFileSync(path.join(ROOT,'data/refresh-cadence-audit.json'),JSON.stringify(require('./refresh_cadence').audit(priceRuns.workflow_runs||[])));
  // Verify saved run receipts without triggering acquisition or waiting for future runs.
  const cycleFile=path.join(ROOT,'data/scheduled-cycle-verification.json');
  let cycles=fs.existsSync(cycleFile)?JSON.parse(fs.readFileSync(cycleFile,'utf8')):{version:1,pipelines:{}};
  try {
    const checked=await verifier.inspect({getJson:api,getText,onVerifiedReceipt:(key,proof,receipt)=>require('./effective_price_cadence').recordVerified(ROOT,key,proof,receipt)});
    for(const[key,result]of Object.entries(checked.pipelines))verifier.preserve(cycles,key,result);
    cycles.checkedAt=new Date().toISOString();
    delete cycles.checkError;
  }catch(error){cycles.checkError=error.message;cycles.checkedAt=new Date().toISOString();}
  fs.writeFileSync(cycleFile,JSON.stringify(cycles));
  const effectiveCadence=require('./effective_price_cadence').build(ROOT);
  // Receipt verification has just appended real publication evidence. Rebuild
  // capacity now, rather than leaving the pre-verification acquisition snapshot.
  require('./coverage_capacity').build(ROOT);
  fs.writeFileSync(path.join(ROOT,'data/refresh-cadence-audit.json'),JSON.stringify(require('./refresh_cadence').audit(priceRuns.workflow_runs||[],{verifiedRuns:effectiveCadence.runs})));
  const evidenceFile=path.join(ROOT,'data/proactive-refresh-audit.json');
  if(fs.existsSync(evidenceFile)) {
    const evidence=JSON.parse(fs.readFileSync(evidenceFile,'utf8'));
    const latest=priceRuns.workflow_runs?.find(r=>r.event==='schedule'&&r.status==='completed');
    const execution=JSON.parse(fs.readFileSync(path.join(ROOT,'data/priority-price-execution.json'),'utf8'));
    if(latest && execution.priceQueueModel==='deadline-v2' && String(execution.runId)===String(latest.id)
      && !(evidence.publicationEvidence?.runId===latest.id && evidence.publicationEvidence?.confirmed)) {
      try {
        const [jobs,[pages]]=await Promise.all([api(`${API}/actions/runs/${latest.id}/jobs`),
          listPublishedRuns({getJson:api,api:API,repo:REPO})]);
        const file='data/priority-price-execution.json';
        const slim=pages?.pagesKind==='workflow'?await verifier.readSlimRelease(pages,getText):null;
        const publicExecution=await api(slim?slim.url(file):PUBLIC+file);
        evidence.publicationEvidence=require('./price_publication_evidence.js').verify(latest,jobs,publicExecution,pages);
        evidence.postChangeScheduledValidation=evidence.publicationEvidence.confirmed ? '期限順修正後の定期取得・保存push・公開時の記録JSON・Pages成功を確認' : '処理記録あり・保存/公開の照合未完了';
        fs.writeFileSync(evidenceFile,JSON.stringify(evidence));
      } catch(error) {
        evidence.publicationCheckError=error.message;
        fs.writeFileSync(evidenceFile,JSON.stringify(evidence));
      }
    }
  }
  const file = path.join(ROOT, "data", "update-health.json");
  const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  const read = (name, fallback = null) => {
    try { return JSON.parse(fs.readFileSync(path.join(ROOT, "work", name), "utf8")); } catch { return fallback; }
  };
  const dailyModel=require('./daily_run_outcomes');
  const dailyProofs=[cycles.pipelines?.daily,cycles.nonScheduledChecks?.daily,...(cycles.history?.daily||[])].filter(Boolean);
  const dailyRecoveries=read('daily-publication-recoveries.json',{});
  const dailyRuns=(runs.workflow_runs||[]).filter(row=>row.status==='completed').slice(0,3);
  const observations=await Promise.all(dailyRuns.map(async run=>{
    const failed=dailyModel.FAILURES.has(run.conclusion);
    const [jobs,artifacts]=await Promise.all([
      jobsByRun[run.id]||api(`${API}/actions/runs/${run.id}/jobs`).then(r=>r.jobs||[]).catch(()=>[]),
      failed?api(`${API}/actions/runs/${run.id}/artifacts?per_page=20`).then(r=>r.artifacts||[]).catch(()=>[]):[],
    ]);
    return dailyModel.classify(run,{jobs,artifacts,
      proof:dailyProofs.find(p=>String(p.runId)===String(run.id)&&p.runAttempt===(run.run_attempt||1)),
      recovery:dailyRecoveries[run.id]});
  }));
  const dailyOutcomes=dailyModel.updateHistory(current?.dailyOutcomes,observations);
  const health=evaluate({runs:runs.workflow_runs||[],sourceLastSuccessAt:status.sources?.toreca?.lastSuccessAt,
    verifiedPublications:dailyProofs,dailyOutcomes,outcomeLabels:dailyModel.LABELS});
  const pokeProgress = (overseasCancelled?[]:fs.readdirSync(path.join(ROOT, "work")))
    .filter((name) => /^pokedata-progress(?:-.*)?\.json$/.test(name))
    .map((name) => read(name)).filter(Boolean);
  const backfills = backfillModel.evaluate({ safeRuns: safeRuns.workflow_runs || [],
    pokeRuns: pokeRuns.workflow_runs || [], safeProgress: read("safe-backfill-progress.json", {}),
    pokeProgress, pokeHold: read("pokedata-access-hold.json"),
    discovery: read("pokedata-set-discovery.json", {}),
    ambiguousCandidates: read("pokedata-link-map.json", {}).ambiguousCandidates || [],
    recovery: (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "backfill-recovery.json"), "utf8")); } catch { return {}; } })(),
    previous: current || {},overseasCancelled });
  const dailyIssues = health.reasons.filter(reason=>!reason.includes('元実行の失敗は履歴に保持')).map((reason) => ({
    key: reason.includes('一部取得元') ? 'daily:source-failure' : reason.startsWith('Daily：') ? 'daily:'+health.latestOutcome : reason.includes("連続失敗") ? "daily:workflow-failure"
      : reason.includes("みんトレ") ? "daily:source-stale" : "daily:run-stale",
    reason, url: health.latestRunUrl,
  }));
  status.priorityPriceMonitor = require('./priority_price_queue').write(ROOT);
  const monitor = require("./source_monitor.js").build(ROOT, status.sources || {}, status.unifiedMonitor || {}, Date.now(), { savedOutcomes: true });
  const sourceIssues = Object.entries(monitor.rows).flatMap(([id, row]) => {
    const entries = [];
    if (row.stopReason && /403|認証|形式|曖昧|failed|失敗|競合|sign.?in|log.?in|cloudflare/i.test(row.stopReason)) entries.push({ key: `source:${id}:manual-wait`, reason: `${row.label}: ${row.stopReason}`, url: row.failureUrl });
    if (status.sources?.[id]?.stale && status.sources?.[id]?.automatic) entries.push({ key: `source:${id}:stale`, reason: `${row.label}: 更新期限超過（カード別鮮度 ${row.freshnessPct ?? "未記録"}%）`, url: row.failureUrl });
    return entries;
  });
  if (monitor.pc.health.status !== "観測受信済み") sourceIssues.push({ key: `pc:psa:${monitor.pc.health.status}`, reason: `PC側PSA: ${monitor.pc.health.status} / ${monitor.pc.health.reason}`, url: null });
  const prices = status.priorityPriceMonitor?.sources || {};
  const priceState = backfillModel.workflowState(priceRuns.workflow_runs || [], current?.priorityPriceRefresh || {},
    JSON.stringify(Object.values(prices).map((source) => (source.cards || []).map((card) => card.lastConfirmedAt).filter(Boolean).sort().at(-1) || null)),
    Object.values(prices).some((source) => source.overdue > 0 && !/403|認証|アクセス確認/.test(source.stopReason || "")));
  const priceIssues = [];
  const lastWatch=catchupRuns.workflow_runs?.find(r=>r.status==='completed');
  const watchIssues=[];
  if(lastWatch) {
    const jobs=await api(`${API}/actions/runs/${lastWatch.id}/jobs`);
    const steps=(jobs.jobs||[]).flatMap(j=>j.steps||[]);
    const completedObservation=steps.some(s=>s.name==='Check workflow results and saved checkpoint holds'&&s.conclusion==='success');
    const monitorPublished=steps.some(s=>s.name==='Publish independent validated monitor state'&&s.conclusion==='success');
    if(!completedObservation||(!monitorPublished&&lastWatch.conclusion==='failure'))watchIssues.push({key:'monitor:workflow-failure',
      reason:'監視確認または監視公開が未完了。補完失敗と監視自身の停止を分離して復旧',url:lastWatch.html_url});
  }
  // Keep artifact metadata, never treat an unvalidated recovery bundle as published data.
  const unpublishedData=[];
  const recovered=(()=>{try{return JSON.parse(fs.readFileSync(path.join(ROOT,'data/source-recovery-audit.json'),'utf8'));}catch{return {};}})();
  const failedRuns=[...(priceRuns.workflow_runs||[]),...(catchupRuns.workflow_runs||[])].filter(r=>r.conclusion==='failure').slice(0,4);
  for(const run of failedRuns) {
    const artifacts=await api(`${API}/actions/runs/${run.id}/artifacts`);
    for(const item of artifacts.artifacts||[])if(!item.expired)unpublishedData.push({runId:run.id,url:run.html_url,
      artifactId:item.id,name:item.name,bytes:item.size_in_bytes,status:String(recovered.runId)===String(run.id)&&recovered.publicationEvidence
        ?`取得元${recovered.recoveredSourceFiles}ファイル回収分は公開照合済み／退避全体の完了とは別`:'退避あり・未検証／公開照合待ち'});
  }
  const cadence = JSON.parse(fs.readFileSync(path.join(ROOT,'data/refresh-cadence-audit.json'),'utf8'));
  if (cadence.observedSuccessfulIntervalMs >= 6*3600000) priceIssues.push({
    key:'priority-prices:cadence-stale',
    reason:`重要価格更新：設定2時間に対し実績成功間隔（直近最大）${(cadence.observedSuccessfulIntervalMs/3600000).toFixed(2)}時間。6時間の鮮度維持能力不足。未生成と長時間遅延は識別不能`,
    url:priceState.runUrl});
  if (["failure", "timed_out"].includes(priceState.conclusion)) {
    const verified=cycles.pipelines?.priority;
    const partialPublished=String(verified?.runId)===String(priceState.runId)&&verified.confirmed&&verified.partial;
    const execution=(()=>{try{return JSON.parse(fs.readFileSync(path.join(ROOT,'data/priority-price-execution.json'),'utf8'));}catch{return {};}})();
    const originFailure=require('../update-health-model').sourceOnlyFailure(execution,priceState.runId);
    priceIssues.push({key:partialPublished||originFailure?'priority-prices:source-failure':'priority-prices:workflow-failure',
      reason:partialPublished?'購入価格高速更新：一部取得元が失敗。独立した正常データは必須検証・保存・公開照合済み':originFailure
        ?'購入価格高速更新：取得元工程が失敗。保存済み正常データを保持し、必須検証後に公開する。計算失敗やpush失敗と混同しない'
        :'購入価格高速更新：取得・検証・保存・公開のいずれかが未完了。実行ログで工程を確認',url:priceState.runUrl});
  }
  if (priceState.stuckRuns >= 3) priceIssues.push({ key: "priority-prices:stalled", reason: "購入価格高速更新が3回連続で進捗なし・期限超過あり", url: priceState.runUrl });
  for(const hold of require('./recover_failed_price_run').alertingSourceHolds(ROOT))priceIssues.push({key:'source-recovery:merge-review:'+hold.runId,
    reason:'保存原票の同時更新照合が保留（'+hold.files.length+'入力）。正常な取得・公開は継続、回収完了とは数えない。'+hold.reason,
    url:'https://github.com/urm759/pokeka-serch/actions/runs/'+hold.runId});
  const liveSearch=require('./search_runtime_probe').record(ROOT);
  for(const row of liveSearch.profiles)if(row.status!=='ready')watchIssues.push({key:'search-runtime:'+row.id+':'+row.status,
    reason:row.status==='error'?'現時刻のURL検索計算失敗：'+row.error:'現時刻のURL検索0件。価格・鮮度・条件の実値確認が必要。端末保存条件とは別。'});
  const formalQueue=require('./formal_freshness_queue');
  const formalTargets=JSON.parse(fs.readFileSync(path.join(ROOT,'work/search-profile-targets.json'),'utf8'));
  const formalProfiles=JSON.parse(fs.readFileSync(path.join(ROOT,'work/priority-search-profiles.json'),'utf8'));
  const clockAt=Date.now();
  const { readFreshness } = require('./record_market_source_freshness');
  const { payloadUnchangedIssues } = require('../market-source-freshness.mjs');
  watchIssues.push(...payloadUnchangedIssues(readFreshness(ROOT), clockAt));
  const buybackSummary = JSON.parse(fs.readFileSync(path.join(ROOT,'data/shop-buyback-summary.json'),'utf8'));
  const formalDeadlines = JSON.parse(fs.readFileSync(path.join(ROOT,'data/formal-freshness-deadlines.json'),'utf8'));
  watchIssues.push(...require('./buyback_hold_review').warnings(buybackSummary,formalDeadlines,clockAt,
    JSON.parse(fs.readFileSync(path.join(ROOT,'work/buyback-source-permissions.json'),'utf8')).sources));
  // 4-J C: silent stops. Each check is isolated so a failure is reported, never hidden.
  try{watchIssues.push(...require('./silent_stop_checks').weeklyIssues((await api(`${API}/actions/workflows/weekly-full-tests.yml/runs?per_page=5`)).workflow_runs||[],clockAt));}
  catch(error){watchIssues.push({key:'weekly-tests:check-error',reason:'週次全テストの実行一覧を読めず：'+error.message,url:null});}
  try{watchIssues.push(...require('./silent_stop_checks').buybackObservationIssues(readHistory(ROOT, 'work/buyback-price-observations.json'),buybackSummary,clockAt));}
  catch(error){watchIssues.push({key:'buyback-observation:check-error',reason:'買取観測の停止確認を実行できず：'+error.message,url:null});}
  try{const read=file=>JSON.parse(fs.readFileSync(path.join(ROOT,file),'utf8'));
    watchIssues.push(...require('./payload_budget_warning').issues(read('data/performance-guard.json'),read('data/performance-history.json'),read('data/performance-budgets.json'),clockAt,
  ['data/holdings-economics.json','data/holdings-card-index.json'].reduce((sum,file)=>sum+fs.statSync(path.join(ROOT,file)).size,0)));}
  catch(error){watchIssues.push({key:'payload-budget:check-error',reason:'起動時JSONの容量の事前確認を実行できず：'+error.message,url:null});}
  try{watchIssues.push(...require('./shop_price_sanity').issues(Object.fromEntries(['hareruya2','torecacamp'].map(id=>[id,read('data/'+id+'-stock-summary.json',{})])),clockAt));}
  catch(error){watchIssues.push({key:'shop-price:check-error',reason:'店の値段の読み違いの点検を実行できず：'+error.message,url:null});}
  try{watchIssues.push(...require('./buyback_new_set_rows').issues(read('data/pokemon-cards.json',[]),read('work/shop_buyback_unmatched.json',{}),clockAt));}
catch(error){console.log('buyback leak check skipped: '+error.message);}
try{watchIssues.push(...require('./buyback_mirror_names').issues(read('data/pokemon-cards.json',[]),read('data/shop-buyback-summary.json',{}),clockAt));}
  catch(error){watchIssues.push({key:'buyback-mirror:check-error',reason:'買取のミラーの点検を実行できず：'+error.message,url:null});}
  try{const since=new Date(clockAt-25*3600000).toISOString().slice(0,19)+'Z';let runs=[];
    for(let page=1;page<=3;page++){const body=await api(`${API}/actions/runs?per_page=100&page=${page}&created=%3E${since}`);runs.push(...(body.workflow_runs||[]));if(runs.length>=(body.total_count||0)||!(body.workflow_runs||[]).length)break;}
    watchIssues.push(...require('./silent_stop_checks').acquisitionGapIssues(runs,clockAt));}
  catch(error){watchIssues.push({key:'acquisition-start:check-error',reason:'取得の起動間隔を確認できず：'+error.message,url:null});}
  watchIssues.push(...require('./silent_stop_checks').timerTokenIssues(clockAt));
  try{const checks=require('./silent_stop_checks'),workflows=(await api(`${API}/actions/workflows?per_page=100`)).workflows||[],runsById={};
    await Promise.all(workflows.filter(row=>row.state==='active'&&!checks.OWN_CHECK_WORKFLOWS.includes(row.name)).map(async row=>{
      runsById[row.id]=(await api(`${API}/actions/workflows/${row.id}/runs?per_page=20`)).workflow_runs||[];}));
    watchIssues.push(...checks.workflowIssues(workflows,runsById));}
  catch(error){watchIssues.push({key:'workflow-results:check-error',reason:'自動処理の成否の一覧を読めず：'+error.message,url:null});}
  try{const progress=require('./progress_watch');watchIssues.push(...progress.issues(progress.inspect(ROOT,clockAt),watchIssues));}
  catch(error){watchIssues.push({key:'progress-watch:check-error',reason:'進み具合の見張りを実行できず：'+error.message,url:null});}
  let postPublication=null;
  try{postPublication=require('./post_publication_invariants').record(ROOT);watchIssues.push(...require('./post_publication_invariants').issues(postPublication));}
  catch(error){watchIssues.push({key:'post-publication:error',reason:'公開後の自動確認を実行できず：'+error.message,url:null});}
  watchIssues.push(...formalQueue.sharedClockWarnings(formalQueue.build(formalTargets,formalProfiles.focusProfileIds||[],clockAt).formal,clockAt));
  const magiStatusFile = path.join(ROOT, 'data/magi-collection-status.json');
  let magiStatus = fs.existsSync(magiStatusFile) ? JSON.parse(fs.readFileSync(magiStatusFile, 'utf8')) : null;
  try {
    // The acquisition checkpoint survives a failure before publication to main.
    const saved = await require('./magi_actions_checkpoint').openCheckpoint(
      {...process.env, GH_TOKEN: process.env.GITHUB_TOKEN}, fetch, {readOnly: true});
    if (saved) magiStatus = saved.state;
  } catch (error) {
    console.log('::warning::magi の永続台帳を読み込めません: ' + error.message);
  }
  watchIssues.push(...require('./update_magi_stock').issues(magiStatus));
  watchIssues.push(...require('./update_daily_purchase_shops').issues(ROOT));
  const issues = [...dailyIssues, ...backfills.issues, ...sourceIssues, ...priceIssues, ...watchIssues].map(issue => ({ ...issue,
    category: issueCategory(issue) }));
  const previousKeys = new Set(current?.activeAlertKeys || []);
  const newlyDetected = issues.filter((issue) => !previousKeys.has(issue.key));
  const newFailureIssueCount = newlyDetected.filter(issue => !isMarketSourceCaution(issue)).length;
  const samples = backfillRate.read().samples;
  const rateAudit = Object.fromEntries(["yuyutei", "priceEvidence", "torecacamp", "pokedata"].filter(source=>source!=='pokedata'||!overseasCancelled).map((source) => {
    const recent = samples.filter((row) => row.source === source).slice(-2);
    return [source, { before: recent[0] || null, after: recent[1] || null }];
  }));
  let priceOperationEvidence;
  try {
    const evidence = require('./price_operation_evidence');
    const dailySourcesFile = path.join(ROOT, 'data', 'daily-source-isolation.json');
    priceOperationEvidence = evidence.build({ pipelines, dailyOutcomes, execution: priceExecution,
      dailySources: fs.existsSync(dailySourcesFile) ? JSON.parse(fs.readFileSync(dailySourcesFile, 'utf8')) : null,
      sourceRecovery: recovered, inspections: evidence.savedInspections(ROOT) });
  } catch (error) {
    priceOperationEvidence = { status: 'unavailable' };
    console.warn('価格更新の記録を要約できず：' + error.message);
  }
  const result = { ...health, status: issues.length ? "alert" : health.status,
    unifiedMonitor: monitor, priorityPriceRefresh: priceState, priceOperationEvidence,
    reasons: issues.map((issue) => issue.reason), issues,
    activeAlertKeys: issues.map((issue) => issue.key),
    backfills: { ...backfills.backfills, rateAudit } };
  const { publicJson } = require('./publication_privacy');
  const changed = JSON.stringify({ ...current, sourceAgeHours: null, runAgeHours: null })
    !== publicJson({ ...result, sourceAgeHours: null, runAgeHours: null });
  if (changed) fs.writeFileSync(file, publicJson(result), "utf8");
  status.unifiedMonitor = monitor;
  fs.writeFileSync(path.join(ROOT, "data", "update-status.json"), publicJson(status), "utf8");
  console.log(JSON.stringify({ status: result.status, issues: result.issues,
    newIssueCount: newlyDetected.length, backfills: result.backfills }));
  let trendAudit=null;
  try {
    const result=require('./audit_price_trend_forward_windows').recordDaily({directory:ROOT});
    trendAudit={day:result.asOf,status:result.status,eligible:result.eligible};
  } catch(error) {
    trendAudit={status:'isolated-error',error:error.message};
  }
  observation.record(ROOT,'observed',{newIssueCount:newlyDetected.length,newFailureIssueCount,unpublishedData,trendAudit,
    liveSearch,
    postPublication:postPublication?{status:postPublication.status,head:postPublication.head,durationMs:postPublication.durationMs}:null,
    lastMonitorRun:lastWatch?{id:lastWatch.id,conclusion:lastWatch.conclusion,url:lastWatch.html_url}:null,
    freshness:status.priorityPriceMonitor?.fixedCohortFreshness||null,
    publicationStatus:'監視保存済み・公開工程は別'});
  observation.banner(ROOT);
  require('./build_runtime_availability').build(ROOT);
}

module.exports = { fetchGithubOnce };

if (require.main === module) main().catch((error) => {
  require('./monitor_observation').record(ROOT,'failed',{error:error.message});
  require('./monitor_observation').banner(ROOT);
  console.error(error); process.exitCode = 1;
});
