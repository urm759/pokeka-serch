// A link must open the card it is shown on. Local fixtures and saved data only; no requests.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const q = require('./quarantine_shop_identity');
const model = require('../decision-model');
const { load } = require('./audit_search_profit_consistency');
const root = path.join(__dirname, '..');

// 1) Same number, different card. Only clear differences count.
const differs = (name, title) => assert.match(q.nameReason({ name }, title) || '', /カード名が別/, `${name} / ${title}`);
const same = (name, title) => assert.equal(q.nameReason({ name }, title), null, `${name} / ${title}`);
differs('マオ SR[SM2L 055/050](拡張パック「アローラの月光」)', 'マツバ【SR】{055/050} [sm7]');
differs('マーズ SR[SM5S 072/066](拡張パック「ウルトラサン」)', 'ボーマンダGX【SR】{072/066} [sm6]');
differs('グラードンEX SR[BW3-L 054/052]', 'フーパGX【SR】{054/052} [sm8]');
differs('レポーター U [M7 077/078]', 'ロケット団の工作【U】{077/078} [XY]');
for (const [name, title] of [
  ['コイキング AR[SV1a 080/073]', 'コインキング AR'], // shop typo
  ['マリィ エクストラバトルの日: プロモ[S-P 340]', 'マリィ【P】{340/S-P} [S-P]'],
  ['リーリエ エクストラバトルの日: プロモ[SM-P 397]', 'リーリエ SR仕様 P 397/SM-P'],
  ['ミュウ ふしぎなしっぽ UR[S8a 030/028]', 'ミュウ(25th)【UR】{030/028}'],
  ['N SR[BW2 100/100]', 'エヌ SR'], // no Japanese name to compare
  ['ビクティニV: プロモ[S-P 243]', '状態A)ビクティニV PROMO 243/S-P 【KK】'],
  ['ミュウex SAR[SV2a 205/165]', undefined]]) same(name, title);

// 2) One URL saved on two cards: the link leaves the wrong card and stays on the right one.
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'link-identity-'));
const put = (file, value) => { fs.mkdirSync(path.dirname(path.join(box, file)), { recursive: true }); fs.writeFileSync(path.join(box, file), JSON.stringify(value)); };
const get = file => JSON.parse(fs.readFileSync(path.join(box, file), 'utf8'));
const url = 'https://www.cardrush-pokemon.jp/product/1767', camp = 'https://torecacamp-pokemon.com/products/1';
put('data/pokemon-cards.json', [
  { id: 'mao', name: 'マオ SR[SM2L 055/050]', language: 'ja', cardrushUrl: url },
  { id: 'matsuba', name: 'マツバ SR[SM7 055/050]', language: 'ja', cardrushUrl: url },
  { id: 'saved', name: 'ニンフィアex SAR [SV8a 212/187]', language: 'ja', torecacampUrl: camp }]);
put('work/cardrush_catalog.json', [{ name: 'マツバ【SR】{055/050} [sm7]', detailUrl: url, price: 2780, observedAt: '2026-08-29' }]);
put('work/torecacamp_catalog.json', [{ cardId: 'saved', title: 'ブラッキーex SAR SV8a 212/187', detailUrl: camp, price: 6980, observedAt: '2026-12-30T00:00:00Z' }]);
put('data/torecacamp-stock-summary.json', { cards: { saved: { torecacampPrice: 6980, detailUrl: camp, identityVerified: true } } });
const pending = q.pendingDetachments(box);
assert.deepEqual([...pending.cardrush], ['mao']);
assert.deepEqual([...pending.torecacamp], ['saved']);
assert.equal(q.build(box).detachedLinks, 1);
assert.equal(q.build(box).detachedLinks, 0, 'a second run has nothing left');
const links = Object.fromEntries(get('data/pokemon-cards.json').map(c => [c.id, c.cardrushUrl || c.torecacampUrl || null]));
assert.deepEqual(links, { mao: null, matsuba: url, saved: null });
assert.equal(get('work/cardrush_catalog.json')[0].cardMismatchSuspected, undefined, 'the shop row is right for its own card');
assert.equal(get('data/torecacamp-stock-summary.json').cards.saved.identityVerified, false, 'a price saved for the wrong card is held');
assert.equal(get('work/shop-identity-quarantine-history.json').rows.length, 2);
fs.rmSync(box, { recursive: true, force: true });

// 3) One rejected shop row loses only that row. The card keeps its verified shops.
const api = load(fs.readFileSync(path.join(root, 'app.js'), 'utf8') + '\n;globalThis.linkTest = { hasCardMismatchSignal, combineShopStock };', '2026-12-31T00:00:00Z');
const card = api.state.cards.find(c => c.id === 'pk-43864'), at = '2026-12-30T20:00:00Z';
for (const key of ['cardrushStock', 'yuyuteiStock', 'magiStock', 'cardlaboStock', 'fukufukuStock']) api.state[key] = {};
const good = { hareruya2Price: 22000, stock: 1, available: true, observedAt: at, identityVerified: true };
const camped = extra => ({ torecacampPrice: 5000, available: true, observedAt: at, identityVerified: true, ...extra });
const run = row => { api.state.hareruya2Stock = { [card.id]: good }; api.state.torecacampStock = row ? { [card.id]: row } : {}; return api.prepareCalculatedCards([card])[0]; };
const none = run(null), held = run(camped({ identityVerified: false, cardMismatchSuspected: true, matchStatus: 'mismatch' }));
const reasons = c => (c.dataQuality?.manualReviewReasons || []).join('／');
assert.doesNotMatch(reasons(held), /カード違い/);
assert.equal(held.price, none.price, 'the rejected price is not used');
assert.deepEqual(held.currentStoreOffer?.value, none.currentStoreOffer?.value);
assert(!(held.priceAggregation.included || []).some(e => /トレカキャンプ/.test(e.source)));
// A suspected row that was never isolated still stops the card.
assert.match(reasons(run(camped({ cardMismatchSuspected: true }))), /カード違い/);
assert.match(reasons(run(camped({ matchConfidence: 'low', matchScore: 10 }))), /カード違い/);

// 4) List-page shops: a price far below two other shops is another product, not a bargain.
const now = Date.parse('2026-12-31T00:00:00Z');
const row = (source, value, extra = {}) => ({ source, value, kind: '販売価格', valid: true, conditionAccepted: true, identityVerified: true,
  available: true, inventoryKnown: true, updatedAt: at, inventoryAt: at, ...extra });
const offers = rows => model.storeOffers(rows, { included: [], excluded: [], outliers: [] }, { now });
const only = { purchaseOnly: true };
const cheap = offers([row('晴れる屋2状態A', 2600), row('トレカキャンプ状態A', 3980), row('福福トレカ通販', 380, only)]);
assert.equal(cheap.offer.value, 2600);
assert.match(cheap.rows[2].purchaseReason, /別の商品の疑い/);
assert.equal(offers([row('晴れる屋2状態A', 1100), row('トレカキャンプ状態A', 2980), row('福福トレカ通販', 780, only)]).offer.value, 780, 'a real bargain stays');
assert.equal(offers([row('晴れる屋2状態A', 2600), row('福福トレカ通販', 380, only)]).offer.value, 380, 'one shop is not enough to judge');
assert.equal(offers([row('晴れる屋2状態A', 2600), row('トレカキャンプ状態A', 3980), row('magi状態A', 380)]).offer.value, 380, 'other shops are unchanged');
console.log("PASS link identity: links to another card are removed, one rejected row keeps the card's other shops, far-off list prices are held");
process.exit(0);
