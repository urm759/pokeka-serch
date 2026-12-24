const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const root = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const fn = name => {
  const start = app.indexOf(`function ${name}(`);
  assert(start >= 0, name);
  return app.slice(start, app.indexOf("\nfunction ", start + 1));
};
// The digest's lines: the same as, or below, the lines before the plan conditions.
let lines = {store: 99999, online: 99999, stress: 41000, cap: 99999};
const context = vm.createContext({
  explorationMetrics: require("../exploration-metrics"), decisionModel: require("../decision-model"),
  fmt: new Intl.NumberFormat("ja-JP"), escapeHtml: String,
  signedExpectedMoney: value => ({text: Number.isFinite(value) ? `¥${value}` : "—"}),
  sheetLines: () => lines, guidePurchaseReference: () => ({}), currentProfitGuide: () => guide,
  purchaseExploration: card => ({headroom: card.comparisonBlocked ? null : 20, reason: "PSA9価格の確認日時不足"}),
});
vm.runInContext(app.slice(app.indexOf("function formatJstTimestamp("), app.indexOf("function formatDuration("))
  + "let publishedSheetLines = null, publishedSheetOn = true;\n" + ["publishedSheetPlans", "sheetStressLine", "shownCaps", "cardPriceRow", "cardOfferDisplay", "cardMarketPriceNotice", "cardLimitGuide", "referenceEconomicsText"].map(fn).join("\n")
  + "\nObject.assign(globalThis, {cardPriceRow, cardOfferDisplay, cardMarketPriceNotice, cardLimitGuide});", context);
const now = Date.parse("2026-10-06T12:00:00Z");
const at = "2026-10-06T10:00:00.123Z";
const url = "https://hareruya2.com/products/test";
const limits = {online: 40000, onlineDisplayPrice: 40000, stress: 45000, stressPrice: 95000, store: 44000};
const target = {stableCap:43000,currentCap:61000,reason:"供給ストレスで制限"};
const guide = {cap:45500,capState:"available",minProfit:500,minRoi:10,practicalPrice:7000,reasons:[],warnings:[]};
const card = {price:9999,psa10:82000, futurePriceForecast:{centralPrice:999999},
  currentStoreOffer:{value:32000,source:"晴れる屋2",url,available:true,fresh:true,updatedAt:at,inventoryAt:at},
  psa10Audit:{adoptedPrice:82000,source:"みんトレ集約値"}};
