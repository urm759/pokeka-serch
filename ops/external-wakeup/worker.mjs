import policy from '../../work/cloud_wakeup_policy.js';
import dailySlots from '../../work/daily_slots.js';
const REPO='urm759/pokeka-serch',HOUR=3600000;

async function planDaily(request, state, result, now) {
 const slot=dailySlots.latestSlot(now);
 const daily=result.daily={slot:slot.name,key:slot.key,nominalAt:new Date(slot.nominal).toISOString()};
 if(now<=slot.nominal+dailySlots.GRACE){daily.reason='within-grace-period';return false;}
 if(state.held||Date.parse(state.nextAttemptAt)>now){
  daily.reason=state.held?'held':'backoff';daily.lastFailure=state.lastFailure;daily.nextAttemptAt=state.nextAttemptAt;return false;
 }
 const previous=state.slots?.[slot.key];
 if(previous){daily.reason=previous.reason;daily.runId=previous.runId;return false;}

 result.stage='daily-inventory';
 const created=encodeURIComponent('>='+daily.nominalAt.replace('.000Z','Z'));
 const path='/actions/workflows/'+dailySlots.WORKFLOW+'/runs?branch=main&created='+created+'&per_page=100';
 const inventory=await request('GET',path);
 if(!Array.isArray(inventory?.workflow_runs)||!Number.isInteger(inventory.total_count)){
  throw Object.assign(Error('Daily run inventory schema mismatch'),{terminal:true,endpoint:path});
 }
 const runs=inventory.workflow_runs;
 if(runs.length>=100||inventory.total_count!==runs.length){daily.reason='daily-inventory-incomplete';return false;}
 if(runs.some(run=>run.head_branch!=='main'||!Number.isFinite(Date.parse(run.created_at))
  ||typeof run.display_title!=='string'||typeof run.event!=='string')){
  throw Object.assign(Error('Daily run identity unconfirmed'),{terminal:true,endpoint:path});
 }
 const existing=runs.find(run=>dailySlots.runMatchesSlot(run,slot));
 state.slots=Object.fromEntries(Object.entries(state.slots||{}).slice(-13));
 if(existing){
  daily.reason='daily-already-created';daily.runId=existing.id;
  state.slots[slot.key]={reason:daily.reason,runId:existing.id,at:result.at};return false;
 }
 daily.reason='daily-missing-after-grace';
 return true;
}

