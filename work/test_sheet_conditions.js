'use strict';
// Owner 12-22: the sheet's explanation lists the conditions that select it, read from the profile URLs,
// and marks with different meanings never share a colour on a card.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
const script = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
const elements = {meta: {}, list: {}};
const api = vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) +
  'return {render:renderDigest, table:sheetConditionsHtml, tones:CARD_WARNING_TONES};})()', {
  URL, document: {getElementById: id => elements[id]}, fetch: () => assert.fail('The fixture must render offline'),
});

const url = query => 'https://example.invalid/?' + query;
const fixture = [
  {id:'user-priority', name:'マイ条件・プライオリティ', url:url('psaPlan=priority&expProfit=4000&filterExpProfit=5000&expRoi=20&filterExpRoi=20&effMin=35&annual=40' +
    '&purchaseMin=20000&purchaseMax=99999&psaMin=0&psaMax=999999&listingCurrentMax=50&bbRatio75Min=0.85&storeDemand=normal-up&psa9RatioMin=60&psa9RatioMax=120&headroomMin=-25&dropGuard=a')},
  {id:'user-value', name:'マイ条件・バリュー', url:url('psaPlan=value&expProfit=6000&filterExpRoi=25&effMin=50&annual=40&purchaseMin=0&purchaseMax=30000&psaMin=10000&psaMax=100000&dropGuard=b')},
  {id:'strict', name:'正式', url:url('psaPlan=value&effMin=99')},
];
const rows = Object.fromEntries([...api.table(fixture).matchAll(/<tr><th scope="row">([^<]+)<\/th>(.*?)<\/tr>/g)]
  .map(([, label, cells]) => [label, [...cells.matchAll(/<td>([^<]*)<\/td>/g)].map(m => m[1])]));
assert.deepEqual(rows, {
  '期待利益':['5,000円以上','6,000円以上'], // the stricter of the two settings
  '期待利益率':['20%以上','25%以上'],
  '期待資金効率（年換算）':['35%以上','50%以上'],
  '購入判定での資金効率（年換算）':['40%以上','40%以上'],
  '仕入れ値':['20,000〜99,999円','30,000円まで'],
  'PSA10の相場':['なし','10,000〜100,000円'],
  'PSA10の出品数':['50件まで','なし'],
  '75日平均の買取倍率':['0.85倍以上','なし'],
  '店の需要':['ふつう以上','なし'],
  '仕入れ値÷PSA9の値段':['60〜120%','なし'],
  '仕入れ余裕率（上限÷仕入れ値−1）':['−25%以上','なし'],
  '下落に弱いカードを外す':['ふつう','厳しめ'],
});
assert.equal(api.table(fixture.slice(2)), '', 'only the owner conditions are listed');

const card = {id:'c-1', name:'テスト', cap:16000, buy:12000, rate:0.8};
api.render({date:'2026-12-01', generatedAt:'2026-12-01T00:00:00Z', profiles:fixture.map(p => ({...p, count:0, candidates:[]})),
  storeSheet:{rows:[{...card, plans:[{plan:'value', label:'バリュー', limits:{stress:15000}, from:['マイ条件']}]}]}});
assert.match(elements.list.innerHTML, /<details class="report-explanation"><summary>選ぶ条件<\/summary><div class="sheet-conditions">/);

// A condition added to the owner profiles must be shown here (or be named below as something other than a condition).
const shown = new Set([...script.slice(script.indexOf('SHEET_CONDITIONS=['), script.indexOf('function atLeast(')).matchAll(/(?:q|raw)\(([^)]*)\)/g)]
  .flatMap(m => [...m[1].matchAll(/'(\w+)'/g)].map(x => x[1])));
const settings = new Set(('sort guide cap maxShare batch reserve sellFee extraCost psaPlan locked buybackDeduction preset exitPolicy buybackStores selectedStores storeTravel ' +
  'profitBasis periodReference marketSearch effManual sellDays payoutDays effBuy effScenario effRef calcBuy medianBuyPct fleaFallback oneShopBuy stockWatch ' +
  'psa9Aggregate psa9Estimate psa9Market bbRatioRef includeUnknownYear').split(' '));
for (const profile of JSON.parse(fs.readFileSync(path.join(__dirname, 'digest-user-profiles.json'), 'utf8'))) {
  const params = new URL(profile.url).searchParams;
  for (const [key, value] of params) {
    if (shown.has(key) || settings.has(key) || key.startsWith('snkr')) continue; // snkr*: only the raw resale mode
    if (key === 'priceMin' || key === 'priceMax') { // the raw price range repeats the buy range
      if (Number(value)) assert.equal(value, params.get(key.replace('price', 'purchase')), key + ' differs from the buy range: list it');
      continue;
    }
    assert.ok(value === '' || Number(value) === 0, profile.id + ': show the condition ' + key + '=' + value + ' in SHEET_CONDITIONS');
  }
}

// One colour per meaning. Marks that say the same thing in different lists may share one.
const css = page.slice(0, page.indexOf('</style>'));
const same = [['aboveCap','watchGap'], ['boundary','sheetBoundary','departureNarrow'], ['stock','sheetStock'], ['sheetNoLimit','watchNoCap'],
  ['psa9Loss','holdingLoss'], ['supplyPressure','holdingReview']];
const styles = new Map();
for (const id of Object.keys(api.tones)) {
  const rule = css.split(/\r?\n/).find(line => line.startsWith('.chip') && line.includes('[data-card-warning=' + id + ']'));
  const style = rule ? rule.slice(rule.indexOf('{')) : 'tone ' + api.tones[id];
  for (const [other, seen] of styles) {
    if (seen === style) assert.ok(same.some(group => group.includes(id) && group.includes(other)), id + ' and ' + other + ' look the same');
  }
  styles.set(id, style);
}
assert.equal(styles.get('supplyPressure'), 'tone check', 'yellow is the PSA10 count');
assert.equal(styles.get('psa9Loss'), 'tone warn', 'red is a loss');
console.log('sheet conditions and mark colours: ok');
