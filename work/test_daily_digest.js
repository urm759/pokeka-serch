// Daily buying digest: small summary of the formal URLs, day-over-day changes against the previous
// Japan calendar day, and a phone page that only reads it. Fixtures only; no requests.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const vm = require('node:vm');
const { build: buildDigest, jstDate } = require('./build_daily_digest');
const build = (root, now) => buildDigest(root, now, (_root, at, baseline, reportPrices) => {
  const entries = Object.entries(reportPrices.get('value') || {});
  return entries.length ? [{id:'fixture-value', originalUrl:'/?psaPlan=value', plan:{purchaseMin:0}, rows:[],
    prices:Object.fromEntries(entries.map(([id, buys]) => [id, Object.fromEntries(buys.map(buy => [buy, []]))])),
    storeSheetLimits:Object.fromEntries(entries.map(([id]) => [id, {cap:18000}]))}] : [];
});
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
fs.mkdirSync(path.join(root, 'data'));
const row = (id, qualified, extra = {}) => ({ id, name: `カード${id} SAR [SV9 001/100](拡張パック「テスト」)`, qualified, reasons: qualified ? [] : ['利益条件'], buy: 20000, profit: 6000, roi: 24, annual: 41.25, go: '価格次第', priority: Number(id.replace(/\D/g, '')),
  metrics: { purchase: { price: 20000, source: 'トレカキャンプ状態A', url: 'https://torecacamp-pokemon.com/products/x', fresh: true, priceObservedAt: '2026-11-24T01:00:00Z' }, decision: { operationalLimit: 18000, verdict: '価格次第' } }, ...extra });
const audit = rows => ({ at: '2026-11-24T01:00:00Z', profiles: [{ urlOnly: { id: 'B', reportName: '条件プライオリティ', originalUrl: 'https://urm759.github.io/pokeka-serch/?psaPlan=value', rows } }],
  pendingDepartures: [{ id: 'pk-3', profile: 'B', reasons: ['在庫なし'] }] });
const put = rows => fs.writeFileSync(path.join(root, 'data/priority-search-profile-audit.json'), JSON.stringify(audit(rows)));
const read = () => JSON.parse(fs.readFileSync(path.join(root, 'data/daily-digest.json'), 'utf8'));

// A separate display map must never feed back into the selected rows or publish buyback quotes.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-sell-'));
  fs.mkdirSync(path.join(dir, 'data'));
  const write = (name, value) => fs.writeFileSync(path.join(dir, 'data', name+'.json'), JSON.stringify(value));
  const at = '2026-11-24T01:00:00Z', now = Date.parse(at);
  const cases = [
    ['slow', 10, 1, 6], ['strong', 30, 3, 16], ['fast', 12, 9, 40],
    ['none', 8, 0, 0], ['month', 8, 0, 8], ['below', 38, 9, 20],
    ['unknown', 8, 0, null], ['inexact', 10, 1, 1], ['other', 10, 1, 2]
  ];
  const cards = cases.map(([id,,p10tv7,p10tv30]) => ({id, identityKey:id, snkPsa10Price:60000, p10tv7, p10tv30}));
  const shop = (identity, price, last=at) => ({identity, periods:{7:[price, 1, last]}});
  const personal = () => [{id:'user-value', rows:cards.slice(0,-1).map(c => row(c.id,true))}];
  write('priority-search-profile-audit', audit([]));
  const before = buildDigest(dir, now, personal);
  write('pokemon-cards', cards);
  write('mintore-listing-summary', {version:1, source:'MINTORE', scope:'provider-listed-psa10-and-clean-v1',
    catalogHash:require('node:crypto').createHash('sha256').update(JSON.stringify(cards)).digest('hex'),
    receipts:[[at]], cards:Object.fromEntries(cases.map(([id,n]) => [id, [[n,0,id==='inexact'?0:1]]]))});
  write('buyback-observation-summary', {cards:{
    strong:{a:shop('strong',51000),b:shop('strong',56789)},
    slow:{a:shop('slow',51000),b:shop('slow',50999),old:shop('slow',56789,'2026-11-17T00:59:59Z'),
      future:shop('slow',56789,'2026-11-25T01:00:00Z'),wrong:shop('other',56789)}
  }});
  const {sellCautions: marks, ...after} = buildDigest(dir, now, personal);
  assert.deepEqual(after.profiles, before.profiles);
  assert.deepEqual(after.current, before.current);
  assert.deepEqual(marks.slow, {stockDays:70,strongShops:0,warning:'出品10件・7日の取引1件・相場の9割以上で買う店 0店（確かめた店2店）'});
  assert.deepEqual(marks.strong, {stockDays:70,strongShops:1,warning:null}, 'one shop at 90% or more is enough');
  assert.deepEqual(marks.fast, {stockDays:9,strongShops:0,warning:null});
  assert.equal(marks.none.stockDays, null);
  assert.equal(marks.none.warning, null, 'no confirmed shop: buyback unknown is not weak');
  assert.deepEqual(marks.month, {stockDays:30,strongShops:0,warning:null});
  assert.deepEqual(marks.below, {stockDays:30,strongShops:0,warning:null}, 'round only after the threshold check');
  assert.deepEqual(Object.keys(marks), ['slow','strong','fast','none','month','below']);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'data/daily-digest.json'),'utf8'), /56789|51000|50999|bestRatio|identityKey/);
  const separate = require('./build_daily_digest').sellCautions(dir, {
    storeSheet:{rows:[{id:'slow'}]}, profiles:[{id:'user-value',challenge:{candidates:[{id:'none'}]}}],
    aiPicks:{picks:[{id:'month'}], waits:[{id:'strong'}]}
  }, now);
  assert.deepEqual(separate, {slow:marks.slow, none:marks.none, month:marks.month, strong:marks.strong});
  fs.rmSync(dir, {recursive:true, force:true});
}

assert.equal(jstDate(Date.parse('2026-11-23T14:59:59Z')), '2026-11-23');
// Specified-condition URLs share the report name, so the digest names them apart.
{ const r = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-name-')); fs.mkdirSync(path.join(r, 'data'));
  fs.writeFileSync(path.join(r, 'data/priority-search-profile-audit.json'), JSON.stringify({ profiles: [{ urlOnly: { id: 'V-x', reportName: '条件バリュー', rows: [] } }, { urlOnly: { id: 'V-x-specified', reportName: '条件バリュー', rows: [] } }] }));
  assert.deepEqual(build(r).profiles.map(p => p.name), ['条件バリュー', '条件バリュー（指定条件）']); fs.rmSync(r, { recursive: true, force: true }); }
assert.equal(jstDate(Date.parse('2026-11-23T15:00:00Z')), '2026-11-24', 'JST midnight starts the next day');

// Day 1 (JST 11-24): no previous day yet, so no changes are claimed.
put([row('pk-1', true), row('pk-2', true), row('pk-3', true)]);
let d = build(root, Date.parse('2026-11-23T16:00:00Z'));
assert.equal(d.date, '2026-11-24'); assert.equal(d.baseline, null);
assert.equal(d.profiles[0].count, 3); assert.equal(d.profiles[0].previousCount, null);
assert.deepEqual(d.profiles[0].gained, []); assert.deepEqual(d.profiles[0].lost, []);
const c = d.profiles[0].candidates[0];
assert.equal(c.id, 'pk-3', 'sorted by the audit priority');
assert.equal(c.name, 'カードpk-3 SAR [SV9 001/100]', 'set description trimmed for the phone');
assert.deepEqual([c.buy, c.store, c.cap, c.profit, c.annual, c.fresh], [20000, 'トレカキャンプ状態A', 18000, 6000, 41.3, true]);
assert.equal(c.roi, 24);
assert.equal(d.storeSheet.rows[0].plans[0].roi, 24);
const challengeConfig = require('../data/challenge-tier-config.json');
assert.deepEqual(d.challengeRules, {share: challengeConfig.challengeShare,
  cardShare: challengeConfig.challengeCardPct, plans: challengeConfig.plans});
put([
  row('pk-1', true, {buy: 21000, onlineEconomics: {buy: 20000, profit: 7000, roi: 28}}),
  row('pk-2', true, {buy: 21000}),
]);
const priced = build(root, Date.parse('2026-11-23T16:00:00Z'));
assert.equal(priced.profiles[0].candidates.find(r => r.id === 'pk-1').profit, 6000);
assert.deepEqual(priced.storeSheet.rows.map(({plans: [p]}) => [p.buy, p.profit, p.roi]), [
  [20000, 7000, 28], [20000, null, null],
]);
// Later the same day: still compared with nothing (the previous day), even if the list changed.
put([row('pk-1', true), row('pk-2', true), row('pk-3', false), row('pk-4', true)]);
d = build(root, Date.parse('2026-11-24T10:00:00Z'));
assert.equal(d.baseline, null);

