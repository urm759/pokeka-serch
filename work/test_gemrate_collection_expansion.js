const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const previous = require('./fixtures/gemrate-v0.1.5');
const config = require('./fixtures/gemrate-collector-config-20261222.json');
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
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const oldTargets = [...previous.base, ...previous.staged];
assert.equal(config.expansion, undefined, 'the previous worker only reads the existing targets');
const targets = core.withExpansion(config.targets, config.advancedExpansion.targets);
const stage1Targets = core.withExpansion(config.targets, config.weeklyExpansion.targets);
assert.equal(hash(JSON.stringify(config.targets)), config.version);
assert.equal(hash(JSON.stringify(stage1Targets)), config.weeklyExpansion.version);
assert.equal(hash(JSON.stringify(targets)), config.advancedExpansion.version);
const expected = expansion.effective(ROOT, plan, null);
assert.deepEqual(config.advancedExpansion.targets.map(s => s.setCode), expected.map(s => s.setCode));
const pending = targets.filter(s => s.provisional);
assert.deepEqual(pending.map(s => s.setCode), expected.filter(s => !config.targets.some(r=>r.setCode===s.setCode)).map(s => s.setCode));
const base = config.targets.filter(s => !expected.some(r=>r.setCode===s.setCode));
const sample = expansion.active({ ...plan, activeStage: 1 }).map(s=>({...s, url:core.url(s), cards:0, provisional:true}));
const plusCodes = ['SM3+', 'SM4+', 'SM5+'];
const stage1Codes = ['M6A','M6','M5','M4','M3','M2A','M2','SV10','SV9A','SV9','SM4+'];
// 12-17 利用者承認：今の候補に効く未受領10セットを第2段の先頭に（名前は確認待ち）。
const stage2Codes = ['SM2L','SM8A','SM11','SM12','S4','S8','S9','S10P','SV1V','CLL','SM-P-2018','SM-P-2017','SML','SM5S','SM3+','SMP2','SM5+','SM6A','SM6B','SM-P-2019',
  'S-P','S7R','SI','SM1+','SM10A','SV8','SV8A'];
const stage2Targets = config.advancedExpansion.targets.slice(stage1Codes.length);
const stage2Plan = expansion.active(plan).slice(stage1Codes.length);
assert.deepEqual(config.weeklyExpansion.targets.map(s => s.setCode), stage1Codes);
assert.deepEqual(config.weeklyExpansion.targets, config.advancedExpansion.targets.slice(0, stage1Codes.length));
assert.deepEqual(stage2Targets.map(s => s.setCode), stage2Codes);
assert(stage2Targets.every(s => s.cadenceDays === 7 && s.provisional));
assert.deepEqual(stage2Plan.filter(s => s.nameStatus === 'needs-confirmation').map(s => s.setCode),
  stage2Codes.filter(code => !code.startsWith('SM-P-')));
