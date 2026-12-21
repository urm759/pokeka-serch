const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const start = app.indexOf('const overseasGlanceCache=');
const context = vm.createContext({ Intl, Date, storeOffersShell:()=>'',compactWarningText:()=>'', psa9GuidePanel:()=>'',priceDynamicsCards:new Map(),priceDynamicsMarkup:()=>'', currentProfitGuide:()=>({cap:40000,minProfit:0,minRoi:10,practicalPrice:null,reasons:[],warnings:[]}), explorationMetrics: require('../exploration-metrics.js'), purchaseExploration:c=>({headroom:c.comparisonBlocked ? null : 20,reason:'PSA9価格の確認日時不足'}), decisionModel: require('../decision-model.js'), fmt: new Intl.NumberFormat('ja-JP'), escapeHtml: s => String(s).replaceAll('<', '&lt;') });
vm.runInContext('const state={psa10PeriodSummary:null,hareruya2Stock:{},cardrushStock:{},torecacampStock:{},yuyuteiStock:{}};'+app.slice(app.indexOf('function formatJstTimestamp('),app.indexOf('\nfunction ',app.indexOf('function formatJstTimestamp(')+1))+app.slice(app.indexOf('function psa10PeriodCompact('),app.indexOf('function psa10PeriodPanel('))
  +app.slice(start, app.indexOf('\nfunction render()', start)) + '\nglobalThis.cells=priceComparisonCells;', context);
