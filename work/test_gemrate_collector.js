const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib');
const core=require('./gemrate-collector-extension/core'),receiver=require('./gemrate_browser_receipts');
const at='2026-11-04T03:00:00Z',set={setCode:'S8B',set:'Pokemon Japanese Sword & Shield Vmax Climax',year:2021,language:'Japanese',grader:'PSA',denominator:184,reviewedAt:'2026-11-04',officialSetUrl:'https://www.pokemon-card.com/ex/s8b/index.html',cards:132,baselineDate:'2026-10-31'};
{
  const older = {...set,setCode:'SM9',year:2018};
  const state = {sets:{SM9:{checkedAt:'2026-10-28T15:00:00Z',checkedDay:'2026-10-29'}}};
  assert.equal(core.choose([older],state,'2026-11-04T14:59:59Z'),null);
  assert.equal(core.choose([older],state,'2026-11-04T15:00:00Z'),older);
  assert.equal(core.choose([older],{sets:{SM9:{hold:{stage:'specification'}}}},at),null);
  const modern = {...set,cards:0}, newOld = {...older,cards:0,priority:1};
  assert.equal(core.choose([newOld,modern],{},at),modern);
  assert.equal(core.choose([newOld],{newSetDay:core.day(at)},at),null);
  assert.equal(core.choose([newOld],{attempts:Array(25).fill({at})},at),null);
}
const page={url:core.url(set),grader:'psa',category:'tcg-cards',year:2021,set:set.set,language:'Japanese',updated:'2026-10-31',checkedAt:at,csvRows:2,setTotals:{psa10:3,total:4}};
assert.equal(core.day('2026-11-03T15:00:00Z'),'2026-11-04');
const rootScope=require('./gemrate-reviewed-sets.json'),collectionScope=require('./gemrate-collection-sets.json'),realReferences=require('../data/gemrate-reference-summary.json');
const allSets=core.groups(rootScope,realReferences,collectionScope);
assert.equal(allSets.length,rootScope.sets.filter(s=>s.collect!==false).length+collectionScope.sets.length);assert(allSets.find(s=>s.setCode==='S6A').cards>0,'legacy S6A has its own daily collection slot without approving new prints');
// A reviewed set with no published references only enters the new-set slot. Use a fixture set so the
// check does not depend on which real set is still new (SV3 stops being new once it is published).
const fresh={setCode:'ZZNEW',set:'Pokemon Japanese Fixture New Set',year:2099,language:'Japanese',grader:'PSA',denominator:100,officialSetUrl:'https://www.pokemon-card.com/ex/zznew/',reviewedAt:'2026-11-24'};
const withNew=core.groups(rootScope,realReferences,{version:1,sets:[...collectionScope.sets,fresh]});
const fixtureNew=withNew.find(s=>s.setCode==='ZZNEW');
assert(fixtureNew&&fixtureNew.cards===0&&fixtureNew.baselineDate===null,'a set without references only enters the new set collection slot');
const checkedExisting=Object.fromEntries(withNew.filter(s=>s.cards>0).map(s=>[s.setCode,{checkedDay:'2026-11-04'}]));
const chosen=core.choose(withNew,{sets:checkedExisting},at);
assert(chosen&&withNew.find(s=>s.setCode===chosen.setCode).cards===0,'after existing sets are checked, only a set without references uses the new-set slot');
assert.equal(core.choose(withNew,{sets:checkedExisting,newSetDay:'2026-11-04'},at),null,'one new set per day');
// Every published card belongs to a collected set, except the pages reviewed for a manual CSV only (collect:false).
const uncollected=(sets,reference)=>{const pages=new Set(sets.filter(s=>s.collect===false).map(s=>s.year+'|'+s.set));
  return Object.values(reference.cards).filter(r=>{const q=new URL(r[4]).searchParams;return pages.has(q.get('year')+'|'+q.get('set_name'));}).length;};
