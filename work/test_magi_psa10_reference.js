const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {catalogIndex, parseListing} = require('./magi_listing');
const {DAILY_LIMIT, INTERVAL, ROTATING, pageUrl, psa10PageUrl} = require('./magi_daily_plan');
const {initialState, collect, summary} = require('./update_magi_stock');
const reference = require('./magi_psa10_reference');

const base = Date.parse('2026-12-11T08:00:00Z');
const DAY = 86400000;
const HOUR = 3600000;
const stamp = now => new Date(now).toISOString();
const cards = [
  {id: 'modern', name: 'ピカチュウ AR [SV2a 025/165]', language: 'ja', snkPsa10Price: 4000},
  {id: 'first', name: 'ラティアス R :1ED [CP2 018/027]', language: 'ja', snkPsa10Price: 8000},
  {id: 'plain', name: 'ピカチュウ [SI 127/414]', language: 'ja'},
  {id: 'mirror', name: 'ピカチュウ :ミラー [SI 127/414]', language: 'ja'},
];
const modern = 'ピカチュウ (AR) {025/165} [SV2a]';
const psa = '【PSA10】';
const productUrl = id => 'https://www.magicardshop.jp/product/' + id;

function tile(id, title, {price = 2000, stock = true, tax = true} = {}) {
  return '<li class="list_item_cell"><a href="' + productUrl(id) + '"><p class="item_name">' + title + '</p></a>'
    + '<p class="selling_price">' + price.toLocaleString('en-US') + '円' + (tax ? ' (税込)' : '') + '</p>'
    + (stock ? '<button class="cartinput">カートに入れる</button>' : '') + '</li>';
}

function listing(tiles, total = tiles.length, page = 1) {
  return '<input name="available" value="1" checked="checked"><input name="order" value="price-desc">'
    + '<option value="120" selected="selected">120件</option><div class="item_count '
    + (total ? '' : 'empty_number_box') + '"><div><span class="number">' + total + '</span></div></div>'
    + '<div id="pagertop"><strong>' + page + '</strong></div><div class="itemlist_box">' + tiles.join('') + '</div>';
}

function fixture() {
  let saved = {...initialState(), ready: true}, now = base;
  const requests = [];
  let runNumber = 0;
  async function run(respond, {afterSave, ...options} = {}) {
    const state = structuredClone(saved);
    await collect(state, {
      save: async value => {
        saved = structuredClone(value);
        afterSave?.(saved);
      },
      cards, psa10: true,
      planning: {deadlines: {}, digest: {}, refreshTargets: {}, shops: {}}, runId: 'fixture-' + ++runNumber,
      clock: () => now, wait: async ms => {now += ms;},
      request: async value => {
        const url = new URL(value);
        assert.equal(saved.day.attempts.at(-1).url, value);
        assert.equal(saved.day.attempts.at(-1).outcome, null);
        requests.push({url, now});
        return url.pathname.endsWith('/344') ? respond(Number(url.searchParams.get('page') || 1))
          : {status: 200, html: listing([tile(1, '【状態ランクA】' + modern)])};
      }, ...options,
    });
    return saved;
  }
  return {requests, run, state: () => saved, nextDay() {now += DAY;}};
}

