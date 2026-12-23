const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const ROOT=path.join(__dirname,'..');
const METADATA_TIMEOUT_MS=60000, ARCHIVE_TIMEOUT_MS=240000;
function ensureTrustedBase(root,sha,execute=cp.spawnSync){
  if(!/^[a-f0-9]{40}$/.test(sha||''))throw Error('Exact trusted source commit required');
  const check=()=>execute('git',['cat-file','-e',sha+'^{commit}'],{cwd:root,encoding:'utf8'});
  const has=r=>r.status===0&&!r.error;
  if(has(check()))return {fetched:false};
  const fetchResult=execute('git',['fetch','--no-tags','--depth=1','origin',sha],{cwd:root,encoding:'utf8',timeout:60000});
  const command=has(fetchResult)?'cat-file':'fetch';
  const result=command==='cat-file'?check():fetchResult;
  if(!has(result)){
    const stderr=String(result.stderr||'').trim()
      .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[redacted]@').slice(-1500);
    const git={command,status:result.status,signal:result.signal||null,errorCode:result.error?.code||null,stderr};
    throw Object.assign(Error('Trusted source base unavailable; saved archive retained'),
      {code:'TRUSTED_SOURCE_BASE_UNAVAILABLE',git});
  }
  return {fetched:true};
}
function trusted(run,repository='urm759/pokeka-serch'){
  return run?.name==='Priority Purchase Price Refresh' && run.event==='schedule' && run.conclusion==='failure'
    && run.head_branch==='main' && run.repository?.full_name===repository && run.head_repository?.full_name===repository;
}
function trustedMonitor(run,repository='urm759/pokeka-serch'){
  return trusted({...run,name:'Priority Purchase Price Refresh'},repository)
    &&run?.name==='Data Update Health Watchdog';
}
// Recovery eligibility is separate from natural-schedule success accounting.
// Default-main followups/owner dispatches additionally require job-stage proof.
function monitorCheckpointOrigin(run,repository='urm759/pokeka-serch'){
 return ['schedule','workflow_run','workflow_dispatch'].includes(run?.event)&&['failure','cancelled','timed_out'].includes(run?.conclusion)
  &&run.path==='.github/workflows/watch-data-health.yml'
  &&(run.event!=='workflow_dispatch'||run.actor?.login===repository.split('/')[0])
  &&trusted({...run,name:'Priority Purchase Price Refresh',event:'schedule',conclusion:'failure'},repository)
  &&run.name==='Data Update Health Watchdog';
}
function missingMonitorCheckpointEvidence(jobs){
 const selected=(jobs.jobs||[]).filter(j=>j.name==='catchup');
 if(selected.length!==1)return ['exactly one catchup job required'];
 const job=selected[0],steps=job.steps||[];
 const missing=[];
 if(job.status!=='completed'||!['failure','cancelled','timed_out'].includes(job.conclusion))missing.push('completed unsuccessful catchup job required');
 for(const [name,conclusion] of [
  ['Fill missed price intervals with shared cooldown and access budgets','success'],
  ['Validate catchup data without changing purchase criteria','success'],
  ['Publish changed health state only','failure']
 ])if(!steps.some(s=>s.name===name&&s.conclusion===conclusion))missing.push(name+' must conclude '+conclusion);
 return missing;
}
function trustedMonitorCheckpoint(run,jobs){
 return monitorCheckpointOrigin(run)&&missingMonitorCheckpointEvidence(jobs).length===0;
}
function monitorFailedBeforeAcquisition(run,jobs){
 if(!trustedMonitor(run)&&!monitorCheckpointOrigin(run))return false;
 const selected=(jobs.jobs||[]).filter(j=>j.name==='catchup');if(selected.length!==1)return false;
 const job=selected[0],steps=job.steps||[],failed=steps.filter(s=>s.conclusion==='failure');
 const preflight=new Set(['Check alert deduplication and safe backoff rules','Recover trusted failed price inputs without reacquisition',
  'Recover missed trusted Daily publication before optional acquisition','Check saved publication before optional acquisition','Plan saved publication before optional acquisition']);
 return job.status==='completed'&&job.conclusion==='failure'&&failed.length>0&&failed.every(s=>preflight.has(s.name))
  &&['Fill missed price intervals with shared cooldown and access budgets','Validate catchup data without changing purchase criteria','Publish changed health state only']
    .every(name=>steps.filter(s=>s.name===name).length===1&&steps.find(s=>s.name===name).conclusion==='skipped');
}
function trustedSafe(run,repository='urm759/pokeka-serch'){
  return trusted({...run,name:'Priority Purchase Price Refresh'},repository)&&run?.name==='Safe Checkpoint Backfill';
}
function trustedDaily(run,repository='urm759/pokeka-serch'){
  return trusted({...run,name:'Priority Purchase Price Refresh'},repository)&&run?.name==='Daily Fast Update';
}
function latestDaily(runs,options={}){
  const eligible=runs.filter(r=>trustedDaily(r));
  const selected=latestMonitor(eligible.map(r=>({...r,name:'Data Update Health Watchdog'})),options);
  return selected?eligible.find(r=>r.id===selected.id):null;
}
function latestMonitor(runs,{currentRunId,now=Date.now(),alreadyApplied=()=>false,lastAcquisitionAt=null,isTrusted=trustedMonitor}={}){
  const completed=Date.parse(lastAcquisitionAt)||0;
  return runs.filter(r=>isTrusted(r)&&String(r.id)!==String(currentRunId)
    &&Number.isFinite(Date.parse(r.updated_at))&&Date.parse(r.updated_at)<=now
    &&now-Date.parse(r.updated_at)<7*86400000&&Date.parse(r.updated_at)>completed&&!alreadyApplied(r.id,r))
    .sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at))[0]||null;
}
function inspectedForRun(root,run){
  try{const r=JSON.parse(fs.readFileSync(path.join(root,'work/recovery-inspected-'+run.id+'.json')));
    if(r.status==='source-merge-review-required'&&r.recoveryBasePolicyVersion!==2)return false;
    return Number(r.runAttempt)===Number(run.run_attempt)&&r.headSha===run.head_sha;}catch{return false;}
}
function activeSourceHolds(root=ROOT){
  const work=path.join(root,'work');if(!fs.existsSync(work))return [];
  return fs.readdirSync(work).filter(f=>/^recovery-inspected-\d+\.json$/.test(f)).flatMap(f=>{
    const r=JSON.parse(fs.readFileSync(path.join(work,f)));
    return r.status==='source-merge-review-required'&&!fs.existsSync(path.join(work,'recovery-applied-'+r.runId+'.json'))?[r]:[];
  });
}
// A hold older than this cannot be merged any more: later acquisitions replaced every price in it and the
// saved originals are close to their 30-day limit. The record stays; it only stops asking for attention.
const HOLD_ALERT_MS=14*86400000;
function alertingSourceHolds(root=ROOT,now=Date.now()){
  return activeSourceHolds(root).filter(r=>!(now-Date.parse(r.checkedAt)>=HOLD_ALERT_MS));
}
function recoveryArchiveName(runId,artifactId){
  if(!/^\d+$/.test(String(runId))||!/^\d+$/.test(String(artifactId)))throw Error('Exact recovery run/artifact identity required');
  return 'work/recovery-'+runId+'-'+artifactId+'.zip';
}
function retainSourceHold(root,run,artifact,error){
  if(error.code!=='SOURCE_RECOVERY_MERGE_REQUIRED')throw error;
  const result={status:'source-merge-review-required',runId:String(run.id),runAttempt:run.run_attempt,headSha:run.head_sha,checkedAt:new Date().toISOString(),
    artifactId:artifact.id,artifactDigest:artifact.digest,archive:recoveryArchiveName(run.id,artifact.id),files:error.files,reason:error.message,
    recoveryApplied:false,normalUpdatesMayContinue:true,sourceRequests:0,originalRetained:true,recoveryBasePolicyVersion:2,
    acquisitionCheckoutCommit:run.acquisitionCheckoutCommit||null};
  fs.writeFileSync(path.join(root,'work/recovery-inspected-'+run.id+'.json'),JSON.stringify(result));
  console.warn('::warning::取得済み原票は同時更新の照合保留。元archiveと失敗記録を保持し、正常な価格更新は継続: '+run.id);
  return result;
}
function lastSuccessfulAcquisition(root){
  let prior={},runs={};
  try{prior=JSON.parse(fs.readFileSync(path.join(root,'data/priority-price-execution.json')));}catch{}
  try{runs=JSON.parse(fs.readFileSync(path.join(root,'work/source-update-runs.json'))).sources||{};}catch{}
  // Daily recovery restores genuine source success times, not necessarily the
  // Priority gate. Never restore an older monitor over these recovered inputs.
  const times=[prior.startedAt,...['toreca','hareruya2','torecacamp','shopBuyback'].map(id=>runs[id]?.lastSuccessAt)].map(Date.parse).filter(Number.isFinite);
  return times.length?new Date(Math.max(...times)).toISOString():null;
}
function monitorPublicationCompleted(jobs){
  const selected=(jobs.jobs||[]).filter(j=>j.name==='catchup');
  if(selected.length!==1||selected[0].status!=='completed')return false;
  return ['Fill missed price intervals with shared cooldown and access budgets','Validate catchup data without changing purchase criteria','Publish changed health state only']
    .every(name=>{const steps=(selected[0].steps||[]).filter(s=>s.name===name);return steps.length===1&&steps[0].conclusion==='success';});
}
function monitorRecoveryNeeded(jobs){
  if(monitorPublicationCompleted(jobs))return false;
  const rows=jobs.jobs||[],selected=rows.filter(j=>j.name==='catchup'),catchup=selected[0],failed=rows.filter(j=>['failure','cancelled','timed_out'].includes(j.conclusion));
  if(selected.length!==1)return true;
  return !(catchup?.status==='completed'&&catchup.conclusion==='success'&&failed.length>0
    &&failed.every(j=>['publication_check','watch'].includes(j.name)));
}
function selectRecoveryArtifacts(artifacts,run,{safe=false,daily=false,monitor=false}={}){
  const suffix=run.id+'-'+run.run_attempt;
  // Prefer the existing valid source snapshot captured before publication. The
  // failure dump also contains a Git bundle and potentially conflicted JSON.
  // ZIP/hash/schema limits remain strict; do not enlarge them for unused data.
  const names=daily?['daily-prevalidation-'+suffix,'daily-recovery-'+suffix]
    :monitor?['monitor-prevalidation-'+suffix,'monitor-recovery-'+suffix]
    :safe?['safe-camp-checkpoint-'+suffix]:['priority-prepublication-'+suffix,'priority-price-recovery-'+suffix];
  for(const name of names){const rows=artifacts.filter(a=>!a.expired&&a.name===name);if(rows.length){if(rows.length!==1)throw Error('One exact failure checkpoint is required');return rows;}}
  return [];
}
function priorityCheckpointJob(jobs){
  const refresh=jobs.filter(j=>j.name==='refresh'&&j.status==='completed');
  if(refresh.length!==1)throw Error('Exact completed Priority refresh job required');
  const steps=refresh[0].steps||[], conclusion=name=>{
    const matches=steps.filter(s=>s.name===name);
    return matches.length===1?matches[0].conclusion:null;
  };
  if(!['Refresh due purchase prices without new-set exploration or LLM','Verify safety and incremental acquisition',
    'Retain validated Priority checkpoint independently of publication'].every(name=>conclusion(name)==='success')){
    throw Error('Completed Priority acquisition, validation and checkpoint upload required');
  }
  const publication=conclusion('Publish validated data with conflict protection');
  if(!['success','failure','cancelled','timed_out','skipped'].includes(publication))throw Error('Exact Priority publication step required');
  return {job:refresh[0],published:publication==='success'};
}
async function main({root=ROOT,env=process.env,args=process.argv,request=fetch,execute=cp.spawnSync}={}){
  let id=env.FAILED_PRICE_RUN_ID;const token=env.GITHUB_TOKEN,monitor=args.includes('--latest-monitor'),dailyScan=args.includes('--latest-daily');
  if((!monitor&&!dailyScan&&!/^\d+$/.test(id||''))||!token||monitor&&dailyScan)throw Error('Trusted failed run ID and existing Actions read token required');
  const base='https://api.github.com/repos/urm759/pokeka-serch/actions',headers={Authorization:'Bearer '+token,'User-Agent':'pokeka-checkpoint-recovery'};
  const get=async (url,timeoutMs=METADATA_TIMEOUT_MS)=>{const r=await request(url,{headers,signal:AbortSignal.timeout(timeoutMs)});if(!r.ok)throw Error('Recovery HTTP '+r.status);return r;};
  if(monitor||dailyScan){
    const runs=(await(await get(base+'/workflows/'+(dailyScan?'daily-fast-update.yml':'watch-data-health.yml')+'/runs?'+(dailyScan?'event=schedule&':'')+'per_page=10')).json()).workflow_runs||[];
    const candidate=(dailyScan?latestDaily:latestMonitor)(runs,{currentRunId:env.GITHUB_RUN_ID,lastAcquisitionAt:dailyScan?null:lastSuccessfulAcquisition(root),
      ...(!dailyScan?{isTrusted:r=>trustedMonitor(r)||monitorCheckpointOrigin(r)}:{}),
      alreadyApplied:(runId,run)=>fs.existsSync(path.join(root,'work/recovery-applied-'+runId+'.json'))||inspectedForRun(root,run)});
    if(!candidate)return {status:dailyScan?'no-unpublished-daily-checkpoint':'no-unpublished-monitor-checkpoint',sourceRequests:0};id=String(candidate.id);
  }
  if(fs.existsSync(path.join(root,'work/recovery-applied-'+id+'.json')))return {status:'already-restored',runId:id,sourceRequests:0};
  const run=await(await get(base+'/runs/'+id)).json(),safe=!monitor&&!dailyScan&&trustedSafe(run),daily=!monitor&&trustedDaily(run);if(!(monitor?trustedMonitor(run)||monitorCheckpointOrigin(run):dailyScan?daily:trusted(run)||safe||daily))throw Error('Untrusted recovery event');
  let monitorJobs;
  if(monitor){
    const jobs=await(await get(base+'/runs/'+id+'/attempts/'+run.run_attempt+'/jobs')).json();
    monitorJobs=jobs.jobs;
    if(!monitorRecoveryNeeded(jobs)){
      const result={status:monitorPublicationCompleted(jobs)?'publication-completed-separate-failure-no-price-recovery':'observer-only-failure-no-price-recovery',runId:id,runAttempt:run.run_attempt,headSha:run.head_sha,checkedAt:new Date().toISOString(),sourceRequests:0,
        originalConclusion:run.conclusion,originalFailureRetained:true,publicationStepSucceeded:monitorPublicationCompleted(jobs),
        failedJobs:jobs.jobs.filter(j=>['failure','cancelled','timed_out'].includes(j.conclusion)).map(j=>j.name),
        nonSuccessStages:jobs.jobs.flatMap(j=>(j.steps||[]).filter(s=>['failure','cancelled','timed_out'].includes(s.conclusion)).map(s=>({job:j.name,step:s.name,conclusion:s.conclusion}))),
        reason:'保存公開の完了証拠を保持。終了後の取消・取得元警告・監視/照合の原失敗とartifactは残し、未公開原票として同じ回収を反復しない。新規取得や自然周期成功には加算しない'};
      fs.writeFileSync(path.join(root,'work/recovery-inspected-'+id+'.json'),JSON.stringify(result));return result;
    }
    if(monitorFailedBeforeAcquisition(run,jobs)){
      const result={status:'monitor-failed-before-acquisition',runId:run.id,runAttempt:run.run_attempt,headSha:run.head_sha,checkedAt:new Date().toISOString(),
        sourceRequests:0,sourceAcquisition:false,originalConclusion:run.conclusion,originalFailureRetained:true,
        failedStages:(jobs.jobs||[]).filter(j=>j.name==='catchup').flatMap(j=>(j.steps||[]).filter(s=>s.conclusion==='failure').map(s=>s.name)),
        reason:'取得前の失敗を保持。この実行には取得/検証/公開済み原票がないため、同じ回収要求を反復せず通常更新を継続。成功・原票回収には加算しない'};
      fs.writeFileSync(path.join(root,'work/recovery-inspected-'+id+'.json'),JSON.stringify(result));return result;
    }
    if(!trustedMonitor(run)&&!trustedMonitorCheckpoint(run,jobs)){
      const result={status:'monitor-checkpoint-evidence-incomplete',runId:id,runAttempt:run.run_attempt,headSha:run.head_sha,
        checkedAt:new Date().toISOString(),originalConclusion:run.conclusion,originalFailureRetained:true,
        reason:'Followup recovery requires completed acquisition/validation and failed publication evidence',
        missingEvidence:missingMonitorCheckpointEvidence(jobs),recoveryApplied:false,normalUpdatesMayContinue:true,sourceRequests:0};
      fs.writeFileSync(path.join(root,'work/recovery-inspected-'+id+'.json'),JSON.stringify(result));
      return result;
    }
  }
  const artifacts=selectRecoveryArtifacts((await(await get(base+'/runs/'+id+'/artifacts')).json()).artifacts,run,{safe,daily,monitor});
  if(daily&&artifacts.length===0){
    const result={status:'daily-source-checkpoint-unavailable',runId:id,runAttempt:run.run_attempt,headSha:run.head_sha,checkedAt:new Date().toISOString(),sourceRequests:0,
      reason:'Daily失敗は保持。回収可能な原票artifactなし。正常な他取得元の更新は継続'};
    fs.writeFileSync(path.join(root,'work/recovery-inspected-'+id+'.json'),JSON.stringify(result));return result;
  }
  if(safe&&artifacts.length===0)return {status:'legacy-safe-compact-checkpoint-unavailable',runId:id,sourceRequests:0,reason:'既存の全量artifactは保持。正常取得の先送りや同じ取得元への再要求はしない'};
  if(artifacts.length!==1)throw Error('One exact failure checkpoint is required');
  const artifact=artifacts[0],expected=artifact.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
  let priorityJob=null;
  if(artifact.name==='priority-prepublication-'+run.id+'-'+run.run_attempt){
    const jobs=(await(await get(base+'/runs/'+id+'/jobs')).json()).jobs||[];
    const checkpoint=priorityCheckpointJob(jobs);
    if(checkpoint.published)throw Error('Priority publication succeeded; the later failure is not an unpublished checkpoint');
    priorityJob=checkpoint.job;
  }
  if(!expected||artifact.size_in_bytes>(safe?32e6:256e6))throw Error('Artifact digest/size proof missing');
  const file=path.join(root,recoveryArchiveName(id,artifact.id)),partial=file+'.download-'+Date.now();
  if(!fs.existsSync(file)){
    const response=await get(artifact.archive_download_url,ARCHIVE_TIMEOUT_MS),stream=fs.openSync(partial,'wx');let bytes=0;
    try{for await(const chunk of response.body){bytes+=chunk.length;if(bytes>256e6)throw Error('Artifact size budget');fs.writeSync(stream,chunk);}}finally{fs.closeSync(stream);}
    if(crypto.createHash('sha256').update(fs.readFileSync(partial)).digest('hex')!==expected)throw Error('Artifact digest mismatch; saved bytes retained');
    fs.renameSync(partial,file);
  }
  if(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==expected)throw Error('Saved artifact digest mismatch');
  let acquisitionBase=run.head_sha,checkoutProof=null;
  if(!safe){
    const proofFile=path.join(root,'work/recovery-checkout-proof-'+id+'.json');
    try{const saved=JSON.parse(fs.readFileSync(proofFile));if(saved.triggerCommit===run.head_sha&&Number(saved.runAttempt)===Number(run.run_attempt))checkoutProof=saved;}catch{}
    if(!checkoutProof){
      const jobs=priorityJob?[priorityJob]:monitorJobs||((await(await get(base+'/runs/'+id+'/jobs')).json()).jobs||[]);
      const expected=run.name==='Data Update Health Watchdog'?'catchup':run.name==='Daily Fast Update'?'update':'refresh';
      const job=jobs.find(j=>j.name===expected&&j.status==='completed');
      if(!job)throw Error('Completed acquisition job required for actual checkout proof');
      const response=await get(base+'/jobs/'+job.id+'/logs'),text=await response.text();
      if(Buffer.byteLength(text)>10e6)throw Error('Checkout log size budget');
      checkoutProof=require('./recovery_checkout_proof').parse(run,job,text);
      fs.writeFileSync(proofFile,JSON.stringify(checkoutProof));
    }
    acquisitionBase=checkoutProof.checkoutCommit;
    try{ensureTrustedBase(root,acquisitionBase,execute);}
    catch(error){
      if(!dailyScan||error.code!=='TRUSTED_SOURCE_BASE_UNAVAILABLE')throw error;
      const result={status:'daily-trusted-source-base-unavailable',runId:id,runAttempt:run.run_attempt,headSha:run.head_sha,
        checkedAt:new Date().toISOString(),artifactId:artifact.id,
        requiredSha:acquisitionBase,git:error.git,reason:error.message,archive:recoveryArchiveName(id,artifact.id),
        originalRetained:true,recoveryApplied:false,normalUpdatesMayContinue:true,sourceRequests:0};
      const {stderr,...git}=result.git;
      require('./acquisition_retry').atomicWrite(path.join(root,'work/recovery-inspected-'+id+'.json'),{...result,git},0);
      return result;
    }
  }
  try{
    const result=safe?require('./safe_camp_checkpoint').restore(file,id,root):require('./restore_price_artifact').restore(file,id,acquisitionBase,root);
    if(!safe){result.triggerCommit=run.head_sha;result.acquisitionCheckoutCommit=acquisitionBase;result.checkoutProof=checkoutProof;
      fs.writeFileSync(path.join(root,'work/recovery-applied-'+id+'.json'),JSON.stringify(result));}
    return result;
  }catch(error){
    // 12-17: a checkpoint the safe ZIP reader refuses can never be restored. Record it once (nothing applied,
    // archive and original failure kept) so later scans do not stop on it. 12-23: the same for Priority and
    // monitor runs; their full failure dump now unpacks to 1.5 GB, above the reader's 1 GB safety limit.
    if(!safe&&UNREADABLE_ARCHIVE.test(error.message)){
      const result={status:dailyScan?'daily-source-checkpoint-unreadable':'source-checkpoint-unreadable',runId:id,runAttempt:run.run_attempt,headSha:run.head_sha,
        checkedAt:new Date().toISOString(),artifactId:artifact.id,artifactBytes:artifact.size_in_bytes,reason:error.message,
        archive:recoveryArchiveName(id,artifact.id),originalRetained:true,recoveryApplied:false,normalUpdatesMayContinue:true,sourceRequests:0};
      require('./acquisition_retry').atomicWrite(path.join(root,'work/recovery-inspected-'+id+'.json'),result,0);
      console.warn('::warning::'+run.name+' の未公開原票 '+id+' は安全な読み取りの範囲外（'+error.message+'）。戻さずに記録し、定時の補完を続けます。');
      return result;
    }
    return retainSourceHold(root,{...run,acquisitionCheckoutCommit:acquisitionBase},artifact,error);
  }
}
const UNREADABLE_ARCHIVE=/^(Unsafe\/unsupported ZIP entry|ZIP64\/count unsupported|ZIP end\/disk unsupported|ZIP central header invalid)$/;
if(require.main===module){
  if(process.argv.includes('--hold-status')){
    const rows=activeSourceHolds();if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'pending='+Boolean(rows.length)+'\n');
    if(rows.length)console.warn('::warning::原票照合保留 '+rows.length+'実行。回収完了・新規分析可能には数えません。');
    console.log(JSON.stringify({pending:Boolean(rows.length),runIds:rows.map(r=>r.runId),recoveryApplied:false}));
  }else main().then(r=>{
    if(['daily-trusted-source-base-unavailable','daily-source-checkpoint-unreadable'].includes(r.status)&&process.env.GITHUB_OUTPUT){
      fs.appendFileSync(process.env.GITHUB_OUTPUT,'inspection_run_id='+r.runId+'\n');
    }
    console.log(JSON.stringify(r));
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={main,trusted,trustedMonitor,trustedSafe,trustedDaily,latestDaily,latestMonitor,monitorRecoveryNeeded,monitorPublicationCompleted,selectRecoveryArtifacts,priorityCheckpointJob,recoveryArchiveName,inspectedForRun,lastSuccessfulAcquisition,ensureTrustedBase,activeSourceHolds,alertingSourceHolds,retainSourceHold,METADATA_TIMEOUT_MS,ARCHIVE_TIMEOUT_MS,monitorCheckpointOrigin,trustedMonitorCheckpoint,monitorFailedBeforeAcquisition};
