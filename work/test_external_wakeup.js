const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {claimDailySlot}=require('./claim_daily_slot');
const {jobProperty}=require('./workflow_structure');
const config=JSON.parse(require('fs').readFileSync(require('path').join(__dirname,'../ops/external-wakeup/wrangler.jsonc'),'utf8'));
assert.equal(config.workers_dev,false);assert.equal(config.preview_urls,false);assert.equal(config.vars.ENABLED,'false','new/default deployments remain stopped until explicit activation');
assert.equal(config.vars.DAILY_WAKEUP,'false');
(async()=>{
 const {tick,WakeState,default:worker}=await import('../ops/external-wakeup/worker.mjs');
 const now=Date.parse('2026-11-14T00:00:00Z'),h=3600000,env={ENABLED:'true'};
 const priority={id:1,path:'.github/workflows/priority-price-refresh.yml',event:'schedule',status:'completed',conclusion:'success',created_at:new Date(now-8*h).toISOString()};
 const storage=()=>{let data;return {get:async()=>structuredClone(data),put:async(k,v)=>{data=structuredClone(v);}};};
 let store=storage(),posts=0;
 const inventory=path=>({workflow_runs:path.includes('/workflows/')?[priority]:[]});
 const request=async(method,path,body)=>{if(method==='GET')return inventory(path);posts++;assert.equal(path,'/actions/workflows/watch-data-health.yml/dispatches');assert.equal(body.ref,'main');assert.equal(body.inputs.timer_scheduled_at,new Date(now).toISOString());return null;};
 assert.equal((await tick({env:{ENABLED:'false'},storage:store,now,request:()=>{throw Error('disabled must not request')}})).status,'disabled');
 const first=await tick({env,storage:store,now,scheduledAt:now,request});assert.equal(first.status,'dispatch-accepted-awaiting-execution');assert.equal(first.sourceAcquisitions,0);assert.equal(posts,1);
 const traceStore=storage(),trace=await tick({env,storage:traceStore,now,request:async(method,path,body)=>{if(method==='GET')return inventory(path);assert.equal(body.return_run_details,true);return {workflow_run_id:123,html_url:'https://github.com/urm759/pokeka-serch/actions/runs/123'};}});assert.equal(trace.dispatchedRunId,123);assert.equal((await traceStore.get()).lastDispatchedRun.id,123);assert.equal(trace.sourceAcquisitions,0,'returned execution ID is not acquisition success');
 const legacy={nextAttemptAt:new Date(now+h).toISOString(),lastFailure:{at:new Date(now-1000).toISOString(),stage:'github-inventory',errorType:'TypeError',endpoint:'/actions/workflows/priority-price-refresh.yml/runs?per_page=1'}};
 const migrated=storage();await migrated.put('state',legacy);const recovery=await tick({env,storage:migrated,now,request:async(method,path)=>method==='GET'?inventory(path):null});assert.equal(recovery.status,'dispatch-accepted-awaiting-execution');assert.equal(recovery.backoffRecovery.previousNextAttemptAt,legacy.nextAttemptAt);assert.deepEqual((await migrated.get()).lastFailure,legacy.lastFailure);
 for(const protect of [{held:true},{lastDispatchAt:new Date(now-1000).toISOString()},{lastFailure:{...legacy.lastFailure,stage:'dispatch-request'}},{lastFailure:{...legacy.lastFailure,errorType:'TimeoutError'}}]){const s=storage();await s.put('state',{...legacy,...protect});const r=await tick({env,storage:s,now,request:()=>{throw Error('protected hold/backoff must not request');}});assert(['held','backoff'].includes(r.status));assert(!r.backoffRecovery);}
 const realFetch=globalThis.fetch;try{let dispatched=0;globalThis.fetch=async(url,init)=>{assert.equal(init.redirect,'manual','workerd rejects error; no automatic redirect following');assert(url.startsWith('https://api.github.com/repos/urm759/pokeka-serch/'));if(init.method==='POST'){dispatched++;return new Response(null,{status:204});}return Response.json(inventory(new URL(url).pathname));};const s=storage();assert.equal((await tick({env:{...env,GH_ACTIONS_TOKEN:'test-only-no-network'},storage:s,now})).status,'dispatch-accepted-awaiting-execution');assert.equal(dispatched,1);
  globalThis.fetch=async(url,init)=>{assert.equal(init.redirect,'manual');assert.equal(init.method,'GET');return new Response(null,{status:302,headers:{Location:'https://untrusted.example/'}});};const heldRedirect=storage(),r=await tick({env:{...env,GH_ACTIONS_TOKEN:'test-only-no-network'},storage:heldRedirect,now});assert.equal(r.reason,'GitHub HTTP 302');assert.equal((await heldRedirect.get()).held,true,'redirect is held without following or forwarding authorization');
 }finally{globalThis.fetch=realFetch;}
 const intent=(await store.get()).history.find(r=>r.status==='dispatch-intent');assert(intent,'intent persists before dispatch, separately from acceptance');
 const directEnv={...env,DIRECT_PRIORITY:'true'},directStore=storage(),directPosts=[];
 const directRequest=async(method,path,body)=>{
  if(method==='GET')return path.includes('/workflows/')?{workflow_runs:[{...priority,created_at:new Date(now-2*h).toISOString()}]}:{workflow_runs:[]};
  directPosts.push({path,body});
  assert.equal((await directStore.get()).lastCheck.status,'dispatch-intent');
  return null;
 };
 assert.equal((await tick({env:directEnv,storage:directStore,now:now-1,request:directRequest})).status,'not-dispatched');
 assert.equal((await tick({env:directEnv,storage:directStore,now,request:directRequest})).targetWorkflow,'priority-price-refresh.yml');
 for(let elapsed=15*60000;elapsed<24*h;elapsed+=15*60000)
  await tick({env:directEnv,storage:directStore,now:now+elapsed,request:directRequest});
 assert.equal(directPosts.length,12);
 assert(directPosts.every(({path,body})=>path==='/actions/workflows/priority-price-refresh.yml/dispatches'&&body.ref==='main'&&body.inputs.timer_request_id));
 const midflight=await tick({env:directEnv,storage:storage(),now,request:async(method,path)=>{
  assert.equal(method,'GET');
  return path.includes('/workflows/')?inventory(path):{workflow_runs:[{id:2,path:'.github/workflows/daily-fast-update.yml',status:'in_progress'}]};
 }});
 assert.equal(midflight.reason,'existing-cloud-run-pending');
 await tick({env,storage:store,now:now+1000,request});assert.equal(posts,1);
 for(const status of ['pending','queued','in_progress','waiting','requested']){const s=storage();const r=await tick({env,storage:s,now,request:async method=>{assert.equal(method,'GET');return {workflow_runs:[priority,{path:'.github/workflows/daily-fast-update.yml',status}]};}});assert.equal(r.status,'not-dispatched');}
 store=storage();await tick({env,storage:store,now,request:async()=>{throw Object.assign(Error('denied'),{httpStatus:403});}});assert((await store.get()).held);
 assert.equal((await tick({env,storage:store,now:now+10*h,request:()=>{throw Error('held must not request')}})).status,'held');
 assert.equal((await store.get()).lastFailure.reason,'GitHub HTTP 403');
 store=storage();let attempts=0;await tick({env,storage:store,now,request:async(method,path)=>{attempts++;if(method==='GET')return inventory(path);throw Error('response uncertain');}});
 assert((await store.get()).lastDispatchAt);const backoff=await tick({env,storage:store,now:now+5000,request:()=>{throw Error('backoff prevents immediate retry')}});assert.equal(attempts,7);assert.equal(backoff.lastFailure.stage,'dispatch-request');assert.equal(backoff.nextAttemptAt,new Date(now+h).toISOString());assert.equal(backoff.nextCheckAt,new Date(now+7*60000).toISOString());
 store=storage();const full=await tick({env,storage:store,now,request:async(method,path)=>path.includes('/workflows/')?inventory(path):({workflow_runs:Array.from({length:100},()=>priority)})});assert.equal(full.status,'active-window-full-review');
 assert.equal((await worker.fetch(new Request('https://example.test/'))).status,404,'no unauthenticated public trigger');
 const lock={storage:storage(),blockConcurrencyWhile:async fn=>fn()};const instance=new WakeState(lock,{ENABLED:'false'});assert.equal((await instance.fetch(new Request('https://internal/tick'))).status,404);
 console.log('PASS disabled cloud timer, exact repo/workflow dispatch, saved intent/cooldown, shared writer guard, auth hold, uncertain response/backoff and private-only entry');
 await testDailyWakeup(tick,storage);
 await testDailyWorkflow();
})().catch(e=>{console.error(e);process.exitCode=1;});

