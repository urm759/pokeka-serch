'use strict';
// AIおすすめ: picks come only from formal candidates, use a past-only price outlook, and are display-only.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ai = require('./build_ai_picks');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-picks-'));
fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
const now = Date.parse('2026-12-07T03:00:00Z'), today = '2026-12-07';
const iso = n => new Date(Date.parse(today + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
// History row: [date, raw, psa10, listings, tv7, tv30, p10tv7, p10tv30]
const series = (fn, trades = 20) => Array.from({ length: 181 }, (_, i) => 180 - i).map(n => [iso(n), 5000, fn(n), 10, 1, 4, 3, trades]);
const cards = {};
// 120 "drop then recover" cards and 120 "rise then fall" cards make the past outlook groups.
for (let i = 0; i < 120; i++) {
  cards['down' + i] = series(n => n > 100 ? 50000 : n > 70 ? 40000 : 46000);   // -20% then back up
  cards['up' + i] = series(n => n > 100 ? 50000 : n > 70 ? 60000 : 52000);     // +20% then back down
  cards['flat' + i] = series(() => 50000);
}
// Today's candidates: a recent big drop, a recent big rise, a thin-trade card and an owner-only card.
cards.a = series(n => n > 20 ? 60000 : 48000);
cards.b = series(n => n > 20 ? 40000 : 50000);
cards.thin = series(n => n > 20 ? 60000 : 48000, 2);
cards.mine = series(n => n > 20 ? 60000 : 48000);
cards.wait = series(n => n > 20 ? 60000 : 48000);
fs.writeFileSync(path.join(root, 'work/market_stability_history.json'), JSON.stringify({ cards }));
const row = (id, buy, cap, profit, extra = {}) => ({ id, name: id + ' SR', buy, cap, profit, store: '晴れる屋2状態A', url: 'https://example.com/' + id, fresh: true, ...extra });
const digest = { profiles: [
  { id: 'V-median-main-20261111', name: '条件バリュー（中央値）', candidates: [row('a', 10000, 12000, 9000), row('b', 10000, 12000, 9000), row('thin', 10000, 12000, 9000),
    row('wait', 12500, 12000, 9000), row('stock', 9000, 12000, 9000, { stockWatch: true })] },
  { id: 'user-value', name: 'マイ条件・バリュー', candidates: [row('mine', 5000, 12000, 20000)] },
] };

const qualifies = (p, c) => ['a','thin','wait'].includes(c.id) && c.buy <= 12500;
const result = ai.build(root, digest, now, qualifies);
assert.equal(result.date, today);
assert(result.model.down.median > 0 && result.model.up.median < 0, 'outlook is learned from past outcomes only');
assert.equal(result.model.down.horizon, 60);
const ids = result.picks.map(r => r.id);
assert(ids.includes('a'), 'recent big drop with enough trades is picked');
assert(!ids.includes('mine'), "the owner's own lists are not used");
assert(!ids.includes('thin'), 'thin PSA10 trading is left out');
assert(!result.picks.concat(result.waits).some(r => r.id === 'stock'), 'out-of-stock rows are left out');
const a = result.picks.find(r => r.id === 'a');
assert.equal(a.group, 'down'); assert(a.psa10Outlook > a.psa10); assert(a.outlookProfit > a.profit);
assert(a.downsideProfit >= 0 && a.outlookProfit >= ai.RULE.minOutlookProfit);
const b = result.picks.concat(result.waits).find(r => r.id === 'b');
assert.equal(b, undefined, 'a formal candidate outside the owner plan is excluded before ranking');
assert.deepEqual(result.waits.map(r => r.id), ['wait'], 'above the cap by at most 10% goes to the wait list');
assert.match(result.note, /言語モデルは使わず/);
assert.match(result.note, /計算・上限・条件には使いません/);
const saved = JSON.parse(fs.readFileSync(path.join(root, ai.HISTORY_FILE), 'utf8'));
assert.deepEqual(Object.keys(saved.days), [today]);
assert.equal(saved.days[today].picks[0][0], result.picks[0].id);
// Future outcomes are never used: on an earlier "today" the model has no data past that date.
const early = ai.build(root, digest, Date.parse('2026-09-01T03:00:00Z'));
assert(early === null || early.model.down === null || early.model.down.n < result.model.down.n);
fs.rmSync(root, { recursive: true, force: true });

const page = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8');
assert.match(page, /aiPicksHtml\(d\.aiPicks,profiles,aiGroups\)/);
assert.match(page, /AIおすすめ（自動選定・参考）/);
assert.match(page, /正式条件と同じプランのマイ条件を満たす候補 .*枚から選んでいます/);
const builder = fs.readFileSync(path.join(__dirname, 'build_daily_digest.js'), 'utf8');
assert.match(builder, /AI picks not built/, 'a failure must not stop the daily article');
console.log('PASS AI picks: formal pool only, past-only outlook, trade/stock filters, wait list, history kept, display only');
