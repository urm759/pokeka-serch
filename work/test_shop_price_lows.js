'use strict';
// The 30-day record of the cheapest in-stock shop price: built from the saved offers only, display only.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const lows = require('./shop_price_lows'), sheet = require('./build_store_sheet');
const offer = (price, source = 'A店', analyzable = true) => ({ price, source, analyzable });
const at = (day, hour = 3) => `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

{ // one run per price, the day's lowest price wins, days without stock leave a gap
  let record = null;
  const see = (time, row) => { record = lows.update(record, time, { a: row }); };
  see(at(1), offer(1000)); see(at(2), offer(1000)); see(at(3), offer(1200));
  see(at(3, 5), offer(900, 'B店')); see(at(3, 6), offer(1500)); // sold at 900 later the same day
  see(at(4), offer(null, null)); see(at(5), offer(900, 'B店'));
  assert.deepEqual(record.cards.a, [['2026-12-01', '2026-12-02', 1000, 0], ['2026-12-03', '2026-12-03', 900, 1], ['2026-12-05', '2026-12-05', 900, 1]]);
  assert.deepEqual(lows.update(record, at(5, 7), { a: offer(900, 'B店') }), record, 'the same observation twice changes nothing');
  see(at(2, 9), offer(1)); assert.equal(record.cards.a.some(run => run[2] === 1), false, 'an older run finishing late cannot rewrite later days');
  assert.deepEqual(lows.summary(record, 'a', 950, '2026-12-05'), { line: 950, days: 4, hitDays: 2, lastHit: '2026-12-05', price: 900, shop: 'B店', day: '2026-12-05' });
  assert.equal(lows.summary(record, 'a', 800, '2026-12-05').hitDays, 0);
  assert.equal(lows.summary(record, 'unknown', 800, '2026-12-05').days, 0);
  assert.equal(lows.summary(record, 'a', 0, '2026-12-05'), null);
}
{ // a price drop on a day that extended a longer run keeps the earlier days
  let record = lows.update(null, at(1), { a: offer(1000) });
  record = lows.update(record, at(2), { a: offer(1000) }); record = lows.update(record, at(2, 8), { a: offer(700) });
  assert.deepEqual(record.cards.a, [['2026-12-01', '2026-12-01', 1000, 0], ['2026-12-02', '2026-12-02', 700, 0]]);
}
{ // days follow Japan time, runs older than 30 days are cut, cards without analysis never start a record
  assert.equal(lows.jstDay('2026-12-22T15:00:00.000Z'), '2026-12-23');
  const old = { version: 1, shops: ['A店'], cards: { a: [['2026-10-01', '2026-10-20', 5, 0], ['2026-11-01', '2026-11-30', 10, 0]], gone: [['2026-10-01', '2026-10-20', 5, 0]] } };
  const record = lows.update(old, at(23), { a: offer(null, null), gone: offer(null, null), other: offer(50, 'A店', false) });
  assert.deepEqual(record.cards, { a: [['2026-11-24', '2026-11-30', 10, 0]] });
}
{ // 2026-12-24: 晴れる屋2's 状態B-D prices of 12-07..12-24 are not a 状態A low
  const shop = '晴れる屋2状態A', clean = (runs, rows) => lows.withoutMixedConditions({ version: 1, shops: ['A店', shop], cards: { a: runs } }, rows).cards.a;
  const before = ['2026-12-01', '2026-12-05', 20000, 1], other = ['2026-12-10', '2026-12-10', 19800, 0];
  assert.deepEqual(clean([before, other, ['2026-12-11', '2026-12-14', 15000, 1], ['2026-12-16', '2026-12-23', 4400, 1]]), [before, other, ['2026-12-11', '2026-12-14', 15000, 1]]);
  assert.deepEqual(clean([before, ['2026-12-25', '2026-12-26', 9000, 1]]), [before, ['2026-12-25', '2026-12-26', 9000, 1]], 'a real fall after the repair stays');
  assert.deepEqual(clean([['2026-12-10', '2026-12-10', 4400, 0]]), [['2026-12-10', '2026-12-10', 4400, 0]], 'other shops are not touched');
  assert.equal(clean([['2026-12-16', '2026-12-23', 4400, 1]]), undefined, 'nothing to compare: unknown');
  assert.equal(clean([['2026-12-16', '2026-12-23', 4400, 1]], { a: { price: 20900 } }), undefined);
  assert.deepEqual(clean([['2026-12-16', '2026-12-23', 20000, 1]], { a: { price: 20900 } }), [['2026-12-16', '2026-12-23', 20000, 1]]);
  assert.equal(lows.withoutMixedConditions(null), null);
}
{ // the sheet: price in stock now, and the 30 days only when the card cannot be bought at the line
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-lows-')), write = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
  const ids = ['under', 'over', 'sold', 'never'];
  const candidate = id => ({ id, name: id + ' SR', buy: 1, cap: null });
  const digest = { date: '2026-12-23', profiles: [{ id: 'user-value', url: '/?psaPlan=value', candidates: ids.map(candidate) }] };
  const limits = new Map([['user-value', Object.fromEntries(ids.map(id => [id, { stress: 1000, stressProfit: 300, stressRoi: 25 }]))]]);
  const build = () => Object.fromEntries(sheet.assemble(root, digest, limits).rows.map(row => [row.id, row]));
  assert.equal('shopNow' in build().under, false, 'without the saved offers the sheet says nothing about them');
  write(lows.SEED, { version: 1, shops: ['晴れる屋2状態A'], cards: { over: [['2026-12-01', '2026-12-05', 980, 0], ['2026-12-06', '2026-12-23', 1300, 0]], sold: [['2026-12-01', '2026-12-05', 1200, 0]] } });
  write(lows.SNAPSHOT, { rows: { under: offer(900, 'カードラボ'), over: offer(1300, '晴れる屋2状態A'), sold: offer(null, null), never: offer(null, null) } });
  const rows = build();
  assert.deepEqual([rows.under.shopNow.price, rows.under.low30, rows.under.buy, rows.under.cap], [900, undefined, null, null], 'caps and the judged buy price stay as they were');
  assert.deepEqual([rows.over.low30.hitDays, rows.over.low30.lastHit, rows.over.low30.price], [5, '2026-12-05', 980]);
  assert.deepEqual([rows.sold.shopNow, rows.sold.low30.hitDays, rows.sold.low30.price, rows.never.low30.days], [null, 0, 1200, 0]);

  const page = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8'), script = page.match(/<script>([\s\S]*)<\/script>/)[1];
  const html = require('node:vm').runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) + 'return storeSheetHtml;})()', { URL })(sheet.assemble(root, digest, limits), digest.profiles);
  const text = id => html.match(new RegExp('<li id="sheet-' + id + '"[\\s\\S]*?</li>'))[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text('under'), /今の最安 ¥900 カードラボ/); assert.doesNotMatch(text('under'), /30日の最安|引きで届く/);
  assert.match(text('over'), /今の最安 ¥1,300 晴れる屋2 あと\d+%引きで届く.*30日でライン以下 5日（最安 ¥980）.*PSA10.*30日の最安 ¥980 晴れる屋2・最後にライン以下 12\/5/);
  assert.match(text('sold'), /通販に在庫なし.*PSA10.*30日の最安 ¥1,200 晴れる屋2・ライン以下なし/);
  assert.match(text('never'), /通販に在庫なし.*PSA10.*30日とも通販に在庫なし/);

  write(lows.SNAPSHOT, { rows: { sold: offer(null, null) }, lows: { version: 1, shops: ['A店'], cards: { sold: [['2026-12-20', '2026-12-20', 700, 0]] } } });
  assert.equal(build().sold.low30.hitDays, 1, 'the running record replaces the seed');
  fs.rmSync(root, { recursive: true });
}
{ // the published seed is a valid record of prices only
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', lows.SEED), 'utf8'));
  assert(Object.keys(seed.cards).length > 1000);
  for (const [id, runs] of Object.entries(seed.cards)) runs.forEach((run, i) =>
    assert(run.length === 4 && run[0] <= run[1] && run[2] > 0 && seed.shops[run[3]] && (!i || runs[i - 1][1] < run[0]), id));
}
console.log('PASS shop price lows: daily minimum, gaps, 30 days, shown on the sheet without changing caps');
