const assert=require('node:assert/strict'),{apply}=require('./domestic_catalog_supplements'),{audit}=require('./audit_25th_promo');
const allEntries=require('./domestic-catalog-supplements.json').cards,entries=allEntries.slice(0,1),cards=[];
const providerRows=require('./domestic_catalog_supplements').providerRows;
assert.equal(apply(cards,entries,[],'2026-10-21T00:00:00Z').length,1);assert.equal(cards[0].price,null);assert.equal(cards[0].tv30,null);assert.equal(cards[0].priceObservedAt,null);
assert.equal(apply(cards,entries).length,0,'idempotent');
assert.equal(providerRows(cards,entries).length,0,'a manual official supplement is not provider coverage');
assert.equal(providerRows([{...cards[0],sourceId:'pk-new-source'}],entries).length,1,'a subsequently fetched provider identity is real source coverage');
const other=[{...cards[0],id:'different-existing-id'}];assert.equal(apply(other,entries).length,0,'same official specification is not a second card');
// 12-13: a provider row that keeps the supplement id (same identityKey) but lacks the official rarity gets only the
// missing official fields back, so the approved GemRate fingerprint still matches; provider values are never overwritten.
{
  const official=cards[0],bare={...official,rarity:null,officialSource:'',identityEvidence:'',identityCheckedAt:'',price:5000,snkUrl:'https://snkrdunk.com/x'};
  const listed=[{...bare}];assert.equal(apply(listed,entries).length,0,'the provider row is the card; no second copy');
  assert.equal(listed.length,1);assert.equal(listed[0].rarity,official.rarity);assert.equal(listed[0].officialSource,official.officialSource);
  assert.equal(listed[0].identityEvidence,official.identityEvidence);assert.equal(listed[0].price,5000,'provider price kept');assert.equal(listed[0].snkUrl,'https://snkrdunk.com/x');
  const own=[{...bare,rarity:'SAR'}];apply(own,entries);assert.equal(own[0].rarity,'SAR','a provider value is not overwritten');
  const otherIdentity=[{...bare,identityKey:'DIFFERENT|KEY'}];apply(otherIdentity,entries);assert.equal(otherIdentity[0].rarity,null,'only the same identity is filled');
  const fp=require('./gemrate_confirmed_links').fingerprint;assert.equal(fp(listed[0]),fp(official),'fingerprint restored');
}
const foreign=[{...cards[0],id:'foreign-version',language:'id'}];assert.equal(apply(foreign,entries).length,1,'foreign card is not a Japanese listing');
const report=audit(foreign,{cards:{}});assert.equal(report.listed,1);assert.equal(report.analyzable,0);assert.equal(report.missing.length,24);
const retained=[{...cards[0],price:1234,priceObservedAt:'2026-10-20T00:00:00Z'}],next=[];apply(next,entries,retained);assert.equal(next[0].price,1234);assert.equal(next[0].priceObservedAt,retained[0].priceObservedAt);
const expanded=[];assert.equal(apply(expanded,allEntries).length,allEntries.length);
const rr=require('./requested_rr_cohort');
assert(rr.includes({name:'ジュカインGX RR [SM12a 010/173]',setCode:'SM12A',language:'ja'}));
for(const patch of [{setCode:'SM8'},{language:'en'},{identityReviewRequired:true},{name:'ジュカインGX SR',rarity:'SR'}])assert(!rr.includes({name:'ジュカインGX RR',setCode:'SM12A',language:'ja',...patch}));
for(const c of expanded){assert.equal(c.price,null);assert.equal(c.tv30,null);assert.equal(c.priceObservedAt,null);}
const bootstrap=require('./confirmed_camp_products'),registry=require('./confirmed-camp-products.json'),now=Date.parse('2026-11-20T00:00:00Z');
const seeded=bootstrap.seed(expanded,[],registry,{now});assert.equal(seeded.links.length,2);assert.equal(seeded.pricesRecovered,0);
for(const r of seeded.catalog){assert.equal(r.price,null);assert.equal(r.available,null);assert.equal(r.observedAt,null);assert(r.identityVerifiedAt<'2026-11-20');}
assert.deepEqual(bootstrap.seed(expanded,seeded.catalog,registry,{now}).catalog,seeded.catalog,'identity-only bootstrap is idempotent');
const actual=seeded.catalog.map(r=>({...r,price:380,available:false,observedAt:'2026-11-18T00:00:00Z',priceQuarantined:true}));
assert.deepEqual(bootstrap.seed(expanded,actual,registry,{now}).catalog,actual,'keep actual saved prices/stock/times and holds, including out-of-stock');
assert.equal(bootstrap.seed(expanded.map(c=>({...c,language:'en'})),[],registry,{now}).links.length,0);
// Duplicate every seeded identity; registry order and unrelated entries must not matter.
for(const id of seeded.links){
  const entry=registry.entries.find(e=>e.cardId===id),held=bootstrap.seed(expanded,[],{version:1,entries:[...registry.entries,entry]},{now});
  assert(!held.links.includes(id),'ambiguous identity registrations stay held: '+id);
  assert(held.holds.some(h=>h.id===id),'ambiguous registration is reported as held: '+id);
  assert.deepEqual(held.links,seeded.links.filter(x=>x!==id),'only the ambiguous identity is held');
}
const requested=seeded.links,ready=require('./camp_postpass').unreachedTargets(seeded.catalog,requested,{},now);
assert.equal(ready.length,2,'confirmed URLs enter the existing bounded normal-fetch lane, no fake acquisition');
console.log('PASS official single-card supplements: no fake prices/counts, identity deduplication, language and preserved observations');
