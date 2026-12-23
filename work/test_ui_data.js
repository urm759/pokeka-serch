const { readHistory } = require('./history_partitions');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const codec = require('../ui-data-codec.js');
const { project, SUMMARY, weeklyPsa10Rises } = require('./build_ui_data.js');
const root = path.join(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
for (const v of [null, 0, -5, ['test', 'test'], { a: [], b: null, c: 0, d: -4, e: '取得不能', f: '取得不能' }]) {
  assert.deepEqual(codec.decode(codec.encode(v)), v, 'lossless codec including null/negative/zero');
}
const manifest = read('data/ui/manifest.json');
for (const [file, hash] of Object.entries(manifest.hashes)) {
  const text = fs.readFileSync(path.join(root, file),'utf8');
  assert.equal(crypto.createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex'), hash, `published revision mismatch: ${file}`);
  assert.equal(crypto.createHash('sha256').update(text.replace(/\r\n/g,'\n').replace(/\n/g,'\r\n').replace(/\r\n/g,'\n')).digest('hex'),hash,'Windows/Linux checkout must share a revision');
}
for (const name of SUMMARY) {
  const original = read(`data/${name}.json`);
  const rises = name === 'psa10-period-summary' ? weeklyPsa10Rises(original.asOf, read('data/pokemon-cards.json'), readHistory(root, 'work/market_stability_history.json')) : null;
  const expected = project(name, original, rises);
  const file = manifest.aliases[`data/${name}.json`];
  assert.deepEqual(codec.decode(read(file)), expected);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'), manifest.hashes[file]);
}
const history = read('data/operational-limit-history.json');
const slim = project('operational-limit-history', history);
for (const [id, card] of Object.entries(history.cards)) for (const [condition, rows] of Object.entries(card)) {
  const original = rows.filter(r => r.date < history.currentDataDate && (!history.comparableFrom || r.date >= history.comparableFrom));
  const compact = slim.cards[id][condition].filter(r => r.date < history.currentDataDate);
  assert.deepEqual(compact.at(-1), original.at(-1), 'previous-day signals remain for quarantine checks');
  assert.deepEqual(compact.map(r=>[r.date,r.operational,r.theoretical,r.calculationVersion]), original.map(r=>[r.date,r.operational,r.theoretical,r.calculationVersion]));
}
{
  // Only days the page would skip anyway are left out, and only from the page's copy.
  const row = (date, operational) => ({date, operational, theoretical:operational, signals:{marketPrice:1}});
  const sample = {currentDataDate:'2026-12-24', comparableFrom:'2026-12-22', cards:{a:{clean:[row('2026-12-20',1),row('2026-12-22',2),row('2026-12-23',3),row('2026-12-24',4)]}}};
  const page = project('operational-limit-history', sample).cards.a.clean;
  assert.deepEqual(page.map(r => [r.date, r.operational, Boolean(r.signals)]), [['2026-12-22',2,false],['2026-12-23',3,true],['2026-12-24',4,true]]);
  assert.equal(sample.cards.a.clean.length, 4);
  delete sample.comparableFrom;
  assert.equal(project('operational-limit-history', sample).cards.a.clean.length, 4);
}
{
  const {identityMark, sameIdentity} = require('../gemrate-pop-model');
  const full = read('data/gemrate-reference-summary.json').cards, page = project('gemrate-reference-summary', {cards:full}).cards;
  for (const [id, row] of Object.entries(full)) {
    assert.deepEqual(page[id].slice(1), row.slice(1), id + ' keeps every count, date and link');
    assert(sameIdentity(page[id][0], row[0]) && sameIdentity(row[0], row[0]), id);
  }
  assert.equal(new Set(Object.values(full).map(row => identityMark(row[0]))).size, new Set(Object.values(full).map(row => row[0])).size, 'no two prints share a mark');
  assert(!sameIdentity(identityMark('M2|110|A'), 'M2|110|B'));
  assert(!sameIdentity(undefined, undefined) && !sameIdentity('', ''));
}
const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const pop=read('data/psa-population-summary.json'),compactPop=project('psa-population-summary',pop);
for(const [id,row]of Object.entries(pop.cards||{})){
  const {e,...required}=row;assert.deepEqual(compactPop.cards[id],required,'only unused duplicate English catalog title is deferred; source/history identity and every calculation input remain exact');
}
const fullPeriods=read('data/psa10-period-summary.json'),initialPeriods=project('psa10-period-summary',fullPeriods);
assert.equal(initialPeriods.variation,undefined);assert.equal(initialPeriods.priceGap,undefined);
assert.deepEqual(initialPeriods.cards,fullPeriods.cards,'financial averages retain every exact value');
const joined={variation:{},priceGap:{}};
for(let n=0;n<16;n++){
  const part=read('data/price-dynamics/'+n+'.json');assert.equal(part.asOf,fullPeriods.asOf);
  Object.assign(joined.variation,part.variation.cards);Object.assign(joined.priceGap,part.priceGap.cards);
  for(const [id,value]of Object.entries(part.variation.short.cards))assert.deepEqual(value,fullPeriods.variation.short.cards[id]);
}
assert.deepEqual(joined.variation,fullPeriods.variation.cards);assert.deepEqual(joined.priceGap,fullPeriods.priceGap.cards,'visible-only shards retain exact display evidence, no rounding or dropped cards');
assert(source.includes('digest !== expected') && source.includes('if (uiDataInvalid) throw'));
const init = source.slice(source.indexOf('async function init()'));
for (const field of ['candidate-daily-audit', 'candidate-availability-audit', 'market-backtest-summary', 'update-history']) assert(!init.slice(0,init.indexOf('// Browser event bindings')).includes(`fetchJsonMaybe("./data/${field}.json")`), 'closed audits must not load at startup');
assert(fs.readFileSync(path.join(__dirname, 'finalize_update_status.js'), 'utf8').includes("require('./build_ui_data.js').build(ROOT)"));
const historyFile = manifest.aliases['data/operational-limit-history.json'];
let snapshot = manifest;
if (!Array.isArray(read(historyFile).repeats)) {
  // A code-only change, or a run started on older code, leaves the history in
  // the plain v2 form. The next build may re-encode that one file and nothing else.
  snapshot = require('./build_ui_data.js').build(root);
  assert.deepEqual(Object.keys(snapshot.hashes).sort(), Object.keys(manifest.hashes).sort());
  assert.deepEqual(Object.keys(snapshot.hashes).filter(file => snapshot.hashes[file] !== manifest.hashes[file]), [historyFile], 're-encoding changes only the history projection');
  assert.deepEqual(codec.decode(read(historyFile)), slim, 're-encoded history restores every row exactly');
}
assert(Array.isArray(read(historyFile).repeats), 'limit history stores repeated rows once');
const mtimes = Object.fromEntries(Object.values(manifest.aliases).map(file=>[file,fs.statSync(path.join(root,file)).mtimeMs]));
const rebuilt = require('./build_ui_data.js').build(root);
assert.equal(rebuilt.revision, snapshot.revision, 'unchanged inputs must not create a new snapshot version');
for (const [file,mtime] of Object.entries(mtimes)) assert.equal(fs.statSync(path.join(root,file)).mtimeMs,mtime,'unchanged summaries must not be rewritten');
console.log(JSON.stringify({ summaryFiles: SUMMARY.length, nullPreserved: true, pinnedRevision: manifest.revision, olderCapsPreserved: true }));
codec.decodeAsync(codec.encode({ cards: Object.fromEntries(Array.from({length:500},(_,i)=>['pk-'+i,{value:i,missing:null}])) }))
  .then(v=>assert.equal(Object.keys(v.cards).length,500));
