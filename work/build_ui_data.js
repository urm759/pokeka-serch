const { readHistory } = require('./history_partitions');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const codec = require('../ui-data-codec.js');
const { calendarDay, identity } = require('./psa10_observation_evidence');
const ROOT = path.join(__dirname, '..');
function weeklyPsa10Rises(asOf, cards, history) {
  const weekAgo = new Date(Date.parse(asOf) - 7 * 86400000).toISOString().slice(0, 10);
  const rises = {};
  for (const card of cards) {
    if (!card.identityKey || card.identityReviewRequired || card.language !== 'ja' || !(card.snkPsa10Price > 0)) continue;
    const rows = history.cards?.[card.id];
    if (!rows) continue;
    const key = identity(card);
    // Both endpoints of this history series are confirmed domestic Mintore PSA10 aggregate observations.
    const confirmedOn = day => rows.findLast(row => row[0] === day && Number.isFinite(row[2]) && row[2] > 0
      && row[10]?.[1] === key && calendarDay(row[10][0]) === day);
    const current = confirmedOn(asOf), previous = confirmedOn(weekAgo);
    if (!current || !previous || current[2] !== card.snkPsa10Price || current[2] * 10 < previous[2] * 11) continue;
    rises[card.id] = [previous[2], current[2], current[10][0], card.identityKey];
  }
  return rises;
}
function project(name, input, rises = null) {
  const value = structuredClone(input);
  if (['hareruya2-stock-summary','cardrush-stock-summary'].includes(name)) {
    delete value.stockStatistics;
    for(const row of Object.values(value.cards||{})){
      if(row.stockStatistics)row.stockTrend=[row.stockStatistics.asOfDate,row.stockStatistics.pairs7,row.stockStatistics.pairs30];
      delete row.stockStatistics;
    }
  }
  if (name === 'card-catalog-completion') {
    for (const row of Object.values(value.cards)) delete row.i;
    delete value.unlistedIds; delete value.duplicateIds;
  }
  if (name === 'gemrate-reference-summary') {
    const {identityMark} = require('../gemrate-pop-model');
    for (const row of Object.values(value.cards || {})) row[0] = identityMark(row[0]);
  }
  if (name === 'operational-limit-history') {
    // The page smooths today's cap with earlier days only: it never reads days before comparableFrom
    // (operationalHistory in app.js) or the current day itself. The original file keeps them all.
    for (const card of Object.values(value.cards)) for (const key of Object.keys(card))
      card[key] = card[key].filter(row => row.date < value.currentDataDate && (!value.comparableFrom || row.date >= value.comparableFrom));
    for (const card of Object.values(value.cards)) for (const rows of Object.values(card)) {
      // All caps/dates remain for smoothing. Only the latest prior day's signals
      // affect limit-change checks; full older signals remain in the detail file.
      for (const row of rows) if (row !== rows.at(-1)) delete row.signals;
    }
  }
  if (name === 'market-research-summary') delete value.comparisons;
  if(name==='psa-population-summary')for(const row of Object.values(value.cards||{})) {
    // The repeated English catalog title is not read by the UI/calculations.
    // Keep it in the original; source key n/u, counts, rate and dates stay exact.
    delete row.e;
  }
  if (name === 'card-catalog/search-index') {
    const search = require('../search-index-model');
    for (const row of value.cards) {
      const slim = { ...row }; for (const key of ['k','sk','nok','x','p']) delete slim[key];
      const hydrated = search.hydrate([slim])[0];
      for (const key of ['k','sk','nok','x','p']) if (row[key] === hydrated[key]) delete row[key];
    }
  }
  if (name === 'snkr-raw-flip-summary') for (const row of Object.values(value.cards||{})) {
    delete row.identity; delete row.http;
  }
  if (name === 'buyback-observation-summary' && value.support) {
    value.support.compact = true;
    delete value.support.schema; delete value.support.audit; delete value.support.rule;
    for(const row of Object.values(value.support.meanWindows||{}))for(const mode of ['all','mail'])row[mode]={75:row[mode][75]};
    for (const shops of Object.values(value.support.cards)) for (const row of Object.values(shops)) {
      if(row.lastComparable&&[0,1,2,3,4,5,7,8].every(i=>row.lastComparable[i]===row.current?.[i]))delete row.lastComparable;
      const b = row.baseline || [];
      row.glance = [b[0] ?? null,b[1] ?? 0,b[7] ?? true,b[8] ?? null];
      delete row.h; delete row.baseline; delete row.periods; delete row.premium; delete row.meanDays;
    }
  }
  if(name==='psa10-period-summary') {
    delete value.variation;delete value.priceGap;value.displayDynamicsSharded=true;
    if (rises) value.weeklyPsa10Rises = rises;
    if(value.tradeDemand)for(const row of Object.values(value.tradeDemand.cards))while(row.length && row.at(-1)==null)row.pop();
    if(value.variation?.version>=2){value.variation.defaultUnavailable=['history'];for(const [id,reasons]of Object.entries(value.variation.unavailable))if(reasons.length===1&&reasons[0]==='history')delete value.variation.unavailable[id];}
  }
  return value;
}
const SUMMARY = ['card-catalog-completion', 'operational-limit-history', 'market-stability-summary', 'market-research-summary',
  'cardrush-stock-summary', 'hareruya2-stock-summary', 'yuyutei-stock-summary', 'torecacamp-stock-summary', 'magi-stock-summary',
  'shop-buyback-summary', 'buyback-observation-summary', 'buyback-posting-coverage', 'state-a-price-evidence', 'snkr-listing-summary', 'snkr-raw-flip-summary',
  'psa-population-summary', 'psa10-period-summary', 'gemrate-reference-summary', 'card-catalog/analysis', 'card-catalog/search-index', 'update-status'];
