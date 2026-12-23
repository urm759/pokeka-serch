const assert=require('node:assert/strict'),{inspect,preserve,historicalPublication,accepted}=require('./verify_update_publication'),{hash}=require('./scheduled_cycle_evidence');
const at=Date.parse('2026-10-28T00:10Z'),text='{"price":100,"observedAt":"2026-10-28T00:00Z"}';
const receipt={runId:1,pipeline:'priority',hashes:{'data/stock.json':hash(text)}};
const run={id:1,event:'schedule',conclusion:'success',head_branch:'main',head_repository:{full_name:'urm759/pokeka-serch'},created_at:'2026-10-28T00:00Z'};
const jobs={jobs:[{steps:['Refresh due purchase prices','Verify safety','Publish validated data'].map(name=>({name,conclusion:'success'}))}]};
const page={name:'pages build and deployment',event:'dynamic',head_branch:'main',head_repository:run.head_repository,
  repository:run.head_repository,conclusion:'success',created_at:'2026-10-28T00:05Z',head_sha:'a'.repeat(40),id:2};
async function test(){let reads=0;const getJson=async url=>url.includes('receipts.json')?{pipelines:{priority:receipt,catchup:{...receipt,pipeline:'catchup'}}}:url.endsWith('/jobs')?jobs:url.endsWith('/runs/1')?run:url.includes('event=dynamic')?{workflow_runs:[page]}:{workflow_runs:[]};
 const good=await inspect({getJson,getText:async()=>{reads++;return text},at,targetRunId:1});assert(good.pipelines.priority.confirmed);assert.equal(good.targetStatus,'confirmed');assert.equal(reads,1,'same public file fetched once for all receipts');
 const bad=await inspect({getJson,getText:async()=>'{"price":101}',at,targetRunId:1});assert(!bad.pipelines.priority.confirmed);assert.equal(bad.targetStatus,'pending');
 const manual=await inspect({getJson:async u=>u.endsWith('/runs/1')?{...run,event:'workflow_dispatch'}:getJson(u),getText:async()=>text,at,targetRunId:1});
 assert.equal(manual.targetStatus,'non-scheduled-publication-confirmed');assert(manual.pipelines.priority.publicationConfirmed);
 assert.equal(manual.pipelines.priority.confirmed,false);assert.equal(manual.confirmed,0,'real manual publication is not scheduled proof');
 const manualBad=await inspect({getJson:async u=>u.endsWith('/runs/1')?{...run,event:'workflow_dispatch'}:getJson(u),getText:async()=>'{"price":101}',at,targetRunId:1});
 assert.equal(manualBad.targetStatus,'pending');assert(!manualBad.pipelines.priority.publicationConfirmed,'manual checks retain all price/version hashes');
 // 12-23: the external timer starts updates as workflow_dispatch. A correct newest publication is enough without a target.
 const timer=async(priorityText,ids={priority:1,safe:0})=>inspect({getJson:async u=>u.includes('receipts.json')?{pipelines:{priority:{...receipt,runId:ids.priority},safe:{...receipt,runId:ids.safe,pipeline:'safe',hashes:{'data/old.json':'superseded'}}}}
   :u.endsWith('/jobs')?jobs:/\/runs\/\d+$/.test(u)?{...run,id:Number(u.split('/').at(-1)),event:'workflow_dispatch'}:getJson(u),getText:async u=>u.includes('old.json')?'{}':priorityText,at});
 const timerGood=await timer(text,{priority:2,safe:1});assert.equal(timerGood.confirmed,0,'timer runs are still not natural-schedule proof');
 assert.equal(timerGood.pipelines.priority.publicationConfirmed,true);assert.equal(timerGood.pipelines.safe.publicationConfirmed,false);
 assert(accepted(timerGood,null),'an older superseded receipt does not fail a correct newest publication');
 assert(!accepted(await timer(text,{priority:1,safe:2}),null),'the newest receipt itself must match');
 assert(!accepted(await timer('{"price":101}',{priority:2,safe:1}),null),'a different public price is still refused');
 assert(!accepted(timerGood,2),'a named target keeps its own rule');assert(accepted(good,1));assert(accepted(manual,1));assert(!accepted(manualBad,1));assert(!accepted(null,null));
 const scheduledSaved={pipelines:{priority:good.pipelines.priority}};preserve(scheduledSaved,'priority',manual.pipelines.priority);
 assert.equal(scheduledSaved.pipelines.priority.confirmed,true);assert.equal(scheduledSaved.nonScheduledChecks.priority.event,'workflow_dispatch');
 const oldVerified={...manual.pipelines.priority,runAttempt:1,receiptHashes:{'data/stock.json':'one'},publicVerifiedAt:'2026-10-28T00:10:00Z'};
 const repeated={pipelines:{},nonScheduledChecks:{priority:oldVerified}};
 preserve(repeated,'priority',{...oldVerified,publicVerifiedAt:'2026-10-28T01:10:00Z'});
 assert.equal(repeated.nonScheduledChecks.priority.publicVerifiedAt,oldVerified.publicVerifiedAt);assert.equal(repeated.nonScheduledChecks.priority.lastPublicVerifiedAt,'2026-10-28T01:10:00Z');
 preserve(repeated,'priority',{...oldVerified,receiptHashes:{'data/stock.json':'changed'},publicVerifiedAt:'2026-10-28T02:10:00Z'});assert.equal(repeated.nonScheduledChecks.priority.publicVerifiedAt,'2026-10-28T02:10:00Z','changed receipt never inherits an earlier proof');
 const cycles={pipelines:{priority:good.pipelines.priority}};
 preserve(cycles,'priority',{runId:3,confirmed:false,receiptMatches:false});assert.equal(cycles.pipelines.priority.runId,1);assert.equal(cycles.lastChecks.priority.runId,3);
 preserve(cycles,'priority',{runId:1,confirmed:false,receiptMatches:true});assert(cycles.pipelines.priority.confirmed,'later source updates do not revoke historical confirmed execution');
 preserve(cycles,'priority',{runId:4,confirmed:false,receiptMatches:true});assert.equal(cycles.pipelines.priority.runId,4);assert(cycles.history.priority.some(r=>r.runId===1));
 await assert.rejects(inspect({getJson:async u=>u.endsWith('/runs/1')?{...run,head_branch:'fork'}:getJson(u),getText:async()=>text,at}),/Untrusted/);
 const skippedJobs={jobs:[{steps:[{name:'Refresh due purchase prices without new-set exploration or LLM',conclusion:'success'},{name:'Publish validated data with conflict protection',conclusion:'skipped'}]}]};
 const noop=await inspect({getJson:async u=>u.endsWith('/runs/3')?{...run,id:3,name:'Priority Purchase Price Refresh'}:u.endsWith('/runs/3/jobs')?skippedJobs:getJson(u),getText:async()=>text,at,targetRunId:3});
 assert.equal(noop.targetStatus,'no-acquisition-required');assert.equal(noop.confirmed,0,'no-op is not new acquisition or publication evidence');
 const failed=await inspect({getJson:async u=>u.endsWith('/runs/3')?{...run,id:3,name:'Priority Purchase Price Refresh',conclusion:'failure'}:u.endsWith('/runs/3/jobs')?skippedJobs:getJson(u),getText:async()=>text,at,targetRunId:3});
 assert.equal(failed.targetStatus,'not-yet-published-or-superseded','failure is not an admitted no-op');
 const failedBeforePublish={jobs:[{steps:[{name:'Rebuild catalog and shared purchase-limit audit',conclusion:'failure'},{name:'Publish validated data',conclusion:'skipped'}]}]};
 const terminal=await inspect({getJson:async u=>u.endsWith('/runs/3')?{...run,id:3,name:'Daily Fast Update',conclusion:'failure'}:u.endsWith('/runs/3/jobs')?failedBeforePublish:getJson(u),getText:async()=>text,at,targetRunId:3});
 assert.equal(terminal.targetStatus,'upstream-failed-before-publication');assert(terminal.targetObservation.terminal);assert.equal(terminal.targetObservation.publicationConfirmed,false);assert.equal(terminal.targetObservation.originalConclusion,'failure');assert(terminal.targetObservation.recoveryRequired,'do not poll the same missing receipt or erase the failed upstream');
 const prior=await historicalPublication({run,jobs,receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):text});
 const replaced=await inspect({getJson:async u=>u.includes('receipts.json')?{pipelines:{priority:{...receipt,runId:9}}}:u.endsWith('/jobs')?jobs:u.endsWith('/runs/1')?run:{workflow_runs:[page]},getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):text,at,targetRunId:1});
 assert.equal(replaced.targetStatus,'confirmed','immutable published receipt survives a later pipeline replacement; original hash checks still apply');
 const replacedBad=await inspect({getJson:async u=>u.includes('receipts.json')?{pipelines:{}}:u.endsWith('/jobs')?jobs:u.endsWith('/runs/1')?run:{workflow_runs:[page]},getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):'{}',at,targetRunId:1});
 assert.equal(replacedBad.targetStatus,'pending','recovered receipt does not bypass any required input hash');
 assert(prior.confirmed&&prior.historicalPublication);assert.equal(prior.currentPublicMatches,false);assert.equal(prior.hashes[0].currentMatched,false);assert.equal(prior.publishedCommit,page.head_sha);
 const wrong=await historicalPublication({run,jobs,receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:{...receipt,runId:99}}}):text});assert(!wrong.confirmed,'other receipt cannot certify a historical publication');
 const corrupt=await historicalPublication({run,jobs,receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):'{}'});assert(!corrupt.confirmed,'historical input hashes remain mandatory');
 const observerFailure={jobs:[...jobs.jobs,{name:'publication_check',conclusion:'failure',steps:[{name:'Verify published acquisition independently without source requests',conclusion:'failure'}]}]};
 const restored=await historicalPublication({run:{...run,conclusion:'failure'},jobs:observerFailure,receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):text});assert(restored.confirmed&&restored.isolatedVerifierFailure);assert.equal(restored.runConclusion,'failure','original workflow failure is retained');
 const watchOnly={jobs:[{name:'catchup',status:'completed',conclusion:'success',steps:[...jobs.jobs[0].steps,{name:'Publish changed health state only',conclusion:'success'}]},{name:'watch',conclusion:'failure',steps:[{name:'Report current publication verification failure separately',conclusion:'failure'}]}]};
 const watchRecovered=await historicalPublication({run:{...run,conclusion:'failure'},jobs:watchOnly,receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):text});
 assert(watchRecovered.confirmed&&watchRecovered.isolatedVerifierFailure);assert.equal(watchRecovered.runConclusion,'failure');
 const realFailure=structuredClone(watchOnly);realFailure.jobs[1].steps.push({name:'Validate independent monitor',conclusion:'failure'});
 assert(!(await historicalPublication({run:{...run,conclusion:'failure'},jobs:realFailure,receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):text})).confirmed,'unrelated monitor errors never become publication success');
 const unrelated=await historicalPublication({run:{...run,conclusion:'failure'},jobs:{jobs:[...jobs.jobs,{name:'catchup',conclusion:'failure',steps:[{name:'Publish changed health state only',conclusion:'failure'}]}]},receipt,pages:[page],current:bad.pipelines.priority,getText:async u=>u.endsWith('receipts.json')?JSON.stringify({pipelines:{priority:receipt}}):text});assert(!unrelated.confirmed,'publication failure is never reclassified');
 const custom={...page,id:11,event:'repository_dispatch',path:'.github/workflows/deploy-pages.yml',
   run_attempt:2,head_sha:'b'.repeat(40),updated_at:'2026-10-28T00:09Z'};
 const cardFile='data/pokemon-cards.json',privateFile='data/stock.json';
 const slimReceipt={...receipt,hashes:{[cardFile]:hash(text),[privateFile]:hash(text)}};
 const getSlimJson=async url=>{
   if(url.includes('event=dynamic'))return {workflow_runs:[page]};
   if(url.includes('/workflows/'))return {workflow_runs:[custom]};
   if(url.endsWith('/11/attempts/2/jobs'))return {jobs:[{name:'Deploy Pages',conclusion:'success',steps:[{name:'Publish Pages artifact',conclusion:'success'}]}]};
   if(url.includes('github.io'))throw Error('Unexpected public JSON '+url);
   return getJson(url);
 };
 const slimText=(commit=custom.head_sha,manifest='{}',raw=text,extras=[])=>async url=>{
   if(url.includes('pages-release.json'))return JSON.stringify({commit,files:['data/ui/manifest.json',cardFile,...extras]});
   if(url.includes('github.io')){
     if(url.includes('manifest.json'))return manifest;
     assert(url.includes(cardFile),'only files in the deployed artifact are read from Pages');
     return text;
   }
   if(url.endsWith('receipts.json'))return JSON.stringify({pipelines:{priority:slimReceipt}});
   if(url.endsWith('manifest.json'))return '{}';
   if(url.endsWith(cardFile))return text;
   assert(url.endsWith(privateFile));
   return raw;
 };
 const slim=await inspect({getJson:getSlimJson,getText:slimText(),at,targetRunId:1});
 assert.equal(slim.targetStatus,'confirmed');
 assert.equal(slim.pipelines.priority.pagesRunId,custom.id);
 assert.deepEqual(slim.pipelines.priority.hashes.map(h=>[h.file,h.currentMatched,h.deployedGitMatched]),[
   [cardFile,true,undefined],[privateFile,false,true]
 ]);
 await assert.rejects(inspect({getJson:getSlimJson,getText:slimText(page.head_sha),at}),/not yet serving/);
 await assert.rejects(inspect({getJson:getSlimJson,getText:slimText(custom.head_sha,'{"wrong":true}'),at}),/manifest differs/);
 const freshnessModule='market-source-freshness.mjs';
 await assert.rejects(inspect({getJson:getSlimJson,getText:slimText(undefined,undefined,undefined,[freshnessModule]),at}),
   /Pages artifact is missing data\/market-source-freshness\.json/);
 assert.equal((await inspect({getJson:getSlimJson,
   getText:slimText(undefined,undefined,undefined,[freshnessModule,'data/market-source-freshness.json']),at,targetRunId:1})).targetStatus,'confirmed');
 const mixed=await inspect({getJson:getSlimJson,getText:slimText(custom.head_sha,'{}','{"wrong":true}'),at,targetRunId:1});
 assert.equal(mixed.targetStatus,'pending');
 console.log('PASS public hash/Pages/real acquisition proof, pending/mixed version rejection, shared HTTP cache and previous confirmation retention');
}test().catch(e=>{console.error(e);process.exitCode=1});