async function checkCollection() {
  const many = fixture();
  const pageWithMany = page => ({status: 200, html: listing(Array.from({length: 120}, (_, i) =>
    tile(page * 120 + i, psa + modern, {price: 2000 + page})), 1200, page)});
  const state = await many.run(pageWithMany);
  assert.equal(state.day.psa10.total, 1200);
  assert.deepEqual(many.requests.slice(0, DAILY_LIMIT).map(({url}) => url.href),
    ['251', '171', ...ROTATING.slice(0, 10)].map(pageUrl));
  assert.deepEqual(many.requests.slice(DAILY_LIMIT).map(({url}) => url.href), [1, 2, 3, 4, 5].map(psa10PageUrl));
  assert.equal(many.requests[DAILY_LIMIT + 1].url.searchParams.get('page'), '2');
  assert(many.requests.slice(1).every(({now}, i) => now - many.requests[i].now === INTERVAL));
  assert.equal(summary(state, base + HOUR).cards.modern.magiPrice, 2000);
  assert.equal(state.psa10Reference.reference.cards.modern.price, 2001);
  assert.deepEqual(state.psa10Reference.comparison, {count: 1, median: 2001 / 4000, mintoreObservedAt: null});
  await many.run(() => {throw Error('the day is complete');});
  assert.equal(many.requests.length, DAILY_LIMIT + 5);

  const interruptAt = count => ({afterSave: saved => {
    const attempts = saved.day.attempts;
    if (attempts.length === count && attempts.at(-1).outcome?.kind === 'success') {
      throw Error('interrupted after saving a response');
    }
  }});
  const resumed = fixture();
  await assert.rejects(resumed.run(pageWithMany, interruptAt(2)), /interrupted after saving a response/);
  const partial = resumed.state().day;
  assert.equal(partial.date, '2026-12-11');
  assert.equal(partial.attempts.length, 2);
  assert.equal(partial.complete, false);
  assert.equal(resumed.requests.length, 2);

  const completed = (await resumed.run(pageWithMany)).day;
  assert.equal(completed.date, partial.date);
  assert.equal(completed.attempts.length, DAILY_LIMIT + 5);
  assert(completed.attempts.slice(0, 2).every(attempt => attempt.runId === 'fixture-1'));
  assert(completed.attempts.slice(2).every(attempt => attempt.runId === 'fixture-2'));
  assert.equal(completed.psa10.pages, 5);
  assert.equal(completed.complete, true);
  assert.deepEqual(resumed.requests.map(({url}) => url.href), many.requests.map(({url}) => url.href));
  assert(resumed.requests.slice(1).every(({now}, i) => now - resumed.requests[i].now === INTERVAL));
  await resumed.run(pageWithMany);
  assert.equal(resumed.requests.length, DAILY_LIMIT + 5);

  const partialPsa10 = fixture();
  await assert.rejects(partialPsa10.run(pageWithMany, interruptAt(DAILY_LIMIT + 2)), /interrupted after saving a response/);
  assert.equal(partialPsa10.state().day.psa10.pages, 2);
  assert.equal(partialPsa10.state().day.complete, false);
  const resumedPsa10 = await partialPsa10.run(pageWithMany, {psa10Only: true});
  assert.deepEqual(partialPsa10.requests.slice(DAILY_LIMIT + 2).map(({url}) => url.href), [3, 4, 5].map(psa10PageUrl));
  assert.equal(resumedPsa10.day.complete, true);

  const rollover = fixture();
  await assert.rejects(rollover.run(pageWithMany, {...interruptAt(2), psa10Only: true}), /interrupted after saving a response/);
  assert.equal(rollover.state().day.psa10.pages, 2);
  assert.equal(rollover.requests.length, 2);
  rollover.nextDay();
  const next = await rollover.run(pageWithMany);
  assert.equal(next.day.date, '2026-12-12');
  assert.equal(next.day.attempts.length, DAILY_LIMIT + 5);
  assert.equal(next.day.psa10.pages, 5);
  assert.equal(next.day.complete, true);
  assert.deepEqual(rollover.requests.slice(2 + DAILY_LIMIT).map(({url}) => url.href), [1, 2, 3, 4, 5].map(psa10PageUrl));

  const outage = fixture();
  const onePage = () => ({status: 200, html: listing([tile(123, psa + modern)])});
  const outageState = await outage.run(onePage, {psa10Only: true});
  assert.deepEqual(outage.requests.map(({url}) => url.href), [psa10PageUrl(1)]);
  assert.deepEqual(outageState.products, {});
  await outage.run(onePage, {psa10Only: true});
  assert.equal(outage.requests.length, 1);
  await outage.run(() => {throw Error('the grading pages already ran');});
  assert.deepEqual(outage.requests.slice(1).map(({url}) => url.href), ['251', '171', ...ROTATING.slice(0, 10)].map(pageUrl));

  for (const [response, kind] of [
    [{status: 403}, 'access'], [{status: 429}, 'rate-limit'],
    [{status: 200, html: '<title>Just a moment</title>'}, 'verification'],
    [{status: 200, html: '<title>CAPTCHA</title>'}, 'verification'],
  ]) {
    const run = fixture();
    const previous = (await run.run(onePage)).psa10Reference;
    run.nextDay();
    let saved = await run.run(page => page === 1 ? pageWithMany(page) : response);
    assert.equal(saved.day.stop.kind, kind);
    assert.equal(saved.restrictedDays, 1);
    assert.equal(saved.day.attempts.filter(a => a.page).length, 2);
    assert.deepEqual(saved.psa10Reference, previous);
    const count = run.requests.length;
    await run.run(onePage);
    assert.equal(run.requests.length, count);
    run.nextDay();
    saved = await run.run(() => response);
    assert.equal(saved.restrictedDays, 2);
    assert.equal(saved.held, true);
  }
}

