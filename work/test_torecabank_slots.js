const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {main, SHOPS, adapterRefreshDue, freshUsablePrice} = require('./update_shop_buybacks');
const hold = require('./buyback_hold_review');
const {refresh, unavailable} = require('./buyback_listing_refresh');
const {sourceRunRecord} = require('./run_priority_price_refresh');
const {mergeMetadata} = require('./torecabank_slots');

const bank = SHOPS.find(shop => shop.id === 'torecabank');
const root = path.dirname(__dirname);
const summaryFile = 'data/shop-buyback-summary.json';
const historyFile = 'work/shop_buyback_history.json';
const at = (day, time) => Date.parse('2026-12-' + day + 'T' + time + ':00+09:00');
const iso = (day, time) => new Date(at(day,time)).toISOString();
const hour = 3600000;

function product(id, price = 100, max = 1) {
  return '<li class="item" data-id="' + id + '" data-max="' + max +
    '"><p class="name">商品</p><p class="tag">PSA10</p><p class="price">' + price + '円</p></li>';
}

function page(count, prefix = 'p') {
  return Array.from({length:count}, (_, i) => product(prefix + i)).join('');
}

function collector(t, previous = {}) {
  const files = new Map();
  const save = (file,value) => files.set(file,JSON.stringify(value));
  const read = file => JSON.parse(files.get(file));
  const key = file => path.relative(root,file).replaceAll('\\','/');
  const realRead = fs.readFileSync;
  t.mock.method(fs,'readFileSync',(file,...args) => {
    const name = key(file);
    if (files.has(name)) return files.get(name);
    if (name.endsWith('.json') && /^(data|work)\//.test(name)) throw Object.assign(Error('fixture ENOENT'),{code:'ENOENT'});
    return realRead(file,...args);
  });
  t.mock.method(fs,'writeFileSync',(file, value) => files.set(key(file),value));
  t.mock.method(fs,'renameSync',(from,to) => {
    files.set(key(to),files.get(key(from)));
    files.delete(key(from));
  });
  t.mock.method(fs,'mkdirSync',() => {});
  t.mock.timers.enable({apis:['Date'],now:at(21,'01:20')});
  const old = process.env.SHOP_BUYBACK_SOURCE_ONLY;
  process.env.SHOP_BUYBACK_SOURCE_ONLY = bank.id;
  t.after(() => {
    if (old === undefined) delete process.env.SHOP_BUYBACK_SOURCE_ONLY;
    else process.env.SHOP_BUYBACK_SOURCE_ONLY = old;
  });
  save(summaryFile,{shops:{[bank.id]:previous},cards:{}});
  let replies = [];
  let calls = 0;
  t.mock.method(globalThis,'fetch',async url => {
    assert.equal(new URL(url).hostname,'store.torecabank.com');
    calls++;
    assert.equal(read(summaryFile).shops[bank.id].lastAttempt,new Date().toISOString(),'attempt persisted before HTTP');
    assert.ok(replies.length,'unexpected HTTP request');
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'number') return new Response('',{status:reply});
    return new Response(reply.body ?? reply,{status:reply.status ?? 200});
  });
  return {
    save, read, meta:() => read(summaryFile).shops[bank.id], calls:() => calls,
    async run(day,time,...responses) {
      replies = responses;
      t.mock.timers.setTime(at(day,time));
      const outcome = await main();
      assert.equal(replies.length,0,'all expected pages fetched');
      return outcome;
    },
  };
}

test('JST slot boundaries and previous attempts, including the midnight gap', () => {
  assert.deepEqual(bank.slotsJst,{A:[1,5],B:[11,15],C:[22,24]});
  for (const time of ['01:00','04:59','11:00','14:59','22:00','23:59']) {
    assert(adapterRefreshDue(bank,{},at(21,time)),time);
  }
  for (const time of ['00:00','00:59','05:00','10:59','15:00','21:59']) {
    assert(!adapterRefreshDue(bank,{},at(21,time)),time);
  }
  const failed = {lastAttempt:iso(21,'01:20'),reviewStatus:'count-drop-review'};
  assert(!hold.canAttempt(failed,at(21,'03:20'),false,bank.id));
  assert(hold.canAttempt(failed,at(21,'11:00'),false,bank.id));
  assert.equal(hold.nextAttempt(failed,bank.id),iso(21,'11:00'));
  const late = {...failed,lastAttempt:iso(21,'23:20')};
  assert(!hold.canAttempt(late,at(22,'00:59'),false,bank.id));
  assert(hold.canAttempt(late,at(22,'01:00'),false,bank.id));
  assert.equal(hold.nextAttempt(late,bank.id),iso(22,'01:00'));
  assert(!adapterRefreshDue(bank,{lastSuccess:iso(21,'01:20')},at(21,'03:20')));
});