// Day 2 (JST 11-25): compared with the last state of 11-24 (pk-1, pk-2, pk-4).
put([row('pk-1', true), row('pk-2', false), row('pk-5', true)]);
d = build(root, Date.parse('2026-11-24T16:00:00Z'));
assert.equal(d.baseline.date, '2026-11-24');
assert.equal(d.profiles[0].previousCount, 3);
assert.deepEqual(d.profiles[0].gained.map(x => x.id), ['pk-5']);
assert.deepEqual(d.profiles[0].lost.map(x => [x.id, x.reasons]), [['pk-4', []], ['pk-2', ['利益条件']]], 'listed in the previous day priority order');
// Later on day 2 the baseline stays 11-24.
d = build(root, Date.parse('2026-11-25T09:00:00Z'));
assert.equal(d.baseline.date, '2026-11-24');
assert.deepEqual(read().profiles[0].gained.map(x => x.id), ['pk-5']);
assert.equal(d.llmCalls, 0); assert.equal(d.sourceRequests, 0);
assert(fs.statSync(path.join(root, 'data/daily-digest.json')).size < 100000, 'stays small');
// Old four-profile digests have no personal baseline. A missing listing can later explain a departure.
const personal = rows => () => [{id:'user-value', reportName:'マイ条件・バリュー', rows}];
const ownRateEconomics = {hitRate:0.6, lowerGradeNet:20000, riskMultiplier:1, buy:20000, fee:6000, marketplacePsa10Net:40000};
let user = buildDigest(root, Date.parse('2026-11-25T09:30:00Z'), personal([row('pk-9', true, {ownRateEconomics})])).profiles.at(-1);
assert.deepEqual(user.candidates[0].ownRateEconomics,ownRateEconomics);
assert.equal(user.candidates[0].profit,6000);
assert.equal(user.previousCount, null);
user = buildDigest(root, Date.parse('2026-11-25T16:00:00Z'), personal([
  row('pk-9', false, {reasons:['みんトレ掲載PSA10出品数・上限超過']}), row('pk-6', true, {
    buy: 15500, stockWatch: true, metrics: { purchase: { ...c, price: 20000, source: c.store, available: false } },
    psa9Loss: 'PSA9 なら 約−5,920円（買値の22.4%・推定）'
  }), row('pk-1', true)
])).profiles.at(-1);
assert.equal(user.previousCount, 1);
assert.deepEqual(user.gained.map(c => c.id), ['pk-6','pk-1']);
assert.deepEqual(user.lost.map(c => [c.id, c.reasons]), [['pk-9', ['みんトレ掲載PSA10出品数・上限超過']]]);
const stockWatch = user.candidates[0];
assert.deepEqual(stockWatch,user.gained[0]);
assert.deepEqual([stockWatch.stockWatch,stockWatch.referenceBuy,stockWatch.buy,stockWatch.url,stockWatch.fresh,stockWatch.priceAt],
  [true,true,15500,null,false,null]);

// A formal departure may disappear from the short profile rows while the full audit still has the evidence.
put([row('pk-15', true)]);
build(root, Date.parse('2026-11-26T10:00:00Z'));
const departedAt = '2026-11-27T02:01:00Z';
const savedAudit = audit([]);
savedAudit.pendingDepartures = [{ id: 'pk-15', profile: 'B', firstObservedAt: departedAt,
  after: {exclusions: ['利益条件']}, departureAudit: {directFailures: ['利益条件']} }];
fs.writeFileSync(path.join(root, 'data/priority-search-profile-audit.json'), JSON.stringify(savedAudit));
fs.mkdirSync(path.join(root, 'work'));
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({transitionLog: [
  {id: 'pk-15', profile: 'other', e: 'out', at: departedAt, name: '別条件'},
  {id: 'pk-15', profile: 'B', e: 'out', at: '2026-11-26T01:00:00Z', name: '別の出入り'},
  {id: 'pk-15', profile: 'B', e: 'out', at: departedAt, name: '保存されたカード名'},
]}));
for (const at of ['2026-11-27T03:00:00Z', '2026-11-27T09:00:00Z']) {
  assert.deepEqual(build(root, Date.parse(at)).profiles[0].lost,
    [{id: 'pk-15', name: '保存されたカード名', reasons: ['利益条件']}]);
}

const trackedAudit = audit([]);
trackedAudit.at = '2026-11-27T02:02:00Z';
trackedAudit.profiles[0].urlOnly.urlHash = 'tracked';
fs.writeFileSync(path.join(root, 'data/priority-search-profile-audit.json'), JSON.stringify(trackedAudit));
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}],
  transitionLog:[{id:'pk-15',profile:'B',e:'out',at:departedAt,reasons:['国内PSA9比率','在庫なし','別の理由']}],
}));
assert.deepEqual(build(root, Date.parse(trackedAudit.at)).profiles[0].lost[0].shortReasons,
  ['PSA9の比率','在庫切れ','別の理由']);
// 4-J AU: the saved before/after inputs say how far PSA9 / PSA10 moved (display only).
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}],
  transitionLog:[{id:'pk-15',profile:'B',e:'out',at:departedAt,reasons:['国内PSA9比率']}],
  pendingDepartures:[{id:'pk-15',profile:'B',firstObservedAt:departedAt,
    before:{psa10:68000,psa9:{price:18850,measurementType:'aggregate'}},
    after:{psa10:48500,psa9:{price:18149,measurementType:'aggregate'},exclusions:['国内PSA9比率']}}],
}));
const moved = build(root, Date.parse(trackedAudit.at)).profiles[0].entry.recentDepartures[0];
assert.deepEqual(moved.psa9Move, {before:18850, after:18149, pct:-3.7, aggregate:true, narrow:true});
assert.deepEqual(moved.psa10Move, {before:68000, after:48500, pct:-28.7});
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}],
  transitionLog:[{id:'pk-15',profile:'B',e:'out',at:departedAt}],
  pendingDepartures:[{id:'pk-15',profile:'B',firstObservedAt:departedAt,
    before:{psa10:68000,psa9:{price:18850,measurementType:'aggregate'}},
    after:{psa10:68000,psa9:{price:18149,measurementType:'aggregate'},exclusions:['国内PSA9比率','利益条件']}}],
}));
assert.deepEqual(build(root, Date.parse(trackedAudit.at)).profiles[0].entry.recentDepartures[0].psa9Move,
  {before:18850, after:18149, pct:-3.7, aggregate:true}, 'not "narrow" when another condition also failed');
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}],
  transitionLog:[{id:'pk-15',profile:'B',e:'out',at:departedAt,reasons:['利益条件']}],
  pendingDepartures:[{id:'pk-15',profile:'B',firstObservedAt:departedAt,
    before:{psa10:68000,psa9:{price:18850}},after:{psa10:66000,psa9:{price:15000},exclusions:['利益条件']}}],
}));
const quiet = build(root, Date.parse(trackedAudit.at)).profiles[0].entry.recentDepartures[0];
assert.equal(quiet.psa9Move, undefined, 'PSA9 moves are shown only when the PSA9 ratio was a reason');
assert.equal(quiet.psa10Move, undefined, 'PSA10 moves under 10% are not shown');
// Owner 12-16: say which shop / market price moved, so a temporary drop-out can be told apart.
const shopSide = (price, source, buyback, reasons) => ({psa10:39499, purchase:{price, source},
  buyback:buyback.map(p => ({price:p, adoptable:true})).concat({price:99999, adoptable:false}), decision:{reasons}});
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}],
  transitionLog:[{id:'pk-15',profile:'B',e:'out',at:departedAt,reasons:['利益条件']}],
  pendingDepartures:[{id:'pk-15',profile:'B',firstObservedAt:departedAt,
    before:shopSide(14800,'トレカキャンプ状態A',[35000,34500],['¥13,000以下なら再判定']),
    after:{...shopSide(14800,'トレカキャンプ状態A',[33000,34000],['¥12,000以下なら再判定']),exclusions:['利益条件']}}],
}));
const profitOut = build(root, Date.parse(trackedAudit.at)).profiles[0];
assert.deepEqual(profitOut.entry.recentDepartures[0].causes, [{kind:'exit', before:34750, after:33500, pct:-3.6}]);
assert.equal(profitOut.entry.recentDepartures[0].narrow, true, 'profit was the only reason and the buyback moved under 5%');
assert.deepEqual(profitOut.lost[0].causes, profitOut.entry.recentDepartures[0].causes);
assert.equal(profitOut.lost[0].narrow, true);
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}],
  transitionLog:[{id:'pk-15',profile:'B',e:'out',at:departedAt,reasons:['利益条件','国内PSA9比率']}],
  pendingDepartures:[{id:'pk-15',profile:'B',firstObservedAt:departedAt,
    before:shopSide(20800,'magi状態A',[35000],['運用上限の平滑値を反映']),
    after:{...shopSide(27000,'晴れる屋2状態A',[35000],['運用上限の平滑値を反映','価格安定性30点未満']),exclusions:['利益条件','国内PSA9比率']}}],
}));
const shopOut = build(root, Date.parse(trackedAudit.at)).profiles[0].entry.recentDepartures[0];
assert.deepEqual(shopOut.causes, [{kind:'buy', before:20800, after:27000, pct:29.8, from:'magi', to:'晴れる屋2'},
  {kind:'decision', label:'値動きが不安定', detail:'価格安定性30点未満'}]);
