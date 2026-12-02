const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const start = app.indexOf('const overseasGlanceCache=');
const context = vm.createContext({ Intl, Date, psa9GuidePanel:()=>'',priceDynamicsCards:new Map(),priceDynamicsMarkup:()=>'', currentProfitGuide:()=>({cap:40000,minProfit:0,minRoi:10,practicalPrice:null,reasons:[],warnings:[]}), explorationMetrics: require('../exploration-metrics.js'), purchaseExploration:c=>({headroom:c.comparisonBlocked ? null : 20,reason:'PSA9価格の確認日時不足'}), decisionModel: require('../decision-model.js'), fmt: new Intl.NumberFormat('ja-JP'), escapeHtml: s => String(s).replaceAll('<', '&lt;') });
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
for (const [state, cap, text] of [['loss-at-zero',null,'0円仕入れでも赤字'],['unavailable',null,'データ不足で算出不可'],['available',0,'¥0']]) {
  const output=context.cells(card,{...limit,currentCapState:state,currentCap:cap},'2026-10-06T10:00:00Z',now);
  assert.match(output,new RegExp(text));
  if(state!=='available') assert.doesNotMatch(output, /<strong>¥0<\/strong>/);
}
assert.match(app, /card-details-body">\s*\$\{state\.openCardDetails\.has\(String\(card\.id\)\) \? `[\s\S]*?<div class="detail-limit-comparison">\$\{limitComparison\}/,'comparison remains lazy; other evidence may precede it');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
assert.match(css, /\.candidate-glance,\.price-comparison-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
assert.match(css, /\.candidate-glance \.price-cell strong,\.price-comparison-grid \.price-cell strong/);
// Buy-price comparison beside the list verdict (owner requests 2026-12-01/02): display only. Calculation buy price
// (median), cheapest buyable now, the normal limit (current-market profit guide) largest, the cautious GO limit
// (the same finalMaxPrice the GO check uses) small.
{
  const from = app.indexOf('function goLimitNoteHtml('), to = app.indexOf('\nfunction ', from + 1);
  const goContext = vm.createContext({ Intl, escapeHtml: s => String(s), calculationBuyBasis: () => '中央値・参考価格', compactWarningText: v => v.length ? '短縮:' + v.join(',') : '' });
  vm.runInContext('const fmt=new Intl.NumberFormat("ja-JP");' + app.slice(from, to) + '\nglobalThis.note=goLimitNoteHtml;', goContext);
  const note = (c, v, g) => goContext.note(c, v, g);
  const normal = cap => ({ capState: 'available', cap });
  const within = note({ buyLimits: { clean: { finalMaxPrice: 15000 } }, currentStoreOffer: { value: 18000 } }, { purchasePrice: 17500 }, normal(21000));
  assert.match(within, /<div class="go-compare within"><div><span>計算買値<\/span><strong>¥17,500<\/strong><small>中央値・参考価格<\/small><\/div><div><span>今の最安<\/span><strong>¥18,000<\/strong><\/div><div class="go-compare-normal"><span>ふつうの上限<\/span><strong>¥21,000<\/strong><small>ふつうに売れた場合<\/small><\/div><div class="go-compare-go"><span>GOの上限<\/span><strong>¥15,000<\/strong><small>慎重な天井<\/small>/);
  assert.match(within, /今の最安はふつうの上限内・あと ¥3,000 まで余裕<\/p>/);
  assert.doesNotMatch(within, /特に安心|参考値/);
  const safe = note({ buyLimits: { clean: { finalMaxPrice: 20000 } }, currentStoreOffer: { value: 19800 }, forecastPeriodMismatch: true }, null, normal(26000));
  assert.match(safe, /計算買値<\/span><strong>未確認<\/strong><\/div>/);
  assert.match(safe, /¥20,000<\/strong><small>慎重な天井・91日モデルの参考値<\/small>/);
  assert.match(safe, /あと ¥6,200 まで余裕（GOの上限内・特に安心）/);
  const over = note({ buyLimits: { clean: { finalMaxPrice: 9000 } }, currentStoreOffer: { value: 16000 } }, { purchasePrice: 15000 }, normal(14400));
  assert.match(over, /class="go-compare over"/);
  assert.match(over, /今の最安はふつうの上限より ¥1,600 高い/);
  assert.match(note({ buyLimits: { clean: { finalMaxPrice: 9000 } } }, null, normal(12000)), /今買える値段は未確認/);
  assert.match(note({ buyLimits: { clean: { finalMaxPrice: 0 } } }, null, { capState: 'loss-at-zero', cap: null }), /条件を満たす買値なし[\s\S]*上限なし/);
  assert.equal(note({}, null, null), '');
  assert.match(app, /<\/small><\/div>\$\{currentExploration \? "" : goLimitNoteHtml\(card, chosenProfit, currentProfitGuide\(card\)\)\}/);
  assert.ok(app.indexOf('const chosenProfit = searchProfitView(card);') < app.indexOf('goLimitNoteHtml(card, chosenProfit'), 'the calculation buy price exists before the comparison is drawn');
  assert.match(css, /\.candidate-glance \.go-compare\{grid-column:1\/-1;display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.match(css, /\.go-compare \.go-compare-normal strong\{font-size:1\.45rem/);
  const warned = note({ buyLimits: { clean: { finalMaxPrice: 9000 } }, currentStoreOffer: { value: 8000 } }, null, { capState: 'available', cap: 12000, reasons: ['出口未取得'], warnings: [], belowPractical: true });
  assert.match(warned, /<small class="go-compare-note reference-warning">ふつうの上限の注意：短縮:出口未取得／採算上、実務価格帯で仕入れ困難<\/small><\/div>$/);
  assert.doesNotMatch(within, /go-compare-note/);
  const compactCells = app.slice(app.indexOf('if(compact)return'), app.indexOf('  return `', app.indexOf('if(compact)return')));
  assert.doesNotMatch(compactCells, /data-price-kind="current-target"/, 'the glance does not repeat the profit-guide cell (same number as the normal limit)');
  assert.match(css, /\.candidate-glance \.go-compare-note\{grid-column:1\/-1\}/);
  assert.match(css, /@media \(max-width:640px\)\{\.candidate-glance \.go-compare\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\}/);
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
  assert.match(app, /\$\{challenge\?\.eye && !activeChallenge \? eyeCalloutHtml\(challenge\)\s+: challenge \? `<span class="challenge-badge/, 'the callout replaces the small badge in the ordinary list');
  assert.match(css, /\.eye-callout \{/);
  assert.match(css, /\.challenge-badge\.challenge-eye \{\r?\n  color: #ffffff;\r?\n  background: #7c3aed;/);
}
console.log('Price comparison display: purchase/current market isolation, missing/stale values, shared two-column layout passed');
