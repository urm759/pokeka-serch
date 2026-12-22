const assert=require('node:assert/strict'),{printed,resolve,matchesReviewedPrint}=require('./gemrate_identity_match'),{key}=require('./gemrate_csv_import');
const context={grader:'PSA',language:'Japanese',set:'saved Japanese set',year:2021};
const rows=[{'Card #':'071',Name:'Full Art/Leafeon V',Parallel:'Base'},
 {'Card #':'070',Name:'Full Art/Leafeon V',Parallel:'Base'},
 {'Card #':'071',Name:'Full Art/Leafeon V',Parallel:'Missing Texture'}];
const cards=[{id:'sa',name:'リーフィアV SR: SA[S6a 071/069]',identityKey:'sa',language:'ja'},
 {id:'sr',name:'リーフィアV SR[S6a 070/069]',identityKey:'sr',language:'ja'}];
const english={sa:{englishName:'Leafeon V SR: SA[S6a 071/069]'},sr:{englishName:'Leafeon V SR[S6a 070/069]'}};
const options={setCode:'S6a',denominator:69,contextProof:'saved-page-hash',heldKeys:[key(rows[0],context)]};
const r=resolve(rows,context,cards,english,options);assert.equal(r.mappings.length,2);assert(r.mappings.find(r=>r.cardId==='sa').hold);assert.equal(r.review[0].reason,'special-parallel-unresolved');
assert.equal(resolve(rows,context,[...cards,{...cards[0],id:'duplicate'}],{...english,duplicate:english.sa},options).mappings.length,1);
for(const extra of [{language:'en'},{name:'リーフィアV SR: SA[S6a 071/070]'},{identityKey:null},{identityReviewRequired:true}])assert.equal(resolve([rows[0]],context,[{...cards[0],...extra}],english,options).mappings.length,0);
assert.equal(resolve([rows[0]],context,cards,{...english,sa:{englishName:'Glaceon V SR: SA[S6a 071/069]'}},options).mappings.length,0);
assert.throws(()=>resolve(rows,{...context,grader:'CGC'},cards,english,options));
const energy={id:'energy',name:'基本悪エネルギー UR[S6a 101/069]',identityKey:'energy',language:'ja'};
const energyEnglish={energy:{englishName:'Basic Darkness Energy UR[S6a 101/069]'}};
const energyRow={'Card #':'101',Name:'Darkness Energy',Parallel:'Ultra Rare'};
assert.equal(resolve([energyRow],context,[energy],energyEnglish,options).mappings.length,1);
for(const row of [{...energyRow,'Card #':'100'},{...energyRow,Parallel:'Missing Texture'},{...energyRow,Name:'Special Darkness Energy'}])
  assert.equal(resolve([row],context,[energy],energyEnglish,options).mappings.length,0);
assert.equal(resolve([energyRow],context,[{...energy,name:'別カード UR[S6a 101/069]'}],energyEnglish,options).mappings.length,0);
const shake={id:'shake',name:'ぐんぐんシェイク UR[S6a 099/069]',identityKey:'shake',language:'ja'};
const shakeEnglish={shake:{englishName:'Boost Shake UR[S6a 099/069]'}};
const shakeRow={'Card #':'099',Name:'Full Art/Vigor Shake',Parallel:'Ultra Rare'};
assert.equal(resolve([shakeRow],context,[shake],shakeEnglish,options).mappings.length,1);
for(const bad of [{...shake,name:'ぐんぐんシェイク UR[S6a 100/069]'},{...shake,name:'ぐんぐんシェイク UR[S6a 099/070]'},{...shake,name:'別カード UR[S6a 099/069]'}])
  assert.equal(resolve([shakeRow],context,[bad],shakeEnglish,options).mappings.length,0);
assert.equal(resolve([{...shakeRow,Parallel:'Missing Texture'}],context,[shake],shakeEnglish,options).mappings.length,0);
{
 // SM9 114: GemRate has the tag team in the other order. Number, rarity and both names still have to agree.
 const team={id:'team',name:'ラティアス&ラティオスGX HR [SM9 114/095]',identityKey:'team',language:'ja'},sm9={setCode:'SM9',denominator:95,contextProof:'saved-page-hash'};
 const teamEnglish={team:{englishName:'Latias & Latios GX HR [SM9 114/095]'}},row={'Card #':'114',Name:'Full Art/Latios & Latias GX-Hyper',Parallel:'Base'};
 const links=(r,e=teamEnglish)=>resolve([r],context,[team],e,sm9).mappings.length;
 assert.equal(links(row),1);
 for(const bad of [{...row,'Card #':'104'},{...row,Name:'Full Art/Latios & Latias GX'},{...row,Name:'Full Art/Latios & Celebi GX-Hyper'},{...row,Name:'Full Art/Latios GX-Hyper'}])assert.equal(links(bad),0);
}
assert.deepEqual(printed(cards[0].name),{set:'s6a',number:71,denominator:69});
assert.deepEqual(printed('Pikachu [SV-P 001]'),{set:'svp',number:1,denominator:null});
assert.equal(printed('Pikachu [SM3++ 001/072]'),null);

