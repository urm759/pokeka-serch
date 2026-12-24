const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const popModel = require('../gemrate-pop-model');
const bottomWatch = require('./bottom_watch');
const { privateLeaks, priceLeaks } = require('./enforce_overseas_publication');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bottom-watch-'));
const write = (file, value) => {
  const to = path.join(root, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, JSON.stringify(value));
};
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const DAY = 86400000, asOf = '2026-12-07', now = Date.parse(asOf + 'T03:00:00Z');
const dates = [];
for (let t = Date.parse('2026-09-01'); t <= Date.parse(asOf); t += DAY) dates.push(new Date(t).toISOString().slice(0, 10));
// [date, raw, psa10, listings, tv7, tv30, psaTx7, psaTx30, rawLow, psaLow]
const series = (psa10, raw, trades) => dates.map((d, i) => [d, raw(d, i), psa10(d, i), 5, 1, 3, 1, trades(d, i), null, null]);
const fellThenFlat = d => d < '2026-11-10' ? 20000 : d < '2026-11-20' ? 17000 : 15000;
write('work/market_stability_history.json', { dates, cards: {
  // A: fell 25% from the 91-day high, flat for 2+ weeks, raw flat, trades kept, fewer listings, slower PSA10 growth.
  a: series(fellThenFlat, () => 3000, () => 10),
  // B: still falling every day.
  b: series((d, i) => 30000 - i * 100, () => 3000, () => 10),
  // C: below stage 2 (PSA10 under 10,000 yen).
  c: series(d => d < '2026-11-10' ? 9000 : 7000, () => 1000, () => 10),
  // D: price flat after a fall, but raw falling, trades dried up and listings rising.
  d: series(fellThenFlat, (d, i) => 4000 - i * 15, (d, i) => i < 80 ? 10 : 2),
}});
const receipts = ['2026-11-22', '2026-12-06'];
const listing = (psa, raw) => ({ identityKey: 'k', days: Object.fromEntries(receipts.map((d, i) => [d, [i, psa[i], 1, i, raw, 1]])) });
write('work/mintore-listing-history/2026-12.json', { version: 1, source: 'MINTORE', receipts: receipts.map(d => [d + 'T03:00:00Z']),
  cards: { a: listing([10, 6], 3), b: listing([5, 5], 3), c: listing([5, 4], 3), d: listing([4, 9], 3) } });
const popRow = ['k', 200, 320, '2026-12-05', 'https://www.gemrate.com/x'];
write('data/gemrate-reference-summary.json', { cards: { a: popRow }, population: { version: 1, cards: {
  a: popModel.summarize(popRow, [['2026-09-25', 100, 200], ['2026-11-10', 190, 300], ['2026-12-05', 200, 320]]) } } });
write(bottomWatch.HISTORY_FILE, { version: 1, days: [{ date: '2026-07-01', cards: { old: [] } }, { date: asOf, cards: { stale: [] } }] });

async function render(digest) {
  const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
  const elements = { meta: {}, list: {} };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: id => elements[id] }, URL,
    fetch: async () => ({ ok: true, json: async () => digest }),
  });
  await new Promise(setImmediate);
  assert.ok(elements.list.innerHTML, elements.meta.textContent);
  return elements.list.innerHTML;
}