test('the first slot migrates the old hold using seeds without recording old lows', async t => {
  const f = collector(t,{fetched:510,lastAttempt:iso(20,'03:20'),lastSuccess:iso(17,'22:27'),
    reviewStatus:'count-drop-review',countDropReview:{lastGoodCount:510}});
  await f.run(21,'00:41');
  assert.equal(f.calls(),0);
  assert.equal((await f.run(21,'01:20',page(216))).acquiredCount,216);
  assert.deepEqual(f.meta().slotGoodCounts,{
    A:{count:216,at:iso(21,'01:20')}, B:{count:476,at:'2026-12-17'}, C:{count:441,at:'2026-12-17'},
  });
  assert.equal(f.meta().reviewStatus,null);
  assert.deepEqual(f.meta().slotLowCounts,{A:[]});
  await f.run(21,'03:20');
  assert.equal(f.calls(),1);
  assert.equal((await f.run(21,'11:20',page(216))).acquiredCount,0,'B uses its own baseline of 476');
  assert.equal(f.meta().countDropReview.lastGoodCount,476);
  await f.run(21,'13:20');
  assert.equal(f.calls(),2);
  assert.equal((await f.run(21,'23:20',page(221))).acquiredCount,221,'C uses its own baseline of 441');
});

test('a missing slot baseline uses the lowest known count and retains the half-count boundary', async t => {
  const f = collector(t,{slotGoodCounts:{B:{count:400},C:{count:440}}});
  assert.equal((await f.run(21,'01:20',page(199))).acquiredCount,0);
  assert.equal(f.meta().countDropReview.lastGoodCount,400);
  assert.equal((await f.run(22,'01:20',page(200))).acquiredCount,200);
  assert.equal(f.meta().slotGoodCounts.A.count,200);
});

test('three consecutive complete lows accept the latest count and publish a Japanese health notice', async t => {
  const f = collector(t);
  assert.equal((await f.run(21,'01:20',page(100))).acquiredCount,0);
  assert.equal((await f.run(21,'11:20',page(240))).acquiredCount,240,'another slot can clear the global hold without resetting A');
  assert.equal((await f.run(22,'03:20',page(120))).acquiredCount,0);
  const outcome = await f.run(23,'01:20',page(65) + '<a href="?page=2">2</a>',page(65,'q'));
  assert.equal(outcome.acquiredCount,130,'exactly 30% spread is allowed');
  assert.equal(f.meta().reviewStatus,null);
  assert.equal(f.meta().slotGoodCounts.A.count,130);
  assert.equal(f.meta().slotGoodCounts.B.count,240);
  assert.deepEqual(f.meta().lastGoodPages.httpStatuses,[200,200]);
  assert.equal(f.meta().countDropReview.acceptedAt,iso(23,'01:20'));
  const notice = hold.warnings(f.read(summaryFile),{},at(23,'02:00'));
  assert.equal(notice.length,1);
  assert.equal(notice[0].acceptedSlot,'A');
  assert.match(notice[0].reason,/3日続けて同じ時間帯で少ない/);
  assert.equal(hold.warnings(f.read(summaryFile),{},at(24,'02:00')).length,0);
  const record = sourceRunRecord('work/update_shop_buybacks.js',[],{status:0,stdout:JSON.stringify({shopBuyback:outcome})},
    at(23,'01:20'),'source');
  assert.equal(record.shopBuyback.acquiredCount,130,'a Priority store-only run reports its own collector result');
});

test('C records its own complete lows and accepts only after three consecutive nights', async t => {
  const f = collector(t);
  await f.run(21,'21:59');
  assert.equal((await f.run(21,'22:47',page(174))).acquiredCount,0);
  assert.equal(f.meta().slotAttempts.C.status,'count-drop-review');
  assert.deepEqual(f.meta().slotLowCounts.C,[{at:iso(21,'22:47'),count:174}]);
  await f.run(21,'23:20');
  assert.equal(f.calls(),1);
  assert.equal((await f.run(22,'11:20',page(184))).acquiredCount,0);
  assert.equal((await f.run(22,'22:47',page(184))).acquiredCount,0);
  assert.equal((await f.run(23,'22:47',page(190))).acquiredCount,190);
  assert.equal(f.meta().slotGoodCounts.C.count,190);
  assert.equal(f.meta().slotAttempts.C.status,'accepted');
  assert.deepEqual(f.meta().slotLowCounts.B,[{at:iso(22,'11:20'),count:184}]);
});

test('saved summary reconciliation preserves a newer hold and independently recorded slots', () => {
  const a = {lastSuccess:iso(17,'22:27'), lastAttempt:iso(21,'01:20'),
    slotLowCounts:{A:[{at:iso(21,'01:20'),count:174}]}};
  const b = {lastSuccess:a.lastSuccess,lastAttempt:iso(21,'22:47'),reviewStatus:'count-drop-review',
    slotLowCounts:{C:[{at:iso(21,'22:47'),count:184}]},
    slotAttempts:{C:{at:iso(21,'22:47'),status:'count-drop-review'}}};
  const merged=mergeMetadata(a,b);
  assert.equal(merged.lastSuccess,a.lastSuccess);
  assert.equal(merged.lastAttempt,b.lastAttempt);
  assert.deepEqual(merged.slotLowCounts,{...a.slotLowCounts,...b.slotLowCounts});
  assert.deepEqual(merged.slotAttempts,b.slotAttempts);
  const reset={...b,lastAttempt:iso(22,'22:47'),slotLowCounts:{C:[]},
    slotAttempts:{C:{at:iso(22,'22:47'),status:'access-review'}}};
  assert.deepEqual(mergeMetadata(merged,reset).slotLowCounts,{...a.slotLowCounts,C:[]});
});

