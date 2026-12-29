// The first view of the card search (quick-look.js) and the list behind it (build_quick_lookup.js): the same cards in the same
// order as the search itself, the numbers written as calculated, no numbers from an old list, and never over a result.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.join(__dirname, '..'), read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const quick = require('../quick-look'), { pack } = require('./build_quick_lookup'), search = require('../search-index-model'), adapter = require('../catalog-index-adapter');

const at = '2026-12-29T12:00:00Z', now = Date.parse(at) + 3600000;
const entries = [
  { id: 'pk-1', n: 'ピカチュウV SR [S8a 025/028](拡張パック)', s: 'S8a', no: '025/028', r: 'SR', a: ['別名ピカ'], j: 'ja' },
  { id: 'pk-2', n: 'ピカチュウV [SI 129/414](スタートデッキ)', s: 'SI', no: '129/414', j: 'ja' },
  { id: 'pk-3', n: 'ピカチュウ 番号の書き方が違うカード', s: 'XY-P', no: '150', j: 'ja' },
  { id: 'pk-4', n: 'ピカチュウ<i> [SV2a 173/165](強化拡張パック)', s: 'SV2a', no: '173/165', j: 'ja' },
  { id: 'en', n: 'ピカチュウV [S8a 025/028]【英語版】', s: 'S8a', no: '025/028', j: 'en' },
];
const lines = new Map([['pk-1', [['バリュー', 25000, 12979.4, 119.44], ['プライオリティ', 20500, 10479, 95]]], ['pk-4', [['プライオリティ', 9000, -120, null]]]]);
const data = JSON.parse(JSON.stringify(pack({ at, lines, none: new Set(['pk-2']) }, entries))), ready = quick.read(data, now);

// The names are the search's own answer.
const own = search.hydrate(entries), result = query => adapter.fromSearchAndCompletion(search.search(own, query, { limit: Infinity }), {}).filter(entry => !quick.isForeignEdition(entry)).map(entry => entry.id);
for (const query of ['ピカチュウ', 'ピカチュウV', '025/028', 'S8a', 'XY-P 150', '別名ピカ', 'SR', 'いない', ''])
  assert.deepEqual(quick.matches(ready.index, query).map(entry => entry.id), query ? result(query) : [], 'same cards and order: ' + query);
assert.equal(quick.matches(ready.index, 'ピカチュウ').length, 4, 'foreign editions stay out');

// The numbers are shown as calculated, the highest line first, and a card without a line says so.
const html = quick.view(ready.index, 'ピカチュウ', ready.notes).html;
assert.match(html, /ギリギリライン <b>¥25,000<\/b>（バリュー）で買えば 期待利益 \+¥12,979・資金効率 119\.4%\/年<\/span><span><b>¥20,500<\/b>（プライオリティ）/);
assert.match(html, /<b>¥9,000<\/b>（プライオリティ）で買えば 期待利益 −¥120<\/span>/, 'a loss keeps its sign and a missing rate is left out');
assert.match(html, /条件内の買値なし/); assert.match(html, /PSA10の値段なし/); assert(html.includes('ピカチュウ&lt;i&gt;') && !html.includes('<i>'));
assert.match(quick.view(ready.index, 'ピカチュウ', ready.notes).progress, /^4枚・くわしくは計算中$/);

// An old list, a list from the future or a broken one gives names at most, never numbers.
for (const time of [Date.parse(at) + 49 * 3600000, Date.parse(at) - 3600000]) {
  const old = quick.read(data, time); assert.equal(old.notes.size, 0);
  assert(!/¥|買値なし/.test(quick.view(old.index, 'ピカチュウ', old.notes).html), 'no numbers from another day');
}
assert.equal(quick.read({ ...data, sheetAt: new Date(now - 49 * 3600000).toISOString() }, now).notes.size, 0, 'lines of an old digest are not shown as new');
assert(quick.read({ ...data, sheetAt: at }, now).notes.size > 0);
for (const broken of [null, {}, { version: 2, cards: [] }, { version: 1 }]) assert.equal(quick.read(broken, now), null);

