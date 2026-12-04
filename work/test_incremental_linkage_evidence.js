const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {build}=require('./build_linkage_evidence_audit');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'linkage-delta-'));
const write=(f,x)=>{fs.mkdirSync(path.dirname(path.join(root,f)),{recursive:true});fs.writeFileSync(path.join(root,f),JSON.stringify(x));};
const now=Date.parse('2026-10-16T00:00:00Z'),name='ピカチュウ SR [S1H 001/060]';
write('data/pokemon-cards.json',[{id:'a',name,language:'ja',identityKey:'same'}]);
const quote={cardId:'a',name,price:1000,observedAt:new Date(now-3600000).toISOString()};
write('work/hareruya2_catalog.json',[quote]);
let a=build(root,now);assert.equal(a.verification.mode,'full');assert.equal(a.verification.verified,1);
const get=()=>JSON.parse(fs.readFileSync(path.join(root,'data/linkage-evidence-details.json'))).rows[0];
const original=get();a=build(root,now+60000);assert.equal(a.verification.reused,1);assert.equal(a.verification.verified,0);
assert.deepEqual(get(),original,'same evidence has the same exact row');
a=build(root,now+49*3600000);assert.equal(a.verification.reused,1);assert.equal(get().stale,true,'cache must not freeze freshness');
write('work/hareruya2_catalog.json',[{...quote,name:'ピカチュウ SR [S1H 002/060]'}]);
a=build(root,now+50*3600000);assert.equal(a.verification.verified,1);assert(get().reasons.length);
a=build(root,now+8*86400000);assert.equal(a.verification.mode,'full');assert.equal(a.verification.verified,1);
assert.equal(build(root,now+8*86400000,{full:true}).verification.mode,'full');
console.log('PASS incremental identity evidence, price/time refresh, changed specification and weekly full audit');

const promo={id:'promo',name:'モクロー ムンク展: プロモ[290 SM-P](プロモーションカード「SM-P」)',language:'ja'};
const pop={cardName:'Rowlet | Munch: A Retrospective |',sourceUrl:'https://www.psacard.com/pop/tcg-cards/2018/pokemon-japanese-sm-promo/155528',
  fetchedAt:new Date(now).toISOString(),psa10Count:10,psaTotal:15,captureVersion:2,completeSnapshot:true,setCode:'SM-P',cardNo:'290'};
write('data/pokemon-cards.json',[promo]);
write('data/psa-population-summary.json',{cards:{promo:{n:pop.cardName,u:pop.sourceUrl,f:pop.fetchedAt,ten:pop.psa10Count,total:pop.psaTotal,m:'saved-print-promo'}}});
write('data/psa-official-populations.json',{rows:[{...pop,cardNo:'291'},pop]});
build(root,now);
assert.equal(get().populationProof.number,'290','PSA evidence uses the same print-number parser as the approved link');
assert.equal(get().populationProof.languageEvidence,true);
