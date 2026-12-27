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

test('a card that can be bought with every material but no profit is found, whatever hides it', () => {
  const { gaps, assess } = require('./profit_display_watch');
  const at = new Date(now - hour).toISOString();
  const card = extra => ({ id: 'x', name: '見本 RR [SM9 001/095](拡張パック)', psa10: 48000, currentStoreOffer: { value: 15600, available: true, conditionAccepted: true, identityVerified: true, fresh: true, updatedAt: at, inventoryAt: at },
    psa9Audit: { estimated: false, updatedAt: at }, buyLimits: { clean: { assumptions: { lowerGradePrice: 19000, hitRate: 0.69 }, buybackExit: {} } }, ...extra });
  const api = extra => ({ now, cardEfficiency: () => ({ profit: null, annual: null, reason: '誰も知らない新しい理由' }), profitAlternative: () => null, sheetStressLine: () => null, publishedSheetPlans: () => null,
    storeBuybackExitUsable: () => true, marketplaceFallbackState: () => ({ active: false }), hasCardMismatchSignal: () => false, ...extra });
  const found = (one, two) => gaps([card(one)], api(two));
  assert.equal(found().buyable, 1);
  assert.deepEqual(found().gaps.map(row => row.reason), ['誰も知らない新しい理由']);
  assert.equal(found({}, { cardEfficiency: () => ({ profit: 5000, annual: null }) }).gaps.length, 1, '資金効率 has to be there too');
  assert.equal(found({}, { cardEfficiency: () => ({ profit: 5000, annual: 90 }) }).gaps.length, 0);
  assert.equal(found({}, { profitAlternative: () => ({ profit: 5000, annual: 90 }) }).gaps.length, 0, 'the trial at 今の最安 counts as shown');
  for (const [name, one, two] of [['PSA9 estimated', { psa9Audit: { estimated: true, updatedAt: at } }], ['PSA9 old', { psa9Audit: { estimated: false, updatedAt: ago(24 * 31) } }],
    ['PSA10 old', { psa10ObservedAt: ago(24 * 31) }], ['disputed', { priceIntegrity: { disputed: true } }], ['identity', { identityReviewRequired: true }], ['buyback split', { buybackAggregation: { conflicted: true } }],
    ['no exit', {}, { storeBuybackExitUsable: () => false }], ['wrong card', {}, { hasCardMismatchSignal: () => true }]]) {
    assert.equal(found(one, two).gaps.length, 0, name + ' explains the dash');
    assert.equal(Object.keys(found(one, two).explained).length, 1, name);
  }
  assert.equal(found({ currentStoreOffer: null }).buyable, 0);
  // One day of patience, then an alert that names the cards; a count that cannot be made is not silence.
  const gap = { buyable: 1230, shown: 385, gaps: 2, examples: [{ name: '見本 RR [SM9 001/095](拡張パック)' }] }, clean = { buyable: 1230, shown: 387, gaps: 0, examples: [] };
  const good = assess(clean, null, now - 25 * hour);
  assert.equal(good.status, 'ok');
  assert.equal(assess(gap, good, now - 2 * hour).status, 'warn');
  assert.equal(assess(gap, null, now).status, 'warn', 'the first count starts the clock');
  assert.equal(assess({ error: 'x' }, good, now).status, 'stopped');
  assert.equal(assess({ buyable: 0, gaps: 0 }, good, now).status, 'stopped');
  assert.equal(assess(clean, assess(gap, good, now), now).status, 'ok');
  const report = evaluate({ profitDisplay: gap, previous: { items: { profitDisplay: good } } }, now);
  assert.match(issues(report).find(row => row.key.startsWith('progress-watch:profitDisplay:')).reason, /期待利益が出ていないカードがある（理由 2枚・見本 RR/);
  assert.deepEqual(evaluate({ previous: report }, now).items.profitDisplay, report.items.profitDisplay, 'the alert step reads the saved count');
  assert.equal(view({}).profitDisplay.status, 'unknown');
});
