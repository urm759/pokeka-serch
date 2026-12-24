const assert=require('node:assert/strict');
const {plan}=require('./priority_price_queue.js');
const {estimate}=require('./refresh_capacity.js');
const now=Date.parse('2026-10-06T03:00:00Z');
const definitions=[['a-late',120],['z-early',15],['overdue',-20],['retry',5],['manual',2],['normal',-100]];
const cards=definitions.map(([id])=>({id,name:id,hareruya2Url:'https://example.test/'+id}));
const catalog=definitions.map(([cardId,minutes])=>({cardId,observedAt:new Date(now+minutes*60000-(cardId==='normal'?720:6)*3600000).toISOString()}));
const args={cards,catalog,sourceId:'hareruya2',now,candidateRows:Object.fromEntries(cards.filter(c=>c.id!=='normal').map(c=>[c.id,{}])),
 jobs:{retry:{nextRetryAt:new Date(now+60000).toISOString()}},manualWait:{manual:{url:'https://example.test/manual'}}};
const selected=plan(args).queue;
assert.deepEqual(selected.map(r=>r.card.id),['overdue','z-early','a-late','normal']);
assert.deepEqual(selected.slice(0,2).map(r=>r.card.id),['overdue','z-early'],'insufficient budget must defer later deadlines');
assert.equal(selected.some(r=>r.card.id==='manual'||r.card.id==='retry'),false);
assert(plan({...args,jobs:{...args.jobs,overdue:{url:cards[2].hareruya2Url,failures:3,error:'timeout: 通信前に時間予算を確認・保存して停止',nextRetryAt:new Date(now+3600000).toISOString()}}}).queue.some(r=>r.card.id==='overdue'),
  'a recorded pre-request budget deferral is not a network failure or permanent manual hold');
const lanes=plan({...args,fixedIds:['z-early','a-late']}).queue;
assert.deepEqual(lanes.map(r=>r.card.id),['z-early','a-late','overdue','normal'],'critical lane must not be starved by broad historical backlog; all lanes retained');
assert.deepEqual(lanes.slice(0,2).map(r=>r.card.id),['z-early','a-late'],'same lane stays deadline-first');
const broad = plan({...args,fixedIds:['z-early','a-late'],candidateRows:Object.fromEntries(cards.filter(c=>c.id!=='normal').map(c=>[c.id,{currentMarket:true,priceRefreshReady:true}]))});
assert.deepEqual(broad.queue.slice(0,4).map(r=>r.card.id),['z-early','a-late','overdue','normal'],
  'old broad-exploration prices must not take the fixed maintenance reservations');
assert.equal(broad.queue.length,selected.length,'reserving maintenance slots must not drop other candidates');
const pressureCards=Array.from({length:40},(_,i)=>({id:'card'+i,name:'card'+i,hareruya2Url:'https://example.test/'+i}));
const pressure=plan({sourceId:'hareruya2',now,cards:pressureCards,
  fixedIds:pressureCards.slice(0,20).map(c=>c.id),
  candidateRows:Object.fromEntries(pressureCards.slice(20,30).map(c=>[c.id,{}])),
  catalog:pressureCards.map((c,i)=>({cardId:c.id,observedAt:new Date(now-(i>=30?721:7)*3600000).toISOString()}))});
