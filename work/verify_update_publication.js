const fs=require('node:fs'),path=require('node:path');
const evidence=require('./scheduled_cycle_evidence');
const {kindOfRun,listPublishedRuns,missing}=require('./pages_release_runs');
const REPO='urm759/pokeka-serch',API='https://api.github.com/repos/'+REPO,PUBLIC='https://urm759.github.io/pokeka-serch/';
const receiptFile='data/scheduled-cycle-receipts.json',manifestFile='data/ui/manifest.json';
const marketSourceFile='data/market-source-freshness.json';
const rawBase=sha=>'https://raw.githubusercontent.com/'+REPO+'/'+sha+'/';
const publicUrl=(file,at)=>PUBLIC+file+'?verify='+at;
async function readSlimRelease(page, readText, at = Date.now()){
  const release=JSON.parse(await readText(publicUrl('pages-release.json',at)));
  if(release.commit!==page.head_sha||!Array.isArray(release.files)||!release.files.includes(manifestFile)
    ||!release.files.includes('data/pokemon-cards.json'))throw Error('Pages artifact is not yet serving the successful commit');
  const files=new Set(release.files),gitUrl=file=>rawBase(page.head_sha)+file;
  if(files.has('market-source-freshness.mjs')&&!files.has(marketSourceFile))throw Error('Pages artifact is missing '+marketSourceFile);
  const [servedManifest,savedManifest]=await Promise.all([readText(publicUrl(manifestFile,at)),readText(gitUrl(manifestFile))]);
  if(evidence.hash(servedManifest)!==evidence.hash(savedManifest))throw Error('Pages UI manifest differs from the deployed Git commit');
  return { files, gitUrl, url: file=>files.has(file)?publicUrl(file,at):gitUrl(file) };
}
const publicationStart=(run,jobs)=>{
  const publication=(jobs.jobs||[]).flatMap(j=>j.steps||[]).filter(s=>s.conclusion==='success'&&/Publish validated data|Publish changed health state|Commit safe progress|Commit changed/.test(s.name)).at(-1);
  return Date.parse(publication?.completed_at||run.run_started_at||run.created_at)-5000;
};
async function historicalPublication({run,jobs,receipt,pages,current,getText}){
  const from=publicationStart(run,jobs);
  const candidates=pages.filter(p=>kindOfRun(p,REPO)&&p.conclusion==='success'&&Date.parse(p.created_at)>=from&&Date.parse(p.created_at)<=from+30*60000).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)).slice(0,4);
  for(const page of candidates){
    const base=rawBase(page.head_sha);
    let saved;try{saved=JSON.parse(await getText(base+receiptFile));}catch(e){if(!missing(e))throw e;continue;}
    const frozen=saved.pipelines?.[receipt.pipeline];
    if(String(frozen?.runId)!==String(receipt.runId)||Object.keys(frozen?.hashes||{}).length!==Object.keys(receipt.hashes||{}).length||!Object.entries(receipt.hashes||{}).every(([f,h])=>frozen.hashes[f]===h))continue;
    const texts={};for(const file of Object.keys(receipt.hashes||{}))texts[file]=evidence.observationText(frozen,file)||await getText(base+file);
    const result=evidence.verify(run,jobs,receipt,texts,page);
    if(result.publicationConfirmed)return {...result,receiptHashes:receipt.hashes,historicalPublication:true,publishedCommit:page.head_sha,currentPublicMatches:false,
      hashes:result.hashes.map(h=>({...h,historicalMatched:h.matched,currentMatched:current.hashes.find(c=>c.file===h.file)?.currentMatched===true})),
      note:'当該実行のPages配信成功コミットと原受領証・全採用hashを照合。後続の正常更新とは別の過去公開実績。現在の鮮度・価格一致を意味しない'};
  }
  return current;
}
function preserve(cycles,key,result){
  cycles.pipelines||={};cycles.history||={};
  const previous=(result.confirmed?cycles.pipelines:cycles.nonScheduledChecks)?.[key];
  // Rechecking the same published receipt must not move the first successful
  // verification time forward and inflate acquisition-to-publication latency.
  if(previous?.publicationConfirmed&&result.publicationConfirmed&&String(previous.runId)===String(result.runId)
    &&previous.runAttempt===result.runAttempt&&Object.keys(previous.receiptHashes||{}).length>0
    &&JSON.stringify(Object.entries(previous.receiptHashes).sort())===JSON.stringify(Object.entries(result.receiptHashes||{}).sort())
    &&Number.isFinite(Date.parse(previous.publicVerifiedAt))&&Date.parse(previous.publicVerifiedAt)<=Date.parse(result.publicVerifiedAt))
    result={...result,lastPublicVerifiedAt:result.publicVerifiedAt,publicVerifiedAt:previous.publicVerifiedAt};
  if(result.publicationConfirmed&&!result.confirmed){cycles.nonScheduledChecks||={};cycles.nonScheduledChecks[key]=result;return cycles;}
  const prior=cycles.pipelines[key];
  if(prior?.confirmed&&(!result.confirmed||String(prior.runId)!==String(result.runId))){
    const rows=cycles.history[key]||[];
    cycles.history[key]=[...rows.filter(r=>String(r.runId)!==String(prior.runId)),prior].slice(-30);
  }
  // A later observer-only run has no new receipt. Do not erase acquired evidence.
  if(prior?.confirmed&&!result.confirmed&&(!result.receiptMatches||String(prior.runId)===String(result.runId))){cycles.lastChecks||={};cycles.lastChecks[key]=result;return cycles;}
  cycles.pipelines[key]=result;return cycles;
}
async function inspect({getJson,getText,at=Date.now(),targetRunId=null,onVerifiedReceipt=null}){
  const textCache=new Map(),readText=url=>{if(!textCache.has(url))textCache.set(url,getText(url));return textCache.get(url);};
  const deployments=options=>listPublishedRuns({getJson,api:API,repo:REPO,...options});
  const history=since=>deployments({since,until:since+30*60000,limit:4,oldestFirst:true});
  const [latest]=await deployments();
  let slim=null, receipts;
  if(latest?.pagesKind==='workflow'){
    slim=await readSlimRelease(latest,readText,at);
    receipts=JSON.parse(await readText(slim.gitUrl(receiptFile)));
  }else{
    receipts=await getJson(publicUrl(receiptFile,at));
  }
  // A later writer may replace a pipeline receipt before Pages is observed.
  // Recover the target's ORIGINAL receipt from a successful immutable Pages
  // commit, then apply the same run, job, acquisition and full-hash checks.
  // Neither a skipped acquisition nor a missing receipt becomes success.
  if(targetRunId&&!Object.values(receipts.pipelines||{}).some(r=>String(r.runId)===String(targetRunId))) {
    const run=await getJson(API+'/actions/runs/'+targetRunId);
    if(run.head_branch!=='main'||run.head_repository?.full_name!=='urm759/pokeka-serch')throw Error('Untrusted publication receipt origin');
    const start=Date.parse(run.run_started_at||run.created_at);
    const pages=await history(start);
    for(const page of pages) {
      let saved;try{saved=JSON.parse(await readText(rawBase(page.head_sha)+receiptFile));}
      catch(e){if(!missing(e))throw e;continue;}
      const matching=Object.fromEntries(Object.entries(saved.pipelines||{}).filter(([,r])=>String(r.runId)===String(targetRunId)));
      if(Object.keys(matching).length){receipts={pipelines:matching};break;}
    }
  }
  const cycles={version:1,checkedAt:new Date(at).toISOString(),pipelines:{},targetRunId};
  for(const key of ['priority','catchup','daily','safe']){
    const receipt=receipts.pipelines?.[key];if(!receipt?.runId)continue;
    if(targetRunId&&String(receipt.runId)!==String(targetRunId))continue;
    const [run,jobs]=await Promise.all([getJson(API+'/actions/runs/'+receipt.runId),getJson(API+'/actions/runs/'+receipt.runId+'/jobs')]);
    if(run.head_branch!=='main'||run.head_repository?.full_name!=='urm759/pokeka-serch')throw Error('Untrusted publication receipt origin');
    const texts={};
    for(const file of Object.keys(receipt.hashes||{})){
      if(!/^data\/[a-z0-9/-]+\.json$/i.test(file))throw Error('Invalid receipt path');
      // A time-forward monitor has an exact historical copy in this receipt.
      const saved=evidence.observationText(receipt,file);
      texts[file]=saved||await readText(slim?slim.url(file):publicUrl(file,at));
    }
    let result={...evidence.verify(run,jobs,receipt,texts,latest),receiptHashes:receipt.hashes};
    if(slim){
      result.publishedCommit=latest.head_sha;
      result.hashes=result.hashes.map(row=>slim.files.has(row.file)?row:
        {...row,deployedGitMatched:row.currentMatched,currentMatched:false});
    }
    if(!result.publicationConfirmed&&result.hashes.some(h=>!h.matched)&&Object.values(result.stages).every(Boolean)){
      result=await historicalPublication({run,jobs,receipt,pages:await history(publicationStart(run,jobs)),current:result,getText:readText});
    }
    if(result.publicationConfirmed&&onVerifiedReceipt)await onVerifiedReceipt(key,result,receipt);
    cycles.pipelines[key]=result;
  }
  cycles.confirmed=Object.values(cycles.pipelines).filter(r=>r.confirmed).length;
  const target=targetRunId&&Object.values(cycles.pipelines).find(r=>String(r.runId)===String(targetRunId));
  cycles.targetStatus=!targetRunId?'latest-published-receipts':target?.confirmed?'confirmed':target?.publicationConfirmed?'non-scheduled-publication-confirmed':target?'pending':'not-yet-published-or-superseded';
  if(targetRunId&&!target){
    const [run,jobs]=await Promise.all([getJson(API+'/actions/runs/'+targetRunId),getJson(API+'/actions/runs/'+targetRunId+'/jobs')]);
    if(run.head_branch!=='main'||run.head_repository?.full_name!=='urm759/pokeka-serch')throw Error('Untrusted publication receipt origin');
    const steps=(jobs.jobs||[]).flatMap(j=>j.steps||[]);
    if(run.conclusion==='failure'){
      const published=steps.some(s=>s.conclusion==='success'&&/Publish validated data|Publish changed health state|Commit safe progress|Commit changed/.test(s.name));
      const failures=steps.filter(s=>s.conclusion==='failure');
      if(!published&&failures.length){
        cycles.targetStatus='upstream-failed-before-publication';
        cycles.targetObservation={runId:targetRunId,originalConclusion:run.conclusion,failedStages:failures.map(s=>s.name),publicationConfirmed:false,recoveryRequired:true,terminal:true,
          reason:'親実行は公開前に失敗済み。同じ未公開受領証を4分間再照合せず、失敗を保持して保存原票回収へ接続。'};
      }
    }
    if(run.name==='Priority Purchase Price Refresh'&&run.conclusion==='success'
      &&steps.some(s=>s.name==='Refresh due purchase prices without new-set exploration or LLM'&&s.conclusion==='success')
      &&steps.some(s=>s.name==='Publish validated data with conflict protection'&&s.conclusion==='skipped')){
      cycles.targetStatus='no-acquisition-required';cycles.targetObservation={runId:targetRunId,sourceAcquisition:false,publicationRequired:false};
    }
  }
  return cycles;
}
// Without a target run, the newest receipt is the one readers see. The external timer starts most updates
// as workflow_dispatch, so a correct publication may have no natural-schedule proof ("confirmed") at all.
// Its run, stages and every hash must still match; the natural-schedule count itself is unchanged.
function accepted(result,targetRunId){
  if(!result)return false;
  if(targetRunId)return ['confirmed','non-scheduled-publication-confirmed','no-acquisition-required'].includes(result.targetStatus);
  const newest=Object.values(result.pipelines||{}).sort((a,b)=>Number(b.runId)-Number(a.runId))[0];
  return result.confirmed>0||newest?.publicationConfirmed===true;
}
async function main(){
  const headers={'User-Agent':'pokeka-non-ai-publication-verifier',Accept:'application/vnd.github+json'};
  if(process.env.GITHUB_TOKEN)headers.Authorization='Bearer '+process.env.GITHUB_TOKEN;
  const get=async url=>{const r=await fetch(url,{headers:url.startsWith(API+'/')?headers:{'User-Agent':headers['User-Agent']},signal:AbortSignal.timeout(30000)});if(!r.ok){const e=Error('Publication verification HTTP '+r.status);e.terminal=[401,403].includes(r.status);e.retryAfterMs=Math.max(15000,Number(r.headers.get('retry-after')||15)*1000);throw e;}return r;};
  let event={};if(process.env.GITHUB_EVENT_PATH)event=JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH));
  const parent=event.workflow_run;
  const explicit=process.env.PUBLICATION_TARGET_RUN_ID;
  if(explicit&&(!/^[1-9]\d+$/.test(explicit)||explicit!==process.env.GITHUB_RUN_ID))throw Error('Invalid current publication run ID');
  const targetRunId=explicit?Number(explicit):parent&&['Priority Purchase Price Refresh','Daily Fast Update','Safe Checkpoint Backfill'].includes(parent.name)?parent.id:null;
  const file=path.join(__dirname,'checkpoint-publication-proof.json'),started=Date.now(),attempts=[];
  fs.writeFileSync(file,JSON.stringify({startedAt:new Date(started).toISOString(),phase:'verification-started',targetRunId,llmCalls:0,codexCalls:0,sourceRequests:0}));
  let result,terminal=false,retryAfterMs=15000;
  do{
    try{result=await inspect({getJson:async u=>(await get(u)).json(),getText:async u=>(await get(u)).text(),targetRunId,onVerifiedReceipt:(key,proof,receipt)=>require('./effective_price_cadence').recordVerified(path.join(__dirname,'..'),key,proof,receipt)});attempts.push({at:new Date().toISOString(),status:result.targetStatus,confirmed:result.confirmed});}
    catch(e){attempts.push({at:new Date().toISOString(),error:e.message});terminal=!!e.terminal||/Untrusted|Invalid receipt/.test(e.message);retryAfterMs=e.retryAfterMs||15000;}
    const proof={...result,attempts,llmCalls:0,codexCalls:0,sourceRequests:0};fs.writeFileSync(file,JSON.stringify(proof));
    console.log(JSON.stringify({attempt:attempts.at(-1),sourceRequests:0}));
    if(result?.targetObservation?.terminal)throw Error('Upstream failed before publication; original failure and source recovery requirement retained without repeated publication polling');
    if(terminal)throw Error('Publication verification held; access/schema error retained without automatic retry');
    if(accepted(result,targetRunId))return proof;
    if(Date.now()-started>=240000)throw Error('Publication confirmation pending; saved proof retained, no source reacquisition');
    await new Promise(r=>setTimeout(r,Math.min(retryAfterMs,60000)));
  }while(true);
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={inspect,preserve,historicalPublication,readSlimRelease,accepted};
