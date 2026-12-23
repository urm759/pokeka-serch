// The set page shows the set in a text field. Exact names are accepted, nothing else, and old false
// mismatches stop delaying sets without raising the daily limits.
const assert=require('node:assert/strict'),vm=require('node:vm');
const C=require('./gemrate-collector-extension/core'),matcher=require('./gemrate_identity_match'),{canonicalIdentity}=require('./card_identity');
const SET='Pokemon Japanese Sun & Moon Miracle Twins';
const plain={setCode:'SM11',set:SET,year:2019,language:'Japanese',grader:'PSA'};
const target={...plain,provisional:true,cards:0,baselineDate:null,expansionRank:1,cadenceDays:7,url:C.url(plain)};
function read({field=SET,title='2019 '+SET+' Tcg PSA Pop Report | GemRate',options}={}){
  const els={grader:{value:'psa'},category:{value:'tcg-cards'},year:{value:'2019'},csv_download:{},
    set_name:options?{tagName:'SELECT',value:field,options}:{tagName:'INPUT',value:field}};
  const document={title,body:{innerText:'Set report'},getElementById:id=>els[id]||null,
    querySelectorAll:q=>({small:[{innerText:'Updated: 2026-12-19'}],h5:[{innerText:'Total Gems\n29,185'},{innerText:'Total Grades\n51,731'}],
      '.ag-status-bar':[{innerText:'Rows : 71'}]}[q]||[])};
  // Same as the browser: the function is sent to the page as text and sees nothing else.
  return vm.runInNewContext('('+C.readPage.toString()+')(expected,2019)',{document,location:{href:target.url},expected:SET});
}
const page=read();
assert.equal(page.selectedSet,SET);
assert.equal(page.csvRows,71);
assert.equal(C.decide(target,{},page).exportCsv,true);
for(const bad of [{field:'Pokemon Japanese Sun & Moon Miracle Twin'},{title:'2018 '+SET+' Tcg PSA Pop Report | GemRate'},
  {title:'GemRate'},{title:'2019 '+SET+'x Tcg PSA Pop Report'}])assert.throws(()=>C.decide(target,{},read(bad)),/set-option-mismatch/);
const option=(value,selected)=>({value,selected});
assert.equal(read({options:[option(SET,true)]}).selectedSet,SET,'a dropdown still works');
assert.equal(read({options:[option(SET,false),option('Other',true)]}).selectedSet,null);

const at='2026-12-23T00:00:00.000Z',old='2026-12-17T00:00:00.000Z',mismatch={at:old,stage:'provider-check',reason:'set-option-mismatch'};
const state={newSetDay:'2026-12-23',sets:{
  SM11:{expansionFailure:mismatch,expansionRetryStartedAt:old,holdHistory:[{...mismatch,resolution:'exact-option-corrected-in-config'}]},
  S4:{hold:mismatch},S6A:{checkedAt:old,hold:mismatch},S8:{hold:{at:old,stage:'csv-receipt',reason:'x'}},
  CLL:{expansionFailure:{at:old,reason:'page-not-ready'}}}};
const others=()=>JSON.stringify([state.sets.S6A,state.sets.S8,state.sets.CLL]),kept=others();
assert.equal(C.choose([target],{...structuredClone(state),newSetDay:null},at),null,'held for 14 days before the repair');
C.repairReader(state,at);
assert.equal(C.expansionFailure(state.sets.SM11),null);
assert.equal(C.expansionFailure(state.sets.S4),null);
assert.equal(state.sets.S4.hold,undefined);
assert.equal(state.sets.S4.holdHistory.length,1,'the failure stays on record');
assert.equal(others(),kept,'other holds and collected sets are untouched');
assert.equal(C.choose([target],state,at),null,'still one new set a day');
assert.equal(C.choose([target],{...state,newSetDay:'2026-12-22'},at).setCode,'SM11');
const once=JSON.stringify(state);
C.repairReader(state,'2026-12-24T00:00:00.000Z');
assert.equal(JSON.stringify(state),once,'runs once');