async function testDailyWakeup(tick, storage) {
 const env={ENABLED:'true',DIRECT_PRIORITY:'true',DAILY_WAKEUP:'true'};
 const hour=3600000, grace=hour/2;
 const morning=Date.parse('2026-12-10T19:30:00Z'),evening=Date.parse('2026-12-11T08:00:00Z');
 const dailyPath='/actions/workflows/daily-fast-update.yml';
 const refs={morning:'30 19 * * *',evening:'0 8 * * *'};
 const fixture={id:4,head_branch:'main',path:'.github/workflows/daily-fast-update.yml',event:'schedule',
  display_title:`Daily Fast Update [cron ${refs.morning}]`,status:'completed',conclusion:'failure',created_at:'2026-12-10T19:38:00Z'};
 function runner(store, {dailyRuns=[], live=[], dispatchError, total=dailyRuns.length}={}) {
  const calls=[];
  const run=(now, suppliedEnv=env, priorityAge=hour)=>tick({env:suppliedEnv,storage:store,now,request:async(method,p,body)=>{
   calls.push({method,path:p,body});
   if(method==='GET'){
    if(p.startsWith(dailyPath+'/runs?'))return {workflow_runs:dailyRuns,total_count:total};
    if(p.includes('priority-price-refresh.yml'))return {workflow_runs:[{path:'.github/workflows/priority-price-refresh.yml',created_at:new Date(now-priorityAge).toISOString(),status:'completed'}]};
    return {workflow_runs:live};
   }
   const data=await store.get('state');
   assert.equal(data.lastCheck.status,'dispatch-intent');
   if(p===dailyPath+'/dispatches')assert.equal(data.daily.slots[data.lastCheck.daily.key].reason,'daily-dispatch-intent-saved');
   if(dispatchError&&p===dailyPath+'/dispatches')throw dispatchError;
   return {workflow_run_id:8,html_url:'https://github.com/urm759/pokeka-serch/actions/runs/8'};
  }});
  return {run,calls};
 }
 const store=storage(),{run,calls}=runner(store);
 for(const [nominal,slot] of [[morning,'morning'],[evening,'evening']]){
  for(const time of [nominal,nominal+grace-1,nominal+grace]){
   assert.equal((await run(time)).daily.reason,'within-grace-period');
  }
  const sent=await run(nominal+grace+1);
  assert.equal(sent.targetWorkflow,'daily-fast-update.yml');
  assert.equal(sent.daily.key,`2026-12-11-${slot}`);
  assert.equal(sent.dispatchedRunId,8);
  assert.equal(sent.sourceAcquisitions,0);
  assert.deepEqual(calls.at(-1).body,{ref:'main',return_run_details:true,inputs:{slot}});
  assert.equal((await run(nominal+grace+900000)).daily.reason,'daily-dispatch-accepted');
 }
 assert.equal(calls.filter(x=>x.path.startsWith(dailyPath+'/runs?')).length,2);
 assert.equal(calls.filter(x=>x.method==='POST').length,2);
 assert.equal((await store.get('state')).lastDispatchAt,undefined,'Daily leaves Priority/Watch cooldown alone');
 assert(calls.some(x=>new URL('https://example.test'+x.path).searchParams.get('created')==='>=2026-12-10T19:30:00Z'));

 for(const status of ['queued','in_progress','completed']){
  const existing=runner(storage(),{dailyRuns:[{...fixture,status}]});
  assert.equal((await existing.run(morning+hour)).daily.reason,'daily-already-created');
  assert(!existing.calls.some(x=>x.method==='POST'));
 }
 for(const existingRun of [
  {...fixture,event:'workflow_dispatch',display_title:'Daily Fast Update [slot morning]'},
  {...fixture,display_title:'Daily Fast Update'},
 ])assert.equal((await runner(storage(),{dailyRuns:[existingRun]}).run(morning+hour)).daily.reason,'daily-already-created');
 const unrelated=runner(storage(),{dailyRuns:[{...fixture,display_title:`Daily Fast Update [cron ${refs.evening}]`},
  {...fixture,event:'workflow_dispatch',display_title:'Daily Fast Update'}]});
 assert.equal((await unrelated.run(morning+hour)).targetWorkflow,'daily-fast-update.yml');
 const pending=runner(storage(),{live:[{...fixture,status:'in_progress'}]});
 assert.equal((await pending.run(morning+hour)).reason,'existing-cloud-run-pending');
 assert(!pending.calls.some(x=>x.method==='POST'));
 const full=runner(storage(),{total:101});
 assert.equal((await full.run(morning+hour)).daily.reason,'daily-inventory-incomplete');
 assert(!full.calls.some(x=>x.method==='POST'));

 for(const dispatchError of [Error('response uncertain'),Object.assign(Error('denied'),{httpStatus:403})]){
  const failing=runner(storage(),{dispatchError});
  assert.equal((await failing.run(morning+hour)).status,'failed');
  assert.equal((await failing.run(morning+hour+1)).daily.reason,dispatchError.httpStatus?'held':'backoff');
  assert.equal((await failing.run(morning+3*hour)).daily.reason,dispatchError.httpStatus?'held':'daily-dispatch-intent-saved');
  assert.equal(failing.calls.filter(x=>x.method==='POST').length,1);
  assert.equal((await failing.run(morning+4*hour,env,2*hour)).targetWorkflow,'priority-price-refresh.yml');
 }
 const priority=runner(storage());
 assert.equal((await priority.run(morning+hour,env,2*hour)).targetWorkflow,'priority-price-refresh.yml');
 assert.equal((await priority.run(morning+hour+900000)).targetWorkflow,'daily-fast-update.yml');
 console.log('PASS Daily grace in both JST slots, one intent, existing runs, shared writer gate, uncertain response, hold and Priority precedence');
}