function checkMatching() {
  const gradeIndex = catalogIndex(cards, {psa10: true});
  const html = listing([
    tile(1, psa + modern), tile(2, '【PSA9】' + modern), tile(3, '【ARS10】' + modern),
    tile(4, '【PSA10】' + modern + ' [海外版]'), tile(5, '【PSA10】' + modern, {stock: false}),
    tile(6, psa + modern, {tax: false}), tile(7, psa + 'ピカチュウ (SAR) {025/165} [SV2a]'),
    tile(8, psa + 'ラティアス (R) {018/027} [CP2]'), tile(9, psa + 'ピカチュウ (-) {127/414} [SI]'),
    tile(10, psa + 'ラティアス &lt;1st&gt; (R) {018/027} [CP2]'),
    tile(11, psa + 'ピカチュウ (ミラー) {127/414} [SI]'), tile(12, psa + modern, {price: 900}),
    tile(13, '【PSA10.5】' + modern), tile(14, 'PSA10' + modern),
    tile(15, psa + '【BGS9】' + modern), tile(16, psa + modern, {price: 999999}),
  ]);
  const offers = {};
  const rows = reference.parsePage(html, gradeIndex, 1).rows;
  assert.deepEqual(rows.filter(row => row.graded).map(row => row.url), [1, 5, 6, 7, 8, 9, 10, 11, 12, 16].map(productUrl));
  assert.equal(reference.observe(offers, rows, stamp(base)), 4);
  assert.deepEqual(Object.values(offers).map(row => row.url), [12, 10, 11].map(productUrl));
  assert.equal(reference.parsePage(listing([]), gradeIndex, 1).pageCount, 1);
  assert.equal(reference.parsePage(listing([]).replace('<strong>1</strong>', ''), gradeIndex, 1).total, 0);
  assert.throws(() => reference.parsePage(html, gradeIndex, 2, 136), /ページ番号/);
  assert.throws(() => reference.parsePage(html, gradeIndex, 1, 120), /総件数/);
  const mirrorWithEdition = catalogIndex([...cards,
    {id: 'first-mirror', name: 'ピカチュウ :ミラー 1ED [SI 127/414]', language: 'ja'}], {psa10: true});
  const uncertain = listing([tile(11, psa + 'ピカチュウ (ミラー) {127/414} [SI]')]);
  assert.equal(reference.parsePage(uncertain, mirrorWithEdition, 1).rows[0].id, null);
}