// Store identical rows once in the browser payload. The decoder restores every value.
const REPEATED_ROWS = new Set([
  'operational-limit-history', 'buyback-observation-summary',
  'hareruya2-stock-summary', 'update-status',
]);
// Daily buyback ratios repeat the same value for many days; store them as runs.
const DATE_RUNS = new Set(['buyback-observation-summary']);
// About nine in ten daily caps equal the day before; store them as runs of whole rows.
const DAILY_ROWS = new Set(['operational-limit-history']);
function build(root = ROOT) {
  const gemrateRegistry=path.join(root,'work/gemrate-confirmed-reference-registry.json');
  if(fs.existsSync(gemrateRegistry))require('./gemrate_confirmed_links').validatePublic(root,JSON.parse(fs.readFileSync(path.join(root,'data/gemrate-reference-summary.json'))),JSON.parse(fs.readFileSync(gemrateRegistry)));
  require('./enforce_overseas_publication').enforce(root);
  const lineage=require('./publication_lineage');
  lineage.verify(root);
  const sourceSnapshot=lineage.snapshot(root);
  const hashes = {}, aliases = {}, bytes = {};
  const write = (file, text) => {
    const target = path.join(root, file);
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === text) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target + '.tmp', text); fs.renameSync(target + '.tmp', target);
  };
  const summaries = [...SUMMARY, ...['cardlabo-stock-summary','fukufuku-stock-summary']
    .filter(name => fs.existsSync(path.join(root, 'data', name + '.json')))];
  for (const name of summaries) {
    const original = `data/${name}.json`, file = `data/ui/${name}.json`;
    if (!fs.existsSync(path.join(root, original))) continue;
    const text = fs.readFileSync(path.join(root, original), 'utf8');
    const input = JSON.parse(text);
    const historyFile = path.join(root, 'work/market_stability_history.json');
    const rises = name === 'psa10-period-summary' && fs.existsSync(historyFile)
      ? weeklyPsa10Rises(input.asOf, JSON.parse(fs.readFileSync(path.join(root, 'data/pokemon-cards.json'), 'utf8')),
        readHistory(root, 'work/market_stability_history.json')) : null;
    const packed = JSON.stringify(codec.encode(project(name, input, rises),{version:2,repeats:REPEATED_ROWS.has(name),dateRuns:DATE_RUNS.has(name),dailyRows:DAILY_ROWS.has(name)}));
    write(file, packed); aliases[original] = file;
    bytes[original] = { original: Buffer.byteLength(text), summary: Buffer.byteLength(packed) };
  }
  // Display-only dynamics are loaded for visible cards, never required for finance/search.
  const dynamics=JSON.parse(fs.readFileSync(path.join(root,'data/psa10-period-summary.json'),'utf8'));
  const shardId=id=>{let h=0;for(const c of String(id))h=(h*31+c.charCodeAt(0))>>>0;return h%16;};
  for(let n=0;n<16;n++){
    const select=rows=>Object.fromEntries(Object.entries(rows||{}).filter(([id])=>shardId(id)===n)),v=dynamics.variation;
    write('data/price-dynamics/'+n+'.json',JSON.stringify({version:1,asOf:dynamics.asOf,
      variation:{...v,cards:select(v.cards),unavailable:select(v.unavailable),excluded:select(v.excluded),mediumStatus:select(v.mediumStatus),periods:Object.fromEntries(Object.entries(v.periods||{}).map(([d,p])=>[d,{...p,cards:select(p.cards),status:select(p.status),unavailable:select(p.unavailable)}])),short:{...v.short,cards:select(v.short?.cards)}},
      priceGap:{...dynamics.priceGap,cards:select(dynamics.priceGap.cards)}}));
  }
  const { buildRecent, RECENT_FILE } = require('./build_drop_guard_recovery');
  const recovery = buildRecent(root);
  if (recovery) write(RECENT_FILE, JSON.stringify(recovery));
  function scan(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${e.name}`;
      if (e.isDirectory()) scan(file);
      else if (e.name.endsWith('.json') && file !== 'data/ui/manifest.json') {
        const canonical = fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
        hashes[file] = crypto.createHash('sha256').update(canonical).digest('hex');
      }
    }
  }
  scan('data');
  const revision = crypto.createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
  const result = { version: 1, revision, hashes, aliases, bytes, hashNormalization: 'UTF-8 text; CRLF normalized to LF (Git checkout safe)',
    detailSources: summaries.map(name => `data/${name}.json`),
    referenceDisplayIds: fs.existsSync(path.join(root,'data/gemrate-reference-summary.json'))
      ? Object.keys(JSON.parse(fs.readFileSync(path.join(root,'data/gemrate-reference-summary.json'),'utf8')).cards).sort() : [],
    psa9RecentSaleIds: fs.existsSync(path.join(root,'data/psa9-provenance-audit.json'))
      ? Object.keys(JSON.parse(fs.readFileSync(path.join(root,'data/psa9-provenance-audit.json'),'utf8')).recentSales?.cards||{}).sort() : [],
    rule: 'SHA256を照合して同じ版だけ採用。元データ保持。履歴・海外詳細は必要時に取得。計算・鮮度基準は変更しない' };
  lineage.verify(root);
  if(JSON.stringify(sourceSnapshot)!==JSON.stringify(lineage.snapshot(root)))throw Error('Publication version mismatch: sources changed while packing');
  write('data/ui/manifest.json', JSON.stringify(result));
  // Minimal data-only test fixtures have no executable generator checkout.
  if(fs.existsSync(path.join(root,'work/build_ui_data.js')))require('./ui_projection_cache').remember(root);
  return result;
}
if (require.main === module) console.log(JSON.stringify({ revision: build().revision }));
module.exports = { build, project, SUMMARY, weeklyPsa10Rises };