async function test() {
  const entry = (id, extra = {}) => ({ id, name: id.toUpperCase() + ' (x)', candidate: false, reasons: ['単体年換算資金効率条件', '仕入れ余裕率条件', '3つ目'], cap: 12000, buy: 16000, ...extra });
  const personal = [
    { id: 'user-priority', watch: [entry('a'), entry('b'), entry('c')] },
    { id: 'user-value', watch: [entry('a', { cap: 99999 }), entry('d')] },
  ];
  const result = bottomWatch.build(root, now, personal);
  assert.equal(result.asOf, asOf);
  assert.deepEqual(result.counts, { eligible: 3, listed: 1, atLeast4: 1, all5: 1 });
  const [a] = result.cards;
  assert.equal(a.id, 'a');
  assert.equal(a.signals, '11111');
  assert.equal(a.plan, 'プライオリティ', 'the first plan whose price window holds the card is used');
  assert.equal(a.dropPct, 25);
  assert.deepEqual([a.psa10, a.buy, a.cap, a.candidate], [15000, 16000, 12000, false]);
  assert.deepEqual(a.reasons, ['単体年換算資金効率条件', '仕入れ余裕率条件']);
  assert.equal(a.name, 'A');
  // Signal details for the card that stopped falling but has nothing else.
  const rows = read('work/market_stability_history.json').cards.d;
  const listings = require('./build_market_trend').listingDays(root, asOf);
  const d = bottomWatch.signalsFor('d', rows, listings, read('data/gemrate-reference-summary.json'), asOf);
  assert.deepEqual(d.values, [true, false, false, null, false]);
  // The answer-check record keeps listed cards, replaces today's entry and drops days past the window.
  const history = read(bottomWatch.HISTORY_FILE);
  assert.deepEqual(history.days.map(day => day.date), [asOf]);
  assert.deepEqual(Object.keys(history.days[0].cards), ['a']);
  assert.deepEqual(history.days[0].cards.a, [5, '11111', 15000, 3000, 5, 25, 0, 12000, 'user-priority']);
  for (const data of [result, history]) {
    assert.deepEqual(priceLeaks(data), []);
    assert.deepEqual(privateLeaks(data), []);
  }
  // A zero cap means "no paying price" and is not shown as a target.
  const zero = bottomWatch.build(root, now, [{ id: 'user-value', watch: [entry('a', { cap: 0, buy: null })] }]);
  assert.equal(zero.cards[0].cap, null);
  assert.equal(zero.cards[0].referenceBuy, 3000);
  const archived = read(bottomWatch.HISTORY_FILE);
  archived.days[0].cards.retired = [...archived.days[0].cards.a];
  archived.days[0].cards.retired[archived.columns.indexOf('plan')] = 'user-xp';
  write(bottomWatch.HISTORY_FILE, archived);
  const retiredProfile = { id: 'user-xp', watch: [entry('a', { cap: 99999 })] };
  assert.deepEqual(bottomWatch.build(root, now, [retiredProfile, ...personal]), result);
  assert.deepEqual(read(bottomWatch.HISTORY_FILE), archived, 'a rerun preserves the existing day containing a retired plan');
  const nextDay = '2026-12-08';
  const marketHistory = read('work/market_stability_history.json');
  marketHistory.dates.push(nextDay);
  write('work/market_stability_history.json', marketHistory);
  bottomWatch.build(root, now + DAY, [retiredProfile, ...personal]);
  const nextHistory = read(bottomWatch.HISTORY_FILE);
  assert.deepEqual(nextHistory.days[0], archived.days[0]);
  assert.equal(nextHistory.days[1].date, nextDay);
  assert.equal(nextHistory.days[1].cards.a[archived.columns.indexOf('plan')], 'user-priority');
  assert.equal(Object.hasOwn(nextHistory.days[1].cards, 'retired'), false);
  const html = await render({ generatedAt: new Date(now).toISOString(), profiles: [], bottomWatch: result });
  assert.match(html, /底値圏ウォッチ（参考）/);
  assert.doesNotMatch(html.match(/<section id="headline"[\s\S]*?<\/section>/)[0], /底値圏ウォッチ/);
  assert.match(html, /<a href="#bottom-watch">底値圏<\/a>/);
  assert.match(html, /<details class="digest-background"><summary>背景（毎日見なくてよい）<\/summary>.*<section id="bottom-watch"/);
  assert.match(html, /印 5\/5<\/span>A/);
  assert.match(html, /上限まで あと 4,000円/);
  assert.match(html, /候補から外れている理由：単体年換算資金効率条件 \/ 仕入れ余裕率条件/);
  assert.doesNotMatch(html, /何円まで上がる/);
  const zeroHtml = await render({ generatedAt: new Date(now).toISOString(), profiles: [], bottomWatch: zero });
  assert.match(zeroHtml, /上限が出ない（今の計算では利益なし）/);
  assert.match(zeroHtml, /参考買値 <b>¥3,000/);
  console.log('PASS bottom watch: five measured signals, stage-2 scope, cap gap, answer-check record and report section');
}

test().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
