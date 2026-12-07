// Daily buying digest: small summary of the formal URLs, day-over-day changes against the previous
// Japan calendar day, and a phone page that only reads it. Fixtures only; no requests.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const vm = require('node:vm');
const { build: buildDigest, jstDate } = require('./build_daily_digest');
const build = (root, now) => buildDigest(root, now, () => []);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
fs.mkdirSync(path.join(root, 'data'));
const row = (id, qualified, extra = {}) => ({ id, name: `カード${id} SAR [SV9 001/100](拡張パック「テスト」)`, qualified, reasons: qualified ? [] : ['利益条件'], buy: 20000, profit: 6000, annual: 41.25, go: '価格次第', priority: Number(id.replace(/\D/g, '')),
  metrics: { purchase: { price: 20000, source: 'トレカキャンプ状態A', url: 'https://torecacamp-pokemon.com/products/x', fresh: true, priceObservedAt: '2026-11-24T01:00:00Z' }, decision: { operationalLimit: 18000, verdict: '価格次第' } }, ...extra });
const audit = rows => ({ at: '2026-11-24T01:00:00Z', profiles: [{ urlOnly: { id: 'B', reportName: '条件プライオリティ', originalUrl: 'https://urm759.github.io/pokeka-serch/?x=1', rows } }],
  pendingDepartures: [{ id: 'pk-3', profile: 'B', reasons: ['在庫なし'] }] });
const put = rows => fs.writeFileSync(path.join(root, 'data/priority-search-profile-audit.json'), JSON.stringify(audit(rows)));
const read = () => JSON.parse(fs.readFileSync(path.join(root, 'data/daily-digest.json'), 'utf8'));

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
let user = buildDigest(root, Date.parse('2026-11-25T09:30:00Z'), personal([row('pk-9', true)])).profiles.at(-1);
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

// A missing audit fails loudly (the builder hook only warns, never blocks the formal audit).
fs.rmSync(path.join(root, 'data/priority-search-profile-audit.json'));
assert.throws(() => build(root), /formal profile audit missing/);
fs.rmSync(root, { recursive: true, force: true });

// Wiring and the phone page.
const builder = fs.readFileSync(path.join(__dirname, 'build_priority_search_targets.js'), 'utf8');
assert.match(builder, /try\{require\('\.\/build_daily_digest'\)\.build\(root\);\}catch\(error\)\{console\.warn/);
const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
assert.match(page, /fetch\('\.\/data\/daily-digest\.json\?ts='/);
assert.match(page, /var esc=function/); assert.match(page, /safeUrl=function\(u\)\{try\{var x=new URL\(u\);return \/\^https:\$\//, 'only https links');
assert.doesNotMatch(page, /<script[^>]+src=/, 'no external scripts');

// XP worked example, using the saved URL's fee, timing and exit policy.
{
  const {load} = require('./audit_search_profit_consistency');
  const url = require('./digest-user-profiles.json').find(profile => profile.id === 'user-xp').url;
  const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
  const {psa9LossReference} = load(app, '2026-12-04T01:02:55.687Z', {url});
  const card = {
    psa9Audit: {value: 70000, estimated: false, measurementType: 'aggregate'},
    psa10: 200000, psa10Net: 179550,
    buyLimits: {clean: {buybackExit: {
      usable: true, storeCount: 2, scenarios: {current: {expectedSale: 100000, netPsa10: 163267}}
    }}}
  };
  const result = psa9LossReference(card, 60000);
  assert.match(result.line, /−27,825円（買値の46\.4%・国内集計値）/);
  assert.match(result.retry, /30,375円・91日。.*約30\.2%以上/);
  assert.match(psa9LossReference({...card, psa10Net: 80000}, 60000).line, /PSA10でもフリマは赤字/);
  assert.match(psa9LossReference({...card, psa9Audit: {value: 69300, estimated: true}}, 92400).line,
    /−60,855円（買値の65\.9%・推定）/);
  assert.match(psa9LossReference({...card, psa9Audit: undefined}, 60000).line, /価格・費用不足/);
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
  // "目利きしだい" stands out on the phone page with the card's rate and the required rate (owner request 2026-12-01).
  assert.match(page, /\.badge\.eye\{background:#7c3aed/);
  assert.match(page, /目利きしだい・PSA10率 '\+\(Number\.isFinite\(t\.nowRate\)\?'今 '/);
  assert.match(page, /\(row\.eye\?badgeHtml\(row\):''\)/);
  // Daily report layout (owner request 2026-12-05, 4-J AF/AI): name, newspaper order, and colors that always carry a word or mark.
  assert.match(page, /<h1>ポケカ日報<\/h1><div class="sub">今日の相場と仕入れ<\/div>/);
  assert.match(page, /headlineHtml\(d,profiles\)\+aiPicksHtml\(d\.aiPicks\)\+storeSheetHtml\(d\.storeSheet\)\+marketHtml\(d\.market\)\+focusHtml\+mine\.map\(section\)\.join\(''\)\+bottomWatchHtml\(d\.bottomWatch\)\+capacityHtml\(d,profiles\)\+formalHtml\+noticesHtml\(d\)/);
  assert.match(page, /chip warn stale">⚠ 価格が古い/);
  assert.match(page, /chip good">✓ 上限以下/);
  assert.match(page, /var LARGE_PSA9_LOSS_PCT=50;/);
}
const elements = {meta: {}, list: {}};
const profile = {...user, candidates:[...user.candidates,{id:'legacy',name:'旧JSON参考',buy:13000}]};
vm.runInNewContext(page.match(/<script>([\s\S]*)<\/script>/)[1], {
  URL,
  document:{getElementById:id=>elements[id]},
  fetch:async url=>{
    assert.match(url,/^\.\/data\/daily-digest\.json\?ts=/);
    return {ok:true,json:async()=>({profiles:[profile]})};
  }
});
setImmediate(()=>{
  const rendered=elements.list.innerHTML;
  assert.equal(rendered.match(/在庫なし・今は買えない/g).length,2,'ordinary and gained rows show the badge');
  assert.equal(rendered.match(/参考買値 <b>¥15,500<\/b><\/span>/g).length,2);
  assert.match(rendered,/旧JSON参考.*参考買値 <b>¥13,000<\/b>/);
  assert.match(rendered,/購入 <b><a href="https:\/\/torecacamp-pokemon.com\/products\/x"/);
  assert.equal(rendered.match(/PSA9 なら 約−5,920円（買値の22.4%・推定）/g).length,2);
  assert.doesNotMatch(rendered,/古い/);
  console.log('PASS daily digest: JST changes, stock-watch badge and reference prices, only the saved digest is fetched');
});
