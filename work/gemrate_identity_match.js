// Offline identity resolution. No network, prices, official POP mutation or public records.
const {key}=require('./gemrate_csv_import');
const VERSION='exact-set-number-name-rarity-parallel-v12';
// Saved CSVs are matched again when this or the registration of their own set changes. Raise it only for a change that
// can affect a set whose registration stays the same: matching every saved CSV again takes longer than one hourly run.
// v7 and v8 added opt-in rules only, so just the sets that switched one on are matched again.
// v9 reads two more ways of writing a promo number; a promo page only takes the numbers listed in its registration.
// v10 reads "1st Edition-Ultra Rare"; only a set registered with that label and firstEdition uses it.
// v11 adds the opt-in rule 'pack' and the code of the Extra Regulation Box, which no set used before.
// v12 adds the opt-in rule 'unnumbered' and the code of the BW Shiny Collection, which no set used before.
const RECHECK='exact-set-number-name-rarity-parallel-v6';
function decodeName(value){return String(value||'').replace(/&(#x[0-9a-f]+|#\d+|amp|apos|quot|lt|gt|nbsp);/gi,(all,key)=>{
  if(key[0]==='#'){const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));return Number.isInteger(n)&&n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):all;}
  return {amp:'&',apos:"'",quot:'"',lt:'<',gt:'>',nbsp:' '}[key.toLowerCase()];
});}
const normalized=s=>decodeName(s).normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
const normalizedSetCode=s=>normalized(s)+(String(s||'').endsWith('+')?'+':'');
const { canonicalIdentity, normalizeWidth } = require('./card_identity');
const ENERGY_EVIDENCE=[
  'https://asia.pokemon-card.com/my/card-search/detail/5165/',
  'https://www.pokemon-card.com/deck/result.html/deckID/XppXRp-qg9Q3U-RpyyUM'
];
// GemRate wrote one tag team in the other order (SM9 114 "Latios & Latias GX-Hyper"). Same two Pokemon, same GX print:
// set, number and rarity are still compared by the callers.
const tagTeam=s=>{const m=decodeName(s).normalize('NFKC').trim().match(/^([^&]+)&([^&]+?)\s+GX$/i);return m?[m[1],m[2]].map(normalized).sort().join('&'):null;};
function equivalentName(card,english,source){
  if(normalized(english)===normalized(source))return true;
  const team=tagTeam(english);if(team&&team===tagTeam(source))return true;
  const p=printed(card.name);
  const scoped=require('./psa-name-aliases.json').sourceNames?.find(a=>a.evidence?.length>=2
    &&normalizedSetCode(a.set)===p?.set&&a.numbers.includes(String(p?.number))&&a.denominator===p?.denominator
    &&String(card.name).normalize('NFKC').startsWith(a.japanese+' ')
    &&normalized(english)===normalized(a.to)&&normalized(source)===normalized(a.from));
  if(scoped)return true;
  // Name synonym only; set, number, rarity and parallel must still match.
  return /^基本悪エネルギー(?:\s|$)/.test(card.name)
    && normalized(english)==='basicdarknessenergy'&&normalized(source)==='darknessenergy';
}
function printed(name) {
  const label=String(name||'');
  // A few codes have a hyphen, such as XY-20th and XY-BEST. "-P" stays a promo number.
  const m=label.match(/\[\s*([a-z0-9]+(?:-(?!P\s)[a-z0-9]+)?\+?)\s+(\d+)\s*\/\s*(\d+)\s*\]/i);
  const promo=label.match(/\[\s*([a-z0-9]+-P)\s+(\d+)\s*(?:\/\s*(?:\d+|\1)\s*)?\]/i);
  // The same promo number written the other way round: [323 S-P], [030/XY-P].
  const turned=!m&&!promo?label.match(/\[\s*(\d+)\s*[\/ ]\s*([a-z0-9]+-P)\s*\]/i):null;
  // The Extra Regulation Box numbers its 48 cards once, but labels some BW and some XY. The provider has one page for it.
  const box=m&&Number(m[3])===48&&/^(?:BW|XY)$/i.test(m[1])&&/エクストラレギュレーションBOX|Extra Regulation Box/i.test(label);
  // The BW Shiny Collection (20 cards) and a Sword & Shield starter set (21) share the code SC.
  const shiny=m&&Number(m[3])===20&&/^SC$/i.test(m[1])&&/シャイニーコレクション|Shiny Collection/i.test(label);
  // The film anniversary sheet prints no card numbers: 11 different Pokemon, each once.
  if(/\[10th\]\s*\(/i.test(label))return {set:'10th',number:0,denominator:11};
  return m?{set:box?'exbox':shiny?'scbw':normalizedSetCode(m[1]),number:Number(m[2]),denominator:Number(m[3])}:promo?{set:normalizedSetCode(promo[1]),number:Number(promo[2]),denominator:null}
    :turned?{set:normalizedSetCode(turned[2]),number:Number(turned[1]),denominator:null}:null;
}
// These provider labels describe specific prints. Apply them only to the
// exact reviewed rows, never as a blanket expansion of automatic scope.
function matchesReviewedPrint(card, english, row, scope) {
  const domestic = printed(normalizeWidth(card.name)), translated = printed(normalizeWidth(english));
  const rawNumber = normalizeWidth(row['Card #']).match(/^(\d+)(?:\s*\/\s*(\d+))?$/);
  if (!domestic || !translated || !rawNumber || domestic.set !== normalizedSetCode(scope.setCode)
    || domestic.denominator !== scope.denominator || domestic.number !== Number(rawNumber[1])
    || (rawNumber[2] && domestic.denominator !== Number(rawNumber[2]))
    || translated.set !== domestic.set || translated.number !== domestic.number
    || translated.denominator !== domestic.denominator) return false;
  const { rarity, variant } = canonicalIdentity(card);
  let label = normalizeWidth(decodeName(english)).split('[')[0].trim();
  const source = normalizeWidth(decodeName(row.Name));
  if (/-Hyper$/i.test(source) !== (rarity === 'HR')) return false;
  if (row.Parallel === 'Master Ball Reverse Holo') {
    if (variant !== 'master-ball-mirror' || !/\s+Master Ball Mirror$/i.test(label)) return false;
    label = label.replace(/\s+Master Ball Mirror$/i, '');
  } else if (row.Parallel === 'BW Rare') {
    if (rarity !== 'BWR' || variant) return false;
  } else if (row.Parallel === 'Base' && variant === 'sar-style') {
    if (!/\s+SAR Style$/i.test(label)) return false;
    label = label.replace(/\s+SAR Style$/i, '');
  } else if (row.Parallel === 'Base') {
    if (variant || !['SR', 'SSR', 'HR'].includes(rarity) || !/^Full Art\//i.test(source)) return false;
  } else return false;
  label = label.replace(/\s+(?:SR(?:\s*:\s*SA)?|SSR|HR|BWR|R)\s*:?$/i, '');
  if (rarity === 'HR') label = label.replace(/\s+\(N\)$/i, '');
  return equivalentName(card, label, source.replace(/^Full Art\//i, '').replace(/-Hyper$/i, ''));
}
// Domestic labels of one reviewed promo number that GemRate leaves out. Kept with the page registration:
// psa-name-aliases.json also drives the saved PSA rematch.
const promoName=(c,number,english,source)=>Boolean(c?.names?.some(n=>n.evidence?.length>=2&&n.number===number
  &&normalized(n.english)===normalized(english)&&normalized(n.source)===normalized(source)));
const reviewedName=(rules,number,english,source)=>promoName(rules,number,english,source);
const promoParallels=c=>c?.parallels??(c?.parallel?[c.parallel]:[]);
// prints: promo number -> the one campaign label reviewed for it. The page then has to show exactly that label for the number,
// so finish and rarity words in the domestic label are not compared again. Error and sealed listings never qualify.
const promoPrint=(c,number)=>c?.prints?.[number]??null;
function validPrints(c){return c.prints===undefined||Object.entries(c.prints).every(([n,label])=>c.numbers.includes(Number(n))&&promoParallels(c).includes(label));}
function promoScope(s){return s?.denominator===null&&/-P$/i.test(s.setCode||'')&&s.promoCampaign?.domesticMarker&&promoParallels(s.promoCampaign).length>0&&Array.isArray(s.promoCampaign.numbers)&&s.promoCampaign.numbers.length>0&&new Set(s.promoCampaign.numbers).size===s.promoCampaign.numbers.length&&s.promoCampaign.numbers.every(Number.isSafeInteger)&&validPrints(s.promoCampaign);}
// pack: two packs share one set code and one set size (XY8). Only cards whose domestic name states this pack count.
const inPack=(card,rules)=>!rules?.pack||String(card.name).includes(rules.pack);
function eligibleCard(card,scope){const variant=require('./card_identity').canonicalIdentity(card).variant,p=printed(card.name);return promoScope(scope)?p?.set===normalizedSetCode(scope.setCode)&&scope.promoCampaign.numbers.includes(p.number)
  &&(promoPrint(scope.promoCampaign,p.number)?!variant||variant==='promo'||variant===MIRROR:variant==='promo'&&String(card.name).includes(scope.promoCampaign.domesticMarker))
  :inPack(card,scope.printRules)&&(!variant||variant===MASTER&&scope.printRules?.masterBall===true||[POKE,MIRROR].includes(variant)&&variant===scope.printRules?.reverseHolo||variant===MIRROR&&scope.printRules?.reverseFoil===true||variant===FIRST&&scope.printRules?.firstEdition===true||variant==='sar-style'&&scope.printRules?.secretBase==='any');}
// Print rules are switched on per reviewed set, never by default. Set, number, denominator and name must still agree.
// masterBall: the provider's own "Master Ball Reverse Holo" row is the domestic master ball mirror.
// secretBase: older sets have no parallel label for prints numbered above the set size. Accepted only when the
//   catalog has one card and the CSV one Base row at that number ('full-art' also needs the Full Art label).
// reverseHolo: the set has one mirror kind besides the master ball, so "Reverse Holo" is that kind ('mirror' or 'monster-ball-mirror').
// reverseFoil: older sets write the mirror as "Name-Reverse Foil" on a Base row.
// amazingRare: the domestic "AR" (or "A") numbered inside the set size is an Amazing Rare; the provider only says Base.
// firstEdition: the provider's "1st Edition" row is the domestic 1ED card and its Base row the unlimited one; they never mix.
//   "1st Edition-Ultra Rare" is the 1ED card of UR rarity, next to "Ultra Rare" for the unlimited one.
// firstMirror: a "1st Edition" row named "Name-Reverse Foil" is the domestic card marked both mirror and 1ED.
//   Both words are compared, so it never meets the plain 1ED card or the unlimited mirror. Needs reverseFoil and firstEdition.
// nameSuffix: the domestic English label dropped the ex/GX/V mark that the Japanese name has.
// names: reviewed label differences of single numbers, with evidence. Set, number and print must still agree.
// unnumbered: a sheet without card numbers. Only a row with an empty number counts, and the name alone has to pick one card.
// trainerSuffix: a domestic label such as "(Lillie)" may be missing at the provider if that number has one card.
const MASTER='master-ball-mirror',MASTER_ROW='Master Ball Reverse Holo',POKE='monster-ball-mirror',MIRROR='mirror',FIRST='first-edition',FIRST_ROW='1st Edition',FIRST_UR='1st Edition-Ultra Rare';
const FOIL=/-Reverse Foil$/i;
const rowMirror=(row,rules)=>rules.firstMirror===true&&row.Parallel===FIRST_ROW&&FOIL.test(row.Name)?MIRROR:row.Parallel===MASTER_ROW?MASTER:[FIRST_ROW,FIRST_UR].includes(row.Parallel)?rules.firstEdition?FIRST:'unreviewed':row.Parallel==='Reverse Holo'?rules.reverseHolo||'unreviewed':rules.reverseFoil&&row.Parallel==='Base'&&FOIL.test(row.Name)?MIRROR:'';
const cardMirror=variant=>[MASTER,POKE,MIRROR,FIRST].includes(variant)?variant:'';
function nameMark(card){return normalizeWidth(card.name).split('[')[0].match(/(VSTAR|VMAX|GX|EX|V)(?=[\s:]|$)/i)?.[1]||null;}
function catalogNames(card,label,variant,rules,sole){
  let name=label;
  if(variant===MASTER)name=name.replace(/\bMaster Ball Mirror\b/i,'');
  if(variant===POKE)name=name.replace(/\b(?:Monster|Poke) Ball Mirror\b/i,'');
  if(variant===MIRROR)name=name.replace(/\bMirror\b/i,'');
  if(variant===FIRST)name=name.replace(/\b1ED\b/i,'');
  if(rules.secretBase==='any')name=name.replace(/\s+Style\s*$/i,'');
  const rarity=require('./card_identity').canonicalIdentity(card).rarity;
  if(rarity==='S')name=name.replace(/\s+S\s*$/,'');
  if(rarity==='H')name=name.replace(/\s+H\s*$/,'');
  if(rules.amazingRare)name=name.replace(/\s+A\s*$/,'');
  const mark=rules.nameSuffix?nameMark(card):null;
  if(mark&&!new RegExp('\\b'+mark+'\\b','i').test(name))name=name.trim()+' '+mark;
  const short=rules.trainerSuffix&&sole?decodeName(name).replace(/\s*\([^()]*\)/g,''):name;
  return short===name?[name]:[name,short];
}
function resolve(rows,context,cards,english,{setCode,denominator,contextProof,heldKeys=[],parallels=['Base','Ultra Rare'],promoCampaign=null,printRules=null}={}) {
  const rules=printRules||{},identityOf=require('./card_identity').canonicalIdentity;
  const scope={setCode,denominator,promoCampaign,printRules},promo=promoScope(scope);
  if(context.grader!=='PSA'||context.language!=='Japanese'||!setCode||(!denominator&&!promo)||!contextProof)throw Error('Explicit Japanese PSA set evidence required');
  const mappings=[],review=[],holds=new Set(heldKeys);
  // Set/number/English-print indexing is shared by all rows of this CSV. Do not
  // canonicalize the entire domestic catalog again for every exported row.
  const byNumber=new Map(),set=normalizedSetCode(setCode),printCount=new Map(),baseRows=new Map(),firstRows=new Map();
  const slot=(number,variant)=>number+(variant===MASTER||/ball-mirror$|^mirror$|^first-edition$/.test(variant)?'|'+variant:'');
  if(!promo&&printRules){
    for(const c of cards){const p=printed(c.name);if(c.language!=='ja'||p?.set!==set||p.denominator!==denominator||!inPack(c,printRules))continue;
      const k=slot(p.number,identityOf(c).variant);printCount.set(k,(printCount.get(k)||0)+1);}
    for(const r of rows){const m=r.Parallel==='Base'?baseRows:r.Parallel===FIRST_ROW?firstRows:null;
      if(m&&/^\d+$/.test(r['Card #']))m.set(Number(r['Card #']),(m.get(Number(r['Card #']))||0)+1);}
  }
  for(const c of cards){
    const p=printed(c.name),e=english[c.id],ep=printed(e?.englishName);
    if(c.language!=='ja'||!c.identityKey||c.identityReviewRequired||!p||!ep
      ||p.set!==set||ep.set!==p.set||ep.number!==p.number
      ||p.denominator!==denominator||ep.denominator!==denominator
      ||!eligibleCard(c,scope))continue;
    const name=String(e.englishName).split('[')[0].replace(/\b(?:MUR|BWR|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR|SA|PROMO|R|C|U|P)\b/gi,'').replace(/[:：]/g,'');
    const bucket=byNumber.get(p.number)||[];const variant=identityOf(c).variant,sole=printCount.get(slot(p.number,variant))===1;
    bucket.push({card:c,name,names:catalogNames(c,name,variant,rules,sole),variant,sole});byNumber.set(p.number,bucket);
  }
  for(const row of rows) {
    const identity=key(row,context),number=/^\d+$/.test(row['Card #'])?Number(row['Card #']):rules.unnumbered===true&&row['Card #']===''?0:null;
    const sourceName=String(row.Name||'').replace(/^Full Art\//i,'').replace(/-Hyper$/i,'').replace(/-Holo$/i,'')
      .replace(rules.reverseFoil||rules.firstMirror?FOIL:/$^/,rules.firstMirror&&row.Parallel===FIRST_ROW?' 1ED':rules.reverseFoil?'':'$&');
    const mirror=rowMirror(row,rules),print=promo?promoPrint(promoCampaign,number):null;
    const candidates=(byNumber.get(number)||[]).filter(x=>(promo||cardMirror(x.variant)===mirror)&&(x.names.some(n=>equivalentName(x.card,n,sourceName))||reviewedName(rules,number,x.name,sourceName))||promo&&promoName(promoCampaign,number,x.name,sourceName));
    const amazing=rules.amazingRare===true&&row.Parallel==='Base'&&number<=denominator;
    const first=rules.firstEdition===true&&row.Parallel===FIRST_ROW;
    const secret=Boolean(rules.secretBase)&&(first||row.Parallel==='Base')&&number>denominator&&candidates.length===1&&candidates[0].sole
      &&(first?firstRows:baseRows).get(number)===1&&(rules.secretBase==='any'||/^Full Art\//i.test(row.Name));
    let reason=candidates.length!==1?(candidates.length?'ambiguous-catalog':'catalog-or-name-unresolved'):null;
    if(!parallels.includes(row.Parallel))reason='special-parallel-unresolved';
    if(promo&&(print?row.Parallel!==print:!promoParallels(promoCampaign).includes(row.Parallel)))reason='promo-campaign-unresolved';
    const card=candidates[0]?.card,rarity=String(card?.name||'').match(/\b(UR|HR|SR|RRR|RR|R|C|U|P)\b/i)?.[1]?.toUpperCase();
    const exactRarity=card&&require('./card_identity').canonicalIdentity(card).rarity;
    const parallelRarity={'Art Rare':'AR','Special Art Rare':'SAR','Super Rare':'SR','Ssr':'SSR','S':'S','BW Rare':'BWR','Mega Ultra Rare':'MUR','Hyper Rare':'HR'};
    if(!reason&&!print&&!secret&&!(amazing&&exactRarity==='AR')&&(parallelRarity[row.Parallel]&&parallelRarity[row.Parallel]!==exactRarity
      ||(first||row.Parallel==='Base')&&['AR','SAR','SSR','S','BWR','MUR'].includes(exactRarity)))reason='rarity-or-finish-mismatch';
    if(!reason && !print && ((/Hyper$/i.test(row.Name)||row.Parallel==='Hyper Rare')!==(rarity==='HR') || !secret&&['Ultra Rare',FIRST_UR].includes(row.Parallel)!==(rarity==='UR')))reason='rarity-or-finish-mismatch';
    if(reason){review.push({key:identity,number:row['Card #'],name:row.Name,parallel:row.Parallel,candidateIds:candidates.map(x=>x.card.id),reason});continue;}
    mappings.push({key:identity,cardId:card.id,identityKey:card.identityKey,hold:holds.has(identity),
      specEvidence:JSON.stringify({contextProof,setCode,number,denominator,...(promo?{promoCampaign}:{}),parallel:row.Parallel,...(printRules?{printRules}:{}),
        catalogName:card.name,englishName:english[card.id].englishName,englishSource:english[card.id].url,
        englishCapturedAt:english[card.id].fetchedAt,
        nameEvidence:/^基本悪エネルギー(?:\s|$)/.test(card.name)?ENERGY_EVIDENCE:undefined,
        rule:VERSION})});
  }
  const counts=new Map();for(const m of mappings)counts.set(m.cardId,(counts.get(m.cardId)||0)+1);
  for(const m of mappings.filter(m=>counts.get(m.cardId)>1))review.push({key:m.key,candidateIds:[m.cardId],reason:'multiple-source-specifications'});
  return {mappings:mappings.filter(m=>counts.get(m.cardId)===1),review};
}
module.exports={resolve,printed,normalizedSetCode,decodeName,VERSION,RECHECK,promoScope,eligibleCard,matchesReviewedPrint};
