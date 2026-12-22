const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {confirm, history, restockAudit, mergeRestockAudit, priorityIds} = require('./candidate_entry');
const {events} = require('./candidate_transition_log');
const {candidateMedian, offerPrice} = require('../exploration-metrics');
const {plan} = require('./priority_price_queue');
const HOUR = 3600000;
const time = h => new Date(Date.parse('2026-12-10T00:00:00Z') + h * HOUR).toISOString();
const evaluate = (ids, urlHash = 'hash') => ({urlHash, rows:ids.map(id => ({id, qualified:true, buy:21000, profit:7000, annual:92}))});
const prior = (state, codeHash='code', urlHash='hash') => ({urlHash,evidenceMeta:{codeHash},urlsMatched:state.ids,entryPending:state.entryPending});

const first=confirm(prior({ids:['old']}),evaluate(['old','new']),time(0),'code');
assert.deepEqual(first.ids,['old']);
assert.deepEqual(first.entryPending.new,{firstPassAt:time(0),buy:21000,profit:7000,annual:92});
const early=confirm(prior(first),evaluate(['new']),time(2.99),'code');
assert.deepEqual(early.ids,[],'existing cards leave as soon as they fail');
assert.equal(early.entryPending.new.firstPassAt,time(0),'a too-early run does not move the first timestamp');
const second=confirm(prior(early),evaluate(['new']),time(3),'code');
assert.deepEqual(second.ids,['new']);
assert.deepEqual(second.entryPending,{});
assert.equal(second.firstPasses.new,time(0));
const entered=events({at:time(3),transitions:[{id:'V',urlHash:'hash',gained:second.ids,firstPasses:second.firstPasses}],profiles:[{urlOnly:{id:'V'}}]});
assert.equal(entered[0].firstPassAt,time(0));
const failed=confirm(prior(first),evaluate(['old']),time(1),'code');
assert.equal(failed.cancelled,1);
assert.deepEqual(failed.entryPending,{});
const restarted=confirm(prior(failed),evaluate(['old','new']),time(3),'code');
assert.equal(restarted.entryPending.new.firstPassAt,time(3));
for(const [evaluation,code] of [[evaluate(['new'],'different'),'code'],[evaluate(['new']),'new-code']]){
  const migration=confirm(prior(first),evaluation,time(4),code);
  assert.deepEqual(migration.ids,['old']);
  assert.deepEqual(migration.retained,['old']);
  assert.equal(migration.entryPending.new.firstPassAt,time(4));
}
const data=history([...entered,{at:time(5),profile:'V',id:'new',e:'out',name:'新カード',reasons:['利益条件']}], 'V',time(6));
assert.deepEqual(data.boundaryIds,['new']);
assert.equal(data.boundaryUntil.new,time(3+14*24));
assert.deepEqual(data.recentDepartures[0].reasons,['利益条件']);
assert.deepEqual(history([...entered,{at:time(5),profile:'V',id:'new',e:'out'}],'V',time(78)).recentDepartures,[]);

const app=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
const entryView=vm.runInNewContext(app.slice(app.indexOf('const candidateEntryFallback'),app.indexOf('async function loadCandidateEntry'))+'\ncandidateEntryView;');
const profile={id:'V',entry:{urlHash:'hash',boundaryIds:['old']}};
const digest={auditAt:time(0),current:{ids:{V:['old']}}};
const snapshot={at:time(0),profiles:{hash:{new:time(0)}}};
assert.match(entryView(profile,{snapshot:null,digest},Date.parse(time(1))).notice,/通常の検索結果/);
assert.match(entryView(profile,{snapshot,digest},Date.parse(time(48.01))).notice,/48時間/);
assert.match(entryView(profile,{snapshot,digest:{...digest,auditAt:time(1)}},Date.parse(time(2))).notice,/通常の検索結果/);
assert.equal(entryView(profile,{snapshot,digest},Date.parse(time(48))).pending.new,time(0));
assert.equal(entryView(null,{snapshot,digest},Date.parse(time(0))),null);
const confirmedRows=vm.runInNewContext(app.slice(app.indexOf('function confirmedCandidateRows'),app.indexOf('function renderCandidateEntryNotes'))+'\nconfirmedCandidateRows;',
  {cardSearchExclusions:card=>card.reasons || []});