for (const [name,thirdDay,replies,review] of [
  ['zero items',23,[''],'count-drop-review'],
  ['fewer than 20 items',23,[page(19)],'count-drop-review'],
  ['partial pagination',23,[page(50)+'<a href="?page=2">2</a>',page(50,'q')+'<a href="?page=3">3</a>'],'count-drop-review'],
  ['unparsed page',23,[page(100)+'<a href="?page=2">2</a>','<title>Error</title>'],'count-drop-review'],
  ['HTTP 403',23,[403],'access-review'],
  ['non-200 success status',23,[page(50)+'<a href="?page=2">2</a>',{body:page(50,'q'),status:201}],'count-drop-review'],
  ['bot page',23,['<title>Just a moment</title>'],'access-review'],
  ['format change',23,[new Error('形式変更')],'format-review'],
  ['spread over 30%',23,[page(131)],'count-drop-review'],
  ['missed JST date',24,[page(100)],'count-drop-review'],
]) {
  test('a lower baseline is refused after ' + name, async t => {
    const f = collector(t);
    await f.run(21,'01:20',page(100));
    await f.run(22,'01:20',page(105));
    assert.equal((await f.run(thirdDay,'01:20',...replies)).acquiredCount,0);
    assert.equal(f.meta().reviewStatus,review);
    assert.equal(f.meta().slotGoodCounts.A.count,385);
    assert.equal(f.meta().countDropReview.acceptedAt,undefined);
    await f.run(thirdDay,'03:20');
    if (review !== 'count-drop-review') await f.run(thirdDay,'11:20');
    assert.equal(f.calls(),2+replies.length);
  });
}

test('vanished and ended items preserve the historical daily peak even for complete listings', async t => {
  const f = collector(t);
  f.save('data/pokemon-cards.json',[{id:'a',name:'商品'}]);
  f.save('work/shop_buyback_item_matches.json',{[bank.id+':card']:'a'});
  await f.run(21,'01:20',page(240)+product('card',500));
  await f.run(21,'11:20',page(240)+product('card',400));
  const row = () => f.read(summaryFile).cards.a.shops[bank.id];
  assert.equal(row().price,400);
  assert.deepEqual(f.read(historyFile).shops[bank.id].a,[500]);
  await f.run(21,'23:20',page(240));
  assert.equal(row().observedAt,iso(21,'11:20'));
  assert.equal(row().listingActive,true);
  assert.deepEqual(f.read(historyFile).shops[bank.id].a,[500]);
  const seen = at(21,'11:20'), complete = {shop:bank,fullListing:true,items:[],matched:[],unmatched:[]};
  assert.equal(unavailable(complete,new Map(),'a',row(),seen+48*hour-1),false);
  assert(freshUsablePrice(row(),f.meta(),seen+48*hour-1));
  assert(!freshUsablePrice(row(),f.meta(),seen+48*hour+1));
  assert.equal(unavailable(complete,new Map(),'a',row(),seen+48*hour+1),true);
  await f.run(23,'12:00',page(240));
  assert.equal(row().listingActive,false);
  assert.equal(row().price,null);
  await f.run(23,'23:20',page(240)+product('card',450));
  await f.run(24,'01:20',page(240)+product('card',460));
  await f.run(24,'11:20',page(240)+product('card',460,0));
  assert.equal(row().listingActive,false);
  assert.equal(row().price,null);
  assert.equal(f.read(historyFile).shops[bank.id].a.at(-1),460,'an explicit ending preserves the day’s observed price');
});

test('other stores keep the 24-hour hold and erase confirmed missing listings as before', () => {
  const shop = SHOPS.find(s => s.id === 'toreca-lounge');
  const lastAttempt = iso(21,'00:30'), meta = {reviewStatus:'count-drop-review',lastAttempt};
  assert(adapterRefreshDue(shop,meta,at(21,'00:40')));
  assert(!hold.canAttempt(meta,at(21,'23:20'),false,shop.id));
  assert(hold.canAttempt(meta,at(22,'00:30'),false,shop.id));
  assert.equal(hold.nextAttempt(meta,shop.id),iso(22,'00:30'));
  const today = '2026-12-21';
  const initial = id => ({dates:[today],shops:{[id]:{a:[123]}},observedByShop:{}});
  for (const source of [shop,bank]) {
    const history = initial(source.id);
    const fetched = {shop:source,fullListing:true,items:[],matched:[],unmatched:[]};
    const links = refresh(history,fetched,today);
    assert.deepEqual(history.shops[source.id].a,[source === bank ? 123 : null]);
    assert.equal(unavailable(fetched,links,'a',{listingActive:true,observedAt:iso(21,'01:20')},at(21,'11:20')),source !== bank);
  }
});
