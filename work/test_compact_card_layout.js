const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const updated = '2026-01-15T05:04:27.918Z';
const fixedTime = Date.parse('2026-01-15T06:00:00Z');
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [fixedTime])); }
  static now() { return fixedTime; }
}
const shopUrl = 'https://hareruya2.com/products/test-card-1000';
const offer = {source:'晴れる屋2', value:7700, updatedAt:updated, inventoryAt:updated, available:true, fresh:true, url:shopUrl};
const offerEvidence = {...offer, condition:'状態A', kind:'販売価格', purchaseEligible:true, inventoryKnown:true, stock:3};
const card = {
  id:'fixture-card', saleTx7:7, saleTx30:23, name:'テストカード SAR [TEST 001/100]', model:'001/100', setCode:'TEST',
  price:10000, psa10:29001, psa10Net:26101, psaTx30d:14, p10tv30:14, hareruya2Price:offer.value,
  currentStoreOffer:offer, storePriceAudit:[offerEvidence], hareruya2Url:shopUrl,
  priceAggregation:{value:10000, included:[offerEvidence, {source:'カードラッシュ',value:12209,updatedAt:updated,
    kind:'販売価格',url:'https://www.cardrush-pokemon.jp/product/1000'}], confidence:'中'},
  psaDecision:{expectedProfit:7800, expectedRoi:45},
  purchaseDecision:{verdict:'価格次第', reasons:['在庫価格を確認']},
  forecastPeriodMismatch:true,
  buyback:{shops:{},avg30:18000}, buyback30:3,
  psa10Audit:{source:'みんトレ', adoptedPrice:29001, observedAt:updated},
  psa9Audit:{estimated:false, value:3600, source:'みんトレ', measurementType:'aggregate', updatedAt:updated},
  official:{ten:76,total:100,rate:76,f:updated},
  buyLimits:{clean:{hitRate:80, assumptions:{hitRate:.8}, stressBreakEvenMaxPrice:7500, stressForecastPrice:21000,
    maxPrice:500, finalMaxPrice:500, exitPolicy:{adoptedPolicy:'marketplace'}}, scratch:{maxPrice:1300,hitRate:44}},
};
const averages = [27117, 26130, 25175, 24200];
const periods = [7,30,75,200];
const periodData = {asOf:'2026-01-15', periods, minimumObservationDays:{7:5,30:20,75:50,200:150},
  cards:{[card.id]:[averages[0],6,averages[1],24,1,averages[2],65,1,1,averages[3],170,1,0]}};
const view = {basis:'median',purchaseKind:'median',purchasePrice:10000,psa10Net:26101,psa10Profit:13101,psa10Roi:101.5,
  assumptions:{hitRate:.8},lowerGradePrice:3600,exitLabel:'フリマ',label:'中央値 × 現相場',purchaseAt:updated,
  economics:{expectedProfit:8500,expectedRoi:66}};
const efficiency = {basis:'中央値',purchasePrice:view.purchasePrice,profit:8500,roi:66,annual:352,investment:12980,
  days:68.26,calculationState:'calculated',exitLabel:'フリマ',scenario:'現相場',warnings:[],blockingReasons:[]};
const guide = {cap:15531,capState:'available',minProfit:1300,minRoi:12,practicalPrice:7000,exitLabel:'フリマ',reasons:[],warnings:[
  'PSA9は集計値・個別実成約未取得','古い売却資料・時点未確定','非10はPSA9仮置き・PSA8以下未評価','任意比較の証跡未取得',
]};

