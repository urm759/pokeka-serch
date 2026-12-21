'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { assemble: build } = require('./build_store_sheet');
const popModel = require('../gemrate-pop-model');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pop-surge-'));
const date = '2026-12-13', asOf = '2026-12-11';
const gemrate = { cards: {}, population: { cards: {} } };
const gemrateFile = path.join(root, 'data', 'gemrate-reference-summary.json');

function observed(id, increase, start = '2026-11-20', earlier = true) {
  const row = ['key-' + id, 10000 + increase, 20000, asOf, ''];
  const points = [[start, 10000, 19000], [asOf, row[1], row[2]]];
  if (earlier) points.unshift(['2026-10-31', 9940, 18000]);
  gemrate.cards[id] = row;
  gemrate.population.cards[id] = popModel.summarize(row, points);
}

function makeSheet(ids, reportDate = date) {
  fs.writeFileSync(path.join(root, 'data/pokemon-cards.json'), JSON.stringify(ids.map(id => ({id, p10tv30:id === 'high' ? 250 : 500}))));
  const candidates = ids.map(id => ({ id, name: id, cap: 1000, verdict: '価格次第' }));
  const sheet = build(root, { date: reportDate, profiles: [{ id: 'user-value', candidates }] });
  return { sheet, byId: Object.fromEntries(sheet.rows.map(row => [row.id, row])) };
}

const page = fs.readFileSync(path.join(__dirname, '..', 'digest.html'), 'utf8');
const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
const render = vm.runInNewContext(
  script.slice(0, script.indexOf('  prepareOffline().then')) + 'return storeSheetHtml;})()', { URL });

try {
  fs.mkdirSync(path.dirname(gemrateFile));
  observed('exact', 490);
  observed('below', 489);
  observed('short', 900, '2026-11-21');
  observed('invalid', 900);
  gemrate.population.cards.invalid[0] = 1;
  observed('no-earlier', 600, '2026-11-20', false);
  observed('high', 1100);
  observed('tied-a', 801);
  observed('tied-b', 801);
  observed('next', 700);
  fs.writeFileSync(gemrateFile, JSON.stringify(gemrate));

  const ids = ['exact', 'below', 'short', 'invalid', 'missing'];
  const { sheet, byId } = makeSheet(ids);
  assert.deepEqual(sheet.popSurgeRule, { thresholdPct: 4.9, measuredOn: date });
  assert.deepEqual(byId.exact.popSurge, { pct30: 4.9, recentDaily: 490 / 21, earlierDaily: 3, asOf, span:21, increase:490, trades30:500,
    monthlyIncrease:490 / 21 * 30, monthlyGrowthRate:490 / 21 * 30 / 10490 * 100 });
  for (const id of ids.slice(1)) assert.equal(Object.hasOwn(byId[id], 'popSurge'), false, id);
  assert.equal(makeSheet(ids, '2027-01-10').byId.exact.popSurge?.pct30, 4.9, '30-day-old observation');
  for (const reportDate of ['2027-01-11', '2026-12-10']) {
    assert.equal(Object.hasOwn(makeSheet(ids, reportDate).byId.exact, 'popSurge'), false, reportDate);
  }

  const html = render(sheet, []);
  const chip = '<span class="chip check" data-card-warning="supplyPressure" title="GemRate 30日（21日間の実測）でPSA10 +490枚（月+6.67%）・30日取引 500件">PSA10 増加</span>';
  const exactHtml = html.match(/<li id="sheet-exact"[\s\S]*?<\/li>/)[0];
  assert.ok(exactHtml.includes(chip));
  assert.ok(exactHtml.indexOf(chip) < exactHtml.indexOf('<details'), 'the chip is outside the folded details');
  assert.equal((html.match(/>PSA10 増加<\/span>/g) || []).length, 1);

  const noEarlier = makeSheet(['no-earlier', ...ids.slice(1)]).sheet;
  assert.equal(noEarlier.rows.find(row => row.id === 'no-earlier').popSurge.earlierDaily, null);
  assert.match(render(noEarlier, []), /月\+8\.09%/);

  const remaining = ['missing', 'extra1', 'extra2', 'extra3', 'extra4', 'extra5'];
  const ties = makeSheet(['high', 'tied-a', 'tied-b', 'next', 'exact', ...remaining]).sheet;
  assert.equal(ties.popSurgeRule.thresholdPct, 8.1);
  assert.deepEqual(ties.rows.filter(row => row.popSurge).map(row => row.id), ['high']);
  const highHtml = render(ties, []).match(/<li id="sheet-high"[\s\S]*?<\/li>/)[0];
  assert.match(highHtml, /class="chip check supply-strong"[^>]*>PSA10 増えすぎ<\/span>/);
  const capped = makeSheet(['high', 'tied-a', 'next', 'exact', ...remaining]).sheet;
  assert.equal(capped.popSurgeRule.thresholdPct, 7.1);
  assert.equal(capped.rows.filter(row => row.popSurge).length, capped.rows.length / 5);
  const small = makeSheet(['high', 'exact', 'below', 'missing']).sheet;
  assert.ok(small.rows.every(row => !Object.hasOwn(row, 'popSurge')), 'one mark would exceed 20%');

  fs.unlinkSync(gemrateFile);
  const missing = makeSheet(ids).sheet;
  assert.ok(missing.rows.every(row => !Object.hasOwn(row, 'popSurge')), 'missing GemRate file');
  assert.doesNotMatch(render({ rows: missing.rows }, []), /PSA10 増加/, 'old digests render without the new fields');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('PASS PSA10 population surge: threshold, evidence window, 20% cap, and unfolded warning');