async function checkDisplayAndHistory() {
  const app = fs.readFileSync('app.js', 'utf8').split('// Browser event bindings start here;')[0];
  const offer = {price: 3200, available: true, observedAt: stamp(base), url: productUrl(1)};
  const payload = JSON.stringify({version: 1, cards: {modern: offer}});
  const requests = [];
  class Clock extends Date { static now() {return base;} }
  const context = vm.createContext({window: {location: {href: 'https://example.test/'},
    PurchaseDecisionModel: require('../decision-model'), PurchaseRatioModel: require('../purchase-ratio-model'),
    ExplorationMetrics: require('../exploration-metrics'), KeyedCardRenderer: {replaceContent(el, html) {el.html = html;}}},
    fetch: async url => {requests.push(url); return {ok: true, url, text: async () => payload};},
    document: {getElementById: () => null, querySelectorAll: () => []}, URL, URLSearchParams, console, setTimeout, clearTimeout,
    crypto: webcrypto, performance, TextEncoder, Date: Clock});
  vm.runInContext(app + `\n globalThis.api = {magiPsa10ReferenceLine, renderMagiPsa10Reference, state,
    setHash: hash => {uiDataManifest = {revision: hash, hashes: {'${reference.FILE}': hash}};},
    calculationStatus: () => [loadedDataRevision, uiDataInvalid].join(',')};`, context);
  const {magiPsa10ReferenceLine: line, state} = context.api;
  const card = {snkPsa10Price: 4000, psa10ObservedAt: stamp(base - 30 * HOUR)};
  assert.match(line(card, offer, base), /magi の PSA10 販売価格（参考）.*3,200円.*確認/);
  assert.doesNotMatch(line(card, offer, base), /みんトレ停止中/);
  assert.match(line(card, offer, base + 1), /みんトレ停止中・参考：.*magi 3,200円/);
  assert.match(line({...card, snkPsa10Price: null}, offer, base), /みんトレ停止中/);
  assert.equal(line(card, {...offer, url: 'https://example.test/'}, base), '');
  state.sourceUpdates.toreca = '2026-12-11';
  state.updateStatus = {sources: {toreca: {lastSuccessAt: stamp(base), date: '2026-12-11'}}};
  assert.doesNotMatch(line({snkPsa10Price: 4000}, offer, base), /停止中/);
  const slot = {};
  const details = {querySelector: selector => selector === '[data-magi-psa10-reference]' ? slot : null};
  const originalStatus = context.api.calculationStatus();
  context.api.setHash(createHash('sha256').update(payload).digest('hex'));
  await context.api.renderMagiPsa10Reference(details, {...card, id: 'modern'});
  await context.api.renderMagiPsa10Reference(details, {...card, id: 'modern'});
  assert.equal(requests.length, 1);
  assert.equal(slot.hidden, false);
  assert.match(slot.html, /3,200円/);
  context.api.setHash('0'.repeat(64));
  await context.api.renderMagiPsa10Reference(details, {...card, id: 'modern'});
  assert.equal(slot.hidden, true);
  assert.equal(context.api.calculationStatus(), originalStatus);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-psa10-'));
  try {
    fs.mkdirSync(path.join(root, 'data'));
    fs.mkdirSync(path.join(root, 'work'));
    const historyFile = path.join(root, reference.HISTORY);
    fs.writeFileSync(historyFile, JSON.stringify({days: {'2026-11-11': {}, '2026-11-12': {}}}));
    reference.write(root, {reference: {version: 1, date: '2026-12-11', updatedAt: stamp(base), cards: {modern: offer}},
      comparison: {count: 1, median: 0.8}}, base);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(historyFile)).days), ['2026-11-12', '2026-12-11']);
    const notice = {count: 1, observedAt: stamp(base)};
    assert.deepEqual(reference.digestNotice(root, base), notice);
    const statusFile = path.join(root, 'data/update-status.json');
    fs.writeFileSync(statusFile, JSON.stringify({sources: {toreca: {lastSuccessAt: card.psa10ObservedAt}}}));
    assert.equal(reference.digestNotice(root, base), null);
    assert.deepEqual(reference.digestNotice(root, base + 1), notice);
    const digest = fs.readFileSync('digest.html', 'utf8');
    const notices = vm.runInNewContext(digest.slice(digest.indexOf('  function noticesHtml'), digest.indexOf('  function challengeHtml'))
      + '\nnoticesHtml;', {esc: String, jst: String, backToToc: () => ''});
    assert.equal(notices({baseline: true}), '');
    assert.equal(notices({baseline: true, magiPsa10: notice}).match(/みんトレ停止中/g).length, 1);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

function replay(directory) {
  const catalog = require('../data/pokemon-cards.json');
  const index = catalogIndex(catalog, {psa10: true}), legacy = catalogIndex(catalog);
  const offers = {};
  let original = 0, seen = 0;
  for (const [i, filename] of ['psa10-p1.html', 'psa10-page2.html', 'psa10-page3.html'].entries()) {
    const html = fs.readFileSync(path.join(directory, filename), 'utf8');
    const page = reference.parsePage(html, index, i + 1, 292);
    assert.equal(page.pageCount, 3);
    original += parseListing(html, legacy).filter(row => row.id && !row.ambiguous).length;
    seen += page.rows.length;
    reference.observe(offers, page.rows, stamp(base));
  }
  const matches = Object.values(offers);
  assert.equal(seen, 292);
  assert.equal(original, 238);
  assert(Math.abs(matches.length - original) <= 10);
  assert(matches.every(row => ![1742, 22782].some(id => row.url === productUrl(id))));
  console.log(JSON.stringify({products: seen, original, matched: matches.length, ...reference.compare({cards: offers}, catalog)}));
}

(async () => {
  await checkCollection();
  checkMatching();
  await checkDisplayAndHistory();
  if (process.env.MAGI_PSA10_TRIAL_DIR) replay(process.env.MAGI_PSA10_TRIAL_DIR);
  console.log('magi PSA10 paging, shared stops, print matching, display and retention passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
