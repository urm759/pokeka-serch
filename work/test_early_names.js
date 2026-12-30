// A name search shows the card names first and the prices after the calculation. The names must be the same cards, in the
// same order, as the result that replaces them, and must never look like a finished or an empty result.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (from, to) => { const a = app.indexOf(from), b = app.indexOf(to, a); assert(a >= 0 && b > a, from); return app.slice(a, b); };
const search = require('../search-index-model'), adapter = require('../catalog-index-adapter'), quick = require('../quick-look');
const rows = [
  ...Array.from({length: 60}, (_, i) => ({id: 'pk-' + i, n: `ピカチュウ ${i} [SV2a ${String(i + 1).padStart(3, '0')}/165](強化拡張パック)`, s: 'SV2A', no: `${String(i + 1).padStart(3, '0')}/165`, j: 'ja', c: 0})),
  {id: 'en', n: 'ピカチュウ 英語 [SV2a 025/165]【英語版】', s: 'SV2A', no: '025/165', j: 'en', c: 0},
  {id: 'tw', n: 'ピカチュウ [SV2a 025/165]【台湾版】', s: 'SV2A', no: '025/165', j: 'ja', c: 0},
  {id: 'mew', n: 'ミュウ<b> [SV2a 205/165](強化拡張パック)', s: 'SV2A', no: '205/165', j: 'ja', c: 1},
];
const grid = {innerHTML: '', replaceChildren() { this.innerHTML = ''; }}, progress = {textContent: ''};
const qInput = {value: ''}, ctx = vm.createContext({els: {grid, resultProgress: progress, qInput}, state: { searchIndex: search.hydrate(rows), catalogIndex: adapter.fromSearchAndCompletion(rows, {})},
  window: {QuickLook: quick}, siteLookupMode: true, siteSearchLimit: 50, uiDataInvalid: false, searchRuntime: {bootError: null}, searchIndexModel: search, catalogIndexAdapter: adapter,
  compactSearch: search.compact, fmt: new Intl.NumberFormat('ja-JP'), escapeHtml: v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), Map});
vm.runInContext(cut('function catalogIndexMatches(', 'async function loadCatalogEntries(') + cut('let earlyNameIndex = null;', 'let catalogQueryTimer = null;')
  + ';globalThis.api={set:v=>earlyNameIndex=v,draw:renderEarlyNames,names:q=>window.QuickLook.matches(earlyNameIndex,q).map(e=>String(e.id)),result:q=>{catalogIndexMatches("analysis",q,true);return [...state.searchRankById.keys()];}};', ctx);
const {api, state} = ctx;

// Owner 2026-12-30: 「リザードン 011」 also showed ボルトロス (its pack is named リザードン…) and 201/165 (…2011 65).
{
  const card = (id, n) => ({id, n, s: n.match(/\[(\S+)/)[1], no: n.match(/ ([^\]\s]+)\]/)[1], j: /台湾版/.test(n) ? 'zh' : 'ja', c: 0});
  const list = search.hydrate([card('zard', 'リザードン [EBB 011/093](コンセプトパック「EXバトルブースト」)'), card('sar', 'リザードンex SAR [SV2a 201/165](強化拡張パック「ポケモンカード151」)'),
    card('bolt', 'ボルトロス [SO 011/030](スペシャルデッキセット リザードンVSTAR vs レックウザVMAX)'), card('ray', 'レックウザ: プロモ [SO 012/030](スペシャルデッキセット リザードンVSTAR vs レックウザVMAX)'),
    card('eevee', 'イーブイ [S8b 120/184](ハイクラスパック「VMAXクライマックス」)'), card('aroma', 'アロマなおねえさん SR [S6a 086/069](強化拡張パック『イーブイヒーローズ』)'),
    card('heroes', 'グレイシアV [S6a 024/069](強化拡張パック「イーブイヒーローズ」)'), card('promo', 'ミュウ [S-P 011](プロモーションカード「S-P」)'), card('fan', 'プロモおじさん [S1 001/060](拡張パック「ソード」)'),
    card('tw', 'ボルトロスV [SO 013/030]【台湾版】')]);
  const ids = q => search.search(list, q, {limit: Infinity}).map(e => e.id).sort().join(' ');
  assert.equal(ids('リザードン　011'), 'zard'); assert.equal(ids('リザードン 11'), 'zard'); assert.equal(ids('リザードン'), 'sar zard');
  assert.equal(ids('リザードン 011/093'), 'zard'); assert.equal(ids('リザードン 011/030'), 'bolt', 'the only card with this full number');
  assert.equal(ids('リザードン 151'), 'sar', 'the number of a pack name counts'); assert.equal(ids('リザードン 01'), 'sar zard', 'a part of a number still finds cards');
  assert.equal(ids('イーブイ'), 'eevee'); assert.equal(ids('イーブイヒーローズ'), 'aroma heroes', 'a pack is still found by its name');
  assert.equal(ids('リザードンVSTAR vs レックウザVMAX'), 'bolt ray'); assert.equal(ids('プロモ'), 'fan promo ray');
  assert.equal(ids('スペシャルデッキセット'), 'bolt ray'); assert.equal(ids('011/030'), 'bolt'); assert.equal(ids('ボルトロス'), 'bolt tw');
}

