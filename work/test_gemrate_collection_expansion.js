const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const previous = require('./fixtures/gemrate-v0.1.5');
const core = require('./gemrate-collector-extension/core');
const { build } = require('./build_gemrate_collector_config');
const expansion = require('./gemrate_collection_expansion');
const receipts = require('./gemrate_browser_receipts');
const inbox = require('./gemrate_private_inbox');
const csvImport = require('./gemrate_csv_import');
const { assessExpansion } = require('./gemrate_promotion_review');

const ROOT = path.resolve(__dirname, '..');
const PLAN = 'work/gemrate-collection-expansion.json';
const plan = expansion.load(ROOT);
const config = require('../data/gemrate-collector-config.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const oldTargets = [...previous.base, ...previous.staged];
assert.equal(config.expansion, undefined, 'the previous worker only reads the existing targets');
const targets = core.withExpansion(config.targets, config.advancedExpansion.targets);
const stage1Targets = core.withExpansion(config.targets, config.weeklyExpansion.targets);
assert.equal(hash(JSON.stringify(config.targets)), config.version);
assert.equal(hash(JSON.stringify(stage1Targets)), config.weeklyExpansion.version);
assert.equal(hash(JSON.stringify(targets)), config.advancedExpansion.version);
const expected = expansion.active(plan);
assert.deepEqual(config.advancedExpansion.targets.map(s => s.setCode), expected.map(s => s.setCode));
const pending = targets.filter(s => s.provisional);
assert.deepEqual(pending.map(s => s.setCode), expected.filter(s => !config.targets.some(r=>r.setCode===s.setCode)).map(s => s.setCode));
const base = config.targets.filter(s => !expected.some(r=>r.setCode===s.setCode));
const sample = expansion.active({ ...plan, activeStage: 1 }).map(s=>({...s, url:core.url(s), cards:0, provisional:true}));
const plusCodes = ['SM3+', 'SM4+', 'SM5+'];
const stage1Codes = ['M6A','M6','M5','M4','M3','M2A','M2','SV10','SV9A','SV9','SM4+'];
// 12-17 利用者承認：今の候補に効く未受領10セットを第2段の先頭に（名前は確認待ち）。
const stage2Codes = ['SM2L','SM8A','SM11','SM12','S4','S8','S9','S10P','SV1V','CLL','SM-P-2018','SM-P-2017','SML','SM5S','SM3+','SMP2','SM5+','SM6A','SM6B','SM-P-2019'];
const stage2Targets = config.advancedExpansion.targets.slice(stage1Codes.length);
assert.deepEqual(config.weeklyExpansion.targets.map(s => s.setCode), stage1Codes);
assert.deepEqual(config.weeklyExpansion.targets, config.advancedExpansion.targets.slice(0, stage1Codes.length));
assert.deepEqual(stage2Targets.map(s => s.setCode), stage2Codes);
assert(stage2Targets.every(s => s.cadenceDays === 7 && s.provisional));
assert.deepEqual(stage2Targets.filter(s => s.nameStatus === 'needs-confirmation').map(s => s.setCode),
  stage2Codes.filter(code => !code.startsWith('SM-P-')));
assert.equal(new Set(targets.map(s => s.setCode)).size, 55);
assert.deepEqual(sample.map(s => s.setCode), stage1Codes);
assert(sample.every(s => s.cadenceDays === 7 && s.year >= 2017));
assert.deepEqual(sample.filter(s => s.nameStatus === 'confirmed').map(s => s.setCode), ['SM4+']);
assert.equal(sample.filter(s => s.nameStatus === 'needs-confirmation').length, 10);

const start = Date.parse('2026-11-29T15:00:00Z');
function replay(sets, days, chooser = core.choose, usesNewSetSlot = core.usesNewSetSlot) {
  const first = [], counts = {}, schedule = [], starts = [], state = { sets: {}, attempts: [], checks: [] };
  let largest = 0;
  for (let day = 0; day < days; day++) {
    const daily = [];
    let newSuccesses = 0;
    for (let slot = 0; slot <= 25; slot++) {
      const at = new Date(start + day * core.DAY + slot * 60000).toISOString();
      const set = chooser(sets, state, at);
      if (!set) break;
      daily.push(set.setCode);
      state.attempts = [...state.attempts, { at }].slice(-100);
      if (!state.sets[set.setCode] && set.provisional) first.push(set.setCode);
      if (usesNewSetSlot(set, state.sets[set.setCode])) {
        state.newSetDay = core.day(at);
        newSuccesses++;
      }
      state.sets[set.setCode] = { checkedAt: at };
      state.checks = [...state.checks, { set: set.setCode, at }].slice(-100);
      if (day >= 35) counts[set.setCode] = (counts[set.setCode] || 0) + 1;
    }
    schedule.push(daily);
    starts.push(daily.length);
    largest = Math.max(largest, daily.length);
    assert(daily.length <= 25);
    assert(newSuccesses <= 1);
  }
  return { first, largest, counts, schedule, starts };
}

const baseline = replay(base, 105);
const initial = replay([...base,...sample], 35);
const recurring = replay([...base, ...sample.map(s => ({ ...s, provisional: false, cards: 1 }))], 105);
assert.deepEqual(initial.first, stage1Codes, 'existing rechecks leave room for the ranked queue');
const initialCompletionDay = initial.schedule.findIndex(day => day.includes(stage1Codes.at(-1))) + 1;
const baseCodes = new Set(base.map(s => s.setCode));
assert.deepEqual(new Set(previous.base.map(s => s.setCode)), baseCodes);
const oldReplay = replay(oldTargets, 105, previous.choose, previous.usesNewSetSlot);
const newReplay = replay(stage1Targets, 105);
const patrolChanges = oldReplay.schedule.flatMap((oldDay, index) => {
  const newDay = newReplay.schedule[index];
  const added = newDay.filter(code => baseCodes.has(code) && !oldDay.includes(code));
  const removed = oldDay.filter(code => baseCodes.has(code) && !newDay.includes(code));
  return added.length || removed.length ? [{day:index + 1, added, removed}] : [];
});
assert(patrolChanges.some(row => row.day === 7 && row.added.includes('MC')));
assert(patrolChanges.some(row => row.day === 9 && row.added.includes('SM8B')));
for (const result of [initial, recurring]) {
  assert.deepEqual(result.schedule.map(sets => sets.filter(code => baseCodes.has(code)).sort()),
    baseline.schedule.slice(0, result.schedule.length).map(sets => [...sets].sort()),
    'all 24 existing sets are checked on the same days');
}
for (const set of sample) assert.equal(recurring.counts[set.setCode], 10, set.setCode);
const stage2Initial = replay(targets, 105);
assert.deepEqual(stage2Initial.first, [...stage1Codes, ...stage2Codes]);
// Model the weekly load after reconciliation, including the three manual-review pages.
const weekly = s => ({ ...s, provisional: false, cards: 1 });
const stage2Recurring = replay([...base, ...[...sample, ...stage2Targets].map(weekly)], 105);
function changedPatrolDays(before, after, codes) {
  const forCodes = sets => sets.filter(code => codes.has(code)).sort().join(',');
  return before.schedule.filter((sets, i) => forCodes(sets) !== forCodes(after.schedule[i])).length;
}
const groups = { existing: baseCodes, stage1: new Set(stage1Codes), all: new Set([...baseCodes, ...stage1Codes]) };
const stage2Changes = {
  initial: Object.fromEntries(Object.entries(groups).map(([key, codes]) => [key, changedPatrolDays(newReplay, stage2Initial, codes)])),
  recurring: Object.fromEntries(Object.entries(groups).map(([key, codes]) => [key, changedPatrolDays(recurring, stage2Recurring, codes)]))
};
// 12-17：第2段に10セットを足したので、毎週の巡回では第1段のセットの曜日がずれる（1日25件の上限内）。
// 既存24セットの巡回日は変えず、第1段も含めて全セットの週1回（70日で10回）は保つ。
assert(Object.values(stage2Changes).every(result => result.existing === 0));
assert.equal(stage2Changes.initial.all, 0);
for (const set of sample) assert.equal(stage2Recurring.counts[set.setCode], 10, set.setCode + ' keeps its weekly check');
assert(stage2Recurring.largest <= 25);
for (const set of stage2Targets) assert.equal(stage2Recurring.counts[set.setCode], 10, set.setCode);
const full = [...base, ...expansion.active({ ...plan, activeStage: 4 })].map(s => ({ ...s, cards: 1 }));
const steady = replay(full, 105);
assert(steady.largest <= 25);
assert.deepEqual(steady.schedule.map(sets => sets.filter(code => baseCodes.has(code)).sort()),
  replay(full.filter(s => baseCodes.has(s.setCode)), 105).schedule.map(sets => [...sets].sort()));
for (let day = 0; day + 14 <= steady.schedule.length; day++) {
  const checked = new Set(steady.schedule.slice(day, day + 14).flat());
  for (const set of full) assert(checked.has(set.setCode), set.setCode + ' must not starve under the full plan');
}
const at = new Date(start).toISOString();
assert.equal(core.choose(targets, { attempts: Array(25).fill({ at }) }, at), null);
assert(core.hasBudget({ attempts: Array(24).fill({ at }) }, at));
assert(core.hasBudget({ attempts: Array(25).fill({ at }) }, new Date(start + core.DAY).toISOString()));

// T4a may suggest a case/spacing match from the already rendered options.
// A hint never satisfies the exact, selected option gate for CSV export.
{
  const candidate = sample[0], hint = candidate.set.replace('CELEBRATION', 'Celebration');
  const validOption = { value: hint, selected: true };
  const fields = { grader: { value: 'psa' }, category: { value: 'tcg-cards' }, year: { value: candidate.year },
    set_name: { value: hint, options: [validOption] }, csv_download: {} };
  const doc = { body: { innerText: '' }, getElementById: id => fields[id],
    querySelectorAll: selector => [{ innerText: { small: 'Updated: 2026-11-30',
      h5: 'Total Gems 1 Total Grades 2', '.ag-status-bar': 'Rows: 1' }[selector] }] };
  const location = { href: candidate.url };
  const readPage = new vm.Script('(' + core.readPage.toString() + ')')
    .runInNewContext({ document: doc, location });
  const page = readPage(candidate.set, candidate.year);
  assert.equal(page.setNameHint, hint);
  assert.throws(() => core.decide(candidate, null, page), /set-option-mismatch.*Celebration/);
  const corrected = { ...candidate, set: hint, nameStatus: 'confirmed' };
  corrected.url = core.url(corrected);
  const sync = (target, row) => core.applyConfig({config: [candidate], sets: {[candidate.setCode]: row}},
    {schema: 1, version: hash(JSON.stringify([target])), targets: [target]}, at);
  const hold = {stage: 'provider-check', at, reason: 'set-option-mismatch — ' + hint};
  const reopened = sync(corrected, {hold});
  assert.equal(reopened.sets[candidate.setCode].hold, undefined);
  assert.equal(reopened.sets[candidate.setCode].holdHistory[0].reason, hold.reason);
  assert.equal(core.choose(reopened.config, reopened, at), corrected);
  location.href = corrected.url;
  assert(core.decide(corrected, reopened.sets[candidate.setCode], readPage(corrected.set, corrected.year)).exportCsv);
  assert.throws(() => core.decide(corrected, null, {...page, url: corrected.url}), /set-option-mismatch/);
  location.href = candidate.url;
  const different = {...corrected, year: corrected.year - 1};
  different.url = core.url(different);
  const renamed = {...corrected, set:'Pokemon Japanese Corrected Fixture'};
  renamed.url = core.url(renamed);
  const noHint = {...hold, reason:'set-option-mismatch'};
  assert.equal(sync(renamed,{hold:noHint}).sets[candidate.setCode].hold,undefined);
  for(const [target,row] of [[candidate,{hold}], [different,{hold}], [corrected,{hold,exportedDate:'2026-11-30'}],
    [renamed,{hold}], [{...renamed,nameStatus:'needs-confirmation'},{hold:noHint}],
    [corrected,{hold:{...hold,reason:'access-page-visible'}}], [corrected,{hold:{...hold,stage:'csv-receipt'}}]]) {
    assert.deepEqual(sync(target,row).sets[candidate.setCode].hold,row.hold);
  }
  assert.equal(readPage(candidate.set, candidate.year - 1).setNameHint, undefined);
  assert.equal(readPage(candidate.set).setNameHint, undefined);
  fields.grader.value = 'cgc';
  assert.equal(readPage(candidate.set, candidate.year).setNameHint, undefined);
  fields.grader.value = 'psa';
  fields.set_name.options.push({ value: candidate.set });
  assert.equal(readPage(candidate.set, candidate.year).setNameHint, undefined);
  doc.body.innerText = 'Access denied';
  assert.equal(readPage(candidate.set, candidate.year).error, 'access-page-visible');
}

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
  const candidate = sample.find(s => s.setCode === 'SM4+');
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
  const oldCollectorConfig = {version:previous.configVersion, setCodes:oldTargets.map(s=>s.setCode),
    targetCount:oldTargets.length, syncedAt:at};
  const retired = previous.staged.filter(s=>!stage1Codes.includes(s.setCode));
  assert.equal(retired.length, 9);
  for(const s of retired){
    const url = core.url(s);
    const previousPage = {...page, url, set:s.set, selectedSet:s.set, year:s.year};
    const previousReceipt = {...meta, setCode:s.setCode, page:previousPage, collectorConfig:oldCollectorConfig,
      exportIntent:{...meta.exportIntent, pageUrl:url}};
    const previousHold = {version:1,kind:'gemrate-source-hold-v1',jobId:job,setCode:s.setCode,url,at,
      stage:'provider-check',reason:'access-page-visible',temporary:false};
    receipts.validateHold(previousHold,root);
    assert.throws(()=>receipts.validateHold({...previousHold,url:candidate.url},root),/Unproven collector hold/);
    const previousProof = receipts.validate(previousReceipt,csv,root);
    write(path.join(store, 'old-proof.json'), previousProof);
    const previousContext = {...context, set:s.set, year:s.year, pageUrl:url,
      contextProof:'sha256:'+hash(fs.readFileSync(path.join(store,'old-proof.json')))};
    const previousScope = inbox.validate({context:previousContext,proofFile:'old-proof.json',csvSha256:hash(csv)},csv,store,root);
    assert.deepEqual([previousScope.setCode,previousScope.denominator,previousScope.provisional],[s.setCode,s.denominator,true]);
    assert.throws(()=>receipts.validate({...previousReceipt,collectorConfig:{...oldCollectorConfig,version:'a'.repeat(64)}},csv,root),/Unreviewed/);
    assert.throws(()=>receipts.validate({...previousReceipt,page:{...previousPage,selectedSet:candidate.set}},csv,root),/unproven/);
    assert.throws(()=>receipts.validate({...previousReceipt,exportIntent:meta.exportIntent},csv,root),/association unproven/);
  }
  assert.equal(receipts.dailySummary(root,{receipts:{old:{setCode:retired[0].setCode,checkedAt:at,csv:true}}},at).confirmedSets,0);
  const card = { id: 'bulbasaur', identityKey: 'fixture', language: 'ja', name: '\u30d5\u30b7\u30ae\u30c0\u30cd [SM4+ 001/114]' };
  const english = { bulbasaur: { englishName: 'Bulbasaur [SM4+ 001/114]' } };
  assert.equal(assessExpansion(csv, scope, [card], english, []).matched, 1);
  assert.equal(assessExpansion(csv, scope, [{ ...card, language: 'en' }], english, []).matched, 0);
  assert.equal(assessExpansion(csv, scope, [{ ...card, name: card.name.replace('/114', '/115') }], english, []).matched, 0);
  assert.equal(assessExpansion(csv, scope, [{ ...card, name: card.name.replace('[', ' :1ED [') }], english, []).matched, 0);
  assert.equal(assessExpansion(csv, { ...scope, denominator: undefined }, [card], english, []).matched, 0);

  const first = expansion.monitor(root, store, { advance: true, at });
  assert.equal(first.status, 'reconciliation-hold');
  assert.equal(first.unresolved.length, stage1Codes.length);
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
  assert.deepEqual(firstConfig.weeklyExpansion.targets.filter(s => plusCodes.includes(s.setCode)).map(s => s.setCode), ['SM4+']);
  assert.equal(expansion.monitor(root, store, { advance: true, at }).advancedTo, 2);
  assert.equal(expansion.load(root).activeStage, 2);
  const secondConfig = build(root), secondTargets = core.withExpansion(secondConfig.targets, secondConfig.advancedExpansion.targets);
  assert.equal(firstConfig.version, secondConfig.version);
  assert.deepEqual(firstConfig.weeklyExpansion, secondConfig.weeklyExpansion);
  assert.notEqual(firstConfig.weeklyExpansion.version, secondConfig.advancedExpansion.version);
  assert.equal(hash(JSON.stringify(secondTargets)), secondConfig.advancedExpansion.version);
  const plusTargets = secondTargets.filter(s => plusCodes.includes(s.setCode));
  assert.deepEqual(plusTargets.map(s => s.setCode), ['SM4+', 'SM3+', 'SM5+']);
  assert(plusTargets.every(s => s.provisional && s.cards === 0));
  assert.deepEqual(plusTargets.map(s => s.cadenceDays), [7, 7, 7]);
  assert.deepEqual(core.applyConfig({ config: firstConfig.weeklyExpansion.targets }, {
    schema: secondConfig.schema, version: secondConfig.advancedExpansion.version, targets: secondTargets
  }, at).config, secondTargets);
  assert.deepEqual(replay(secondTargets, 35).first, secondTargets.map(s => s.setCode));
  for (const s of plusTargets) {
    assert.throws(() => core.decide(s, null, { ...page, url: s.url, set: s.set, year: s.year, selectedSet: null }), /set-option-mismatch/);
  }
  const receiptLedger = JSON.parse(fs.readFileSync(path.join(store, 'gemrate-expansion-capacity.json')));
  assert.equal(receiptLedger.advancedTo, 2);
  assert(expansion.estimate({ data: 0, ui: 0, gemrateUi: 0, private: 24 * 1024 ** 3 }, []).overBudget.includes('private'));

  const yearly = secondTargets.filter(s => s.printedSetCode === 'SM-P');
  const [year2018, year2017, year2019] = yearly;
  assert.deepEqual(yearly.map(s => s.year), [2018, 2017, 2019]);
  assert.throws(() => core.withExpansion([], [year2017, year2017]), /Duplicate staged/);
  assert.throws(() => core.withExpansion([year2017], [{ ...year2018, setCode: year2017.setCode }]), /disagrees/);
  assert.throws(() => core.withExpansion([year2017], [{ setCode: year2017.setCode, cards: 99 }]), /disagrees/);
  assert.throws(() => core.withExpansion([candidate], [{ ...candidate, setCode: 'OTHER' }]), /重複/);
  assert.throws(() => core.applyConfig({}, { schema: 1, version: secondConfig.advancedExpansion.version,
    targets: [year2017, { ...year2017, url: year2017.url.replaceAll('%20', '+') }] }, at), /重複/);
  const setRegistry = path.join(root, 'work/gemrate-reviewed-sets.json');
  write(setRegistry, { version: 1, sets: [{ ...candidate, year: 2018 }] });
  assert.throws(() => build(root), /disagrees/);
  assert.throws(() => receipts.dailySummary(root, { receipts: {} }, at), /disagrees/);
  write(setRegistry, { version: 1, sets: [] });

  // An older, in-flight receipt still belongs to its original page, even
  // when the code reappears with a different name candidate in stage 2.
  const oldDragon = retired.find(s => s.setCode === 'SM6A');
  assert.notEqual(secondTargets.find(s => s.setCode === 'SM6A').set, oldDragon.set);
  const oldDragonPage = { ...page, url: core.url(oldDragon), year: oldDragon.year, set: oldDragon.set, selectedSet: oldDragon.set };
  const oldDragonMeta = { ...meta, setCode: oldDragon.setCode, page: oldDragonPage, collectorConfig: oldCollectorConfig,
    exportIntent: { ...meta.exportIntent, pageUrl: oldDragonPage.url } };
  assert(receipts.validate(oldDragonMeta, csv, root));
  assert.throws(() => receipts.validate({ ...oldDragonMeta, collectorConfig: undefined }, csv, root), /selection.*unproven/);

  const yearlyStore = path.join(temp, 'yearly'), downloads = path.join(temp, 'Downloads');
  fs.mkdirSync(path.join(yearlyStore, 'incoming'), { recursive: true });
  fs.writeFileSync(path.join(yearlyStore, '.gitignore'), '*\n');
  write(path.join(yearlyStore, 'verification-report.json'), { receipts: [] });
  const collectorConfig = { version: secondConfig.advancedExpansion.version, targetCount: secondTargets.length,
    setCodes: secondTargets.map(s => s.setCode), syncedAt: at };
  const csvByYear = new Map();
  for (const [index, [s, number]] of [[year2017, 141], [year2018, 287], [year2019, 407]].entries()) {
    assert.equal(s.url, 'https://www.gemrate.com/item-details-advanced?grader=psa&year='+s.year+'&category=tcg-cards&set_name=Pokemon%20Japanese%20SM-P%20Promo');
    const yearPage = { ...page, url: s.url, set: s.set, selectedSet: s.set, year: s.year };
    const bytes = Buffer.from('Card #,Name,Parallel,Gems,Total\n'+number+',Fixture,Base,1,2\n');
    csvByYear.set(s.year, bytes);
    const receipt = { ...meta, jobId: '22222222-2222-4222-8222-22222222222'+index, setCode: s.setCode,
      page: yearPage, collectorConfig, exportIntent: { ...meta.exportIntent, pageUrl: s.url },
      download: { ...meta.download, fileSize: bytes.length } };
    const other = yearly.find(t => t.year !== s.year);
    const wrongBinding = { ...receipt.exportIntent, pageUrl: other.url };
    assert(core.decide(s, null, yearPage).exportCsv);
    assert.throws(() => core.decide(s, null, { ...yearPage, year: other.year }), /不一致/);
    assert.throws(() => receipts.validate({ ...receipt, setCode: other.setCode }, bytes, root), /page\/date/);
    assert.throws(() => receipts.validate({ ...receipt, exportIntent: wrongBinding }, bytes, root), /association/);
    assert.throws(() => receipts.validate({ ...receipt, download: { ...receipt.download, referrer: other.url } }, bytes, root), /association/);
    assert.throws(() => receipts.validate({ ...receipt, collectorConfig: { ...collectorConfig,
      setCodes: collectorConfig.setCodes.map(code => code===s.setCode?other.setCode:code) } }, bytes, root), /configuration/);
    const holdMeta = { ...holdReceipt, jobId: receipt.jobId, setCode: s.setCode, url: s.url };
    receipts.validateHold(holdMeta,root);
    assert.throws(() => receipts.validateHold({ ...holdMeta, url: other.url },root), /Unproven/);
    assert.throws(() => receipts.validateHold({ ...holdMeta, url: s.url.replace('-advanced','') },root), /Unproven/);
    const pending = path.join(downloads, 'GemRate-Auto', 'pending', receipt.jobId);
    write(path.join(pending, 'receipt.json'), receipt);
    fs.writeFileSync(path.join(pending, 'export.csv'), bytes);
  }
  const received = receipts.receive(root, yearlyStore, downloads, at);
  assert.equal(received.queuedCsv, 3);
  assert.equal(received.summary.provisionalSets.confirmed, 3);
  const row = { 'Card #': '141', Name: 'Same Name', Parallel: 'Base' };
  const identities = new Set();
  for (const result of received.results) {
    const sidecar = JSON.parse(fs.readFileSync(result.incoming+'.context.json', 'utf8'));
    const s = yearly.find(t => t.setCode===result.setCode);
    const bytes = csvByYear.get(s.year);
    const other = yearly.find(t => t.year!==s.year);
    const scope = inbox.validate(sidecar, bytes, yearlyStore, root);
    assert.equal(scope.setCode, s.setCode);
    assert.equal(scope.printedSetCode, 'SM-P');
    assert.throws(() => inbox.validate(sidecar, csvByYear.get(other.year), yearlyStore, root), /evidence mismatch/);
    assert.throws(() => inbox.validate({ ...sidecar, context: { ...sidecar.context, year: other.year } }, bytes, yearlyStore, root), /evidence mismatch/);
    const proof = JSON.parse(fs.readFileSync(path.join(yearlyStore, sidecar.proofFile), 'utf8'));
    const wrongProof = path.join(yearlyStore, 'wrong-proof.json');
    write(wrongProof, { ...proof, setCode: other.setCode });
    assert.throws(() => inbox.validate({ ...sidecar, proofFile: path.basename(wrongProof),
      context: { ...sidecar.context, contextProof: 'sha256:'+hash(fs.readFileSync(wrongProof)) } }, bytes, yearlyStore, root), /route mismatch/);
    assert.throws(() => csvImport.importCsv(bytes.toString(), { ...sidecar.context, receiptPagePath: undefined }, []), /provenance/);
    identities.add(csvImport.key(row, scope.context));
  }
  assert.equal(identities.size, 3);
  const imported = inbox.run(yearlyStore);
  assert.equal(imported.files.length, 3);
  assert.equal(imported.newPrivateObservations, 0);
  assert(imported.files.every(r => r.status === 'imported-private' && r.expansionReview.printedSetCode === 'SM-P'
    && r.expansionReview.reason === 'manual-promo-print-review-required'));
  assert.equal(receipts.finalize(root, yearlyStore, downloads).cleaned, 3);
  assert.equal(receipts.receive(root, yearlyStore, downloads, at).queuedCsv, 0);
  const next = expansion.monitor(root, yearlyStore, { advance: true, at });
  assert.equal(next.status, 'reconciliation-hold');
  for (const s of yearly) assert(next.unresolved.includes(s.setCode));
} finally {
  assert.equal(path.dirname(temp), os.tmpdir());
  fs.rmSync(temp, { recursive: true, force: true });
}
const average = (result, start = 0) => {
  const days = result.starts.slice(start);
  return Number((days.reduce((sum, count) => sum + count, 0) / days.length).toFixed(2));
};
console.log(JSON.stringify({ result: 'PASS', baselinePeak: baseline.largest, firstStagePeak: initial.largest,
  firstStageOrder: initial.first, initialCompletionDay, firstStageAverage: average(initial), recurringPeak: recurring.largest,
  recurringAverage: average(recurring, 35), baselineAverage: average(baseline, 35),
  stage2: { days: stage2Initial.schedule.length, initialPeak: stage2Initial.largest, recurringPeak: stage2Recurring.largest,
    recurringAverage: average(stage2Recurring, 35), changeDays: stage2Changes },
  fullyReviewedPeak: steady.largest, previousVersionComparison: { days: oldReplay.schedule.length,
    changedDays: patrolChanges.length, firstChanges: patrolChanges.slice(0, 5),
    added: patrolChanges.flatMap(row=>row.added).length, removed: patrolChanges.flatMap(row=>row.removed).length,
    oldPeak: oldReplay.largest, newPeak: newReplay.largest } }));