function renderCard(app) {
  const surface = new Map();
  const models = Object.fromEntries([...fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/<script src="\.\/([^?]+)\?/g)]
    .filter(([,name]) => name !== 'app.js' && !name.endsWith('.mjs'))
    .map(([,name]) => [name, fs.readFileSync(path.join(root, name), 'utf8')]));
  const context = vm.createContext({
    location:{href:'https://example.test/?card=fixture-card'}, URL, URLSearchParams, Date:FixedDate,
    document:{getElementById:id=>{if(!surface.has(id)) surface.set(id,{}); return surface.get(id);},querySelectorAll:()=>[],addEventListener:()=>{}},
    localStorage:{getItem:()=>null,setItem:()=>{}}, console, setTimeout, clearTimeout, addEventListener:()=>{},
    fetch:()=>assert.fail('the fixed fixture must render offline'),
    card:structuredClone(card), offer, periodData, view, efficiency, guide, updated,
    snapshots:Object.fromEntries(periods.map((days, i) => [days, {mean:averages[i], median:averages[i]-5,max:31000,min:22000,
      start:'2026-01-01',end:'2026-01-15',firstDate:'2026-01-02',latestDate:'2026-01-14',observedDays:[6,24,65,170][i],
      drawdown:{percent:-11.4,peakDate:'2026-01-05',peakPrice:31000,troughDate:'2026-01-08',troughPrice:22000}}])),
  });
  context.window = context;
  for (const source of Object.values(models)) vm.runInContext(source, context);
  const start = app.indexOf('  const cardRows = visibleCards.map(');
  const end = app.indexOf('  const markupMs =', start);
  assert.ok(start > 0 && end > start);
  return vm.runInContext(app.split('// Browser event bindings start here;')[0] + `
    (() => {
    Object.assign(state, {purchaseMode:'combined',psaPlan:'value',fee:2980,lockDays:60,calculationBuyMode:'median',
      efficiencyScenario:'current',psa10PeriodSummary:periodData,dropGuard:'off'});
    state.openCardDetails.add(card.id);
    state.openCardMore?.add(card.id);
    state.hareruya2Stock[card.id] = {stock:3,inventoryObservedAt:updated};
    psa10PeriodDetails.set(card.id, {snapshots,tradeDemand:{aggregate:{at:updated,source:'https://example.test/trades'}}});
    searchProfitView = () => view;
    cardEfficiency = (card, now, mode, scenario, buy) => buy === 'store' ? {...efficiency,purchasePrice:offer.value,profit:10500,annual:451} : efficiency;
    currentProfitGuide = () => guide;
    guidePurchaseReference = () => ({profit:2350,roi:13.2,annual:19.1});
    currentMarketView = () => ({...view,assumedRate:.8});
    psa9GuideView = () => ({price:3600,guide:guide.cap,measurementType:'aggregate',profitReasons:[],sourceReasons:[],comparisonReasons:[]});
    presetQualifications = () => ({tags:[],now:false});
    cardSearchExclusions = () => ['検証用の検索条件に未達'];
    gradeAssessment = () => ({card:{count:0}});
    buildReturnPeriodTrial = () => ({});
    const visibleCards = [card], individualCard = card, markupCache = new Map(), boundary = new Set();
    const siteLookupMode = false, rawMode = false, entryView = null, challengeRows = new Map(), publishedSheet = new Map();
    const activeChallenge = false;
    if (threeLineLimits(card).online !== null) throw new Error('fixture requires a missing online limit');
    ${app.slice(start, end)}
    return cardRows[0].html;
    })();
  `, context);
}

function cardText(html, visibleOnly = false) {
  const details = [];
  let hiddenDepth = 0;
  let inSummary = false;
  const chunks = [];
  for (const token of html.match(/<[^>]*>|[^<]+/g) || []) {
    if (/^<details\b/.test(token)) {
      const closed = visibleOnly && !/\sopen(?=\s|>)/.test(token);
      details.push(closed);
      if (closed) hiddenDepth++;
    } else if (token === '</details>') {
      if (details.pop()) hiddenDepth--;
    } else if (token.startsWith('<summary')) inSummary = true;
    else if (token === '</summary>') inSummary = false;
    else if (!token.startsWith('<') && (hiddenDepth === 0 || (hiddenDepth === 1 && details.at(-1) && inSummary))) chunks.push(token);
  }
  return chunks.join(' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
}

const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const html = renderCard(app);
const visible = cardText(html, true);
const all = cardText(html);
const summary = [...html.matchAll(/<dt>(.*?)<\/dt>/g)].map(match => match[1]);
assert.deepEqual(summary, ["ギリギリライン", "期待利益", "期待利益率", "資金効率/年", "PSA10率",
  "耐える下落", "30日取引数", "今の最安", "仕入れ上限", "差額", "PSA10相場", "PSA9価格"]);
for (const full of ["期待資金効率（年換算）", "耐えられる下落", "PSA10率（計算に使う率）", "PSA10の30日取引数"]) assert.ok(html.includes(`title="${full}"`), full);
assert.match(visible, /テストカード.*条件外.*期待利益.*今の最安.*仕入れ上限 — 条件に合う買値なし.*差額 — 上限超え.*根拠.*素体買値.*鑑定費.*PSA10率.*PSA10手取り.*PSA9手取り.*拘束日数 68.3日/);
assert.match(html, /class="state-a-purchase-link" href="https:\/\/hareruya2.com\/products\/test-card-1000"[^>]*>晴れる屋2 ¥7,700/);
assert.match(html, /href="https:\/\/www.cardrush-pokemon.jp\/product\/1000"/);
// The large profit is at the calculation price, unlike the digest, so the price must be stated beside it.
assert.match(html, /<\/dl><p class="comparison-basis">期待利益は ¥[\d,]+（[^）]+）で買った場合<\/p>/);
assert.match(html, /data-snk-link/);
assert.match(html, /<nav class="card-source-links"[^>]*>\s*<a href="https:\/\/toreca-souba.com\/cards\/fixture-card"[^>]*>トレカ相場<\/a>/);
assert.match(visible, /相場の推移（7・30・75・200日）.*店の価格と在庫.*買取店.*PSA10の枚数・取得率.*上限の内訳.*資金効率の内訳.*データの確かさ/);
for (const value of ["27,117", "26,130", "25,175", "24,200", "15,531", "7,700", "利益確保の仕入れ目安・現相場基準", "目安購入の参考"]) {
  assert.equal(all.split(value).length - 1, 1, `${value} should appear once in the full card`);
}
assert.doesNotMatch(visible, /27,117|26,130|25,175|24,200|15,531/);
const header = html.slice(0, html.indexOf("<details"));
assert.match(header, /<li class="loss"[^>]*><span>PSA9 なら 約−/);
assert.match(header, /<li class="caution"[^>]*>[\s\S]*?data-buy-warning="period"/);
assert.match(header, /data-buy-warning="stressOver"/);
// At most three coloured marks in total (losses included); every other label stays readable on the grey line.
assert.equal([...header.matchAll(/<li class="(?:loss|caution|info)"/g)].length, 3);
assert.match(header, /<button type="button" data-card-warning-more[^>]*>ほか [1-9]\d*件：[^<]+<\/button>/);
const restLine = header.match(/>ほか (\d+)件：([^<]+)<\/button>/);
assert.equal(restLine[2].split("・").length >= Number(restLine[1]), true);
assert.doesNotMatch(cardText(header), /PSA9の損が大きい|みんトレ/);
assert.equal(cardText(header).split('条件外').length - 1, 1);
assert.equal(cardText(header).split('ギリギリ超え').length - 1, 1);
assert.doesNotMatch(header, /data-look-spark/);
const evidence = html.slice(html.indexOf('data-card-evidence'));
assert.match(evidence, /<summary>データの確かさ<\/summary>[\s\S]*?任意比較の証跡未取得/);
const limits = html.slice(html.indexOf('<summary>上限の内訳'), html.indexOf('<summary>資金効率の内訳'));
assert.match(limits, /利益確保の仕入れ目安・現相場基準<\/th><td>¥15,531<\/td>/);
assert.equal([...html.matchAll(/data-buyback-support-detail=/g)].length, 1, 'buyback evidence renders once even with saved shop data');
assert.doesNotMatch(html, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}/);
assert.match(all, /2026-01-15/);
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
assert.match(css, /\.card-alert li.loss \{ color:var\(--value-loss\)/);
assert.match(css, /@media\(max-width:600px\) \{\s*\.card-price-row/);
const opener = app.slice(app.indexOf('function openCardWarningEvidence('), app.indexOf('function lookMoney('));
for (const alreadyRendered of [false, true]) {
  const openCardDetails = new Set();
  const summary = {focus() { this.focused = true; },scrollIntoView() { this.scrolled = true; }};
  const parent = {open: alreadyRendered};
  const panel = {open:false, closest:()=>parent, querySelector:()=>summary};
  const row = {dataset:{cardId:card.id}, querySelector:()=>alreadyRendered ? panel : null};
  const open = vm.runInNewContext(opener+'openCardWarningEvidence', {state:{openCardDetails}, CSS:{escape:String},
    render:()=>assert(openCardDetails.has(card.id)), els:{grid:{querySelector:()=>panel}}});
  open(row);
  assert(parent.open && panel.open && summary.focused && summary.scrolled);
  assert.equal(openCardDetails.has(card.id), !alreadyRendered);
}
console.log(`PASS fixed card layout and warning/link visibility (${visible.length} visible characters, ${all.length} expanded)`);
const growth = app.slice(app.indexOf('let popGrowthRanking = null;'), app.indexOf('function compactStatsHtml('));
const model = require('../gemrate-pop-model');
const official = {f:'2026-10-30',w30:{s:'増加'}};
const row = ['ident',92,110,'2026-12-05','https://www.gemrate.com/item-details?grader=psa'];
const sample = model.summarize(row,[['2026-11-29',90,108],['2026-12-05',92,110]]);
const context = {
  window:{GemRatePopModel:model},uiDataManifest:{revision:'current'},
  gemRateReferenceRevision:'current',gemRateReferencePayload:{cards:{id:row},population:{cards:{id:sample}}},
  gemRateReferenceValue:(card, value)=>value?.[0]===card.identityKey ? value : null,
  psaGrowthSummary:()=>({label:'30日 増加'}),sourceAgeDays:()=>40,state:{cards:[]},
};
const display = vm.runInNewContext(growth+'compactPsaGrowth',context);
const asOf = Date.parse('2026-12-08T05:30:00Z');
assert.equal(display({id:'id',identityKey:'ident',official},asOf),'GemRate 6日 +2枚（+2.2%）・12-05時点');
assert.equal(display({id:'other',official},asOf),'公式 10-30まで 30日 増加');
// Owner 12-22: "+0.8%" alone cannot be read as many or few. 40 trading cards grow 1..40 in 30 days on about 1,000.
const world = {cards:{},population:{cards:{}}}, traded = [];
for (let i = 1; i <= 40; i++) {
  const now = ['ident'+i,1000+i,2000,'2026-12-05','https://www.gemrate.com/item-details?grader=psa'];
  world.cards['g'+i] = now;
  world.population.cards['g'+i] = model.summarize(now,[['2026-11-05',1000,1990],['2026-12-05',1000+i,2000]]);
  traded.push({id:'g'+i,identityKey:'ident'+i,snkPsa10Price:20000,p10tv30:5});
}
const few = context.gemRateReferencePayload;
Object.assign(context,{gemRateReferencePayload:world,state:{cards:traded}});
assert.equal(display(traded[39],asOf),'GemRate 1か月 +3.8%・多め（真ん中 +2.0%）・12-05時点');
assert.equal(display(traded[19],asOf),'GemRate 1か月 +2.0%・普通（真ん中 +2.0%）・12-05時点');
assert.equal(display(traded[0],asOf),'GemRate 1か月 +0.1%・少なめ（真ん中 +2.0%）・12-05時点');
context.state = {cards:traded.slice(0,29)};
assert.equal(display(traded[39],asOf),'GemRate 30日 +40枚（+4%）・12-05時点','比べるカードが少ない日は枚数のまま');
Object.assign(context,{gemRateReferencePayload:few,state:{cards:[]}});
assert.equal(display({id:'other'},asOf),'記録なし');
context.sourceAgeDays=()=>2;
assert.equal(display({id:'id',identityKey:'ident',official},asOf),'公式 10-30まで 30日 増加');
assert.doesNotMatch(growth,/再取得待ち/);
assert.equal((app.match(/compactPsaGrowth\(/g)||[]).length,3,'POPの参考表示は計算経路で呼ばない');

// A dash for 期待利益 comes with one plain line saying what is missing (owner question 2026-12-24).
{
  const check = require('node:assert/strict');
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '../app.js'), 'utf8');
  // 12-24: only a missing purchase price is replaced, by 今の最安 or else ギリギリライン, and the price used is named.
  {
    const annualText = app.match(/function lineAnnualText[\s\S]*?\n\}\n/)[0], source = app.match(/const PURCHASE_PRICE_GAPS = [\s\S]*?\nfunction profitAlternative[\s\S]*?\n\}\n/)[0] + annualText;
    const live = {efficiencyManualPrice: 123}, seen = [];
    const run = (offer, stress, reason, broken = false) => new Function('state', 'cardEfficiency', 'explorationMetrics', 'signedExpectedMoney', 'fmt',
      'let efficiencyRenderPass = "pass";' + source + ';return card => ({result: profitAlternative(card, ' + stress + ', ' + JSON.stringify(reason) + '), pass: efficiencyRenderPass});')(
      live, (card, a, b, c, mode) => { seen.push([mode, live.efficiencyManualPrice]); return broken ? {profit: null} : {profit: 20000 - live.efficiencyManualPrice, roi: 10, annual: 40}; },
      {offerPrice: row => row?.value ?? null}, value => ({text: '¥' + value}), {format: String})({currentStoreOffer: offer});
    const gap = '新鮮な独立2店舗の中央値根拠不足／新鮮な採用根拠が1元以下・過去の複数元を単一店舗で代用しない', shop = {value: 17800, source: '見本店'};
    const now = run(shop, 10681, gap);
    assert.deepEqual([now.result.price, now.result.profit, now.result.annual, now.pass, live.efficiencyManualPrice], [17800, 2200, 40, 'pass', 123], 'settings and render pass are restored');
    assert.match(now.result.note, /今の最安 ¥17800（見本店・1店だけの値段）で買った場合。ギリギリライン ¥10681 なら ¥9319・資金効率 年40%$/);
    assert(seen.length === 2 && seen.every(([mode]) => mode === 'manual'));
    const line = run(null, 10681, gap).result;
    assert.equal(line.profit, 9319); assert.match(line.note, /ギリギリライン ¥10681 で買えた場合（48時間以内に在庫を確かめた店がない）/);
    assert(!/ギリギリライン/.test(run(shop, null, gap).result.note));
    // With the digest's plans, the profit and the plan at the line come from the digest instead of the page's own trial.
    const html = new Function('sheet', 'other', 'line', 'boughtAt', annualText + 'const sheetPlanAnnual=plan=>plan.annual;const escapeHtml=String,fmt={format:String},signedExpectedMoney=value=>({text:"+¥"+value});' + app.match(/function sheetPlanNote[\s\S]*?\n\}/)[0] + ';return sheetPlanNote(sheet, other, line, boughtAt);');
    const plans = [{label: 'バリュー', stress: 25000, profit: 12979, annual: 119.4}, {label: 'プライオリティ', stress: 20500, profit: 10479}];
    assert.match(html(plans, null), /日報のギリギリライン：バリュー ¥25000 なら 期待利益 \+¥12979・資金効率 年119%／プライオリティ ¥20500 なら 期待利益 \+¥10479/);
    assert(!/バリュー/.test(html(plans, {fromSheet: true})) && /プライオリティ/.test(html(plans, {fromSheet: true})), 'the plan already named above is not repeated');
    assert.equal(html(null, null), ''); assert.equal(html([plans[0]], {fromSheet: true}), '');
    // On a link with conditions the page's own line gives the same two numbers as 早見表.
    const own = {stress: 18456, stressProfit: 9690, stressAnnual: 119.4};
    assert.match(html(null, null, own, 15400), />ギリギリライン ¥18456 で買うと 期待利益 \+¥9690・資金効率 年119%</);
    for (const args of [[null, null, own, 18456], [null, null, own, null], [null, {price: 1}, own, 15400], [null, null, {stress: null}, 15400], [null, null, null, 15400]])
      assert.equal(html(...args), '', 'nothing to compare');
    for (const reason of ['中央値の価格対立・仕様照合保留', gap + '／PSA9価格が古い・日時不正', '買取出口データ不足・フリマへの自動切替なし', '', null])
      assert.equal(run(shop, 10681, reason).result, null, 'other gaps stay a dash: ' + reason);
    assert.equal(run(null, null, gap).result, null);
    // 12-27: shops that disagree on the price are tried at 今の最安 too, but only when nothing else about the card is in doubt.
    {
      const splitReason = '中央値の価格対立・仕様照合保留', tried = [];
      const base = {currentStoreOffer: {value: 15600, source: '見本店'}, dataQuality: {manualReview: true, manualReviewReasons: ['新鮮な状態A価格の対立 42%']},
        priceAggregation: {comparison: {conflicted: true, included: [{value: 24000}, {value: 15600}]}}};
      const trial = (changes = {}, why = splitReason) => new Function('state', 'cardEfficiency', 'explorationMetrics', 'signedExpectedMoney', 'fmt', 'decisionModel',
        'let efficiencyRenderPass = null;' + source + ';return card => profitAlternative(card, 17500, ' + JSON.stringify(why) + ');')(
        live, card => { tried.push(card); return {profit: 12540, roi: 59.8, annual: 175}; }, {offerPrice: row => row?.value ?? null}, value => ({text: '¥' + value}), {format: String},
        {hasBlockingDataAnomaly: quality => Boolean(quality?.dataAnomaly)})({...base, ...changes});
      const shown = trial();
      assert.deepEqual([shown.price, shown.profit, shown.annual], [15600, 12540, 175]);
      assert.match(shown.note, /今の最安 ¥15600（見本店）で買った場合。店の値段が ¥15600〜¥24000 と食い違うので、候補には入れていない/);
      assert(tried.every(card => !card.dataQuality.manualReview && !card.priceAggregation.comparison.conflicted), 'the trial runs on a copy');
      assert(base.dataQuality.manualReview && base.priceAggregation.comparison.conflicted, 'the card itself stays on hold');
      assert(trial({}, splitReason + '／' + gap), 'a missing second price beside it changes nothing');
      const stale = trial({dataQuality: {manualReview: true, manualReviewReasons: ['古値だけの価格乖離・再確認待ち（最新価格同士の対立は未確認）']}, priceAggregation: {conflicted: true, comparison: {conflicted: false, included: [{value: 15600}]}}});
      assert.match(stale.note, /で買った場合。店の古い値段と開きが大きいので、候補には入れていない/, 'an old price far from the new one is the same case');
      for (const changes of [{identityReviewRequired: true}, {priceIntegrity: {disputed: true}}, {buybackAggregation: {conflicted: true}}, {currentStoreOffer: null},
        {dataQuality: {manualReviewReasons: ['新鮮な状態A価格の対立 42%', 'カード違い・型番違いの疑い']}}, {dataQuality: {dataAnomaly: true, manualReviewReasons: ['新鮮な状態A価格の対立 42%']}},
        {priceAggregation: {comparison: {conflicted: false}}}]) assert.equal(trial(changes), null, JSON.stringify(changes));
      assert.equal(trial({}, splitReason + '／PSA9価格が古い・日時不正'), null, 'another gap keeps the dash');
    }
    assert.equal(run(shop, 10681, gap, true).result, null);
    // 12-29 (ミミッキュ 058/049): with neither a shop nor a line, the raw card's market price is tried, with the digest's exit and
    // beside it the other plan; the page's own settings are back afterwards.
    {
      const plans = [{id: 'priority', name: 'プライオリティ', declaredValueMax: 500000, total: 13000, days: 70}, {id: 'value', name: 'バリュー', declaredValueMax: 80000, total: 5600, days: 112}];
      const mine = {psaPlan: 'priority', fee: 13000, lockDays: 70, exitPolicy: 'marketplace', buybackDeductionRate: 3, buybackStoreMode: 'mail', efficiencyManualPrice: null, cards: [{id: 'x'}]}, before = JSON.stringify(mine), used = [];
      const market = (card, why = gap) => new Function('state', 'cardEfficiency', 'explorationMetrics', 'signedExpectedMoney', 'fmt', 'decisionModel', 'availablePsaPlans', 'psaPlanCosts', 'psaPlanLockDays', 'calc',
        'let efficiencyRenderPass = null;const buybackBasisNote = () => "";' + source + ';return card => profitAlternative(card, null, ' + JSON.stringify(why) + ');')(
        mine, card => { used.push([mine.psaPlan, mine.exitPolicy, mine.buybackDeductionRate, mine.buybackStoreMode, mine.lockDays]); return card.broken ? {profit: null} : {profit: 25000 - mine.efficiencyManualPrice - mine.fee, roi: 10, annual: 5000 / mine.lockDays}; },
        {offerPrice: () => null}, value => ({text: '¥' + value}), {format: String}, {hasBlockingDataAnomaly: () => false}, () => plans, plan => ({total: plan.total}), plan => plan.days, raw => ({...card, ...raw}))(card);
      const shown = market({id: 'x', price: 11700, psa10: 34000});
      assert.equal(shown.profit, 300);
      assert.match(shown.note, /^期待利益は 素体の相場 ¥11700 で買った場合（48時間以内に在庫を確かめた店がない）。バリューなら ¥7700・資金効率 年45%$/);
      assert.deepEqual(used, [['priority', 'both', 5, 'all', 70], ['value', 'both', 5, 'all', 112]]);
      assert.equal(JSON.stringify(mine), before, 'the page keeps its own settings');
      assert.equal(market({id: 'x', price: 11700, psa10: 600000}), null, 'the chosen plan does not take the card either');
      assert.equal(market({id: 'x', price: 11700, psa10: 34000, psa10Net: 30600, buyLimits: {clean: {buybackExit: {scenarios: {current: {netPsa10: 24000}}}}}}).psa10Net, 24000, 'the lower of the two sales, as in the digest');
      assert(!/バリュー/.test(market({id: 'x', price: 11700, psa10: 90000}).note), 'a plan the card is too dear for is not named');
      for (const card of [{id: 'x', price: 0, psa10: 34000}, {id: 'other', price: 11700, psa10: 34000}, {id: 'x', price: 11700, psa10: 34000, broken: true}]) assert.equal(market(card), null);
      assert.equal(market({id: 'x', price: 11700, psa10: 34000}, '買取出口データ不足・フリマへの自動切替なし'), null, 'another gap keeps the dash');
      const doubt = {id: 'x', price: 11700, psa10: 34000, dataQuality: {manualReviewReasons: ['古値だけの価格乖離・再確認待ち']}, priceAggregation: {conflicted: true}};
      assert.match(market(doubt, '中央値の価格対立・仕様照合保留／' + gap).note, /店の古い値段と開きが大きいので、買う前に型番と状態を確認$/);
      assert.equal(market({...doubt, identityReviewRequired: true}, '中央値の価格対立・仕様照合保留／' + gap), null, 'a card that may be the wrong one keeps the dash');
    }
    // 12-29 (ナンジャモ 350/190): a sale counted at the average after a sharp rise names today's quote too.
    {
      const basis = (rows, gross, label = '買取店', extra = {}) => new Function('state', 'fmt', app.match(/function buybackBasisNote[\s\S]*?\n\}\n/)[0] + ';return buybackBasisNote;')({buybackStoreMode: 'mail', ...extra}, {format: String})(
        {buyLimits: {clean: {buybackExit: {grossCurrent: gross}}}, buybackAnalysis: {rows: rows.map(row => ({valid: true, fulfilment: 'mail', ...row}))}}, label);
      const rows = [{buybackPrice: 34000}, {buybackPrice: 28000}, {buybackPrice: 25800}, {buybackPrice: 90000, stale: true}, {buybackPrice: 80000, fulfilment: 'store'}, {buybackPrice: 70000, campaign: true}];
      assert.equal(basis(rows, 21797), '今の買取 ¥28000・上がったばかりなので控えめに ¥21797 で計算');
      assert.equal(basis(rows, 21797, '買取店', {buybackStoreMode: 'all'}), '今の買取 ¥31000・上がったばかりなので控えめに ¥21797 で計算');
      assert.equal(basis(rows, 27000), '今の買取 ¥28000・控えめに ¥27000 で計算', 'a small gap is named too, without calling it a sharp rise');
      for (const args of [[rows, 27800], [rows, 28000], [rows, 21797, 'フリマ'], [rows, null], [rows.slice(0, 1), 21797]]) assert.equal(basis(...args), '');
    }
  }
  const build = new Function('state', app.match(/function profitGapText\(reason\) \{[\s\S]*?\n\}/)[0] + ';return profitGapText;');
  const gap = build({ singleShopBuy: false });
  check.equal(build({ singleShopBuy: true })('新鮮な独立2店舗の中央値根拠不足'), '在庫のある店の新しい値段がない（48時間以内）');
  for (const [reason, shown] of [
    ['新鮮な独立2店舗の中央値根拠不足／新鮮な採用根拠が1元以下・過去の複数元を単一店舗で代用しない', '新しい値段の店が2店ない'],
    ['中央値の価格対立・仕様照合保留', '店どうしの値段の食い違い・カードの確認待ち'],
    ['買取出口データ不足・フリマへの自動切替なし／PSA9価格自体が未取得・推定だけでは計算しない', '買取店の値段が足りない・PSA9の値段がない'],
    ['買取出口データ不足・フリマへの自動切替なし／PSA9価格が古い・日時不正', '買取店の値段が足りない・PSA9の値段が古い'],
    ['中央値の採用価格に古値・日時不明あり', '店の値段が古い'],
    ['知らない理由／ほか', '知らない理由'], [null, '計算の材料が足りない'],
  ]) check.equal(gap(reason), shown);
}
