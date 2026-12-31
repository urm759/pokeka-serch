'use strict';
// Store sheet: one line per candidate card with the cap (stricter one when two conditions disagree),
// out-of-stock cards kept, PSA10 rate caution, and display only.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sheet = require('./build_store_sheet');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'store-sheet-'));
fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
fs.writeFileSync(path.join(root, 'work/market_stability_history.json'), JSON.stringify({ cards: {
  a: [['2026-11-29', 5000, 55000], ['2026-11-30', 5000, 50000], ['2026-12-05', 5000, 45000], ['2026-12-07', 5000, 40000]],
  b: [['2026-12-07', 9000, 60000]] } }));
fs.writeFileSync(path.join(root, 'data/gemrate-reference-summary.json'), JSON.stringify({ cards: { a: ['k', 60, 100, '2026-12-01', ''], b: ['k', 90, 100, '2026-12-01', ''] } }));
fs.writeFileSync(path.join(root, 'data/pokemon-cards.json'), JSON.stringify([
  { id: 'a', img: 'https://pub-0123abc.r2.dev/img_snk/a.webp' }, { id: 'b', img: 'https://example.com/b.webp' }, { id: 'zz', img: 'https://pub-0123abc.r2.dev/img_snk/zz.webp' }]));
const row = (id, cap, extra = {}) => ({ id, name: id + ' SR', buy: 10000, cap, store: '晴れる屋2状態A', url: 'https://example.com/' + id, fresh: true, ...extra });
const digest = { profiles: [
  { id: 'V-median-main-20261111', url: '/?psaPlan=value', candidates: [row('b', 12000), row('a', 9000, {profit: 3000, roi: 30}), row('nocap', null)] },
  { id: 'user-value', url: '/?psaPlan=value', candidates: [row('a', 8000, { buy: 9500, profit: 1234, roi: 10 }), row('c', 5000, { stockWatch: true, profit: 9000, roi: 90 })] },
] };
const s = sheet.assemble(root, digest, new Map([
  ['V-median-main-20261111', {a: {store: 9000, online: 8000, stress: 11000}}],
  ['user-value', {a: {store: 7000, online: 6500, stress: 9000}, c: {store: 5000}}],
]));
const gengar = 'x-128212';
fs.writeFileSync(path.join(root, 'data/pokemon-cards.json'), JSON.stringify([
  {id:gengar,snkPsa9Price:148000,snkUrl:'https://snkrdunk.com/products/128212'},
  {id:'lower',snkPsa9Price:134999}, {id:'near-boundary',snkPsa9Price:135000},
  {id:'exact',snkPsa9Price:130000,snkUrl:'https://snkrdunk.com.example.org/card'},
]));
fs.writeFileSync(path.join(root, 'work/market_stability_history.json'), JSON.stringify({cards:{
  [gengar]:[['2026-12-10',10000,150000]], lower:[['2026-12-10',10000,150000]],
  'near-boundary':[['2026-12-10',10000,150000]], exact:[['2026-12-10',10000,150000]],
}}));
const warningDigest = {profiles:[{id:'user-value',candidates:[row(gengar,8000,{buy:10000}),row('lower',12000),row('near-boundary',12000),row('exact',12000)]}]};
const previousSheet = {rows:[{id:gengar,psa9:96250,psa10:150000},{id:'exact',psa9:100000,psa10:150000}]};
const warningSheet = sheet.assemble(root,warningDigest,new Map(),previousSheet);
const warningRow = (data,id=gengar) => data.rows.find(r=>r.id===id);
assert.equal(warningRow(warningSheet).psa9,148000);
assert.equal(warningRow(warningSheet).psa9ToPsa10Pct,99);
assert.equal(warningRow(warningSheet).previousPsa9,96250);
assert.equal(warningRow(warningSheet,'lower').psa9ToPsa10Pct,undefined);
assert.equal(warningRow(warningSheet,'near-boundary').psa9ToPsa10Pct,90);
assert.equal(warningRow(warningSheet,'exact').previousPsa9,undefined);
assert.equal(warningRow(warningSheet,'exact').snkUrl,undefined);
assert.equal(warningRow(warningSheet,'exact').psa9ToPsa10Pct,undefined);
const noPrevious = sheet.assemble(root,warningDigest);
assert.equal(warningRow(noPrevious).previousPsa9,undefined);
const psa10Rose = sheet.assemble(root,warningDigest,new Map(),{rows:[{id:gengar,psa9:96250,psa10:130000}]});
assert.equal(warningRow(psa10Rose).previousPsa9,undefined);
assert.equal(s.rows[0].psa9,null);
fs.rmSync(root, { recursive: true, force: true });
assert.deepEqual(s.rows.map(r => r.id), ['a', 'b', 'c'], 'sorted by name, cards without a cap are left out');
const a = s.rows.find(r => r.id === 'a');
assert.equal(a.cap, 8000, 'the stricter cap wins when two conditions disagree');
assert.deepEqual(a.limits, {store: 7000, online: 6500, stress: 9000}, 'the three lines come from the same personal profile');
assert.equal(a.buy, 9500, 'the cheapest online price is shown');
assert.deepEqual(a.from, ['正式条件', 'マイ条件']);
assert.deepEqual(a.plans, [{ plan: 'value', label: 'バリュー', from: a.from, cap: 8000, limits: a.limits, buy: 9500, profit: 1234, roi: 10, stressProfit: null, stressRoi: null }]);
assert.equal(a.rate, 0.6); assert.equal(a.low, true, 'a low own PSA10 rate gets the caution');
assert.equal(a.caution, 5600, '70% of the cap, rounded down to 100 yen');
assert.equal(s.rows.find(r => r.id === 'b').low, false);
// PSA10 now and its change over about a week (the newest point at least 7 days back), shown unfolded.
assert.equal(a.psa10, 40000); assert.equal(a.psa10At, '2026-12-07');
assert.equal(a.psa10Change7, -0.2, '40,000 against 50,000 seven days earlier');
assert.equal(s.rows.find(r => r.id === 'b').psa10Change7, null, 'no week-old point, no change');
// Card image: only from the site's own image bucket.
assert.equal(a.img, 'https://pub-0123abc.r2.dev/img_snk/a.webp');
assert.equal(s.rows.find(r => r.id === 'b').img, null, 'an image from another host is not used');
assert.equal(s.rows.find(r => r.id === 'c').img, null, 'no image, no field value');
const c = s.rows.find(r => r.id === 'c');
assert.deepEqual(c.limits, {store: 5000, online: null, stress: null});
assert.deepEqual(c.plans, [{ plan: 'value', label: 'バリュー', from: ['マイ条件'], cap: 5000, limits: c.limits, buy: null, profit: null, roi: null, stressProfit: null, stressRoi: null }]);
assert.deepEqual(s.rows.find(r => r.id === 'b').limits, {store: null, online: null, stress: null});
assert.equal(c.buy, null, 'an out-of-stock card stays in the sheet without an online price');
assert.match(s.note, /状態Aで見た目に問題がない/);
assert.match(s.note, /計算・上限・条件は変えません/);
assert.equal(sheet.assemble(root, { profiles: [] }), null);
// Reach: online price up to 20% over the cap stays in the main list; further ones are folded away, not removed.
assert.equal(sheet.REACH_PCT, 20);
assert.equal(s.rows.find(r => r.id === 'b').reach, true, 'already under the cap');
assert.equal(s.rows.find(r => r.id === 'b').needOff, 0);
assert.equal(a.needOff, 0.158); assert.equal(a.reach, true, '9,500 is within 20% of 8,000');
assert.equal(c.reach, true, 'no online price to compare with: kept in the main list');
const far = sheet.assemble(root, { profiles: [{ id: 'V-median-main-20261111', name: 'V', candidates: [row('far', 8000, { buy: 9700 })] }] });
assert.equal(far.rows[0].reach, false, '9,700 is more than 20% over 8,000');
assert.equal(far.reachCount, 0); assert.match(far.reachNote, /\+20%以内/);
assert.deepEqual(far.rows[0].plans, [{
  plan: null, label: 'プラン不明', from: ['正式条件'], cap: 8000, limits: far.rows[0].limits, buy: 9700, profit: null, roi: null, stressProfit: null, stressRoi: null,
}]);

