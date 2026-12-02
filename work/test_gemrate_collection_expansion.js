const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const core = require('./gemrate-collector-extension/core');
const { build } = require('./build_gemrate_collector_config');
const expansion = require('./gemrate_collection_expansion');
const receipts = require('./gemrate_browser_receipts');
const inbox = require('./gemrate_private_inbox');
const { assessExpansion } = require('./gemrate_promotion_review');

const ROOT = path.resolve(__dirname, '..');
const PLAN = 'work/gemrate-collection-expansion.json';
const plan = expansion.load(ROOT);
const config = require('../data/gemrate-collector-config.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const targets = core.withExpansion(config.targets, config.expansion.targets);
assert.equal(hash(JSON.stringify(config.targets)), config.version);
assert.equal(hash(JSON.stringify(targets)), config.expansion.version);
const expected = expansion.active(plan);
assert.deepEqual(config.expansion.targets.map(s => s.setCode), expected.map(s => s.setCode));
const pending = targets.filter(s => s.provisional);
assert.deepEqual(pending.map(s => s.setCode), expected.filter(s => !config.targets.some(r=>r.setCode===s.setCode)).map(s => s.setCode));
const base = config.targets.filter(s => !expected.some(r=>r.setCode===s.setCode));
const sample = expansion.active({ ...plan, activeStage: 1 }).map(s=>({...s, url:core.url(s), cards:0, provisional:true}));
const plusCodes = ['SM3+', 'SM4+', 'SM5+'];
// Owner 2026-12-02: the plus sets fill more in-range cards than the other first-stage sets, so they lead the first stage.
assert.deepEqual(plan.candidates.slice(0, 3).map(s => s.setCode), plusCodes);

const start = Date.parse('2026-11-29T15:00:00Z');
function replay(sets, days) {
  const first = [], counts = {}, state = { sets: {}, attempts: [] };
  let largest = 0;
  for (let day = 0; day < days; day++) {
    let used = 0;
    for (let slot = 0; slot <= 25; slot++) {
      const at = new Date(start + day * core.DAY + slot * 60000).toISOString();
      const set = core.choose(sets, state, at);
      if (!set) break;
      used++;
      state.attempts.push({ at });
      if (!state.sets[set.setCode] && set.provisional) first.push(set.setCode);
      state.sets[set.setCode] = { checkedAt: at };
      if (!set.cards) state.newSetDay = core.day(at);
      if (day >= 35) counts[set.setCode] = (counts[set.setCode] || 0) + 1;
    }
    largest = Math.max(largest, used);
    assert(used <= 25);
  }
  return { first, largest, counts };
}

const initial = replay([...base,...sample], 35);
assert.deepEqual(initial.first, sample.map(s => s.setCode), 'previous collection rechecks must not starve the ranked queue');
const full = [...base, ...expansion.active({ ...plan, activeStage: 4 })].map(s => ({ ...s, cards: 1 }));
const steady = replay(full, 105);
assert(steady.largest <= 25);
for (const s of full) {
  const cadence = s.cadenceDays || (s.year <= 2019 ? 7 : 1);
  assert(steady.counts[s.setCode] >= Math.floor(70 / cadence) - Number(cadence > 1), s.setCode);
}
const at = new Date(start).toISOString();
assert.equal(core.choose(targets, { attempts: Array(25).fill({ at }) }, at), null);
assert(core.hasBudget({ attempts: Array(24).fill({ at }) }, at));
assert(core.hasBudget({ attempts: Array(25).fill({ at }) }, new Date(start + core.DAY).toISOString()));

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemrate-expansion-'));
const root = path.join(temp, 'repo'), store = path.join(temp, 'private');
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};
try {
  fs.mkdirSync(store);
  fs.writeFileSync(path.join(store, '.gitignore'), '*\n');
  write(path.join(root, PLAN), { ...plan, activeStage: 1 });
  write(path.join(root, 'work/gemrate-reviewed-sets.json'), { version: 1, sets: [] });
  write(path.join(root, 'data/ui/manifest.json'), {});
  write(path.join(root, 'data/ui/gemrate-reference-summary.json'), {});
  const candidate = sample.find(s => s.setCode === 'CLF');
  const job = '11111111-1111-4111-8111-111111111111';
  const page = { url: candidate.url, grader: 'psa', category: 'tcg-cards', language: 'Japanese',
    set: candidate.set, selectedSet: candidate.set, year: candidate.year,
    updated: '2026-11-30', checkedAt: at, csvRows: 1, setTotals: { psa10: 1, total: 2 } };
  const blob = 'blob:https://www.gemrate.com/test';
  const meta = { version: 1, kind: 'gemrate-normal-csv-v1', jobId: job, setCode: candidate.setCode, page,
    exportIntent: { kind: 'normal-export-dom-v1', pageUrl: page.url, url: blob, downloadName: 'export.csv', clickedAt: at, capturedAt: at },
    download: { state: 'complete', url: blob, referrer: '', startTime: at, endTime: at } };
  const csv = Buffer.from('Card #,Name,Parallel,Gems,Total\n1,Bulbasaur,Base,1,2\n');
  meta.download.fileSize = csv.length;
  assert.throws(() => core.decide(candidate, null, { ...page, selectedSet: null }), /set-option-mismatch/);
  assert.throws(() => receipts.validate({ ...meta, page: { ...page, selectedSet: null } }, csv, root), /unproven/);
  assert.throws(() => receipts.validate({ ...meta, exportIntent: undefined }, csv, root), /unproven/);
  assert(core.decide(candidate, null, page).exportCsv);
  const proof = receipts.validate(meta, csv, root);
  write(path.join(store, 'proof.json'), proof);
  const context = { language: 'Japanese', set: candidate.set, year: candidate.year, grader: 'PSA',
    sourceUpdatedDate: page.updated, retrievedAt: page.checkedAt, pageUrl: page.url,
    contextProof: 'sha256:' + hash(fs.readFileSync(path.join(store, 'proof.json'))) };
  const scope = inbox.validate({ context, proofFile: 'proof.json', csvSha256: hash(csv) }, csv, store, root);
  assert(scope.provisional);
  const card = { id: 'bulbasaur', identityKey: 'fixture', language: 'ja', name: '\u30d5\u30b7\u30ae\u30c0\u30cd [CLF 001/032]' };
  const english = { bulbasaur: { englishName: 'Bulbasaur [CLF 001/032]' } };
  assert.equal(assessExpansion(csv, scope, [card], english, []).matched, 1);
  assert.equal(assessExpansion(csv, scope, [{ ...card, language: 'en' }], english, []).matched, 0);
  assert.equal(assessExpansion(csv, scope, [{ ...card, name: card.name.replace('/032', '/033') }], english, []).matched, 0);
  assert.equal(assessExpansion(csv, scope, [{ ...card, name: card.name.replace('[', ' :1ED [') }], english, []).matched, 0);
  assert.equal(assessExpansion(csv, { ...scope, denominator: undefined }, [card], english, []).matched, 0);

  const first = expansion.monitor(root, store, { advance: true, at });
  assert.equal(first.status, 'reconciliation-hold');
  assert.equal(first.unresolved.length, 10);
  assert.equal(expansion.load(root).activeStage, 1);
  const held = sample[0];
  const holdReceipt = { version: 1, kind: 'gemrate-source-hold-v1', jobId: job,
    setCode: held.setCode, url: held.url, at, temporary: false, reason: 'set-option-mismatch' };
  const holdPath = path.join(store, 'browser-receipts', job + '.receipt.json');
  write(holdPath, holdReceipt);
  write(path.join(store, 'browser-receipts.json'), { receipts: {
    [job]: { held: true, status: 'complete', setCode: held.setCode, metadataSha256: hash(fs.readFileSync(holdPath)) }
  } });
  expansion.markReferenceOnly(root, store, held.setCode, job, 'No exact option');
  write(path.join(store, 'manifest.json'), { files: sample.slice(1).map(s => ({ status: 'review',
    context: { set: s.set, year: s.year }, expansionReview: { setCode: s.setCode, matched: 0, reason: 'fixture' } })) });
  const ui = path.join(root, 'data/ui/gemrate-reference-summary.json');
  fs.truncateSync(ui, 2 * 1024 ** 2);
  const blocked = expansion.monitor(root, store, { advance: true, at });
  assert.equal(blocked.status, 'capacity-hold');
  assert.deepEqual(blocked.overBudget, ['gemrateUi']);
  assert.equal(expansion.load(root).activeStage, 1);
  fs.truncateSync(ui, 2);
  write(path.join(root, 'data/gemrate-reference-summary.json'), { version: 2, source: 'GemRate', grader: 'PSA', cards: {} });
  const output = path.join(root, 'data/gemrate-collector-config.json');
  const firstConfig = build(root), firstBytes = fs.readFileSync(output);
  assert.deepEqual(build(root), firstConfig);
  assert.deepEqual(fs.readFileSync(output), firstBytes);
  assert.deepEqual(firstConfig.expansion.targets.filter(s => plusCodes.includes(s.setCode)).map(s => s.setCode), plusCodes);
  assert.equal(expansion.monitor(root, store, { advance: true, at }).advancedTo, 2);
  assert.equal(expansion.load(root).activeStage, 2);
  const secondConfig = build(root), secondTargets = core.withExpansion(secondConfig.targets, secondConfig.expansion.targets);
  assert.equal(firstConfig.version, secondConfig.version);
  assert.notEqual(firstConfig.expansion.version, secondConfig.expansion.version);
  assert.equal(hash(JSON.stringify(secondTargets)), secondConfig.expansion.version);
  const plusTargets = secondTargets.filter(s => plusCodes.includes(s.setCode));
  assert.deepEqual(plusTargets.map(s => s.setCode), plusCodes);
  assert(plusTargets.every(s => s.provisional && s.cards === 0 && s.cadenceDays === 10));
  assert.deepEqual(core.applyConfig({ config: firstConfig.expansion.targets }, {
    schema: secondConfig.schema, version: secondConfig.expansion.version, targets: secondTargets
  }, at).config, secondTargets);
  assert.deepEqual(replay(secondTargets, 35).first, secondTargets.map(s => s.setCode));
  for (const s of plusTargets) {
    assert.throws(() => core.decide(s, null, { ...page, url: s.url, set: s.set, year: s.year, selectedSet: null }), /set-option-mismatch/);
  }
  const receiptLedger = JSON.parse(fs.readFileSync(path.join(store, 'gemrate-expansion-capacity.json')));
  assert.equal(receiptLedger.advancedTo, 2);
  assert(expansion.estimate({ data: 0, ui: 0, gemrateUi: 0, private: 24 * 1024 ** 3 }, []).overBudget.includes('private'));
} finally {
  assert.equal(path.dirname(temp), os.tmpdir());
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log(JSON.stringify({ result: 'PASS', firstStagePeak: initial.largest, fullyReviewedPeak: steady.largest,
  firstStageOrder: initial.first }));
