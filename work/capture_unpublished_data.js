const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const history = require('./history_partitions');
const {execFileSync} = require('node:child_process');
function capture({cwd = path.join(__dirname, '..'), source = 'unknown'} = {}) {
  const started = performance.now();
  const priority = source === 'priority-prepublication';
  const directory = path.join(cwd, priority ? 'work/priority-prepublication' : 'work/unpublished-recovery',
    `${process.env.GITHUB_RUN_ID || 'local'}-${Date.now()}`);
  fs.mkdirSync(directory, {recursive:true});
  const files = [], withheld=[], copied=new Set();
  function copy(relative) {
    if (copied.has(relative)) return;
    copied.add(relative);
    const file = path.join(cwd, relative);
    if (priority && !fs.lstatSync(file).isFile()) throw Error(`Unsafe Priority recovery input: ${relative}`);
    const bytes = fs.readFileSync(file);
    const access=require('./overseas_access_policy'),guard=require('./enforce_overseas_publication');
    let restricted=guard.restricted(relative)||relative==='data/market-research-summary.json';
    let validJson = true;
    try {
      const text = bytes.toString('utf8');
      const parsed = JSON.parse(priority ? text : text.replace(/^\uFEFF/, ''));
      restricted ||= guard.priceLeaks(parsed).length>0;
      if (history.supports(relative)) {
        for (const part of history.referencedFiles(cwd,relative)) {
          if (!fs.lstatSync(path.join(cwd,part),{throwIfNoEntry:false})?.isFile()) throw Error('History part missing: '+part);
          copy(part);
        }
      }
    }
    catch { validJson = false; }
    if (priority && (restricted || !validJson)) throw Error(`Unsafe Priority recovery input: ${relative}`);
    if(restricted&&!access.allowed(cwd,'public')){
      const sha=crypto.createHash('sha256').update(bytes).digest('hex');
      const privateFile=access.privatePath(cwd,'recovery/'+sha+'/'+relative);fs.mkdirSync(path.dirname(privateFile),{recursive:true});fs.writeFileSync(privateFile,bytes);
      if(crypto.createHash('sha256').update(fs.readFileSync(privateFile)).digest('hex')!==sha)throw Error('Private recovery verification failed');
      withheld.push({file:relative,sha256:sha,bytes:bytes.length,privateOnly:true});return;
    }
    const target = path.join(directory, relative);
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.writeFileSync(target, bytes);
    files.push({file:relative, bytes:bytes.length, sha256:crypto.createHash('sha256').update(bytes).digest('hex'), validJson});
  }
  function scan(relative) {
    if (!fs.existsSync(path.join(cwd, relative))) return;
    for (const entry of fs.readdirSync(path.join(cwd, relative), {withFileTypes:true})) {
      const name = `${relative}/${entry.name}`;
      if (entry.isDirectory() && relative.startsWith('data') && name !== 'data/ui') scan(name);
      else if (entry.isFile() && entry.name.endsWith('.json')) copy(name);
    }
  }
  // Priority captures an allowlisted set of validated inputs. The failure
  // dump below also preserves invalid JSON and can run without Git.
  if (priority) {
    const {INPUTS} = require('./restore_price_artifact');
    const evidence = ['data/acquisition-resilience.json','data/mintore-listing-summary.json','work/mintore-listing-last-receipt.json',
      'work/mintore-listing-history','work/hareruya2-stock-archive','work/psa10-trade-observations.json','work/single-sealed-reference-quotes.json'];
    const gitFiles = args => execFileSync('git', [...args, '--', ...INPUTS, ...evidence], {cwd, encoding:'utf8'}).split('\0').filter(Boolean);
    const changed = new Set([...gitFiles(['diff','--name-only','-z','--no-renames','HEAD']),
      ...gitFiles(['ls-files','-z','--others','--exclude-standard'])]);
    // The restore path needs the catalog even when no individual price changed.
    changed.add('data/pokemon-cards.json');
    for (const relative of changed) if (relative.endsWith('.json')) copy(relative);
  } else if(['daily-prevalidation','monitor-prevalidation'].includes(source)) {
    // Retain reconstruction inputs, not a second copy of every generated UI shard.
    const inputs=['data/pokemon-cards.json','data/pokemon-cards-meta.json','data/shop-buyback-summary.json',
      'data/psa10-observation-receipt.json','data/domestic-trade-source-audit.json','data/state-a-price-evidence.json',
      'data/hareruya2-stock-summary.json','data/cardrush-stock-summary.json',
      'data/cardlabo-stock-summary.json','data/fukufuku-stock-summary.json','data/magi-stock-summary.json','data/magi-collection-status.json','data/magi-psa10-reference.json','work/magi-psa10-history.json','data/shinsoku-psa9-reference.json','work/shinsoku-psa9-history.json',
      'data/torecacamp-stock-summary.json','work/torecacamp_catalog.json','work/torecacamp_stock_history.json','work/torecacamp_progress.json',
      'data/priority-price-execution.json','data/price-catchup-status.json','work/priority-freshness-history.json',
      'work/source-update-runs.json','work/source-update-history.json','work/changed-card-ids.json',
      'work/toreca-source-inventory.json','work/toreca_source_diff.json',
      'work/mintore-listing-last-receipt.json',
      'work/market_stability_history.json','work/buyback-price-observations.json',
      'work/shop_buyback_history.json','work/shop_buyback_catalog.json','work/shop_buyback_unmatched.json',
      'work/shop_buyback_item_matches.json','work/shop_buyback_quarantine.json',
      'work/homura-public-checkpoint.json',
      'work/hareruya2_catalog.json','work/cardrush_catalog.json',
      'work/hareruya2_stock_history.json','work/cardrush_stock_history.json',
      'work/priority-price-checkpoint.json','work/priority-price-http-cache.json',
      'work/candidate-shop-refresh.json'];
    for(const relative of inputs)if(fs.existsSync(path.join(cwd,relative)))copy(relative);
    scan('work/mintore-listing-history');
    scan('work/hareruya2-stock-archive');
  } else { scan('data'); scan('work'); scan('work/mintore-listing-history'); }
  const manifest = {version:1, source, savedAt:new Date().toISOString(), workflowRunId:process.env.GITHUB_RUN_ID || null,
    files, withheld, invalidJson:files.filter(row=>!row.validJson).map(row=>row.file), summaryGenerationRequired:true};
  for (const row of files) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, row.file))).digest('hex');
    if (hash !== row.sha256) throw new Error(`Recovery verification failed: ${row.file}`);
  }
  fs.writeFileSync(path.join(directory, 'recovery-manifest.json'), JSON.stringify(manifest));
  return {directory, files:files.length, withheld:withheld.length, invalidJson:manifest.invalidJson, verified:true,
    ...(priority ? {bytes:files.reduce((total,file)=>total+file.bytes,0),durationMs:Math.round(performance.now()-started)} : {})};
}
if (require.main === module) {
  try {console.log(JSON.stringify(capture({source:process.argv[2]})));}
  catch (error) {console.error(error.message);process.exitCode=1;}
}
module.exports={capture};