export async function tick({env,storage,now=Date.now(),scheduledAt=now,request}){
 const next=(Math.floor((now-7*60000)/(15*60000))+1)*15*60000+7*60000;
 const result={at:new Date(now).toISOString(),scheduledAt:new Date(scheduledAt).toISOString(),cronNominalAt:new Date(Math.floor(scheduledAt/60000)*60000).toISOString(),scheduledEventDelayMs:now-scheduledAt,nextCheckAt:new Date(next).toISOString(),sourceAcquisitions:0,llmCalls:0,codexCalls:0};
 if(env.ENABLED!=='true')return {...result,status:'disabled'};
 const state=await storage.get('state')||{};
 // workerd rejects redirect:"error" before making a request. Recover only
 // that pre-dispatch legacy transport backoff, never authentication holds or
 // a saved dispatch intent. Preserve the failed attempt and original deadline.
 if(!state.held&&!state.lastDispatchAt&&state.transportRevision!=='manual-no-follow-v1'
   &&Date.parse(state.nextAttemptAt)>now&&state.lastFailure?.stage==='github-inventory'
   &&state.lastFailure?.errorType==='TypeError'&&state.lastFailure?.endpoint==='/actions/workflows/priority-price-refresh.yml/runs?per_page=1'){
  result.backoffRecovery={reason:'legacy-redirect-option-rejected-before-dispatch',previousNextAttemptAt:state.nextAttemptAt,previousFailure:state.lastFailure};
  state.transportMigration={...result.backoffRecovery,at:result.at};state.nextAttemptAt=null;
 }
 state.transportRevision='manual-no-follow-v1';
 const save=async()=>{state.lastCheck={...result};state.history=[...(state.history||[]),{...result}].slice(-672);await storage.put('state',state);};
 if(state.held||Date.parse(state.nextAttemptAt)>now){result.status=state.held?'held':'backoff';result.reason=state.lastFailure?.reason||'previous-failure-awaiting-review';result.lastFailure=state.lastFailure||null;result.nextAttemptAt=state.nextAttemptAt||null;await save();return result;}
 let targetState=state;
 try{
  if(!env.GH_ACTIONS_TOKEN&&!request)throw Object.assign(Error('Missing Actions secret'),{terminal:true});
  request||=async(method,endpoint,body)=>{
   let r;try{r=await fetch('https://api.github.com/repos/'+REPO+endpoint,{method,redirect:'manual',headers:{'User-Agent':'pokeka-independent-non-ai-wakeup',Accept:'application/vnd.github+json',Authorization:'Bearer '+env.GH_ACTIONS_TOKEN,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});}catch(error){error.endpoint=endpoint;throw error;}
   if(!r.ok){const e=Error('GitHub HTTP '+r.status);e.httpStatus=r.status;e.endpoint=endpoint;e.terminal=r.status>=300&&r.status<400;throw e;}
   return r.status===204?null:r.json();
  };
  // Completed run history fills 100 rows quickly. Query the latest Priority
  // directly and all live statuses separately, so older pending writers cannot
  // disappear behind a full page of completed runs.
  let stageStarted=Date.now();result.stage='github-inventory';const inventory=await policy.inventory(request);result.inventoryMs=Date.now()-stageStarted;if(!inventory.complete){result.status=inventory.reason;await save();return result;}
  const runs=inventory.runs;
  stageStarted=Date.now();result.stage='pending-evidence';result.pendingAudit=await policy.inspectPending(runs,request,now,state.pendingEvidence||[]);result.pendingEvidenceMs=Date.now()-stageStarted;state.pendingEvidence=result.pendingAudit;
  const directPriority=env.DIRECT_PRIORITY==='true';
  const decision=policy.plan(runs,state,now,result.pendingAudit,{directPriority});Object.assign(result,decision);
  let workflow,inputs;
  if(decision.due)workflow=directPriority?'priority-price-refresh.yml':'watch-data-health.yml';
  // Keep the existing writer gate and give the existing Priority/Watch decision
  // precedence. Daily dispatch bookkeeping never consumes its cooldown.
  else if(env.DAILY_WAKEUP==='true'&&!decision.blockingRunIds.length){
   targetState=state.daily??={};
   if(await planDaily(request,targetState,result,now)){
    workflow=dailySlots.WORKFLOW;inputs={slot:result.daily.slot};
    result.due=true;result.reason=result.daily.reason;
   }
  }
  if(workflow){
   result.targetWorkflow=workflow;
   const daily=result.daily;
   targetState.lastDispatchAt=result.at;
   targetState.lastRequestId=daily?'cloud-wakeup-daily-'+daily.key:'cloud-wakeup-'+new Date(scheduledAt).toISOString();
   result.status='dispatch-intent';result.requestId=targetState.lastRequestId;
   if(daily)targetState.slots[daily.key]={reason:'daily-dispatch-intent-saved',at:result.at,requestId:result.requestId};
   await save();
   inputs??={timer_scheduled_at:result.scheduledAt,timer_request_id:result.requestId};
   stageStarted=Date.now();result.stage='dispatch-request';const dispatched=await request('POST','/actions/workflows/'+workflow+'/dispatches',{ref:'main',return_run_details:true,inputs});result.dispatchMs=Date.now()-stageStarted;result.dispatchAcceptedAt=new Date().toISOString();
   if(/^\d+$/.test(String(dispatched?.workflow_run_id))&&dispatched.html_url==='https://github.com/'+REPO+'/actions/runs/'+dispatched.workflow_run_id){result.dispatchedRunId=dispatched.workflow_run_id;result.dispatchedRunUrl=dispatched.html_url;targetState.lastDispatchedRun={id:result.dispatchedRunId,url:result.dispatchedRunUrl,requestId:result.requestId};}
   if(daily){
    const record=targetState.slots[daily.key];
    record.reason='daily-dispatch-accepted';record.acceptedAt=result.dispatchAcceptedAt;
    if(result.dispatchedRunId)record.runId=result.dispatchedRunId;
   }
   result.status='dispatch-accepted-awaiting-execution';
  }else result.status='not-dispatched';
 }catch(error){
  result.status='failed';result.reason=error.httpStatus?'GitHub HTTP '+error.httpStatus:error.terminal?'Configuration/schema review required':'Network/response uncertain; persisted intent and cooldown retained';
  result.errorType=String(error.name||'Error').slice(0,80);result.endpoint=error.endpoint||null;
  targetState.lastFailure={at:result.at,reason:result.reason,stage:result.stage,errorType:result.errorType,endpoint:result.endpoint};
  if(error.terminal||[401,403,404,422].includes(error.httpStatus))targetState.held=true;
  else targetState.nextAttemptAt=new Date(now+HOUR).toISOString();
 }
 await save();return result;
}
export class WakeState {
 constructor(state,env){this.state=state;this.env=env;}
 async fetch(request){
  if(request.method!=='POST'||new URL(request.url).pathname!=='/tick')return new Response('Not found',{status:404});
  const {scheduledAt}=await request.json();if(!Number.isFinite(scheduledAt)||scheduledAt>Date.now()+60000)return new Response('Invalid clock',{status:400});
  return this.state.blockConcurrencyWhile(async()=>Response.json(await tick({env:this.env,storage:this.state.storage,scheduledAt})));
 }
}
export default {
 fetch(){return new Response('No public trigger',{status:404});},
 async scheduled(event,env){
  if(env.ENABLED!=='true'){console.log(JSON.stringify({status:'disabled',llmCalls:0,codexCalls:0}));return;}
  const id=env.WAKE_STATE.idFromName(REPO),r=await env.WAKE_STATE.get(id).fetch('https://internal/tick',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scheduledAt:event.scheduledTime})});
  if(!r.ok)throw Error('Wake state error '+r.status);console.log(await r.text());
 }
};