const now = Date.parse('2026-10-06T12:00:00Z');
const limit = { stableCap: 40000, currentCap: 61000, reason: '供給ストレスで制限' };
const card = {
  price: 9999, psa10: 82000, futurePriceForecast: { centralPrice: 999999 },
  currentStoreOffer: { value: 32000, source: '晴れる屋2', available: true, fresh: true, updatedAt: '2026-10-06T10:00:00Z', inventoryAt: '2026-10-06T10:00:00Z' },
  psa10Audit: { adoptedPrice: 82000, source: 'みんトレ集約値' },
};
const snapshot = JSON.stringify(card);
const render = (c = card, date = '2026-10-06T10:00:00Z') => context.cells(c, limit, date, now);
const html = render();
assert.match(html, /¥32,000/);
assert.match(html, /¥82,000/);
assert.doesNotMatch(html, /999,999|9,999/);
assert.ok(html.indexOf('data-price-kind="store"') < html.indexOf('data-price-kind="psa10"'));
assert.ok(html.indexOf('data-price-kind="current-target"') < html.indexOf('data-price-kind="break-even"'));
assert.match(html, /目安の根拠・安定重視上限/);
assert.match(html, /推奨仕入れ値ではありません/);
assert.match(render({...card,comparisonBlocked:true}), /比較不可（PSA9価格の確認日時不足）/);
assert.match(html, /2026\/10\/06 19:00/);
assert.match(render({ ...card, currentStoreOffer: null }), /未取得.*素体相場で代用しません・GO不可/s);
assert.match(render({ ...card, currentStoreOffer: null }), /48時間以内0／古値0／日時不明0元/);
assert.doesNotMatch(render({ ...card, currentStoreOffer: null }), /9,999/);
const partialStock=[true,true,false,false].map((fresh,i)=>({url:'https://shop.example/'+i,fresh,inventoryKnown:true,available:false,value:32000,valid:true,conditionAccepted:true}));
assert.match(render({...card,currentStoreOffer:null,storePriceAudit:partialStock}),/確認2店で在庫なし／他2店は未確認/);
assert.doesNotMatch(render({...card,currentStoreOffer:null,storePriceAudit:partialStock}),/確認4店すべて在庫なし/);
assert.doesNotMatch(render({ ...card, currentStoreOffer: { ...card.currentStoreOffer, fresh: false } }), /32,000/);
assert.doesNotMatch(render({ ...card, currentStoreOffer: { ...card.currentStoreOffer, updatedAt: '2026-09-01' } }), /32,000/);
assert.doesNotMatch(render({ ...card, currentStoreOffer: { ...card.currentStoreOffer, inventoryAt: null } }), /32,000/);
assert.doesNotMatch(render({ ...card, currentStoreOffer: { ...card.currentStoreOffer, inventoryAt: '2026-09-16' } }), /32,000/);
assert.match(render(card, '2026-09-01'), /古い価格/);
assert.match(render(card, null), /確認日時未取得/);
assert.match(render(card, '2026-10-06'), /時刻未取得/);
for (const missing of [null, NaN, Infinity, 0, -1]) {
  const output = render({ ...card, psa10: missing, psa10Audit: { adoptedPrice: missing } });
  assert.match(output, /未取得・予測値で補完しません/);
  assert.doesNotMatch(output, /NaN|Infinity|999,999/);
}
assert.equal(JSON.stringify(card), snapshot, 'Display must not mutate financial inputs');
for (const compact of [false, true]) {
  for (const [state, cap, text] of [['loss-at-zero',null,'算出不可'],['unavailable',null,'算出不可'],['available',0,'算出不可'],['available',61000,'¥61,000']]) {
    const output=context.cells(card,{...limit,currentCapState:state,currentCap:cap},'2026-10-06T10:00:00Z',now,null,compact);
    const capDetails=output.match(/<details class="price-cell glance-break-even"[^>]*><summary>現相場の期待損益分岐上限<\/summary>(.*?)<\/details>/);
    assert.ok(capDetails, 'current-market break-even limit is inside a closed disclosure');
    assert.match(capDetails[1],new RegExp('<strong[^>]*>'+text+'</strong>'));
  }
}
assert.match(app, /card-details-body">\s*\$\{state\.openCardDetails\.has\(String\(card\.id\)\) \? `[\s\S]*?<div class="detail-limit-comparison">\$\{limitComparison\}/,'comparison remains lazy; other evidence may precede it');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
assert.match(css, /\.candidate-glance,\.price-comparison-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
assert.match(css, /\.candidate-glance \.price-cell strong,\.price-comparison-grid \.price-cell strong/);
// The three primary values stay in view. Supplemental limits are shown only when tighter.
{
  const from = app.indexOf('function goLimitNoteHtml('), to = app.indexOf('\nfunction ', from + 1);
  const goContext = vm.createContext({
    Intl, escapeHtml: s => String(s), calculationBuyBasis: () => '中央値・参考価格',
    compactWarningText: v => v.length ? '短縮:' + v.join(',') : '',
    threeLineLimits: card => card.lines || {},
    FORECAST_HORIZON_DAYS: 91, state: { lockDays: 147 },
    floorLearningModel: require('../floor-learning-model'),
  });
  const floorDescription = app.slice(app.indexOf('function floorDescription('), app.indexOf('function buildFuturePriceForecast('));
  vm.runInContext('const fmt=new Intl.NumberFormat("ja-JP");' + floorDescription + app.slice(from, to) + '\nglobalThis.note=goLimitNoteHtml;globalThis.periodWarning=forecastPeriodWarning;', goContext);
  const card = { lines: { store: 20000, online: 18000, stress: 25000, stressPrice: 95000 }, currentStoreOffer: { value: 18500 } };
  const guide = { capState: 'available', cap: 26000, reasons: ['出口未取得'] };
  const html = goContext.note(card, { purchasePrice: 17500 }, guide, limit);
  // Owner 12-13: the store-based cap is no longer shown (the owner shops by the ギリギリライン).
  assert.doesNotMatch(html, /店舗基準の上限|go-line-store|¥20,000/);
  assert.match(html, /通販基準の上限<\/span><strong[^>]*>¥18,000<\/strong>/);
  assert.match(html, /計算買値 ¥17,500（中央値・参考価格）／通販基準より ¥500 安い/);
  assert.match(html, /今の最安 ¥18,500／通販基準より ¥500 高い/);
  const [visible, folded] = html.split('<details>');
  assert.equal([...visible.matchAll(/class="go-line"/g)].length, 2);
  assert.doesNotMatch(visible, /ギリギリライン|ふつうの上限|現相場の期待損益分岐上限|安定重視の仕入れ上限/);
  assert.match(folded, /ギリギリライン<\/span><strong[^>]*>¥25,000<\/strong>/);
  assert.match(folded, /ふつうの上限<\/span><strong[^>]*>¥26,000<\/strong>/);
  assert.match(folded, /現相場の期待損益分岐上限<\/span><strong[^>]*>¥61,000<\/strong>/);
  assert.match(folded, /安定重視の仕入れ上限<\/span><strong[^>]*>¥40,000<\/strong>/);
  const [tighter, tighterFold] = goContext.note(card, null, guide, { ...limit, stableCap: 16000 }).split('<details>');
  assert.match(tighter, /binding-limit"><span>安定重視の仕入れ上限<\/span><strong[^>]*>¥16,000<\/strong>/);
  assert.doesNotMatch(tighterFold, /安定重視の仕入れ上限/);
  assert.match(goContext.note(card, null, guide, { ...limit, currentCap: 17000 }), /binding-limit"><span>現相場の期待損益分岐上限/);
  assert.match(goContext.note(card, null, { ...guide, cap: 16000 }, limit), /binding-limit"><span>ふつうの上限/);
  assert.doesNotMatch(goContext.note(card, null, guide, { ...limit, stableCap: 18000 }), /binding-limit/);
  assert.doesNotMatch(goContext.note(card, null, guide, { ...limit, stableCap: 0 }), /binding-limit/);
  assert.match(app, /const guideWarnings[^;]+priceGuide\.reasons[^;]+priceGuide\.warnings[\s\S]*?cardCautionsMarkup\(\[\.\.\.quickWarnings, \.\.\.guideWarnings\]/);
  assert.match(html, /<details><summary>上限の根拠と買値との差<\/summary>[\s\S]*相場が下がった想定（PSA10 ¥95,000）[\s\S]*2割増やします[\s\S]*<\/details>/);
  // Readability (owner 2026-12-08): each line has its own colour, short one-line notes, price comparison as a coloured status row.
  assert.match(html, /<p class="go-compare-status"><span class="go-compare-price within">計算買値 ¥17,500/);
  assert.match(html, /<span class="go-compare-price over">今の最安 ¥18,500/);
  assert.doesNotMatch(html, /91日モデルの参考値/);
  const mismatch = goContext.note({...card, forecastPeriodMismatch: true}, null, guide, limit);
  assert.doesNotMatch(mismatch, /91日モデルの参考値/, 'the 91-day note is printed once in the visible card stats');
  const forecast = { horizonDays: 91, floorLearning: { average: { observations: 200, price: 100000 }, k_f: 0.23,
    k_now: 0.2, pairs: 0, nowPairs: 500, floorBasis: 'current', requestedDays: 154, periodShortage: true, temperatureLearning: true } };
  const learned = goContext.note({ ...card, futurePriceForecast: forecast, forecastPeriodMismatch: true }, null, guide, limit);
  assert.match(learned, /200日平均 ¥100,000 から学習した下げ幅 23%（仮・期間不足・0組）／底は今の値段から（下げ幅 20%・500組）／温度別は学習中/);
  assert.match(goContext.periodWarning(forecast), /期間不一致.*154日.*91日予測.*購入GOは保留/);
  assert.match(app, /const periodWarning = card.forecastPeriodMismatch \? forecastPeriodWarning\(forecast\)/);
  const missing = goContext.note({ lines: { store: 0, online: null, stress: 0 } }, null, null, {});
  assert.equal([...missing.matchAll(/<strong class="value-unavailable">算出不可<\/strong>/g)].length, 5);
  assert.match(missing, /計算買値 未確認/);
  assert.match(missing, /今の最安 未確認/);
  assert.doesNotMatch(missing, /通販基準より|¥0/);
  assert.match(app, /look-price-lines[^\n]*\$\{goLimitNoteHtml\(card, chosenProfit, priceGuide, limitDisplay, compact.difference\)\}/);
  assert.ok(app.indexOf('const chosenProfit = searchProfitView(card);') < app.indexOf('goLimitNoteHtml(card, chosenProfit'));
  assert.match(css, /\.candidate-glance \.go-compare\{grid-column:1\/-1;display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /\.candidate-glance \.go-compare:has\(>\.binding-limit\)\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/);
}
// "目利きしだい" callout in the ordinary list (owner request 2026-12-01): display only, from the ChallengeTier row.
{
  const from = app.indexOf('function eyeCalloutHtml('), to = app.indexOf('\nfunction ', from + 1);
  const eyeContext = vm.createContext({ challengeConfig: { eyeUpliftPts: 10 } });
  vm.runInContext(app.slice(from, to) + '\nglobalThis.callout=eyeCalloutHtml;', eyeContext);
  const html = eyeContext.callout({ basis: { hitRate: 0.44 }, required: 0.49 });
  assert.match(html, /<div class="eye-callout"><strong>目利きしだい<\/strong>/);
  assert.match(html, /PSA10率 今 44% → 必要 49%（あと5ポイント）/);
  assert.match(html, /\+10ポイントまで/);
  assert.match(app, /const eyeDetails = challenge\?\.eye && !activeChallenge \? eyeCalloutHtml\(challenge\)/);
  assert.match(app, /<details class="card-more"[\s\S]*?presetTagsHtml \+ shopTags \+ eyeDetails/, 'the explanation is available under the small badge');
  assert.match(css, /\.eye-callout \{/);
  assert.match(css, /\.challenge-badge\.challenge-eye \{\r?\n  color: #ffffff;\r?\n  background: #7c3aed;/);
}
console.log('Price comparison display: purchase/current market isolation, missing/stale values, shared two-column layout passed');
