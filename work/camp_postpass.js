const userRefresh = require('./user_refresh_targets');

function prepare(progress, total, now=Date.now()) {
  const complete=Number(progress.totalSitemaps)>0 && (progress.processedSitemaps||[]).length>=progress.totalSitemaps;
  // Per-URL/page holds must not stop independent maintenance after the first pass.
  // Source-wide authentication/access holds are checked by the caller before this.
  if (!complete) return false;
  progress.firstPassCompletedAt ||= progress.lastRun?.completedAt || new Date(now).toISOString();
  progress.maintenance ||= {sitemapIndex:Math.max(0,total-1),entryIndex:0,cycles:0,refreshed:0,newLinks:0};
  progress.currentSitemapIndex=Math.min(progress.maintenance.sitemapIndex,total-1);
  progress.currentEntryIndex=progress.maintenance.entryIndex;
  return true;
}
function proactiveLead(leadMs=0){
  // Preserve the existing 2h minimum individual recheck interval even when
  // observed creation gaps plus publication time approach the 6h target.
  const value=Number(leadMs);return Number.isFinite(value)?Math.min(4*3600000,Math.max(0,value)):0;
}
function due(entry, important, now=Date.now(),leadMs=0) {
  const at=Date.parse(entry?.observedAt||'');
  return !Number.isFinite(at) || at<=now && now-at>=(important?6:48)*3600000-(important?proactiveLead(leadMs):0);
}
function checkpoint(progress,total) {
  const previous=progress.maintenance;
  if(!previous)return;
  const wrapped=progress.currentSitemapIndex>=total;
  progress.maintenance={...previous,sitemapIndex:wrapped?0:progress.currentSitemapIndex,entryIndex:wrapped?0:progress.currentEntryIndex,
    cycles:previous.cycles+Number(wrapped),checkedAt:new Date().toISOString()};
  if (wrapped) { progress.currentSitemapIndex=0; progress.currentEntryIndex=0; }
}
function completionOrder(rows,criticalIds,completionIds){
  if(!completionIds.length)return rows;
  const critical=new Set(criticalIds),completion=new Set(completionIds),a=rows.filter(r=>critical.has(r.cardId)),b=rows.filter(r=>!critical.has(r.cardId)&&completion.has(r.cardId)),c=rows.filter(r=>!critical.has(r.cardId)&&!completion.has(r.cardId)),out=[];
  // One of four selected priority slots can finish a missing second source.
  // Other priority maintenance and the separate normal exploration half remain.
  while(a.length||b.length||c.length){const lane=out.length%4===3&&b.length?b:a.length?a:b.length?b:c;out.push(lane.shift());}return out;
}
function nearMissOrder(rows, criticalIds, completionIds, options) {
  if (!options.nearMissRanks?.size) return rows;
  const reserved = new Set([...criticalIds, ...completionIds, ...(options.userIds || []), ...(options.fixedIds || [])]);
  return userRefresh.prioritize(rows, options.nearMissRanks, row => row.cardId,
    row => reserved.has(row.cardId) || row.identityHoldReason || row.cardMismatchSuspected || row.referenceOnly);
}
function entryOrder(rows, options) {
  const ids=options.entryPriorities;
  return ids?.size ? rows.sort((a,b)=>Number(ids.has(b.cardId))-Number(ids.has(a.cardId))) : rows;
}
function prioritize(entries,start,catalog,requested,detailLimit,retries={},now=Date.now(),leadMs=0,criticalIds=[],completionIds=[],options={}) {
  const normal=entries.slice(start).map((r,i)=>({...r,normalIndex:start+i}));
  const front=new Set(normal.slice(0,Math.ceil(detailLimit/2)).map(r=>r.url));
  const order=new Map(requested.map((id,i)=>[id,i]));
  const eligible=catalog.filter(r=>Number.isInteger(r.sourceSitemap)&&r.sourceSitemap>0
    &&/^https:\/\/torecacamp-pokemon\.com\/products\/[a-zA-Z0-9_%~-]+$/.test(r.detailUrl||'')&&!r.priceQuarantined
    &&require('./acquisition_retry').eligible(retries[r.detailUrl],now)&&due(r,order.has(r.cardId),now,leadMs)&&!front.has(r.detailUrl));
  const critical=new Set(criticalIds);
  const urgent=eligible.filter(r=>order.has(r.cardId)).sort((a,b)=>Number(critical.has(b.cardId))-Number(critical.has(a.cardId))||(Date.parse(a.observedAt)||0)-(Date.parse(b.observedAt)||0)||order.get(a.cardId)-order.get(b.cardId));
  const routine=eligible.filter(r=>!order.has(r.cardId)).sort((a,b)=>(Date.parse(a.observedAt)||0)-(Date.parse(b.observedAt)||0));
  const budget=Math.min(Math.floor(detailLimit/2),options.priorityBudgetRemaining??Infinity),usualPriority=Math.min(budget,Math.max(1,Math.floor(budget*0.75)));
  // When overdue priority work exceeds its old share, use the selected half
  // for it. The other half remains ordinary sitemap exploration; no extra GETs.
  const priorityBudget=urgent.length>usualPriority?Math.min(budget,urgent.length):usualPriority;
  const ordered=entryOrder(completionOrder(urgent,criticalIds,completionIds),options);
  entryOrder(routine,options);
  const chosen=[...ordered.slice(0,priorityBudget),...routine.slice(0,budget-Math.min(priorityBudget,urgent.length))];
  if(chosen.length<budget)chosen.push(...ordered.slice(priorityBudget,priorityBudget+budget-chosen.length));
  // Order the allocated URLs in place so sitemap deduplication keeps the same work and cursor.
  const selected=entryOrder(nearMissOrder(chosen,criticalIds,completionIds,options),options)
    .map(r=>({url:r.detailUrl,title:r.title,handle:r.detailUrl.split('/').pop(),sourceSitemap:r.sourceSitemap,priorityRefresh:true}));
  const moved=new Set(selected.map(r=>r.url)),remaining=normal.filter(r=>!moved.has(r.url));
  const result=[];let n=0,p=0;
  while(n<remaining.length||p<selected.length){if(n<remaining.length)result.push(remaining[n++]);if(p<selected.length)result.push(selected[p++]);}
  return result;
}
function legacyTargets(catalog,requested,retries={},now=Date.now(),leadMs=0,criticalIds=[],completionIds=[]) {
  const order=new Map(requested.map((id,i)=>[id,i]));
  const critical=new Set(criticalIds);
  return completionOrder(catalog.filter(r=>order.has(r.cardId)&&!Number.isInteger(r.sourceSitemap)&&!r.priceQuarantined
    &&/^https:\/\/torecacamp-pokemon\.com\/products\/[a-zA-Z0-9_%~-]+$/.test(r.detailUrl||'')
    &&due(r,true,now,leadMs)&&require('./acquisition_retry').eligible(retries[r.detailUrl],now))
    .sort((a,b)=>Number(critical.has(b.cardId))-Number(critical.has(a.cardId))||(Date.parse(a.observedAt)||0)-(Date.parse(b.observedAt)||0)||order.get(a.cardId)-order.get(b.cardId)),criticalIds,completionIds);
}
function unreachedTargets(catalog,requested,retries={},now=Date.now(),leadMs=0,criticalIds=[],completionIds=[],deadlines={},pageMisses={},options={}) {
  // All confirmed known URLs, including those with sitemap numbers. Bulk pages
  // update adopted rows first; fresh cards therefore disappear from this lane.
  const wanted=new Set(requested),critical=new Set(criticalIds);
  const rows=catalog.filter(r=>wanted.has(r.cardId)&&!r.priceQuarantined&&!r.identityHoldReason&&!r.cardMismatchSuspected&&!r.referenceOnly
    &&/^https:\/\/torecacamp-pokemon\.com\/products\/[a-zA-Z0-9_%~-]+$/.test(r.detailUrl||'')
    &&due(r,true,now,leadMs)&&require('./acquisition_retry').eligible(retries[r.detailUrl],now));
  const band=r=>now-(Date.parse(r.observedAt)||0)>=48*3600000?3:now-(Date.parse(r.observedAt)||0)>=6*3600000?2:1;
  const {plannedDeadline,formalPriority,pageMissFor}=require('./formal_freshness_queue');
  const lead=proactiveLead(leadMs);
  const rank=r=>Math.min(plannedDeadline(deadlines,r)<=now+lead?plannedDeadline(deadlines,r):Infinity,
    (Date.parse(r.observedAt)||0)+6*3600000);
  const priorities=new Map(rows.map(row=>{
    const priority=formalPriority(deadlines,row,now,lead);
    return [row,{...priority,band:Math.max(priority.band,Number(pageMissFor(deadlines,pageMisses,row)))}];
  }));
  const formal=rows.filter(r=>priorities.get(r).band).sort((a,b)=>priorities.get(b).band-priorities.get(a).band
    ||priorities.get(a).deadlineAt-priorities.get(b).deadlineAt||a.cardId.localeCompare(b.cardId));
  const ordinary=rows.filter(r=>!priorities.get(r).band).sort((a,b)=>Number(plannedDeadline(deadlines,b)<=now+lead)-Number(plannedDeadline(deadlines,a)<=now+lead)
    ||band(b)-band(a)||rank(a)-rank(b)||Number(critical.has(b.cardId))-Number(critical.has(a.cardId))||a.cardId.localeCompare(b.cardId));
  const criticalAndDue=[...criticalIds,...ordinary.filter(r=>plannedDeadline(deadlines,r)<=now+lead&&!deadlines[r.cardId]?.completion).map(r=>r.cardId)];
  const urls=new Set();
  const unique = [...formal,...completionOrder(ordinary,criticalAndDue,completionIds)].filter(r=>{
    if(urls.has(r.detailUrl))return false;
    urls.add(r.detailUrl);return true;
  });
  return entryOrder(nearMissOrder(unique,[...formal.map(r=>r.cardId),...criticalAndDue],completionIds,options),options);
}
function priorityMaintenance(catalog,requested,progress={},run={},now=Date.now(),leadMs=0) {
  const retry=require('./acquisition_retry');
  const failure=retry.classify({error:run.lastError||''});
  if(progress.manualHold||failure.scope==='source'&&failure.manual||!retry.eligible(progress.sourceRetry,now))return {due:false,reason:'取得元の停止・再試行待ちを維持',targets:0};
  const attempted=Date.parse(run.lastAttemptAt||'');
  if(Number.isFinite(attempted)&&now-attempted<2*3600000)return {due:false,reason:'既存取得から2時間未満・重複取得なし',targets:0};
  const wanted=new Set(requested),ids=new Set(catalog.filter(r=>wanted.has(r.cardId)&&!r.priceQuarantined&&due(r,true,now,leadMs)
    &&retry.eligible(progress.retryByUrl?.[r.detailUrl]||progress.knownUrlRetries?.[r.detailUrl],now)).map(r=>r.cardId));
  return {due:ids.size>0,reason:ids.size?'既存の重要商品を通常巡回と共有して再確認':'重要商品の再確認期限内',targets:ids.size};
}
function maintenanceBudget(settings,runtimeMs=90000){
 const interval=Math.max(1,Number(settings.intervalMs)||1100),configured=Math.max(1,Number(settings.batchSize)||1);
 return {batchSize:Math.min(configured,35,Math.max(1,Math.floor(runtimeMs/(interval+1000)))),runtimeMs,intervalMs:interval};
}
module.exports={proactiveLead,maintenanceBudget,prepare,due,checkpoint,prioritize,legacyTargets,unreachedTargets,priorityMaintenance};
