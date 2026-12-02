const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { nearMiss } = require('./user_near_miss');
const refresh = require('./user_refresh_targets');
const digest = require('./build_daily_digest');
const queue = require('./priority_price_queue');
const camp = require('./camp_postpass');

const api = { state: { minPsa10: 10000, maxPsa10: 100000, minPrice: 1000, maxPrice: 30000,
  actualPurchaseMin: 1000, actualPurchaseMax: 30000, minExpectedProfitFilter: 5000 },
  searchProfitView: () => ({}), purchasePsa9Ratio: () => ({ ratio: null }) };
const quote = { url: 'https://www.hareruya2.com/products/example', value: 12000,
  purchaseReasons: ['価格確認期限超過', '在庫なし'] };
const card = { id: 'card', psa10: 50000, price: 15000, storePriceAudit: [quote] };
const expired = '購入価格条件・期限超過・再確認待ち';
const listingOver = '現在みんトレ掲載PSA10出品数・上限超過';
const listingMissing = '現在みんトレ掲載PSA10出品数・未取得';
const below = '単体年換算資金効率条件';
const sellMissing = '単体資金効率算出不可・買取出口データ不足・フリマへの自動切替なし';
const target = (reasons, listing = [], overrides = {}) => nearMiss({...card, ...overrides}, api, reasons, listing);
assert.deepEqual(target([expired, below, below], [listingOver]),
  { id: 'card', psa10: 50000, reasons: [below, listingOver], freshness: true });
assert.deepEqual(target([below], ['現在みんトレ掲載PSA10出品数・期限切れ']).reasons, [below]);
assert.deepEqual(target([below]).reasons, [below]);
assert.equal(target([expired]), null);
assert.equal(target([expired, below, '仕入れ余裕率条件'], [listingOver]), null);
assert.equal(target([expired, sellMissing], [listingMissing]), null);
assert.equal(target([expired, 'PSA公式', '取引・掲載件数未取得']), null);
assert.equal(target([expired, '利益条件', '国内PSA9比率']), null);
assert.deepEqual(target([expired, 'PSA公式'], [listingOver], { official: { rate: 0.6 } }).reasons, ['PSA公式', listingOver]);
assert.deepEqual(target([expired, sellMissing], [listingOver]).reasons, [sellMissing, listingOver]);
const mixed = '単体資金効率算出不可・中央値の採用価格に古値・日時不明あり／中央値の価格対立・仕様照合保留／新鮮な独立2店舗の中央値根拠不足';
assert.deepEqual(target([mixed, below]).reasons, ['単体資金効率算出不可・中央値の価格対立・仕様照合保留', below]);
const buyback = '全体平均買取倍率・未取得／古値／比較根拠不足／75日買取倍率・下限未達';
assert.equal(target([expired, buyback], [listingOver]), null, 'the two buyback filters count separately');
for (const overrides of [{ psa10: 9999 }, { psa10: 100001 }, { price: 999 }, { price: 30001 },
  { currentStoreOffer: { value: 30001 } }, { currentStoreOffer: { value: 999 } },
  { storePriceAudit: [] }, { storePriceAudit: [{...quote, sourceBlocked: '403'}] },
  { storePriceAudit: [{...quote, purchaseReasons: ['カード仕様の照合不一致']}] }]) {
  assert.equal(target([expired, below], [], overrides), null);
}
assert(target([expired, below], [], { psa10: 10000, price: 30000, currentStoreOffer: { value: 1000 } }));

const row = (id, psa10, reasons = [below]) => ({ id, psa10, reasons });
const oldIds = Array.from({length: 396}, (_, i) => 'existing-' + i);
const personal = [{id: 'a', refreshIds: oldIds, nearMisses: [row('formal', 999999), row('low', 9000),
  row('cut', 100000, [below, listingOver]), row('b', 20000), row('a', 30000, [below, listingOver])]},
{id: 'b', refreshIds: [oldIds[0]], nearMisses: [row('a', 30000), row(oldIds[1], 999999)]}];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'near-miss-'));
try {
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data/priority-search-profile-audit.json'), JSON.stringify({
    profiles: [{urlOnly: {id: 'official', ids: ['formal']}}]
  }));
  const result = digest.build(root, Date.now(), () => personal);
  assert.equal(result.sourceRequests, 0);
  assert(!JSON.stringify(result).includes('nearMissIds'));
  const saved = JSON.parse(fs.readFileSync(path.join(root, refresh.FILE), 'utf8'));
  assert.equal(new Set(['formal', ...saved.ids]).size, 400);
  assert.deepEqual(saved.ids, [...oldIds, 'a', 'b', 'low']);
  assert.deepEqual(saved.nearMissIds, ['a', 'b', 'low']);
  assert.deepEqual(refresh.read(root).userIds, oldIds);
  const { userProfileRefreshIds } = require('./update_yuyutei_torecacamp');
  assert.deepEqual(userProfileRefreshIds(root), oldIds);
  fs.writeFileSync(path.join(root, refresh.FILE), JSON.stringify({ids: oldIds}));
  assert.deepEqual(refresh.read(root), {userIds: oldIds, nearMissRanks: new Map()});
  const full = refresh.select([{...personal[0], refreshIds: [...oldIds, 'x', 'y', 'z', 'last', 'overflow']}]);
  assert.equal(full.ids.length, 400);
  assert.deepEqual(full.nearMissIds, []);
} finally {
  fs.rmSync(root, {recursive: true, force: true});
}