// The list is worked out with the settings a plain search opens with: every select stands on its first or its marked option.
{
  const { load } = require('./audit_search_profit_consistency'), page = read('index.html');
  const state = load(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), new Date().toISOString(), { url: 'https://example.test/?q=x' }).state;
  for (const [id, key] of [['buybackStoreModeInput', 'buybackStoreMode'], ['exitPolicyInput', 'exitPolicy']]) {
    const options = [...(page.match(new RegExp('id="' + id + '"[^>]*>([\\s\\S]*?)</select>'))?.[1] || '').matchAll(/<option\b([^>]*)>/g)].map(found => found[1]);
    const chosen = options.find(option => /\sselected\s*$/.test(option)) || options[0];
    assert(chosen, id); assert.equal(state[key], chosen.match(/value="([^"]*)"/)[1], id);
  }
}

// In the page: drawn while the calculation runs, redrawn while typing, silent once a result or an error stands.
(async () => {
  const open = async (url, answer) => {
    const grid = { innerHTML: '' }, text = {}, input = { value: '', addEventListener: (_, run) => { input.type = run; } }, asked = [];
    const window = { location: { href: url }, CardSearchIndexModel: search, CatalogIndexAdapter: adapter, fetch: file => { asked.push(file); return answer(); },
      document: { getElementById: id => ({ grid, resultProgress: text, qInput: input })[id], addEventListener() {} } };
    const page = vm.createContext({ window, document: window.document, location: window.location, URL, Intl, Map, Set, Date, JSON, Number, Math, String, Object, Array, Promise, globalThis: window, self: window });
    vm.runInContext(read('quick-look.js'), page);
    await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
    return { grid, input, asked, quick: window.QuickLook };
  };
  const fresh = { ...data, at: new Date(Date.now() - 60000).toISOString() }, ok = async () => ({ ok: true, json: async () => fresh });
  const page = await open('https://example.test/index.html?q=' + encodeURIComponent('ピカチュウV'), ok);
  assert.equal(page.input.value, 'ピカチュウV'); assert.match(page.grid.innerHTML, /¥25,000/);
  page.input.value = 'pikaなし'; page.input.type(); assert.equal(page.grid.innerHTML, '');
  assert.equal(page.quick.typed, true);
  page.quick.taken = true; page.grid.innerHTML = '結果'; page.input.value = 'ピカチュウ'; page.input.type(); assert.equal(page.grid.innerHTML, '結果', 'a result is never drawn over');
  for (const url of ['https://example.test/?q=a&sort=x', 'https://example.test/?card=pk-1']) assert.equal((await open(url, ok)).asked.length, 0, 'a list with conditions does not ask for it');
  for (const bad of [async () => ({ ok: false }), () => Promise.reject(Error('offline'))]) assert.equal((await open('https://example.test/?q=a', bad)).grid.innerHTML, '', 'without the list the search goes on as before');

  // The page gives way in every place where something else is drawn, and the list is made at each publication.
  const app = read('app.js'), index = read('index.html');
  assert(app.includes('if (q && !(window.QuickLook?.typed && !searchRuntime.booted)) els.qInput.value = q;'), 'a word typed while starting is kept');
  for (const [start, end] of [['function renderContent() {', 'const markupCache = markupCacheFor'], ['function failSearch(error) {', '\n}\n'], ['getElementById("showAllCardsBtn")?.addEventListener("click", () => {', '\n});']]) {
    const from = app.indexOf(start); assert(from >= 0 && app.slice(from, app.indexOf(end, from)).includes('window.QuickLook.taken = true'), start);
  }
  assert(index.indexOf('./quick-look.js') < index.indexOf('./decision-model.js') && index.indexOf('id="grid"') < index.indexOf('./quick-look.js'));
  assert(index.indexOf('./search-index-model.js') < index.indexOf('./quick-look.js') && index.indexOf('./catalog-index-adapter.js') < index.indexOf('./quick-look.js'));
  const deploy = read('.github/workflows/deploy-pages.yml');
  assert(deploy.indexOf('node work/build_pages_site.js') < deploy.indexOf('node work/build_quick_lookup.js'), 'written into the finished site');
  console.log('PASS 先出し：同じカード・同じ順番、計算どおりの数字、古い一覧は使わない、結果の上には描かない');
})().catch(error => { console.error(error); process.exitCode = 1; });
