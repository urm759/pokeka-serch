const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const ROOT = path.join(__dirname, "..");
const read = (file, fallback = {}) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8")); } catch { return fallback; } };
function scheduledSlot(at,catchup=false) {
  const date=new Date(at);
  date.setUTCMinutes(catchup?47:20,0,0);
  if(!catchup)date.setUTCHours(Math.floor(date.getUTCHours()/2)*2);
  if(+date>at)date.setUTCHours(date.getUTCHours()-(catchup?1:2));
  return date;
}
function due(record, now = Date.now(), config = {}) {
  const success = Date.parse(record?.lastSuccessAt);
  const attempt = Date.parse(record?.lastAttemptAt);
  // Failed origins cool down too; running often must not retry protected sources.
  return (!Number.isFinite(success) || require("./proactive_refresh.js").eligibleDeadline(success + 6 * 3600000, true, now, config)) && (!Number.isFinite(attempt) || now - attempt >= 2 * 3600000);
}
function marketBeforeBuyback(market, buyback, now = Date.now(), config = {}, pairing = null) {
  if (due(market, now, config)) return true;
  const success=Date.parse(market?.lastSuccessAt),attempt=Date.parse(market?.lastAttemptAt);
  const day=at=>new Date(at+9*3600000).toISOString().slice(0,10);
  // Use the existing single bulk slot before new-day quotes. Never waive the source retry interval.
  return (pairing?.marketNeeded || due(buyback,now,config)) && Number.isFinite(success) && day(success)!==day(now)
    && (!Number.isFinite(attempt)||now-attempt>=2*3600000);
}
function dueForFormalEvidence(record, requests, now, config) {
  const attempt=Date.parse(record?.lastAttemptAt);
  const retry=require('./acquisition_retry');
  if(record?.acquisitionStopped||!retry.eligible(record?.sourceRetry,now)
    ||record?.lastError&&retry.classify({error:record.lastError}).manual||attempt>now-2*3600000)return false;
  return Object.values(requests).some(row=>Number.isFinite(row.deadlineAt)
    && require('./proactive_refresh').eligibleDeadline(row.deadlineAt,true,now,config));
}
// The publication step needs time after acquisition: required rebuilds and finalize (up to ~6 min observed),
// the separate verify step (~4 min) and the git publication (~1.5 min). Source acquisition only gets what is
// left before PRIORITY_PUBLICATION_DEADLINE minus this reserve, so a slow run publishes fewer fresh prices
// instead of missing the whole publication (12-01 run 46540487649 had 60 s left and timed out in git).
// 12-01: 14 min was not enough when main moved during the run. The git publication then reconciles the
// generated files (runs 46558727891 and 46561913373 timed out there with ~4 min left), so keep 18 min.
// 12-16: run 49787681246 needed ~19 min after sources (finalize 517 s + regression verify 278 s after a code
// merge + publication) and was stopped in git. The deadline moved from 30 to 35 min and this reserve from 18 to
// 23 min together, so source acquisition keeps the same time and requests; only the time after it grows.
const PUBLICATION_RESERVE_MS = 23 * 60000;
const MIN_SOURCE_MS = 60000;
const SOURCE_LIMIT_KEYS = ['DAILY_RUNTIME_LIMIT_MS', 'TRACKED_TIMEOUT_MS', 'TORECACAMP_RUNTIME_LIMIT_MS', 'CANDIDATE_SHOP_TIME_MS'];
function sourceTimeBudget(script, env = {}, now = Date.now(), deadlineSeconds = process.env.PRIORITY_PUBLICATION_DEADLINE) {
  const deadline = Number(deadlineSeconds) * 1000;
  if (!deadlineSeconds || !Number.isFinite(deadline) || deadline <= 0) return { deferred: false, env, timeout: 600000, remainingMs: null };
  const remainingMs = deadline - PUBLICATION_RESERVE_MS - now;
  if (remainingMs < MIN_SOURCE_MS) return { deferred: true, env, timeout: 0, remainingMs };
  const limited = { ...env };
  if (script === 'work/refresh_candidate_shops.js' && limited.CANDIDATE_SHOP_TIME_MS == null)
    limited.CANDIDATE_SHOP_TIME_MS = String(Number(read('data/priority-price-config.json').timeBudgetMs || 240000));
  if (script === 'work/run_tracked_update.js' && limited.TRACKED_TIMEOUT_MS == null) limited.TRACKED_TIMEOUT_MS = String(600000);
  for (const key of SOURCE_LIMIT_KEYS) if (limited[key] != null) limited[key] = String(Math.min(Number(limited[key]), remainingMs));
  return { deferred: false, env: limited, timeout: Math.min(600000, remainingMs + 30000), remainingMs };
}
function sourceRunRecord(script,args,child,at,role) {
  let details = null;
  for (const line of String(child.stdout || "").trim().split(/\r?\n/).reverse()) { try { details = JSON.parse(line); break; } catch { /* Non-JSON progress text. */ } }
  const processStatus = child.status === 0 && !child.error ? "success" : "failed";
  return { script, ...(details?.shopBuyback && (args[0] === 'shopBuyback' || script === 'work/update_shop_buybacks.js')
    ? {shopBuyback:details.shopBuyback} : {}), startedAt: new Date(at).toISOString(), endedAt: new Date().toISOString(), durationMs: Date.now() - at,
    processStatus, failureClass:processStatus==='failed'?(role==='source'?'source-acquisition':'required-calculation'):null,
    status: processStatus === "failed" ? "failed" : details?.status || details?.completionStatus || "process-success",
    attempted: details?.attemptedCount ?? null, refreshed: details?.refreshedCount ?? null, changed: details?.changedCount ?? null,
    proactiveAttempted:details?.proactiveAttempted ?? null, proactiveVerified:details?.proactiveVerified ?? null,
    httpRequests:details?.httpRequests ?? null, deadlineOrderVersion:details?.deadlineOrderVersion || null,
    stopReason: details?.stopReason || null, error: child.error?.message || null };
}
function main() {
  if (process.argv.includes('--report-failures')) {
    const previous = read('data/priority-price-execution.json');
    if (String(previous.runId || '') !== String(process.env.GITHUB_RUN_ID || '')) return;
    const failed = (previous.runs || []).filter(row => row.processStatus === 'failed');
    if (failed.length) { console.error('Independent source failures retained: ' + failed.map(row => row.script).join(', ')); process.exitCode = 1; }
    return;
  }
  const finalizeOnly = process.argv.includes('--finalize-only');
  const previous = finalizeOnly ? read('data/priority-price-execution.json') : {};
  const started = finalizeOnly ? Date.parse(previous.startedAt) || Date.now() : Date.now(), runs = previous.runs || [];
  const checkout=spawnSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).stdout?.trim();
  const checkoutCommit=/^[a-f0-9]{40}$/.test(checkout || '')?checkout:null;
  const catchup=process.argv.includes('--catchup') || finalizeOnly&&/監視経路/.test(previous.runClass || '');
  const scheduled = scheduledSlot(started,catchup);
  const save = () => require('./acquisition_retry').atomicWrite(path.join(ROOT, "data/priority-price-execution.json"), { version: 1, startedAt: new Date(started).toISOString(), endedAt: finalizeOnly ? previous.endedAt || null : new Date().toISOString(), durationMs: finalizeOnly ? previous.durationMs ?? null : Date.now() - started,
    reaggregatedAt: finalizeOnly ? new Date().toISOString() : null,
    runId: finalizeOnly ? previous.runId || null : process.env.GITHUB_RUN_ID || null, headSha:finalizeOnly ? previous.headSha || null : process.env.GITHUB_SHA || null,
    checkoutCommit:finalizeOnly?previous.checkoutCommit || null:checkoutCommit,
    externalWakeup:finalizeOnly?previous.externalWakeup||null:require('./external_timer_context').read(),
    priceQueueModel:"deadline-v2", startDelayMs: finalizeOnly ? previous.startDelayMs ?? null : process.env.GITHUB_EVENT_NAME === "schedule" ? started - scheduled.getTime() : null,
    scheduledSlotAt: finalizeOnly ? previous.scheduledSlotAt || null : process.env.GITHUB_EVENT_NAME === "schedule" ? scheduled.toISOString() : null,
    delayMethod:finalizeOnly ? previous.delayMethod || null : catchup?"毎時47分の補完cron枠から実処理開始まで。1時間超の遅延は識別不能":"2時間ごと20分のPriority cron枠から実処理開始まで。2時間超の遅延は識別不能",
    runClass: finalizeOnly ? "保存済み取得の集計復旧・再取得なし" : process.argv.includes('--catchup') ? "監視経路の空白補完・探索なし" : "価格更新・探索なし", llmCalls: 0, codexCalls: 0, runs });
  function run(script, args = [], env = {}, role = 'required') {
    if(finalizeOnly&&script==='work/audit_state_a_prices.js')env={...env,PRICE_EVIDENCE_FETCH_LIMIT:'0'};
    const at = Date.now();
    let timeout = 600000;
    if (role === 'source' && !finalizeOnly) {
      const plan = sourceTimeBudget(script, env, at);
      if (plan.deferred) {
        runs.push({ script, startedAt: new Date(at).toISOString(), endedAt: new Date(at).toISOString(), durationMs: 0,
          processStatus: 'deferred', failureClass: null, status: 'publication-deadline-deferred', remainingMs: plan.remainingMs,
          reason: '公開に必要な時間を残すため、この取得は次回へ回した（取得していない）', llmCalls: 0, codexCalls: 0 });
        save();
        return false;
      }
      env = plan.env; timeout = plan.timeout;
      if (script === 'work/update_shop_buybacks.js') timeout = Math.min(timeout, Number(env.TRACKED_TIMEOUT_MS));
    }
    const child = spawnSync(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT,
      env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout });
    process.stdout.write(child.stdout || ""); process.stderr.write(child.stderr || "");
    runs.push(sourceRunRecord(script,args,child,at,role));
    save();
    return child.status === 0 && !child.error;
  }
  if (!finalizeOnly) {
  const sources = read("work/source-update-runs.json").sources || {};
  // Rebuild eligibility from saved data before selecting prices; no HTTP or LLM here.
  if (!run('work/build_purchase_limit_audit.js')) throw new Error('Purchase target queue rebuild failed');
  if (!run('work/audit_candidate_reduction.js')) throw new Error('Fixed shared-search recovery queue rebuild failed');
  if (!run('work/audit_purchase_price_recovery.js', ['--baseline'])) throw new Error('Freshness baseline save failed');
  const config = require("./priority_price_queue.js").timingConfig(ROOT);
  const pairPlan=require('./buyback_pair_refresh').plan(read('data/pokemon-cards.json',[]),read('data/shop-buyback-summary.json'),
    read('data/psa10-observation-receipt.json'),sources.toreca);
  const evidenceBefore=require('./efficiency_evidence_queue').pending(read('data/pokemon-cards.json',[]),read('data/shop-buyback-summary.json'));
  const formalTargets=read('work/search-profile-targets.json');
  const formalProfileIds=read('work/priority-search-profiles.json').focusProfileIds||[];
  const formalQueue=require('./formal_freshness_queue');
  // Use the existing bulk acquisition slots, not a second per-card crawler.
  for (const [source,key,script,args,env] of [
    ['toreca','psa9Evidence','work/daily_fast_update.js',[],{FAST_DEEP_SCAN:'0',DAILY_RUNTIME_LIMIT_MS:'300000',FAST_PARENT_FINALIZES:'priority'}],
    ['shopBuyback','buybackExitEvidence','work/run_tracked_update.js',['shopBuyback','work/update_shop_buybacks.js'],{TRACKED_TIMEOUT_MS:'300000'}]
  ]) {
    const now=Date.now(),deadlines=formalQueue.forSource(formalTargets,formalProfileIds,source,now);
    const formalEvidenceDue=dueForFormalEvidence(sources[source],deadlines,now,config);
    const ready=formalEvidenceDue||(source==='toreca'?marketBeforeBuyback(sources.toreca,sources.shopBuyback,now,config,pairPlan):due(sources[source],now,config));
    const calendarRequest=source==='toreca'&&ready&&pairPlan.marketDay!==pairPlan.today?{PRICE_PAIR_RECHECK_DAY:pairPlan.today}:{};
    const bankMeta = source === 'shopBuyback' && !ready ? read('data/shop-buyback-summary.json').shops?.torecabank : null;
    const bankOnly = source === 'shopBuyback' && !ready && require('./torecabank_slots').due(bankMeta, now)
      && require('./buyback_hold_review').canAttempt(bankMeta, now, false, 'torecabank');
    const avereelMeta = source === 'shopBuyback' && !ready ? read('data/shop-buyback-summary.json').shops?.['avereel-mail'] : null;
    const avereelOnly = source === 'shopBuyback' && !ready && require('./avereel').due(avereelMeta, now)
      && require('./buyback_hold_review').canAttempt(avereelMeta, now, false, 'avereel-mail');
    if (ready) run(script,args,{...env,...calendarRequest},'source');
    // A store-only run keeps the shared buyback batch's success and retry clocks intact.
    if (bankOnly) run('work/update_shop_buybacks.js',[],{...env,SHOP_BUYBACK_SOURCE_ONLY:'torecabank'},'source');
    if (avereelOnly) run('work/update_shop_buybacks.js',[],{...env,SHOP_BUYBACK_SOURCE_ONLY:'avereel-mail'},'source');
    const evidenceAfter=require('./efficiency_evidence_queue').pending(read('data/pokemon-cards.json',[]),read('data/shop-buyback-summary.json'));
    runs.push({source,field:key,status:ready||bankOnly||avereelOnly?'補完ルート実処理後の監査':'確認期限・再試行間隔待ち',formalEvidenceDue,pendingBefore:evidenceBefore[key].length,pendingAfter:evidenceAfter[key].length,
      recovered:evidenceBefore[key].filter(id=>!evidenceAfter[key].includes(id)).length,
      reason:'一括取得で価格と確認日時を保存。集計確認を実成約取得として数えない。出現しない値は未取得のまま',llmCalls:0,codexCalls:0});
    save();
  }
  for (const sourceId of ["cardrush", "hareruya2"]) run("work/refresh_candidate_shops.js", [sourceId], { CANDIDATE_SHOP_MODE: "deadline" }, 'source');
  const campTargets=read('work/search-profile-targets.json');
  const campDeadlines=require('./formal_freshness_queue').forSource(campTargets,read('work/priority-search-profiles.json').focusProfileIds||[],'torecacamp');
  const campIds=[...new Set([...require('./update_yuyutei_torecacamp').campRequestedIds(campTargets,read('work/comparison-price-targets.json').ids||[],[],require('./update_yuyutei_torecacamp').userProfileRefreshIds(ROOT)),...Object.keys(campDeadlines),...require('./fixed_price_cohort').ids(ROOT,'torecacamp')])];
  const campTiming=require('./proactive_refresh').lead(require('./priority_price_queue').timingConfig(ROOT,Date.now(),'torecacamp'));
  const campLead=require('./camp_postpass').proactiveLead(campTiming.leadMs);
  const campPlan={...require('./camp_postpass').priorityMaintenance(read('work/torecacamp_catalog.json',[]),campIds,read('work/torecacamp_progress.json'),read('work/source-update-runs.json').sources?.torecacamp,Date.now(),campLead),proactiveLeadMs:campLead,requestedLeadMs:campTiming.requestedMs,pipelineAllowanceMs:campTiming.processingMs,capacityWarning:campTiming.capacityWarning};
  if(campPlan.due){
    const rate=require('./backfill_rate'),last=rate.read().samples.filter(r=>r.source==='torecacamp').at(-1);
    const settings=rate.settings(read('work/safe-backfill-config.json').sources.torecacamp,last);
    run('work/run_tracked_update.js',['torecacamp','work/update_yuyutei_torecacamp.js'],{SHOP_SOURCE_ONLY:'torecacamp',TORECACAMP_PROACTIVE_LEAD_MS:String(campLead),TORECACAMP_SITEMAPS_PER_RUN:'1',TORECACAMP_PRODUCT_DETAIL_BATCH:String(require('./camp_postpass').maintenanceBudget(settings).batchSize),TORECACAMP_RUNTIME_LIMIT_MS:'90000',SHOP_ACCESS_INTERVAL_MS:String(settings.intervalMs),SHOP_FETCH_RETRIES:'1'},'source');
  }
  runs.push({source:'torecacamp',...campPlan,llmCalls:0,codexCalls:0});save();
  }
  for (const script of ["work/reconcile_saved_psa_summary.js", "work/audit_state_a_prices.js", "work/build_card_completion.js", "work/build_purchase_limit_audit.js", "work/audit_acquisition_progress.js", "work/audit_link_coverage.js"]) {
    if (!run(script)) throw new Error(`Required rebuild failed: ${script}`);
  }
  if (!run('work/audit_purchase_price_recovery.js')) throw new Error('Purchase freshness outcome audit failed');
  if (!run('work/audit_candidate_reduction.js')) throw new Error('Fixed shared-search outcome audit failed');
  if (!run('work/finalize_update_status.js')) throw new Error('Update status rebuild failed');
  save();
  // Source failures remain visible, but only required rebuild failures stop validation.
  return { sourceFailures: runs.filter(row => row.processStatus === 'failed').map(row => row.script) };
}
if (require.main === module) {
  if (process.argv.includes('--report-failures')) main();
  else if (process.argv.includes('--finalize-only')) {
    const release = require('./acquisition_retry').lock(path.join(ROOT,'work/priority-price-refresh.lock'));
    try { main(); require('./build_ui_data').build(ROOT); } finally { release(); }
  } else {
  const catchup = process.argv.includes('--catchup');
  const result = require('./price_refresh_gate').execute(ROOT, main, {
    catchup,
    beforeAcquire: process.env.GITHUB_RUN_ID ? () => require('./scheduled_cycle_evidence').baseline(catchup?'catchup':'priority',ROOT) : null,
    afterSave: () => require('./build_ui_data').build(ROOT)
  });
  if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'refresh_status='+(result.status==='skipped'?'skipped':'processed')+'\n');
  if (result.status === 'skipped') console.log(JSON.stringify(result));
  }
}
module.exports = { sourceTimeBudget,PUBLICATION_RESERVE_MS,sourceRunRecord,due,scheduledSlot,marketBeforeBuyback,dueForFormalEvidence };