const now = Date.parse('2026-12-02T12:00:00Z');
const iso = hoursAgo => new Date(now - hoursAgo * 3600000).toISOString();
const ids = ['regular', 'near-low', 'formal', 'owner', 'near-high', 'fresh', 'waiting'];
const nearMissRanks = new Map([['near-high', 0], ['near-low', 1], ['fresh', 2], ['waiting', 3]]);
const cardrushUrl = id => 'https://www.cardrush-pokemon.jp/product/' + id;
const input = { sourceId: 'cardrush', cards: ids.map(id => ({id, cardrushUrl: cardrushUrl(id)})),
  catalog: ids.map((cardId, i) => ({cardId, detailUrl: cardrushUrl(cardId), observedAt: iso(cardId === 'fresh' ? 12 : 65 - i)})),
  candidateRows: {formal: {formalCandidate: true}, owner: {userProfileCandidate: true}},
  manualWait: {waiting: {url: cardrushUrl('waiting')}}, now };
const before = queue.plan(input), after = queue.plan({...input, nearMissRanks});
const queued = result => result.queue.map(r => r.card.id);
assert.deepEqual(after.records, before.records, 'cadence, due dates and retry holds are identical');
assert.deepEqual(queued(after).sort(), queued(before).sort(), 'same eligible requests');
assert.deepEqual(queued(after), ['formal', 'owner', 'near-high', 'near-low', 'regular']);

const product = id => 'https://torecacamp-pokemon.com/products/' + id;
const catalog = ids.map((cardId, i) => ({cardId, detailUrl: product(cardId), sourceSitemap: 1,
  observedAt: iso(cardId === 'fresh' ? 12 : 65 - i)}));
const normal = [1, 2, 3, 4].map(i => ({url: product('normal-' + i)}));
const retry = {[product('waiting')]: {nextRetryAt: iso(-1)}};
const detail = (requested, options, entries = normal) => camp.prioritize(entries, 0, catalog, requested, 10, retry, now, 0, ['formal'], [], options);
const options = {nearMissRanks, userIds: ['owner']};
const selected = list => list.filter(r => r.priorityRefresh).map(r => r.url);
const baseline = detail(['formal', 'owner']);
const changed = detail(['formal', 'owner'], options);
assert.deepEqual(selected(changed), ['formal', 'owner', 'near-high', 'near-low', 'regular'].map(product));
assert.deepEqual(selected(changed).sort(), selected(baseline).sort());
assert.deepEqual(changed.filter(r => !r.priorityRefresh).map(r => r.url), normal.map(r => r.url));
const overlapping = [...normal, {url: product('normal-5')}, {url: product('near-low')}, {url: product('normal-6')}];
assert.deepEqual(detail(['formal', 'owner'], options, overlapping).map(r => r.url).sort(),
  detail(['formal', 'owner'], {}, overlapping).map(r => r.url).sort(), 'same URLs after merging and deduplicating sitemap entries');
assert.equal(camp.due(catalog.find(r => r.cardId === 'fresh'), false, now), false);
const requested = ['formal', 'owner', 'regular', 'near-low', 'near-high'];
const unreached = opts => camp.unreachedTargets(catalog, requested, retry, now, 0, ['formal'], [], {}, {}, opts).map(r => r.cardId);
assert.deepEqual(unreached(options), ['regular', 'formal', 'owner', 'near-high', 'near-low']);
assert.deepEqual(unreached(options).sort(), unreached().sort(), 'same exact URLs in the detail fallback');
console.log('PASS near-miss range, reasons, rank, cap, digest and existing store request budgets');