const firstEight=pressure.queue.slice(0,8);
assert.equal(firstEight.filter(r=>r.fixedTarget).length,5,'deadline pressure must retain a fifth maintenance slot');
assert.equal(firstEight.filter(r=>!r.important).length,2,'ordinary traversal stays 25 percent');
assert.equal(firstEight.filter(r=>r.important&&!r.fixedTarget).length,1,'new candidate work must retain capacity');
assert.equal(new Set(pressure.queue.map(r=>r.card.id)).size,pressure.queue.length,'no duplicate requests');
const formal=plan({...args,fixedIds:['a-late'],candidateRows:{'z-early':{formalCandidate:true,medianAtRisk:true},overdue:{},retry:{},manual:{} }});
assert.equal(formal.queue[0].card.id,'z-early','a formal candidate losing its second independent median source takes a maintenance slot');
assert(formal.queue.some(r=>r.card.id==='normal'),'normal discovery remains in the same budget');
assert(!formal.queue.some(r=>r.card.id==='manual'||r.card.id==='retry'),'formal prioritization does not release retry or identity holds');
const dependency=require('./formal_freshness_queue');
const hour=3600000;
const earlier=h=>new Date(now-h*hour).toISOString();
const har='https://www.hareruya2.com/products/1',camp='https://torecacamp-pokemon.com/products/test',yuyu='https://yuyu-tei.jp/sell/poc/card/test/1';
const facts={medianEvidence:{rows:[
  {origin:'hareruya2.com',url:har,fresh:true,observedAt:earlier(1)},
  {origin:'hareruya2.com',url:har,fresh:true,observedAt:earlier(30)},
  {origin:'torecacamp-pokemon.com',url:camp,fresh:true,observedAt:earlier(43)},
  {origin:'yuyu-tei.jp',url:yuyu,fresh:true,observedAt:earlier(46)},
]},psa10ObservedAt:earlier(26),purchase:{url:har,fresh:true,available:true,priceObservedAt:earlier(1),inventoryObservedAt:earlier(2)}};
const targetFacts={profiles:[{id:'formal',urlsMatched:['x'],qualifiedFacts:{x:facts}},{id:'saved-overlay',urlsMatched:['wrong'],qualifiedFacts:{wrong:facts}}]};
assert.equal(dependency.build(targetFacts,['formal'],now).formal[0].earliestDeadlineAt,now+4*hour);
const campDeadline=dependency.forSource(targetFacts,['formal'],'torecacamp',now);
assert.deepEqual(Object.keys(campDeadline),['x']);
assert.equal(campDeadline.x.deadlineAt,now+5*hour,'a third independent store can age out without breaking the median');
assert.equal(dependency.plannedDeadline(campDeadline,{cardId:'x',detailUrl:camp+'/wrong'}),Infinity,'request must match the saved exact product');
assert.equal(dependency.plannedDeadline({x:{deadlineAt:now,url:camp}},{cardId:'x',detailUrl:camp,observedAt:earlier(0)}),Infinity,'bulk reconfirmation removes duplicate urgency');
const {dueForFormalEvidence}=require('./run_priority_price_refresh');
assert(dueForFormalEvidence({lastAttemptAt:earlier(3)},{x:{deadlineAt:now+hour}},now,{}));
assert(!dueForFormalEvidence({lastAttemptAt:earlier(1)},{x:{deadlineAt:now+hour}},now,{}));
assert(!dueForFormalEvidence({lastError:'HTTP 403'},{x:{deadlineAt:now}},now,{}));
assert(!dueForFormalEvidence({},campDeadline,now,{}));
assert.equal(plan({...args,now:now+2*60000}).queue.find(r=>r.card.id==='retry')?.status,'次回完了前に期限切れ・先回り待ち');
const weak=estimate({importantCount:300,eligibleCount:150,verifiedCount:20,durationMs:360000});
assert.equal(weak.requiredPerRun,100);assert.equal(weak.availablePerRun,15);assert.equal(weak.deficitPerRun,85);assert.equal(weak.sustainable,false);
assert.equal(estimate({importantCount:10,eligibleCount:5,verifiedCount:0,durationMs:1000}).availablePerRun,null);
assert.equal(estimate({importantCount:10,eligibleCount:5,blocked:true,verifiedCount:0,durationMs:1000}).availablePerRun,0);
assert.equal(estimate({importantCount:30,eligibleCount:25,verifiedCount:40,durationMs:360000,manualCount:1}).sustainable,false);
console.log('PASS deadline order, 15min vs 2h, overdue, limited slots, manual/retry holds, capacity deficits');
const {verify}=require('./price_publication_evidence.js');
const run={id:100,event:'schedule',conclusion:'success'};
const jobs={jobs:[{steps:['Refresh due purchase prices','Verify safety','Publish validated data'].map(name=>({name,conclusion:'success'}))}]};
assert.equal(verify(run,jobs,{runId:100},{conclusion:'success'}).confirmed,true);
assert.equal(verify(run,jobs,{runId:99},{conclusion:'success'}).confirmed,false);
assert.equal(verify(run,{jobs:[]},{runId:100},{conclusion:'success'}).confirmed,false);
assert.equal(verify({...run,event:'workflow_dispatch'},jobs,{runId:100},{conclusion:'success'}).confirmed,false);