assert.equal(shopOut.narrow, undefined);
// A condition with no departure record of its own borrows the same card's record from another condition.
fs.writeFileSync(path.join(root, 'work/search-profile-targets.json'), JSON.stringify({at:trackedAudit.at,
  profiles:[{id:'B',urlHash:'tracked',entryPending:{}}], transitionLog:[],
  pendingDepartures:[{id:'pk-15',profile:'other',firstObservedAt:departedAt,
    before:shopSide(14800,'トレカキャンプ状態A',[35000,34500],[]),
    after:shopSide(14800,'トレカキャンプ状態A',[33000,34000],[])}],
}));
assert.deepEqual(build(root, Date.parse(trackedAudit.at)).profiles[0].lost[0].causes, [{kind:'exit', before:34750, after:33500, pct:-3.6}]);
assert.equal(build(root, Date.parse(trackedAudit.at) + 4 * 86400000).profiles[0].lost[0]?.causes, undefined, 'old records are not borrowed');

// A missing audit fails loudly (the builder hook only warns, never blocks the formal audit).
fs.rmSync(path.join(root, 'data/priority-search-profile-audit.json'));
assert.throws(() => build(root), /formal profile audit missing/);
fs.rmSync(root, { recursive: true, force: true });

// Wiring and the phone page.
const builder = fs.readFileSync(path.join(__dirname, 'build_priority_search_targets.js'), 'utf8');
assert.match(builder, /try\{require\('\.\/build_daily_digest'\)\.build\(root,Date\.parse\(at\),undefined,storeSheetLimits\);\}catch\(error\)\{console\.warn/);
const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
assert.match(page, /fetch\('\.\/data\/daily-digest\.json\?ts='/);
// The parity test checks individual card chips. The digest legend keeps yellow and grey distinct.
{
  assert.match(page, /--down:#8a5a00;--loss:#b3261e/, 'falling prices are yellow (caution), not red');
  assert.match(page, /\.chip\.check\{background:var\(--caution-bg\);color:var\(--down\)\}\.chip\.info\{background:var\(--line\)/);
  for (const text of ['正式条件のみ', '挑戦枠']) assert.match(page, new RegExp('<span class="chip info"[^>]*>' + text), text + ' is grey information');
}
// Owner 12-16: a card that left a my-condition list but is still a formal candidate says so (display only).
{
  const body = page.slice(page.indexOf('var FORMAL_IDS'), page.indexOf('function profileSection'));
  const formalMark = new Function(body + 'return {formalMark, set:v=>{FORMAL_IDS=v;}};')();
  formalMark.set(new Set(['pk-23008']));
  assert.equal(formalMark.formalMark('pk-23008', {id: 'user-value'}), '正式条件では候補');
  assert.equal(formalMark.formalMark('pk-1', {id: 'user-value'}), '', 'not a formal candidate');
  assert.equal(formalMark.formalMark('pk-23008', {id: 'V-median-main-20261111'}), '', 'formal lists need no mark');
// シンソクの PSA9 売値で割ると120%を超える候補だけに印。3日より古い値・値のないカードは使わない（12-17・表示だけ）。
{
  const {markShinsokuPsa9} = require('./build_daily_digest');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-shinsoku-'));
  fs.mkdirSync(path.join(root, 'data'));
  const now = Date.parse('2026-12-17T01:00:00Z');
  const write = observedAt => fs.writeFileSync(path.join(root, 'data/shinsoku-psa9-reference.json'),
    JSON.stringify({observedAt, cards: {'pk-1446': {price: 26500}, 'x-110938': {price: 7300}}}));
  const digestOf = () => ({profiles: [{id: 'user-value', candidates: [{id: 'pk-1446', buy: 35000}, {id: 'x-110938', buy: 7980}, {id: 'pk-none', buy: 9000}],
    challenge: {candidates: [{id: 'pk-1446', buy: 33000}]}}]});
  write('2026-12-16T20:19:05Z');
  let d = digestOf(); markShinsokuPsa9(root, d, now);
  assert.deepEqual(d.profiles[0].candidates[0].shinsokuPsa9, {price: 26500, pct: 132.1});
  assert.equal(d.profiles[0].candidates[1].shinsokuPsa9, undefined, '109% is inside the ratio line');
  assert.equal(d.profiles[0].candidates[2].shinsokuPsa9, undefined, 'no shop price, no mark');
  assert.deepEqual(d.profiles[0].challenge.candidates[0].shinsokuPsa9, {price: 26500, pct: 124.5});
  write('2026-12-13T20:00:00Z');
  d = digestOf(); markShinsokuPsa9(root, d, now);
  assert.equal(d.profiles[0].candidates[0].shinsokuPsa9, undefined, 'older than 3 days is not used');
}
  assert.match(page, /if\(!\/\^user-\/\.test\(e\[0\]\)&&Array\.isArray\(e\[1\]\)\)e\[1\]\.forEach/, 'formal ids come from the full current lists, not the 30-card excerpt');
}
// Bookmark and home-screen icons: linked from the page and present as local PNG files.
for (const [rel, file] of [['icon', 'digest-icon-32.png'], ['apple-touch-icon', 'digest-touch-icon.png']]) {
  assert.match(page, new RegExp(`<link rel="${rel}" href="\\./assets/${file.replace('.', '\\.')}"`), `${rel} link`);
  assert.deepEqual([...fs.readFileSync(path.join(__dirname, '../assets', file)).subarray(1, 4)], [0x50, 0x4e, 0x47], `${file} is a PNG`);
}
assert.match(page, /var esc=function/); assert.match(page, /safeUrl=function\(u\)\{try\{var x=new URL\(u\);return \/\^https:\$\//, 'only https links');
assert.deepEqual([...page.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match => match[1]),
  ['./personal-sync.js?v=3'], 'only the same-origin sync script is loaded');

{
  const {load} = require('./audit_search_profit_consistency');
  const url = require('./digest-user-profiles.json').find(profile => profile.id === 'user-priority').url;
  const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
  const {psa9LossReference} = load(app, '2026-12-14T00:00:00Z', {url});
  const card = {psa10: 150000, psa9Audit: {value: 148000, estimated: false, measurementType: 'aggregate'}};
  const result = psa9LossReference(card, 90000);
  assert.ok(result.line.includes('+4,253円'));
  assert.match(result.detail, /PSA9売価 120,000円/);
  assert.equal(card.psa9Audit.value, 148000, 'PSA9 warnings still read the unmodified aggregate');
  assert.ok(psa9LossReference({...card, psa10: null}, 90000).line.includes('+29,453円'));
}


// 12-01: the one-shop note must pass the overseas publication guard (gapPct is reserved there).
{
  const guard = require('./enforce_overseas_publication');
  const {publicSingleShop} = require('./digest_user_profiles');
  const inApp = {source: '晴れる屋2', price: 60000, mintore: 43800, gapPct: 37};
  assert.ok(guard.privateLeaks({profiles: [{rows: [{singleShop: inApp}]}]}).length, 'the in-app field name is the one the guard blocks');
  const row = {profiles: [{rows: [{singleShop: publicSingleShop(inApp)}]}]};
  assert.deepEqual(guard.privateLeaks(row), []); assert.deepEqual(guard.priceLeaks(row), []);
  assert.equal(JSON.stringify(publicSingleShop(inApp)), JSON.stringify({source: '晴れる屋2', price: 60000, mintore: 43800, mintoreDiffPct: 37}));
  assert.match(page, /x.mintoreDiffPct/, 'the phone page reads the published name');
  // The short badge retains the rates and profit estimates in its title.
  assert.match(page, /\.badge\.eye\{background:#7c3aed/);
  assert.match(page, /t\.eye\?'PSA10率 '\+\(Number\.isFinite\(t\.nowRate\)\?'今 '/);
  // Daily report layout (owner request 2026-12-05, 4-J AF/AI): name, newspaper order, and colors that always carry a word or mark.
  assert.match(page, /<h1>ポケカ日報<\/h1><div class="sub">今日の相場と仕入れ<\/div>/);
  assert.match(page, /warningChip\('stale','価格が古い/);
  assert.match(page, /chip good">✓ 上限以下/);
  assert.match(page, /var LARGE_PSA9_LOSS_PCT=50;/);
}
const listeners = {};
const background = {open:false};
let scrolled;
const target = (id, parent) => ({closest:()=>parent, scrollIntoView(){scrolled={id,open:parent?.open};}});
const listen = id => ({addEventListener(type, handler){listeners[id+type]=handler;}});
const elements = {meta:{}, list:listen('list'), 'plan-user-value':target('plan-user-value',background), 'digest-toc':target('digest-toc',null),
  storeSheetFilter:{...listen('search'),value:''}, storeSheetNew:{...listen('new'),setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];}},
  storeSheetFar:{open:false}, storeSheetNone:{hidden:true}};
elements['sheet-'+stockWatch.id]={closest:selector=>selector==='#storeSheetFar'?elements.storeSheetFar:null,
  scrollIntoView(){scrolled={id:'sheet-'+stockWatch.id,open:elements.storeSheetFar.open};}};
const planningFold={open:false};
elements.planning={id:'planning',closest:()=>null,querySelector:()=>planningFold,
  scrollIntoView(){scrolled={id:'planning',open:planningFold.open};}};
const rows = [['通常',false,'storeSheetList'],['新着・遠い',true,'storeSheetFarList']].map(([name,newlyAdded,id])=>({
  parentNode:{id}, getAttribute:()=>name, hasAttribute:()=>newlyAdded, hidden:false,
}));
const location = {hash:'#store-sheet',pathname:'/digest.html',search:'?test=1'};
let replacedUrl;
const profile = {...user, url:'https://example.com/?psaPlan=value&lock=147',plan:{lockDays:147},
  gained:[...user.gained,user.gained[0]],
  lost:[{id:'departed',name:'外れたカード',shortReasons:['PSA9の比率']},{id:'departed3',name:'外れたカード3',reasons:['利益条件'],narrow:true,causes:[{kind:'exit',before:34750,after:33500,pct:-3.6}]}],
  entry:{recentDepartures:[{id:'departed',name:'外れたカード',reasons:['国内PSA9比率'],
    psa9Move:{before:18850,after:18149,pct:-3.7,aggregate:true,narrow:true},psa10Move:{before:68000,after:48500,pct:-28.7}},
    {id:'departed2',name:'外れたカード2',reasons:['利益条件'],narrow:true,causes:[{kind:'exit',before:34750,after:33500,pct:-3.6},
      {kind:'buy',before:20800,after:27000,pct:29.8,from:'magi',to:'晴れる屋2'},{kind:'decision',label:'値動きが不安定',detail:'価格安定性30点未満'}]}],pendingCount:0},
  candidates:[...user.candidates,{id:'legacy',name:'旧JSON参考',buy:13000},
    {id:'warn',name:'大きな損 SR[SM9 107/095]',buy:12000,psa9Loss:'PSA9 なら 約−7,200円（買値の60%・推定）',shinsokuPsa9:{price:9000,pct:133.3}}],
  challenge:{count:2,url:'https://example.com/?psaPlan=value&challenge=1',candidates:[{id:'trial',eye:true,required:0.8},{id:stockWatch.id,eye:true,required:0.8}],answer:{pending:0,settled:0,missing:0}}};
let resolveMarketSource;
const marketSourceModule = new Promise(resolve => { resolveMarketSource = resolve; });
const pageScript = page.match(/<script>([\s\S]*)<\/script>/)[1];
vm.runInNewContext(pageScript.replace("import('./market-source-freshness.mjs')", 'marketSourceModule'), {
  URL,
  marketSourceModule,
  location, history:{replaceState(_state,_title,url){replacedUrl=url;}},
  document:{getElementById:id=>elements[id],querySelectorAll:selector=>['.sheet-group','.use-divider'].includes(selector)?[]:rows},
  fetch:async url=>{
    assert.match(url,/^\.\/data\/daily-digest\.json\?ts=/);
    return {ok:true,json:async()=>({
      date:'2026-12-08',generatedAt:'2026-12-08T01:00:00Z',baseline:{date:'2026-12-07'},
      profiles:[profile,{id:'user-priority',name:'マイ条件・プライオリティ',count:0,plan:{lockDays:91}}],
      challengeRules:{share:11,cardShare:4,plans:['value','priority']},
      magi:{held:true},
      sellCautions:{warn:{stockDays:70,strongShops:0,warning:'出品10件・7日の取引1件・相場の9割以上で買う店 0店（確かめた店2店）'},
        'no-sheet':{stockDays:null,strongShops:0,warning:'出品2件・7日の取引0件・相場の9割以上で買う店 0店（確かめた店1店）'}},
      market:{stale:true,periods:[{days:7}],candidates:{profiles:{}},groups:{}},
      aiPicks:{note:"言語モデルは使わず、候補から自動選定。",picks:[{id:"trial",name:"注目カード",buy:8400,cap:9000,rate:0.8},{id:"no-sheet",name:"早見表外",buy:8000,cap:8000,rate:0.8}]},
      storeSheet:{rows:[{id:'trial',name:'挑戦カード',cap:7000,risks:['挑戦枠のみ'],limits:{store:9600},plans:[{plan:'value',label:'バリュー',limits:{store:9600,stress:10000}},{plan:'priority',label:'プライオリティ',limits:{store:12000,stress:13000}}]},{id:'warn',name:'大きな損 SR[SM9 107/095]',reach:false,buy:25000,psa9LossWarning:62,shinsokuPsa9:{price:9000,pct:183.3},limits:{store:13000,online:12000,stress:16500}},
        {id:stockWatch.id,name:'新着・遠い',reach:false,limits:{store:9000}}]},
      psa10RateRef:{cards:{warn:['SM・SR',0.63,20]}}
    })};
  }
});
setImmediate(async ()=>{
  const rendered=elements.list.innerHTML;
  const sellChip='<span class="chip check" data-card-warning="sell" title="出品10件・7日の取引1件・相場の9割以上で買う店 0店（確かめた店2店）">売れ行き遅い（在庫70日分）</span>';
  const visibleSheet=rendered.match(/<div id="storeSheetList">([\s\S]*?)<\/ul><\/div><\/div>/)[1];
  // A crowded card shows the lower-ranked warnings as plain text, still outside the fold.
  const marks=html=>html.replaceAll(' plain"','"');
  assert.ok(marks(visibleSheet.match(/<li id="sheet-warn".*?<\/li>/)[0].split('<details')[0]).includes(sellChip));
  assert.ok(marks(rendered.match(/data-digest-card="warn".*?<\/li>/)[0].split('<div class="row">')[0]).includes(sellChip));
  assert.match(rendered, /早見表外[^]*?<span class="chip check" data-card-warning="sell" title="出品2件・7日の取引0件・相場の9割以上で買う店 0店（確かめた店1店）">売れ行き遅い（売れていない）<\/span><\/div><details class="ai-reason">/);
  assert.equal(rendered.match(/売れ行き遅い/g).length,3);
  assert.equal(rendered.match(/data-digest-card="pk-6"/g).length,1,'gained, challenge and ordinary lists share one card row');
  assert.equal(rendered.match(/参考買値 <b>¥15,500<\/b><\/span>/g).length,1);
  assert.match(rendered,/旧JSON参考.*参考買値 <b>¥13,000<\/b>/);
  assert.match(rendered,/購入 <b><a href="https:\/\/torecacamp-pokemon.com\/products\/x"/);
  assert.match(rendered,/⚠ PSA9の損が大きい/);
  assert.match(rendered,/<span class="chip check(?: plain)?" data-card-warning="shopPsa9">店のPSA9が安い（シンソク 9,000円・比率 183%）<\/span>/,'the sheet checks the ratio at the printed store line');
  assert.match(rendered,/<span class="chip check" data-card-warning="departureNarrow">ぎりぎり<\/span>PSA9（集計値） ¥18,850→¥18,149（-3\.7%） ・ PSA10 ¥68,000→¥48,500（-28\.7%）/);
  assert.match(rendered,/ぎりぎり＝PSA9 や買取などの値が5%以内動いただけで/);
  assert.match(rendered,/外れたカード2<\/a> ・ 利益条件 ・ <span class="chip check" data-card-warning="departureNarrow">ぎりぎり<\/span>買取の中央 ¥34,750→¥33,500（-3\.6%） ・ 素体の最安 ¥20,800（magi）→¥27,000（晴れる屋2）（\+29\.8%） ・ 値動きが不安定（価格安定性30点未満）/);
  assert.match(rendered,/大きな損 SR 107\/095/);
  assert.match(rendered,/psaPlan=value&amp;lock=147&amp;card=warn/);
  assert.match(rendered.match(/data-digest-card="warn"[\s\S]*?<\/li>/)[0],/class="chip check(?: plain)?" data-card-warning="lowRate"[^>]*>⚠ PSA10取得率が低い種類/);
  // 利用者 12-24「見方のページあるなら説明載せる必要ない」：意味の説明は guide.html だけに置く。
  assert.doesNotMatch(rendered,/<summary>説明<\/summary>|青＝/);
  assert.match(rendered, /<section class="capacity" id="capacity"><h2>提出の配分（簡易計算）<\/h2>.*<details class="formal"( open)?><summary>返却予定<\/summary><section id="return-season".*上がりやすい時期/);
  const returns = rendered.match(/<section id="return-season"[\s\S]*?<\/section>/)[0];
  assert.match(returns,/返却 <b>4月下旬<\/b>.*売り出し <b>5月上旬〜中旬<\/b>/);
  assert.match(returns,/<div class="name">プライオリティ<small>（PSAの納期 約84日）<\/small><\/div>/);
  assert.doesNotMatch(rendered, /user-xp|\bXP\b|エクスプレス/);
  assert.doesNotMatch(returns,/<details|答え合わせ前/);
  assert.doesNotMatch(returns,/[%¥％]|\d円/);
  const foreground=rendered.slice(0,rendered.indexOf('<details class="digest-background">'));
  assert.ok(foreground.indexOf('magi の取得が止まっています') < foreground.indexOf('id="store-sheet"'));
  assert.match(foreground, /id="store-sheet" class="store-sheet"><h2>店頭用の上限早見表/);
  assert.match(foreground, /資金の11%まで・1枚4%まで（バリュー／プライオリティ）/);
  assert.match(foreground, /challenge=1&amp;card=trial[^>]*>挑戦カード.*目利きしだい.*挑戦枠のみ.*¥10,000/);
  assert.match(foreground, /PSA9の損が大きい.*ギリギリ/);
  const toc=foreground.match(/<nav id="digest-toc".*?<\/nav>/)[0];
  // Owner 12-18: the submission calculator keeps its own contents entry (「簡易計算がなくなってる」).
  assert.match(toc, /#headline">見出し<\/a><a href="#store-sheet">早見表<\/a><a href="#capacity">提出の配分（簡易計算）.*#planning.*#ai-picks.*#plan-user-value/);
  assert.match(foreground, /id="headline".*id="store-sheet".*id="capacity".*id="return-season".*id="ai-picks"/);
  assert.match(foreground.match(/<section id="headline".*?<\/section>(<section[^>]*>)/)[1], /id="store-sheet"/);
  assert.doesNotMatch(toc, /#return-season/);
  const headline=foreground.match(/<section id="headline".*?<\/section>/)[0];
  // Owner 12-18: the day's changes are not folded.
  assert.match(headline, /<li><b>追加 2・外れた 2<\/b><div class="change-line good"><b>✓ 新しく入った<\/b>/);
  assert.doesNotMatch(headline, /<summary><b>追加/);
  const lead=headline.match(/<ul class="lead">(.*?)<\/ul>/)[1];
  assert.ok((lead.match(/<li\b/g)||[]).length<=5);
  assert.match(lead, /<\/div><\/li><li class="warn"><b>⚠ 赤字の注意<\/b>.*<li class="check"><b>確認<\/b>/);
  assert.doesNotMatch(lead, /<b>(挑戦枠|返却予定|提出の配分|AIおすすめ)<\/b>/);
  // Owner 12-13: a headline card that is on the store sheet jumps there (same page, no new tab); others open the analysis.
  const gainedLine=foreground.match(/<b>✓ 新しく入った<\/b>.*?<\/li>/)[0];
  assert.match(gainedLine, new RegExp('<a class="sheet-jump" href="#sheet-'+stockWatch.id+'">'));
  assert.doesNotMatch(gainedLine, /class="sheet-jump"[^>]*target=/);
  assert.match(foreground, /data-name="新着・遠い .*?" data-gained>.*?<span class="chip good">✓ 新しく入った<\/span>/);
  assert.equal((foreground.match(/ data-gained/g)||[]).length,1);
  assert.match(headline, /<div class="change-line info"><b>✗ 外れた<\/b> <span class="change-row"><span data-card-list="headline-lost"[^>]*><a [^>]*card=departed[^>]*>外れたカード<\/a><\/span> <small>バリュー<\/small><span title="[^"]*">（PSA9の比率・ぎりぎり）<\/span><\/span><span class="change-row"><span data-card-list="headline-lost"[^>]*><a [^>]*card=departed3[^>]*>外れたカード3<\/a><\/span> <small>バリュー<\/small><span title="利益条件／買取の中央 ¥34,750→¥33,500（-3\.6%）">（利益が足りない・買取↓4%・ぎりぎり）<\/span><\/span><\/div>/);
  const ai = foreground.match(/<section id="ai-picks"[\s\S]*?<\/section>/)[0];
  assert.match(ai, /<details class="report-explanation"><summary>過去の実績<\/summary>/);
  assert.doesNotMatch(ai, /言語モデル/);
  assert.match(ai, /<h2>AIおすすめ（自動選定・参考） 1枚<\/h2>.*早見表外.*購入 <b>¥8,000<\/b>.*上限 <b>¥8,000<\/b>.*選定理由/);
  assert.doesNotMatch(ai, /✓ 上限以下|早見表で見る/);
  assert.doesNotMatch(ai, /#sheet-trial|注目カード/, 'an AI card above the sheet cap is not listed');
  assert.match(foreground, /<li id="sheet-trial"[^>]* data-name=/);
  assert.equal((foreground.match(/相場の集計が更新遅れ/g)||[]).length,1);
  assert.equal((foreground.match(/PSA9の損が大きい 1枚/g)||[]).length,1);
  assert.match(rendered.slice(foreground.length), /<summary>背景（毎日見なくてよい）<\/summary>.*id="plan-user-value".*挑戦枠の記録/);
  assert.match(rendered, /href="#digest-toc">↑目次<\/a>/);
  // Owner 12-12: every link out of the digest opens in a new tab; in-page jumps stay in place.
  const outLinks = rendered.match(/<a [^>]*href="https?:[^>]*>/g) || [];
  assert.ok(outLinks.length > 3, 'digest renders outbound links');
  for (const a of outLinks) assert.match(a, /target="_blank" rel="noopener"/, a);
  assert.doesNotMatch(rendered, /<a [^>]*href="#[^>]*target="_blank"/);
  const jump = (hash, sheetJump = false) => {
    let prevented=false;
    const link={hash,classList:{contains:className=>sheetJump&&className==='sheet-jump'}};
    elements.list.onclick({target:{closest:()=>link},preventDefault(){prevented=true;}});
    assert.ok(prevented);
  };
  jump('#planning');
  assert.deepEqual(scrolled,{id:'planning',open:true});
  jump('#plan-user-value');
  assert.deepEqual(scrolled,{id:'plan-user-value',open:true},'background opens before the jump');
  assert.doesNotMatch(foreground, /id="market"|href="#market"/, 'the market overview lives in market.html (owner 12-25)');
  assert.match(foreground, /<h2>プランごとの返却予定<\/h2>/);
  jump('#digest-toc');
  assert.equal(scrolled.id,'digest-toc');
  listeners.newclick();
  assert.equal(elements.storeSheetNew['aria-pressed'],'true');
  assert.deepEqual(rows.map(row=>row.hidden),[true,false]);
  assert.equal(elements.storeSheetFar.open,true);
  elements.storeSheetFilter.value='通常';
  listeners.searchinput();
  assert.equal(elements.storeSheetNone.hidden,false);
  assert.equal(elements.storeSheetFar.open,false);
  listeners.newclick();
  assert.equal(elements.storeSheetNew['aria-pressed'],'false');
  assert.deepEqual(rows.map(row=>row.hidden),[false,true]);
  elements.storeSheetFilter.value='';
  listeners.searchinput();
  assert.deepEqual(rows.map(row=>row.hidden),[false,false]);
  jump('#sheet-'+stockWatch.id,true);
  assert.deepEqual(scrolled,{id:'sheet-'+stockWatch.id,open:true},'a sheet jump opens its folded group');
  assert.equal(replacedUrl,'/digest.html?test=1');
  assert.doesNotMatch(rendered,/採点 0件/);
  assert.doesNotMatch(rendered,/古い/);
  const check = elements['market-source-check'] = { dataset: { prefix: '／' }, parentElement: { hidden: false } };
  const frozenText = '相場は12/18時点（元サイトの更新停止中）';
  resolveMarketSource({ loadFrozenNote: async () => frozenText });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(check.textContent, '／' + frozenText);
  assert.equal(elements.list.innerHTML, rendered, 'late freshness data updates only the existing check line');
  console.log('PASS 日報の基準日、背景、店舗シート、候補の重複、分析リンク、注意');
});

const script=page.match(/<script>([\s\S]*)<\/script>/)[1];
const helpers=vm.runInNewContext(script.slice(0,script.indexOf('  prepareOffline().then'))+
  'return {seasonal,jstDay,saleWindow,storeSheetHtml,headlineHtml,gainedCards,aiPicksHtml,groupAiPicks};})()',{
  URL, Date:class extends Date {static now(){return Date.parse('2026-12-07T15:00:00Z');}}
});
assert.doesNotMatch(helpers.headlineHtml({},[{lost:[]}],new Map(),new Map()),/✗ 外れた/);
{
  const { frozenNote } = require('../market-source-freshness.mjs');
  const saved = require('../data/market-source-freshness.json');
  const firstSeenAt = '2026-12-18T12:55:35.577Z';
  const evaluate = (stale, lastCheckedAt) => helpers.headlineHtml({ market: { stale } }, [], new Map(), new Map(),
    frozenNote({ ...saved, firstSeenAt, lastCheckedAt }));
  const frozen = evaluate(true, '2026-12-19T13:55:35.577Z');
  assert.equal((frozen.match(/<li class="check"/g) || []).length, 1);
  assert.match(frozen, /<li class="check"><b>確認<\/b> <span[^>]*>相場は12\/18時点（元サイトの更新停止中）<\/span><\/li>/);
  assert.doesNotMatch(frozen, /相場の集計が更新遅れ|class="warn"/);
  assert.match(evaluate(false, '2026-12-19T13:55:35.577Z'), /相場は12\/18時点（元サイトの更新停止中）/);
  const fresh = evaluate(true, '2026-12-19T11:55:35.577Z');
  assert.match(fresh, /相場の集計が更新遅れ/);
  assert.doesNotMatch(fresh, /元サイトの更新停止中/);
  assert.match(evaluate(false, '2026-12-19T11:55:35.577Z'), /<li class="check" hidden>/);
}
{
  const sylveon={id:'pk-23008',name:'ニンフィアVMAX CSR'}, pika={id:'pk-14592',name:'ピカチュウV SR'};
  const eevee={id:'pk-1',name:'イーブイ'};
  const own=[
    {id:'user-value',name:'マイ条件・バリュー',gained:[sylveon],candidates:[sylveon,pika,eevee]},
    {id:'user-priority',name:'マイ条件・プライオリティ',gained:[pika,sylveon],candidates:[pika,sylveon],lost:[eevee]},
  ];
  const state=(day,value,priority=[])=>({date:'2026-12-'+day,ids:{'user-value':value,'user-priority':priority}});
  const digest={date:'2026-12-18',marketCandidateHistory:[
    state(18,[pika.id,sylveon.id,eevee.id],[pika.id,sylveon.id]),state(17,[pika.id,eevee.id],[eevee.id]),
    state(11,[sylveon.id,pika.id],[sylveon.id]),state(15,[sylveon.id,pika.id]),state(10,[],[pika.id]),
  ]};
  const gained=helpers.gainedCards(digest,own);
  const headline=helpers.headlineHtml(digest,own,gained,new Map())
    .replace(/<span data-card-list="headline-[^"]+" data-card-id="[^"]+">([^<]*)<\/span>/g,'$1');
  assert.doesNotMatch(headline, /check-toggle/);
  const counts=helpers.headlineHtml({},[
    {id:'user-priority',count:4,previousCount:10},{id:'user-value',count:13,previousCount:19}
  ],new Map(),new Map());
  assert.match(counts, /<b>マイ条件<\/b> P 4（-6） ／ V 13（-6）<\/li>/);
  assert.match(headline,/<li><b>追加 2（うち戻った 1）・外れた 1<\/b>/,'one card gained in two plans still counts once');
  assert.match(headline,/<div class="change-line good"><b>✓ 新しく入った<\/b> ピカチュウV SR <small>プライオリティ（バリューには前から）<\/small><\/div>/);
  assert.match(headline,/<div class="change-line info"><b>↩ 戻った<\/b> <span class="change-row">ニンフィアVMAX CSR（12\/15まで載っていた） <small>バリュー<\/small><\/span><span class="change-row">ニンフィアVMAX CSR（12\/11まで載っていた） <small>プライオリティ<\/small><\/span><\/div>/);
  assert.match(headline,/✗ 外れた<\/b> イーブイ <small>プライオリティ（バリューには前から）<\/small>/);
  // Owner 12-24: a card that was only on the quick table is named too, once, with the reason and the line that still holds.
  const gone={id:'pk-38441',name:'ギラティナVSTAR UR',plan:'value',label:'バリュー',why:'安い店がなくなった（店A ¥24,800 → 今は 店B ¥30,000）',plans:[{plan:'value',label:'バリュー',line:21000,minimumBuy:17190}]};
  const leftDigest={storeSheet:{rows:[],left:[gone,{id:'pk-1',name:'イーブイ',plan:'priority',label:'プライオリティ',why:'二重'}]}};
  const leftHeadline=helpers.headlineHtml(leftDigest,own,new Map(),new Map());
  assert.match(leftHeadline,/・外れた 1<\/b>.*<summary><b>店で安ければ買える 1枚<\/b><\/summary>/,'one card counts once; still a target at its line is not 外れた');
  assert.match(leftHeadline,/ギラティナVSTAR UR.*<small>バリュー<\/small>（安い店がなくなった（店A ¥24,800 → 今は 店B ¥30,000）・¥17,190〜¥21,000で買えるなら今も仕入れ対象）/);
  assert.doesNotMatch(leftHeadline,/二重/);
  assert.doesNotMatch(helpers.headlineHtml(leftDigest,own,new Map(),new Map([[gone.id,gone]])),/安い店がなくなった/,'back on the table');
  // Owner 12-25: 追加 counts the table's arrivals too, as 外れた counts its departures; one card counts once, for one day.
  {
    const row=id=>({id,name:'入荷'+id,plans:[{plan:'value',limits:{stress:1000}}]}),at='2026-12-25T00:00:00Z',seen={id:'user-value',name:'バリュー',lost:[]};
    const arrivals=(joined,gained=new Map())=>helpers.headlineHtml({generatedAt:'2026-12-25T09:00:00Z',storeSheet:{rows:[],joined}},[seen],gained,new Map(['n1','n2','n3'].map(id=>[id,row(id)])));
    const html=arrivals([{id:'n1',at},{id:'n2',at,last:'2026-12-20'},{id:'n3',at:'2026-12-24T09:00:00Z'},{id:'off',at}]);
    assert.match(html,/<li><b>追加 2（うち戻った 1）・外れた 0<\/b>/);
    assert.match(html,/<details class="change-more"><summary><b>✓ 新しく入った 1枚<\/b>（早見表だけ）<\/summary><span class="change-row">.*入荷n1.*<small>バリュー<\/small>/);
    assert.match(html,/↩ 戻った 1枚<\/b>（早見表だけ）<\/summary>.*入荷n2.*（12\/20まで載っていた） <small>バリュー<\/small>/);
    assert.doesNotMatch(html,/入荷n3/);
    // Owner 12-25「文字長すぎ」: names of new candidates stay in view; the table's own traffic and departures beyond three are folded.
    const view=(profile,storeSheet={})=>{const p={id:'user-value',name:'バリュー',lost:[],...profile},d={date:'2026-12-25',generatedAt:'2026-12-25T09:00:00Z',storeSheet:{rows:[],...storeSheet}};
      return helpers.headlineHtml(d,[p],helpers.gainedCards(d,[p]),new Map([['n1',row('n1')]]));},front=html=>html.replace(/<details[\s\S]*?<\/details>/g,'');
    const five=['1','2','3','4','5'].map(id=>({id,name:'候補'+id})),fresh=view({gained:five},{joined:[{id:'n1',at}]});
    for(const c of five)assert.ok(front(fresh).includes(c.name),'a buying chance is never folded');
    assert.doesNotMatch(front(fresh),/入荷n1/);assert.match(fresh,/✓ 新しく入った 6枚<\/b>.*<summary>ほか 1枚を見る<\/summary>.*入荷n1/);
    // 外れた = do not buy any more: the best 資金効率 before leaving first. A card still worth buying at a shop is apart, on one folded line.
    const goneAt=(id,extra)=>({id,name:'店用'+id,at,plan:'value',label:'バリュー',why:'理由'+id,...extra}),shop=annual=>({was:500,plans:[{plan:'value',label:'バリュー',line:9000,minimumBuy:1,annual}]});
    const out=view({lost:[...five.slice(0,1),{id:'n1',name:'表に残る'}]},{left:[goneAt('a',{was:90}),goneAt('b'),goneAt('c',{was:144.2}),goneAt('d',{was:120}),goneAt('e',shop(100)),goneAt('f',shop(130))]});
    const plain=html=>html.replace(/<\/?(span|a)\b[^>]*>/g,'');
    assert.match(out,/・外れた 5<\/b>/);
    assert.match(plain(front(out)),/✗ 外れた 5枚<\/b> <small>外れる前の資金効率が高い順<\/small> 店用c <small>年144%<\/small>、店用d <small>年120%<\/small>、店用a <small>年90%<\/small><\/div>/);
    assert.match(out,/<summary>理由とほか 2枚を見る<\/summary>.*理由c.*理由d.*理由a.*候補1.*理由b.*<summary><b>店で安ければ買える 3枚<\/b><\/summary>.*理由f.*理由e.*表に残る/);
    assert.doesNotMatch(front(out),/店で安ければ買える|店用[ef]|表に残る/);
    const unknown=view({lost:five});
    assert.equal((plain(front(unknown)).match(/候補\d/g)||[]).length,3,'no saved figure: still three names');assert.doesNotMatch(front(unknown),/資金効率|NaN|年/);
    assert.match(arrivals([{id:'n1',at}],new Map([['n1',new Map([['user-value',{card:row('n1'),profile:seen}]])]])),/<li><b>追加 1・外れた 0<\/b>/,'a new candidate is not counted twice');
  }
  // Owner 12-24: real shops reprice every few months, so a card whose line still holds stays listed for the shops.
  assert.doesNotMatch(helpers.headlineHtml({generatedAt:'2026-12-23T00:00:00Z',storeSheet:{rows:[],left:[{...gone,at:'2026-12-22T00:00:00Z'}]}},own,new Map(),new Map()),/安い店がなくなった/,'news for one day only');
  const shopLeft=(left,rows=[{id:'other',name:'ほか',plans:[],limits:{}}])=>helpers.storeSheetHtml({rows,left},own,null,new Map());
  const long={...gone,at:'2026-12-17T16:00:00Z',price:30000,store:'店B状態A'};
  const listed=shopLeft([{...long,id:'pk-3',name:'在庫なし',price:undefined,store:undefined},{...long,id:'pk-2',name:'安すぎ',price:16000},long,{...long,id:'pk-4',name:'終わり',plans:undefined,closed:long.at}]).match(/<div id="storeSheetLeft"[\s\S]*$/)[0];
  assert.match(listed,/買える 3枚<\/h3>/,'a card without a line is remembered, not shown');
  assert.deepEqual([...listed.matchAll(/id="sheet-(pk-\d+)"/g)].map(m=>m[1]),['pk-2','pk-38441','pk-3'],'nearest to its buying range first');
  assert.match(listed,/ギリギリライン <strong>¥21,000<\/strong><\/span> <\/div><div class="sheet-lines sheet-now sheet-over-line">今の最安 ¥30,000 店B・12\/18 に外れた/);
  assert.match(listed,/通販に在庫なし・12\/18 に外れた/);
  // Owner 12-24: the minimum is not in view, except where today's price is below it; the profit and efficiency are.
  assert.doesNotMatch(listed.split('id="sheet-pk-38441"')[1].split('</li>')[0],/下限/);
  assert.match(listed.split('id="sheet-pk-2"')[1].split('</li>')[0],/（下限 ¥[\d,]+ 未満）・/);
  assert.match(shopLeft([{...long,plans:long.plans.map(p=>({...p,profit:5200,annual:131.4}))}]),/<\/strong><\/span> <span class="sheet-economics"[^>]*>期待利益 <b>¥5,200<\/b>・<span class="sheet-use">資金効率 <b class="use-good">◎年131%<\/b><\/span><\/span>/);
  // Owner 12-26「メガジガルデとか入りきってない」: a phone draws kana wider than a PC, so the line may wrap but is never cut off.
  assert.match(page, /\.sheet-psa10,\.sheet-use,\.sheet-rate\{white-space:nowrap\}\.sheet-psa10 small\{font-size:12px\}\.sheet-economics\{word-break:keep-all\}\.sheet-economics,\.sheet-use\{display:inline-block\}/);
  assert.doesNotMatch(page, /\.sheet-economics[^{}]*\{[^}]*white-space:nowrap/);
  assert.doesNotMatch(shopLeft([long],[{id:gone.id,name:'戻った',plans:[],limits:{}}]),/storeSheetLeft"/,'back on the sheet');
  // A card that left マイ条件 but stays as a one-shop reference row says so in both places (owner 12-22).
  const oneShop={id:'one-shop',name:'一店カード',buy:null,cap:null,limits:{stress:17000},singleSourceAdded:true,plans:[
    {plan:'value',label:'バリュー',from:['マイ条件'],limits:{stress:17000},singleSource:{source:'店A',price:16800,observedAt:'2026-12-21T23:31:58Z',soldOut:true}}]};
  const left=id=>[{id,name:'マイ条件',candidates:[],lost:[{id:'one-shop',name:'一店カード',reasons:['根拠','利益条件']}]}];
  const leftLine=(id,rows)=>helpers.headlineHtml({},left(id),new Map(),new Map(rows.map(r=>[r.id,r])));
  assert.match(leftLine('user-value',[oneShop]),/・外れた 0<\/b>.*店で安ければ買える 1枚<\/b>.*（値段の手がかりが1店だけになった・早見表には参考で残る）/);
  assert.match(leftLine('user-value',[]),/（利益が足りない／値段の根拠が足りない）/);
  assert.doesNotMatch(leftLine('user-value',[]),/参考で残る/);
  assert.doesNotMatch(leftLine('user-priority',[oneShop]),/参考で残る/,'another plan\'s row does not count');
  const leftSheet=helpers.storeSheetHtml({rows:[oneShop]},left('user-value'));
  assert.match(leftSheet,/マイ条件から外れた・参考で残る/);
  assert.doesNotMatch(leftSheet,/新しく入った| data-gained/);
  assert.match(helpers.storeSheetHtml({rows:[oneShop],joined:[{id:oneShop.id,at:'2026-12-23T00:00:00Z'}]},[]),/ data-gained.*✓ 新しく入った/s);
  const sheet=helpers.storeSheetHtml({rows:[sylveon,pika]},own,null,gained);
  assert.equal((sheet.match(/class="check-toggle"/g)||[]).length, 2);
  assert.match(sheet,/<span class="chip info" title="バリューに12\/15まで載っていた">↩ 戻った バリュー<\/span>/);
  assert.match(sheet,/<span class="chip good">✓ 新しく入った<\/span>/);
  assert.doesNotMatch(sheet,/まで載っていた）/);
  assert.equal((sheet.match(/ data-gained/g)||[]).length,2);
}
{
  const profile={name:'正式バリュー',url:'https://example.test/?psaPlan=value'};
  const card={id:'shared',name:'両プランのカード',plan:'value',profile:profile.name,
    buy:12000,store:'晴れる屋2状態A',url:'https://example.test/shop',cap:17000};
  const ai={picks:[card]};
  const sheets=new Map([['shared',{id:'shared',plans:[
    {plan:'priority',label:'プライオリティ',cap:17000,limits:{stress:21000}},
    {plan:'value',label:'バリュー',cap:12000,limits:{stress:15000}}]}]]);
  const html=helpers.aiPicksHtml(ai,[profile],helpers.groupAiPicks(ai,sheets));
  assert.match(html, /<a class="sheet-jump" href="#sheet-shared">両プランのカード<\/a>.*card=shared[^>]*>分析を見る<\/a>/);
  assert.match(html, /<details class="ai-reason"><summary>.*購入 <b><a [^>]*>¥12,000 晴れる屋2<\/a><\/b>.*ギリギリライン <strong>¥15,000<\/strong>.*バリュー.*選定理由<\/small><\/summary>.*見込み利益/);
  assert.doesNotMatch(html, /¥21,000|✓ 上限以下|早見表で見る/);
}
const oldSheet = helpers.storeSheetHtml({rows:[{id:'old',name:'旧カード',buy:5000,limits:{store:6000,stress:6500}}]}, []);
assert.match(oldSheet, /旧カード.*ギリギリ.*¥6,500/);
// Owner 12-13: the store-based cap is not shown; at a shop the owner looks for the ギリギリライン.
assert.doesNotMatch(oldSheet, /店舗基準|店舗上限|¥6,000/);
assert.doesNotMatch(oldSheet, /report-explanation/, 'no empty conditions fold');
assert.doesNotMatch(oldSheet, /NaN|undefined|今の値段なし/);
const limits = {store:6000,online:5000,stress:6500};
const newSheet = helpers.storeSheetHtml({rows:[{id:'new',name:'新カード',cap:5000,buy:5000,plans:[
  {label:'バリュー',limits,buy:5000,profit:900,roi:9,stressProfit:-250,stressRoi:-2.5},
  {label:'プライオリティ',limits,buy:null,stressProfit:null,stressRoi:null},
]}, {id:'single',name:'単一プラン',cap:null,limits,buy:null,risks:['PSA9の損が大きい'],plans:[{label:'バリュー',limits,buy:null,stressProfit:200,stressRoi:2,stressAnnual:6.4}]}]}, []);
const single = newSheet.match(/<li id="sheet-single"[\s\S]*?<\/li>/)[0];
const [singleVisible] = single.split('<details');
assert.match(singleVisible, /PSA9の損が大きい.*ギリギリライン <strong>¥6,500<\/strong>/);
// Owner 12-22: the profit in view is the one at the ギリギリライン; the one at the online price is folded.
assert.match(singleVisible, /ギリギリライン <strong>¥6,500<\/strong><\/span> <span class="sheet-economics"[^>]*>期待利益 <b>¥200<\/b>・<span class="sheet-use">資金効率 <b>年6%<\/b><\/span><\/span><\/div>/);
// Owner 12-24: too much on one card. The rate, the online cap and the minimum are folded; the efficiency took their place.
assert.doesNotMatch(singleVisible, /期待利益率|通販の上限|下限/);
assert.match(single, /<summary>詳しく<\/summary><div class="sheet-lines">期待利益率 2\.0%・<span class="sheet-online">通販の上限 <strong>¥5,000<\/strong><\/span><\/div><\/details>/);
// Owner 12-28: a bare 「率」 did not say which rate it was, so the sheet names it 10取得率.
assert.match(newSheet, /<details class="sheet-facts"><summary>.*?<span class="sheet-rate">10取得率 (?:<b>\d+%<\/b>|データなし)<\/span><\/summary>/);
// Owner 12-31: PSA's page shows the all-time rate, so a card far from it carries both.
const rated = extra => helpers.storeSheetHtml({rows:[{id:'rate',name:'率',cap:5000,buy:5000,rate:0.517,...extra,plans:[{label:'バリュー',limits,buy:5000}]}]}, []);
assert.match(rated({rateAll:0.621}), /10取得率 <b>52%<\/b>（累計62%）<\/span>/);
assert(!rated({}).includes('累計'));
const foldedFacts = newSheet.match(/<details class="sheet-facts"><summary>.*?<\/summary>(.*?)<\/details>/)[1];
assert.match(foldedFacts, /^<div class="row"><span>今の最安 ¥5,000/);
assert.match(foldedFacts, /今の最安 ¥5,000 で買うと .*期待利益 <b>¥900<\/b>（期待利益率 <b>9.0%<\/b>）/);
const newVisible = newSheet.match(/<li id="sheet-new"[\s\S]*?<\/li>/)[0].split('<details')[0];
assert.match(newVisible, /ギリギリライン <strong>¥6,500<\/strong><\/span> <span class="sheet-economics" title="[^"]*PSA10になる率で平均[^"]*鑑定料[^"]*（税金は引く前）">期待利益 <b class="loss">−¥250<\/b><\/span>/);
assert.doesNotMatch(newVisible, /で買うと|¥900/);
assert.equal((newSheet.match(/<span class="sheet-economics" title="ギリギリライン/g)||[]).length, 2, 'a plan with null economics has no profit line');
assert.doesNotMatch(newSheet, /期待利益率20%以上を守る|並び：|ギリギリラインで買ったときの数字/, 'explained in guide.html');
assert.doesNotMatch(newSheet, /今の値段なし|今の最安 ¥5,000 なら/);
const zygarde = {id:'pk-78744', name:'メガジガルデex MUR [M3 117/080]', store:'トレカキャンプ状態A',
  buy:16800, cap:12000, plans:[{plan:'value', buy:16800, limits:{stress:16500}, profit:13679, roi:60.4597, stressProfit:13979, stressRoi:62.6}]};
const zygardeHtml = helpers.storeSheetHtml({rows:[zygarde]}, []).match(/<li id="sheet-pk-78744".*?<\/li>/)[0];
const [zygardeVisible, zygardeDetails] = zygardeHtml.split('<details class="sheet-facts">');
assert.match(zygardeVisible, /class="sheet-lines sheet-now sheet-over-line">今の最安 ¥16,800 トレカキャンプ <span class="need-off">あと\d+%引きで届く<\/span><\/div>/);
assert.match(zygardeVisible, /¥16,500<\/strong><\/span> .*期待利益 <b>¥13,979<\/b><\/span>/);
assert.doesNotMatch(zygardeVisible, /60\.5%|で買うと/);
assert.match(zygardeDetails, /^<summary>.*<\/summary>.*今の最安 ¥16,800 トレカキャンプ で買うと .*期待利益 <b>¥13,679<\/b>（期待利益率 <b>60\.5%<\/b>）/);
// Every row shows its efficiency, so a 20% row is no longer folded; its rate is under 詳しく like any other.
for (const [roi, annual] of [[20, 91.25], [30, 104], [104, 311]]) {
  const row = helpers.storeSheetHtml({rows:[{id:'floor', name:'境目', buy:null, cap:9000,
    plans:[{plan:'value', limits:{stress:9000}, stressProfit:3000, stressRoi:roi, stressAnnual:annual}]}]}, []).match(/<li id="sheet-floor".*?<\/li>/)[0];
  const [visible, details] = row.split('<details class="sheet-facts">');
  assert.match(visible, new RegExp('期待利益 <b>¥3,000</b>・<span class="sheet-use">資金効率 <b' + (annual >= 119.5 ? ' class="use-good">◎' : annual >= 99.5 ? ' class="use-fine">○' : '>') + '年' + Math.round(annual) + '%</b>'));
  assert.match(details, new RegExp('</summary>.*期待利益率 ' + roi.toFixed(1) + '%'));
}
// The cap for online shops is folded, so buying online above it (still under the line) is said beside the price.
for (const [buy, online, said] of [[8500, 8000, true], [8000, 8000, false], [9500, 8000, false], [8500, null, false]]) {
  const row = helpers.storeSheetHtml({rows:[{id:'net', name:'通販', buy, cap:9000, store:'店A',
    plans:[{plan:'value', limits:{stress:9000, online}, buy, stressProfit:3000, stressRoi:30}]}]}, []).match(/<li id="sheet-net".*?<\/li>/)[0].split('<details')[0];
  assert.equal(row.includes('（ライン以下・通販で買うなら ¥8,000 まで）'), said, buy + ' / ' + online);
  assert.equal(row.includes('%引きで届く'), buy > 9000);
}
// The middle of today's rows is the yardstick for the efficiency.
assert.match(helpers.storeSheetHtml({rows:[50, 100, 130, 160, 300].map((stressAnnual, i) => ({id:'m' + i, name:'真ん中' + i, buy:null, cap:9000,
  plans:[{plan:'value', limits:{stress:9000}, stressProfit:3000, stressRoi:30, stressAnnual}]}))}, []), /今日の資金効率の真ん中 年130%・<b class="use-good">◎<\/b> ラインで買っても年120%以上 3枚・<b class="use-fine">○<\/b> 年100%以上 1枚<\/p>/);
// Owner 12-26: ◎ marks the efficiency at the line from 120%. Owner 12-31: ○ from 100%, and the divider shows where those cards end.
{
  const sheet = (uses, risk = {}) => helpers.storeSheetHtml({rows:uses.map((stressAnnual, i) => ({id:'u' + i, name:'効率' + i, buy:null, cap:9000, risks:risk[i] ? [risk[i]] : [],
    plans:[{plan:'value', limits:{stress:9000}, stressProfit:3000, stressRoi:30, stressAnnual}]}))}, []);
  const order = out => [...out.matchAll(/<li id="sheet-u(\d)"|<p class="use-divider">([^<]*)<\/p>/g)].map(m => m[1] ?? m[2]);
  const mixed = sheet([99.4, 99.6, 119.4, 119.6, 200]);
  assert.deepEqual(order(mixed), ['4', '3', '2', '1', 'ここから 年100%未満 1枚', '0'], 'the shown, rounded figure decides');
  assert.deepEqual([...mixed.matchAll(/資金効率 <b( class="use-(?:good|fine)")?>([◎○]?年\d+%)/g)].map(m => m[2]), ['◎年200%', '◎年120%', '○年119%', '○年100%', '年99%']);
  assert.deepEqual(order(sheet([130, 200])), ['1', '0'], 'no divider when every card is marked');
  assert.deepEqual(order(sheet([80, 90])), ['1', '0'], 'nor when none is');
  assert.deepEqual(order(sheet([200, 180, 90], {0:'サイト判定は見送り'})), ['1', 'ここから 年100%未満・先に確認するカード 2枚', '2', '0'], 'a card to check first stays below the line');
  assert.deepEqual(order(sheet([200, 180], {0:'サイト判定は見送り'})), ['1', 'ここから 先に確認するカード 1枚', '0']);
}
const cautions = helpers.storeSheetHtml({cautionRatio:0.65,
  note:'上限の7割を切るほど安いときは、状態・版の違いなど安い理由を確かめてください。',
  rows:[{name:'下回る',buy:6400,caution:6500},{name:'同額',buy:6500,caution:6500},
    {name:'超える',buy:6600,caution:6500},{name:'価格なし',buy:null,caution:6500},
    {name:'目安なし',buy:1000,caution:null}]}, []);
assert.match(cautions, /<details class="report-explanation"><summary>選ぶ条件<\/summary>.*上限の6\.5割より安いものは、傷・偽物・別の版/);
assert.doesNotMatch(cautions, /上限の7割|未満は安い理由を確認/);
assert.match(cautions, /下回る<\/span><span class="sheet-badges"><span class="chip check" data-card-warning="cheap" title="目安 ¥6,500 未満">安すぎ・理由を確認/);
assert.equal((cautions.match(/安すぎ・理由を確認/g)||[]).length,1);
assert.equal(helpers.jstDay(),'2026-12-08');
for(const date of ['2026-04-21','2026-11-30'])assert.equal(helpers.seasonal(date),true);
for(const date of ['2026-04-20','2026-12-01'])assert.equal(helpers.seasonal(date),false);
assert.equal(helpers.saleWindow('2027-02-20'),'2月中旬〜下旬');
const worker=fs.readFileSync(path.join(__dirname,'../digest-sw.js'),'utf8');
assert.match(page,/\.register\('\.\/digest-sw\.js',\{scope:'\.\/digest\.html'\}\)/);
assert.match(fs.readFileSync(path.join(__dirname,'../store.html'),'utf8'),/\.register\('\.\/digest-sw\.js',\{scope:'\.\/store\.html'\}\)/);
assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),/digest-sw|serviceWorker/);
assert.match(worker,/cachePrefix = 'pokeka-digest-'/);
assert.match(worker,/cacheVersion = \d/);
assert.match(worker,/caches\.delete\(name\)/);
assert.match(page,/オフライン表示・.*Intl\.DateTimeFormat/);
