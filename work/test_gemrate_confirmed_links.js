const assert=require('node:assert/strict'),links=require('./gemrate_confirmed_links'),csv=require('./gemrate_csv_import');
const c={id:'a',name:'ミュウex SAR[SV2a 205/165]',language:'ja',rarity:'SAR',identityKey:'ja|sv2a|205|sar'},english={a:{englishName:'Mew ex SAR[SV2a 205/165]',fetchedAt:'2026-10-01'}};
const context={grader:'PSA',language:'Japanese',set:'Japanese 151',year:2023},row={'Card #':'205',Name:'Mew EX',Parallel:'Special Art Rare',Gems:'8',Total:'10'};
const s={setCode:'SV2A',set:context.set,year:context.year,automaticReference:{rule:links.RULE,parallels:['Special Art Rare','Base']}},opts={setCode:'SV2A',denominator:165,contextProof:'original-proof',parallels:s.automaticReference.parallels};
const registry={version:1,rule:links.RULE,links:{}};
let first=links.resolve([row],context,[c],english,opts,registry);assert.equal(first.added,1);assert.equal(first.reused,0);
const key=csv.key(row,context),before=JSON.stringify(registry.links[key]);
let next=links.resolve([{...row,Gems:'9',Total:'11'}],context,[c],english,opts,registry);
assert.equal(next.added,0);assert.equal(next.reused,1);assert.equal(JSON.stringify(registry.links[key]),before,'counts/receipt times never change identity evidence');
assert(links.authorized({identity:key},c,s,registry,english));
for(const change of [{identityKey:'changed'},{language:'en'},{identityReviewRequired:true},{name:'ミュウex SAR[SV2a 206/165]'}]){
 const changed={...c,...change},result=links.resolve([row],context,[changed],english,opts,registry);
 assert.equal(result.mappings.length,0);assert.equal(result.review[0].reason,'confirmed-identity-changed');assert(!links.authorized({identity:key},changed,s,registry,english));
}
const held=links.resolve([row],context,[c],english,{...opts,heldKeys:[key]},registry);assert.equal(held.mappings[0].hold,true);
assert.equal(links.resolve([{...row,Parallel:'Special Art Rare-Missing Texture'}],context,[c],english,opts,registry).mappings.length,0);
assert.equal(links.resolve([{...row,Parallel:'Base'}],context,[c],english,opts,registry).mappings.length,0,'SAR is not a base finish');
const same=links.revision(s,[c],english,[]);assert.equal(links.revision(s,[c,{id:'other',name:'別[SM9 001/095]'}],{...english,a:{...english.a,fetchedAt:'2026-11-02'}},[]),same,'unrelated card and fetch date do not trigger whole inbox replay');
for(const variant of ['mirror','master-ball-mirror','metal','error','sar-style']){
 const changed={...c,variant};assert(!links.authorized({identity:key},changed,s,registry,english));
 assert.equal(require('./gemrate_identity_match').resolve([row],context,[changed],english,opts).mappings.length,0,'unknown processing cannot be matched from ordinary English name');
}
assert.notEqual(links.revision(s,[{...c,identityKey:'changed'}],english,[]),same);
const fs=require('node:fs'),path=require('node:path'),{mock}=require('node:test');
const read=fs.readFileSync;
const catalog=mock.method(fs,'readFileSync', (file, ...args) => {
 if(file===path.join('fixture','data/pokemon-cards.json'))return JSON.stringify([c]);
 return read(file,...args);
});
const originalDate=Date;
const registered={version:1,rule:links.RULE,legacyIds:['a',...Array.from({length:49},(_,i)=>'fixture-'+i)],automatic:{}};
const summary={version:2,source:'GemRate',grader:'PSA',scope:'reviewed-csv-reference',
 fields:['identityKey','psa10','total','sourceDate','sourceUrl'],
 cards:{a:[c.identityKey,8,10,null,'https://www.gemrate.com/item-details?grader=psa']}};
try{
 for(const [today,tomorrow] of [['2027-01-01','2027-01-02'],['2027-05-12','2027-05-13']]){
  for(const hour of ['00:00:00','08:59:59','09:00:00']){
   const time=originalDate.parse(today+'T'+hour+'+09:00');
   global.Date=class extends originalDate{
    constructor(...args){super(...(args.length?args:[time]));}
    static now(){return time;}
   };
   summary.cards.a[3]=today;
   assert.equal(links.validatePublic('fixture',summary,registered),true);
   summary.cards.a[3]=tomorrow;
   assert.throws(()=>links.validatePublic('fixture',summary,registered),/Invalid public reference/);
  }
 }
}finally{global.Date=originalDate;catalog.mock.restore();}
console.log('PASS persistent exact identity reuse, count refresh, specification change hold, unresolved finish, source discrepancy and scoped replay');
