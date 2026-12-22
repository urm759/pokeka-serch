importScripts('core.js');
const C=GemRateCollector,KEY='collector',BASE='https://urm759.github.io/pokeka-serch/';
let running=false;
const get=async()=>((await chrome.storage.local.get(KEY))[KEY]||{enabled:false,sets:{},checks:[]});
const save=state=>chrome.storage.local.set({[KEY]:state});
const alarm=()=>chrome.alarms.create('gemrate-tick',{periodInMinutes:1});
async function config(){
  const read=async f=>{let r;try{r=await fetch(BASE+f,{credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});}catch(e){e.temporary=true;throw e;}if(!r.ok){const e=Error('公開設定HTTP '+r.status);e.temporary=r.status===429||r.status>=500;throw e;}return r.json();};
  const value=await read('data/gemrate-collector-config.json');
  const digest=async targets=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(targets))))).map(b=>b.toString(16).padStart(2,'0')).join('');
  if(await digest(value.targets)!==value.version)throw Error('公開取得設定の版ハッシュ不一致');
  const expansion=value.advancedExpansion??value.weeklyExpansion??value.expansion;
  if(!expansion)return value;
  const targets=C.withExpansion(value.targets,expansion.targets);
  if(await digest(targets)!==expansion.version)throw Error('公開取得設定の版ハッシュ不一致');
  return {schema:value.schema,version:expansion.version,targets};
}
async function synchronize(state){const at=new Date().toISOString(),value=await config();C.applyConfig(state,value,at);await save(state);return state;}
async function jsonReceipt(job,download=null){
  const state=await get();
  const receipt={version:1,kind:'gemrate-normal-csv-v1',jobId:job.id,setCode:job.set.setCode,page:job.page,decision:job.decision,...(state.configVersion&&state.configSyncedAt?{collectorConfig:{version:state.configVersion,targetCount:state.config?.length,syncedAt:state.configSyncedAt,setCodes:state.config?.map(s=>s.setCode)}}:{}),...(job.exportIntent?{exportIntent:job.exportIntent}:{}),download:download?{id:download.id,url:download.url,referrer:download.referrer,startTime:download.startTime,endTime:download.endTime,state:download.state,fileSize:download.fileSize}:null};
  await writeReceipt(receipt);
}
async function writeReceipt(receipt){
  const url='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(receipt)),filename='GemRate-Auto/pending/'+receipt.jobId+'/receipt.json';
  const old=(await chrome.storage.local.get('receiptIntents')).receiptIntents||{};
  const intents=Object.fromEntries(Object.entries(old).filter(([,r])=>Date.now()-r.at<86400000));
  intents[receipt.jobId]={url,filename,at:Date.now()};
  await chrome.storage.local.set({receiptIntents:intents});
  await chrome.downloads.download({url,filename,saveAs:false,conflictAction:'uniquify'});
}
async function finish(state,job,download=null){
  await jsonReceipt(job,download);
  const old=state.sets[job.set.setCode]||{};
  const next=state.sets[job.set.setCode]={...old,checkedAt:job.page.checkedAt,checkedDay:C.day(job.page.checkedAt),sourceDate:job.page.updated,totals:job.page.setTotals,...(download?{exportedDate:job.page.updated}:{})};
  if(C.nameMismatch(old.hold)){
    next.holdHistory=[...(old.holdHistory||[]),{...old.hold,resolvedAt:job.page.checkedAt,resolution:'exact-option-matched'}];
    delete next.hold;
  }
  delete next.expansionFailure;
  delete next.expansionRetryStartedAt;
  if(download?.state==='complete'&&download.fileSize>0&&C.bindingMatches(download,job)){
    state.exportBindingVersion=chrome.runtime.getManifest().version;
    if(old.hold?.stage==='csv-receipt'){
      next.holdHistory=[...(old.holdHistory||[]),{...old.hold,resolvedAt:new Date().toISOString(),resolution:'new-exact-bound-download-complete',newJobId:job.id}];delete next.hold;
    }
  }
  // Complete a job started before the version that reserved the slot at launch.
  if(job.startedAt===undefined&&C.usesNewSetSlot(job.set,old))state.newSetDay=C.day(new Date(job.openedAt).toISOString());
  state.checks=[...(state.checks||[]),{set:job.set.setCode,at:job.page.checkedAt,sourceDate:job.page.updated,csv:Boolean(download),newDate:job.decision.newSourceDate}].slice(-100);
  state.active=null;state.nextAllowedAt=Date.now()+60000;await save(state);await chrome.tabs.remove(job.tabId).catch(()=>{});
}
async function hold(state,job,reason,setOptions){
  const at=new Date().toISOString(),stage=job.exportRequestedAt?'csv-receipt':'provider-check',old=state.sets[job.set.setCode]||{};
  const temporary=!job.exportRequestedAt&&C.temporaryProviderError(reason);
  const failure={at,stage,reason},defer=C.isNewExpansion(job.set,old)&&(temporary||C.nameMismatch(failure));
  if(defer){
    const {hold,...rest}=old;
    state.sets[job.set.setCode]={...rest,expansionFailure:{...failure,startedAt:job.startedAt},
      ...(hold?{holdHistory:[...(old.holdHistory||[]),hold]}:{})};
  }else{
    state.sets[job.set.setCode]={...old,...(temporary?{retryAt:Date.now()+3600000,attemptDay:C.day(at),attempts:(old.attemptDay===C.day(at)?old.attempts||0:0)+1}:{...(old.hold?{holdHistory:[...(old.holdHistory||[]),old.hold]}:{}),hold:failure})};
  }
  await writeReceipt({version:1,kind:'gemrate-source-hold-v1',jobId:job.id,setCode:job.set.setCode,url:job.set.url,at,stage,reason,temporary,
    ...(setOptions&&C.nameMismatch(failure)&&C.sameOptionsPage(setOptions.url,job.set)?{setOptions}:{})}).catch(()=>{});
  state.active=null;state.nextAllowedAt=Date.now()+60000;await save(state);await chrome.tabs.remove(job.tabId).catch(()=>{});
}
async function inspect(state,job){
  const result=await chrome.scripting.executeScript({target:{tabId:job.tabId},func:C.readPage,args:[
    job.set.provisional||job.set.printedSetCode?job.set.set:null,job.set.year
  ]});const page=result[0]?.result;
  if(page?.error==='page-not-ready'&&Date.now()-job.openedAt<60000)return;
  // A rendered dropdown can establish a missing option even when no grid loads.
  const missingOption=page?.setOptions&&C.sameOptionsPage(page.setOptions.url,job.set)
    &&!page.setOptions.names.includes(job.set.set);
  if(!page||page.error&&!missingOption)throw Error(page?.error||'ページ確認失敗');
  let decision;
  try{decision=C.decide(job.set,state.sets[job.set.setCode],page,{testExport:job.testExport,bindingVerified:state.exportBindingVersion===chrome.runtime.getManifest().version});}
  catch(error){error.setOptions=page.setOptions;throw error;}
  job.page=page;job.decision=decision;
  if(!decision.exportCsv){await finish(state,job);return;}
  // Persist intent before clicking once. A timeout/restart never re-clicks an uncertain export.
  job.exportRequestedAt=new Date().toISOString();job.bindingRequired=true;state.active=job;await save(state);
  const clicked=await chrome.scripting.executeScript({target:{tabId:job.tabId},func:C.clickExportOnce,args:[page.url]});
  const latest=await get();if(latest.active?.id!==job.id)throw Error('CSV出力ジョブが変更');
  latest.active.exportIntent=clicked[0]?.result;await save(latest);
}
async function tick(){
  if(running)return;running=true;
  try{
    const state=await get();if(!state.enabled)return;state.runtimeVersion=chrome.runtime.getManifest().version;
    C.repairReader(state,new Date().toISOString());
    if(state.active){const job=state.active;
      if(job.exportRequestedAt){
        if(job.downloadId!=null){const rows=await chrome.downloads.search({id:job.downloadId});const d=rows[0];if(d?.state==='complete'){if(!d.filename.replaceAll('\\','/').endsWith('/GemRate-Auto/pending/'+job.id+'/export.csv'))throw Error('CSV保存先が競合');await finish(state,job,d);return;}if(d?.state==='interrupted')throw Error('CSVダウンロード中断');}
        if(Date.now()-Date.parse(job.exportRequestedAt)>120000)throw Error('CSV受領根拠未確認・再クリックしない');return;
      }
      if(Date.now()-job.openedAt>90000)throw Error('公開ページ読込期限超過');await inspect(state,job);return;
    }
    if(Date.now()<(state.nextAllowedAt||0))return;
    if(C.configDue(state,new Date().toISOString()))await synchronize(state);
    const at=new Date().toISOString(),set=C.choose(state.config,state,at);if(!set)return;
    C.startAttempt(state,set,at);await save(state);
    const tab=await chrome.tabs.create({url:set.url,active:false});state.active={id:crypto.randomUUID(),set,tabId:tab.id,openedAt:Date.now(),startedAt:at,testExport:false};await save(state);
  }catch(e){const state=await get();if(state.active)await hold(state,state.active,e.message,e.setOptions);else{if(e.temporary)state.nextAllowedAt=Date.now()+3600000;else state.enabled=false;state.error={at:new Date().toISOString(),reason:e.message};await save(state);}}
  finally{running=false;}
}
chrome.downloads.onDeterminingFilename.addListener((item,suggest)=>{
  (async()=>{
    const intents=(await chrome.storage.local.get('receiptIntents')).receiptIntents||{},receipt=C.receiptFilename(item,intents);
    if(receipt){suggest({filename:receipt,conflictAction:'uniquify'});return;}
    let state=await get(),job=state.active;
    // The normal anchor event and script result may arrive in either order.
    // Only wait for an active GemRate blob, never scan other downloads.
    const candidate=job?.exportRequestedAt&&job.downloadId==null&&String(item.url).startsWith('blob:https://www.gemrate.com/')&&/\.csv$/i.test(item.filename||'')&&Date.parse(item.startTime)>=Date.parse(job.exportRequestedAt)-1000&&Date.parse(item.startTime)<=Date.parse(job.exportRequestedAt)+120000;
    const deadline=Date.now()+4000;
    while(candidate&&!job.exportIntent&&!C.claim(item,job)&&Date.now()<deadline){await new Promise(r=>setTimeout(r,50));state=await get();if(state.active?.id!==job.id){suggest();return;}job=state.active;}
    if(!C.claim(item,job)){suggest();return;}
    job.downloadId=item.id;await save(state);suggest({filename:'GemRate-Auto/pending/'+job.id+'/export.csv',conflictAction:'uniquify'});
  })().catch(()=>suggest());return true;
});
chrome.downloads.onChanged.addListener(delta=>{if(delta.state)void tick();});
chrome.tabs.onUpdated.addListener((id,change)=>{if(change.status==='complete')void get().then(s=>{if(s.active?.tabId===id)void tick();});});
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='gemrate-tick')void tick();});
chrome.runtime.onStartup.addListener(()=>{void alarm();void tick();});
chrome.runtime.onInstalled.addListener(()=>{void alarm();});
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  (async()=>{
    if(msg.type==='status')return get();
    if(msg.type==='sync-config'){
      const activeError='実行中の出力を保持・完了後に再同期';
      if(running)throw Error(activeError);
      running=true;
      try{const state=await get();if(state.active)throw Error(activeError);return await synchronize(state);}
      finally{running=false;}
    }
    if(msg.type==='enabled'){
      if(running)throw Error('処理中のため、完了後に初めから操作');
      running=true;
      let state;
      try{state=await get();state.enabled=msg.value===true;await save(state);await alarm();}
      finally{running=false;}
      void tick();return state;
    }
    if(msg.type==='test-one'){
      const activeError='実行中・重複試験を停止';
      if(running)throw Error(activeError);
      running=true;
      try{
        const state=await get();if(state.active)throw Error(activeError);
        const version=chrome.runtime.getManifest().version;
        if(state.testVersions?.includes(version))throw Error('この版の単発試験は受領確認後にのみ再設定');
        await synchronize(state);const set=state.config.filter(s=>s.cards&&(!state.sets[s.setCode]?.hold||state.sets[s.setCode].hold.stage==='csv-receipt')).sort((a,b)=>(a.baselineDate||'').localeCompare(b.baselineDate||''))[0];if(!set)throw Error('確認済み対象なし・アクセス/仕様保留は試験対象外');
        state.attempts||=state.checks||[];
        const testAt=new Date().toISOString();if(!C.hasBudget(state,testAt))throw Error('JSTの取得上限25回に到達');state.testVersions=[...(state.testVersions||[]),version];state.testIntent ||= testAt;state.attempts=[...(state.attempts||[]),{set:set.setCode,at:testAt}].slice(-100);await save(state);state.enabled=true;const tab=await chrome.tabs.create({url:set.url,active:false});state.active={id:crypto.randomUUID(),set,tabId:tab.id,openedAt:Date.now(),testExport:true};await save(state);await alarm();return state;
      }finally{running=false;}
    }
    throw Error('Unknown collector message');
  })().then(reply,e=>reply({error:e.message}));return true;
});
void alarm();