const selected=[{id:'old'},{id:'new'},{id:'untested'},{id:'failed',reasons:['利益条件']},{id:'retained',reasons:['利益条件']}];
const active={pending:{new:time(0)},confirmed:new Set(['old','new','failed','retained']),retained:new Set(['retained'])};
assert.deepEqual(confirmedRows(selected,active).map(card=>card.id),['old','retained']);
const soldOutHtml=vm.runInNewContext(app.slice(app.indexOf('function candidateSoldOutHtml'),app.indexOf('let openedIndividualCard'))+'\ncandidateSoldOutHtml;',
  {fmt:new Intl.NumberFormat('ja-JP'),escapeHtml:x=>x.replaceAll('<','&lt;'),formatJstTimestamp:x=>x,cardDate:x=>x,isHeadlineOffer:()=>false});
assert.match(soldOutHtml({onlineUnavailable:true,storeCap:20000,rows:[{source:'<晴れる屋2>',price:21000,observedAt:time(2)}]}),
  /通販在庫なし・店頭で上限20,000円まで.*売り切れの値段を含む相場.*&lt;晴れる屋2> 21,000円/);

const quote = (source, value, h, available, extras={}) => ({source,value,url:'https://'+source+'/products/a',updatedAt:time(h),
  kind:'販売価格',conditionAccepted:true,available,inventoryKnown:true,...extras});
const hr='hareruya2.com', camp='torecacamp-pokemon.com', yu='yuyu-tei.jp';
const median = (rows, h=4) => candidateMedian({priceAggregation:{comparison:{included:rows.filter(r=>!r.comparisonReasons),excluded:rows.filter(r=>r.comparisonReasons)}}},Date.parse(time(h)));
const old=quote(hr,20000,0,false), intermediate=quote(hr,18000,1,false,{comparisonReasons:['同一店舗・転載の重複']});
const newest=quote(hr,21000,2,false,{comparisonReasons:['同一店舗・転載の重複']});
const other=quote(camp,19800,1,false);
assert.equal(median([old,intermediate,newest,other]).value,20400);
assert.deepEqual(median([old,intermediate,newest,other]).soldOutRows.map(r=>r.price).sort(),[19800,21000]);
assert.equal(median([newest,other],50).value,null,'the other source expires after 48 hours');
assert.equal(median([old,other,quote(hr,21000,2,false,{quarantined:true})]).value,null);
assert.equal(median([newest,other,{...quote(yu,10000,1,false),inventoryKnown:false}]).value,20400);
assert.equal(median([newest,quote(camp,19800,1,true),quote(yu,20200,1,true)]).value,20000);
assert.equal(median([newest,quote(camp,19800,1,true),quote(yu,20200,1,true)]).soldOutRows.length,0);
assert.equal(median([newest,{...other,upstreamSource:hr}]).value,null,'a repost is not an independent shop');
const changingCard={priceAggregation:{comparison:{included:[newest,other],excluded:[]}}};
assert.equal(candidateMedian(changingCard,Date.parse(time(49))).value,20400);
assert.equal(candidateMedian(changingCard,Date.parse(time(49.001))).value,null,'an already cached fallback expires');
assert.equal(offerPrice({...other,fresh:true,inventoryAt:time(1)},Date.parse(time(4))),null,'a sold price cannot become a purchase offer');

const saved=restockAudit({},time(0),{new:{value:20400}},{});
const checked=restockAudit(saved,time(4),{},{new:{price:22000,at:time(3),source:'晴れる屋2'}});
assert.equal(checked.comparisons[0][6],1600);
assert.equal(restockAudit(checked,time(4),{},{new:{price:22000,at:time(3)}}).comparisons.length,1);
assert.deepEqual(mergeRestockAudit(saved,checked,time(4)),checked,'a concurrent pre-restock snapshot cannot reopen the settled comparison');
const cards=['ordinary','pending'].map(id=>({id,hareruya2Url:'https://www.hareruya2.com/products/'+id}));
const options={cards,sourceId:'hareruya2',catalog:[],now:Date.parse(time(3))};
const before=plan(options), after=plan({...options,entryPriorities:priorityIds({profiles:[{entryPending:{pending:{}}}]})});
assert.equal(after.queue[0].card.id,'pending');
assert.deepEqual(after.queue.map(r=>r.card.id).sort(),before.queue.map(r=>r.card.id).sort());
assert.deepEqual(after.records,before.records,'priority changes ordering only');
console.log('PASS candidate entry, median evidence, restock and queue invariants');
