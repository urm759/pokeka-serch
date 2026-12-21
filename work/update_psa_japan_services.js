const fs = require('node:fs'), path = require('node:path');
const model = require('../psa-plan-model');
const {atomicWrite, classify, failure, eligible} = require('./acquisition_retry');
const OUTPUT = path.join(__dirname,'../data/psa-japan-services.json');
const URL = 'https://www.psacard.com/ja-JP/services/trad';
function retryState(previous){
  return previous.retry || (previous.checkStatus==='failed'&&previous.checkError
    ?failure({},Error(previous.checkError),Date.parse(previous.lastAttemptAt)||Date.now()):null);
}
async function main() {
  const at = new Date().toISOString();
  const previous = fs.existsSync(OUTPUT) ? JSON.parse(fs.readFileSync(OUTPUT,'utf8')) : {};
  const retry=retryState(previous);
  if(!eligible(retry)){
    // A held fee source is not a new network attempt or a successful price check.
    console.log(JSON.stringify({completionStatus:retry.held?'manual-wait':'retry-wait',held:!!retry.held,waiting:true,httpRequests:0,
      reason:retry.reason,nextRetryAt:retry.nextRetryAt,resumeCondition:retry.resumeCondition,
      lastActualAttemptAt:previous.lastAttemptAt,previousFailureRetained:true}));return;
  }
  const previousBulk = previous.plans?.find(p => p.id === "bulk");
  const {membershipRequired, membershipAnnualFee, minCardsPerSubmission, maxCardsPerMonth, submissionConditions} = previousBulk || {};
  const bulkTerms = {membershipRequired, membershipAnnualFee, minCardsPerSubmission, maxCardsPerMonth, submissionConditions};
  const verified = plan => ({...(plan.id === "bulk" ? bulkTerms : {}), ...plan, verifiedAt:at, verificationMethod:"official-direct", validationStatus:"valid"});
  let parsed;
  try {
    const response = await fetch(URL,{headers:{'user-agent':'Mozilla/5.0 PSA-Japan-plan-monitor'},signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error(`PSA Japan HTTP ${response.status}`);
    const html = await response.text();
    if (/just a moment|verify you are human|cf-chl-/i.test(html)) throw new Error('PSA Japan Cloudflare・正規認証待ち');
    parsed = model.parse(html);
    if (parsed.some(p=>!p.plan)) throw new Error('PSA Japan format: '+parsed.filter(p=>!p.plan).map(p=>p.name+':'+p.reason).join('／'));
    const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
    const valueSuspended = /バリュー[^。\n]{0,100}受付[^。\n]{0,50}停止/.test(html);
    const inherited=Object.values(previous.announcedPlans||{}).filter(p=>!parsed.some(r=>r.id===p.id));
    const plans = [...parsed.map(p=>verified(p.plan)), ...inherited];
    if (valueSuspended && !plans.some(plan => plan.id === 'value')) {
      const lastValue = model.planById(previous, 'value');
      if (lastValue) plans.push(lastValue);
    }
    const value = {...previous,updatedAt:date,checkedAt:date,verifiedAt:at,lastAttemptAt:at,checkStatus:'success',fetchMethod:'official-direct',sourceUrl:URL,
      plans: plans.map(plan => valueSuspended && plan.id === 'value' ? {...plan, available:false} : plan),
      suspendedPlans: valueSuspended ? ['バリュー'] : []};
    atomicWrite(OUTPUT,value,0); console.log(JSON.stringify({completionStatus:'success',acquired:parsed.length,updated:parsed.length}));
  } catch(error) {
    // An unavailable table cannot remove a previously verified plan or introduce an unlisted optional one.
    const retained = [...(previous.plans || []), ...Object.values(previous.announcedPlans || {})];
    const definitions = new Map([
      ...model.definitions.filter(([id]) => id !== 'bulk'),
      ...retained.map(p => [p.id,p.name]),
      ...(parsed || []).map(p => [p.id,p.name]),
    ]);
    const plans = [...definitions].map(([id,name])=>{
      const old = retained.find(p=>p.id===id), candidate=parsed?.find(p=>p.id===id);
      if (candidate?.plan) return verified(candidate.plan);
      const reason = candidate?.reason || model.problem(old);
      return {...old,id,name,...(reason ? {validationStatus:'held',validationReason:reason} : {})};
    });
    atomicWrite(OUTPUT,{...previous,plans,lastAttemptAt:at,checkStatus:'failed',checkError:error.message,
      failureKind:classify(error).kind,retry:failure(previous.retry,error,Date.parse(at)),fetchMethod:'official-direct-no-bypass'},0);
    console.error('PSA Japan refresh failed; previous verified values retained: '+error.message);
    process.exitCode=1;
  }
}
if(require.main===module)main();
module.exports={main,retryState};
