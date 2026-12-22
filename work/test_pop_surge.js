'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { assemble: build, supplyGrowthComparison } = require('./build_store_sheet');
const { addWarningRegistry } = require('./build_daily_digest');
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
  const chip = '<span class="chip check" data-card-warning="supplyPressure" title="GemRate 30日（21日間の実測）でPSA10 +490枚（月+6.67%）・30日取引 500件">PSA10の枚数 増加</span>';
  const exactHtml = html.match(/<li id="sheet-exact"[\s\S]*?<\/li>/)[0];
  assert.ok(exactHtml.includes(chip));
  assert.ok(exactHtml.indexOf(chip) < exactHtml.indexOf('<details'), 'the chip is outside the folded details');
  assert.equal((html.match(/>PSA10の枚数 増加<\/span>/g) || []).length, 1);

  const noEarlier = makeSheet(['no-earlier', ...ids.slice(1)]).sheet;
  assert.equal(noEarlier.rows.find(row => row.id === 'no-earlier').popSurge.earlierDaily, null);
  assert.match(render(noEarlier, []), /月\+8\.09%/);

  const remaining = ['missing', 'extra1', 'extra2', 'extra3', 'extra4', 'extra5'];
  const ties = makeSheet(['high', 'tied-a', 'tied-b', 'next', 'exact', ...remaining]).sheet;
  assert.equal(ties.popSurgeRule.thresholdPct, 8.1);
  assert.deepEqual(ties.rows.filter(row => row.popSurge).map(row => row.id), ['high']);
  const highHtml = render(ties, []).match(/<li id="sheet-high"[\s\S]*?<\/li>/)[0];
  assert.match(highHtml, /class="chip check supply-strong"[^>]*>PSA10の枚数 増えすぎ<\/span>/);
  const capped = makeSheet(['high', 'tied-a', 'next', 'exact', ...remaining]).sheet;
  assert.equal(capped.popSurgeRule.thresholdPct, 7.1);
  assert.equal(capped.rows.filter(row => row.popSurge).length, capped.rows.length / 5);
  const small = makeSheet(['high', 'exact', 'below', 'missing']).sheet;
  assert.ok(small.rows.every(row => !Object.hasOwn(row, 'popSurge')), 'one mark would exceed 20%');

  // Growth rank among cards that really trade: display only, on a fixed set of 40 cards.
  {
    const world = {cards: {}, population: {cards: {}}}, catalog = [];
    const add = (id, increase, price = 20000, trades = 50) => {
      const pop = ['key-' + id, 10000 + increase, 20000, asOf, ''];
      world.cards[id] = pop;
      world.population.cards[id] = popModel.summarize(pop, [['2026-11-20', 10000, 19000], [asOf, pop[1], pop[2]]]);
      catalog.push({id, snkPsa10Price: price, p10tv30: trades});
    };
    for (let i = 1; i <= 40; i++) add('c' + i, i * 20);
    add('cheap', 5000, 9999);
    add('idle', 5000, 20000, 4);
    const day = popModel.day(date), growth = supplyGrowthComparison(world, day, catalog);
    assert.deepEqual(growth.baseline, {cards: 40, low: 2.9, median: 5.6, high: 8.2});
    assert.deepEqual(growth('c40'), {top: 1, cards: 40, median: 5.6, word: '多め'});
    assert.equal(growth('c20').word, '普通');
    assert.equal(growth('c1').word, '少なめ');
    assert.equal(growth('c36').top, 10);
    assert.equal(growth('c1').top, 98);
    assert.equal(growth('cheap').top, 1, 'ranked against, but not part of, the trading cards');
    assert.equal(growth('unknown'), null);
    assert.equal(supplyGrowthComparison(world, day, catalog.slice(0, 29))('c1'), null, 'too few cards to compare');

    const file = (name, value) => fs.writeFileSync(path.join(root, 'data', name), JSON.stringify(value));
    file('gemrate-reference-summary.json', world);
    file('pokemon-cards.json', catalog);
    const evidence = {level: '高い', source: 'GemRate', days: 30, span: 21, increase: 720, trades30: 50,
      monthlyIncrease: 720 / 21 * 30, monthlyGrowthRate: 9.6};
    const digest = {date, market: {}, profiles: [], storeSheet: {rows: ['c36', 'c35', 'c15'].map(id => ({id, plans: []}))}};
    addWarningRegistry(root, digest, Date.parse(date + 'T00:00:00Z'), {personal: [{id: 'user-value', plan: {}, warningPsa9Net: {},
      supplyByCard: {c36: evidence, c35: {...evidence, days: 7}, c15: evidence}}]});
    assert.deepEqual(digest.market.growthBaseline, growth.baseline);
    assert.deepEqual(digest.cardWarnings.c36.supplyPressure, {...evidence, compare: {top: 10, cards: 40, median: 5.6, word: '多め'}});
    assert.equal(digest.cardWarnings.c35.supplyPressure.compare, undefined, 'a 7-day window is not ranked');
    assert.equal(evidence.compare, undefined, 'the evaluation evidence is not changed');
    const chipOf = vm.runInNewContext(
      script.slice(0, script.indexOf('  prepareOffline().then')) + 'return supplyPressureChip;})()', { URL });
    const c36 = chipOf(digest.cardWarnings.c36);
    assert.match(c36, />PSA10の枚数 増えすぎ 取引の20\.6倍<\/span>/);
    assert.match(c36, /取引の20\.6倍/);
    assert.match(c36, /取引のあるカード40枚の中で上から10%（真ん中は月\+5\.6%）/);
    assert.match(chipOf(digest.cardWarnings.c35), />PSA10の枚数 増えすぎ<\/span>/);
    assert.match(chipOf({supplyPressure: {...evidence, monthlyGrowthRate: 18, compare: {top: 1, cards: 40, median: 5.6, word: '多め'}}}), />PSA10の枚数 増えすぎ 月\+18%<\/span>/);
    // Not strong: the chip says how high the pace is, never a bare rank.
    const mild = word => chipOf({supplyPressure: {...evidence, increase: 40, monthlyIncrease: 57, monthlyGrowthRate: 3.13,
      compare: {top: 11, cards: 40, median: 1.7, word}}});
    for (const word of ['多め', '普通', '少なめ']) assert.ok(mild(word).includes('>PSA10の枚数 増え方 ' + word + ' 月+3.1%</span>'), word);
    assert.match(mild(undefined), />PSA10の枚数 増加<\/span>/, 'digests saved before the word was added');
    assert.doesNotMatch(mild('多め').replace(/title="[^"]*"/, ''), /上位/);
  }

  fs.unlinkSync(gemrateFile);
  const missing = makeSheet(ids).sheet;
  assert.ok(missing.rows.every(row => !Object.hasOwn(row, 'popSurge')), 'missing GemRate file');
  assert.doesNotMatch(render({ rows: missing.rows }, []), /PSA10 増加/, 'old digests render without the new fields');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('PASS PSA10 population surge: threshold, evidence window, 20% cap, and unfolded warning');
