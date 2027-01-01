'use strict';
// 日報の「新しいパックの注目」：PSA10 の値段がまだないカードのうち、買取が落ち着いたものだけ。候補・早見表とは別（利用者 2027-01-01）
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm'), { test } = require('node:test');
const watch = require('./new_pack_watch');
const now = Date.parse('2027-01-01T06:00:00Z'), date = '2027-01-01', DAY = 86400000;
const day = ago => new Date(Date.parse(date) - ago * DAY).toISOString().slice(0, 10), at = hours => new Date(now - hours * 3600000).toISOString();
const plan = { id: 'value', purchaseMin: 0, purchaseMax: 30000 }, minimums = { profit: 5000, annual: 50 };
const sale = (source, value, extra = {}) => ({ source, value, kind: '販売価格', valid: true, identityVerified: true, available: true, updatedAt: at(5), ...extra });
const card = (extra = {}) => ({ id: 'a', name: 'カード', identityKey: 'KEY', psa10: null, releaseDate: '2026-09-16', buybackAnalysis: { referenceRows: [1, 2, 3] },
  priceAggregation: { comparison: { included: [sale('店B状態A', 22800), sale('店A状態A', 23000)], excluded: [] } }, ...extra });
const reference = (extra = {}, own = {}) => ({ price: 48000, quote: 50000, shop: '店X', sold: { price: 48000, date: '2026-12-31' },
  quotes: ['x', 'y', 'z'].map((shopId, i) => ({ shopId, price: 50000 - i * 1000 })),
  plans: [{ id: 'priority', label: 'プライオリティ', overDeclared: 1 }, { id: 'value', label: 'バリュー', line: 20000, profit: 13859.4, annual: 158.93, hitRate: .9, miss: -9956.2, ...own }], ...extra });
const entry = (c = card(), r = reference(), p = plan, m = minimums) => watch.entry({ buybackReference: () => r }, c, { plan: p, minimums: m, now });

test('a card needs no みんトレ price, three shops, a recent pack, and a line that meets the usual minimums', () => {
  const found = entry();
  assert.deepEqual(found.plan, { plan: 'value', label: 'バリュー', line: 20000, profit: 13859, annual: 158.9, hitRate: .9, miss: -9956, buy: false });
  assert.deepEqual([found.psa10, found.sold, found.shop, found.offer.price, found.offer.store], [48000, '2026-12-31', undefined, 22800, '店B']);
  assert.equal(entry(card(), reference({ price: 50000 })).shop, '店X', 'the shop price is named when it is the lower one');
  assert.equal(entry(card({ psa10: 48000 })), null);
  assert.equal(entry(card({ releaseDate: '2025-06-01' })), null);
  assert.ok(entry(card({ releaseDate: null })), 'a card without a release date is not lost');
  assert.equal(entry(card(), reference({ quotes: [{ shopId: 'x', price: 1 }, { shopId: 'y', price: 1 }] })), null);
  for (const own of [{ line: 0 }, { line: null }, { profit: 4999 }, { annual: 49 }, { annual: undefined }]) assert.equal(entry(card(), reference({}, own)), null, JSON.stringify(own));
  assert.equal(entry(card(), reference(), { ...plan, purchaseMin: 20001 }), null);
  assert.equal(entry(card(), reference(), { id: 'priority' }), null);
});

test('only a fresh offer in stock at the line can be bought; older and sold-out prices are marked', () => {
  const offers = (...rows) => card({ priceAggregation: { comparison: { included: rows, excluded: [] } } });
  assert.equal(entry(offers(sale('店', 20000))).plan.buy, true);
  assert.equal(entry(offers(sale('店', 20001))).plan.buy, false);
  const old = entry(offers(sale('店', 19000, { updatedAt: at(49) })));
  assert.deepEqual([old.plan.buy, old.offer.old], [false, true]);
  const sold = entry(offers(sale('店', 19000, { available: false })));
  assert.deepEqual([sold.plan.buy, sold.offer.soldOut], [false, true]);
  assert.equal(entry(offers(sale('売切', 100, { available: false }), sale('店', 25000))).offer.price, 25000);
  for (const bad of [{ valid: false }, { identityVerified: false }, { kind: '参考価格' }, { sourceBlocked: 'x' }]) assert.equal(entry(offers(sale('店', 100, bad))).offer, null);
  assert.equal(entry(offers(sale('店', 31000)), reference({}, { line: 35000 })).plan.buy, false, 'never above the usual purchase range');
});

