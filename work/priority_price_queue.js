const fs = require("node:fs");
const path = require("node:path");
const { groupFor } = require("./focus_monitor.js");
const ROOT = path.join(__dirname, "..");
const proactive = require("./proactive_refresh.js");
const { observationTime } = require('../decision-model.js');
const userRefresh = require('./user_refresh_targets');
const read = (root, file, fallback = {}) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), "utf8")); } catch { return fallback; } };
function plan({ cards, sourceId, catalog, candidateRows = {}, fixedIds = [], nearMissRanks, entryPriorities = new Set(), focusConfig = {}, config = {}, jobs = {}, manualWait = {}, now = Date.now() }) {
  const byId = new Map(catalog.filter((row) => row.cardId).map((row) => [row.cardId, row]));
  const byUrl = new Map(catalog.map((row) => [row.detailUrl, row]));
  const favorites = new Set(config.favoriteIds || []);
  const fixed = new Set(fixedIds);
  const formal = require('./formal_freshness_queue');
  const records = cards.filter((card) => card[`${sourceId}Url`]).map((card) => {
    const url = card[`${sourceId}Url`], previous = jobs[card.id] || {};
    const focus = Boolean(groupFor(card, focusConfig));
    const candidate = Boolean(candidateRows[card.id]);
    const fixedTarget = fixed.has(card.id);
    const formalCandidate=candidateRows[card.id]?.formalCandidate===true;
    const userProfileCandidate=candidateRows[card.id]?.userProfileCandidate===true;
    const medianAtRisk=candidateRows[card.id]?.medianAtRisk===true;
    const important = focus || candidate || favorites.has(card.id) || fixedTarget;
    const entry = byId.get(card.id) || byUrl.get(url);
    const explicitTimes=entry&&(Object.hasOwn(entry,'priceObservedAt')||Object.hasOwn(entry,'inventoryObservedAt'));
    const observedTimes=explicitTimes?[entry.priceObservedAt,entry.inventoryObservedAt]:[entry?.observedAt];
    const lastSuccessAt=observedTimes.every(t=>Number.isFinite(observationTime(t))&&observationTime(t)<=now)
      ?observedTimes.sort((a,b)=>Date.parse(a)-Date.parse(b))[0]:null;
    const time = observationTime(lastSuccessAt);
    const validTime = Number.isFinite(time) && time <= now;
    const alternateOnly=candidateRows[card.id]?.alternatePurchaseEvidence===true&&!focus&&!fixedTarget&&!favorites.has(card.id);
    const hours = alternateOnly ? 48 : important ? config.importantHours || 6 : config.normalHours || 48;
    const rank = formal.plannedDeadline(candidateRows,{card,url,observedAt:lastSuccessAt});
    const due = validTime ? Math.min(time + hours * 3600000,rank) : 0;
    const budgetDeferred=/^(?:timeout: 通信前に時間予算を確認・保存して停止|時間予算・未取得カードから次回再開)$/.test(previous.error || '');
    const retry = budgetDeferred ? NaN : Date.parse(previous.nextRetryAt);
    const hold = manualWait[card.id];
    // 消えたページ（404）は30日に1度だけ見直す。続けて3回消えていたら、下の回数の決まりで止まる。
    const holding = hold?.url === url && !(/\b404\b/.test(hold.reason || '') && now - Date.parse(hold.checkedAt) >= 30 * 86400000);
    const waiting = holding || !budgetDeferred && previous.url === url && previous.failures >= (config.retryLimit || 3);
    const recentlyChecked = important && validTime && now - time < 2 * 3600000;
    return { card, important, focus, candidate, fixedTarget, formalCandidate, userProfileCandidate, medianAtRisk,
      dependencyDeadlineAt:Number.isFinite(rank)?new Date(rank).toISOString():null, url, lastSuccessAt, lastAttemptAt: previous.lastAttemptAt || null,
      nextDueAt: due ? new Date(due).toISOString() : null, due: due <= now,
      proactive: important && due > now && proactive.eligibleDeadline(due, important, now, config),
      eligible: proactive.eligibleDeadline(due, important, now, config) && !recentlyChecked && !waiting && (!Number.isFinite(retry) || retry <= now),
      status: waiting ? "手動確認待ち" : Number.isFinite(retry) && retry > now ? "再試行待ち" : recentlyChecked ? "確認直後・共通取得間隔内" : due <= now ? "期限超過・取得待ち" : proactive.eligibleDeadline(due, important, now, config) ? "次回完了前に期限切れ・先回り待ち" : "期限内",
      refreshHours:hours,priceRefreshReady: candidateRows[card.id]?.priceRefreshReady === true,
      currentMarket: candidateRows[card.id]?.currentMarket === true,
      reason: [formalCandidate && "正式2条件の現在候補", userProfileCandidate && "マイ条件の価格範囲内・2店中央値の再確認", medianAtRisk && "独立中央値が次回公開までに不足・採用店舗の先回り",focus && "重点カード", candidate && "購入候補", fixedTarget && "固定鮮度監視群・期限維持", alternateOnly && "取得元参考相場なし・別店舗価格の確認（参考相場へ代用しない）", candidateRows[card.id]?.currentMarket && "現相場採算候補", candidateRows[card.id]?.priceRefreshReady && "購入価格再確認で試算可能", favorites.has(card.id) && "同期済みお気に入り", !important && "通常巡回"].filter(Boolean).join("／"),
      score: (validTime ? Math.max(0, (now - due) / 3600000) : 100000) + (important ? 24 : 0) };
  });
  const sorted = records.filter((row) => row.eligible).sort((a, b) => Number(b.due) - Number(a.due)
    || (Date.parse(a.nextDueAt) || 0) - (Date.parse(b.nextDueAt) || 0) || Number(b.priceRefreshReady) - Number(a.priceRefreshReady) || a.card.id.localeCompare(b.card.id));
  // Broad exploration retains a priority slot but cannot starve fixed/focus maintenance.
  // 1回の枠より急ぎの列が長いと、列の後ろ（12-24 は 111枚・最長3週間）に順番が来なかった。
  // 仕入れに使える48時間を過ぎそうなものを、正式候補の次へ上げる。対象・枚数・間隔・通信は同じで、並びだけ。
  const starved = row => row.lastSuccessAt && now - Date.parse(row.lastSuccessAt) >= ((config.normalHours || 48) - 8) * 3600000;
  const urgent = sorted.filter((row) => row.important && (row.fixedTarget || row.focus || row.formalCandidate || row.userProfileCandidate || row.dependencyDeadlineAt))
    .sort((a,b)=>Number(!!b.dependencyDeadlineAt && proactive.eligibleDeadline(Date.parse(b.dependencyDeadlineAt),true,now,config))
      - Number(!!a.dependencyDeadlineAt && proactive.eligibleDeadline(Date.parse(a.dependencyDeadlineAt),true,now,config))
      || (a.dependencyDeadlineAt && b.dependencyDeadlineAt ? Date.parse(a.dependencyDeadlineAt)-Date.parse(b.dependencyDeadlineAt) : 0)
      ||Number(b.medianAtRisk)-Number(a.medianAtRisk)||Number(b.formalCandidate)-Number(a.formalCandidate)||Number(starved(b))-Number(starved(a))||Number(b.userProfileCandidate)-Number(a.userProfileCandidate)||Number(b.due)-Number(a.due)||(Date.parse(a.nextDueAt)||0)-(Date.parse(b.nextDueAt)||0));
  const urgentIds = new Set(urgent.map(row=>row.card.id));
  const preferred = sorted.filter((row) => row.important && !urgentIds.has(row.card.id)), ordinary = sorted.filter((row) => !row.important);
  const queue = [];
  const maintenanceHorizon=now+proactive.lead(config).leadMs;
  let cycle=0;
  // Retain all targets: two critical, one other priority, one ordinary request.
  // Each lane keeps overdue-first/deadline order; unused capacity crosses lanes.
  while (urgent.length || preferred.length || ordinary.length) {
    for (let slot=0;slot<3;slot++) {
      // Under measured deadline pressure, lend every other broad-priority slot
      // to maintenance. Keep ordinary 2/8 and broad discovery at least 1/8.
      const maintenancePressure=cycle%2===1&&urgent.some(r=>r.fixedTarget
        && Date.parse(r.nextDueAt||'')<=maintenanceHorizon);
      const lane = slot < 2 || maintenancePressure ? urgent.length ? urgent : preferred : preferred.length ? preferred : urgent;
      if (lane.length) queue.push(lane.shift());
    }
    if (ordinary.length) queue.push(ordinary.shift());
    else if (!urgent.length && !preferred.length) break;
    cycle++;
  }
  const ordered=userRefresh.prioritize(queue, nearMissRanks, row => row.card.id,
    row => row.formalCandidate || row.userProfileCandidate || row.fixedTarget || row.focus || row.dependencyDeadlineAt);
  // Reorder the already eligible work without changing due times or admission.
  ordered.sort((a,b)=>Number(entryPriorities.has(b.card.id))-Number(entryPriorities.has(a.card.id)));
  return { records, queue:ordered };
}
function load(sourceId, root = ROOT, now = Date.now()) {
  const config=timingConfig(root,now,sourceId);
  const alternateRows=Object.fromEntries(require('./alternate_purchase_evidence').load(root,now,proactive.lead(config).leadMs)
    .filter(r=>r.request&&r.source===sourceId).map(r=>[r.id,{alternatePurchaseEvidence:true}]));
  const requested=read(root,'work/search-profile-targets.json');
  const formalIds=new Set(read(root,'work/priority-search-profiles.json').focusProfileIds||[]);
  const formalRows={};
  for(const p of requested.profiles||[])if(formalIds.has(p.id))for(const id of p.urlsMatched||[]){
    const evidence=p.qualifiedFacts?.[id]?.medianEvidence,rows=(evidence?.rows||[]).filter(r=>r.fresh&&r.origin);
    const future=now+proactive.lead(config).leadMs;
    const futureOrigins=new Set(rows.filter(r=>Date.parse(r.observedAt)+48*3600000>future).map(r=>r.origin));
    const sourceRows=rows.filter(r=>{try{return new URL(r.url).hostname.replace(/^www\./,'')===({hareruya2:'hareruya2.com',cardrush:'cardrush-pokemon.jp'})[sourceId];}catch{return false;}});
    formalRows[id]={formalCandidate:true,priceRefreshReady:true,medianAtRisk:futureOrigins.size<2&&sourceRows.some(r=>Date.parse(r.observedAt)+48*3600000<=future)};
  }
  const allowed=row=>require('./profile_completion_routes').requestForSource(row,sourceId);
  const profileRows=Object.fromEntries([
    ...(requested.profiles||[]).filter(p=>!p.entryOnly).flatMap(p=>p.urlsMatched||[]),
    ...(requested.freshnessRecovery||[]).filter(allowed).map(r=>r.id),
    ...(requested.readyRoutes?.domesticShops||requested.routes?.domesticShops||[]).filter(allowed).map(r=>r.id)
  ].map(id=>[id,{priceRefreshReady:true,requestedProfile:true}]));
  const deadlines=require('./formal_freshness_queue').forSource(requested,formalIds,sourceId,now);
  for(const [id,row] of Object.entries(deadlines))formalRows[id]={...formalRows[id],...row,priceRefreshReady:true};
  // The owner's own conditions (digest user profiles): cards in their price window whose two-shop
  // median is missing are refreshed in the priority lane after formal deadlines (same time budget).
  const { userIds, nearMissRanks } = userRefresh.read(root);
  const candidateRows={ ...alternateRows,...read(root,'work/candidate-recovery-targets.json').rows, ...(read(root, "work/candidate-availability-history.json").runs?.at(-1)?.rows || read(root, "work/acquisition-audit-baseline.json").availability?.rows || {}), ...read(root, 'work/purchase-price-targets.json').rows,...profileRows,...formalRows };
  for(const id of userIds)candidateRows[id]={...candidateRows[id],priceRefreshReady:true,userProfileCandidate:true};
  const entryPriorities=require('./candidate_entry').priorityIds(requested);
  return plan({ cards: read(root, "data/pokemon-cards.json", []), sourceId,
    fixedIds: require('./fixed_price_cohort').ids(root,sourceId), nearMissRanks,
    catalog: read(root, `work/${sourceId}_catalog.json`, []), candidateRows, entryPriorities,
    focusConfig: read(root, "data/focus-monitor-config.json"), config,
    jobs: read(root, "work/priority-price-checkpoint.json").sources?.[sourceId]?.jobs || {},
    manualWait: read(root, "work/candidate-shop-refresh.json").checkpoints?.[sourceId]?.manualWait || {}, now });
}
function finish(previous = {}, record, at, config = {}) {
  const ok = record.status === "verified";
  const failures = ok ? 0 : Number(previous.failures || 0) + 1;
  return { ...previous, url: record.url, lastAttemptAt: record.startedAt, lastSuccessAt: ok ? at : previous.lastSuccessAt || null,
    failures, status: ok ? "success" : record.status, error: ok ? null : record.error,
    nextRetryAt: ok ? null : new Date(Date.parse(at) + Math.min(48, 2 ** failures) * 3600000).toISOString(),
    nextDueAt: ok ? new Date(Date.parse(at) + (record.refreshHours || (record.important ? config.importantHours || 6 : config.normalHours || 48)) * 3600000).toISOString() : previous.nextDueAt || null };
}
function write(root = ROOT) {
  const now = Date.now();
  const checkpoint = read(root, "work/priority-price-checkpoint.json", { sources: {} });
  const fixedHistory = read(root, "work/priority-freshness-history.json");
  const sources = {};
  for (const id of ["cardrush", "hareruya2"]) {
    const timing=proactive.lead(timingConfig(root,now,id));
    const planned = load(id, root, now), run = read(root, "work/candidate-shop-refresh.json").sources?.[id] || {};
    const blocked = read(root, "work/candidate-shop-refresh.json").checkpoints?.[id]?.sourceBlocked || null;
    const elapsed = Number(run.durationMs || 0) / 1000;
    const rate = elapsed > 0 && run.refreshedCount > 0 ? run.refreshedCount / elapsed : null;
    const priorityVerified = (run.records || []).filter((record) => record.important && record.status === "verified").length;
    const priorityRate = elapsed > 0 && priorityVerified > 0 ? priorityVerified / elapsed : null;
    const normalRate = elapsed > 0 && run.refreshedCount > priorityVerified ? (run.refreshedCount - priorityVerified) / elapsed : null;
    const budgetSeconds = Number(read(root, "data/priority-price-config.json").timeBudgetMs || 240000) / 1000;
    const important = planned.records.filter((r) => r.important);
    const storedJobs = checkpoint.sources?.[id]?.jobs;
    if (storedJobs) for (const record of planned.records) {
      const previous = storedJobs[record.card.id];
      if (!previous || previous.url !== record.url) continue;
      // A configured cadence change must also update the saved deadline, not the confirmed timestamp.
      previous.nextDueAt = record.nextDueAt;
    }
    sources[id] = { total: planned.records.length, priorityCards: important.length,
      fixedPriorityCards: important.filter(r => r.fixedTarget).length,
      allocation: '通常25%・他の優先枠を保持。固定群が次回完了前に期限切れなら8枠中5を重点維持へ配分。全対象・時間枠・アクセス間隔は維持',
      fixedPriorityRetainedOnly: important.filter(r => r.fixedTarget && !r.focus && !r.candidate).length,
      currentMarketTargets: important.filter(r => r.currentMarket).length,
      priceRefreshReady: important.filter(r => r.priceRefreshReady).length,
      overdue: important.filter((r) => r.due && r.nextDueAt).length, proactivePending: important.filter(r => r.proactive && r.eligible).length,
      proactiveWindow: timing, unconfirmed: important.filter((r) => !r.nextDueAt).length, pending: planned.queue.length,
      status: blocked ? "認証・アクセス確認待ち" : "期限付き価格更新", stopReason: blocked || run.stopReason || null,
      refreshed: run.refreshedCount ?? null, changed: run.changedCount ?? null, durationMs: run.durationMs ?? null,
      httpRequests: run.httpRequests ?? null, cacheHits: run.cacheHits ?? 0, cardsPerMinute: rate ? Number((rate * 60).toFixed(2)) : null,
      priorityCardsPerMinute: priorityRate ? Number((priorityRate * 60).toFixed(2)) : null,
      normalCardsPerMinute: normalRate ? Number((normalRate * 60).toFixed(2)) : null,
        estimatedNormalSweepDays: normalRate && !blocked ? Math.ceil((planned.records.length - important.length) / (normalRate * budgetSeconds * (86400000 / timing.intervalMs))) : null,
      normalTargetHours: read(root, "data/priority-price-config.json").normalHours || 48,
      estimatedSweepActiveMinutes: priorityRate && !blocked ? Math.ceil(important.length / priorityRate / 60) : null,
      estimatedExecutionsToClearOverdue: priorityRate && !blocked ? Math.ceil(important.filter((r) => r.due).length / (priorityRate * budgetSeconds)) : null,
        estimatedFullSweepHours: priorityRate && !blocked ? Math.ceil(important.length / (priorityRate * budgetSeconds)) * timing.intervalMs / 3600000 : null,
      lastRunAt: run.startedAt || null, checkpoint: run.nextId || null,
      cards: important.map((r) => ({ id: r.card.id, name: r.card.name, lastConfirmedAt: r.lastSuccessAt, nextDueAt: r.nextDueAt,
        lastAttemptAt: checkpoint.sources?.[id]?.jobs?.[r.card.id]?.lastAttemptAt || null, status: blocked ? "アクセス確認待ち・正常値保持" : r.status, priorityReason: r.reason })) };
    const fixedIds = new Set(require('./fixed_price_cohort').ids(root,id));
    sources[id].fixedCards = planned.records.filter(r => fixedIds.has(r.card.id)).map(r => ({id:r.card.id,
      lastConfirmedAt:r.lastSuccessAt, status:blocked ? "アクセス確認待ち・正常値保持" : r.status}));
    const capacityRun = require('./refresh_capacity.js').measuredDeadlineRun(read(root, 'work/source-update-history.json').sources?.[id] || [], id, now);
    sources[id].capacity = { ...require('./refresh_capacity.js').estimate({importantCount:important.length,
      eligibleCount:planned.queue.filter(r=>r.important).length, manualCount:important.filter(r=>r.status==='手動確認待ち').length,
      retryCount:important.filter(r=>r.status==='再試行待ち').length,blocked:Boolean(blocked),
      verifiedCount:capacityRun?.refreshedCount,durationMs:capacityRun?.durationMs,budgetMs:budgetSeconds*1000,
      intervalMs:timing.intervalMs,targetHours:important.map(r=>r.refreshHours)}),
      measuredAt: capacityRun?.startedAt || null, samples: capacityRun?.capacitySamples || 0,
      measurementBasis: capacityRun?.capacityBasis || '期限付き価格巡回の実測なし・補完バッチで代用しない' };
    sources[id].proactiveVerified = run.proactiveVerified ?? null;
    sources[id].proactiveAttempted = run.proactiveAttempted ?? null;
  }
  const cards = read(root, "data/pokemon-cards.json", []);
  const names = new Map(cards.map((card) => [card.id, card.name]));
  const candidates = { ...read(root,'work/candidate-recovery-targets.json').rows, ...(read(root, "work/candidate-availability-history.json").runs?.at(-1)?.rows || {}), ...read(root,'work/purchase-price-targets.json').rows };
  const focusConfig = read(root, "data/focus-monitor-config.json");
  const favorites = new Set(read(root, "data/priority-price-config.json").favoriteIds || []);
  const isPriority = card => candidates[card.id] || groupFor(card, focusConfig) || favorites.has(card.id);
  const fixedBulkIds = new Set([...(fixedHistory.sources?.toreca?.cohort || []), ...(fixedHistory.sources?.shopBuyback?.cohort || [])]);
  const priorityCards = cards.filter((card) => isPriority(card) || fixedBulkIds.has(card.id));
  const inventory = read(root, "work/toreca-source-inventory.json"), present = new Set((inventory.cards || []).map((card) => card.id));
  const runs = read(root, "work/source-update-runs.json").sources || {};
  const buys = read(root, "data/shop-buyback-summary.json");
  function bulkSource(id, observations) {
    const timing=timingConfig(root,now,id);
    const records = observations.map(({ card, at, detail }) => {
      const time = Date.parse(at), known = Number.isFinite(time) && time <= now;
      const nextDueAt = known ? new Date(time + 6 * 3600000).toISOString() : null;
      return { id: card.id, name: names.get(card.id), lastConfirmedAt: known ? at : null, nextDueAt,
        lastAttemptAt: runs[id]?.lastAttemptAt || null, status: !known ? "カード単位の確認日時なし・取得待ち" : time + 6 * 3600000 <= now ? "期限超過" : proactive.eligibleDeadline(time + 6 * 3600000, true, now, timing) ? "次回完了前に期限切れ・先回り待ち" : "期限内", detail };
    });
    const fixedIds = new Set(require('./fixed_price_cohort').ids(root,id));
    const fixedCards = records.filter(r => fixedIds.has(r.id));
    const currentIds = new Set(cards.filter(isPriority).map(c => c.id));
    const current = records.filter(r => currentIds.has(r.id));
    return { total: cards.length, priorityCards: current.length, overdue: current.filter((r) => r.status === "期限超過").length,
      unconfirmed: current.filter((r) => !r.lastConfirmedAt).length,
      pending: current.filter((r) => r.status !== "期限内").length, status: "正規一括差分・6時間目標", stopReason: runs[id]?.lastError || null,
      refreshed: runs[id]?.acquiredCount ?? null, changed: runs[id]?.updatedCount ?? null, durationMs: runs[id]?.durationMs ?? null,
      httpRequests: null, cacheHits: null, cardsPerMinute: null, estimatedSweepActiveMinutes: null,
      lastRunAt: runs[id]?.startedAt || null, checkpoint: "一括差分・カードID照合", cards: current, fixedCards };
  }
  const inventoryAt = confirmedInventoryAt(inventory, runs.toreca);
  sources.toreca = bulkSource("toreca", priorityCards.map((card) => ({ card,
    at: present.has(card.id) && Number(card.price) > 0 ? confirmedCardPriceAt(card, inventoryAt, now) : null, detail: "個別の実価格確認日時を優先。個別日時のない旧形式だけ取得一覧・件数と成功記録を照合。実成約日時・状態A実売証明ではない" })));
  sources.shopBuyback = bulkSource("shopBuyback", priorityCards.map((card) => {
    const rows = Object.values(buys.cards?.[card.id]?.shops || {}).map(price => confirmedBuybackAt(price, now)).filter(Boolean).sort();
    return { card, at: rows.at(-1) || null, detail: "正常な掲載価格のカード別実取得日時。店舗全体の更新で古い保存価格を最新扱いしない" };
  }));
  const output = { version: 1, generatedAt: new Date(now).toISOString(), runClass: "購入価格高速更新（探索キューとは別）", llmCalls: 0, codexCalls: 0,
    executionContext:{event:process.env.GITHUB_EVENT_NAME || 'manual-local',runId:process.env.GITHUB_RUN_ID || null,
      environment:process.env.GITHUB_ACTIONS==='true'?'GitHub Actions':'PCローカル'},
    targetHours: read(root, "data/priority-price-config.json").importantHours || 6, scheduledHours: 2, sources,
    notes: "一巡見込みは実処理時間の参考値。Actions待機・通信変動を含まない。国内相場・買取表と重要ショップ価格は6時間目標、通常ショップ約6000枚は30日巡回目標。巡回目標とGOに採用する48時間等の価格鮮度は別で、古い値はGOに使わない。認証停止は古い値を保持。お気に入りは同期済みIDのみ。" };
  const history = require('./fixed_freshness.js').observe(read(root, 'work/priority-freshness-history.json'), output);
  fs.writeFileSync(path.join(root, 'work/priority-freshness-history.json'), JSON.stringify(history));
  output.fixedCohortFreshness = {baselineAt:history.baselineAt,method:history.method,
    sources:Object.fromEntries(Object.entries(history.sources).map(([id,r])=>[id,{baseline:r.observations[0],latest:r.observations.at(-1),previous:r.observations.at(-2)||null,intervalMinimum:r.intervalMinima?.at(-1)||null}]))};
  require('./operational_freshness_audit').build(root,output,history,now);
  fs.writeFileSync(path.join(root, "data/priority-price-monitor.json"), JSON.stringify(output));
  fs.writeFileSync(path.join(root, "work/priority-price-checkpoint.json"), JSON.stringify(checkpoint));
  return output;
}
if (require.main === module) { const output = write(); console.log(JSON.stringify({ ...output, sources: Object.fromEntries(Object.entries(output.sources).map(([id, row]) => [id, { ...row, cards: undefined }])) })); }
function confirmedInventoryAt(inventory, run) {
  const at = Date.parse(run?.lastSuccessAt);
  const inventoryAt = Date.parse(inventory?.updatedAt);
  const count = (inventory?.cards || []).length;
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(inventory?.updatedAt || '');
  const successDay = Number.isFinite(at) ? new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Tokyo'}).format(new Date(at)) : null;
  // Inventory dates are JST labels, not UTC midnights. Never invent per-card
  // sales dates: this is only a successful full-list revalidation timestamp.
  const compatibleDate = dayOnly ? inventory.updatedAt <= successDay : Number.isFinite(inventoryAt) && inventoryAt <= at;
  return run?.status === "success" && count > 0 && count === Number(inventory.total)
    && count === Number(run.acquiredCount) && Number.isFinite(at) && compatibleDate
    ? run.lastSuccessAt : null;
}
function confirmedCardPriceAt(card, legacyInventoryAt, now = Date.now()) {
  // An explicit retained/missing date must never inherit the bulk file's date.
  const value = Object.hasOwn(card, 'priceObservedAt') ? card.priceObservedAt : legacyInventoryAt;
  const at = observationTime(value);
  return Number.isFinite(at) && at <= now ? value : null;
}
function confirmedBuybackAt(price, now = Date.now()) {
  const at = Date.parse(price?.observedAt);
  if (!(price?.price > 0) || !price.listingActive || price.quarantined || !Number.isFinite(at) || at > now) return null;
  const day = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Tokyo'}).format(new Date(at));
  return price.priceDate === day ? price.observedAt : null;
}
function timingConfig(root = ROOT, now = Date.now(), sourceId = 'hareruya2') {
  const config = read(root, "data/priority-price-config.json");
  const execution = read(root, "data/priority-price-execution.json");
  const cadence = read(root, "data/refresh-cadence-audit.json");
  const audit=read(root,'data/acquisition-progress-audit.json');
  const sample=audit.updateCapacity?.fixed192?.[sourceId];
  const push=sample?.confirmationToPublicationStep,tail=sample?.publicationStepToVerification7d;
  const recent=now-Date.parse(audit.capacityAt);
  const measured=recent>=0&&recent<48*3600000&&push?.samples>=3?push.p90Ms:null;
  const verificationAllowance=measured!=null&&tail?.samples>=3&&Number.isFinite(tail.p90Ms)?tail.p90Ms:0;
  // The verification timestamp is an upper bound on public availability.
  return {...config, pipelineBudgetMs: Math.max(24 * 60000,(measured??0)+verificationAllowance),
    ...(now-Date.parse(cadence.checkedAt)<48*3600000 && cadence.observedSuccessfulIntervalMs>0 ? {observedSuccessfulIntervalMs:cadence.observedSuccessfulIntervalMs} : {}),
    ...(Number.isFinite(execution.startDelayMs) ? {observedStartDelayMs:Math.max(30*60000,execution.startDelayMs)} : {})};
}
module.exports = { plan, finish, load, write, confirmedInventoryAt, confirmedCardPriceAt, confirmedBuybackAt, timingConfig };
