// Offline identity resolution. No network, prices, official POP mutation or public records.
const {key}=require('./gemrate_csv_import');
const VERSION='exact-set-number-name-rarity-parallel-v5';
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
  const m=label.match(/\[\s*([a-z0-9]+\+?)\s+(\d+)\s*\/\s*(\d+)\s*\]/i);
  const promo=label.match(/\[\s*([a-z0-9]+-P)\s+(\d+)\s*\]/i);
  return m?{set:normalizedSetCode(m[1]),number:Number(m[2]),denominator:Number(m[3])}:promo?{set:normalizedSetCode(promo[1]),number:Number(promo[2]),denominator:null}:null;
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
const promoParallels=c=>c?.parallels??(c?.parallel?[c.parallel]:[]);
function promoScope(s){return s?.denominator===null&&/-P$/i.test(s.setCode||'')&&s.promoCampaign?.domesticMarker&&promoParallels(s.promoCampaign).length>0&&Array.isArray(s.promoCampaign.numbers)&&s.promoCampaign.numbers.length>0&&new Set(s.promoCampaign.numbers).size===s.promoCampaign.numbers.length&&s.promoCampaign.numbers.every(Number.isSafeInteger);}
function eligibleCard(card,scope){const variant=require('./card_identity').canonicalIdentity(card).variant,p=printed(card.name);return promoScope(scope)?variant==='promo'&&p?.set===normalizedSetCode(scope.setCode)&&scope.promoCampaign.numbers.includes(p.number)&&String(card.name).includes(scope.promoCampaign.domesticMarker):!variant;}
function resolve(rows,context,cards,english,{setCode,denominator,contextProof,heldKeys=[],parallels=['Base','Ultra Rare'],promoCampaign=null}={}) {
  const scope={setCode,denominator,promoCampaign},promo=promoScope(scope);
  if(context.grader!=='PSA'||context.language!=='Japanese'||!setCode||(!denominator&&!promo)||!contextProof)throw Error('Explicit Japanese PSA set evidence required');
  const mappings=[],review=[],holds=new Set(heldKeys);
  // Set/number/English-print indexing is shared by all rows of this CSV. Do not
  // canonicalize the entire domestic catalog again for every exported row.
  const byNumber=new Map(),set=normalizedSetCode(setCode);
  for(const c of cards){
    const p=printed(c.name),e=english[c.id],ep=printed(e?.englishName);
    if(c.language!=='ja'||!c.identityKey||c.identityReviewRequired||!p||!ep
      ||p.set!==set||ep.set!==p.set||ep.number!==p.number
      ||p.denominator!==denominator||ep.denominator!==denominator
      ||!eligibleCard(c,scope))continue;
    const name=String(e.englishName).split('[')[0].replace(/\b(?:MUR|BWR|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR|SA|PROMO|R|C|U|P)\b/gi,'').replace(/[:：]/g,'');
    const bucket=byNumber.get(p.number)||[];bucket.push({card:c,name});byNumber.set(p.number,bucket);
  }
  for(const row of rows) {
    const identity=key(row,context),number=/^\d+$/.test(row['Card #'])?Number(row['Card #']):null;
    const sourceName=String(row.Name||'').replace(/^Full Art\//i,'').replace(/-Hyper$/i,'').replace(/-Holo$/i,'');
    const candidates=(byNumber.get(number)||[]).filter(x=>equivalentName(x.card,x.name,sourceName)||promo&&promoName(promoCampaign,number,x.name,sourceName)).map(x=>x.card);
    let reason=candidates.length!==1?(candidates.length?'ambiguous-catalog':'catalog-or-name-unresolved'):null;
    if(!parallels.includes(row.Parallel))reason='special-parallel-unresolved';
    if(promo&&!promoParallels(promoCampaign).includes(row.Parallel))reason='promo-campaign-unresolved';
    const card=candidates[0],rarity=String(card?.name||'').match(/\b(UR|HR|SR|RRR|RR|R|C|U|P)\b/i)?.[1]?.toUpperCase();
    const exactRarity=card&&require('./card_identity').canonicalIdentity(card).rarity;
    const parallelRarity={'Art Rare':'AR','Special Art Rare':'SAR','Super Rare':'SR'};
    if(!reason&&(parallelRarity[row.Parallel]&&parallelRarity[row.Parallel]!==exactRarity
      ||row.Parallel==='Base'&&['AR','SAR','SSR'].includes(exactRarity)))reason='rarity-or-finish-mismatch';
    if(!reason && (/Hyper$/i.test(row.Name)!==(rarity==='HR') || (row.Parallel==='Ultra Rare')!==(rarity==='UR')))reason='rarity-or-finish-mismatch';
    if(reason){review.push({key:identity,number:row['Card #'],name:row.Name,parallel:row.Parallel,candidateIds:candidates.map(c=>c.id),reason});continue;}
    mappings.push({key:identity,cardId:card.id,identityKey:card.identityKey,hold:holds.has(identity),
      specEvidence:JSON.stringify({contextProof,setCode,number,denominator,...(promo?{promoCampaign}:{}),parallel:row.Parallel,
        catalogName:card.name,englishName:english[card.id].englishName,englishSource:english[card.id].url,
        englishCapturedAt:english[card.id].fetchedAt,
        nameEvidence:/^基本悪エネルギー(?:\s|$)/.test(card.name)?ENERGY_EVIDENCE:undefined,
        rule:VERSION})});
  }
  const counts=new Map();for(const m of mappings)counts.set(m.cardId,(counts.get(m.cardId)||0)+1);
  for(const m of mappings.filter(m=>counts.get(m.cardId)>1))review.push({key:m.key,candidateIds:[m.cardId],reason:'multiple-source-specifications'});
  return {mappings:mappings.filter(m=>counts.get(m.cardId)===1),review};
}
module.exports={resolve,printed,normalizedSetCode,decodeName,VERSION,promoScope,eligibleCard,matchesReviewedPrint};