const snapshot = JSON.stringify(card);
const render = (c, prices = limits, caps = target) => context.cardPriceRow(c, context.cardOfferDisplay(c, now), prices, {price:2000}, caps);
const html = render(card);
assert.match(html, /href="https:\/\/hareruya2.com\/products\/test"[^>]*>晴れる屋2 ¥32,000/);
for (const text of ["¥82,000", "¥40,000", "+¥8,000"]) assert(html.includes(text));
for (const onlineDisplayPrice of [null, undefined, NaN, Infinity, '', '0']) {
  assert.match(render(card,{onlineDisplayPrice},{stableCap:500}), /仕入れ上限<\/dt><dd>¥500<\/dd><dd[^>]*>安定重視[\s\S]*?−¥31,500/);
}
assert.match(render(card,{online:0,onlineDisplayPrice:null},{stableCap:500}), /仕入れ上限<\/dt><dd>¥500<\/dd><dd[^>]*>安定重視/);
assert.match(render(card,{onlineDisplayPrice:0}), /仕入れ上限<\/dt><dd>¥0<\/dd><dd[^>]*>通販基準・仕入れ不可/);
assert.match(render(card,{online:null},{stableCap:0}), /仕入れ上限<\/dt><dd>¥0<\/dd><dd[^>]*>安定重視・仕入れ不可/);
assert.match(render(card,{online:null},{stableCap:null}), /仕入れ上限<\/dt><dd>—<\/dd><\/div>[\s\S]*?差額<\/dt><dd>—/);
// Owner 12-22: the cap stays inside the conditions, as in the digest (119,000 yen was shown for a 99,999 yen limit).
{
  const saved = lines, high = {online: 119000, onlineDisplayPrice: 119000, store: 125000, stressPrice: 95000};
  assert.match(render(card, high), /仕入れ上限<\/dt><dd>¥99,999<\/dd><dd[^>]*>通販基準[\s\S]*?\+¥67,999/);
  assert.match(render(card, {online: null}, {stableCap: 119000}), /仕入れ上限<\/dt><dd>¥99,999<\/dd><dd[^>]*>安定重視/);
  const folded = context.cardLimitGuide(card, guide, {...target, stableCap: 119000}, high, context.cardOfferDisplay(card, now), {purchasePrice: 39999}, now);
  assert.match(folded, /安定重視の仕入れ上限<\/th><td>¥99,999/);
  assert.match(folded, /通販上限と計算買値の差<\/th><td>¥60000/);
  assert.doesNotMatch(folded, /119,000|125,000/);
  lines = {store: null, online: null, stress: null, cap: null};
  assert.match(render(card), /仕入れ上限<\/dt><dd>—<\/dd><dd[^>]*>通販基準では条件に合う買値なし[\s\S]*?差額<\/dt><dd>—/);
  assert.doesNotMatch(render(card), /上限超え/, '32,000 yen is under the 40,000 yen line');
  assert.match(render(card, {onlineDisplayPrice: 30000}), /差額<\/dt><dd>—[\s\S]*?上限超え/, 'the warning stays without a usable cap');
  lines = null;
  assert.match(render(card), /仕入れ上限<\/dt><dd>—/, 'a missing model shows no number instead of the higher one');
  lines = saved;
}
assert.doesNotMatch(html, /999,999|9,999/);
const blockedLink = render({...card,currentStoreOffer:{...card.currentStoreOffer,url:"https://hareruya2.com/search"}});
assert.match(blockedLink, /直リンク未取得/);
assert.doesNotMatch(blockedLink, /href=/);
for (const currentStoreOffer of [null,{...card.currentStoreOffer,fresh:false},{...card.currentStoreOffer,updatedAt:"2026-09-01"},
  {...card.currentStoreOffer,inventoryAt:null},{...card.currentStoreOffer,inventoryAt:"2026-09-16"}]) {
  assert.doesNotMatch(render({...card,currentStoreOffer}), /32,000|9,999|state-a-purchase-link/);
}
const partialStock = [true,true,false,false].map((fresh,i)=>({url:`https://shop.example/${i}`,fresh,inventoryKnown:true,available:false,value:32000,valid:true,conditionAccepted:true}));
const unavailable = render({...card,currentStoreOffer:null,storePriceAudit:partialStock});
assert.match(unavailable,/確認2店で在庫なし／他2店は未確認/);
assert.doesNotMatch(unavailable,/確認4店すべて在庫なし/);
assert.match(context.cardMarketPriceNotice(card,"2026-09-01",now), /鮮度不足/);
assert.match(context.cardMarketPriceNotice(card,null,now), /確認日不明/);
assert.equal(context.cardMarketPriceNotice(card,"2026-10-06",now), "");
for (const missing of [null,NaN,Infinity,0,-1]) {
  const c = {...card,psa10:missing,psa10Audit:{adoptedPrice:missing}};
  assert.match(render(c), /PSA10相場<\/dt><dd>未取得/);
  assert.match(context.cardMarketPriceNotice(c,at,now), /PSA10相場未取得/);
  assert.doesNotMatch(render(c), /NaN|Infinity|999,999/);
}
assert.equal(JSON.stringify(card), snapshot, "Display must not mutate financial inputs");
for (const [state, cap, expected] of [["loss-at-zero",null,"0円仕入れでも赤字"],["unavailable",null,"算出不可"],["available",0,"算出不可"],["available",61000,"¥61,000"]]) {
  const folded = context.cardLimitGuide(card,guide,{...target,currentCapState:state,currentCap:cap},limits,context.cardOfferDisplay(card,now),{purchasePrice:39999},now);
  assert(folded.includes(`現相場の期待損益分岐上限</th><td>${expected}</td>`));
  assert.match(folded,/損益分岐上限は推奨仕入れ値ではありません/);
  assert.match(folded,/ギリギリラインと最安の差<\/th><td>¥9000／/,'the gap uses the shown line (41,000), not the zero-profit line (45,000)');
  assert.match(folded,/ギリギリラインの想定PSA10 ¥95,000。通販は非10率を2割増し/);
}
assert.match(app,/card-details-body">\s*\$\{detailsOpen \? `[\s\S]*?cardSection\("上限の内訳"[\s\S]*?cardLimitGuide\(/);
assert.match(app,/const periodWarning = card.forecastPeriodMismatch \? forecastPeriodWarning\(card.futurePriceForecast\)/);
assert.match(app,/const riskReflectionText = learnedStress \? floorDescription\(card.futurePriceForecast\)/);
assert.match(css,/\.card-price-row \{ display:grid/);
{
  const from = app.indexOf('function eyeCalloutHtml('), to = app.indexOf('\nfunction ', from + 1);
  const eyeContext = vm.createContext({ challengeConfig: { eyeUpliftPts: 10 } });
  vm.runInContext(app.slice(from, to) + '\nglobalThis.callout=eyeCalloutHtml;', eyeContext);
  const html = eyeContext.callout({ basis: { hitRate: 0.44 }, required: 0.49 });
  assert.match(html, /<div class="eye-callout"><strong>目利きしだい<\/strong>/);
  assert.match(html, /PSA10率 今 44% → 必要 49%（あと5ポイント）/);
  assert.match(html, /\+10ポイントまで/);
  assert.match(app, /const eyeDetails = challenge\?\.eye && !activeChallenge \? eyeCalloutHtml\(challenge\)/);
  assert.match(app, /cardSection\("評価と候補条件"[\s\S]*?\$\{challengeBadge\}\$\{eyeDetails\}/);
  assert.match(css, /\.eye-callout \{/);
  assert.match(css, /\.challenge-badge\.challenge-eye \{\r?\n  color: #ffffff;\r?\n  background: #7c3aed;/);
}
console.log('Price comparison display: purchase/current market isolation, missing/stale values, shared two-column layout passed');