assert.equal(allSets.reduce((n,s)=>n+s.cards,0)+uncollected(rootScope.sets,realReferences),Object.keys(realReferences.cards).length);
{
  const page=(name,year)=>'https://www.gemrate.com/item-details?'+new URLSearchParams({grader:'psa',year:String(year),category:'tcg-cards',set_name:name});
  const manualSet={...fresh,setCode:'ZZ-P',set:'Pokemon Japanese Fixture Promo',year:2098,denominator:null,collect:false};
  const published={...realReferences,cards:{normal:['x',1,2,'2026-11-01',page(fresh.set,fresh.year)],promo:['y',1,2,'2026-11-01',page(manualSet.set,manualSet.year)]}};
  const groups=core.groups({version:1,sets:[fresh,manualSet]},published);
  assert.deepEqual(groups.map(s=>[s.setCode,s.cards]),[['ZZNEW',1]],'a published manual-only card neither stops nor enters the collector');
  assert.equal(uncollected([fresh,manualSet],published),1);
}
assert.throws(()=>core.groups(rootScope,realReferences,{version:1,sets:[rootScope.sets[0]]}),/重複/);
assert.equal(core.decide(set,null,page).exportCsv,false,'unchanged provider date never exports');
assert.equal(core.decide(set,null,{...page,updated:'2026-11-01'}).newSourceDate,true);
assert(core.decide(set,null,page,{testExport:true}).exportCsv,'explicit one-time route test is separate');
assert.throws(()=>core.decide(set,null,{...page,url:page.url.replace('grader=psa','grader=cgc')}),/不一致/);
assert.throws(()=>core.decide(set,null,{...page,updated:'2026-10-30'}),/後退/);
assert.throws(()=>core.decide(set,{sourceDate:page.updated,totals:{psa10:2,total:4}},page),/矛盾/);
assert.equal(core.choose([set],{sets:{S8B:{checkedDay:'2026-11-04'}}},at),null);
assert.equal(core.choose([set],{sets:{S8B:{hold:{reason:'access'}}}},at),null,'held access never auto-clears');
const csvHold={stage:'csv-receipt',reason:'receipt unknown',at};assert.equal(core.choose([set],{sets:{S8B:{hold:csvHold}}},at),set,'CSV hold permits read-only provider checks');assert.equal(core.decide(set,{hold:csvHold},{...page,updated:'2026-11-01'}).exportCsv,false,'daily checks never re-click a held export');assert(core.decide(set,{hold:csvHold},page,{testExport:true}).exportCsv,'explicit one-time test remains separate');
assert.equal(core.choose([set],{sets:{S8B:{retryAt:Date.parse(at)+3600000}}},at),null);
assert.equal(core.choose([set],{sets:{},attempts:Array.from({length:25},()=>({at}))},at),null,'failed attempts also consume the daily request budget');
assert.equal(core.choose([{...set,cards:0}],{newSetDay:'2026-11-04',sets:{}},at),null,'new set cap distinct from maintenance');
const target={...set,url:core.url(set)},added={...target,setCode:'SV-P',set:'Pokemon Japanese Sv-p Promo',year:2023,cards:9};added.url=core.url(added);
const retained={sets:{S8B:{checkedDay:'2026-11-04',hold:{stage:'csv-receipt',at,reason:'uncertain export'}}},config:[target],checks:[{at,set:'S8B'}],active:{id:'keep'},attempts:[{at,set:'S8B'}]};
const retainedState=JSON.stringify({sets:retained.sets,checks:retained.checks,active:retained.active,attempts:retained.attempts});
core.applyConfig(retained,{schema:1,version:'1'.repeat(64),targets:[target,added]},at);
assert.equal(JSON.stringify({sets:retained.sets,checks:retained.checks,active:retained.active,attempts:retained.attempts}),retainedState);
assert.equal(retained.config.length,2);assert.deepEqual(retained.configChanges.added,['SV-P']);assert.equal(core.choose(retained.config,retained,at).setCode,'SV-P','same-day newly configured set enters daily lane without resetting prior checks');
assert(!core.configDue(retained,'2026-11-04T03:14:59Z'));assert(core.configDue(retained,'2026-11-04T03:15:00Z'));
assert(core.configDue({...retained,configSyncedAt:'2026-11-04T14:59:59Z'},'2026-11-04T15:00:00Z'),'JST boundary resync');
assert.throws(()=>core.applyConfig({...retained},{schema:1,version:'1'.repeat(64),targets:[target,target]},at),/重複/);
const changed={...target,set:'Pokemon Japanese Other Set'};changed.url=core.url(changed);
const mismatch={sets:{},config:[target]};core.applyConfig(mismatch,{schema:1,version:'2'.repeat(64),targets:[changed]},at);assert.equal(mismatch.sets.S8B.hold.stage,'specification');
assert.equal(core.choose(mismatch.config,mismatch,at),null,'configuration contradictions do not automatically adopt/release');
const id='11111111-1111-4111-8111-111111111111',download={id:42,url:'blob:https://www.gemrate.com/test',referrer:page.url,startTime:at,endTime:'2026-11-04T03:00:01Z',state:'complete'};
assert(core.claim({...download,filename:'export.csv'},{set,exportRequestedAt:at}));
assert(!core.claim({...download,filename:'export.csv',referrer:'https://example.invalid/'},{set,exportRequestedAt:at}));
assert(!core.claim({...download,filename:'export.csv'},{set,exportRequestedAt:at,downloadId:1}),'uncertain/completed exports not claimed twice');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'gemrate-collector-')),root=path.join(temp,'repo'),store=path.join(temp,'private'),downloads=path.join(temp,'Downloads'),pending=path.join(downloads,'GemRate-Auto/pending',id);
for(const dir of [path.join(root,'work'),path.join(store,'incoming'),pending])fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(store,'.gitignore'),'*\n');fs.writeFileSync(path.join(root,'work/gemrate-reviewed-sets.json'),JSON.stringify({version:1,sets:[set]}));
const csv=Buffer.from('Trend,Card #,Name,Parallel,Gems,Total,Gem Rate\n,1,Pikachu,Base,1,2,50%\n,2,Charizard,Base,2,2,100%\n');
const meta={version:1,kind:'gemrate-normal-csv-v1',jobId:id,setCode:set.setCode,page,decision:core.decide(set,null,page,{testExport:true}),download:{...download,fileSize:csv.length}};
try{
  const configRoot=path.join(temp,'config-repo'), repository=path.join(__dirname,'..');
  for(const dir of ['data','work']) fs.mkdirSync(path.join(configRoot,dir),{recursive:true});
  for(const file of ['work/gemrate-reviewed-sets.json','work/gemrate-collection-sets.json','work/pop-focus-targets.json','data/gemrate-reference-summary.json']){
    fs.copyFileSync(path.join(repository,file),path.join(configRoot,file));
  }
  const configFile='data/gemrate-collector-config.json';
  const publishedBefore=fs.readFileSync(path.join(repository,configFile));
  const configBuild=require('./build_gemrate_collector_config').build(configRoot);
  assert.equal(configBuild.targets.length,allSets.length);
  assert.equal(configBuild.targets.reduce((n,row)=>n+row.cards,0)+uncollected(rootScope.sets,realReferences),Object.keys(realReferences.cards).length);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configRoot,configFile))),configBuild);
  assert.deepEqual(fs.readFileSync(path.join(repository,configFile)),publishedBefore);
  const intent={kind:'normal-export-dom-v1',url:download.url,pageUrl:page.url,downloadName:'export.csv',clickedAt:at,capturedAt:at};
  const blank={...download,referrer:'',filename:'export.csv'};
  assert(core.claim(blank,{set,exportRequestedAt:at,exportIntent:intent,bindingRequired:true}));
  assert(core.claim({...blank,referrer:'https://www.gemrate.com/'},{set,exportRequestedAt:at,exportIntent:intent,bindingRequired:true}));
  assert(!core.claim({...blank,referrer:page.url.replace('year=2021','year=2020')},{set,exportRequestedAt:at,exportIntent:intent,bindingRequired:true}));
  assert(!core.claim(blank,{set,exportRequestedAt:at,bindingRequired:true}));
  assert(!core.claim({...blank,url:blank.url+'other'},{set,exportRequestedAt:at,exportIntent:intent,bindingRequired:true}));
  assert(!core.claim({...blank,referrer:'https://example.invalid/'},{set,exportRequestedAt:at,exportIntent:intent,bindingRequired:true}));
  assert(!core.claim({...blank,startTime:'2026-11-04T03:03:00Z'},{set,exportRequestedAt:at,exportIntent:intent,bindingRequired:true}));
  const strong={...meta,exportIntent:intent,download:{...meta.download,referrer:''}};assert(receiver.validate(strong,csv,root,at));
  const withConfig={...strong,collectorConfig:{version:'3'.repeat(64),targetCount:1,setCodes:['S8B'],syncedAt:at}};assert(receiver.validate(withConfig,csv,root,at).collectorConfig);
  assert.throws(()=>receiver.validate({...withConfig,collectorConfig:{...withConfig.collectorConfig,setCodes:['OTHER']}},csv,root,at),/configuration/);
  assert.throws(()=>receiver.validate({...strong,exportIntent:{...intent,url:intent.url+'wrong'}},csv,root,at),/association/);
  assert.throws(()=>receiver.validate({...strong,exportIntent:{...intent,pageUrl:page.url.replace('grader=psa','grader=cgc')}},csv,root,at),/association/);
  fs.writeFileSync(path.join(pending,'export.csv'),csv);fs.writeFileSync(path.join(pending,'receipt.json'),JSON.stringify(meta));fs.writeFileSync(path.join(downloads,'general.csv'),'keep');
  const result=receiver.receive(root,store,downloads,at);assert.equal(result.queuedCsv,1);assert.equal(result.providerChecks,1);assert.equal(result.summary.confirmationRatePct,100);assert.equal(result.summary.sourceDateUpdatedRatePct,0);
  assert.equal(result.at,at,'one injected clock governs receipt validation and daily aggregation');
  for(const [edge,today] of [['2026-11-04T14:59:59.999Z','2026-11-04'],['2026-11-04T15:00:00Z','2026-11-05'],['2026-11-30T14:59:59.999Z','2026-11-30'],['2026-11-30T15:00:00Z','2026-12-01'],['2026-12-31T15:00:00Z','2027-01-01'],['2028-02-29T15:00:00Z','2028-03-01']]){
    assert.equal(core.day(edge),today);
    const index={receipts:{same:{setCode:'S8B',checkedAt:edge,csv:false,decision:{newSourceDate:false}},old:{setCode:'OTHER',checkedAt:new Date(Date.parse(edge)-86400000).toISOString(),csv:false},held:{setCode:'S8B',checkedAt:edge,held:true}}};
    const daily=receiver.dailySummary(root,index,edge);assert.equal(daily.day,today);assert.equal(daily.confirmationRatePct,100);assert.equal(daily.confirmedSets,1);assert.equal(daily.sourceDateUpdatedRatePct,0);assert.equal(daily.csvReceipts,0);
    const tomorrow=receiver.dailySummary(root,index,new Date(Date.parse(edge)+86400000).toISOString());assert.equal(tomorrow.confirmedSets,0);assert.equal(tomorrow.confirmationRatePct,0);assert.equal(tomorrow.sourceDateUpdatedRatePct,null);
  }
  assert.throws(()=>receiver.validate({...meta,page:{...page,checkedAt:'2026-11-05T03:00:00Z'}},csv,root,Date.parse(at)),/date/,'future evidence is still rejected');
  const queued=result.results[0],sidecar=JSON.parse(fs.readFileSync(queued.incoming+'.context.json'));
  assert.equal(sidecar.context.sourceUpdatedDate,'2026-10-31');assert.equal(sidecar.context.retrievedAt,at,'no file-mtime date inference');
  const parsed=require('./gemrate_csv_import').parseCsv(csv.toString()),head=parsed.shift(),context=sidecar.context;
  const mappings=parsed.map((cells,i)=>{const row=Object.fromEntries(head.map((h,j)=>[h,cells[j]]));return {key:require('./gemrate_csv_import').key(row,context),cardId:'fixture'+i,identityKey:'fixture'+i,specEvidence:'offline unit fixture'};});
  const received=require('./gemrate_private_store').receive({store,publicRoot:root,files:[{path:queued.incoming,kind:'list',context,mappings}]});assert.equal(received.newPrivateObservations,2);
  receiver.finalize(root,store,downloads);assert(!fs.existsSync(path.join(pending,'export.csv')));assert.equal(fs.readFileSync(path.join(downloads,'general.csv'),'utf8'),'keep');
  assert.equal(receiver.receive(root,store,downloads,at).queuedCsv,0,'completed transport cannot become new data');
  assert.throws(()=>receiver.validate({...meta,download:{...meta.download,referrer:'https://example.invalid/'}},csv,root),/association/);
  assert.throws(()=>receiver.validate({...meta,page:{...page,language:'English'}},csv,root),/context/);
  assert.throws(()=>receiver.validate({...meta,page:{...page,setTotals:{psa10:4,total:4}}},csv,root),/totals/);
  const matcher=require('./gemrate_identity_match');assert.equal(matcher.decodeName('Adventurer&#x27;s &amp; Trainer&#39;s'),"Adventurer's & Trainer's");assert.equal(matcher.decodeName('N &unknown;'),'N &unknown;');
  const card={id:'x',name:'冒険家の発見 SR[S8b 267/184]',language:'ja',identityKey:'exact'};
  const row={'Card #':'267',Name:"Full Art/Adventurer's Discovery",Parallel:'Base'};
  const options={setCode:'S8B',denominator:184,contextProof:'fixture'};
  const resolved=matcher.resolve([row],{grader:'PSA',language:'Japanese'},[card],{x:{englishName:'Adventurer&#x27;s Discovery SR[S8b 267/184]'}},options);assert.equal(resolved.mappings.length,1);
  assert.equal(matcher.resolve([{...row,Parallel:'Missing Texture'}],{grader:'PSA',language:'Japanese'},[card],{x:{englishName:'Adventurer&#x27;s Discovery SR[S8b 267/184]'}},options).mappings.length,0);
  console.log('PASS collector unchanged/new dates, daily slots, permanent holds, bounded recovery, exact download origin, private receipt/backup/cleanup, replay idempotence and HTML-entity identity recovery');
}finally{assert.equal(path.dirname(path.resolve(temp)),path.resolve(os.tmpdir()));assert(path.basename(temp).startsWith('gemrate-collector-'));fs.rmSync(temp,{recursive:true,force:true});}
