const fs=require('node:fs'),path=require('node:path'),lineage=require('./publication_lineage');
function decide(root,now=Date.now()){
  const read=f=>{try{return JSON.parse(fs.readFileSync(path.join(root,f),'utf8'));}catch{return {};}};
  let saved;
  try{saved=lineage.verify(root);if(!saved)return {mode:'rebuild',reason:'保存済み集計の版根拠なし・取得前に再検証'};}
  catch(error){return {mode:'rebuild',reason:error.message};}
  if(require('./stock_history_statistics').needsReconcile(root))return {mode:'rebuild',reason:'在庫純増減の要約版が旧版。保存履歴を再集計し、新規取得と確認日時の更新はしない'};
  if(saved.reuseInputs&&saved.reuseInputs!==lineage.reuseInputs(root))return {mode:'rebuild',reason:'保存原票・平均・費用・計算入力が変更済み。再取得せず先に集計/公開を復旧'};
  const prior=read('data/priority-price-execution.json');
  const gate={...require('./price_refresh_gate').decision(prior,now,true),previousRefreshExecutionStartedAt:prior.startedAt||null,evaluatedAt:new Date(now).toISOString()};
  if(gate.allowed)return {mode:'acquire',reason:gate.reason,acquisitionGate:gate};
  const bank=read('data/shop-buyback-summary.json').shops?.torecabank;
  const slots=require('./torecabank_slots');
  if(bank && Number.isFinite(gate.ageMs) && gate.ageMs>=0 && slots.due(bank,now)
    && require('./buyback_hold_review').canAttempt(bank,now,false,'torecabank')) {
    return {mode:'bank-only',slot:slots.slotAt(now),reason:'共通更新の待機中にトレカバンクの未試行枠を確認',acquisitionGate:gate};
  }
  return saved.generationCode===lineage.generationCode(root)
    ?{mode:'reuse',reason:'取得なし・原票と生成コードは同一。必須検証は維持し全件再集計/再測定/補完受領証を省略',acquisitionGate:gate}
    :{mode:'rebuild',reason:'生成コードの変更または旧版。保存原票だけ再集計・新規通信なし',acquisitionGate:gate};
}
async function dailyParentAcquired({eventName, eventPath, repository, token, request=fetch}){
  if(eventName!=='workflow_run')return true;
  const parent=JSON.parse(fs.readFileSync(eventPath,'utf8')).workflow_run;
  // Slot-gated parents: timer runs and wake-up dispatches that carry a slot (title '[slot morning|evening]').
  const gated=parent?.event==='schedule'||(parent?.event==='workflow_dispatch'&&/\[slot (morning|evening)\]$/.test(parent.display_title||''));
  if(parent?.name!=='Daily Fast Update'||!gated)return true;
  // A successful slot gate plus a skipped update also concludes as success.
  // Require the current attempt's real update before its Watch can acquire.
  if(!/^[\w.-]+\/[\w.-]+$/.test(repository||'')||!/^\d+$/.test(String(parent.id))
    ||!/^\d+$/.test(String(parent.run_attempt)))return false;
  try{
    const url=`https://api.github.com/repos/${repository}/actions/runs/${parent.id}/attempts/${parent.run_attempt}/jobs?per_page=100`;
    const response=await request(url,{redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(token&&{Authorization:`Bearer ${token}`})}});
    if(!response.ok)return false;
    const {jobs}=await response.json();
    return Array.isArray(jobs)&&jobs.some(job=>String(job.run_id)===String(parent.id)&&job.name==='update'
      &&job.steps?.some(step=>step.name==='Run deterministic delta update'&&['success','failure'].includes(step.conclusion)));
  }catch{return false;}
}

async function plan(root, runtime, now=Date.now()){
  if(!await dailyParentAcquired(runtime))return {mode:'reuse',reason:'Daily の取得開始を確認できないため補完取得をスキップ'};
  return decide(root,now);
}

if(require.main===module){
  const {GITHUB_EVENT_NAME:eventName,GITHUB_EVENT_PATH:eventPath,GITHUB_REPOSITORY:repository,GITHUB_OUTPUT:output,GH_TOKEN:token}=process.env;
  plan(path.join(__dirname,'..'),{eventName,eventPath,repository,token}).then(result=>{
    if(output)fs.appendFileSync(output,'mode='+result.mode+'\n');
    console.log(JSON.stringify(result));
  }).catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={decide,plan};
