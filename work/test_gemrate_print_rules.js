// Print rules (master ball mirror, unlabelled secret prints, trainer suffix) stay off unless a set enables them.
const assert=require('node:assert/strict'),{resolve,printed,eligibleCard}=require('./gemrate_identity_match'),links=require('./gemrate_confirmed_links');
const context={grader:'PSA',language:'Japanese',set:'saved Japanese set',year:2022};
const card=(id,name,english)=>({id,name,identityKey:id,language:'ja',english});
const run=(rows,cards,options)=>resolve(rows,context,cards,Object.fromEntries(cards.map(c=>[c.id,{englishName:c.english}])),{contextProof:'proof',...options}).mappings.map(m=>[m.cardId,JSON.parse(m.key)[5]]);
const row=(n,Name,Parallel='Base')=>({'Card #':n,Name,Parallel});
const s12={setCode:'S12A',denominator:172,printRules:{secretBase:'full-art'}},mew=card('mew','ミュウ AR[s12a 183/172]','Mew AR[s12a 183/172]'),mewRow=row('183','Full Art/Mew');
assert.deepEqual(run([mewRow],[mew],s12),[['mew','Base']]);
assert.deepEqual(run([mewRow],[mew],{...s12,printRules:null}),[],'off by default');
for(const bad of [row('183','Mew'),row('184','Full Art/Mew'),row('183','Full Art/Mewtwo'),row('183','Full Art/Mew','Missing Texture')])assert.deepEqual(run([bad],[mew],s12),[]);
assert.deepEqual(run([mewRow,row('183','Full Art/Mew Error')],[mew],s12),[],'two Base rows at one number');
assert.deepEqual(run([mewRow],[mew,card('other','ミュウ :別仕様 AR[s12a 183/172]','Celebi AR[s12a 183/172]')],s12),[],'two domestic cards at one number');
const inside=card('in','ミュウ AR[s12a 100/172]','Mew AR[s12a 100/172]');assert.deepEqual(run([row('100','Full Art/Mew')],[inside],s12),[],'only numbers above the set size');
const hr=card('hr','ミュウGX HR[s12a 190/172]','Mew GX HR[s12a 190/172]');assert.deepEqual(run([row('190','Full Art/Mew GX')],[hr],s12),[],'Hyper label is still required');
// master ball mirror and the ordinary print share a number
const sv={setCode:'SV2A',denominator:165,parallels:['Base','Master Ball Reverse Holo'],printRules:{masterBall:true}};
const pika=[card('c','ピカチュウ C[SV2a 025/165]','Pikachu C[SV2a 025/165]'),card('mb','ピカチュウ C: マスターボールミラー[SV2a 025/165]','Pikachu C: Master Ball Mirror[SV2a 025/165]'),card('pb','ピカチュウ C: モンスターボールミラー[SV2a 025/165]','Pikachu C: Poke Ball Mirror[SV2a 025/165]')];
const three=[row('025','Pikachu'),row('025','Pikachu','Master Ball Reverse Holo'),row('025','Pikachu','Reverse Holo')];
assert.deepEqual(run(three,pika,sv).sort(),[['c','Base'],['mb','Master Ball Reverse Holo']],'poke ball mirrors stay unlinked');
assert.deepEqual(run(three,pika,{...sv,printRules:null}),[['c','Base']]);
assert.deepEqual(run([three[1]],[pika[0]],sv),[],'a master ball row never becomes the ordinary print');
assert.deepEqual(run([three[0]],[pika[1]],sv),[],'an ordinary row never becomes the mirror');
assert(eligibleCard(pika[1],sv)&&!eligibleCard(pika[1],{})&&!eligibleCard(pika[2],sv));
// trainer suffix
const sm={setCode:'SM11B',denominator:49,printRules:{trainerSuffix:true}},lillie=card('l','ソルガレオ&ルナアーラGX (リーリエ) RR[SM11b 020/049]','Solgaleo & Lunala GX (Lillie) RR[SM11b 020/049]'),lr=row('020','Solgaleo & Lunala GX');
assert.deepEqual(run([lr],[lillie],sm),[['l','Base']]);assert.deepEqual(run([lr],[lillie],{...sm,printRules:null}),[]);
assert.deepEqual(run([lr],[lillie,card('l2','ソルガレオ&ルナアーラGX (別) RR[SM11b 020/049]','Solgaleo & Lunala GX (Other) RR[SM11b 020/049]')],sm),[]);
// labelled rarities must agree
const shiny=card('s','ピカチュウ S [SV4a 236/190]','Pikachu S [SV4a 236/190]'),s4={setCode:'SV4A',denominator:190,parallels:['Base','S','Ssr'],printRules:{trainerSuffix:true}};
assert.deepEqual(run([row('236','Pikachu','S')],[shiny],s4),[['s','S']]);for(const p of ['Ssr','Base'])assert.deepEqual(run([row('236','Pikachu',p)],[shiny],s4),[]);
assert.deepEqual(printed('ピィ P [S8a-P 009/025]'),{set:'s8ap',number:9,denominator:null});
assert.equal(printed('_のピカチュウ プロモ [S8a-P I 007/025]'),null,'foreign print');
{ // the registered sets: no set page twice, and one promo code with two years never shares a number
  const {sets}=require('./gemrate-reviewed-sets.json');assert.equal(new Set(sets.map(s=>s.set+'|'+s.year)).size,sets.length);
  const byCode={};for(const s of sets)(byCode[s.setCode]||=[]).push(s);
  for(const same of Object.values(byCode).filter(x=>x.length>1)){const n=same.flatMap(s=>s.promoCampaign?.numbers||[NaN]);assert(n.every(Number.isInteger)&&new Set(n).size===n.length);}
  for(const s of sets)assert.equal(s.automaticReference?.parallels.includes('Master Ball Reverse Holo')||false,s.printRules?.masterBall===true,s.setCode);
}
assert.equal(links.RULE,'exact-reviewed-set-v1');
console.log('PASS GemRate print rules: off by default, one card and one row per number, mirrors never mixed with ordinary prints');