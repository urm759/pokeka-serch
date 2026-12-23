const assert=require('node:assert/strict'),adapter=require('./public_mail_buybacks');
const cards=require('../data/pokemon-cards.json'),at='2026-10-25T06:11:38.000Z',url='https://fukufuku-toreka.com/tradingcard/pokemon-1/';
const row=(name,no,rarity='SAR',grade='PSA10',price='¥60,000')=>`<tr>${[name,no,rarity,grade,price].map(x=>`<td>${x}</td>`).join('')}</tr>`;
const html=rows=>`<meta property="article:modified_time" content="2026-10-24T10:48:53+00:00"><table id="tablepress-3"><tr><th>商品名</th><th>型番</th><th>レアリティ</th><th>種類</th><th>買取金額</th></tr>${rows}</table>`;
let result=adapter.fukufuku(html(row('ミュウex','205/165')+row('イーブイ','062/SV-P','P')+row('AR/CHR/SAR','','','', '¥3,500')),cards,at,url);
assert.equal(result.items.length,2);assert.equal(result.heldRows,1);
assert.deepEqual(result.items.map(x=>x.verifiedCardId),['pk-43864','x-122054']);
assert(result.items.every(x=>x.fulfilment==='mail'&&x.observedAt===at&&x.sourceUpdatedAt===null&&x.quoteUpdatedAt===null));
assert.equal(result.items[0].pageUpdatedAt,'2026-10-24T10:48:53+00:00');
assert.equal(result.fullListing,false,'unresolved rows never prove that an absent card ended listing');
for(const title of ['ミュウex 英語版','ミュウex メタルカード']) {
  assert.equal(adapter.fukufuku(html(row(title,'205/165')),cards,at,url).items[0].verifiedCardId,null,title);
}
assert.equal(adapter.fukufuku(html(row('ピカチュウ','175/XY-P','P')),cards,at,url).items[0].verifiedCardId,null,
  'an unspecified promo cannot select an event-organizer printing merely because its short name matches');
assert.equal(adapter.fukufuku(html(row('リーリエ','066/060','SR')),cards,at,url).items[0].verifiedCardId,'pk-1586',
  'parenthesized catalogue aliases do not erase a documented rarity');
result=adapter.fukufuku(html(row('ミュウex','205/165')+row('ミュウex','205/165')),cards,at,url);
assert.equal(result.items.length,1,'duplicate rows do not create a second shop or observation');
result=adapter.fukufuku(html(row('ミュウex','205/165')+row('ミュウex','205/165','SAR','PSA10','¥65,000')),cards,at,url);
assert.equal(result.items[0].verifiedCardId,null,'conflicting duplicate is held, never highest-price selection');
assert.throws(()=>adapter.fukufuku('<table></table>',cards,at,url),/形式変更/);
const shop=require('./update_shop_buybacks').SHOPS.find(s=>s.id==='fukufuku-mail');
assert.equal(shop.fulfilment,'mail');assert.equal(shop.merchantId,'fukufuku');
assert.match(shop.conditions,/持込不可/);
const permissions=require('./buyback-source-permissions.json').sources;
assert.equal(require('./update_shop_buybacks').SHOPS.find(s=>s.id==='cardshop151-store').fulfilment,'both');
const cancelled=['otachu-akiba5-mail','kaitori-toban-mail'];
for(const id of cancelled){
  assert.equal(permissions[id].status,'retired');assert.equal(permissions[id].cancelledByUser,true);
  assert(!require('./update_shop_buybacks').SHOPS.some(s=>s.id===id),'cancelled additions cannot be scheduled');
}
const original={dates:['2026-10-25'],shops:Object.fromEntries([...cancelled,'fukufuku-mail'].map(id=>[id,{name:id}])),
  cards:{one:{shops:Object.fromEntries([...cancelled,'fukufuku-mail'].map(id=>[id,{price:100,c30:1,avg30:100,listingActive:true}]))}}};
const excluded=require('./apply_buyback_retirements').exclude(original,cancelled);
assert.deepEqual(Object.keys(excluded.shops),['fukufuku-mail']);
assert.deepEqual(Object.keys(excluded.cards.one.shops),['fukufuku-mail']);
assert.equal(excluded.cards.one.currentShops,1);assert.equal(excluded.cards.one.shop30,1);
assert.equal(Object.keys(original.shops).length,3,'history input is not deleted');
console.log('PASS public mail tables: specifications, quote/page/observation dates, guarantees, duplicates, conflicts, mail-only');

// 「マスボ」と略した題名は、同じ番号の普通のカードではなくマスターボールミラーへつなぐ。
{
  const names=require('./buyback_mirror_names'),{buildMatcher}=require('./update_shop_buybacks');
  const base={id:'base',name:'ブラッキー [SV8a 092/187](テラスタルフェスex)',snkPsa10Price:10000},master={id:'master',name:'ブラッキー :マスターボールミラー [SV8a 092/187](テラスタルフェスex)',snkPsa10Price:28000};
  const monster={id:'monster',name:'ブラッキー :モンスターボールミラー [SV8a 092/187](テラスタルフェスex)',snkPsa10Price:5500},match=buildMatcher([base,master,monster]);
  for(const [name,id] of [['マスボ ブラッキー 092/187','master'],['マスボブラッキー 092/187','master'],['ブラッキー(マスボミラー) - 092/187','master'],
    ['ブラッキー(マスターボールミラー) 092/187','master'],['モンボ ブラッキー 092/187','monster'],['ブラッキー 092/187','base']])assert.equal(match({name})?.card.id,id,name);
  const {resolveSavedItem}=require('./build_buyback_observation_summary');
  assert.equal(resolveSavedItem({name:'ゲンガー(マスボミラー)  094/165',grade:'PSA10',currency:'JPY'},cards).cardId,'x-128212');
  const rows=()=>({shop:[{shopItemId:'1',name:'マスボ ブラッキー 092/187',price:24500,cardId:'base'}]});
  let catalog=rows(),history={shops:{shop:{base:[null,24000,24500]}}},itemMatches={'shop:1':'base'};
  assert.equal(names.repairSaved({catalog,history,itemMatches,matchCard:match}).length,1);
  assert.deepEqual([catalog.shop[0].cardId,history.shops.shop,itemMatches],['master',{master:[null,24000,24500]},{}]);
  assert.equal(names.repairSaved({catalog,history,itemMatches,matchCard:match}).length,0,'2回目は何もしない');
  catalog=rows();catalog.shop.push({shopItemId:'2',name:'ブラッキー 092/187',price:9000,cardId:'base'});history={shops:{shop:{base:[9000]}}};
  names.repairSaved({catalog,history,matchCard:match});assert.deepEqual(history.shops.shop,{base:[9000]},'普通のカードの行もある店の記録は動かさない');
  const now=Date.parse('2026-12-24T00:00:00Z'),quote=price=>({shops:{shop:{price,observedAt:'2026-12-23T15:00:00Z'}}});
  const other=[base,master].map(card=>({...card,id:card.id+'2',name:card.name.replace('092','093')}));
  assert.equal(names.issues([base,master,...other],{cards:{base:quote(24500),base2:quote(24500)}},now).length,1);
  assert.equal(names.issues([base,master,...other],{cards:{base:quote(9000),base2:quote(9000),master:quote(24500)}},now).length,0);
}