assert.equal(new Set(targets.map(s => s.setCode)).size, 62);
assert.deepEqual(sample.map(s => s.setCode), stage1Codes);
assert(sample.every(s => s.cadenceDays === 7 && s.year >= 2017));
assert.deepEqual(sample.filter(s => s.nameStatus === 'confirmed').map(s => s.setCode), ['M2A', 'M2', 'SM4+']);
assert.equal(sample.filter(s => s.nameStatus === 'needs-confirmation').length, 8);
assert.equal(sample.find(s => s.setCode === 'M2A').set, 'Pokemon Japanese M2a-Mega Dream EX');
assert.equal(sample.find(s => s.setCode === 'M2').set, 'Pokemon Japanese M2-Inferno X');
assert.equal(stage2Plan.find(s => s.setCode === 'SM11').set, 'Pokemon Japanese Sun & Moon Miracle Twins');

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
const withoutCandidatePriority = sets => sets.map(({ candidateCount, ...set }) => set);
// Isolate the upgrade from later changes in which base sets have published cards.
const previousBase = new Map(previous.base.map(set => [set.setCode, set]));
const upgradeReplay = replay(withoutCandidatePriority(stage1Targets.map(set => previousBase.get(set.setCode) ?? set)), 105);
const newReplay = replay(withoutCandidatePriority(stage1Targets), 105);
const patrolChanges = oldReplay.schedule.flatMap((oldDay, index) => {
  const newDay = upgradeReplay.schedule[index];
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
const stage2Initial = replay(withoutCandidatePriority(targets), 105);
assert.deepEqual(stage2Initial.first, [...stage1Codes, ...stage2Codes]);
const prioritized = replay(targets, 105);
assert.deepEqual(prioritized.first, [...pending].sort((a, b) => (b.candidateCount ?? 0) - (a.candidateCount ?? 0))
  .map(s => s.setCode));
assert.deepEqual(prioritized.starts, stage2Initial.starts, 'daily candidate ordering keeps the same number of starts');
assert.deepEqual(prioritized.schedule.map(sets => sets.filter(code => baseCodes.has(code))),
  stage2Initial.schedule.map(sets => sets.filter(code => baseCodes.has(code))), 'daily priority keeps the existing patrol');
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

// Replay the 0.1.8 local state with a permanently held head and a newer
// page-readiness failure. Both lose to an untried candidate even after
// the first failure is old enough to retry.
{
  const [head, stalled, fresh] = sample;
  const legacyHold = { stage: 'provider-check', at, reason: 'set-option-mismatch' };
  const plusDays = days => new Date(start + days * core.DAY).toISOString();
  const state = { sets: {
    [head.setCode]: { hold: legacyHold },
    [stalled.setCode]: { retryAt: start + 3600000, attemptDay: core.day(at), attempts: 2 }
  } };
  const queue = [head, stalled, fresh];
  assert.equal(core.choose(queue, state, plusDays(14)), fresh);
  core.startAttempt(state, fresh, plusDays(14));
  state.sets[fresh.setCode] = { expansionFailure: { at: plusDays(14), reason: 'page-not-ready' } };
  assert.equal(core.choose(queue, state, plusDays(14)), null, 'failed start still spends the slot');
  assert.equal(core.choose([head, stalled], state, new Date(start + 14 * core.DAY - 1).toISOString()), null);
  assert.equal(core.choose(queue, state, plusDays(15)), head);
  core.startAttempt(state, head, plusDays(15));
  assert.equal(core.choose(queue, state, plusDays(16)), stalled, 'resuming after a retry interrupted at launch respects cooldown');
  assert.equal(core.choose([head], state, plusDays(28)), null);
  assert.equal(core.choose([head], state, plusDays(29)), head);
  assert.equal(core.choose(queue, { ...state, attempts: Array(25).fill({ at: plusDays(29) }) }, plusDays(29)), null);
  assert.equal(core.choose(queue, { sets: { [head.setCode]: { hold: { ...legacyHold, reason: 'access-page-visible' } } } }, plusDays(29)), stalled);
  const justBeforeMidnight = new Date(start - 1000).toISOString();
  const overnight = { newSetDay: core.day(justBeforeMidnight), sets: {
    [head.setCode]: { expansionFailure: { at, startedAt: justBeforeMidnight, reason: 'page-not-ready' } }
  } };
  assert.equal(core.choose(queue, overnight, at), stalled, 'an overnight completion belongs to the previous start day');

  const sm11Plan = stage2Plan.find(s => s.setCode === 'SM11');
  const sm11 = { ...sm11Plan, provisional: true, cards: 0, url: core.url(sm11Plan) };
  const previous = { ...sm11, set: sm11.previousSetName };
  const synced = core.applyConfig({ config: [previous], sets: { SM11: state.sets[stalled.setCode] } },
    { schema: 1, version: config.advancedExpansion.version, targets: [sm11] }, plusDays(1));
  assert.equal(synced.sets.SM11.hold, undefined, 'approved candidate spelling update keeps SM11 eligible');
  assert.equal(core.choose([sm11], synced, plusDays(14)), sm11);
  const oldSync = { config: [sm11], sets: { SM11: { ...state.sets[stalled.setCode], hold: {
    stage: 'specification', at, reason: '公開設定の既存セット仕様変更・正規再照合待ち'
  } } } };
  const recovered = core.applyConfig(oldSync, { schema: 1, version: config.advancedExpansion.version,
    targets: [sm11] }, plusDays(1));
  assert.equal(recovered.sets.SM11.hold, undefined, 'reloading 0.1.9 after a prior config sync also recovers SM11');
  assert.equal(core.choose([sm11], recovered, plusDays(14)), sm11);
}

{
  const failed = ['SM2L','S4','M3','SM12','SM11','S8','M2A','SV10','SM3+','M4','M5'];
  const fresh = pending.find(s => s.setCode === 'S7R');
  const fourCandidates = pending.find(s => s.setCode === 'S-P');
  for (const code of failed) {
    const set = pending.find(s => s.setCode === code);
    const failedAt = at;
    const reason = code === 'SM11' ? 'page-not-ready' : 'set-option-mismatch';
    const state = { sets: { [code]: { expansionFailure: { at: failedAt, reason } } } };
    const due = new Date(Date.parse(failedAt) + 14 * core.DAY).toISOString();
    assert.equal(core.choose([fresh, set], state, new Date(Date.parse(failedAt) + core.DAY).toISOString()), fresh);
    assert.equal(core.choose([fresh, set], state, due), set, code + ' retries ahead of a fresh set with equal or lower demand');
    assert.equal(core.choose([fourCandidates, set], state, due), fourCandidates);
    core.startAttempt(state, set, due);
    assert.equal(core.choose([fresh, set], state, due), null);
  }
}

// T4a may suggest a case/spacing match from the already rendered options.
// A hint never satisfies the exact, selected option gate for CSV export.
{
  // The plan now holds the real page name of M6A (seen 2026-12-23); the fixture keeps the old guess, which differs only in case.
  const guess = { ...sample[0], set: sample[0].set.replace('Celebration', 'CELEBRATION') };
  const candidate = { ...guess, url: core.url(guess) }, hint = sample[0].set;
  assert.notEqual(candidate.set, hint);
  const validOption = { value: hint, selected: true };
  const fields = { grader: { value: 'psa' }, category: { value: 'tcg-cards' }, year: { value: candidate.year },
    set_name: { value: hint, options: [validOption, { value: 'Pokemon English Fixture' }, { value: '' }] }, csv_download: {} };
  const doc = { body: { innerText: '' }, getElementById: id => fields[id],
    querySelectorAll: selector => [{ innerText: { small: 'Updated: 2026-11-30',
      h5: 'Total Gems 1 Total Grades 2', '.ag-status-bar': 'Rows: 1' }[selector] }] };
  const location = { href: candidate.url };
  const readPage = new vm.Script('(' + core.readPage.toString() + ')')
    .runInNewContext({ document: doc, location });
  const page = readPage(candidate.set, candidate.year);
  assert.equal(page.setNameHint, hint);
  assert.deepEqual(Array.from(page.setOptions.names), [hint]);
  assert.equal(page.setOptions.year, candidate.year);
  assert.throws(() => core.decide(candidate, null, page), /set-option-mismatch.*Celebration/);
  delete fields.csv_download;
  const noGrid = readPage(candidate.set, candidate.year);
  assert.equal(noGrid.error, 'page-not-ready');
  assert.deepEqual(noGrid.setOptions, page.setOptions, 'the rendered dropdown still supplies evidence without CSV results');
  fields.csv_download = {};
  const corrected = { ...candidate, set: hint, nameStatus: 'confirmed' };
  corrected.url = core.url(corrected);
  const sync = (target, row) => core.applyConfig({config: [candidate], sets: {[candidate.setCode]: row}},
    {schema: 1, version: hash(JSON.stringify([target])), targets: [target]}, at);
  const hold = {stage: 'provider-check', at, reason: 'set-option-mismatch — ' + hint};
  const reopened = sync(corrected, {hold});
  assert.equal(reopened.sets[candidate.setCode].hold, undefined);
  assert.equal(reopened.sets[candidate.setCode].holdHistory[0].reason, hold.reason);
  assert.equal(core.choose(reopened.config, reopened, at), null, 'correcting the name preserves the retry interval');
  assert.equal(core.choose(reopened.config, reopened, new Date(start + 14 * core.DAY).toISOString()), corrected);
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
  assert.equal(readPage(candidate.set, candidate.year - 1).setOptions, undefined);
  assert.equal(readPage(candidate.set).setNameHint, undefined);
  fields.grader.value = 'cgc';
  assert.equal(readPage(candidate.set, candidate.year).setNameHint, undefined);
  assert.equal(readPage(candidate.set, candidate.year).setOptions, undefined);
  fields.grader.value = 'psa';
  fields.category.value = 'sports';
  assert.equal(readPage(candidate.set, candidate.year).setOptions, undefined);
  fields.category.value = 'tcg-cards';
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
  // The real page name of SM6A turned out to be the old candidate (seen 2026-12-23).
  // The fixture keeps a different one, so the renamed-page checks below still bite.
  write(path.join(root, PLAN), { ...plan, activeStage: 1, candidates: plan.candidates.map(s => s.setCode === 'SM6A'
    ? { ...s, set: 'Pokemon Japanese Sun & Moon Strength Expansion Pack Dragon Storm' } : s) });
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
    setCode: held.setCode, url: held.url, at, stage: 'provider-check', temporary: false, reason: 'set-option-mismatch' };
  const holdPath = path.join(store, 'browser-receipts', job + '.receipt.json');
  write(holdPath, holdReceipt);
  write(path.join(store, 'browser-receipts.json'), { receipts: {
    [job]: { held: true, status: 'complete', checkedAt: at, setCode: held.setCode, metadataSha256: hash(fs.readFileSync(holdPath)) }
  } });
  const progress = expansion.buildProgress(root, store);
  assert.deepEqual(progress.sets[held.setCode], { status: 'failed', at, reason: 'set-option-mismatch' });
  assert.deepEqual(progress.sets[sample[1].setCode], { status: 'untried' });
  assert.deepEqual(expansion.mergeProgress(root, progress, { version: 1, sets: { [held.setCode]: { status: 'untried' } } }), progress);
  assert.throws(() => expansion.validateProgress(root, { version: 1, sets: {
    [held.setCode]: { status: 'failed', at, reason: 'private path' }
  } }), /Invalid/);
  const m2a = sample.find(s => s.setCode === 'M2A');
  receipts.validateHold({ ...holdReceipt, setCode: 'M2A', url: core.url({ ...m2a, set: m2a.previousSetName }) }, root);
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
  assert.deepEqual(replay(secondTargets, secondTargets.length).first, secondTargets.map(s => s.setCode));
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
  assert.deepEqual(expansion.buildProgress(root, yearlyStore).sets['SM-P-2017'], { status: 'matched', at });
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

  const optionStore = path.join(temp, 'option-store'), optionDownloads = path.join(temp, 'option-downloads');
  fs.mkdirSync(optionStore);
  fs.writeFileSync(path.join(optionStore, '.gitignore'), '*\n');
  const optionReceipts = [
    ['M6A', ['Pokemon Japanese M6-Other Set', 'Pokemon Japanese m6A-Anniversary Set']],
    ['M6', ['Pokemon Japanese M6-Storm Emerald', 'Pokemon Japanese m6-Storm Emerald Alternate']],
    ['SM11', ['Pokemon Japanese Sun & Moon Miracle Twin Expansion', 'Pokemon Japanese Sun & Moon Lost Thunder']],
    ['M5', ['Pokemon Japanese M5-Abyss Eye', 'Pokemon Japanese Other Set']],
    ['S8', ['Pokemon Japanese Sword & Shield Fusion Art', 'Pokemon Japanese Sword & Shield Blue Sky Stream']],
    ['SV9A', ['Pokemon Japanese Sv9a-Heatwave Arena', 'Pokemon Japanese Sv9a-Heatwave Arena']],
    ['SV9', ['Pokemon Japanese Sv9a-Sibling', 'Pokemon Japanese SV9-Fixture']]
  ].map(([code, names], index) => {
    const target = secondTargets.find(s => s.setCode === code);
    const jobId = '33333333-3333-4333-8333-33333333333' + index;
    return { ...holdReceipt, jobId, setCode: code, url: target.url,
      setOptions: { url: target.url, year: target.year, grader: 'psa', category: 'tcg-cards', names } };
  });
  const [unique] = optionReceipts;
  assert.throws(() => receipts.validateHold({ ...unique, setOptions: { ...unique.setOptions, year: 2025 } }, root), /Unproven collector set options/);
  assert.throws(() => receipts.validateHold({ ...unique, setOptions: { ...unique.setOptions, category: 'sports' } }, root), /Unproven collector set options/);
  assert.throws(() => receipts.validateHold({ ...unique, setOptions: { ...unique.setOptions, url: 'https://example.invalid/item-details' } }, root), /Unproven collector set options/);
  for (const receipt of optionReceipts) {
    write(path.join(optionDownloads, 'GemRate-Auto', 'pending', receipt.jobId, 'receipt.json'), receipt);
  }
  assert.equal(receipts.receive(root, optionStore, optionDownloads, at).status, 'received');
  const updated = expansion.buildProgress(root, optionStore);
  assert.equal(updated.lastReceiptDay, new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10), 'the PC publishes the day of its newest receipt');
  assert.equal(updated.sets.M6A.status, 'untried');
  assert.equal(updated.sets.M6A.correction.status, 'confirmed-from-page');
  assert.equal(updated.sets.M6A.correction.set, 'Pokemon Japanese m6A-Anniversary Set');
  assert.equal(updated.sets.SV9.correction.set, 'Pokemon Japanese SV9-Fixture', 'the hyphen prevents a sibling code from matching');
  assert.deepEqual(updated.sets.M6.suggestion, { status: 'needs-confirmation', at, options: optionReceipts[1].setOptions.names });
  assert.deepEqual(updated.sets.SM11.suggestion, { status: 'needs-confirmation', at, options: [optionReceipts[2].setOptions.names[0]] });
  assert.deepEqual(updated.sets.S8.suggestion, { status: 'needs-confirmation', at, options: [optionReceipts[4].setOptions.names[0]] });
  assert.deepEqual(updated.sets.SV9A.suggestion, { status: 'needs-confirmation', at, options: [optionReceipts[5].setOptions.names[0]] });
  assert.equal(updated.sets.SV9A.correction, undefined, 'duplicate options are ambiguous even when their text is identical');
  assert.equal(updated.sets.M5.status, 'failed', 'an existing exact name cannot reset the queue');
  assert.equal(updated.sets.M5.correction, undefined);
  assert.deepEqual(expansion.mergeProgress(root, progress, updated).sets.M6A, updated.sets.M6A, 'published correction resets failed status');
  assert.deepEqual(expansion.mergeProgress(root, updated, progress).sets.M6A, updated.sets.M6A, 'stale receipts cannot undo a correction');
  const newConfig = build(root);
  const corrected = newConfig.advancedExpansion.targets.find(s => s.setCode === 'M6A');
  assert.equal(corrected.set, updated.sets.M6A.correction.set);
  assert.equal(corrected.nameStatus, 'confirmed-from-page');
  assert.equal(newConfig.advancedExpansion.targets.find(s => s.setCode === 'SM11').set, stage2Plan.find(s => s.setCode === 'SM11').set);
  const state = { config: secondTargets, newSetDay: core.day(at), sets: { M6A: {
    expansionFailure: { at, stage: 'provider-check', reason: 'set-option-mismatch' },
    expansionRetryStartedAt: at
  } } };
  core.applyConfig(state, { schema: 1, version: newConfig.advancedExpansion.version,
    targets: core.withExpansion(newConfig.targets, newConfig.advancedExpansion.targets) }, at);
  assert.equal(core.expansionFailure(state.sets.M6A), null);
  assert.equal(core.choose([corrected], state, at), null, 'new name keeps the already spent daily slot');
  assert.equal(core.choose([corrected], state, new Date(start + core.DAY).toISOString()), corrected);
  assert.deepEqual(expansion.buildProgress(root, optionStore).sets.M6A, updated.sets.M6A, 'old mismatch does not reappear on rebuild');

  const digestPath = path.join(root, 'data/daily-digest.json');
  const candidateCard = (id, printed) => ({ id, name: `Fixture [${printed}]` });
  const repeated = candidateCard('card-1', 'M6a 1/100'), tied = candidateCard('card-2', 'M6 1/100');
  const digest = { date: '2026-12-20', profiles: [
    { id: 'user-priority', candidates: [repeated, tied] },
    { id: 'user-value', candidates: [repeated, candidateCard('card-3', 'M5 1/100')] },
    { id: 'unrelated-profile', candidates: [candidateCard('ignore-me', 'M6a 2/100')] }
  ], storeSheet: { rows: [repeated, candidateCard('card-4', 'm5 2/100'), candidateCard('card-5', 'S-P 140'),
    candidateCard('card-6', 'SM-P 249'), candidateCard('card-7', 'SM3+ 1/100')] } };
  write(digestPath, digest);
  const today = build(root), queued = today.advancedExpansion.targets;
  const refreshed = () => JSON.parse(fs.readFileSync(path.join(root, expansion.PROGRESS)));
  assert.deepEqual(refreshed().candidateCoverage, { date: digest.date, total: 7, queued: 7, notQueued: 0, notQueuedSets: [] });
  assert.equal(queued.find(s => s.setCode === 'SM3+').candidateCount, 1);
  assert(queued.filter(s => s.printedSetCode === 'SM-P').every(s => s.candidateCount === undefined));
  assert.equal(core.choose(queued, {}, at).setCode, 'M5', 'count includes both profile and store-sheet cards');
  const failed = { sets: { M5: { expansionFailure: { at: new Date(start - core.DAY).toISOString(), reason: 'page-not-ready' } } } };
  assert.equal(core.choose(queued, failed, at).setCode, 'M6A', 'skip failures and break count ties by the original order');
  const firstCoverage = refreshed().candidateCoverage;
  digest.date = '2026-12-21';
  digest.storeSheet.rows = [candidateCard('card-8', 'M6 2/100'), candidateCard('card-9', 'S7D 1/100')];
  write(digestPath, digest);
  const tomorrow = build(root);
  assert.equal(core.choose(tomorrow.advancedExpansion.targets, {}, at).setCode, 'M6', 'daily rebuild changes the priority');
  assert.notEqual(tomorrow.advancedExpansion.version, today.advancedExpansion.version);
  assert.deepEqual(refreshed().candidateCoverage.notQueuedSets, [{ setCode: 'S7D', status: 'candidate set not queued', cardIds: ['card-9'] }]);
  assert.deepEqual(refreshed().sets.M6A, updated.sets.M6A);
  assert.deepEqual(expansion.mergeProgress(root, refreshed(), { ...updated, candidateCoverage: firstCoverage }).candidateCoverage,
    refreshed().candidateCoverage, 'older receipt checkpoints preserve the current daily coverage');
  assert.deepEqual(expansion.buildProgress(root, optionStore).candidateCoverage, refreshed().candidateCoverage);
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

require('node:test').test('the collector writes mismatch evidence from the loaded page', async () => {
  const set = sample[0], jobId = '44444444-4444-4444-8444-444444444444';
  const saved = { collector: { enabled: true, sets: {}, active: {
    id: jobId, set, tabId: 42, openedAt: Date.now() - 65000, startedAt: new Date().toISOString()
  } } };
  const event = { addListener() {} };
  const japanese = 'Pokemon Japanese M6a-Fixture';
  const fields = { year: { value: String(set.year) }, grader: { value: 'psa' }, category: { value: 'tcg-cards' },
    set_name: { value: japanese, options: [{ value: japanese, selected: true }, { value: 'Pokemon English Fixture' }] } };
  const document = { getElementById: id => fields[id], querySelectorAll: () => [] };
  const readPage = new vm.Script('(' + core.readPage.toString() + ')').runInNewContext({ document, location: { href: set.url } });
  const downloaded = [], inspected = [], closed = [];
  const chrome = {
    alarms: { create() {}, onAlarm: event },
    runtime: { getManifest: () => ({ version: '0.1.9' }), onStartup: event, onInstalled: event, onMessage: event },
    storage: { local: { get: async key => ({ [key]: structuredClone(saved[key]) }), set: async fields => Object.assign(saved, fields) } },
    scripting: { executeScript: async ({ target, func, args }) => {
      assert.equal(func, core.readPage);
      inspected.push(target.tabId);
      return [{ result: readPage(...args) }];
    } },
    downloads: { onDeterminingFilename: event, onChanged: event, download: async ({ url }) => {
      downloaded.push(JSON.parse(decodeURIComponent(url.split(',')[1])));
    } },
    tabs: { onUpdated: event, remove: async id => closed.push(id) }
  };
  const workerSource = fs.readFileSync(path.join(__dirname, 'gemrate-collector-extension/service-worker.js'), 'utf8');
  await vm.runInNewContext(workerSource + '\ntick()', { chrome, importScripts() {}, GemRateCollector: core });
  assert.deepEqual(inspected, [42]);
  assert.deepEqual(closed, [42]);
  assert.equal(downloaded.length, 1);
  assert.equal(downloaded[0].kind, 'gemrate-source-hold-v1');
  assert.equal(downloaded[0].reason, 'set-option-mismatch');
  assert.deepEqual(downloaded[0].setOptions, { url: set.url, year: set.year, grader: 'psa', category: 'tcg-cards', names: [japanese] });
  const receiptRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gemrate-hold-'));
  try {
    write(path.join(receiptRoot, PLAN), { ...plan, activeStage: 1 });
    write(path.join(receiptRoot, 'work/gemrate-reviewed-sets.json'), { version: 1, sets: [] });
    receipts.validateHold(downloaded[0], receiptRoot);
  } finally {
    fs.rmSync(receiptRoot, { recursive: true, force: true });
  }
});
