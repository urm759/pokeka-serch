'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {candidateMedian} = require('../exploration-metrics');
const {storeSheetSingleSource, storeSheetStoreOnly} = require('./digest_user_profiles');
const sheet = require('./build_store_sheet');

const now = Date.parse('2026-12-21T02:00:00Z');
const observedAt = '2026-12-19T02:00:00Z';
const quote = {source: '晴れる屋2', url: 'https://hareruya2.com/products/example', value: 10800,
  updatedAt: observedAt, kind: '販売価格', available: false, inventoryKnown: true};
const card = (id, quotes, stress = 9000) => ({id, name: `ニンフィアVMAX [${id}]`,
  priceAggregation: {comparison: {included: [], excluded: quotes}}, lines: {store: 7500, online: 7000, stress},
  purchaseDecision: {operationalMaxPrice: 7500}});
const api = {state: {psa9RatioMin: 0}, candidateMedianEvidence: candidateMedian,
  threeLineLimits: c => c.lines, storeNearCapPct: 20, cardEfficiency: () => ({purchasePrice: 11000}),
  psa9LossReference: (c, buy) => ({line: 'PSA9 なら 約−5,400円（買値の60.0%・国内集計値）', buy})};
const atPrice = () => ({reasons: [], regularReasons: [], search: {profit: 5500, roi: 32}});
const purchaseReasons = ['新鮮な独立2店舗の中央値根拠不足'];
const entry = (c, reasons = purchaseReasons, listingReasons = []) => storeSheetSingleSource(api, c, reasons, listingReasons, atPrice, now);
const one = entry({...card('232/184', [quote]), id:'pk-1'});
assert.deepEqual(one.singleSource, {source: quote.source, price: 10800, observedAt, soldOut: true,
  psa9Loss: 'PSA9 なら 約−5,400円（買値の60.0%・国内集計値）'});
assert.equal(one.limits.stress, 9000);
assert.equal(entry(card('over', [{...quote, value: 10801}])), null);
assert.equal(entry(card('zero-line', [quote], 0)), null);
assert.equal(entry(card('none', [])), null);
assert.equal(entry(card('old', [{...quote, updatedAt: '2026-12-19T01:59:59Z'}])), null);
assert.equal(entry(card('two', [quote, {...quote, source: 'カードラッシュ', url: 'https://cardrush-pokemon.jp/product/1'}])), null);
assert.equal(entry(card('in-stock', [{...quote, available: true}])).singleSource.soldOut, false);
for (const reason of ['買取出口不足', 'プリセット条件', '見送り非表示', '価格帯・相場比']) {
  assert.equal(entry(card(reason, [quote]), [...purchaseReasons, reason]), null, reason);
}
assert.equal(entry(card('listing', [quote]), purchaseReasons, ['みんトレ掲載PSA10出品数']), null);

// Owner 12-23: a card that fails only on its online price, up to 20% over the line, is listed as "店で安ければ".
const offered = (value, extra = {}) => ({...card('208', [], 10000), id: 'shop', currentStoreOffer: {value, available: true, source: 'カードラッシュ', ...extra}});
const shopEntry = (c, reasons = ['下落に弱い（耐えられる下落 20.0% ＜ 基準 28.2%）', '利益条件'], listing = []) => storeSheetStoreOnly(api, c, reasons, listing, atPrice);
const shop = shopEntry(offered(11400));
assert.deepEqual(shop.storeOnly, {price: 11400, source: 'カードラッシュ', offPct: 13, psa9Loss: 'PSA9 なら 約−5,400円（買値の60.0%・国内集計値）'});
assert.equal(shop.limits.stress, 10000, 'the buy line is the same checked line as every other row');
assert.ok(shopEntry(offered(12000)), 'exactly 20% over the line is still listed');
assert.equal(shopEntry(offered(12001)), null, 'more than 20% over the line is not');
assert.equal(shopEntry(offered(9800)).storeOnly.offPct, 0, 'judged at a higher reference price, but the cheapest shop is already under the line');
assert.deepEqual({...shopEntry(offered(9000, {available: false})).storeOnly, psa9Loss: null},
  {price: 11000, source: null, soldOut: true, offPct: 10, psa9Loss: null}, 'sold out online: the price the search judged it at');
