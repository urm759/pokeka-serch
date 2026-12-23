'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {candidateMedian} = require('../exploration-metrics');
const {storeSheetSingleSource} = require('./digest_user_profiles');
const sheet = require('./build_store_sheet');

const now = Date.parse('2026-12-21T02:00:00Z');
const observedAt = '2026-12-19T02:00:00Z';
const quote = {source: '晴れる屋2', url: 'https://hareruya2.com/products/example', value: 10800,
  updatedAt: observedAt, kind: '販売価格', available: false, inventoryKnown: true};
const card = (id, quotes, stress = 9000) => ({id, name: `ニンフィアVMAX [${id}]`,
  priceAggregation: {comparison: {included: [], excluded: quotes}}, lines: {store: 7500, online: 7000, stress},
  purchaseDecision: {operationalMaxPrice: 7500}});
const api = {state: {psa9RatioMin: 0}, candidateMedianEvidence: candidateMedian,
  threeLineLimits: c => c.lines, storeNearCapPct: 20,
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
  assert.match(near, /<span class="chip check(?: plain)?" data-card-warning="singleSource">値段の手がかりは1店だけ ・ 晴れる屋2 ¥10,800（12-19 11:00・売り切れ）<\/span>/);
  assert.match(near, /ギリギリライン <strong>¥9,000<\/strong>/);
  const singleSourceRow = near.match(/<li id="sheet-pk-1".*?<\/li>/)[0].split('<details')[0];
  assert.match(singleSourceRow, /class="check-toggle" data-check-id="pk-1"/);
  assert.doesNotMatch(singleSourceRow, /今の最安|ギリギリライン超え|で買うと/);
  assert.match(singleSourceRow, /title="ギリギリラインで買ったとき.*期待利益 <b>¥5,500<\/b>（<b>32\.0%<\/b>）/);
  // The PSA9 loss at the store line uses the same red chip as candidates (50% of the buy or more).
  assert.match(near, /<span class="chip warn" data-card-warning="psa9Loss"[^>]*>⚠ PSA9の損が大きい<\/span>/);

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