qInput.value = 'ピカチュウ'; api.draw();
assert.equal(grid.innerHTML, '', 'nothing is drawn before the index arrives');
api.set(state.searchIndex);
for (const q of ['ピカチュウ', '025/165', 'SV2a 205/165', 'ミュウ', 'いないカード', '／']) assert.deepEqual([...api.names(q)], [...api.result(q)], 'same cards and order: ' + q);
api.draw();
assert.equal(grid.innerHTML.split('data-early-row').length - 1, 50, 'the same 50-card limit as the result');
assert.match(progress.textContent, /^50枚を表示・ほか 10枚・くわしくは計算中$/);
assert(!/英語版|台湾版/.test(grid.innerHTML));
assert(!/[¥￥]|条件外|対象外/.test(grid.innerHTML), 'no price or verdict without the published list');
qInput.value = 'ミュウ'; api.draw();
assert.match(grid.innerHTML, /<strong>ミュウ&lt;b&gt; \[SV2a 205\/165\]<\/strong> <small>\(強化拡張パック\)<\/small><span>価格・利益は計算中<\/span>/);
qInput.value = 'いないカード'; api.draw();
assert.equal(grid.innerHTML, ''); assert.equal(progress.textContent, '一致するカードはありません');
qInput.value = 'ミュウ'; api.draw(); qInput.value = ''; api.draw(); assert.equal(grid.innerHTML, '', 'clearing the box clears the names');
qInput.value = 'ミュウ'; ctx.siteLookupMode = false; api.draw(); assert.equal(grid.innerHTML, '', 'a list with conditions never shows unchecked names'); ctx.siteLookupMode = true;
grid.innerHTML = 'error'; for (const stop of [() => ctx.uiDataInvalid = true, () => { ctx.uiDataInvalid = false; ctx.searchRuntime.bootError = Error('x'); }]) { stop(); api.draw(); assert.equal(grid.innerHTML, 'error', 'an error message stays'); }

const boot = cut('async function init() {', '\n// Browser event bindings start here;');
const early = boot.indexOf('if (siteLookupMode && window.QuickLook) startupReads.unshift(async () => {\n      const names = await fetchJsonMaybe("./data/card-catalog/search-index.json");'), reads = boot.indexOf('await Promise.all(Array.from({ length: STARTUP_PARALLEL_READS }');
assert(early > boot.indexOf('uiDataManifest = await') && early < reads, 'the index is read first, after the version list');
assert.match(boot.slice(boot.indexOf('const initialFiles = ['), early), /"card-catalog\/search-index", "card-catalog\/analysis"/, 'the calculation still waits for every file');
const manifest = require('../data/card-catalog/manifest.json');
for (const [chunk, row] of manifest.files.entries()) assert.equal(row.file.replace(/^\.\//, ''), `data/card-catalog/chunks/${String(chunk).padStart(3, '0')}.json`, 'the early read asks for exactly the file the result uses');
assert(cut('function renderContent() {', 'const markupCache = markupCacheFor').includes('earlyNameIndex = null;'), 'the first result ends the names-only view');
// Remembered dates give the same answers as reading them each time, also for text that is not a date.
const {day} = require('../gemrate-pop-model');
for (let i = 0; i < 2; i++) {
  assert.equal(day('2026-12-29'), Date.UTC(2026, 11, 29)); assert.equal(day('2028-02-29'), Date.UTC(2028, 1, 29));
  for (const bad of ['2026-02-30', '2026-1-1', '', 'x', null, undefined, 20261229, ['2026-12-29']]) assert.equal(day(bad), null);
}
const codec = require('../ui-data-codec'), series = {rows: Array.from({length: 40}, (_, i) => ({a: [[new Date(Date.UTC(2026, 11, 20 + i % 9)).toISOString().slice(0, 10), i], ['2027-01-02', 1], ['2027-01-03', 1]]}))};
assert.deepEqual(codec.decode(JSON.parse(JSON.stringify(codec.encode(series)))), series, 'dates across New Year come back unchanged');
assert.throws(() => codec.decode({codec: 'ui-schema-v2', schemas: [], strings: [], data: [-4, '2026-99-99', 1, 1]}));

console.log('PASS 名前を先に出す：結果と同じカード・同じ順番、価格は計算後');