const fs=require('node:fs'),path=require('node:path');
const {extractLanguage}=require('./card_identity');
const rawReference=require('./raw_condition_reference');
const oldSealedHold='未開封仕様を通常素体へ代用不可';
function sealedCandidate(row,card) {
  if(rawReference.condition(row.title || row.name || '')!=='sealed-single')return false;
  if(!rawReference.sameIssue(card,row.title || row.name || ''))return false;
  return !(row.cardMismatchSuspected && row.identityHoldReason!==oldSealedHold);
}
function markSealed(row,card) {
  if(!sealedCandidate(row,card))return false;
  Object.assign(row,{rawCondition:'sealed-single',referenceOnly:true,conditionAccepted:false,
    conditionReason:'単品未開封・参考集計のみ。状態A購入価格/PSA10率に代用しない',
    identityVerified:true,cardMismatchSuspected:false,matchStatus:'verified-reference',identityHoldReason:null});
  return true;
}
function recordReference(root,source,row,card) {
  if(!markSealed(row,card))return false;
  const file=path.join(root,'work/single-sealed-reference-quotes.json');let rows=[];
  try{rows=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
  const key=source+'|'+row.detailUrl,byKey=new Map(rows.map(r=>[r.source+'|'+r.detailUrl,r]));
  const old=byKey.get(key);
  if(!old||(Date.parse(row.observedAt)||-Infinity)>=(Date.parse(old.observedAt)||-Infinity))byKey.set(key,{...row,source});
  require('./acquisition_retry').atomicWrite(file,[...byKey.values()],0);return true;
}
// Variants printed under the same number as the normal card. A product title and a card
// name must agree both ways on these marks; otherwise the shop row is a different card.
// Deck marks of family decks (SML/SH) are not listed: the number alone identifies them.
const SAME_NUMBER_VARIANTS=[['丸美屋',/丸美屋/],['エラー版',/エラー版/],['メタモンマーク',/メタモンマーク/]];
function variantMarkReason(card,title){
  const name=String(card?.name||'').normalize('NFKC'),text=String(title||'').normalize('NFKC');
  const differ=SAME_NUMBER_VARIANTS.filter(([,pattern])=>pattern.test(name)!==pattern.test(text)).map(([label])=>label);
  return differ.length?`同じ番号の別仕様（${differ.join('・')}）が商品名とカード名で不一致・照合保留`:null;
}
// The Pokemon / trainer name itself. Sets share card numbers (マオ SR and マツバ SR are both 055/050),
// so set-number matching alone can join two different cards. Only a clear difference counts:
// the longest common run is shorter than half of the shorter name (a name of up to three characters, such
// as ミュウ, must be there whole). Shop typos in longer names stay.
const NAME_AFFIX=/メガ|ガラル|アローラ|ヒスイ|パルデア|オリジン|ひかる|かがやく|わるい|ロケット団の|(?:VMAX|VSTAR|V-UNION|GX|EX|ex|LV\.X|BREAK|LEGEND|GL|FB|☆|★|◇|V)(?![ァ-ヶa-zA-Z])/g;
function coreName(text){
  const plain=String(text||'').normalize('NFKC').replace(/^(?:\s*【[^】]*】\s*|[^()]{1,14}\)\s*)+/,'').split(/[\[【{〈<(:*]|\s\/\s/)[0];
  // Japanese characters only: rarity, promo and set letters are not part of the name.
  return (plain.replace(NAME_AFFIX,' ').match(/[ァ-ヶー一-龠ぁ-ん]+/g)||[]).join('').replace(/仕様/g,'');
}
function commonRun(a,b){let best=0;for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++){let n=0;while(a[i+n]&&a[i+n]===b[j+n])n++;if(n>best)best=n;}return best;}
function nameReason(card,title){
  const expected=coreName(card?.name),actual=coreName(title),japanese=/^.{2,}/;
  if(!japanese.test(expected)||!japanese.test(actual))return null;
  const run=commonRun(expected,actual),shorter=Math.min(expected.length,actual.length);
  return run<2||run*2<shorter||(shorter<=3&&run<shorter)?`カード名が別（${expected}／商品${actual}）・照合保留`:null;
}
const reason=(card,title)=>productReason(card,title)||nameReason(card,title);
function productReason(card,title){
  if(!String(title||'').trim())return null;
  const variantReason=variantMarkReason(card,title);
  if(variantReason)return variantReason;
  const finishReason=require('./shop_finish_identity').reason(card,title);
  if(finishReason)return finishReason;
  if(/中国語箔押しエラー/.test(card.name)&&!/中国語箔押しエラー/.test(title))return '特殊加工・エラー仕様の根拠なし（通常版で代用不可）';
  if(/未開封/.test(title)) {
    if(rawReference.condition(title)==='excluded-product')return 'BOX・パック・複数枚を単品へ代用不可';
    if(!rawReference.sameIssue(card,title))return '未開封区分・同一カード仕様の根拠不足';
  }
  if(/複数枚|\d+枚セット|セット商品/.test(title)&&!/複数枚|\d+枚セット|セット商品/.test(card.name))return '複数枚商品を単品へ代用不可';
  const expected=['ja','en','ko','zh','id'].includes(card.language)?card.language:extractLanguage(card.name);
  if(extractLanguage(title)!==expected)return '商品原票に言語不一致の明示あり';
  if(/(?:PSA|BGS|CGC|ARS|ACE|TAG)\s*(?:10|[1-9])(?:\.5)?(?!\d)|鑑定品/i.test(title)&&!/(?:PSA|BGS|CGC|ARS|ACE|TAG)\s*(?:10|[1-9])(?:\.5)?(?!\d)|鑑定品/i.test(card.name))return '素体カードへの鑑定品紐付け';
  return null;
}
// Links that open a product of another card. The row itself may be right for its own card (one URL
// saved on two cards), so the row is held only when it was saved for this card; the link always goes.
function wrongLinks(cards,field,catalog){
  const byUrl=new Map((Array.isArray(catalog)?catalog:[]).map(r=>[r.detailUrl,r])),out=[];
  for(const card of cards){const row=card[field]&&byUrl.get(card[field]);if(!row)continue;
    const why=reason(card,row.title || row.name || '');if(why)out.push({card,row,why});}
  return out;
}
function build(root=path.join(__dirname,'..')){
  const read=(f,d={})=>{try{return JSON.parse(fs.readFileSync(path.join(root,f)));}catch{return d;}},cards=read('data/pokemon-cards.json',[]),byId=new Map(cards.map(c=>[c.id,c])),rows=[],corrections=[],detachedLinks=[];
  const byUrl=new Map();for(const c of cards)for(const field of ['cardrushUrl','hareruya2Url','yuyuteiUrl','torecacampUrl'])if(c[field]){if(byUrl.has(c[field]))byUrl.set(c[field],null);else byUrl.set(c[field],c);}
  for(const source of ['cardrush','hareruya2','yuyutei','torecacamp']){
    const catFile=`work/${source}_catalog.json`,cat=read(catFile,[]),summaryFile=`data/${source}-stock-summary.json`,summary=read(summaryFile),field=`${source}Url`;let changed=false;
    for(const r of Array.isArray(cat)?cat:[]){const c=byId.get(r.cardId || r.quarantinedCardId) || byUrl.get(r.detailUrl);if(!c)continue;const title=r.title || r.name || '';
      const oldReason=r.identityHoldReason;
      if(markSealed(r,c)) {
        const s=summary.cards?.[c.id];if(s&&s.detailUrl===r.detailUrl){markSealed(Object.assign(s,{title}),c);changed=true;}
        if(c[field]===r.detailUrl)c[field]=null;
        if(oldReason===oldSealedHold)corrections.push({id:c.id,source,url:r.detailUrl,observedAt:r.observedAt,oldReason,newStatus:'同一仕様・単品未開封の参考。美品中央値/購入GOには不採用'});
        continue;
      }
      const why=productReason(c,title)||(r.cardId===c.id?nameReason(c,title):null);if(!why)continue;
      rows.push({id:c.id,name:c.name,source,title,url:r.detailUrl || null,price:r.price,observedAt:r.observedAt || null,reason:why});
      Object.assign(r,{identityVerified:false,cardMismatchSuspected:true,matchStatus:'mismatch',identityHoldReason:why,...(!r.cardId?{quarantinedCardId:c.id}:{})});
      const s=summary.cards?.[c.id];if(s&&(!s.detailUrl||s.detailUrl===r.detailUrl)){Object.assign(s,{identityVerified:false,cardMismatchSuspected:true,matchStatus:'mismatch',identityHoldReason:why});changed=true;}
      // Detach only the exact rejected URL, never a newer independently verified link.
      if(c[field]===r.detailUrl)c[field]=null;
    }
    for(const {card,row,why} of wrongLinks(cards,field,cat)){
      detachedLinks.push({id:card.id,name:card.name,source,title:row.title || row.name || '',url:row.detailUrl,price:row.price,observedAt:row.observedAt || null,reason:why});
      card[field]=null;
    }
    if(Array.isArray(cat)&&cat.length)fs.writeFileSync(path.join(root,catFile),JSON.stringify(cat));
    if(changed)fs.writeFileSync(path.join(root,summaryFile),JSON.stringify(summary));
  }
  fs.writeFileSync(path.join(root,'data/pokemon-cards.json'),JSON.stringify(cards));
  const history=read('work/shop-identity-quarantine-history.json',{rows:[]}),byKey=new Map((history.rows||[]).map(r=>[`${r.source}|${r.url}|${r.observedAt}${r.linkOnly?'|'+r.id:''}`,r]));
  for(const r of rows){const key=`${r.source}|${r.url}|${r.observedAt}`,old=byKey.get(key);byKey.set(key,{...r,firstDetectedAt:old?.firstDetectedAt || new Date().toISOString()});}
  // One URL can be wrong for several cards, so these keys carry the card as well.
  for(const r of detachedLinks){const key=`${r.source}|${r.url}|${r.observedAt}|${r.id}`;if(!byKey.has(key))byKey.set(key,{...r,linkOnly:true,firstDetectedAt:new Date().toISOString()});}
  fs.writeFileSync(path.join(root,'work/shop-identity-quarantine-history.json'),JSON.stringify({version:1,rows:[...byKey.values()]}));
  const previousAudit=read('data/shop-identity-quarantine.json');
  const resolved=new Map((previousAudit.corrections||[]).map(r=>[`${r.source}|${r.url}`,r]));for(const r of corrections)resolved.set(`${r.source}|${r.url}`,r);
  const audit={version:2,generatedAt:new Date().toISOString(),rows,count:rows.length,detachedLinks:detachedLinks.length,corrections:[...resolved.values()],action:'言語/仕様違いを隔離。単品未開封は仕様確認後に参考専用へ分離。美品中央値/購入GOへ代用せず、元日時と隔離履歴を保持'};
  fs.writeFileSync(path.join(root,'data/shop-identity-quarantine.json'),JSON.stringify(audit));return audit;
}
// 4-J K: the shop links build() will detach, computed without writing anything. Link counts
// taken before finalize use this so they match the published final data.
function pendingDetachments(root=path.join(__dirname,'..')){
  const read=(f,d={})=>{try{return JSON.parse(fs.readFileSync(path.join(root,f)));}catch{return d;}},cards=read('data/pokemon-cards.json',[]),byId=new Map(cards.map(c=>[c.id,c]));
  const byUrl=new Map();for(const c of cards)for(const field of ['cardrushUrl','hareruya2Url','yuyuteiUrl','torecacampUrl'])if(c[field]){if(byUrl.has(c[field]))byUrl.set(c[field],null);else byUrl.set(c[field],c);}
  const out={};
  for(const source of ['cardrush','hareruya2','yuyutei','torecacamp']){
    const cat=read(`work/${source}_catalog.json`,[]),field=`${source}Url`,ids=new Set();
    for(const r of Array.isArray(cat)?cat:[]){const c=byId.get(r.cardId || r.quarantinedCardId) || byUrl.get(r.detailUrl);if(!c||c[field]!==r.detailUrl)continue;
      if(sealedCandidate(r,c)||productReason(c,r.title || r.name || ''))ids.add(c.id);}
    for(const {card} of wrongLinks(cards,field,cat))ids.add(card.id);
    out[source]=ids;
  }
  return out;
}
const identityUsable=row=>Boolean(row)&&!row.cardMismatchSuspected&&row.matchStatus!=='mismatch'&&!row.referenceOnly&&row.conditionAccepted!==false;
if(require.main===module)console.log(JSON.stringify({count:build().count}));module.exports={build,reason,nameReason,identityUsable,markSealed,sealedCandidate,pendingDetachments,recordReference,variantMarkReason};
