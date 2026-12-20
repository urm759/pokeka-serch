const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {main, SHOPS, updatePausedHistory} = require('./update_shop_buybacks');
const {canAttempt} = require('./buyback_hold_review');
const {buybackListingWithdrawn} = require('../market-analysis');
const postingCoverage = require('./build_buyback_posting_coverage');
const retirements = require('./apply_buyback_retirements');
const policy = require('./buyback-source-permissions.json');

const root = path.dirname(__dirname);
const rocket = 'bluerocket';
const bank = 'torecabank';
const today = '2026-11-30';
const stop = policy.sources[rocket].acquisitionPausedFrom;
const now = Date.parse('2026-11-30T03:36:37+09:00');
const paused = new Map([[rocket, stop]]);
const dayMs = 86400000;

function fixture() {
  const dates = Array.from({length:31}, (_, i) => new Date(Date.parse('2026-10-31') + i * dayMs).toISOString().slice(0, 10));
  const priceByDay = {'2026-10-31':900, '2026-11-01':100, '2026-11-21':300, '2026-11-22':9000};
  const series = dates.map(date => priceByDay[date] ?? null);
  const success = '2026-11-21T00:55:00Z';
  const attempt = '2026-11-25T00:55:00Z';
  const rocketMeta = {name:'Blue Rocket', lastSuccess:success, lastAttempt:attempt, fullListingConfirmedAt:success,
    coverageComplete:true, refreshed:true, reviewStatus:'count-drop-review', observed7:7, observed30:30,
    countDropReview:{startedAt:'2026-11-22T00:55:00Z', lastGoodCount:340, resolvedAt:null,
      latest:{at:attempt, status:'count-drop-review', count:1, httpStatuses:[200]}}};
  const rocketRow = {price:300, priceDate:'2026-11-21', listingActive:true, matchConfidence:'high', fulfilment:'mail',
    c7:4, c30:9, c90:9, avg7:150, avg30:500, avg90:450, observed7:7, observed30:30, observed90:31};
  const peer = {c7:2, avg7:700, observed7:5, c30:14, avg30:600, fulfilment:'mail'};
  const history = {dates, shops:{[rocket]:{shared:[...series], only:[...series], held:[...series]}},
    observedByShop:{[rocket]:dates.filter(date => date < stop)},
    confirmedCompleteByShop:{[rocket]:['2026-11-21']}, identityIncompleteByShop:{[rocket]:[]}};
  const summary = {updatedAt:today, dates, shops:{[rocket]:rocketMeta}, cards:{
    shared:{total7:4, total90:9, avg7:150, avg90:450, shops:{[rocket]:{...rocketRow}, [bank]:{...peer}}},
    only:{shops:{[rocket]:{...rocketRow}}},
    held:{shops:{[rocket]:{...rocketRow, price:null, identityHeld:true, numberHeldThrough:'2026-11-21'}}},
    other:{demand:'買取掲載数：普通', shops:{[bank]:{...peer}}},
  }};
  return {history, summary};
}

test('the calendar window uses saved observations and subtracts only missing slots after the pause', () => {
  const {history, summary} = fixture();
  const before = structuredClone({history, summary});
  updatePausedHistory(summary, history, paused, today);
  const {shared, only, held, other} = summary.cards;
  const row = shared.shops[rocket];
  assert.deepEqual([row.c30, row.avg30, row.observed30], [2, 200, 21]);
  assert.deepEqual([shared.total30, shared.avg30, shared.shop30, shared.demand], [16, 400, 2, '買取掲載数：普通']);
  assert.deepEqual([only.total30, only.shop30, only.avg30], [2, 1, 200]);
  assert.deepEqual([held.total30, held.shop30, held.avg30], [0, 0, null]);
  assert.deepEqual([row.c7, row.avg7, row.observed7], [null, null, 0]);
  assert.deepEqual([row.c90, row.avg90, row.observed90, shared.total90, shared.avg90], [9, 450, 31, 9, 450]);
  assert.deepEqual([shared.total7, shared.shop7, shared.avg7], [2, 1, 700]);
  assert.deepEqual([only.total7, only.shop7, only.avg7, summary.shops[rocket].observed7], [null, null, null, 0]);
  assert.deepEqual([shared.shops[bank].c7, shared.shops[bank].avg7, shared.shops[bank].observed7], [2, 700, 5]);
  assert.deepEqual([shared.shops[bank].c30, shared.shops[bank].avg30, shared.shops[bank].peerAvg30], [14, 600, 200]);
  assert.deepEqual(other, before.summary.cards.other);
  assert.deepEqual(history, before.history);

  updatePausedHistory(summary, history, paused, '2026-12-21');
  assert.deepEqual([only.total30, only.shop30, only.avg30, only.demand], [0, 0, null, '買取掲載数：蓄積中']);
  assert.equal(only.shops[rocket].observed30, 0);
  assert.equal(summary.shops[rocket].observed30, 0);
  assert.deepEqual(history, before.history);
});

