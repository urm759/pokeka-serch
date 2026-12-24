const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluate, issues } = require('./progress_watch');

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

test('first visits that keep failing are an alert even while other sets grow', () => {
  const failed = (hours, reason = 'set-option-mismatch') => ({ status: 'failed', at: ago(hours), reason });
  const gemrate = { targets: [set('SV1', 12), set('SV2', 0)] };
  const tries = sets => view({ gemrate, gemrateProgress: { sets } }, now, ago(1));
  const broken = tries({ A: failed(1), B: failed(25), C: failed(49, 'page-not-ready'), D: { status: 'matched', at: ago(73) }, E: { status: 'untried' } });
  assert.equal(broken.gemrateExpansion.status, 'ok', 'the old check alone stays quiet');
  assert.deepEqual(broken.gemrateNewSetTries, { status: 'stopped', failedInARow: 3, lastTryAt: ago(1), reason: 'set-option-mismatch' });
  assert.equal(tries({ A: failed(1), B: failed(25), D: { status: 'matched', at: ago(30) } }).gemrateNewSetTries.status, 'ok');
  assert.equal(tries({ A: { status: 'matched', at: ago(0) }, B: failed(1), C: failed(2), D: failed(3) }).gemrateNewSetTries.status, 'ok', 'a success ends the alert');
  assert.equal(tries({ E: { status: 'untried' } }).gemrateNewSetTries.status, 'unknown');
});

test('two silent days from the PC are an alert', () => {
  const at = day => view({ gemrateProgress: { sets: {}, lastReceiptDay: day } }).gemrateDelivery.status;
  assert.equal(at('2026-12-21'), 'ok');
  assert.equal(at('2026-12-20'), 'ok');
  assert.equal(at('2026-12-19'), 'stopped');
  assert.equal(view({}).gemrateDelivery.status, 'unknown');
});

test('everything judged stopped is reported, also items without a label', () => {
  const report = { items: { gemrateDelivery: { status: 'stopped', lastReceiptDay: '2026-12-19' }, dailyIndex: { status: 'ok' },
    buyback: { good: { status: 'ok', slots: { A: { status: 'stopped' } } }, bad: { status: 'stopped', lastAcceptedAt: ago(60), slots: { B: { status: 'stopped' } } },
      off: { status: 'inactive' } }, addedLater: { deep: { status: 'stopped' } } } };
  const found = issues(report);
  assert.deepEqual(found.map(row => row.key), ['progress-watch:gemrateDelivery:stopped:2026-12-19', 'progress-watch:buyback:good:slots:A:stopped',
    'progress-watch:buyback:bad:stopped:' + ago(60), 'progress-watch:addedLater:deep:stopped']);
  assert(found.every(row => /[ぁ-んァ-ン一-龥]/.test(row.reason)));
  assert.deepEqual(issues(report, [{ key: 'buyback-hold:bad:2026-12-17' }]).map(row => row.key),
    found.filter(row => !row.key.includes(':bad:')).map(row => row.key), 'one alert per held shop; the others stay');
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, 'watch_update_health.js'), 'utf8'), /progress\.issues\(progress\.inspect\(ROOT,clockAt\),watchIssues\)/);
});

test('vanished shop pages are an alert only when relinking falls behind or a shop moves', () => {
  const wait = (id, reason = 'HTTP 404') => ({ url: 'https://s.test/' + id, reason, checkedAt: ago(400) });
  const cards = Array.from({ length: 400 }, (_, i) => ({ id: 'c' + i, hareruya2Url: 'https://s.test/c' + i, cardrushUrl: 'https://s.test/c' + i, torecacampUrl: 'https://s.test/c' + i }));
  const waits = { hareruya2: { manualWait: { c1: wait('c1'), c2: wait('old'), c3: wait('c3', '同一カードの一致を確認できない') } }, cardrush: { manualWait: {} } };
  const relink = { waiting: 5, notListed: 2, oldestWaitingAt: ago(24 * 60), startedAt: ago(24 * 3) };
  const camp = cards.map((card, i) => ({ cardId: card.id, detailUrl: card.torecacampUrl, observedAt: ago(i < 40 ? 24 * 20 : 1) }));
  const links = extra => view({ shopLinks: { cards, waits, relink, camp, ...extra } }).deadShopLinks;
  assert.equal(links().hareruya2.dead, 1, 'a replaced link and an identity hold are not dead links');
  assert.equal(links().hareruya2.status, 'ok', 'an old dead page gets three weeks from the start of relinking');
  assert.equal(links({ relink: { ...relink, startedAt: ago(24 * 21) } }).hareruya2.status, 'stopped');
  assert.equal(links({ relink: { ...relink, startedAt: ago(24 * 40), waiting: 0, oldestWaitingAt: null } }).hareruya2.status, 'ok');
  assert.equal(links({ relink: undefined }).hareruya2.status, 'unknown');
  const many = Object.fromEntries(cards.slice(0, 50).map(card => [card.id, wait(card.id)]));
  assert.equal(links({ waits: { ...waits, cardrush: { manualWait: many } } }).cardrush.status, 'stopped');
  assert.deepEqual([links().torecacamp.status, links().torecacamp.unlisted], ['ok', 40]);
  assert.equal(links({ camp: camp.map((row, i) => ({ ...row, observedAt: ago(i < 300 ? 24 * 20 : 1) })) }).torecacamp.status, 'stopped');
  assert.equal(links({ camp: camp.map(row => ({ ...row, observedAt: ago(24 * 20) })) }).torecacamp.status, 'ok', 'a stopped update is another alert');
  assert.equal(view({}).deadShopLinks.status, 'unknown');
});
