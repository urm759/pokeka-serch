const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluate } = require('./progress_watch');

const now = Date.parse('2026-12-21T12:00:00Z');
const hour = 3600000;
const ago = hours => new Date(now - hours * hour).toISOString();
const view = (input, at = now, initial) => evaluate(input, at, initial).items;
const set = (setCode, cards) => ({ setCode, cards, set: 'Pokemon Japanese ' + setCode, year: 2026, language: 'Japanese', grader: 'PSA' });

test('existing GemRate POP receipts do not renew the expansion clock', () => {
  const gemrate = { targets: [set('SV1', 12)], advancedExpansion: { targets: [set('SV2', 0)] } };
  const input = { gemrate };
  assert.equal(view(input, now, ago(72)).gemrateExpansion.status, 'warn');
  assert.equal(view(input, now, ago(168)).gemrateExpansion.status, 'stopped');
  const previous = evaluate(input, now - hour, ago(168));
  gemrate.targets[0] = { ...set('SV1', 13), baselineDate: '2026-12-21' };
  assert.equal(view({gemrate, previous}).gemrateExpansion.lastNewSetAt, ago(168));
  gemrate.advancedExpansion.targets = [set('SV2', 4), set('SV3', 0)];
  const current = view({gemrate, previous}).gemrateExpansion;
  assert.equal(current.status,'ok');
  assert.equal(current.lastNewSetAt, ago(0));
  assert.equal(current.remaining, 1);
});

test('HTTP 200 with an identical hash leaves the content clock unchanged', () => {
  const source = { payloadHash: 'same', firstSeenAt: ago(48), lastCheckedAt: ago(0), status: 200 };
  assert.equal(view({source}).sourcePayload.status, 'stopped');
  assert.equal(view({source: {...source,firstSeenAt:ago(24)}}).sourcePayload.status, 'warn');
  assert.equal(view({source:{...source,firstSeenAt:ago(1)}}).sourcePayload.status, 'ok');
  assert.equal(view({source:{...source,lastCheckedAt:ago(48)}}).sourcePayload.reason, 'no-recent-check');
});

test('a fresh buyback batch can hide a stale shop or a stale slot', () => {
  const shops = { shinsoku:{lastSuccess:ago(0)}, 'toreca-lounge':{lastSuccess:ago(48),lastAttempt:ago(1)},
    torecabank:{lastSuccess:ago(19),slotGoodCounts:{A:{at:ago(19)},B:{at:'2026-12-17'},C:{at:ago(70)}},
      slotLowCounts:{B:[{at:ago(10),count:174}]}} };
  const result = view({ shops, permissions:{'kaitori-homura-mail':{acquisitionPausedFrom:'2026-11-22'}} }).buyback;
  assert.equal(result.shinsoku.status,'ok');
  assert.equal(result['toreca-lounge'].status,'stopped');
  assert.equal(result['kaitori-homura-mail'].status,'inactive');
  assert.equal(result.torecabank.status,'ok');
  assert.equal(result.torecabank.slots.A.status,'ok');
  assert.equal(result.torecabank.slots.B.lastAcceptedAt,null);
  assert.equal(result.torecabank.slots.C.status,'stopped');
});

test('a new date or a recovered source cannot hide a missing index', () => {
  const day = {targetDate:'2026-12-20',compareDate:'2026-12-20',groups:{all:{compared:200},stage2:{compared:199}}};
  const real = {date:'2026-12-21',asOf:'2026-12-21',day,index:{all:null,stage2:null}};
  const stale = {...real,date:'2026-12-22',stale:true};
  assert.deepEqual(view({trend:{days:[real,stale]}}).dailyIndex.missing,['all']);
  assert.equal(view({trend:{days:[real,stale]}}).dailyIndex.status,'stopped');
  assert.equal(view({trend:{days:[{...real,day:{...day,compareDate:'2026-12-18'}}]}}).dailyIndex.status,'warn');
  assert.equal(view({trend:{days:[{...real,index:{all:91,stage2:null}}]}}).dailyIndex.status,'ok');
});

test('a saved run must match its own verified Pages receipt', () => {
  const saved = {runId:'2',recordedAt:ago(1)};
  const receipts = {pipelines:{daily:saved}};
  const old = {key:'daily',runId:'1',recordedAt:ago(2),verifiedAt:ago(0)};
  assert.equal(view({receipts,proof:{runs:[old]}}).pagesPublication.daily.status,'warn');
  const real = {...saved,key:'daily',verifiedAt:ago(0)};
  assert.equal(view({receipts,proof:{runs:[old,real]}}).pagesPublication.daily.status,'ok');
  assert.equal(view({receipts},now-1).pagesPublication.daily.status,'pending');
});

test('new cards with verified links count, and a week of zero needs evidence', () => {
  const coverage = {current:{sites:{hareruya2:{unmatched:5}}}};
  const baseline = { at:ago(170),rows:{old:{sources:{hareruya2:{linked:true}}}} };
  const latest = {...baseline, at:ago(0)};
  assert.equal(view({links:[latest],coverage}).newCardLinks.status,'unknown');
  assert.equal(view({links:[baseline,latest],coverage}).newCardLinks.status,'warn');
  const added = {...latest, rows:{...latest.rows,new:{sources:{hareruya2:{linked:true}}}}};
  assert.equal(view({links:[baseline,added],coverage}).newCardLinks.newLinks,1);
  assert.equal(view({links:[baseline,added],coverage}).newCardLinks.status,'ok');
});
