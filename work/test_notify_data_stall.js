const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeNotice, run, STALL_HOURS } = require('./notify_data_stall');

const now = new Date('2026-12-13T10:00:00Z');
const at = hoursAgo => new Date(now.getTime() - hoursAgo * 3600000).toISOString();
const runs = (priorityOk, dailyOk, failures = true) => [
  { label: 'Priority（購入価格の更新）', lastSuccess: priorityOk == null ? null : { at: at(priorityOk), url: 'https://example.test/p-ok' },
    latest: { at: at(0.5), conclusion: failures ? 'failure' : 'success', url: 'https://github.com/urm759/pokeka-serch/actions/runs/1' } },
  { label: 'Daily（毎日の更新）', lastSuccess: dailyOk == null ? null : { at: at(dailyOk), url: 'https://example.test/d-ok' },
    latest: { at: at(2), conclusion: failures ? 'failure' : 'success', url: 'https://github.com/urm759/pokeka-serch/actions/runs/2' } },
];
const bot = body => ({ user: { login: 'github-actions[bot]' }, body });

assert.equal(STALL_HOURS, 6);
// Fresh data: nothing to say.
assert.equal(makeNotice(runs(1, 9, false), [], now), null);
// The newest success of either workflow counts: Priority 5h ago keeps it quiet even if Daily is 20h old.
assert.equal(makeNotice(runs(5, 20), [], now), null);
// 6 hours without any success: one @mention notice, with the failing runs linked.
const stall = makeNotice(runs(6.5, 14), [], now);
assert.match(stall, /^@urm759 ⚠ データの更新が止まっています（最後に成功 12-13 12:30・6時間前）/);
assert.match(stall, /Priority（購入価格の更新）：直近は失敗（12-13 18:30） https:\/\/github\.com\/urm759\/pokeka-serch\/actions\/runs\/1/);
assert.match(stall, /Daily（毎日の更新）：直近は失敗/);
assert.match(stall, /<!-- data-stall: \{"state":"stalled"/);
// The same stall is not reported again on the next hourly check.
assert.equal(makeNotice(runs(6.5, 14), [bot(stall)], new Date(now.getTime() + 3600000)), null);
// Unrelated comments (the digest notice, the owner) do not reset the state.
assert.equal(makeNotice(runs(6.5, 14), [bot(stall), bot('@urm759 日報 12-13 16:03\n\n<!-- digest-notify: {"gained":[],"lost":[],"ai":[]} -->'), { user: { login: 'urm759' }, body: 'メモ' }], now), null);
// A marker typed by someone else is ignored.
assert.equal(makeNotice(runs(6.5, 14), [{ user: { login: 'someone' }, body: stall }], now) !== null, true);
// Recovery: one notice, then quiet.
const back = makeNotice(runs(0.2, 14, false), [bot(stall)], now);
assert.match(back, /^@urm759 ✓ データの更新が再開しました（12-13 18:48 に成功）/);
assert.match(back, /<!-- data-stall: \{"state":"ok"/);
assert.equal(makeNotice(runs(0.2, 14, false), [bot(stall), bot(back)], now), null);
// A new stall after a recovery is reported again.
assert.notEqual(makeNotice(runs(8, 20), [bot(stall), bot(back)], now), null);
// No success record at all: never guess.
assert.equal(makeNotice(runs(null, null), [], now), null);

// run(): comments into the open issue, or creates it when missing.
const posted = [];
const fake = (issue, comments) => ({ runs: () => runs(6.5, 14), observation: () => null, findOpen: () => issue, comments: () => comments,
  create: () => 256, comment: (n, body) => posted.push([n, body]) });
assert.equal(run(fake(256, []), now), true);
assert.equal(posted[0][0], 256);
assert.equal(run(fake(256, [bot(posted[0][1])]), now), false);
assert.equal(run(fake(undefined, []), now), true);
assert.equal(posted[1][0], 256);

// The observation timestamp is independent of prices and of the watchdog's run conclusion.
const monitor = lastSuccessAt => ({ status: 'observed', lastSuccessAt, lastAttemptAt: at(0.1),
  lastMonitorRun: { conclusion: 'failure' } });
let notices = [];
const observe = (observation, comments = [], successes = runs(0.5, 1)) => run({
  runs: () => successes, observation: () => observation, findOpen: () => 256,
  comments: () => comments, comment: (number, body) => notices.push(body),
}, now);
assert.equal(observe(monitor(at(6))), false, 'exactly six hours is not older than six hours');
assert.equal(observe(monitor(at(0.5))), false, 'a recent successful observation can end in failure');
assert.equal(observe({ status: 'observed', lastAttemptAt: at(12) }), false, 'no guess without a successful observation');
assert.equal(observe(monitor(at(6.5))), true, 'fresh price updates do not hide a stopped watchdog');
const monitorStall = notices[0];
assert.match(monitorStall, /^@urm759 ⚠ 見張りの観測が止まっています/);
assert.equal(observe(monitor(at(6.5)), [bot(monitorStall)]), false, 'the same stop is reported once');
assert.equal(observe(monitor(at(0.5)), [bot(monitorStall), bot(stall)], runs(6.5, 14)), true);
const monitorBack = notices[1];
assert.match(monitorBack, /^@urm759 ✓ 見張りの観測が再開しました/);
assert.equal(observe(monitor(at(0.5)), [bot(monitorStall), bot(stall), bot(monitorBack)], runs(6.5, 14)), false);
notices = [];
assert.equal(observe(monitor(at(7)), [], runs(6.5, 14)), true);
assert.equal(notices.length, 2, 'both independent stops are reported');

// Workflow: hourly + after Priority/Daily, GitHub API only, shares the digest-notify lock.
const yml = fs.readFileSync(path.join(__dirname, '../.github/workflows/notify-data-stall.yml'), 'utf8');
assert.match(yml, /cron: '41 \* \* \* \*'/);
assert.match(yml, /- Daily Fast Update\r?\n\s+- Priority Purchase Price Refresh/);
assert.match(yml, /group: digest-notify-issue/);
assert.match(yml, /issues: write/);
assert.match(yml, /run: node work\/notify_data_stall\.js/);
const source = fs.readFileSync(path.join(__dirname, 'notify_data_stall.js'), 'utf8');
assert.doesNotMatch(source, /fetch\(|https\.get|http\.get/, 'only gh api; no shop or source requests');
console.log('PASS data stall notice: 6h without Priority/Daily success, once per stall, recovery once, issue reuse');
