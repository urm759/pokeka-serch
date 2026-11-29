const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {baselinePath}=require('./cycle_baseline_path');
const ROOT=path.join(__dirname,'..');
const hash=text=>crypto.createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
const OBSERVATION_FILE='data/priority-price-monitor.json';
function packObservation(text,recovery=null){
  return {encoding:'gzip-base64',sha256:hash(text),body:require('node:zlib').gzipSync(Buffer.from(text),{level:9}).toString('base64'),
    ...(recovery?{recovery}:{}),meaning:'当該実行時の観測原票。現在の鮮度ではない'};
}
function observationText(receipt,file){
  // Only the time-forward observation can use its exact published historical copy.
  // Acquisition inputs, calculations and all other mandatory hashes stay strict.
  if(file!==OBSERVATION_FILE)return null;
  const row=receipt?.publishedObservations?.[file];
  if(!row||row.encoding!=='gzip-base64'||typeof row.body!=='string'||row.body.length>2*1024*1024)return null;
  try{const text=require('node:zlib').gunzipSync(Buffer.from(row.body,'base64'),{maxOutputLength:4*1024*1024}).toString('utf8');
    return hash(text)===row.sha256&&row.sha256===receipt.hashes?.[file]?text:null;
  }catch{return null;}
}
function verify(run, jobs, receipt, publicTexts, pages) {
  const steps=(jobs.jobs||[]).flatMap(j=>j.steps||[]);
  const stages={acquisition:steps.some(s=>/Refresh due purchase prices|Fill missed price intervals|Run deterministic delta update|Continue bounded source|Continue public PokeDATA/.test(s.name)&&s.conclusion==='success'),
    validation:steps.some(s=>/Verify safety|Validate catchup data|Check publication safety|Verify shared purchase|Regression|regression/.test(s.name)&&s.conclusion==='success'),
    savePublish:steps.some(s=>/Publish validated data|Publish changed health state|Commit safe progress|Commit discovery|Commit changed/.test(s.name)&&s.conclusion==='success')};
  const matched=receipt && String(receipt.runId)===String(run.id);
  const hashes=matched?Object.entries(receipt.hashes).map(([file,expected])=>{
    const currentMatched=typeof publicTexts[file]==='string'&&hash(publicTexts[file])===expected;
    const saved=!currentMatched&&observationText(receipt,file);
    return {file,matched:currentMatched||saved!==null&&saved!==false,currentMatched,
      ...(saved?{evidence:'同じ公開受領証内の当該実行時観測・元ハッシュ完全一致',historicalObservation:true,
        recovery:receipt.publishedObservations[file].recovery||null}:{})};
  }):[];
  const pagesAfter=pages?.conclusion==='success' && Date.parse(pages.created_at)>=Date.parse(run.run_started_at||run.created_at);
  const reportName='Report independent acquisition failures without hiding them';
  const safePartial=receipt?.sourceIsolation && String(receipt.sourceIsolation.runId)===String(run.id)
    && receipt.sourceIsolation.status==='partial-with-failure'
    && steps.filter(s=>s.conclusion==='failure').every(s=>s.name===reportName||s.name==='Report newly detected alerts')
    && steps.some(s=>s.name===reportName&&s.conclusion==='failure');
  const failedJobs=(jobs.jobs||[]).filter(j=>j.conclusion==='failure');
  const isolatedVerifierFailure=failedJobs.length===1&&(failedJobs[0].name==='publication_check'
    &&steps.filter(s=>s.conclusion==='failure').every(s=>s.name==='Verify published acquisition independently without source requests')
    ||failedJobs[0].name==='watch'
    &&steps.filter(s=>s.conclusion==='failure').every(s=>s.name==='Report current publication verification failure separately')
    &&(jobs.jobs||[]).some(j=>j.name==='catchup'&&j.status==='completed'&&j.conclusion==='success'
      &&(j.steps||[]).some(s=>s.conclusion==='success'&&s.name==='Publish changed health state only')));
  // GitHub retains event='schedule'/'workflow_run' when a person reruns a job.
  // Its successful publication is valid, but is not another unattended cycle.
  const rerun=Number(run.run_attempt)>1;
  const scheduled=!rerun&&(run.event==='schedule'||receipt?.pipeline==='catchup'&&run.event==='workflow_run');
  const writers=(jobs.jobs||[]).filter(j=>(j.steps||[]).some(s=>s.conclusion==='success'&&/Publish validated data|Publish changed health state|Commit safe progress|Commit changed/.test(s.name)));
  const observersPendingOnly=run.status==='in_progress'&&writers.length===1
    &&writers[0].status==='completed'&&writers[0].conclusion==='success'
    &&(jobs.jobs||[]).every(j=>writers.includes(j)||['watch','publication_check'].includes(j.name)&&!['failure','cancelled','timed_out','action_required'].includes(j.conclusion));
  const publicationConfirmed=(run.conclusion==='success'||safePartial||isolatedVerifierFailure||observersPendingOnly)&&Object.values(stages).every(Boolean)&&matched&&hashes.length>0&&hashes.every(r=>r.matched)&&pagesAfter;
  const confirmed=scheduled&&publicationConfirmed;
  const publicationStep=steps.filter(s=>s.conclusion==='success'&&/Publish validated data|Publish changed health state|Commit safe progress|Commit discovery|Commit changed/.test(s.name)).at(-1);
  return {runId:run.id,headSha:run.head_sha,event:run.event,runAttempt:run.run_attempt||null,rerun,url:run.html_url,startedAt:run.run_started_at||run.created_at||null,
    publicationStepCompletedAt:publicationStep?.completed_at||null,publicVerifiedAt:publicationConfirmed?new Date().toISOString():null,
    stages,receiptMatches:!!matched,
    hashes,pagesRunId:pages?.id||null,runConclusion:run.conclusion,workflowStillRunning:run.status==='in_progress',publicationWriterCompleted:!!observersPendingOnly,isolatedVerifierFailure:!!isolatedVerifierFailure,publicationConfirmed,confirmed,status:confirmed?'定期処理・保存・公開照合済み（実増分は別表示）':publicationConfirmed?'非定期の保存・公開照合済み（定期実績へ不算入）':'定期公開照合未完了',
    partial:confirmed&&Boolean(safePartial),outcomes:matched?receipt.outcomes:null,checkpoints:matched?receipt.checkpoints:null};
}
function baseline(key,root=ROOT) {
  if(!process.env.GITHUB_RUN_ID)throw new Error('baseline requires a real Actions run ID');
  require('./search_profile_cycle').baseline(key,root);
  const snapshot=require('./audit_completion_outcomes').snapshot(root);
  const monitor=path.join(root,'data/priority-price-monitor.json');
  const fixedCohorts=fs.existsSync(monitor)?JSON.parse(fs.readFileSync(monitor,'utf8')).fixedCohortFreshness:null;
  const file=path.join(root,baselinePath(key,'scheduled'));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  require('./acquisition_retry').atomicWrite(file,{runId:process.env.GITHUB_RUN_ID,snapshot,fixedCohorts},0);
}
function record(key,root=ROOT) {
  if(!process.env.GITHUB_RUN_ID) throw new Error('scheduled receipt requires a real Actions run ID');
  const read=f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8'));
  if (key === 'catchup') {
    const file = path.join(root,'data/price-catchup-status.json');
    const current = fs.existsSync(file) ? read('data/price-catchup-status.json') : null;
    if (!current || String(current.runId) !== String(process.env.GITHUB_RUN_ID) || current.status !== 'acquired-saved') {
      console.log('No new catchup acquisition; previous receipt retained'); return;
    }
  }
  require('./search_profile_cycle').record(key,root);
  const file=path.join(root,'data/scheduled-cycle-receipts.json');
  const previous=fs.existsSync(file)?read('data/scheduled-cycle-receipts.json'):{version:1,pipelines:{}};
  const files=['data/pokemon-cards.json','data/card-catalog-completion.json','data/completion-outcomes.json','data/acquisition-progress-audit.json'];
  const completion=read('data/completion-outcomes.json'),progress=read('data/acquisition-progress-audit.json');
  if(fs.existsSync(path.join(root,'data/priority-price-monitor.json')))files.push('data/priority-price-monitor.json');
  const optional=f=>{try{return read(f);}catch{return null;}};
  if(optional('data/search-profile-cycle-progress.json'))files.push('data/search-profile-cycle-progress.json');
  if(optional('data/priority-search-profile-audit.json'))files.push('data/priority-search-profile-audit.json');
  if(optional('data/mintore-listing-summary.json'))files.push('data/mintore-listing-summary.json');
  for(const file of ['data/supply-demand-validation-summary.json','data/supply-demand-validation-details.json','data/psa-pop-coverage.json','data/psa-pop-recovery-audit.json'])if(optional(file))files.push(file);
  const monitorSources=optional('data/priority-price-monitor.json')?.sources||{};
  const cardObservations=Object.fromEntries(Object.entries(monitorSources).map(([id,source])=>[id,
    [...new Map([...(source.fixedCards||[]),...(source.cards||[])].map(row=>[row.id,{id:row.id,at:row.lastConfirmedAt}])).values()]]));
  const sourceSummaries={};
  const observedIds=new Set(Object.values(cardObservations).flat().map(row=>row.id));
  for (const source of ['cardrush','hareruya2','yuyutei','torecacamp']) {
    const file=`data/${source}-stock-summary.json`, data=optional(file);
    if (!data) continue;
    files.push(file);sourceSummaries[source]=data;
    if (!cardObservations[source]) cardObservations[source]=Object.entries(data.cards||{}).filter(([id])=>observedIds.has(id))
      .map(([id,row])=>({id,at:row.observedAt||row.updatedAt||null}));
  }
  const saved=optional(baselinePath(key,'scheduled'));
  const before=String(saved?.runId)===String(process.env.GITHUB_RUN_ID)?saved:null;
  const windowFrom=before?.snapshot?.at??null;
  const confirmed=require('./confirmation_observations').collect(sourceSummaries,{from:windowFrom,to:new Date().toISOString(),primaryCards:optional('data/pokemon-cards.json')});
  const campFixed=require('./confirmation_observations').attachCampRequests(confirmed.observations.torecacamp||[],
    optional('work/torecacamp_progress.json')?.lastRun,confirmed.scope);
  if(campFixed)confirmed.observations.torecacamp=campFixed.rows;
  for(const [source,rows]of Object.entries(confirmed.observations))cardObservations[source]=require('./confirmation_observations').merge(cardObservations[source]||[],rows);
  const delta=before
    ?require('./audit_completion_outcomes').compare(before.snapshot,require('./audit_completion_outcomes').snapshot(root)):null;
  previous.pipelines[key]={pipeline:key,runId:process.env.GITHUB_RUN_ID,event:process.env.GITHUB_EVENT_NAME||null,
    headSha:process.env.GITHUB_SHA||null,recordedAt:new Date().toISOString(),
    sourceIsolation:key==='daily'?optional('data/daily-source-isolation.json'):(()=>{
      const execution=optional('data/priority-price-execution.json');
      if(!['priority','catchup'].includes(key)||String(execution?.runId)!==String(process.env.GITHUB_RUN_ID))return null;
      const failures=(execution.runs||[]).filter(r=>r.processStatus==='failed');
      return {runId:execution.runId,status:failures.length?'partial-with-failure':'process-success',sources:failures.map(r=>({source:r.script,status:'failed'}))};
    })(),
    cardObservations,observationScope:confirmed.scope,
    ...(campFixed?{campFixed:{planned:campFixed.planned,attempted:campFixed.attempted,reached:campFixed.reached,startedAt:campFixed.startedAt}}:{}),
    publishedObservations:fs.existsSync(path.join(root,OBSERVATION_FILE))
      ?{[OBSERVATION_FILE]:packObservation(fs.readFileSync(path.join(root,OBSERVATION_FILE),'utf8'))}:{},
    hashes:Object.fromEntries(files.map(f=>[f,hash(fs.readFileSync(path.join(root,f),'utf8'))])),
    outcomes:{counts:completion.counts,runDelta:delta,deltaStatus:delta?'同じ実行の取得前スナップショットから比較':'取得前記録不足・増分を推定しない',
      mintoreListings:require('./mintore_listing_observations').publicationSummary(optional('data/mintore-listing-summary.json'),optional('work/mintore-listing-last-receipt.json'),windowFrom,new Date().toISOString()),
      popComparison:(()=>{const c=optional('data/psa-pop-coverage.json');return c?{at:c.at,reasons:c.reasons,periods:c.periods,fresh:c.fresh,stale:c.stale,comparable:c.comparable}:null;})(),
      fixedCohortFreshness:{before:before?.fixedCohorts||null,after:optional('data/priority-price-monitor.json')?.fixedCohortFreshness||null},
      sources:Object.fromEntries(Object.entries(progress.sources||{}).map(([k,v])=>[k,{newLinked:v.newLinked,usableNet:v.usableNet,freshUsableAdded:v.freshUsableAdded,lastSuccessAt:v.lastSuccessAt}]))},
    checkpoints:{safe:optional('work/safe-backfill-progress.json'),pokedata:optional('data/pokedata-manifest.json')?.sets?.map(s=>({name:s.name,count:s.count,status:s.status})),
      profileRecovery:optional('work/search-profile-targets.json')?.repairRequests||[],
      priority:optional('data/priority-price-execution.json')?.runs?.map(r=>({script:r.script,status:r.status,attempted:r.attempted,changed:r.changed}))},
    llmCalls:0,codexCalls:0};
  fs.writeFileSync(file,JSON.stringify(previous));
  console.log(JSON.stringify({recorded:key,runId:process.env.GITHUB_RUN_ID,counts:completion.counts}));
}
if(require.main===module){const key=process.argv[2]||'unknown';if(!/^[a-z]+$/.test(key))throw new Error('invalid pipeline');if(process.argv.includes('--baseline'))baseline(key);else record(key);}
module.exports={hash,verify,record,baseline,packObservation,observationText,OBSERVATION_FILE};