// Local print fixtures. The GemRate page labels and rows need separate source evidence.
for(const [setCode,denominator,number,name,en] of [
  ['SM3+',72,'075','ミュウツーGX','Mewtwo GX'],
  ['SM4+',114,'118','スイレン','Lana'],
  ['SM5+',50,'054','ディアルガGX','Dialga GX']
]){
  const label=`SR[${setCode} ${number}/${String(denominator).padStart(3,'0')}]`;
  const card={id:setCode,name:`${name} ${label}`,identityKey:setCode,language:'ja'};
  const translation={englishName:`${en} ${label}`};
  const expected={set:setCode.toLowerCase(),number:Number(number),denominator};
  assert.deepEqual(printed(card.name),expected);
  assert.deepEqual(printed(translation.englishName),expected);
  const row={'Card #':number,Name:`Full Art/${en}`,Parallel:'Base'};
  const scope={setCode,denominator,contextProof:'offline-fixture'};
  const withoutPlus=setCode.slice(0,-1);
  const plain={...card,id:withoutPlus,name:card.name.replace(setCode,withoutPlus)};
  const names={[card.id]:translation,[plain.id]:{englishName:translation.englishName.replace(setCode,withoutPlus)}};
  const matched=resolve([row],context,[card,plain],names,scope).mappings;
  assert.deepEqual(matched.map(m=>[m.cardId,m.identityKey]),[[card.id,card.identityKey]]);
  assert.deepEqual(resolve([row],context,[card,plain],names,{...scope,setCode:withoutPlus}).mappings,
    resolve([row],context,[plain],names,{...scope,setCode:withoutPlus}).mappings);
  assert.equal(resolve([row],context,[card,plain],{...names,[card.id]:names[plain.id]},scope).mappings.length,0);
  assert.equal(resolve([row],context,[card,{...card,id:'duplicate'}],{...names,duplicate:translation},scope).review[0].reason,'ambiguous-catalog');
  assert.equal(resolve([row,row],context,[card],names,scope).review[0].reason,'multiple-source-specifications');
}
for(const [domestic,name,source,parallel] of [
  ['SR: SA','Pikachu SR: SA','Full Art/Pikachu','Base'],
  ['SSR','Pikachu SSR','Full Art/Pikachu','Base'],
  ['(N) HR','Pikachu (N) HR','Full Art/Pikachu-Hyper','Base'],
  ['BWR','Pikachu BWR','Pikachu','BW Rare'],
  ['SAR仕様','Pikachu SAR Style','Pikachu','Base'],
  ['R: マスターボールミラー','Pikachu R: Master Ball Mirror','Pikachu','Master Ball Reverse Holo'],
]){
  const card={name:`ピカチュウ ${domestic}[SV2a 094/165]`};
  const english=`${name} [SV2a 094/165]`;
  const scope={setCode:'SV2A',denominator:165};
  const row={'Card #':'０９４／１６５',Name:source,Parallel:parallel};
  assert(matchesReviewedPrint(card,english,row,scope),domestic);
  for(const patch of [{'Card #':'094/166'},{'Card #':'094-A'},{Name:'Other Pokémon'},{Parallel:'Missing Texture'}]){
    assert(!matchesReviewedPrint(card,english,{...row,...patch},scope),domestic);
  }
  assert(!matchesReviewedPrint(card,english,{...row,Name:source.endsWith('-Hyper')?source.replace(/-Hyper$/,''):source+'-Hyper'},scope));
  assert(!matchesReviewedPrint(card,english.replace('SV2a','SV2D'),row,scope));
}
assert(!matchesReviewedPrint({name:'ゲンガー R:[SV2a 094/165]'},'Gengar R: Master Ball Mirror [SV2a 094/165]',
  {'Card #':'094',Name:'Gengar',Parallel:'Master Ball Reverse Holo'},{setCode:'SV2A',denominator:165}));
console.log('PASS GemRate exact Japanese set/number/name/finish, SA vs SR, duplicate candidates, foreign and persistent discrepancy hold');
