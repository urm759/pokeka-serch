const assert=require('node:assert/strict'),{adapterRefreshDue}=require('./update_shop_buybacks');
const shop={adapterVersion:'homura-public-fixture'},at='2026-11-12T03:53:00Z',row={adapterVersion:shop.adapterVersion,lastSuccess:at,lastAttempt:at},base=Date.parse(at),hour=3600000;
assert(!adapterRefreshDue(shop,row,base+hour));
assert(adapterRefreshDue(shop,row,base+4*hour),'same JST date must not skip a due recheck until midnight');
assert(adapterRefreshDue(shop,row,base+6*hour));
const midnight=Date.parse('2026-11-12T15:00:00Z'),recent={...row,lastSuccess:'2026-11-12T14:30:00Z',lastAttempt:'2026-11-12T14:30:00Z'};
assert(!adapterRefreshDue(shop,recent,midnight+1000),'JST day change does not bypass retry/freshness limits');
assert(!adapterRefreshDue(shop,{...row,lastAttempt:new Date(base+3*hour).toISOString()},base+4*hour),'failed/successful attempts share cooldown');
assert(!adapterRefreshDue(shop,{...row,lastSuccess:new Date(base+8*hour).toISOString()},base+4*hour),'future evidence cannot create a normal due request');
assert(adapterRefreshDue(shop,{...row,lastSuccess:null,lastAttempt:null},base+4*hour));
const original=JSON.stringify(row);adapterRefreshDue(shop,row,base+4*hour);assert.equal(JSON.stringify(row),original,'no observedAt/date mutation');
console.log('PASS versioned buyback adapter rechecks before6h on the same day; common proactive lead and2h retry interval, JST boundary/future/null evidence and original dates retained');

// 12-16: each store page waits up to 30 s for a reply, with the same 3 attempts (no extra requests).
(async()=>{
  const {fetchText,PAGE_WAIT_MS}=require('./update_shop_buybacks');
  assert.equal(PAGE_WAIT_MS,30000);
  const realFetch=global.fetch;let calls=0;
  try{
    global.fetch=async()=>{calls++;throw Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});};
    await assert.rejects(fetchText('https://fixture.invalid/','fixture'),/timeout/);
    assert.equal(calls,3,'a slow store still gets at most 3 requests per page');
    calls=0;global.fetch=async()=>{calls++;return {ok:false,status:403};};
    await assert.rejects(fetchText('https://fixture.invalid/','fixture'),/HTTP 403/);
    assert.equal(calls,1,'a refusal is never retried');
  }finally{global.fetch=realFetch;}
  console.log('PASS buyback page wait 30 s with the same 3 attempts; refusals not retried');
})().catch(error=>{console.error(error);process.exitCode=1;});