// collect:false never reaches the collector.
const manual={setCode:'SM-P',set:'Pokemon Japanese SM-P Promo',year:2018,language:'Japanese',grader:'PSA',collect:false};
const reference={version:2,source:'GemRate',grader:'PSA',cards:{}};
assert.deepEqual(C.groups({version:1,sets:[plain,manual]},reference).map(s=>s.setCode),['SM11']);
const registry=require('./gemrate-reviewed-sets.json'),config=require('../data/gemrate-collector-config.json');
const hidden=registry.sets.filter(s=>s.collect===false);
// only yearly promo pages, and pages whose name the collector cannot open ("Pokemon Go Japanese")
assert(hidden.length>0&&hidden.every(s=>matcher.promoScope(s)||!s.set.startsWith('Pokemon Japanese ')));
assert(registry.sets.every(s=>s.set.startsWith('Pokemon Japanese ')||s.collect===false));
assert(config.targets.every(t=>!hidden.some(s=>s.set===t.set&&s.year===t.year)));

// The collector's own yearly page never falls into the manual registration.
const links=require('./gemrate_confirmed_links'),root=require('node:path').resolve(__dirname,'..');
for(const s of hidden){
  const context={set:s.set,year:s.year,language:'Japanese',grader:'PSA'};
  assert.equal(links.scope(root,context)?.setCode,s.setCode);
  assert.equal(links.scope(root,{...context,receiptPagePath:'/item-details-advanced'}),null);
}

// One yearly promo page, several reviewed campaigns: number, name and campaign must all match.
const promo=[['a','ピカチュウ','Pikachu',224],['b','イーブイ','Eevee',243]].map(([id,ja,en,no])=>{
  const c={id,name:ja+': プロモ [SM-P '+no+'](プロモーションカード「SM-P」)',language:'ja'};
  return {...c,identityKey:canonicalIdentity(c).key,en:en+': PROMO [SM-P '+no+'](SM-P Promotional cards)'};
});
const row=(no,name,parallel)=>({'Card #':String(no),Name:name,Parallel:parallel,Gems:'1',Total:'2'});
const resolve=rows=>matcher.resolve(rows,{grader:'PSA',language:'Japanese',set:manual.set,year:2018},promo,
  Object.fromEntries(promo.map(c=>[c.id,{englishName:c.en}])),{setCode:'SM-P',denominator:null,contextProof:'x',parallels:['A','B'],
    promoCampaign:{domesticMarker:'プロモーションカード「SM-P」',parallels:['A','B'],numbers:[224,243]}}).mappings.map(m=>m.cardId);
assert.deepEqual(resolve([row(224,'Pikachu','A'),row(243,'Eevee-Holo','B')]),['a','b']);
assert.deepEqual(resolve([row(224,'Raichu','A'),row(243,'Eevee','Other'),row(225,'Pikachu','A')]),[]);
assert.deepEqual(resolve([row(224,'Pikachu','A'),row(224,'Pikachu','B')]),[],'two prints for one number stay in review');
const named=evidence=>matcher.resolve([row(224,'Raichu','A')],{grader:'PSA',language:'Japanese',set:manual.set,year:2018},promo,
  Object.fromEntries(promo.map(c=>[c.id,{englishName:c.en}])),{setCode:'SM-P',denominator:null,contextProof:'x',parallels:['A'],
    promoCampaign:{domesticMarker:'プロモーションカード「SM-P」',parallels:['A'],numbers:[224,243],names:[{number:224,source:'Raichu',english:'Pikachu',evidence}]}}).mappings.length;
assert.equal(named(['x','y']),1,'a reviewed name of exactly this number');
assert.equal(named(['x']),0,'two pieces of evidence are required');
console.log('PASS GemRate text field, false mismatch repair, manual-only promo pages');