const planLimits = new Map([
  ['formal-value', { a: {store: 9000} }],
  ['formal-priority', { a: {store: 9400} }],
  ['user-priority', { a: {store: 10000} }],
  ['user-priority-strict', { a: {store: 9700, online: 9500, stress: 11000} }],
]);
const multi = sheet.assemble(root, { profiles: [
  { id: 'formal-value', url: '/?psaPlan=value', candidates: [row('a', 9000), row('b', 11000)] },
  { id: 'formal-priority', url: '/?psaPlan=priority', candidates: [row('a', 9400)] },
  { id: 'user-priority', effectiveUrl: '/?psaPlan=priority', candidates: [row('a', 10000)] },
  { id: 'user-priority-strict', url: '/?psaPlan=priority', challenge: { candidates: [row('a', 9700, {profit: 500, roi: 2}), row('b', 9700)] } },
] }, planLimits);
assert.equal(multi.rows[0].cap, 9000);
assert.deepEqual(multi.rows[0].plans, [
  { plan: 'priority', label: 'プライオリティ', from: ['正式条件', 'マイ条件'], cap: 9700, limits: {store: 9700, online: 9500, stress: 11000}, buy: 10000, profit: 500, roi: 2, stressProfit: null, stressRoi: null },
  { plan: 'value', label: 'バリュー', from: ['正式条件'], cap: 9000, limits: {store: 9000, online: null, stress: null}, buy: 10000, profit: null, roi: null, stressProfit: null, stressRoi: null },
]);
assert.deepEqual(multi.rows[0].plans[0].limits, multi.rows[0].limits, 'a lower formal cap does not change the existing headline');
assert.deepEqual(multi.rows[1].plans.map(p => p.cap), [9700, 11000]);

// Risk facts stay visible on the sheet (owner 2026-12-11: folded details must not lead to a loss).
const risky = sheet.assemble(root, { profiles: [
  { id: 'formal-value', url: '/?psaPlan=value', candidates: [{ ...row('s', 9000), verdict: '見送り', boundary: true }, { ...row('t', 9000), verdict: '価格次第' }] },
  { id: 'user-value', url: '/?psaPlan=value', challenge: { candidates: [{ ...row('u', 9000), verdict: '要確認' }] },
    candidates: [{ ...row('t', 9000), verdict: '要確認', boundary: true }] },
] });
const riskOf = id => risky.rows.find(r => r.id === id).risks;
assert.deepEqual(riskOf('s'), ['サイト判定は見送り', '条件から外れかけ（境目）']);
assert.deepEqual(riskOf('t'), [], 'one steady, passing appearance clears the warnings');
assert.deepEqual(riskOf('u'), ['挑戦枠のみ（ふつうの条件には届かない）']);

const trialSheet = sheet.assemble(root, {profiles: [{id:'user-value', url:'/?psaPlan=value',
  candidates:[row('regular', 9000)], challenge:{candidates:[{id:'trial', name:'挑戦カード', buy:10000},
    {id:'regular', name:'通常カード', buy:4000}]}}]}, new Map([['user-value', {
      trial:{store:8000,online:7000,stress:9000}, regular:{store:9000},
    }]]));
assert.equal(trialSheet.count, 2, 'a challenge appearance does not replace or duplicate an existing regular row');
assert.deepEqual(trialSheet.rows.find(r=>r.id==='regular').limits, {store:9000,online:null,stress:null});
const trial = trialSheet.rows.find(r=>r.id==='trial');
assert.deepEqual(trial.limits, {store:8000,online:7000,stress:9000});
assert.deepEqual([trial.cap, trial.caution, trial.buy, trial.reach], [null,null,null,true]);
assert.deepEqual(trial.risks, ['挑戦枠のみ（ふつうの条件には届かない）']);