test('seven calendar days include the boundary and distinguish an observed zero from missing data', () => {
  const {history, summary} = fixture();
  const observed = history.observedByShop[rocket];
  observed.splice(observed.indexOf('2026-11-20'), 1);
  updatePausedHistory(summary, history, paused, '2026-11-27');
  const {shared, only, held} = summary.cards;
  const numbers = row => [row.c7, row.avg7, row.observed7];
  assert.deepEqual(numbers(only.shops[rocket]), [1, 300, 1]);
  assert.deepEqual(numbers(held.shops[rocket]), [0, null, 1]);
  assert.deepEqual([shared.total7, shared.shop7, shared.avg7], [3, 2, 500]);
  assert.deepEqual([held.total7, held.shop7, held.avg7], [0, 0, null]);
  assert.equal(summary.shops[rocket].observed7, 1);

  updatePausedHistory(summary, history, paused, '2026-11-28');
  assert.deepEqual(numbers(only.shops[rocket]), [null, null, 0]);
  assert.equal(summary.shops[rocket].observed7, 0);
});

test('a sparse history keeps the slots for each real observation in the window', () => {
  const {history, summary} = fixture();
  history.dates = history.dates.slice(1, 8);
  history.observedByShop[rocket] = history.dates;
  history.shops[rocket].only = history.shops[rocket].only.slice(1, 8);
  updatePausedHistory(summary, history, paused, today);
  const card = summary.cards.only;
  assert.deepEqual([card.total30, card.shops[rocket].observed30, card.demand], [1, 7, '買取掲載数：少ない']);
});

