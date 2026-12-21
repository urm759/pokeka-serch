const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {decide,plan}=require('./catchup_validation_mode'),p=require('./publication_lineage');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'pokeka-reuse-'));
function write(f,x){fs.mkdirSync(path.dirname(path.join(root,f)),{recursive:true});fs.writeFileSync(path.join(root,f),JSON.stringify(x));}
async function main(){try{
 const now=Date.parse('2026-10-24T00:00:00Z'),outcomes={counts:{listed:1,analyzable:1}};
 write('data/card-catalog-completion.json',{summary:{total:1,analyzable:1}});write('data/completion-outcomes.json',outcomes);
 write('data/update-status.json',{unifiedMonitor:{outcomes}});write('data/pokemon-cards.json',[{id:'one'}]);
 write('data/priority-price-execution.json',{startedAt:new Date(now-3600000).toISOString()});p.seal(root,p.snapshot(root));
 assert.equal(decide(root,now).mode,'reuse');
 assert.equal(decide(root,now).acquisitionGate.ageMs,3600000);
 assert.equal(decide(root,now).acquisitionGate.minimumIntervalMs,2.5*3600000);
 assert.equal(decide(root,now).acquisitionGate.allowed,false);
 assert.equal(decide(root,now+2*3600000).mode,'acquire');
 const cSlot=Date.parse('2026-10-24T13:47:00Z');
 write('data/priority-price-execution.json',{startedAt:new Date(cSlot-3600000).toISOString()});
 const bank={reviewStatus:'count-drop-review',lastAttempt:'2026-10-24T04:20:00Z'};
 write('data/shop-buyback-summary.json',{shops:{torecabank:bank}});p.seal(root,p.snapshot(root));
 assert.equal(decide(root,cSlot).mode,'bank-only','22:47 JST covers C while shared acquisition is cooling down');
 assert.equal(decide(root,cSlot).slot,'C');
 assert.equal(decide(root,cSlot-48*60000).mode,'reuse','21:59 is outside the configured slot');
 write('data/shop-buyback-summary.json',{shops:{torecabank:{...bank,lastAttempt:'2026-10-24T13:10:00Z'}}});p.seal(root,p.snapshot(root));
 assert.equal(decide(root,cSlot).mode,'reuse','one attempt per slot is retained');
 write('data/priority-price-execution.json',{startedAt:new Date(now-3600000).toISOString()});
 write('data/shop-buyback-summary.json',{shops:{}});p.seal(root,p.snapshot(root));
 const parent={name:'Daily Fast Update',event:'schedule',id:41,run_attempt:2,conclusion:'success'};
 const eventPath=path.join(root,'watch-event.json');
 write('watch-event.json',{workflow_run:parent});
 const runtime={eventName:'workflow_run',eventPath,repository:'fixture/repo'};
 const later=now+2*3600000;
 const workflowJob={name:'update',run_id:41,steps:[{name:'Run deterministic delta update',conclusion:'success'}]};
 const jobs=rows=>async url=>{
   assert.equal(url,'https://api.github.com/repos/fixture/repo/actions/runs/41/attempts/2/jobs?per_page=100');
   return Response.json({jobs:rows});
 };
 assert.equal((await plan(root,{...runtime,request:jobs([workflowJob])},later)).mode,'acquire');
 assert.equal((await plan(root,{...runtime,request:jobs([{name:'daily_slot',run_id:41},
   {...workflowJob,steps:[],conclusion:'skipped'}])},later)).mode,'reuse','the no-op Daily cannot start Watch source acquisition');
 assert.equal((await plan(root,{...runtime,request:async()=>new Response(null,{status:429})},later)).mode,'reuse');
 assert.equal((await plan(root,{eventName:'schedule',request:()=>assert.fail('ordinary Watch uses the original gate')},later)).mode,'acquire');
 // The job lookup sends the Actions token when one is given (shared runner IPs hit the anonymous limit).
 const authed=async(url,init)=>{assert.equal(init.headers.Authorization,'Bearer t0k');return jobs([workflowJob])(url);};
 assert.equal((await plan(root,{...runtime,token:'t0k',request:authed},later)).mode,'acquire');
 // A wake-up dispatch that carries a slot is gated like a timer run; a plain manual run is not.
 write('watch-event.json',{workflow_run:{...parent,event:'workflow_dispatch',display_title:'Daily Fast Update [slot morning]'}});
 assert.equal((await plan(root,{...runtime,request:jobs([{name:'daily_slot',run_id:41},
   {...workflowJob,steps:[],conclusion:'skipped'}])},later)).mode,'reuse','a skipped wake-up Daily cannot start Watch acquisition');
 write('watch-event.json',{workflow_run:{...parent,event:'workflow_dispatch',display_title:'Daily Fast Update'}});
 assert.equal((await plan(root,{...runtime,request:()=>assert.fail('plain manual Daily keeps the original gate')},later)).mode,'acquire');
 write('watch-event.json',{workflow_run:parent});
 fs.writeFileSync(path.join(root,'model.js'),'// changed calculation');assert.equal(decide(root,now).mode,'rebuild');
 p.seal(root,p.snapshot(root));assert.equal(decide(root,now).mode,'reuse');
 const prior=p.verify(root);
 fs.writeFileSync(path.join(root,'model.js'),'// new generation not run yet');
 write('data/gemrate-reference-summary.json',{cards:{one:['ja',11,21,'2026-10-24','source']}});
 p.seal(root,prior.sources,{unchangedDerivedFrom:prior});
 assert.equal(p.verify(root).generationCode,prior.generationCode,'reference publication cannot claim a full re-generation');
 assert.equal(decide(root,now).mode,'rebuild','display refresh cannot suppress pending generation');
 p.seal(root,p.snapshot(root));assert.equal(decide(root,now).mode,'reuse');
 write('work/hareruya2_stock_history.json',{dates:[],stocks:{}});
 write('data/hareruya2-stock-summary.json',{cards:{},stockStatistics:{version:1}});p.seal(root,p.snapshot(root));
 assert.equal(decide(root,now).mode,'rebuild','a previously masked stock schema still rebuilds from saved history');
 write('data/hareruya2-stock-summary.json',{cards:{},stockStatistics:{version:2}});p.seal(root,p.snapshot(root));
 assert.equal(decide(root,now).mode,'reuse','current stock schema does not force repeated rebuild');
 write('work/gemrate-reviewed-sets.json',{version:1,sets:[{set:'new-reviewed-set'}]});
 assert.equal(decide(root,now).mode,'rebuild','new verified set registration must invalidate summary reuse');
 p.seal(root,p.snapshot(root));
 write('data/gemrate-reference-summary.json',{cards:{one:['ja',10,20,'2026-10-23','source']}});
 assert.equal(decide(root,now).mode,'rebuild','received reference change must be published before more acquisition');
 p.seal(root,p.snapshot(root));
 write('data/psa-japan-services.json',{fee:100});assert.equal(decide(root,now).mode,'rebuild','fees cannot reuse stale calculations');
 p.seal(root,p.snapshot(root));assert.equal(decide(root,now).mode,'reuse');
 write('data/pokemon-cards.json',[{id:'one',price:200}]);assert.equal(decide(root,now).mode,'rebuild','saved acquisition must be recovered before new HTTP');
 const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/watch-data-health.yml'),'utf8');
 assert(workflow.includes("github.event_name != 'workflow_run' ||"));assert(workflow.includes('group: site-data-health-observation'));
 assert(workflow.indexOf('id: catchup_plan')<workflow.indexOf('node work/run_priority_price_refresh.js --catchup'));
 const priceCode=fs.readFileSync(path.join(__dirname,'run_priority_price_refresh.js'),'utf8');
 assert(priceCode.includes("require('./scheduled_cycle_evidence').baseline(catchup?'catchup':'priority',ROOT)"),'candidate baseline belongs inside the admitted acquisition, not before the shared gate');
 console.log('PASS no-op catchup reuse, code/source invalidation, recovery-first and independent observer concurrency');
}finally{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('pokeka-reuse-'));fs.rmSync(root,{recursive:true,force:true});}}
main().catch(error=>{console.error(error);process.exitCode=1;});
