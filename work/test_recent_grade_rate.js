// The PSA10 rate the profits use mixes in the cards graded after the saved official count.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mock } = require('node:test');
const root = path.join(__dirname, '..');
const model = require(path.join(root, 'gemrate-pop-model'));
const { load } = require('./audit_search_profit_consistency');

const close = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const row = (ten, total, date = '2026-12-22') => ['exact-print', ten, total, date, 'https://www.gemrate.com/item-details'];
const summary = (r, points = []) => model.summarize(r, [...points, [r[3], r[1], r[2]]]);
const saved = { ten: 800, total: 1000, rate: 80, f: '2026-10-18T19:31:56.043Z', sh: '26' };
const id = 'rate-fixture';

{ // 1000 -> 1200 cards: 200 recent ones at 50% against 75% all-time, mixed half and half.
  const r = row(900, 1200), x = model.gradeRate(saved, r, summary(r));
  close(x.cumulative, 75); close(x.recent, 50); close(x.rate, 62.5);
  assert.deepEqual([x.count, x.from, x.to], [200, '2026-10-18', '2026-12-22']);
}
{ // A better recent rate raises it too.
  const r = row(1000, 1200), x = model.gradeRate(saved, r, summary(r));
  assert(x.rate > x.cumulative && x.rate < x.recent);
}
{ // Too few recent cards keep the all-time rate.
  const r = row(805, 1019), x = model.gradeRate(saved, r, summary(r));
  assert.equal(x.recent, null); close(x.rate, 805 / 1019 * 100);
}
{ // Corrections, other prints, newer official counts, card sets and missing data change nothing.
  const r = row(900, 1200), s = summary(r);
  for (const bad of [{ ...saved, ten: 950 }, { ...saved, total: 1300 }, { ...saved, f: '2026-12-22T00:00:00Z' },
    { ...saved, f: '2026-12-25T00:00:00Z' }, { ...saved, f: null }, { ...saved, bundle: true }, { ...saved, rate: null }, null]) {
    assert.equal(model.gradeRate(bad, r, s), null);
  }
  assert.equal(model.gradeRate(saved, r, null), null);
}
{ // An official count older than 200 days gives way to the 200-day GemRate window.
  const r = row(900, 1200);
  const x = model.gradeRate({ ...saved, f: '2026-01-01T00:00:00Z' }, r, summary(r, [['2026-11-22', 850, 1100]]));
  assert.equal(x.from, '2026-11-22'); assert.equal(x.count, 100); close(x.recent, 50);
}

{ // Owner 12-31: the all-time rate (what PSA's page shows) is handed on only when the used rate is 10 points or more away.
  const at = (ten, total) => { const r = row(ten, total); return model.gradeRate(saved, r, summary(r)); };
  close(at(900, 1200).apart, 75);
  const near = at(920, 1200);
  assert(near.cumulative - near.rate > 8 && near.cumulative - near.rate < 10 && !('apart' in near));
  const low = { ...saved, ten: 300, rate: 30 }, up = row(500, 1200), better = model.gradeRate(low, up, summary(up));
  assert(better.rate - better.cumulative >= 10 && better.apart === better.cumulative, 'a much better recent rate too');
}

const r = row(900, 1200);
const data = { source: 'GemRate', grader: 'PSA', cards: { [id]: r, 'only-gemrate': r },
  population: { version: 1, rule: 'same-source-exact-print-dated-v1', cards: { [id]: summary(r), 'only-gemrate': summary(r) } } };
{ // Applying keeps the official numbers for display, adds no card, and is safe to repeat.
  const population = { [id]: { ...saved }, other: { ...saved } };
  assert.equal(model.applyGradeRates(population, data), 1);
  assert.equal(model.applyGradeRates(population, data), 0);
  close(population[id].rate, 62.5);
  assert.equal(population[id].savedRate, 80);
  assert.equal(population[id].ten, 800);
  assert.deepEqual(population.other, saved);
  assert(!population['only-gemrate']);
  assert.equal(model.applyGradeRates({ [id]: { ...saved } }, { ...data, source: 'other' }), 0);
  assert.equal(model.applyGradeRates({ [id]: { ...saved } }, null), 0);
}
{ // The daily jobs run app.js with the mixed rate, down to the assumption used for profits.
  const files = { 'data/gemrate-reference-summary.json': data, 'data/psa-population-summary.json': { cards: { [id]: { ...saved } } } };
  const read = fs.readFileSync;
  const readMock = mock.method(fs, 'readFileSync', (target, ...args) => {
    const fixture = files[path.relative(root, String(target)).split(path.sep).join('/')];
    return fixture ? JSON.stringify(fixture) : read(target, ...args);
  });
  try {
    const marker = '// Browser event bindings start here;', app = read(path.join(root, 'app.js'), 'utf8');
    const { state } = load(app.replace(marker,
      `state.fixtureInput = buildScenarioInput; state.fixtureNote = recentGradeNote; state.fixtureAll = allTimeRateNote; state.fixtureCells = cardComparisonHtml;\n${marker}`), '2026-12-23T06:00:00.000Z');
    const card = { id, price: 10000, psa10: 30000, official: state.psaPopulation[id] };
    const now = state.fixtureInput(card, 'clean', 30000).assumptions;
    close(now.hitRate, 0.625);
    assert.equal(now.hitRateSource, '累計＋最近の鑑定');
    assert.match(state.fixtureNote(card.official), /累計 75\.0%.*200枚（50\.0%）/);
    assert.equal(state.fixtureAll(card.official, 62.5), '累計75%');
    assert.equal(state.fixtureAll(card.official, 80), '', 'a trial rate is not the used rate');
    assert.equal(state.fixtureAll(saved, 80), '');
    const cells = (official, rate) => state.fixtureCells({ ...card, official }, {}, null, rate, null, '—');
    assert.match(cells(card.official, 62.5), /<dt>PSA10率<\/dt><dd>62\.5%<small>累計75%<\/small><\/dd>/);
    assert(!cells(saved, 80).includes('累計'));
    const old = state.fixtureInput({ ...card, official: saved }, 'clean', 30000).assumptions;
    close(old.hitRate, 0.8);
    assert.equal(old.hitRateSource, 'PSA公式取得率');
  } finally {
    readMock.mock.restore();
  }
}
{ // The page applies it right after loading, before the first search.
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert(!/old\.rate\.toFixed/.test(app), 'the old official rate is shown as saved, not mixed');
  assert(app.includes('(old.savedRate??old.rate).toFixed(1)'));
  assert.match(fs.readFileSync(path.join(__dirname, 'build_market_backtest.js'), 'utf8'),
    /gemRateModel\.applyGradeRates\(officialData\.cards \|\| \{\}, gemRate\);/, 'the daily prediction record uses the same rate');
  assert.match(app, /state\.gemrateSupply = gemRateSupplyWindows\(gemrateData\);\r?\n\s*applyRecentGradeRates\(state\.psaPopulation, gemrateData\);/);
}
console.log('PASS recent PSA10 rate: mix, guards, display values and daily-job parity');