// Sort on the first plan’s stress ROI, including cards with no online price.
const primary = [
  row('a-low', 9000, {profit: -200, roi: -2}),
  row('z-high', 9000, {profit: 1500, roi: 12}),
  row('z-no-price', 9000, {buy: null}),
  row('a-no-price', 9000, {stockWatch: true, roi: 50}),
  row('a-pass', 9000, {verdict: '見送り', roi: 100}),
  row('b-boundary', 9000, {boundary: true, roi: 200}),
].map(c => ({verdict: '価格次第', ...c}));
for (const cap of [9000, 5000]) {
  const ordered = sheet.assemble(root, {profiles: [
    {id: 'user-value', url: '/?psaPlan=value', candidates: primary.map(c => ({...c, cap}))},
    {id: 'formal-priority', url: '/?psaPlan=priority', candidates: [row('a-low', cap, {roi: 60})]},
  ]}, new Map([
    ['user-value', Object.fromEntries([['a-low', 12], ['z-high', -2], ['z-no-price', 30],
      ['a-pass', 100], ['b-boundary', 200]].map(([id, stressRoi]) => [id, {stress: 11000, stressProfit: stressRoi * 100, stressRoi}]))],
    ['formal-priority', {'a-low': {stress: 12000, stressProfit: 6000, stressRoi: 60}}],
  ]));
  assert.deepEqual(ordered.rows.map(r => r.id), ['z-no-price', 'a-low', 'z-high', 'a-no-price', 'b-boundary', 'a-pass']);
  assert.equal(ordered.rows[0].buy, null);
  assert.equal(ordered.rows[0].plans[0].stressProfit, 3000);
  // Owner 12-13: reach is judged against the highest ギリギリライン (12,000 here), not the online cap.
  assert.equal(ordered.rows.find(r => r.id === 'a-low').reach, true);
  // Owner 12-24: the capital efficiency at the line decides the order, not the profit rate; the better plan counts.
  const byUse = sheet.assemble(root, {profiles: [
    {id: 'user-value', url: '/?psaPlan=value', candidates: ['slow', 'quick', 'both'].map(id => row(id, cap))},
    {id: 'user-priority', url: '/?psaPlan=priority', candidates: [row('both', cap)]},
  ]}, new Map([
    ['user-value', {slow: {stress: 11000, stressProfit: 5000, stressRoi: 50, stressAnnual: 150.04, missNet: 9450}, quick: {stress: 11000, stressProfit: 4000, stressRoi: 35, stressAnnual: 160}, both: {stress: 11000, stressProfit: 3000, stressRoi: 30, stressAnnual: 90}}],
    ['user-priority', {both: {stress: 10000, stressProfit: 3000, stressRoi: 40, stressAnnual: 180}}],
  ]));
  assert.deepEqual(byUse.rows.map(r => r.id), ['both', 'quick', 'slow']);
  assert.equal(byUse.rows[2].plans[0].stressAnnual, 150);
  assert.deepEqual(byUse.rows.map(r => r.plans[0].missNet), [undefined, undefined, 9450], 'what a missed copy brings in reaches the guide');
}
{
  // Online 10,000: within +20% of a 9,000 line, beyond +20% of 8,000; without a line the cap decides as before.
  const reachOf = (cap, lim) => sheet.assemble(root, {profiles: [{id: 'user-value', url: '/?psaPlan=value', candidates: [row('r', cap)]}]},
    new Map([['user-value', {r: lim}]])).rows[0];
  assert.equal(reachOf(5000, {stress: 9000}).reach, true);
  assert.equal(reachOf(5000, {stress: 8000}).reach, false);
  assert.equal(reachOf(9000, {}).reach, true);
  assert.equal(reachOf(5000, {}).reach, false);
  assert.match(reachOf(5000, {}).id, /^r$/);
  // Owner 12-13: the PSA10 rate shown is the one the caps were calculated with (this card's PSA population here),
  // and the low-rate warning follows it.
  const used = reachOf(9000, {stress: 9000, hitRate: 0.291, hitRateSource: 'PSA公式取得率'});
  assert.equal(used.rate, 0.291);
  assert.equal(used.rateSource, 'このカードのPSA公式実績');
  assert.equal(used.low, true);
  // PSA official records run lower than the GemRate-based 75% line: only half or fewer PSA10 gets the chip.
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.611, hitRateSource: 'PSA公式取得率'}).low, false);
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.499, hitRateSource: 'PSA公式取得率'}).low, true);
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.5, hitRateSource: 'PSA公式取得率'}).low, false);
  // The rate with recent cards mixed in (2026-12-23) is still this card's own record: same 50% line.
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.571, hitRateSource: '累計＋最近の鑑定'}).low, false);
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.399, hitRateSource: '累計＋最近の鑑定'}).low, true);
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.399, hitRateSource: '累計＋最近の鑑定'}).rateSource, 'このカードの累計＋最近の鑑定');
  assert(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').includes('"累計＋最近の鑑定"'), 'the label the page gives the mixed rate');
  assert.equal(reachOf(9000, {stress: 9000, hitRate: 0.517, hitRateAll: 0.6214, hitRateSource: '累計＋最近の鑑定'}).rateAll, 0.621);
  assert(!('rateAll' in reachOf(9000, {stress: 9000, hitRate: 0.571, hitRateSource: '累計＋最近の鑑定'})));
  const fallback = reachOf(9000, {stress: 9000, hitRate: 0.8, hitRateSource: '自己実績約80%・利用者申告値（公式未取得の代用）'});
  assert.equal(fallback.rate, 0.8);
  assert.equal(fallback.rateSource, '自己実績約80%・利用者申告値（公式未取得の代用）');
  assert.equal(fallback.low, false);
}

const page = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8');
const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
const storeSheetHtml = require('node:vm').runInNewContext(script.slice(0,script.indexOf('  prepareOffline().then'))+
  'return storeSheetHtml;})()', {URL});