const history = prices => ({ dates: [day(28), day(14), day(1)], shops: Object.fromEntries(Object.entries(prices).map(([shop, row]) => [shop, { a: row }])) });
const grades = { a: ['KEY', 900, 1000, '2026-12-21'] };
const select = (prices, extra = {}) => watch.select([entry()], { date, histories: [history(prices)], grades, ...extra });

test('the same shops must have held within 5% over both two and four weeks', () => {
  assert.equal(select({ x: [51000, 50000, 1], y: [50000, 49500, 1] })[0].change, -2);
  assert.equal(select({ x: [60000, 50000, 1], y: [60000, 49000, 1] }).length, 0, 'fell over four weeks');
  assert.equal(select({ x: [50000, 60000, 1], y: [49000, 60000, 1] }).length, 0, 'rose and fell again');
  assert.equal(select({ x: [50000, 50000, 1] }).length, 0, 'one shop is not a comparison');
  assert.equal(select({ x: [50000, 50000, 1], other: [49000, 49000, 1] }).length, 0, 'a shop that stopped buying is not compared');
  assert.equal(select({ x: [50000, null, 1], y: [49000, null, 1] }).length, 0);
  // A newly linked card reads its earlier weeks from the saved list.
  const seed = history({ x: [51000, 50000, null], y: [50000, 49500, null] });
  assert.equal(watch.select([entry()], { date, histories: [history({}), seed], grades }).length, 1);
  assert.equal(watch.select([entry()], { date, histories: [history({}), null], grades }).length, 0);
});

test('grading counts of the same card are required, both plans share a row, and buyable cards come first', () => {
  const flat = { x: [50000, 50000, 1], y: [49000, 49000, 1] };
  for (const bad of [{}, { a: ['OTHER', 900, 1000, date] }, { a: ['KEY', 90, 99, date] }]) assert.equal(select(flat, { grades: bad }).length, 0);
  assert.equal(select(flat)[0].sales, undefined);
  assert.equal(select(flat, { sales: { a: [1, day(3), 5, day(2)] } })[0].sales, 5);
  assert.equal(select(flat, { sales: { a: [1, day(3), 5, day(20)] } })[0].sales, undefined);
  const second = { ...entry(), id: 'b', plan: { ...entry().plan, buy: true } }, other = { ...entry(), plan: { ...entry().plan, plan: 'priority' } };
  const both = { dates: [day(28), day(14)], shops: { x: { a: [50000, 50000], b: [50000, 50000] }, y: { a: [49000, 49000], b: [49000, 49000] } } };
  const rows = watch.select([entry(), other, second], { date, histories: [both], grades: { ...grades, b: grades.a } });
  assert.deepEqual(rows.map(row => [row.id, row.plans.length]), [['b', 1], ['a', 2]]);
  assert.ok(!('quotes' in rows[0]) && !('identity' in rows[0]), 'the shop-by-shop prices stay out of the digest');
});

