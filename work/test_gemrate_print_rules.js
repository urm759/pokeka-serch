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
// 1ED and unlimited prints share a number (XY era): each only takes its own row
const xy={setCode:'XY7',denominator:81,parallels:['Base','1st Edition'],printRules:{firstEdition:true,secretBase:'any'}};
const lugia=[card('f','ルギアEX SR :1ED [XY7 092/081]','Lugia EX SR :1ED [XY7 092/081]'),card('u','ルギアEX SR [XY7 092/081]','Lugia EX SR [XY7 092/081]')];
const editions=[row('092','Full Art/Lugia EX','1st Edition'),row('092','Full Art/Lugia EX')];
assert.deepEqual(run(editions,lugia,xy).sort(),[['f','1st Edition'],['u','Base']]);
assert.deepEqual(run([editions[0]],[lugia[1]],xy),[],'a 1st Edition row never becomes the unlimited card');
assert.deepEqual(run([editions[1]],[lugia[0]],xy),[],'an unlimited row never becomes the 1ED card');
assert.deepEqual(run(editions,lugia,{...xy,printRules:{secretBase:'any'}}),[['u','Base']],'off by default');
assert.deepEqual(run([row('092','Full Art/Lugia EX','1st Edition-Corrected')],lugia,xy),[],'corrected prints stay unlinked');
assert.deepEqual(run([editions[0],editions[0]],[lugia[0]],xy),[],'two rows for one card');
const ray=card('r','MレックウザEX UR :1ED [XY7 095/081]','M Rayquaza EX UR :1ED [XY7 095/081]');
assert.deepEqual(run([row('095','Full Art/M Rayquaza EX','1st Edition')],[ray],xy),[['r','1st Edition']],'a UR above the set size');
assert.deepEqual(run([row('095','Full Art/M Rayquaza EX','1st Edition')],[ray],{...xy,printRules:{firstEdition:true}}),[],'the UR needs the secret print rule');
// Codes with a hyphen are set codes; "-P" is still a promo number
assert.deepEqual(printed('ピカチュウ [XY-20th 018/072](スターターパック)'),{set:'xy20th',number:18,denominator:72});
assert.deepEqual(printed('カード [XY-BEST 001/171]'),{set:'xybest',number:1,denominator:171});
assert.deepEqual(printed('カメックス: プロモ[S8a-P 003/025]'),{set:'s8ap',number:3,denominator:null});
// A promo number may come before its code; other labels stay unread
assert.deepEqual(printed('ピカチュウ: プロモ[323 S-P](プロモーションカード)'),{set:'sp',number:323,denominator:null});
assert.deepEqual(printed('リザードンEX PROMO [030/XY-P] (2014年)'),{set:'xyp',number:30,denominator:null});
assert.deepEqual(printed('ポンチョを着たピカチュウ: プロモ[XY-P 203/XY-P]'),{set:'xyp',number:203,denominator:null});
for(const label of ['わるいリザードン [PMCG4 No.006]','ミュウ [10th]','ピカチュウV-UNION RRR[s8a 025-028/028]','カード [001/100]'])assert.equal(printed(label),null);
// The Extra Regulation Box has one numbering under two codes; the other BW and XY labels keep their own code
assert.deepEqual(printed('ミュウ [BW 009/048](BW / XY「エクストラレギュレーションBOX」)'),{set:'exbox',number:9,denominator:48});
assert.deepEqual(printed('Rayquaza EX [XY 019/048](BW / XY "Extra Regulation Box")'),{set:'exbox',number:19,denominator:48});
assert.deepEqual(printed('カード [XY 019/048](別の商品)'),{set:'xy',number:19,denominator:48});
assert.deepEqual(printed('カード [XY 104/171](エクストラレギュレーションBOX)'),{set:'xy',number:104,denominator:171});
{ // pack: two packs under one code and one set size never take each other's rows
  const s={setCode:'XY8',denominator:59,printRules:{secretBase:'any',pack:'赤い閃光'}},red=card('red','ミュウツーEX SR [XY8 062/059](拡張パック「赤い閃光」)','Mewtwo EX SR [XY8 062/059](Expansion Pack "Red Flash")'),blue=card('blue','ミュウツーEX SR [XY8 062/059](拡張パック「青い衝撃」)','Mewtwo EX SR [XY8 062/059](Expansion Pack "Blue Impact")'),r=row('062','Full Art/Mewtwo EX');
  assert.deepEqual(run([r],[blue],s),[],'the other pack stays unlinked');assert.deepEqual(run([r],[red,blue],s),[['red','Base']]);
  assert(eligibleCard(red,s)&&!eligibleCard(blue,s)&&eligibleCard(blue,{...s,printRules:{secretBase:'any'}}));
  assert.deepEqual(run([r],[red,blue],{...s,printRules:{secretBase:'any'}}),[],'without the rule the number stays ambiguous');
  const {sets}=require('./gemrate-reviewed-sets.json');for(const x of sets.filter(x=>x.setCode==='XY8'))assert(x.printRules?.pack,'XY8 needs its pack name');
}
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
{ // the one other mirror kind of a set: "Reverse Holo" rows, opt-in
  const rules={masterBall:true,reverseHolo:'monster-ball-mirror'},open={...sv,parallels:[...sv.parallels,'Reverse Holo'],printRules:rules};
  assert.deepEqual(run(three,pika,open).sort(),[['c','Base'],['mb','Master Ball Reverse Holo'],['pb','Reverse Holo']]);
  assert.deepEqual(run(three,pika,{...open,printRules:{masterBall:true}}).sort(),[['c','Base'],['mb','Master Ball Reverse Holo']],'off by default');
  assert.deepEqual(run([three[2]],pika.slice(0,2),open),[],'a reverse holo row never becomes another print');
  assert(eligibleCard(pika[2],open)&&!eligibleCard(pika[2],sv));
}
{ // "-Reverse Foil" on a Base row is the mirror, opt-in
  const s={setCode:'S8A',denominator:28,printRules:{reverseFoil:true}},own=[card('n','ピカチュウ [S8a 001/028]','Pikachu [S8a 001/028]'),card('m','ピカチュウ :ミラー [S8a 001/028]','Pikachu :Mirror [S8a 001/028]')];
  const rows=[row('001','Pikachu-Holo'),row('001','Pikachu-Reverse Foil')],pairs=m=>resolve(rows,context,m,Object.fromEntries(m.map(c=>[c.id,{englishName:c.english}])),{contextProof:'p',...s}).mappings.map(x=>[x.cardId,JSON.parse(x.key)[4]]).sort();
  assert.deepEqual(pairs(own),[['m','Pikachu-Reverse Foil'],['n','Pikachu-Holo']]);
  assert.deepEqual(run(rows,own,{...s,printRules:{}}),[['n','Base']],'off by default');
  assert.deepEqual(run([rows[1]],[own[0]],s),[]);assert.deepEqual(run([rows[0]],[own[1]],s),[]);
}
{ // 1st Edition-Ultra Rare: only the 1ED card of UR rarity, never the unlimited UR or a plain 1ED card
  const s={setCode:'XY2',denominator:80,parallels:['Base','Ultra Rare','1st Edition','1st Edition-Ultra Rare'],printRules:{firstEdition:true}};
  const f=card('f','MリザードンEX UR :1ED [XY2 088/080]','M Charizard EX UR :1ED [XY2 088/080]'),u=card('u','MリザードンEX UR [XY2 088/080]','M Charizard EX UR [XY2 088/080]');
  const rows=[row('088','M Charizard EX','1st Edition-Ultra Rare'),row('088','M Charizard EX','Ultra Rare')];
  assert.deepEqual(run(rows,[f,u],s).sort(),[['f','1st Edition-Ultra Rare'],['u','Ultra Rare']]);
  assert.deepEqual(run([rows[0]],[u],s),[],'not the unlimited card');assert.deepEqual(run([rows[1]],[f],s),[],'not the 1ED card');
  assert.deepEqual(run(rows,[f,u],{...s,printRules:{}}),[['u','Ultra Rare']],'off by default');
  assert.deepEqual(run([rows[0]],[f],{...s,parallels:['Base','1st Edition']}),[],'the label has to be registered');
  assert.deepEqual(run([rows[0]],[card('r','MリザードンEX RR :1ED [XY2 088/080]','M Charizard EX RR :1ED [XY2 088/080]')],s),[],'rarity must agree');
}
{ // Amazing Rare: domestic "AR" inside the set size, provider "Base"
  const s={setCode:'S3A',denominator:76,printRules:{amazingRare:true}},c=card('a','ジラーチ AR[S3a 056/076]','Jirachi A[S3a 056/076]');
  assert.deepEqual(run([row('056','Jirachi-Holo')],[c],s),[['a','Base']]);assert.deepEqual(run([row('056','Jirachi-Holo')],[c],{...s,printRules:{}}),[]);
  assert.deepEqual(run([row('080','Jirachi')],[card('b','ジラーチ AR[S3a 080/076]','Jirachi AR[S3a 080/076]')],s),[],'an art rare above the set size is not an Amazing Rare');
}
{ // the card mark comes from the Japanese name only when the English label lacks it
  const s={setCode:'SV10',denominator:98,parallels:['Base','Special Art Rare'],printRules:{nameSuffix:true}},c=card('t','ロケット団のミュウツーex SAR [SV10 130/098]',"Team Rocket's Mewtwo SAR [SV10 130/098]"),r=row('130',"Team Rocket's Mewtwo EX",'Special Art Rare');
  assert.deepEqual(run([r],[c],s),[['t','Special Art Rare']]);assert.deepEqual(run([r],[c],{...s,printRules:{}}),[]);
  assert.deepEqual(run([{...r,Name:"Team Rocket's Mewtwo"}],[c],s),[],'the plain name is another card');
}
{ // Hyper Rare as a print label, and reviewed label differences of one number
  const s={setCode:'S12',denominator:98,parallels:['Base','Hyper Rare'],printRules:{}},c=card('h','ルギアVSTAR HR[S12 118/098]','Lugia VSTAR HR[S12 118/098]'),r=row('118','Full Art/Lugia Vstar','Hyper Rare');
  assert.deepEqual(run([r],[c],s),[['h','Hyper Rare']]);assert.deepEqual(run([r],[card('h','ルギアVSTAR SR[S12 118/098]','Lugia VSTAR SR[S12 118/098]')],s),[]);
  const names=[{number:101,source:'Marshadow & Machamp GX',english:'Marshadow & Kairiky GX',evidence:['a','b']}],m={setCode:'SM10',denominator:95,printRules:{secretBase:'full-art',names}};
  const k=card('k','マーシャドー&カイリキーGX SR[SM10 101/095]','Marshadow & Kairiky GX SR[SM10 101/095]'),kr=row('101','Full Art/Marshadow & Machamp GX');
  assert.deepEqual(run([kr],[k],m),[['k','Base']]);
  for(const bad of [{...names[0],evidence:['a']},{...names[0],number:102}])assert.deepEqual(run([kr],[k],{...m,printRules:{secretBase:'full-art',names:[bad]}}),[]);
}
{ // reviewed promo prints: exactly the one campaign label per number
  const label='Pokemon Center Kanazawa Opening',c=card('p','カナザワのピカチュウ: プロモ[S-P 144](プロモーションカード「S-P」)','Pikachu: PROMO[S-P 144](S-P Promotional cards)'),plain=card('q','ピカチュウ P [S-P 145](カードファイルセット)','Pikachu P [S-P 145](Card file set)');
  const promo=(prints,numbers=[144,145])=>({setCode:'S-P',denominator:null,parallels:[label,'Other'],promoCampaign:{domesticMarker:'プロモーションカード',parallels:[label,'Other'],numbers,prints}});
  const both=promo({144:label,145:label}),r=row('144','Pikachu',label),q=row('145','Pikachu',label);
  assert.deepEqual(run([r,q],[c,plain],both).sort(),[['p',label],['q',label]],'a reviewed number does not depend on the domestic product text');
  assert.deepEqual(run([{...r,Parallel:'Other'}],[c],both),[],'another campaign at that number');
  assert.deepEqual(run([q],[plain],promo({144:label})),[],'a number without a reviewed print keeps the marker rule');
  assert.deepEqual(run([r],[c,{...c,id:'p2',identityKey:'p2'}],both),[],'two domestic cards at one number');
  assert.deepEqual(run([r],[{...c,name:c.name.replace('プロモ[','エラー/プロモ[')}],both),[],'error prints');
  assert.throws(()=>run([r],[c],promo({144:'Unlisted'})));assert.throws(()=>run([r],[c],promo({999:label})));
  // every registered print names one listed number, and no reviewed print is a flawed one
  const {sets}=require('./gemrate-reviewed-sets.json');for(const s of sets){const p=s.promoCampaign;if(!p?.prints)continue;
    for(const [n,l] of Object.entries(p.prints))assert(p.numbers.includes(Number(n))&&p.parallels.includes(l)&&!/Missing|Error|Corrected/.test(l),s.setCode+' '+n);
    assert.deepEqual(p.parallels,s.automaticReference.parallels);}
  for(const s of sets)for(const n of [...(s.promoCampaign?.names||[]),...(s.printRules?.names||[])])assert(n.evidence.length>=2&&n.evidence.every(u=>/^https:\/\//.test(u))&&n.note,s.setCode+' '+n.number);
  for(const s of sets)assert.equal(s.automaticReference?.parallels.includes('Reverse Holo')||false,Boolean(s.printRules?.reverseHolo),s.setCode);
}
{ // a sheet without card numbers: only empty numbers, and the reviewed name picks the card
  const mew=card('mew','はじまりの樹のミュウ [10th](ダイヤモンドパール「映画10周年記念 プレミアムシート」)','The Tree of Beginnings Mew [10th](Diamond Pearl "Movie 10th Anniversary Premium Sheet")'),lugia=card('lugia','爆誕のルギア [10th](ダイヤモンドパール「映画10周年記念 プレミアムシート」)','Explosive Birth Lugia [10th](Diamond Pearl "Movie 10th Anniversary Premium Sheet")');
  const names=[{number:0,source:"Tree of Beginning's Mew",english:'The Tree of Beginnings Mew',evidence:['a','b']}],s={setCode:'10TH',denominator:11,printRules:{unnumbered:true,names}};
  const rows=[row('',"Tree of Beginning's Mew-Holo"),row('','Explosive Birth Lugia-Holo')];
  assert.deepEqual(run(rows,[mew,lugia],s),[['mew','Base'],['lugia','Base']]);
  assert.deepEqual(run(rows,[mew,lugia],{...s,printRules:{names}}),[],'off by default');
  assert.deepEqual(run([row('0','Explosive Birth Lugia-Holo'),row('12a','Explosive Birth Lugia-Holo')].slice(1),[lugia],s),[],'a strange number is not an empty one');
  assert.deepEqual(run([rows[1],row('','Explosive Birth Lugia')],[lugia],s),[],'two rows for one card');
}
{ // 1ED mirrors: the domestic card marked mirror and 1ED, never the plain 1ED card or the unlimited mirror
  const pack='(拡張パック「ソウルシルバーコレクション」)',plain=card('plain','ピカチュウ ● :1ED [L1-S 032/070]'+pack,'Pikachu :1ED [L1-S 032/070](x)'),both=card('both','ピカチュウ ● :ミラー :1ED [L1-S 032/070]'+pack,'Pikachu :Mirror :1ED [L1-S 032/070](x)'),mirror=card('mirror','ピカチュウ ● :ミラー [L1-S 032/070]'+pack,'Pikachu :Mirror [L1-S 032/070](x)');
  const rules={firstEdition:true,reverseFoil:true,firstMirror:true},s={setCode:'L1S',denominator:70,parallels:['Base','1st Edition'],printRules:rules},all=[plain,both,mirror];
  const first=row('032','Pikachu','1st Edition'),foil=row('032','Pikachu-Reverse Foil','1st Edition'),open=row('032','Pikachu-Reverse Foil');
  assert.deepEqual(run([first,foil,open],all,s),[['plain','1st Edition'],['both','1st Edition'],['mirror','Base']]);
  assert.deepEqual(run([foil],[plain,mirror],s),[],'no card marked with both');assert.deepEqual(run([open],[plain,both],s),[]);
  assert.deepEqual(run([foil],all,{...s,printRules:{firstEdition:true}}),[],'off by default');
}
{ // the BW Shiny Collection shares its code with a Sword & Shield starter set
  const {printed}=require('./gemrate_identity_match');
  assert.equal(printed('ピカチュウ U :1ED [SC 007/020](コンセプトパック「シャイニーコレクション」)').set,'scbw');
  assert.equal(printed('リザードンVMAX [SC 002/021](スターターセットVMAX「リザードン」)').set,'sc');
}
assert.equal(links.RULE,'exact-reviewed-set-v1');
console.log('PASS GemRate print rules: off by default, one card and one row per number, mirrors never mixed with ordinary prints');