const html = storeSheetHtml(warningSheet,warningDigest.profiles);
// These rows have no ギリギリライン, so they count as far and sit in the fold (owner 12-14); the chips go with them.
const warningMain = html.match(/<ul id="storeSheetFarList">([\s\S]*?)<\/ul>/)[1];
assert.match(warningMain, /PSA10 の99%。.*?>⚠ PSA9≒PSA10<\/span>/);
assert.match(warningMain, /title="前回 ¥96,250 → 今回 ¥148,000">⚠ PSA9 が急に上がった<\/span>/);
assert.match(warningMain, /href="https:\/\/snkrdunk\.com\/products\/128212" target="_blank" rel="noopener">PSA9 の出品を見る<\/a>/);
assert.equal((html.match(/PSA9 の出品を見る/g)||[]).length,1,'one link for two warnings, none for untrusted URLs');
for (const snkUrl of [undefined,'https://snkrdunk.com.example.org/products/128212']) {
  assert.doesNotMatch(storeSheetHtml({...warningSheet,rows:[{...warningRow(warningSheet),snkUrl}]}, warningDigest.profiles), /PSA9 の出品を見る/);
}
assert.doesNotMatch(storeSheetHtml(noPrevious,warningDigest.profiles), />⚠ PSA9 が急に上がった<\/span>/);
assert.match(page, /正式条件のみ/);
assert.match(page, /<img class="sheet-img" src="'\+esc\(x\.img\)\+'" alt="" width="60" height="84" loading="lazy"/, 'small lazy card image');
// Dark mode: small/muted text is white so it stays readable on a dimmed phone (owner 2026-12-12).
assert.match(page, /prefers-color-scheme: dark\)\{:root\{[^}]*--text:#ffffff;--muted:#ffffff;/);
// Cards with two plans colour their three lines like single-plan cards (owner 2026-12-12: Victini had no colour).
assert.doesNotMatch(page, /sheet-store|店舗基準の上限|limits\.store\)/, 'owner 12-13: no store-based cap in the sheet');
assert.match(page, /<span class="sheet-online">通販の上限 <strong>'\+yen\(p\.limits\.online\)/);
assert.match(page, /<span class="sheet-stress">ギリギリライン <strong>'\+yen\(limits\.stress\)/);
// The folded group says why its cards are there (owner 2026-12-11: "その他" was unclear).
assert.match(page, /<summary>上限から遠いカード '\+far\.length\+'枚'\+\(farRisk\?'<span class="chip check">うち注意つき '\+farRisk\+'枚<\/span>':''\)\+'（通販の最安がギリギリラインより'\+esc\(s\.reachPct\|\|20\)\+'%超高い/);
assert.doesNotMatch(page, /<summary>その他 /);
// Plan labels are coloured per plan (owner 2026-12-11: too dark to read), with a muted fallback.
assert.match(page, /function planClass\(p\)\{return \/\^\(value\|priority\)\$\/\.test\(p&&p\.plan\)\?'plan-'\+p\.plan:'muted';\}/);
for (const plan of ['value', 'priority']) assert.match(page, new RegExp(`\\.chip\\.plan-${plan}\\{background:`), plan);
// PSA10 now sits in the always-visible row, before the folded part.
const sheetItem = page.match(/function item\(x\)\{[\s\S]*?\n    \}/)[0];
assert.ok(sheetItem.indexOf('sheet-psa10') >= 0 && sheetItem.indexOf('sheet-psa10') < sheetItem.indexOf('<details class="sheet-facts">'), 'PSA10 now is shown unfolded');
assert.match(sheetItem, /PSA10 <b>'\+yen\(x\.psa10\)\+'<\/b>'\+\(x\.psa10Change7!=null\?' <small>7日'\+pctText\(x\.psa10Change7\)/);
assert.match(page, /storeSheetHtml\(d\.storeSheet,profiles,d\.challengeRules,gained\)/);
assert.match(page, /店頭用の上限早見表/);
assert.match(page, /bindStoreSheet\(previous\)/);
const builder = fs.readFileSync(path.join(__dirname, 'build_daily_digest.js'), 'utf8');
assert.match(builder, /store sheet not built/, 'a failure must not stop the daily article');
// Owner 12-12 (ピカチュウ プロモ 200): cards with two plans label each plan line once, keep the lines beside the image,
// show the economics for both plans out of stock, and mark a Value plan whose PSA10 is above the declared-value limit.
{
  const twoPlans={rows:[{id:'two',name:'ピカチュウ: プロモ [SM-P 200]',cap:32500,buy:null,store:null,from:['マイ条件'],
    limits:{store:32500,online:28000,stress:39000},psa10:100000,rate:0.778,rateSource:'SM・ポケモンの中央値',low:false,reach:true,
    img:'https://pub-x.r2.dev/img_snk/two.webp',
    plans:[{plan:'priority',label:'プライオリティ',from:['マイ条件'],cap:32500,limits:{store:32500,online:28000,stress:39000},buy:null,stressProfit:7800,stressRoi:20},
      {plan:'value',label:'バリュー',from:['マイ条件'],cap:40000,limits:{store:40000,online:35500,stress:46000},buy:null,stressProfit:12000,stressRoi:23.5}]}]};
  const two=storeSheetHtml(twoPlans,[]);
  const li=two.match(/<li id="sheet-two"[\s\S]*?<\/li>/)[0];
  assert.equal((li.match(/>プライオリティ</g)||[]).length,1,'plan chip shown once');
  assert.doesNotMatch(li,/今の値段なし|下げの見通し|±0/);
  assert.doesNotMatch(two, /（下げの見通しなら ±0）/);
  assert.doesNotMatch(two, /report-explanation|店頭では対象買値|並び：/);
  assert.doesNotMatch(two, /±0/);
  const [visible] = li.split('<details');
  assert.match(visible,/プライオリティ<\/strong>.*¥39,000<\/strong><\/span>.*バリュー<\/strong>.*¥46,000<\/strong><\/span>/);
  assert.match(visible,/通販在庫なし/);
  assert.match(visible,/¥46,000<\/strong><\/span> <span class="sheet-economics" title="[^"]*">期待利益 <b>¥12,000<\/b><\/span>/);
  assert.match(visible,/¥39,000<\/strong><\/span> <span class="sheet-economics" title="[^"]*">期待利益 <b>¥7,800<\/b><\/span>/);
  const fold = li.match(/<details class="sheet-facts"><summary>.*?<\/summary>(.*?)<\/details>/)[1];
  assert.doesNotMatch(fold,/¥7,800/,'nor the 20% one');
  assert.doesNotMatch(fold,/¥12,000/,'the profit in view is not repeated');
  assert.match(li,/<img class="sheet-img"[^>]*><div class="sheet-body">/,'text sits beside the image');
  assert.match(visible,/バリュー<\/strong> <span class="chip check plain"[^>]*>申告8万円超<\/span>/);
  assert.doesNotMatch(li.split('バリュー</strong>')[0],/申告8万円超/,'priority line has no declared-value mark');

  const priced = {...twoPlans.rows[0], id:'pk-200', buy:46000, store:'晴れる屋2状態A'};
  priced.plans = priced.plans.map((plan,index) => ({...plan, buy:46000, profit:2000+index*1000, roi:25+index}));
  const pricedHtml = storeSheetHtml({rows:[priced]}, []).match(/<li id="sheet-pk-200".*?<\/li>/)[0];
  const [pricedVisible, pricedDetails] = pricedHtml.split('<details class="sheet-facts">');
  assert.equal((pricedVisible.match(/class="check-toggle"/g)||[]).length, 1);
  assert.match(pricedVisible, /プライオリティ<\/strong>.*¥39,000<\/strong><\/span> .*¥7,800<\/b><\/span><\/div><div class="sheet-lines sheet-now sheet-over-line">今の最安 ¥46,000 晴れる屋2 <span class="need-off">あと16%引きで届く<\/span><\/div>/);
  assert.match(pricedVisible, /バリュー<\/strong>.*¥46,000<\/strong><\/span> .*¥12,000<\/b>.*<\/div><div class="sheet-lines sheet-now sheet-over-line">今の最安 ¥46,000 晴れる屋2（ライン以下・通販で買うなら ¥35,500 まで）<\/div>/);
  assert.doesNotMatch(pricedVisible, /¥2,000|25\.0%|¥3,000|26\.0%|で買うと/);
  assert.match(pricedDetails, /今の最安 ¥46,000 晴れる屋2 で買うと .*期待利益 <b>¥3,000<\/b>（期待利益率 <b>26\.0%<\/b>）/);
  assert.match(pricedDetails, /^<summary>.*<\/summary>.*プライオリティ.*今の最安 ¥46,000 晴れる屋2 で買うと .*期待利益 <b>¥2,000<\/b>（期待利益率 <b>25\.0%<\/b>）/);
}
// Owner 12-26「資金効率も欲しい。この二つを注視してる」: today's price shows both figures, also when only a shop's price is known.
{
  const plan={plan:'priority',label:'プライオリティ',from:['マイ条件'],minimumBuy:20000,cap:50000,limits:{store:50000,online:45000,stress:60000},
    stressProfit:15000,stressRoi:20,stressAnnual:91.25};
  const folded=(extra,now)=>storeSheetHtml({rows:[{id:'now',name:'テスト',cap:50000,buy:null,store:null,from:['マイ条件'],limits:plan.limits,
    psa10:150000,rate:0.6,rateSource:'fixture',low:false,reach:true,shopNow:{price:now,store:'晴れる屋2状態A',at:'2026-12-25T00:00:00Z',url:'https://www.hareruya2.com/products/1'},
    plans:[{...plan,...extra}]}]},[]).match(/<li id="sheet-now".*?<\/li>/)[0].split('<details class="sheet-facts">')[1];
  // Cost at the line 75,000 → 65,000 at 50,000: 25,000 / 65,000 = 38.5%, over the same 80 days = 175% a year.
  const both=/で買うと .*期待利益 <b>¥25,000<\/b>・<span class="sheet-use">資金効率 <b>年175%<\/b><\/span>（期待利益率 <b>38\.5%<\/b>）/;
  assert.match(folded({buy:null},50000),both,'the shop price alone is enough');
  assert.match(folded({buy:50000,profit:25000,roi:25000/65000*100},50000),both,'the same figures as the judged price');
  assert.doesNotMatch(folded({buy:null},60001),/で買うと/,'nothing is said above the line');
  assert.doesNotMatch(folded({buy:null,storeOnly:{price:50000,source:'晴れる屋2状態A',soldOut:true}},50000),/で買うと/,'nor for a sold-out price');
}
// Owner 12-14: a card far above the line is folded even with a warning. The warning stays on the card inside
// the fold and the fold title counts such cards. Out of stock (no price to judge) stays in front.
{
  const profile = {id:'user-value', url:'https://example.test/?psaPlan=value',
    candidates:[{id:'loss', cap:10000, psa9Loss:'PSA9 なら 約−5,000円（買値の50%・国内集計値）'},
      {id:'under', cap:10000, psa9Loss:'PSA9 なら 約−4,999円（買値の49.99%・国内集計値）'}]};
  const farRow = (id, extra = {}) => ({id, name:id, cap:10000, buy:15000, reach:false, ...extra});
  const marked = {pct30:5, recentDaily:10, earlierDaily:1};
  const rendered = storeSheetHtml({rows:[farRow('loss', {psa9LossWarning:50}), farRow('under', {psa9LossWarning:49.99}), farRow('stock', {buy:null}),
    farRow('boundary', {risks:['条件から外れかけ（境目）']}), farRow('surge', {popSurge:marked})]}, [profile]);
  const visible = rendered.match(/<div id="storeSheetList">([\s\S]*?)<\/ul><\/div><\/div>/)[1];
  const folded = rendered.match(/<ul id="storeSheetFarList">([\s\S]*?)<\/ul>/)[1];
  for (const [id, warning] of [['loss','PSA9の損が大きい'], ['boundary','条件から外れかけ（境目）'], ['surge','PSA10の枚数 増加']]) {
    const item = folded.match(new RegExp('<li id="sheet-' + id + '"[\\s\\S]*?<\\/li>'))[0];
    assert.ok(item.split('<details')[0].includes(warning), warning + ' stays on the folded card, outside its details');
    assert.equal(visible.includes('id="sheet-' + id + '"'), false);
  }
  const stock = visible.match(/<li id="sheet-stock"[\s\S]*?<\/li>/)[0];
  assert.match(stock.split('<details')[0], /<span class="chip check(?: plain)?" data-card-warning="sheetStock">通販在庫なし<\/span>/);
  assert.equal(folded.includes('id="sheet-stock"'), false);
  assert.match(folded, /id="sheet-under"/);
  assert.match(rendered, /<summary>上限から遠いカード 4枚<span class="chip check">うち注意つき 3枚<\/span>（/);
  const plain = storeSheetHtml({rows:[farRow('under')]}, [profile]);
  assert.match(plain, /<summary>上限から遠いカード 1枚（/);
}

{
  const plans = [['user-priority','priority',16000,19000], ['user-value','value',10000,12000],
    ['user-xp','express',26000,30000]];
  const profiles = plans.map(([id, plan]) => ({id,url:'https://example.test/?psaPlan='+plan,
    candidates:[row('shared',15000), row(plan,15000)]}));
  const limits = new Map(plans.map(([id,plan,online,stress]) =>
    [id,{shared:{online,stress},[plan]:{online,stress}}]));
  const result = sheet.assemble(root,{profiles},limits);
  const shared = result.rows.find(r => r.id === 'shared');
  assert.deepEqual(shared.plans.map(p => [p.plan,p.label,p.limits.online,p.limits.stress]), [
    ['priority','プライオリティ',16000,19000], ['value','バリュー',10000,12000],
  ]);
  assert.equal(result.rows.some(r => r.id === 'express'), false);
  for (const [,plan] of plans.slice(0, 2)) {
    assert.deepEqual(result.rows.find(r => r.id === plan).plans.map(p => p.plan), [plan]);
  }
}

// Check every published price against its own plan, including rows with more than one plan.
function checkPublishedSheet({storeSheet, profiles}) {
  const rendered = storeSheetHtml(storeSheet, profiles);
  const items = new Map(Array.from(rendered.split('<div id="storeSheetLeft"')[0].matchAll(/<li id="sheet-([^"]+)"[\s\S]*?<\/li>/g),
    match => [match[1], match[0]]));
  const yen = value => Number.isFinite(value) ? '¥' + Math.round(value).toLocaleString('ja-JP') : '—';
  // From 9:00 to 20:00 a card that left the table during the day keeps its morning place (first seen 12-29). It says
  // "do not buy", or, when only today's online price took it off, it is the row that is still good at the line in a shop.
  const gone = [...items].filter(([id]) => !storeSheet.rows.some(row => row.id === id));
  for (const [id, item] of gone) {
    assert.ok(storeSheet.hold?.cards.some(card => card.id === id), id+' was on the morning table');
    assert.ok(item.includes('途中で対象外になった・買わない') || item.includes('data-card-list="store-left"') && storeSheet.left?.some(card => card.id === id), id+' says why it stays');
  }
  assert.equal(items.size, storeSheet.rows.length + gone.length);
  for (const row of storeSheet.rows) {
    const item = items.get(row.id);
    assert.ok(item, row.id);
    for (const [field, css] of [['stress','sheet-stress'], ['online','sheet-online']]) {
      const values = Array.from(item.matchAll(new RegExp('<span class="' + css + '">[^<]*<strong>([^<]*)<\\/strong>', 'g')),
        match => match[1]);
      assert.deepEqual(values, row.plans.filter(p => field !== 'online' || Number.isFinite(p.limits.online)).map(p => yen(p.limits[field])), row.id+' '+field);
    }
    const head = item.match(/<div class="name">(.*?)<\/div>/)[1];
    const chips = Array.from(head.matchAll(/<span class="chip [^"]+"[^>]*>([^<]+)<\/span>/g), m => m[1]);
    assert.equal(new Set(chips).size, chips.length, row.id+' unique labels');
    assert.deepEqual([...item.matchAll(/<span title="対象買値の下限[^>]*>下限 (¥[\d,]+)<\/span>/g)].map(m=>m[1]),
      row.plans.filter(p=>p.minimumBuy>1).map(p=>yen(p.minimumBuy)));
    const analysis = item.match(/<div class="name">(?:<button.*?<\/button>(?:<a class="check-back"[^>]*>[^<]*<\/a>)?)?<span class="sheet-name"><a href="([^"]+)"[^>]*title="分析を見る"[^>]*>[^<]+<\/a>/);
    assert.ok(analysis, row.id);
    const url = new URL(analysis[1].replace(/&amp;/g, '&'));
    assert.equal(url.searchParams.get('card'), row.id);
    assert.equal(url.searchParams.get('psaPlan'), row.plans[0].plan);
    url.searchParams.delete('card');
    // Both are reference rows: on the sheet, but not among the candidates of their own plan.
    if (row.plans[0].singleSource || row.plans[0].storeOnly) {
      assert.ok(profiles.some(p => /^user-/.test(p.id) && p.url && new URL(p.url).href === url.href &&
        !p.candidates.some(c => c.id === row.id)), row.id+' reference row analysis profile');
      continue;
    }
    assert.ok(profiles.some(p => {
      const source = url.searchParams.get('challenge') === '1' ? p.challenge : p;
      return source?.url && new URL(source.url).href === url.href && source.candidates.some(c => c.id === row.id);
    }), row.id+' analysis profile');
  }
}
checkPublishedSheet(require('../data/daily-digest.json'));
// Every kind of row in one sheet: today's data may not hold one of them until the day it does (12-24).
{
  const limits = {store:9000, online:8500, stress:10000};
  const sheetRow = (id, extra) => ({id, name:id + ' SR', buy:null, cap:null, store:null, from:['マイ条件'], limits, psa10:50000, rate:0.8, risks:[], reach:true,
    plans:[{plan:'value', label:'バリュー', from:['マイ条件'], minimumBuy:5000, cap:null, limits, buy:null, profit:null, roi:null, stressProfit:3000, stressRoi:30, ...extra}], ...extra});
  const single = {singleSource:{source:'店', price:9500, observedAt:'2026-12-24T00:00:00.000Z', soldOut:false, psa9Loss:null}};
  const shop = {storeOnly:{price:11000, source:'店', offPct:10, psa9Loss:null}};
  const url = challenge => 'https://example.test/?psaPlan=value' + (challenge ? '&challenge=1' : '');
  const digest = {storeSheet:{rows:[sheetRow('own',{cap:9000,buy:8000}), sheetRow('tier',{}), sheetRow('single',single), sheetRow('shop',shop)]},
    profiles:[{id:'user-value', url:url(), candidates:[row('own',9000)], challenge:{url:url(true), candidates:[row('tier',null)]}}]};
  checkPublishedSheet(digest);
  digest.profiles[0].candidates.push(row('shop',9000));
  assert.throws(() => checkPublishedSheet(digest), /shop reference row analysis profile/);
}

assert.match(page,/#img-zoom\{position:fixed/,'tap a card image to see it large');
assert.match(page,/classList\.contains\('sheet-img'\)/);
// Owner 12-24: every card that leaves the table is named with the reason, and stays for the shops while its line holds.
{
  const departures = require('./sheet_departures'), {KEEP_DAYS, GRACE_DAYS} = departures, DAY = 86400000;
  const now = Date.parse('2026-12-23T20:33:00Z'), ago = days => new Date(now - days * DAY).toISOString();
  const row = (id, extra = {}, plan = {}) => ({id, name: 'カード' + id, psa10: 50000, plans: [{plan: 'value', label: 'バリュー', limits: {stress: 21000}, ...plan}], ...extra});
  const status = extra => ({line: 21000, minimumBuy: 17190, price: 30000, store: '晴れる屋2状態A', psa10: 50000, reasons: ['利益条件'], ...extra});
  const closed = {line: null, blocked: ['検索ROI未達']};
  const previous = {storeSheet: {rows: [
    row('shop', {}, {storeOnly: {price: 24800, source: 'カードラボ'}}), row('stay'), row('empty'), row('line'), row('fall'), row('listed'), row('gone'), row('rise'), row('cheap'),
  ], left: [{id: 'stay', name: '戻った', at: ago(1), why: 'x'}, {id: 'kept', name: '1か月前', at: ago(30), plan: 'value', label: 'バリュー', why: '前の理由', plans: [{plan: 'value', line: 1}], price: 1, closed: ago(3)},
    {id: 'pause', name: '一時', at: ago(30), why: 'x', closed: ago(GRACE_DAYS - 1)}, {id: 'over', name: '終わり', at: ago(30), why: 'x', closed: ago(GRACE_DAYS)}, {id: 'old', name: '古い', at: ago(KEEP_DAYS), why: 'x'}]}};
  const before = departures.earlier('/none', previous);
  assert.equal(before, previous.storeSheet.left);
  assert.deepEqual(departures.watched(previous, before).slice(-4), ['kept', 'pause', 'over', 'old'], 'cards that left earlier are worked out again');
  // Owner 12-24「カードの画像ないけど」: a departed row carries the picture of the card, renewed at every build.
  {
    const os = require('node:os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'left-img-'));
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data/pokemon-cards.json'), JSON.stringify([{id: 'a', img: 'https://pub-x.r2.dev/img_snk/a.webp'}, {id: 'b', img: 'https://example.com/b.webp'}]));
    assert.deepEqual(require('./build_store_sheet').withImages(dir, [{id: 'a', name: 'A'}, {id: 'b', name: 'B', img: 'old'}]),
      [{id: 'a', name: 'A', img: 'https://pub-x.r2.dev/img_snk/a.webp'}, {id: 'b', name: 'B'}]);
    fs.rmSync(dir, {recursive: true, force: true});
    const shown = storeSheetHtml({rows: [{id: 'z', name: 'Z', plans: [], limits: {stress: 1000}}], left: [{id: 'a', name: 'A', at: ago(1), img: 'https://pub-x.r2.dev/img_snk/a.webp', plans: [{plan: 'value', label: 'バリュー', line: 9000, minimumBuy: 5000}]}]}, []);
    assert.match(shown, /id="sheet-a"[^>]*><img class="sheet-img" src="https:\/\/pub-x\.r2\.dev\/img_snk\/a\.webp"/);
  }
  const statuses = new Map([['value', {
    shop: status(), empty: status({price: null, store: null, soldOut: true}), line: status({line: 19000, price: 20000}),
    fall: status({line: null, psa10: 40000, blocked: ['検索期待利益未達', '検索ROI未達']}), listed: status({reasons: ['利益条件', 'みんトレ掲載PSA10出品数 上限超え']}),
    rise: status({line: null, psa10: 60000, blocked: ['下落に弱い（…）']}), cheap: status({price: 12000}),
    kept: status({line: 18000, soldOut: true, psa9Loss: '損'}), pause: status(closed), over: status(closed), old: status(),
  }], ['priority', {kept: status({line: 25000})}]]);
  const left = departures.build(previous, {rows: [{id: 'stay'}]}, statuses, now, before), of = id => left.find(x => x.id === id);
  assert.deepEqual(left.map(x => x.id), ['shop', 'empty', 'line', 'fall', 'listed', 'gone', 'rise', 'cheap', 'kept', 'pause', 'over'], 'back on the table or too old: not listed');
  assert.deepEqual(of('shop'), {id: 'shop', name: 'カードshop', at: ago(0), plan: 'value', label: 'バリュー',
    why: '安い店がなくなった（カードラボ ¥24,800 → 今は 晴れる屋2 ¥30,000）', plans: [{plan: 'value', label: 'バリュー', line: 21000, minimumBuy: 17190}], price: 30000, store: '晴れる屋2状態A'});
  {
    const was = departures.build({storeSheet: {rows: [{...row('w'), plans: [{plan: 'value', stressAnnual: 80}, {plan: 'priority', stressAnnual: 95.5}]}]}}, {rows: []}, statuses, now);
    assert.equal(was[0].was, 95.5);
    assert.equal(departures.build({storeSheet: {rows: [], left: was}}, {rows: []}, statuses, now, was)[0].was, 95.5, 'kept for the headline order');
  }
  assert.equal(of('empty').why, '在庫のある店がなくなった'); assert.equal(of('empty').price, undefined);
  assert.equal(of('line').why, 'ギリギリラインが下がった（¥21,000 → ¥19,000）');
  assert.equal(of('cheap').why, '今の値段が対象買値の下限より安い（晴れる屋2 ¥12,000・下限 ¥17,190）');
  assert.equal(of('fall').why, '条件に届く買値がなくなった・利益が条件に届かない・PSA10 ¥50,000→¥40,000');
  assert.deepEqual([of('fall').plans, of('fall').closed], [undefined, ago(0)], 'no line means it is no longer a buying target');
  assert.equal(of('listed').why, 'PSA10の出品が多すぎる'); assert.equal(of('listed').plans, undefined, 'a reason of the card itself is not solved by a cheaper shop');
  assert.equal(of('rise').why, '条件に届く買値がなくなった・値下がりに弱い', 'a rise is not a reason');
  {
    // Owner 2026-12-31: a price of the day above the 30-day average is told as the reason.
    const high = departures.build({storeSheet: {rows: [row('high')]}}, {rows: []}, new Map([['value', {high: status({line: null, psa10: 60000, fairPrice: 48000, blocked: ['下落に弱い（…）']})}]]), now);
    assert.equal(high[0].why, '条件に届く買値がなくなった・値下がりに弱い・PSA10の今の値段（¥60,000）が適正価格（30日平均 ¥48,000）より高い');
  }
  assert.equal(of('gone').why, 'カードの一覧か、このプランの判定にない');
  assert.deepEqual(of('kept'), {id: 'kept', name: '1か月前', at: ago(30), plan: 'value', label: 'バリュー', why: '前の理由', plans: [
    {plan: 'priority', label: 'プライオリティ', line: 25000, minimumBuy: 17190}, {plan: 'value', label: 'バリュー', line: 18000, minimumBuy: 17190, psa9Loss: '損'}], price: 30000, store: '晴れる屋2状態A'},
    'line, price and plans are today\'s, never the ones of the day it left');
  assert.equal(of('pause').closed, ago(GRACE_DAYS - 1), 'the first day without a line is kept');
  // Owner 12-30「外れたになってるけど理由がない」: the reason a card stopped being a target is told apart from why it left the table.
  assert.deepEqual([of('pause').why, of('pause').end], ['x', '条件に届く買値がなくなった・利益が条件に届かない']);
  assert.equal(of('fall').end, undefined, 'left and closed at once: one reason'); assert.equal(of('kept').end, undefined, 'still a target');
  {
    const again = (row, cards) => departures.build({storeSheet: {rows: []}}, {rows: []}, new Map([['value', cards]]), now, [row])[0];
    const past = {id: 'p', name: 'P', at: ago(30), plan: 'value', label: 'バリュー', why: 'x', end: '前', closed: ago(GRACE_DAYS)};
    assert.deepEqual(again(past, {p: status()}), past, 'closed for good: the last reason stays and the card does not come back');
    assert.equal(again({...past, closed: ago(1)}, {p: status({reasons: ['みんトレ掲載PSA10出品数 上限超え']})}).end, 'PSA10の出品が多すぎる', 'worked out again while it may come back');
    const why = extra => again({...past, closed: ago(1)}, {p: status(extra)}).end;
    assert.equal(why({reasons: ['75日買取倍率・下限未達', '利益条件']}), '買取倍率が条件より低い');
    assert.equal(why({reasons: ['まだ名前のない条件', 'みんトレ掲載PSA10出品数 上限超え']}), 'PSA10の出品が多すぎる', 'the vague words stand only when nothing else is known');
    assert.equal(why({reasons: ['まだ名前のない条件']}), '条件から外れた');
    assert.equal(again({...past, end: undefined, why: '条件から外れた', at: ago(1), closed: ago(1)}, {p: status({reasons: ['75日買取倍率・下限未達']})}).end, '買取倍率が条件より低い', 'a vague first reason is told again');
    assert.equal(why({...closed, psa10: 41900, psa9High: 58149}), 'PSA9の値段（¥58,149）がPSA10（¥41,900）より高く、正しく判定できない');
    assert.deepEqual([again({...past, closed: ago(1)}, {p: status()})].map(x => [x.end, x.closed, x.plans.length]), [[undefined, undefined, 1]]);
  }
  assert.deepEqual(departures.build(null, {rows: []}, new Map(), now), []);
  // Owner 12-25: the table's arrivals are kept for a day like its departures.
  const came = {storeSheet: {rows: [{id: 'here'}], joined: [{id: 'morning', at: ago(.5)}, {id: 'yesterday', at: ago(1)}]}};
  assert.deepEqual(departures.joined(came, {rows: [{id: 'here'}, {id: 'new'}, {id: 'back'}, {id: 'blink'}, {id: 'morning'}]}, now, [{id: 'back', at: ago(3)}, {id: 'blink', at: ago(.2)}]),
    [{id: 'new', at: ago(0)}, {id: 'back', at: ago(0), last: '2026-12-21'}, {id: 'morning', at: ago(.5)}], 'away for less than a day is not an arrival');
  assert.deepEqual(departures.joined(null, {rows: [{id: 'a'}]}, now), [], 'nothing to compare with: not everything is new');
  const seedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-seed-'));
  fs.mkdirSync(path.join(seedRoot, 'work')); fs.writeFileSync(path.join(seedRoot, 'work/sheet-departures-seed.json'), '[{"id":"seed"}]');
  assert.deepEqual(departures.earlier(seedRoot, {storeSheet: {rows: []}}), [{id: 'seed'}], 'the first run starts from the saved digests');
  assert.deepEqual(departures.earlier(seedRoot, {storeSheet: {left: []}}), [], 'and never again');
  fs.rmSync(seedRoot, {recursive: true});
  for (const entry of JSON.parse(fs.readFileSync(path.join(__dirname, 'sheet-departures-seed.json'), 'utf8'))) assert.ok(entry.id && entry.name && entry.why && Date.parse(entry.at) > 0);
}
console.log('PASS store sheet: stricter cap, out-of-stock kept, PSA10 caution, display only');