test('collector skips the paused adapter, advances a no-result window and still observes another store', async (t) => {
  const {history, summary} = fixture();
  const files = new Map();
  const fileKey = file => path.relative(root, file).replaceAll('\\', '/');
  const save = (file, value) => files.set(file, JSON.stringify(value));
  const saved = file => JSON.parse(files.get(file));
  const readFile = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => files.get(fileKey(file)) ?? readFile(file, ...args));
  t.mock.method(fs, 'writeFileSync', (file, value) => files.set(fileKey(file), value));
  t.mock.method(fs, 'renameSync', (from, to) => {
    files.set(fileKey(to), files.get(fileKey(from)));
    files.delete(fileKey(from));
  });
  t.mock.method(fs, 'mkdirSync', () => {});
  t.mock.timers.enable({apis:['Date'], now});
  const sourceOnly = process.env.SHOP_BUYBACK_SOURCE_ONLY;
  t.after(() => {
    if (sourceOnly === undefined) delete process.env.SHOP_BUYBACK_SOURCE_ONLY;
    else process.env.SHOP_BUYBACK_SOURCE_ONLY = sourceOnly;
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected HTTP request'));
  const rocketFetch = t.mock.method(SHOPS.find(shop => shop.id === rocket), 'fetchItems', () => assert.fail('paused adapter requested'));
  const bankItem = {shopItemId:'bank-1', verifiedCardId:'other', name:'Fixture', active:true, price:600};
  const bankFetch = t.mock.method(SHOPS.find(shop => shop.id === bank), 'fetchItems', async () => ({items:[bankItem], pages:1, fullListing:true}));
  const sources = structuredClone(policy.sources);
  for (const {id} of SHOPS) if (![rocket, bank].includes(id)) sources[id] = {status:'pending'};
  const policyFile = 'work/buyback-source-permissions.json';
  const summaryFile = 'data/shop-buyback-summary.json';
  const historyFile = 'work/shop_buyback_history.json';
  const catalogFile = 'work/shop_buyback_catalog.json';
  save(policyFile, {sources});
  summary.shops[bank] = {slotGoodCounts:{A:{count:1, at:'2026-11-29'}}};
  save(summaryFile, summary);
  save(historyFile, history);
  save(catalogFile, {shops:{[rocket]:[{shopItemId:'rocket-1', cardId:'shared', price:300}]}});
  save('data/pokemon-cards.json', ['shared', 'only', 'held', 'other'].map(id => ({id, name:id})));
  const observations = {shared:{'2026-11-21':{price:300}}};
  save('work/buyback-price-observations.json', {shops:{[rocket]:observations}});

  assert(canAttempt(summary.shops[rocket], now), 'fixture would be due without the pause');
  assert(buybackListingWithdrawn(summary.shops[rocket]));
  process.env.SHOP_BUYBACK_SOURCE_ONLY = rocket;
  assert.equal((await main()).acquiredCount, 0);
  const noResult = saved(summaryFile);
  assert.equal(noResult.cards.shared.shops[rocket].c30, 2);
  assert.equal(noResult.cards.shared.shops[rocket].c7, null);
  assert.equal(noResult.cards.shared.total7, 2);
  assert.deepEqual(noResult.cards.other, summary.cards.other);
  const archived = saved(historyFile).pausedShopSnapshots[rocket];
  assert.deepEqual(archived.prices, history.shops[rocket]);
  assert.deepEqual(archived.observations, observations);
  assert.deepEqual(saved(historyFile).observedByShop, history.observedByShop);
  assert.deepEqual(retirements.apply(root), {retired:['otachu-akiba5-mail','kaitori-toban-mail'],changed:false});
  assert.deepEqual(saved(summaryFile), noResult);

  delete process.env.SHOP_BUYBACK_SOURCE_ONLY;
  assert.deepEqual((await main()).acquiredStores, [bank]);
  const refreshed = saved(summaryFile);
  const refreshedHistory = saved(historyFile);
  assert.equal(refreshed.cards.shared.shops[rocket].c7, null);
  assert.equal(refreshed.cards.only.total7, null);
  assert.equal(refreshed.cards.other.shops[bank].price, 600);
  assert.deepEqual(refreshedHistory.observedByShop[bank], [today]);
  assert.deepEqual(refreshedHistory.observedByShop[rocket], history.observedByShop[rocket]);
  const coverage = postingCoverage.aggregate(refreshedHistory, refreshed, new Date(now));
  assert.deepEqual(coverage.shops[rocket].completeDays, ['2026-11-21']);
  assert.deepEqual(coverage.cards.shared[rocket].listedDays, ['2026-11-21']);
  assert.deepEqual(coverage.shops[bank].completeDays, [today]);
  const meta = refreshed.shops[rocket];
  assert.equal(meta.acquisitionPausedFrom, stop);
  assert.equal(meta.lastSuccess, summary.shops[rocket].lastSuccess);
  assert.equal(meta.lastAttempt, summary.shops[rocket].lastAttempt);
  assert.deepEqual(meta.countDropReview, summary.shops[rocket].countDropReview);
  assert(buybackListingWithdrawn(meta));
  assert.deepEqual(saved(catalogFile).shops[rocket], [{shopItemId:'rocket-1', cardId:'shared', price:300}]);

  process.env.SHOP_BUYBACK_SOURCE_ONLY = rocket;
  t.mock.timers.setTime(Date.parse('2026-12-02T05:36:37+09:00'));
  assert.equal((await main({rebuildSaved:true})).acquiredCount, 0);
  const rebuilt = saved(summaryFile);
  assert.deepEqual([rebuilt.cards.shared.shops[rocket].c30, rebuilt.cards.shared.shops[rocket].avg30], [1, 300]);
  assert.equal(rebuilt.cards.shared.shops[rocket].c7, null);
  assert.deepEqual(rebuilt.cards.other, refreshed.cards.other);
  assert.deepEqual(saved(historyFile), refreshedHistory);

  delete process.env.SHOP_BUYBACK_SOURCE_ONLY;
  Object.assign(rebuilt.cards.shared.shops[rocket], summary.cards.shared.shops[rocket]);
  save(summaryFile, rebuilt);
  await main({rebuildSaved:true});
  const replayed = saved(summaryFile);
  assert.equal(replayed.cards.other.shops[bank].c7, 1);
  assert.deepEqual([replayed.cards.shared.shops[rocket].c7, replayed.cards.shared.shops[rocket].observed7], [null, 0]);
  assert.deepEqual(saved(historyFile).observedByShop, refreshedHistory.observedByShop);
  assert.equal(rocketFetch.mock.callCount(), 0);
  assert.equal(bankFetch.mock.callCount(), 1);
});

test('the browser reports unobserved days and applies an explicit maximum only to known counts', () => {
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const display = vm.createContext({fmt:new Intl.NumberFormat('ja-JP'), state:{buybackShops:{}}, escapeHtml:String});
  vm.runInContext(app.slice(app.indexOf('function buybackSevenDayLabel('), app.indexOf('function presetQualifications(')), display);
  assert.match(display.buybackContinuityHtml({buyback:{shops:{[rocket]:{c7:null}}}}), /7日 未観測／30日/);
  assert.match(display.buybackContinuityHtml({buyback:{shops:{[rocket]:{c7:0}}}}), /7日 0掲載日／30日/);

  const {load} = require('./audit_search_profit_consistency');
  const api = load(app, new Date(now).toISOString(), {url:'https://example.test/?preset=specified&bb7Max=0&buybackStores=all'});
  const id = 'pk-43794';
  const raw = api.state.cards.find(card => card.id === id);
  api.state.shopBuybacks[id] = {shops:{[rocket]:{c7:null, observed7:0}}};
  const [unknown] = api.prepareCalculatedCards([raw]);
  assert.equal(unknown.buyback7, null);
  assert(api.cardSearchExclusions(unknown).includes('取引・掲載件数未取得'));
  api.state.shopBuybacks[id].shops[bank] = {c7:0, observed7:1};
  const [observed] = api.prepareCalculatedCards([raw]);
  assert.equal(observed.buyback7, 0);
  assert(!api.cardSearchExclusions(observed).includes('取引・掲載件数未取得'));

  api.state.buybackStoreMode = 'selected';
  api.state.selectedBuybackStores = [rocket];
  const [selected] = api.prepareCalculatedCards([raw]);
  assert.equal(selected.buyback7, null);
  assert(api.cardSearchExclusions(selected).includes('取引・掲載件数未取得'));
});
