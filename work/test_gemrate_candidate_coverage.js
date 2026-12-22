const assert = require('node:assert/strict');
const { classify } = require('./gemrate_candidate_coverage');
const { evaluate } = require('./progress_watch');
const fixture = require('./fixtures/gemrate-digest-candidates-20261222.json');
const config = require('./fixtures/gemrate-collector-config-20261222.json');
const reasons = require('./gemrate-candidate-reasons.json');
const reference = { cards: Object.fromEntries(fixture.linkedIds.map(id => [id, true])) };
const progress = { sets: {
  SM11: { status: 'failed', reason: 'page-not-ready' },
  SV10: { status: 'failed', reason: 'set-option-mismatch' },
} };

const covered = classify(fixture, config, reference, progress, reasons);
assert.deepEqual({
  total: covered.total, linked: covered.linked.length,
  queued: covered.queued.length, reasoned: covered.reasoned.length, gaps: covered.gaps,
}, { total: 53, linked: 26, queued: 25, reasoned: 2, gaps: [] });
assert.deepEqual(covered.reasoned.sort(), ['pk-20743', 'x-585230']);
assert(covered.queued.includes('pk-4687') && covered.queued.includes('pk-65285'));
assert(covered.queued.includes('x-91263'), 'a yearly SM-P route covers the printed promo code');

const gap = classify(fixture, config, reference, progress, {});
assert.deepEqual(gap.gaps.sort(), covered.reasoned);
const unqueued = { ...config, advancedExpansion: {
  targets: config.advancedExpansion.targets.filter(set => set.setCode !== 'S-P'),
} };
assert.deepEqual(classify(fixture, unqueued, reference, progress, reasons).gaps.sort(),
  ['x-106796', 'x-91113', 'x-91114', 'x-91127']);
const matched = { sets: { SM11: { status: 'matched' } } };
assert.deepEqual(classify(fixture, config, reference, matched, reasons).gaps.sort(), ['pk-4687', 'x-104582']);

const watch = evaluate({
  digest: fixture, gemrate: config, gemrateReference: reference, gemrateProgress: progress, gemrateReasons: reasons,
}, Date.parse(fixture.date)).items.gemrateExpansion;
assert.deepEqual(watch.candidates, { date: fixture.date, total: 53, linked: 26, queued: 25, reasoned: 2, gaps: 0 });

const releaseFixture = {
  date: fixture.date,
  storeSheet: { rows: [
    { id: 'xy-promo', name: 'レックウザ: プロモ[XY-P 232/XY-P]' },
    { id: 'bw-promo', name: 'ピカチュウ [BW-P 123]' },
    { id: 'old-set', name: 'ピカチュウ [SM1M 001/060]' },
    { id: 'modern-unmapped', name: 'ピカチュウ', releaseYear: 2017 },
    { id: 'later-xy-promo', name: 'ピカチュウ [XY-P 321/XY-P]' },
    { id: 'xy-best', name: 'ピカチュウ [XY-BEST 001/171]' },
    { id: 'unknown', name: 'ピカチュウ' },
    { id: 'manual', name: 'グレイシアVMAX [S6A 077/069]' },
  ] },
};
const releaseConfig = { targets: [] };
const emptyReference = { cards: {} };
const manualReasons = { manual: {
  setCode: 'S6A', reason: 'source-discrepancy-hold', sourceDate: '2026-12-19', detail: 'Fixture source discrepancy',
} };
const catalogById = new Map([['later-xy-promo', { releaseYear: 2017 }]]);
const releases = classify(releaseFixture, releaseConfig, emptyReference, null, manualReasons, catalogById);
assert.deepEqual(releases.reasoned, ['xy-promo', 'bw-promo', 'old-set', 'manual']);
assert.deepEqual([...releases.automaticReasons], [
  ['xy-promo', 'old-card-deferred'],
  ['bw-promo', 'old-card-deferred'],
  ['old-set', 'old-card-deferred'],
]);
assert.deepEqual(releases.gaps, ['modern-unmapped', 'later-xy-promo', 'xy-best', 'unknown']);
const releaseWatch = evaluate({
  digest: releaseFixture, gemrate: releaseConfig, gemrateReference: emptyReference,
  gemrateReasons: manualReasons, gemrateCatalogById: catalogById,
}, Date.parse(releaseFixture.date)).items.gemrateExpansion;
assert.deepEqual(releaseWatch.candidates, { date: fixture.date, total: 8, linked: 0, queued: 0, reasoned: 4, gaps: 4 });
console.log('PASS GemRate digest candidates are linked, queued or reasoned');