const under = {...api, state: {psa9RatioMin: 60}, purchasePsa9Ratio: () => ({psa9Price: 16500})};
assert.equal(storeSheetStoreOnly(under, offered(9800), ['利益条件'], [], atPrice), null, 'an offer under the minimum buy is not a target');
assert.equal(shopEntry({...offered(11400), lines: {stress: 0}}), null, 'no line, no row');
assert.equal(shopEntry(offered(11400), []), null, 'a candidate is not repeated');
// Owner 12-24: the median price passes the search, and only the shop's own price is a little over the line.
const failsOver = buy => ({...atPrice(buy), regularReasons: buy > 10000 ? ['購入判定の期待利益未達'] : []});
assert.equal(storeSheetStoreOnly(api, offered(10100), [], [], failsOver).storeOnly.offPct, 1, 'one percent over the line stays on the sheet');
assert.equal(storeSheetStoreOnly(api, offered(12001), [], [], failsOver), null);
for (const reason of ['見送り非表示', '75日買取倍率・下限未達', '購入価格条件・期限超過・再確認待ち', 'プリセット条件'])
  assert.equal(shopEntry(offered(11400), ['利益条件', reason]), null, reason + ' is not a matter of price');
assert.equal(shopEntry(offered(11400), ['利益条件'], ['みんトレ掲載PSA10出品数']), null);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'store-sheet-single-source-'));
try {
  const url = 'https://example.invalid/?psaPlan=value';
  const regular = {id: 'regular', name: '通常の候補', cap: 7500, buy: 7000};
  const profile = {id: 'user-value', url, candidates: [regular]};
  const digest = {date: '2026-12-21', profiles: [profile]};
  const owner = {id: profile.id, plan: {purchaseMin: 0},
    rows: [{...regular, qualified: true}], storeSheetLimits: {regular: one.limits}};
  const owners = new Map([['value', owner]]);
  const baseline = sheet.build(root, digest, owners);
  owner.storeSheetSingleSources = [one, {...one, id: regular.id}];
  const updated = sheet.build(root, digest, owners, baseline, '2026-12-20');
  assert.equal(updated.count, baseline.count + 1);
  assert.deepEqual(updated.rows.find(row => row.id === regular.id), baseline.rows[0]);
  assert.deepEqual(profile.candidates, [regular]);
  const added = updated.rows.find(row => row.id === one.id);
  assert.deepEqual(added.singleSource, one.singleSource);
  assert.equal(added.singleSourceAdded, true);
  assert.equal(added.limits.stress, 9000);
  assert.equal(added.buy, null);
  assert.equal(added.cap, null);
  assert.equal(added.reach, true);
  assert.deepEqual(sheet.build(root, digest, owners, updated, digest.date), updated, 'same-day builds retain the new mark');
  const nextDay = sheet.build(root, {...digest, date: '2026-12-22'}, owners, updated, digest.date);
  assert.equal(nextDay.rows.find(row => row.id === one.id).singleSourceAdded, undefined);

  // Owner 12-23: a candidate whose buy line fell under the plan's minimum buy leaves the sheet; the headline says why.
  assert.equal(baseline.missing, undefined, 'nothing is reported while every candidate has its row');
  const dropped = {id: 'dropped', name: 'マリィの練習 [S-P 140](プロモーションカード)', buy: 7700, cap: null};
  const lacking = lines => sheet.build(root, {...digest, profiles: [{...profile, candidates: [regular, dropped]}]},
    new Map([['value', {...owner, rows: [...owner.rows, {...dropped, qualified: true}], storeSheetSingleSources: [],
      storeSheetLimits: {regular: one.limits, ...(lines && {dropped: {store: null, online: null, stress: null, cap: null, ...lines}})}}]]));
  const below = lacking({uncheckedStress: 5500, minimumBuy: 5934});
  assert.deepEqual(below.rows.map(row => row.id), ['regular']);
  assert.deepEqual(below.missing, [{id: 'dropped', name: dropped.name, profile: 'user-value', line: 5500, minimumBuy: 5934, reason: 'below-minimum'}]);
  assert.equal(lacking({uncheckedStress: 0, minimumBuy: 5934}).missing[0].reason, 'no-line');
  assert.equal(lacking({uncheckedStress: 8000, minimumBuy: 5934}).missing[0].reason, 'conditions');
  assert.equal(lacking(null).missing[0].reason, 'unchecked');
  assert.equal(lacking({stress: 7000, minimumBuy: 5934}).missing, undefined, 'a card on the sheet is not reported');

  const html = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8');
  const js = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).at(-1)[1];
  const renderSheet = vm.runInNewContext(js.slice(0, js.indexOf('  prepareOffline().then')) +
    'return storeSheetHtml;})()', {URL});
  const rendered = renderSheet(updated, [profile]);
  const renderHeadline = vm.runInNewContext(js.slice(0, js.indexOf('  prepareOffline().then')) + 'return headlineHtml;})()', {URL});
  const named = {...profile, name: 'マイ条件・バリュー', count: 2};
  const headline = storeSheet => renderHeadline({...digest, storeSheet}, [named], new Map(), new Map());
  assert.match(headline(below), /候補だが早見表に無い<\/b> <a [^>]*card=dropped[^>]*>マリィの練習 140<\/a> <small>バリュー<\/small>（ギリギリライン ¥5,500 が買値の下限 ¥5,934 より低い）<\/div><\/li>/);
  assert.doesNotMatch(headline(baseline), /早見表に無い/);
  // Owner 12-23: with many cards every name stays in view and only the reasons are folded.
  const many = n => headline({...below, missing: Array.from({length: n}, (_, i) => ({...below.missing[0], id: 'm' + i, name: 'カード' + i}))});
  const [front, folded] = many(5).match(/<div class="change-line info"><b>候補だが早見表に無い 5枚<\/b>(.*?)<\/div>/)[1].split('<details class="change-more"><summary>理由を見る</summary>');
  for (let i = 0; i < 5; i++) {
    assert.match(front, new RegExp('card=m' + i + '[^>]*>カード' + i + '</a>'));
    assert.match(folded, new RegExp('<span class="change-row">カード' + i + ' <small>バリュー</small>（ギリギリライン'));
  }
  assert.doesNotMatch(front, /買値の下限/);
  assert.doesNotMatch(many(3), /change-more/);
  const near = rendered.match(/<ul id="storeSheetList">([\s\S]*?)<\/ul>/)[1];
  assert.match(near, /data-name="[^"]*232\/184[^"]*バリュー" data-gained/);
  assert.match(near, /<span class="chip check(?: plain)?" data-card-warning="singleSource">値段の手がかりは1店だけ<\/span>/);
  assert.match(near, /ギリギリライン <strong>¥9,000<\/strong>/);
  const singleSourceRow = near.match(/<li id="sheet-pk-1".*?<\/li>/)[0].split('<details')[0];
  assert.match(singleSourceRow, /class="check-toggle" data-check-id="pk-1"/);
  assert.doesNotMatch(singleSourceRow, /今の最安|ライン超え|で買うと/);
  assert.match(singleSourceRow, /title="ギリギリラインで買ったとき.*期待利益 <b>¥5,500<\/b><\/span>/);
  assert.doesNotMatch(singleSourceRow, /期待利益率|手がかりの店/);
  assert.match(near.match(/<li id="sheet-pk-1".*?<\/li>/)[0].split('<details')[1], /期待利益率 32\.0%.*手がかりの店 晴れる屋2 ¥10,800（12-19 11:00・売り切れ）/);
  // The PSA9 loss at the store line uses the same red chip as candidates (50% of the buy or more).
  assert.match(near, /<span class="chip warn" data-card-warning="psa9Loss"[^>]*>⚠ PSA9の損が大きい<\/span>/);

  const near15 = {...shop, id: 'near15', storeOnly: {...shop.storeOnly, offPct: 15}}, near3 = {...shop, id: 'near3', storeOnly: {...shop.storeOnly, offPct: 3}};
  const shopOwners = new Map([['value', {...owner, storeSheetSingleSources: [], storeSheetStoreOnlys: [near15, near3, {...near3, id: regular.id}]}]]);
  const withShop = sheet.build(root, digest, shopOwners);
  assert.deepEqual(withShop.rows.map(row => row.id), ['regular', 'near3', 'near15'], 'after the cards that can be bought now, smallest discount first');
  assert.deepEqual(withShop.rows[0], baseline.rows[0], 'a candidate row is not changed');
  const used = (item, stressAnnual) => ({...item, limits: {...item.limits, stressAnnual}});
  assert.deepEqual(sheet.build(root, digest, new Map([['value', {...owner, storeSheetSingleSources: [], storeSheetStoreOnlys: [used(near3, 90), used(near15, 120)]}]])).rows.map(row => row.id),
    ['regular', 'near15', 'near3'], 'the best capital efficiency first, still after the cards that can be bought now');
  assert.equal(withShop.missing, undefined);
  assert.equal(withShop.rows[1].storeOnly.offPct, 3); assert.equal(withShop.rows[1].buy, null); assert.equal(withShop.rows[1].reach, true);
  const shopPage = renderSheet(withShop, [profile]);
  assert.match(shopPage, /店頭用の上限早見表（1枚＋店で安ければ 2枚）/);
  assert.match(shopPage, /<button id="storeSheetShop" type="button" aria-pressed="false">店で安ければ買えるものだけ<\/button>/);
  const shopRow = shopPage.match(/<li id="sheet-near3".*?<\/li>/)[0];
  assert.match(shopRow, /^[^>]* data-store-only>/);
  assert.match(shopRow, /バリュー<\/span><span class="chip store-only need-off"[^>]*>店で安ければ・あと3%引き<\/span>/);
  assert.match(shopRow, /ギリギリライン <strong>¥10,000<\/strong>/);
  assert.match(shopRow, /sheet-over-line">今の最安 ¥11,400 カードラッシュ（ライン超え）/);
  assert.match(shopRow, /data-card-warning="psa9Loss"/, 'loss risks stay in view');
  const soldOut = {...withShop, rows: withShop.rows.map(row => row.id !== 'near3' ? row : {...row,
    plans: row.plans.map(p => ({...p, storeOnly: {price: 9500, source: null, soldOut: true, offPct: 0}}))})};
  const inShop = {...withShop, rows: withShop.rows.map(row => !row.storeOnly ? row : {...row,
    plans: row.plans.map(p => ({...p, storeOnly: {price: 9500, source: 'カードラッシュ', offPct: 0}}))})};
  assert.match(renderSheet(inShop, [profile]), /<span class="chip store-only within"[^>]*>✓ 最安の店なら届く<\/span>/);
  assert.doesNotMatch(renderSheet(soldOut, [profile]), /store-only within/, 'a sold-out price is not within reach');
  assert.match(renderSheet(soldOut, [profile]), /<span class="chip store-only"[^>]*>店で安ければ・参考の値段なら届く<\/span>.*?通販は売り切れ・参考 ¥9,500<\/div>/);
  assert.doesNotMatch(renderSheet(baseline, [profile]), /storeSheetShop|data-store-only|店で安ければ \d/);

  const priority = {id: 'user-priority', url: 'https://example.invalid/?psaPlan=priority', candidates: []};
  owners.set('priority', {id: priority.id, storeSheetSingleSources: [{...one, id: regular.id}]});
  const mixed = sheet.build(root, {...digest, profiles: [profile, priority]}, owners).rows.find(row => row.id === regular.id);
  assert.equal(mixed.plans.length, 2);
  assert.deepEqual(mixed.plans[0], baseline.rows[0].plans[0]);
  assert.deepEqual(mixed.limits, baseline.rows[0].limits);
  assert.equal(mixed.plans[1].plan, 'priority');
  assert.deepEqual(mixed.plans[1].singleSource, one.singleSource);
} finally {
  fs.rmdirSync(root);
}
console.log('store sheet single-source tests passed');