async function testDailyWorkflow() {
 const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/daily-fast-update.yml'),'utf8');
 const jobIf=job=>jobProperty(workflow,job,'if').replace(/^\$\{\{\s*|\s*\}\}$/g,'');
 const envExpression=name=>workflow.match(new RegExp(name+': \\$\\{\\{ (.*) \\}\\}'))[1];
 const evaluate=(expr,context)=>vm.runInNewContext(expr,{cancelled:()=>false,...context},{timeout:1000});
 const title=workflow.match(/^run-name: >-\r?\n +Daily Fast Update\$\{\{([\s\S]*?)\}\}/m)[1];
 const format=(pattern, value)=>pattern.replace('{0}',value);
 assert.equal(jobProperty(workflow,'update','needs'),'daily_slot');
 assert.match(workflow,/DAILY_SCHEDULE: \$\{\{ github\.event\.schedule \}\}/);
 assert.match(workflow,/DAILY_SLOT: \$\{\{ inputs\.slot \}\}/);
 assert.match(workflow,/run: node work\/claim_daily_slot\.js/);

 const sha='a'.repeat(40),claims=new Map();
 let runId=0,storeRequests=0;
 async function run({event,schedule='',input='',createdAt,expectedKey,expectedScan,priorGate,attempt='1',creationFails=false}) {
  const github={event_name:event,event:{schedule},run_attempt:attempt,ref_name:'main'};
  const inputs={slot:input};
  const context={github,inputs};
  const suffix=event==='schedule'?` [cron ${schedule}]`:input?` [slot ${input}]`:'';
  assert.equal(evaluate(title,{...context,format}),suffix);
  const gate=evaluate(jobIf('daily_slot'),context);
  const id=++runId;
  const env={GITHUB_EVENT_NAME:event,DAILY_SCHEDULE:schedule,DAILY_SLOT:input,GITHUB_REPOSITORY:'fixture/repo',
   GITHUB_REF:'refs/heads/main',GITHUB_RUN_ID:String(id),GITHUB_SHA:sha,GH_TOKEN:'test-token'};
  const request=async(url,init)=>{
   assert(gate,'slotless manual calls no claim API');
   const endpoint=new URL(url).pathname;
   if(endpoint.endsWith(`/actions/runs/${id}`))return Response.json({id,event,head_branch:'main',created_at:createdAt});
   if(endpoint.endsWith('/git/refs')){
    const {ref}=JSON.parse(init.body);
    assert.equal(ref,`refs/tags/daily-slots/${expectedKey}`);
    if(claims.has(ref))return new Response(null,{status:422});
    const marker={ref,object:{sha}};
    claims.set(ref,marker);
    if(creationFails)throw Error('response lost after ref creation');
    return Response.json(marker,{status:201});
   }
   assert(endpoint.endsWith(`/git/ref/tags/daily-slots/${expectedKey}`));
   return Response.json(claims.get(`refs/tags/daily-slots/${expectedKey}`));
  };
  let daily_slot=priorGate||{result:'skipped',outputs:{}};
  if(gate&&!priorGate){
   try{
    const {acquire}=await claimDailySlot(env,request);
    daily_slot={result:'success',outputs:{acquire:String(acquire),attempt}};
   }catch(error){
    if(!creationFails)throw error;
    daily_slot={result:'failure',outputs:{}};
   }
  }
  assert.equal(evaluate(envExpression('FAST_DEEP_SCAN'),context),expectedScan);
  assert.equal(evaluate(envExpression('MAGI_DAILY'),context),'1','PR #249 still admits magi on either actual run');
  const before=storeRequests;
  if(evaluate(jobIf('update'),{...context,needs:{daily_slot}}))storeRequests++;
  return {requests:storeRequests-before,gate:daily_slot};
 }
 const morningDispatch={event:'workflow_dispatch',input:'morning',createdAt:'2026-12-10T20:07:00Z',expectedKey:'2026-12-11-morning',expectedScan:'1'};
 const eveningSchedule={event:'schedule',schedule:'0 8 * * *',createdAt:'2026-12-11T20:05:00Z',expectedKey:'2026-12-11-evening',expectedScan:'0'};
 const first=await run(morningDispatch);
 assert.equal(first.requests,1);
 assert.equal((await run({...morningDispatch,event:'schedule',schedule:'30 19 * * *',input:'',createdAt:'2026-12-11T04:12:00Z'})).requests,0);
 assert.equal((await run({...morningDispatch,priorGate:first.gate,attempt:'2'})).requests,0);
 assert.equal((await run(eveningSchedule)).requests,1);
 assert.equal((await run({...eveningSchedule,event:'workflow_dispatch',schedule:'',input:'evening'})).requests,0);
 const nextDay={...morningDispatch,createdAt:'2026-12-11T20:07:00Z',expectedKey:'2026-12-12-morning'};
 assert.equal((await run({...nextDay,creationFails:true})).requests,0);
 assert.equal((await run(nextDay)).requests,0);
 assert.equal((await run({event:'workflow_dispatch',expectedScan:'1'})).requests,1);
 const nextSlot={...nextDay,createdAt:'2026-12-12T20:07:00Z',expectedKey:'2026-12-13-morning'};
 const simultaneous=await Promise.all([
  run(nextSlot),
  run({...nextSlot,event:'schedule',schedule:'30 19 * * *',input:''}),
 ]);
 assert.deepEqual(simultaneous.map(result=>result.requests).sort(),[0,1]);
 assert.deepEqual(await claimDailySlot({GITHUB_EVENT_NAME:'workflow_dispatch'},()=>assert.fail('regular manual dispatch must bypass the API')),{acquire:true});
 console.log('PASS Daily workflow gate: both duplicate orders and failed-attempt reuse make 0 source calls, independent JST days, scan parity and normal manual runs');
}