test('each stay is recorded once, with the first day it could be bought, and can be checked later', () => {
  const shown = (buy, price = 20000) => [{ ...select({ x: [50000, 50000, 1], y: [49000, 49000, 1] })[0], offer: { price }, plans: [{ ...entry().plan, buy }] }];
  let rows = watch.merge([], shown(false, 22800), '2027-01-01');
  rows = watch.merge(rows, shown(true, 19800), '2027-01-03');
  rows = watch.merge(rows, shown(true, 15000), '2027-01-04');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].from, rows[0].to, rows[0].price, rows[0].bought.date, rows[0].bought.price], ['2027-01-01', '2027-01-04', 22800, '2027-01-03', 19800]);
  assert.equal(watch.merge(rows, shown(false), '2027-02-01').length, 2, 'a later return is a new stay');
  const later = { dates: ['2027-05-01'], shops: { x: { a: [44100] }, y: { a: [44100] } } };
  assert.deepEqual(watch.review(rows, later, new Map([['a', 52800]]), '2027-05-01').map(row => [row.days, row.buybackPct, row.psa10Pct]), [[120, -10, 10]]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'new-pack-'));
  try {
    fs.mkdirSync(path.join(root, 'work'));
    watch.record(root, shown(true), '2027-01-01'); watch.record(root, [], '2027-01-02');
    assert.equal(watch.read(path.join(root, watch.FILE)).length, 1);
    assert.deepEqual(watch.build(root, [{ id: 'user-value' }], date), [], 'nothing to show needs no history');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the digest keeps it apart from the candidates, and every job that saves the digest saves the record', () => {
  const source = name => fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n');
  const builder = source('build_daily_digest.js'), call = builder.indexOf('  addNewPackWatch(root, digest, personal');
  assert.ok(call > builder.indexOf('digest.storeSheet = storeSheet') && call < builder.indexOf('addWarningRegistry(root, digest, now, {personal, previousSheet'), 'after the sheet, before the cautions');
  assert.match(builder, /if \(!replay\) watch\.record\(/);
  for (const name of ['build_store_sheet.js', 'build_ai_picks.js', 'psa10_rate_reference.js']) assert.ok(!/newPack|new_pack/.test(source(name)), name);
  for (const name of fs.readdirSync(path.join(__dirname, '../.github/workflows'))) {
    const text = source('../.github/workflows/' + name);
    assert.equal(text.includes('git add work/new-pack-watch.jsonl'), text.includes('git add work/fair-price-watch.jsonl'), name);
  }
  assert.ok(fs.existsSync(path.join(__dirname, 'new-pack-watch.jsonl')), 'git add needs the file');
});

test('the section is folded while waiting, open on a day a card can be bought, and always shows both figures', () => {
  const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
  const script = Array.from(page.matchAll(/<script>([\s\S]*?)<\/script>/g)).at(-1)[1], render = script.slice(0, script.indexOf('  prepareOffline().then'));
  const html = vm.runInNewContext(render + '\nreturn function(cards){CARD_WARNINGS={};LEGACY_WARNINGS={};return newPackHtml(cards,[{id:"user-value",name:"バリュー",url:"https://example.invalid/?psaPlan=value"}]);};})()',
    { URL, document: { getElementById: key => ({ meta: {}, list: {} })[key] } });
  assert.equal(html(undefined), ''); assert.equal(html([]), '');
  const base = { ...select({ x: [51000, 50000, 1], y: [50000, 49500, 1] })[0] }, waiting = html([base]);
  assert.match(waiting, /<details class="formal"><summary>新しいパックの注目 1枚・値段待ち</);
  assert.match(waiting, /ギリギリライン <strong>¥20,000<\/strong>.*期待利益 <b>¥13,859<\/b>.*資金効率 <b class="use-good">◎年159%/);
  assert.match(waiting, /今の最安 ¥22,800 店B・<span[^>]*>ラインまで あと ¥2,800/);
  assert.match(waiting, /PSA10 ¥48,000（ポケチャ 12\/31）・買取 4週で-2%（3店）・10取得率 90%・取引数は未確認/);
  assert.match(waiting, /候補とは別のお試し。出品数とPSA9の値段は未確認なので、1種類は鑑定中も入れて2枚まで/);
  const ready = html([{ ...base, sales: 5, offer: { price: 19800, store: '店', at: at(2) }, plans: [{ ...base.plans[0], buy: true }] }]);
  assert.match(ready, /<details class="formal" open><summary>新しいパックの注目 1枚・ライン以下 1枚</);
  assert.match(ready, /今の最安 ¥19,800 店・<span class="within">✓ ライン以下<\/span>/);
  assert.match(ready, /取引 30日で5件以上/);
  assert.match(html([{ ...base, sales: 0, offer: null }]), /通販に在庫なし.*取引 30日でなし/);
  assert.match(html([{ ...base, offer: { price: 30000, store: '店', at: '2026-12-22T11:00:00Z', old: true } }]), /今の最安 ¥30,000 店（12\/22確認）/);
});