// Owner-condition cards (2026-12-01): stale two-shop median cards inside the owner's price window join the
// priority lane after formal candidates, without adding requests (the queue only reorders eligible rows).
{
  const ids=['formal','user-a','user-b','plain'];
  const userCards=ids.map(id=>({id,name:id,hareruya2Url:'https://example.test/'+id}));
  const old=new Date(now-72*3600000).toISOString();
  const base={cards:userCards,catalog:ids.map(cardId=>({cardId,observedAt:old})),sourceId:'hareruya2',now,jobs:{},manualWait:{}};
  const rows={formal:{formalCandidate:true,priceRefreshReady:true},'user-a':{priceRefreshReady:true,userProfileCandidate:true},'user-b':{priceRefreshReady:true,userProfileCandidate:true}};
  const result=plan({...base,candidateRows:rows});
  const order=result.queue.map(r=>r.card.id);
  assert.deepEqual(order.slice(0,3),['formal','user-a','user-b'],'formal first, then owner-condition cards, ahead of ordinary rows');
  assert.equal(result.queue.length,ids.length,'reordering only: the same eligible rows are queued');
  assert.match(result.records.find(r=>r.card.id==='user-a').reason,/マイ条件の価格範囲内/);
  const without=plan({...base,candidateRows:{formal:rows.formal}});
  assert.equal(without.queue.length,result.queue.length);
  const {refreshTarget}=require('./digest_user_profiles');
  assert.equal(refreshTarget([]),true,'current candidates stay fresh');
  assert.equal(refreshTarget(['単体資金効率算出不可・新鮮な採用根拠が1元以下','利益条件']),true);
  assert.equal(refreshTarget(['単体資金効率算出不可・x','現在買える状態A価格範囲']),false,'outside the owner price window');
  assert.equal(refreshTarget(['利益条件','国内PSA9比率']),false,'calculable cards that fail conditions are not refreshed first');
}
console.log('PASS owner-condition refresh lane');

// Fixed cards behind a queue longer than one run were never reached (2026-12-24: 111 cards, up to three weeks).
{
  const ids=['starved','formal','user-a','user-b','ordinary'];
  const rows=ids.map(id=>({id,name:id,hareruya2Url:'https://example.test/'+id}));
  const at=hours=>new Date(now-hours*3600000).toISOString();
  const make=hours=>plan({cards:rows,sourceId:'hareruya2',now,jobs:{},manualWait:{},fixedIds:['starved'],
    catalog:ids.map(cardId=>({cardId,observedAt:at(cardId==='starved'?hours:7)})),
    candidateRows:{formal:{formalCandidate:true},'user-a':{userProfileCandidate:true},'user-b':{userProfileCandidate:true}}}).queue.map(r=>r.card.id);
  assert.deepEqual(make(40).slice(0,2),['formal','starved'],'a price about to pass 48 hours goes right after formal candidates');
  assert.equal(make(39).indexOf('starved'),3,'below 40 hours the order is unchanged');
  assert.deepEqual([...make(40)].sort(),[...make(39)].sort(),'reordering only');
}
// A vanished page is looked at again once a month, inside the same budget; identity holds stay.
{
  const card={id:'gone',name:'gone',hareruya2Url:'https://example.test/gone'};
  const queued=(days,reason='HTTP 404',jobs={})=>plan({cards:[card],sourceId:'hareruya2',now,jobs,catalog:[{cardId:'gone',observedAt:new Date(now-90*86400000).toISOString()}],
    manualWait:{gone:{url:card.hareruya2Url,reason,checkedAt:new Date(now-days*86400000).toISOString()}}}).queue.length;
  assert.deepEqual([queued(29),queued(30),queued(90,'同一カード・番号・セット・レアリティ・仕様の一致を確認できない'),queued(30,'HTTP 404',{gone:{url:card.hareruya2Url,failures:3}})],[0,1,0,0]);
}
console.log('PASS starved fixed cards are reached');
