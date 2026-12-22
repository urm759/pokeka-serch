(function(root){
  const ORIGIN='https://www.gemrate.com',DAY=86400000;
  const day=at=>new Date(Date.parse(at)+9*3600000).toISOString().slice(0,10);
  const validSetCode=code=>typeof code==='string'&&/^[A-Z0-9-]+\+?$/.test(code);
  const normalizedSetName=name=>name.trim().replace(/\s+/g,' ').toLowerCase();
  const pagePath=set=>set.pagePath??'/item-details';
  const yearlyPromoPath='/item-details-advanced';
  const yearlyPromoName='Pokemon Japanese SM-P Promo';
  function validRoute(set){
    if(!validSetCode(set.setCode))return false;
    if(set.printedSetCode===undefined)return pagePath(set)==='/item-details'
      &&!/^SM-P-\d{4}$/.test(set.setCode)&&set.set!==yearlyPromoName;
    return set.printedSetCode==='SM-P'&&set.setCode==='SM-P-'+set.year
      &&[2017,2018,2019].includes(set.year)&&set.denominator===null
      &&set.set===yearlyPromoName&&pagePath(set)===yearlyPromoPath;
  }
  const pageKey=set=>JSON.stringify([set.grader,set.language,set.year,set.set]);
  const sameRoute=(a,b)=>pageKey(a)===pageKey(b)&&pagePath(a)===pagePath(b)&&a.printedSetCode===b.printedSetCode;
  function checkRoutes(sets){
    if(sets.some(s=>!validRoute(s))||new Set(sets.map(s=>s.setCode)).size!==sets.length
      ||new Set(sets.map(pageKey)).size!==sets.length)throw Error('取得セットの経路不一致・重複');
  }
  function url(set){
    const params=new URLSearchParams({grader:'psa',year:String(set.year),category:'tcg-cards',set_name:set.set}).toString();
    const pathname=pagePath(set);
    return ORIGIN+pathname+'?'+(pathname===yearlyPromoPath?params.replaceAll('+','%20'):params);
  }
  function samePage(value,set){try{const a=new URL(value),b=new URL(url(set));return a.origin===b.origin&&a.pathname===b.pathname&&!a.hash&&[...a.searchParams].length===4&&[...b.searchParams].every(([k,v])=>a.searchParams.get(k)===v);}catch{return false;}}
  function groups(scope,reference,collection={version:1,sets:[]}){
    if(scope?.version!==1||reference?.version!==2||reference.source!=='GemRate'||reference.grader!=='PSA')throw Error('公開設定の版不一致');
    if(collection.version!==1||!Array.isArray(collection.sets))throw Error('取得設定の版不一致');
    // collect:false = reviewed for a manually received CSV only.
    const all=[...scope.sets,...collection.sets].filter(s=>s.collect!==false);
    checkRoutes(all);
    return all.filter(s=>s.language==='Japanese'&&s.grader==='PSA'&&validSetCode(s.setCode)&&s.set.startsWith('Pokemon Japanese ')).map(s=>{
      const rows=Object.values(reference.cards).filter(r=>samePage(r[4],s));return {...s,url:url(s),cards:rows.length,baselineDate:rows.map(r=>r[3]).sort().at(-1)||null};
    });
  }
  function withExpansion(targets,staged){
    checkRoutes(targets);
    const merged=new Map(targets.map(s=>[s.setCode,s])),stagedCodes=new Set();
    for(const s of staged){
      if(stagedCodes.has(s.setCode))throw Error('Duplicate staged GemRate route');
      stagedCodes.add(s.setCode);
      const known=merged.get(s.setCode);
      if(known&&Object.entries(s).some(([key,value])=>key!=='expansionRank'&&key!=='cadenceDays'&&known[key]!==value)){
        throw Error('Staged GemRate scope disagrees with registered set '+s.setCode);
      }
      merged.set(s.setCode,{...known,...s});
    }
    const result=[...merged.values()];
    checkRoutes(result);
    return result;
  }
  const hasBudget=(state,at)=>(state.attempts||state.checks||[]).filter(c=>day(c.at)===day(at)).length<25;
  const checked=old=>old?.checkedAt||old?.checkedDay||'';
  const usesNewSetSlot=(set,old)=>!set.cards&&Boolean(set.expansionRank||!checked(old));
  const isNewExpansion=(set,old)=>Boolean(set.expansionRank&&!set.cards&&!checked(old));
  const nameMismatch=hold=>hold?.stage==='provider-check'&&/^set-option-mismatch(?: — (.+))?$/.exec(hold.reason);
  const hasSetCodePrefix=(code,name)=>name.toLowerCase().startsWith('pokemon japanese '+code.toLowerCase()+'-');
  const confirmedName=set=>['confirmed','confirmed-from-page'].includes(set.nameStatus);
  function sameOptionsPage(value,set){
    try{
      const page=new URL(value);
      return page.origin===ORIGIN&&page.pathname===pagePath(set)&&!page.hash
        &&Object.entries({year:String(set.year),category:'tcg-cards',grader:'psa'}).every(([key,expected])=>
          page.searchParams.getAll(key).every(v=>v===expected));
    }catch{return false;}
  }
  const temporaryProviderError=reason=>/page-not-ready|読込期限超過|No tab with id/i.test(reason);
  const specificationHold='公開設定の既存セット仕様変更・正規再照合待ち';
  function expansionFailure(old){
    if(old?.expansionFailure)return old.expansionFailure;
    if(nameMismatch(old?.hold)&&Number.isFinite(Date.parse(old.hold.at)))return old.hold;
    // Version 0.1.8 stored a one-hour deadline for readiness failures.
    if(old?.retryAt&&old.attemptDay)return {at:new Date(old.retryAt-3600000).toISOString(),reason:'page-not-ready'};
    const resolved=old?.holdHistory?.findLast(h=>!h.readerFixedAt&&['exact-option-corrected-in-config','set-code-confirmed-from-page'].includes(h.resolution));
    return resolved?.resolution==='exact-option-corrected-in-config'&&nameMismatch(resolved)
      &&Number.isFinite(Date.parse(resolved.at))?resolved:null;
  }
  // Until 0.1.10 every first visit failed as set-option-mismatch, whatever the name. Those failures say
  // nothing about the set, so they are kept in the history but no longer delay it. Daily limits stay.
  function repairReader(state,at){
    if(state.readerVersion===2)return state;
    const wrong=f=>nameMismatch(f)||f?.reason==='set-option-mismatch';
    for(const [code,row] of Object.entries(state.sets||{})){
      if(checked(row))continue;
      const {hold,expansionFailure:failure,expansionRetryStartedAt,...rest}=row,past=[];
      if(wrong(failure))past.push(failure);
      if(wrong(hold))past.push(hold);
      const history=(row.holdHistory||[]).map(h=>wrong(h)?{...h,readerFixedAt:at}:h);
      state.sets[code]={...rest,...(hold&&!wrong(hold)?{hold}:{}),...(failure&&!wrong(failure)?{expansionFailure:failure}:{}),
        ...(expansionRetryStartedAt&&!wrong(failure)&&!wrong(hold)?{expansionRetryStartedAt}:{}),
        ...(history.length||past.length?{holdHistory:[...history,...past.map(f=>({...f,resolvedAt:at,readerFixedAt:at,resolution:'reader-text-field'}))]}:{})};
    }
    state.readerVersion=2;return state;
  }
  function startAttempt(state,set,at){
    const old=state.sets?.[set.setCode];
    state.attempts=[...(state.attempts||state.checks||[]),{set:set.setCode,at}].slice(-100);
    if(usesNewSetSlot(set,old))state.newSetDay=day(at);
    if(isNewExpansion(set,old)&&expansionFailure(old)){
      state.sets[set.setCode]={...old,expansionRetryStartedAt:at};
    }
  }
  function choose(sets,state,at){
    const verified=Boolean(state.runtimeVersion&&state.exportBindingVersion===state.runtimeVersion);
    const today=day(at), weekly=s=>Number.isInteger(s.year)&&s.year<=2019;
    if(!hasBudget(state,at))return null;
    const layered=sets.some(s=>s.expansionRank);
    const lastCheck=s=>checked(state.sets?.[s.setCode]);
    const failures=new Map();
    for(const s of sets){
      const old=state.sets?.[s.setCode];
      if(isNewExpansion(s,old)){
        const failure=expansionFailure(old);
        if(failure)failures.set(s.setCode,failure);
      }
    }
    const newSetDone=state.newSetDay===today||[...failures.values()].some(f=>day(f.startedAt||f.at)===today);
    const untried=sets.some(s=>{
      const old=state.sets?.[s.setCode];
      return isNewExpansion(s,old)&&!old?.hold&&!failures.has(s.setCode);
    });
    const baseCollection=new Set(sets.filter(s=>!s.cards&&!s.expansionRank).map(s=>s.setCode));
    const baseCollectionDone=(state.checks||[]).some(c=>baseCollection.has(c.set)&&day(c.at)===today);
    const lane=s=>{
      if(s.expansionRank) return s.cards?(s.cadenceDays===1?4:7):lastCheck(s)?6:5;
      if(s.cards) return weekly(s)?1:0;
      return lastCheck(s)?3:2;
    };
    const due=sets.filter(s=>{
      const old=state.sets?.[s.setCode];
      const failure=failures.get(s.setCode);
      if(old?.hold&&old.hold.stage!=='csv-receipt'&&!(failure&&nameMismatch(old.hold)))return false;
      if(old?.retryAt>Date.parse(at)||old?.attemptDay===today&&old.attempts>=2)return false;
      if(failure){
        const lastFailure=Math.max(Date.parse(failure.at),Date.parse(old.expansionRetryStartedAt||failure.at));
        if((untried&&!s.candidateCount)||Date.parse(at)-lastFailure<14*DAY)return false;
      }
      const last=old?.checkedDay||(old?.checkedAt&&day(old.checkedAt));
      if(s.provisional&&last)return false; // Collect one CSV while awaiting reconciliation.
      if(recoverableCsv(s,old,old?.sourceDate,verified))return true;
      if(!last)return true;
      return Date.parse(today)-Date.parse(last)>=(s.cadenceDays??(weekly(s)?7:1))*DAY;
    });
    const oldest=(a,b)=>lastCheck(a).localeCompare(lastCheck(b));
    const candidateCount=s=>isNewExpansion(s,state.sets?.[s.setCode])?s.candidateCount??0:0;
    // Keep the existing collection-only rotation at one check per day. Its
    // rechecks run before expansion and leave the new-set slot available.
    return due.filter(s=>
      (!baseCollection.has(s.setCode)||!baseCollectionDone)
      &&(!usesNewSetSlot(s,state.sets?.[s.setCode])||!newSetDone)).sort((a,b)=>
      (layered?lane(a)-lane(b):Number(b.cards>0)-Number(a.cards>0))
      || candidateCount(b)-candidateCount(a)
      || (candidateCount(a)?Number(failures.has(b.setCode))-Number(failures.has(a.setCode)):0)
      || (failures.has(a.setCode)&&failures.has(b.setCode)?
        day(failures.get(a.setCode).at).localeCompare(day(failures.get(b.setCode).at))
        || Number(confirmedName(b))-Number(confirmedName(a))
        || failures.get(a.setCode).at.localeCompare(failures.get(b.setCode).at):0)
      || (a.provisional&&b.provisional?a.expansionRank-b.expansionRank:oldest(a,b))
      || Number(weekly(a))-Number(weekly(b))||(b.priority||0)-(a.priority||0)||a.setCode.localeCompare(b.setCode))[0]||null;
  }
  function configDue(state,at){
    const now=Date.parse(at),last=Date.parse(state.configSyncedAt||'');
    return !state.configVersion||!Number.isFinite(last)||last>now||day(state.configSyncedAt)!==day(at)||now-last>=15*60000;
  }
  function applyConfig(state,config,at){
    if(config.schema!==1||!/^[a-f0-9]{64}$/.test(config.version)||!Array.isArray(config.targets)||!config.targets.length||config.targets.length>200)throw Error('取得設定の形式不一致');
    checkRoutes(config.targets);
    const codes=new Set(config.targets.map(s=>s.setCode));
    for(const s of config.targets){if(s.language!=='Japanese'||s.grader!=='PSA'||!Number.isSafeInteger(s.year)||!s.set.startsWith('Pokemon Japanese ')||!samePage(s.url,s)||!Number.isSafeInteger(s.cards)||s.cards<0)throw Error('取得設定の仕様不一致');}
    state.sets||={};
    for(const s of config.targets){
      const old=state.config?.find(r=>r.setCode===s.setCode);
      if(!old)continue;
      const row=state.sets[s.setCode]||{};
      const unchanged=sameRoute(old,s);
      const awaitingFirstMatch=old.provisional&&s.provisional&&!checked(row)&&!row.exportedDate&&!row.sourceDate;
      // 0.1.8 may have synced the explicit correction before being reloaded.
      const syncedCorrection=unchanged&&s.previousSetName&&old.previousSetName===s.previousSetName
        &&row.hold?.stage==='specification'&&row.hold.reason===specificationHold;
      const pageCorrection=s.nameStatus==='confirmed-from-page'&&hasSetCodePrefix(s.setCode,s.set)
        &&(syncedCorrection||!unchanged&&sameRoute({...old,set:s.set},s)
          &&(s.previousSetName===old.set||s.configuredSetName===old.set
            ||old.nameStatus==='confirmed-from-page'&&s.configuredSetName===old.configuredSetName)
          &&(!row.hold||nameMismatch(row.hold)));
      if(pageCorrection&&awaitingFirstMatch){
        const failure=expansionFailure(row)||row.hold;
        const {hold,expansionFailure:oldFailure,expansionRetryStartedAt,retryAt,attemptDay,attempts,...rest}=row;
        state.sets[s.setCode]={...rest,holdHistory:[...(row.holdHistory||[]),
          {...failure,resolvedAt:at,resolution:'set-code-confirmed-from-page'}]};
        continue;
      }
      if(unchanged&&!syncedCorrection)continue;
      const mismatch=nameMismatch(row.hold);
      const sameSpelling=normalizedSetName(old.set)===normalizedSetName(s.set);
      const confirmed=old.nameStatus==='needs-confirmation'&&s.nameStatus==='confirmed';
      const corrected=mismatch&&(sameSpelling||confirmed)&&(!mismatch[1]||mismatch[1]===s.set);
      const previousName=s.previousSetName===old.set&&!row.hold;
      const authorizedCorrection=!unchanged&&(corrected||previousName)&&sameRoute({...old,set:s.set},s);
      if(awaitingFirstMatch&&(authorizedCorrection||syncedCorrection)){
        const {hold,...rest}=row;
        const failure=expansionFailure(row);
        state.sets[s.setCode]={...rest,...(failure?{expansionFailure:failure}:{}),
          ...(hold?{holdHistory:[...(row.holdHistory||[]),{...hold,resolvedAt:at,resolution:'exact-option-corrected-in-config'}]}:{})};
      }else if(!row.hold){
        state.sets[s.setCode]={...row,hold:{at,stage:'specification',reason:specificationHold}};
      }
    }
    if(state.configVersion!==config.version){
      state.configChanges={at,version:config.version,added:config.targets.filter(s=>!state.config?.some(o=>o.setCode===s.setCode)).map(s=>s.setCode),removed:(state.config||[]).filter(s=>!codes.has(s.setCode)).map(s=>s.setCode)};
      state.configHistory=[...(state.configHistory||[]),state.configChanges].slice(-20);
    }
    state.config=config.targets;state.configVersion=config.version;state.configSyncedAt=at;state.configDay=day(at);return state;
  }
  function recoverableCsv(set,old,date,verified){
    if(!verified||old?.hold?.stage!=='csv-receipt'||!Number.isFinite(Date.parse(old.hold.at||'')))return false;
    const baseline=[set.baselineDate,old.exportedDate].filter(Boolean).sort().at(-1)||'';
    return date>day(old.hold.at)&&date>baseline;
  }
  function decide(set,old,page,{testExport=false,bindingVerified=false}={}){
    if((set.provisional||set.printedSetCode)&&page.selectedSet!==set.set)throw Error('set-option-mismatch'+(page.setNameHint?' — '+page.setNameHint:''));
    if(!samePage(page.url,set)||page.grader!=='psa'||page.category!=='tcg-cards'||page.language!=='Japanese'||page.set!==set.set||Number(page.year)!==set.year)throw Error('ページの言語・セット・鑑定会社・URLが不一致');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(page.updated)||new Date(page.updated).toISOString().slice(0,10)!==page.updated||page.updated>day(page.checkedAt))throw Error('元基準日が無効');
    if(!Number.isSafeInteger(page.csvRows)||page.csvRows<=0||![page.setTotals?.psa10,page.setTotals?.total].every(Number.isSafeInteger)||page.setTotals.psa10<0||page.setTotals.psa10>page.setTotals.total)throw Error('公開件数・合計の根拠不足');
    const baseline=[set.baselineDate,old?.exportedDate].filter(Boolean).sort().at(-1)||null;
    if(baseline&&page.updated<baseline)throw Error('元基準日が後退');
    if(old?.sourceDate===page.updated&&old?.totals&&JSON.stringify(old.totals)!==JSON.stringify(page.setTotals))throw Error('同じ元基準日で枚数が矛盾');
    const csvHeld=old?.hold?.stage==='csv-receipt';
    const recovery=recoverableCsv(set,old,page.updated,bindingVerified);
    return {exportCsv:testExport||(!csvHeld||recovery)&&(!baseline||page.updated>baseline),newSourceDate:Boolean(baseline&&page.updated>baseline),baselineDate:baseline,firstSet:!baseline,testExport,
      ...(recovery?{receiptRecoveryForNewSourceDate:true}:{}),
      ...(csvHeld?{csvHeld:true,holdReason:old.hold.reason}: {})};
  }
  function bindingMatches(download,job){
    const b=job?.exportIntent;if(!b||b.kind!=='normal-export-dom-v1'||!samePage(b.pageUrl,job.set)||b.url!==download.url||!String(b.url).startsWith('blob:'+ORIGIN+'/')||!/\.csv$/i.test(b.downloadName||''))return false;
    const click=Date.parse(b.clickedAt),capture=Date.parse(b.capturedAt),start=Date.parse(download.startTime),requested=Date.parse(job.exportRequestedAt);
    const referrer=download.referrer||'';
    return [click,capture,start,requested].every(Number.isFinite)&&click>=requested-1000&&click<=requested+10000&&capture>=click&&capture<=click+5000&&start>=click-1000&&start<=click+120000&&(!referrer||referrer===ORIGIN+'/'||referrer===ORIGIN||samePage(referrer,job.set));
  }
  function claim(download,job){
    if(!job?.exportRequestedAt||job.downloadId!=null||!(samePage(download.referrer,job.set)||bindingMatches(download,job)))return false;
    if(job.bindingRequired&&!bindingMatches(download,job))return false;
    const t=Date.parse(download.startTime)-Date.parse(job.exportRequestedAt);
    return t>=-1000&&t<=120000&&String(download.url).startsWith('blob:'+ORIGIN+'/')&&/\.csv$/i.test(download.filename||'');
  }
  // Observe the normal export's own anchor; no guessed grid state, endpoint,
  // download-history scan, network interception or repeated button click.
  async function clickExportOnce(expectedPage){
    if(location.href!==expectedPage||location.origin!=='https://www.gemrate.com')throw Error('CSV出力ページが変更');
    const button=document.getElementById('csv_download');if(!button||button.disabled)throw Error('通常CSVボタンなし');
    const clickedAt=new Date().toISOString();
    return new Promise((resolve,reject)=>{
      let timer;const observer=new MutationObserver(records=>{
        const anchors=[];for(const r of records)for(const n of r.addedNodes){if(n.nodeType!==1)continue;if(n.matches?.('a[download]'))anchors.push(n);anchors.push(...(n.querySelectorAll?.('a[download]')||[]));}
        const csv=anchors.filter(a=>/\.csv$/i.test(a.getAttribute('download')||''));if(!csv.length)return;
        observer.disconnect();clearTimeout(timer);
        const unique=[...new Map(csv.map(a=>[a.href,a])).values()];
        if(unique.length!==1||!unique[0].href.startsWith('blob:https://www.gemrate.com/')){reject(Error('通常CSVの出力URLを一意に確認できない・再クリックしない'));return;}
        resolve({kind:'normal-export-dom-v1',url:unique[0].href,pageUrl:location.href,downloadName:unique[0].getAttribute('download'),clickedAt,capturedAt:new Date().toISOString()});
      });
      observer.observe(document.documentElement,{childList:true,subtree:true});
      timer=setTimeout(()=>{observer.disconnect();reject(Error('通常CSVの出力URL未確認・再クリックしない'));},3000);
      try{button.click();}catch(e){observer.disconnect();clearTimeout(timer);reject(e);}
    });
  }
  function receiptFilename(item,intents={}){
    const r=Object.values(intents).find(r=>r.url===item.url);
    return r&&/^GemRate-Auto\/pending\/[0-9a-f]{8}-[0-9a-f-]{27}\/receipt\.json$/.test(r.filename)?r.filename:null;
  }
  function readPage(expectedSet=null,lookupYear=null){
    const text=document.body?.innerText||'';
    if(/captcha|access denied|403 forbidden|attention required|sign in to continue/i.test(text.slice(0,4000)))return {error:'access-page-visible'};
    const value=id=>document.getElementById(id)?.value;
    const updated=Array.from(document.querySelectorAll('small')).map(e=>e.innerText).join('\n').match(/Updated:\s*(\d{4}-\d{2}-\d{2})/)?.[1];
    const h=Array.from(document.querySelectorAll('h5')).map(e=>e.innerText).join('\n');
    const number=re=>{const m=h.match(re);return m?Number(m[1].replaceAll(',','')):null;};
    const count=Array.from(document.querySelectorAll('.ag-status-bar')).map(e=>e.innerText).join('\n').match(/Rows\s*:\s*([\d,]+)/)?.[1];
    const selector=document.getElementById('set_name');
    const options=Array.from(selector?.options||[]);
    const exact=expectedSet&&options.filter(o=>o.value===expectedSet);
    // The page now shows the set in a text field, not a dropdown. Accept it only when the field and
    // the page title both name exactly the requested year and set.
    const typed=Boolean(expectedSet)&&selector?.tagName==='INPUT'&&selector.value===expectedSet
      &&String(document.title).startsWith(Number(value('year'))+' '+expectedSet+' ');
    const selectedSet=typed||exact?.length===1&&exact[0].selected?expectedSet:null;
    const grader=value('grader'),category=value('category'),year=Number(value('year'));
    let setNameHint,setOptions;
    if(!selectedSet&&expectedSet&&options.length&&lookupYear===year&&grader==='psa'&&category==='tcg-cards'){
      const normalize=name=>name.trim().replace(/\s+/g,' ').toLowerCase();
      const candidate=normalize(expectedSet);
      const matches=options.filter(o=>normalize(o.value)===candidate);
      if(matches.length===1)setNameHint=matches[0].value;
      const names=options.map(o=>o.value).filter(name=>name.startsWith('Pokemon Japanese '));
      setOptions={url:location.href,year,grader,category,names};
    }
    const mismatchEvidence={...(setNameHint?{setNameHint}:{}),...(setOptions?{setOptions}:{})};
    if(!updated||!count||!document.getElementById('csv_download'))return {error:'page-not-ready',...mismatchEvidence};
    return {url:location.href,...(expectedSet?{selectedSet}:{}),...mismatchEvidence,grader,category,year,set:value('set_name'),language:'Japanese',updated,checkedAt:new Date().toISOString(),csvRows:Number(count.replaceAll(',','')),setTotals:{psa10:number(/Total Gems\s*([\d,]+)/),total:number(/Total Grades\s*([\d,]+)/)}};
  }
  const api={day,url,samePage,validSetCode,validRoute,pagePath,sameRoute,checkRoutes,groups,withExpansion,hasBudget,usesNewSetSlot,isNewExpansion,nameMismatch,hasSetCodePrefix,sameOptionsPage,temporaryProviderError,expansionFailure,repairReader,startAttempt,choose,decide,recoverableCsv,claim,bindingMatches,clickExportOnce,receiptFilename,readPage,configDue,applyConfig,DAY};if(typeof module==='object')module.exports=api;else root.GemRateCollector=api;
})(typeof self==='object'?self:globalThis);
