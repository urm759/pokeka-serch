const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const SOURCES=['pokemon-cards','psa-official-populations','psa-population-summary','shop-buyback-summary',
  'cardrush-stock-summary','hareruya2-stock-summary','yuyutei-stock-summary','torecacamp-stock-summary',
  'magi-stock-summary',
  'state-a-price-evidence','state-a-price-audit'].map(n=>'data/'+n+'.json');
// Old publications predate these optional feeds. Once present, pin their exact revision too.
const PURCHASE_ONLY = ['data/cardlabo-stock-summary.json','data/fukufuku-stock-summary.json'];
function sourceHashes(read) {
  const result = hashes(read, SOURCES);
  for (const file of PURCHASE_ONLY) {
    const text = read(file);
    if (text !== null) result[file] = digest(text);
  }
  return result;
}
const DERIVED=['data/card-catalog-completion.json','data/completion-outcomes.json','data/modern-high-rarity-audit.json'];
const FILE='data/publication-lineage.json';
const digest=x=>crypto.createHash('sha256').update(x.replace(/\r\n/g,'\n')).digest('hex');
function reader(root,staged=false){return file=>{
  if(!staged)return fs.existsSync(path.join(root,file))?fs.readFileSync(path.join(root,file),'utf8'):null;
  const r=spawnSync('git',['show',':'+file],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
  if(r.error)throw r.error;
  return r.status===0?r.stdout:null;
};}
function hashes(read,files){return Object.fromEntries(files.map(f=>{const t=read(f);return [f,t===null?null:digest(t)];}));}
function same(a,b,reason){if(JSON.stringify(a)!==JSON.stringify(b))throw Error('Publication version mismatch: '+reason);}
function coherent(read){
  const parse=f=>{const t=read(f);return t===null?null:JSON.parse(t);};
  const listings=parse('data/mintore-listing-summary.json');
  if(listings) same(listings.catalogHash,digest(read('data/pokemon-cards.json')),'listing summary and card catalog');
  const completion=parse(DERIVED[0]),outcomes=parse(DERIVED[1]),status=parse('data/update-status.json');
  if(!completion&&!outcomes&&!status)return false;
  if(!completion||!outcomes||!status?.unifiedMonitor?.outcomes)throw Error('Publication version mismatch: completion/monitor data missing');
  same(status.unifiedMonitor.outcomes,outcomes,'monitor and downloadable outcomes');
  same([completion.summary.total,completion.summary.analyzable],
    [outcomes.counts.listed,outcomes.counts.analyzable],'catalog and outcome counts');
  const catalog=parse('data/pokemon-cards.json'),priceAudit=parse('data/state-a-price-audit.json'),priceEvidence=parse('data/state-a-price-evidence.json');
  if(Array.isArray(catalog)&&priceAudit&&priceEvidence&&Object.values(completion.cards||{}).some(r=>r.i)
    &&require('./completion_price_consistency').mismatches(catalog,completion,priceAudit,priceEvidence).length)throw Error('Publication version mismatch: completion and price-audit inputs');
  return true;
}
function snapshot(root){return sourceHashes(reader(root));}
function generationCode(root){
  // A checkout must produce the same fingerprint locally and on Actions.
  // Scratch scripts outside Git are not deployable generation inputs.
  const tracked=fs.existsSync(path.join(root,'.git'))?spawnSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}):null;
  if(tracked&&(tracked.status!==0||tracked.error))throw Error('Tracked generation inputs unavailable');
  const candidates=tracked?tracked.stdout.split('\0'):['','work'].flatMap(dir=>fs.existsSync(path.join(root,dir))?fs.readdirSync(path.join(root,dir)).map(f=>(dir?dir+'/':'')+f):[]);
  const files=candidates.filter(f=>/^(?:[^/]+\.js|work\/[^/]+\.js)$/.test(f)&&!/^(test_|verify_|measure_|\d)/.test(path.basename(f))).sort();
  return digest(JSON.stringify(hashes(reader(root),[...files,'work/psa-name-aliases.json','work/priority-search-profiles.json',
    'work/gemrate-reviewed-additions.json','work/gemrate-reviewed-sets.json','work/gemrate-legacy-reference-ids.json'])));
}
function reuseInputs(root){
  const read=reader(root),manifest=read('data/ui/manifest.json');
  const summaries=manifest?JSON.parse(manifest).detailSources||[]:[];
  const files=[...new Set([...SOURCES,...PURCHASE_ONLY,...summaries.filter(f=>f!=='data/update-status.json'),
    'data/psa-japan-services.json','data/gemrate-reference-summary.json','work/gemrate-confirmed-reference-registry.json','work/camp-fixed-cohort.json','work/raw-price-observations-manifest.json',...['cardrush_catalog','hareruya2_catalog','yuyutei_catalog','torecacamp_catalog',
    'shop_buyback_catalog','priority_psa_rows','snkr_english_names'].map(n=>'work/'+n+'.json')])].sort();
  return digest(JSON.stringify(hashes(read,files)));
}
function seal(root,expected,{unchangedDerivedFrom=null}={}){
  const read=reader(root);coherent(read);
  const actual=snapshot(root),changed=[...SOURCES,...PURCHASE_ONLY].filter(f=>actual[f]!==expected[f]);
  if(changed.length)throw Error('Publication version mismatch: sources changed during finalization: '+changed.join(', '));
  const derived=hashes(read,DERIVED);
  if(unchangedDerivedFrom){
    if(unchangedDerivedFrom.version!==1||typeof unchangedDerivedFrom.generationCode!=='string')throw Error('Invalid inherited generation evidence');
    same(unchangedDerivedFrom.sources,expected,'reference update changed source inputs');
    same(unchangedDerivedFrom.derived,derived,'reference update changed financial summaries');
  }
  // A display-only projection must not certify that unrelated summaries ran new code.
  const result={version:1,sources:expected,derived,generationCode:unchangedDerivedFrom?unchangedDerivedFrom.generationCode:generationCode(root),reuseInputs:reuseInputs(root)};
  const target=path.join(root,FILE);fs.writeFileSync(target+'.tmp',JSON.stringify(result));fs.renameSync(target+'.tmp',target);
  return result;
}
function verify(root,{staged=false}={}){
  const read=reader(root,staged),present=coherent(read);
  if(!present)return null; // Tiny publication fixtures without catalog data have no lineage to validate.
  const t=read(FILE);if(t===null)throw Error('Publication version mismatch: finalization lineage missing');
  const record=JSON.parse(t);if(record.version!==1)throw Error('Publication lineage schema unsupported');
  same(sourceHashes(read),record.sources,'source revision changed after finalization');
  same(hashes(read,DERIVED),record.derived,'summary revision changed after finalization');
  return record;
}
module.exports={SOURCES,DERIVED,FILE,snapshot,seal,verify,coherent,generationCode,reuseInputs};
