// 4-J T1: one GitHub issue for NEW monitor alerts only. No network: gh is replaced by a recorder.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { plan, run, pagesIssues, watchdogIssues, LABEL } = require('./sync_health_issue');
const known = ['a', 'b'];
const alert = (key, reason = 'r-' + key) => ({ key, reason, category: '確認が必要' });
// Known alerts alone never notify; nothing open means nothing to do.
assert.deepEqual(plan([alert('a'), alert('b')], known, null), { action: 'none' });
// A new alert opens one issue with its keys recorded in the body.
const created = plan([alert('a'), alert('c')], known, null);
assert.equal(created.action, 'create'); assert.deepEqual(created.keys, ['c']); assert(created.body.includes('<!-- monitor-keys: c -->'));
// Same open set: no update (no repeated notification every hour).
assert.equal(plan([alert('c')], known, { number: 7, body: created.body }).action, 'none');
// A further new alert edits the body and comments only about the added one.
const more = plan([alert('c'), alert('d', 'second problem')], known, { number: 7, body: created.body });
assert.equal(more.action, 'update'); assert.equal(more.number, 7); assert(more.comment.includes('second problem')); assert(!more.comment.includes('r-c'));
// When only known alerts remain, the open issue is closed.
assert.deepEqual(plan([alert('a')], known, { number: 7, body: created.body }), { action: 'close', number: 7 });
// Run with a fake gh: create path calls label create (tolerated failure) then issue create.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'health-issue-'));
fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
fs.writeFileSync(path.join(root, 'data/update-health.json'), JSON.stringify({ issues: [alert('a'), alert('z')] }));
fs.writeFileSync(path.join(root, 'work/health-issue-baseline.json'), JSON.stringify({ acknowledged: known }));
const calls = [];
const exec = (cmd, args) => { calls.push(args.slice(0, 2).join(' ')); if (args[0] === 'label') return { status: 1, stderr: 'exists' }; if (args[1] === 'list') return { status: 0, stdout: '[]' }; return { status: 0, stdout: '' }; };
assert.equal(run({ root, exec, dryRun: false }).action, 'create');
assert.deepEqual(calls, ['issue list', 'label create', 'issue create']);
// The shipped baseline lists the alerts known when the notifier was added.
const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'health-issue-baseline.json'), 'utf8'));
assert(Array.isArray(baseline.acknowledged) && baseline.acknowledged.length > 0 && new Set(baseline.acknowledged).size === baseline.acknowledged.length);
assert.equal(LABEL, 'monitor-alert');
const release = (id, conclusion) => ({id,event:'schedule',head_branch:'main',conclusion,html_url:'https://github.com/example/run/'+id});
assert.equal(pagesIssues([release(12,'failure'),release(13,'success')]).length,0);
assert.equal(pagesIssues([release(15,'skipped'),release(14,'failure'),release(13,'success')])[0].url,release(14).html_url);
assert.equal(pagesIssues([{...release(15,'success'),event:'workflow_dispatch'},release(14,'failure')]).length,0);
assert.equal(pagesIssues([{...release(15,'success'),event:'workflow_run',display_title:'Pages release from workflow_run'},release(14,'failure')])[0].url,release(14).html_url);
assert.equal(pagesIssues([{...release(15,'success'),event:'workflow_run',display_title:'Pages release from schedule'},release(14,'failure')]).length,0);
assert.equal(plan([alert('shop'), ...pagesIssues([release(15,'success')])], [], {number:7,body:plan([alert('shop'),...pagesIssues([release(14,'failure')])],[],null).body}).action,'update');

const watchRun = (id, conclusion, overrides) => ({...release(id, conclusion), status: 'completed', ...overrides});
const failedRun = watchRun(46344624448, 'failure', {event: 'workflow_run'});
const cancelledRun = watchRun(failedRun.id + 1, 'cancelled');
const recoveredRun = watchRun(failedRun.id + 2, 'success', {event: 'workflow_dispatch'});
const publicationFailure = {name: 'publication_check', conclusion: 'failure'};
const jobs = [publicationFailure, {name: 'watch', conclusion: 'cancelled'}, {name: 'catchup', conclusion: 'success'}];
const unexpectedJobs = () => assert.fail('jobs must only be fetched for a failed run');
const selectedIds = [];
const warning = watchdogIssues([
  cancelledRun,
  watchRun(failedRun.id + 3, null, {status: 'in_progress'}),
  watchRun(failedRun.id + 4, 'success', {head_branch: 'other'}),
  watchRun(failedRun.id + 5, 'success', {event: 'push'}),
  watchRun(failedRun.id - 1, 'success'),
  failedRun,
], id => { selectedIds.push(id); return jobs; });
assert.deepEqual(selectedIds, [failedRun.id]);
assert.equal(warning.length, 1);
assert.equal(warning[0].key, 'watchdog:publication_check');
assert.equal(warning[0].url, failedRun.html_url);
assert.match(warning[0].reason, /publication_check/);
assert.doesNotMatch(warning[0].reason, /catchup|cancelled/);
assert.deepEqual(watchdogIssues([cancelledRun], unexpectedJobs), []);
assert.deepEqual(watchdogIssues([failedRun, recoveredRun, cancelledRun], unexpectedJobs), []);
assert.deepEqual(watchdogIssues([failedRun, {...cancelledRun, conclusion: 'neutral'}], unexpectedJobs), []);

// 12-23: a run that failed only to announce a saved alert is not listed a second time.
const step = (name, conclusion) => ({name, conclusion});
const announced = {name: 'watch', conclusion: 'failure', steps: [step('Publish independent validated monitor state', 'success'), step('Report newly detected alerts', 'failure')]};
assert.deepEqual(watchdogIssues([failedRun], () => [announced, {name: 'catchup', conclusion: 'success'}]), []);
assert.equal(watchdogIssues([failedRun], () => [announced, publicationFailure])[0].key, 'watchdog:publication_check,watch');
assert.equal(watchdogIssues([failedRun], () => [{...announced, steps: [...announced.steps, step('Report current publication verification failure separately', 'failure')]}])[0].key, 'watchdog:watch');
assert.equal(watchdogIssues([failedRun], () => [{name: 'watch', conclusion: 'failure'}])[0].key, 'watchdog:watch', 'unknown steps still alert');
assert.equal(watchdogIssues([watchRun(24, 'timed_out')], () => [{...announced, conclusion: 'timed_out'}])[0].key, 'watchdog:watch');
assert.match(fs.readFileSync(path.join(__dirname, '../.github/workflows/watch-data-health.yml'), 'utf8'), /- name: Report newly detected alerts\r?\n/, 'the step name must match the workflow');

// 12-29: GitHub calls a job stopped by its time limit "cancelled". It is told apart from a stop by hand by its length.
const {jobLimits} = require('./sync_health_issue');
const limits = jobLimits(fs.readFileSync(path.join(__dirname, '../.github/workflows/watch-data-health.yml'), 'utf8'));
assert.deepEqual(Object.keys(limits).sort(), ['catchup', 'publication_check', 'watch']);
assert(limits.catchup >= 35, 'a run that acquires prices takes up to 25 minutes; keep room for the publication');
const cutRun = watchRun(failedRun.id + 6, 'cancelled');
const stopped = (name, minutes) => ({name, conclusion: 'cancelled', started_at: '2026-12-29T04:00:00Z', completed_at: new Date(Date.parse('2026-12-29T04:00:00Z') + minutes * 60000).toISOString()});
const cutOff = watchdogIssues([cutRun, recoveredRun], () => [stopped('catchup', limits.catchup + 0.1), {name: 'watch', conclusion: 'success'}], limits);
assert.equal(cutOff.length, 1);
assert.equal(cutOff[0].key, 'watchdog:time-limit:catchup');
assert.match(cutOff[0].reason, /時間の上限.*catchup/);
assert.deepEqual(watchdogIssues([cutRun, recoveredRun], () => [stopped('catchup', 3)], limits), [], 'a stop by hand is not an alert');
assert.deepEqual(watchdogIssues([cutRun, recoveredRun], () => { throw Error('HTTP 503'); }, limits), [], 'unreadable jobs fall back to the last finished run');
assert.deepEqual(watchdogIssues([watchRun(cutRun.id + 1, 'success'), cutRun], () => assert.fail('recovered runs need no lookup'), limits), []);

{ // 12-29: a short stop by hand right after a cut-off run must not hide it; a finished run in between does clear it.
  const shortStop = watchRun(cutRun.id + 1, 'cancelled'), read = [];
  const jobsOf = id => { read.push(id); return [stopped('catchup', id === cutRun.id ? limits.catchup + 0.1 : 1)]; };
  const hidden = watchdogIssues([shortStop, cutRun, recoveredRun], jobsOf, limits);
  assert.equal(hidden.length, 1); assert.equal(hidden[0].url, cutRun.html_url); assert.deepEqual(read, [shortStop.id, cutRun.id]);
  assert.deepEqual(watchdogIssues([watchRun(cutRun.id + 2, 'cancelled'), watchRun(cutRun.id + 1, 'success'), cutRun], jobsOf, limits), []);
  read.length = 0;
  assert.deepEqual(watchdogIssues(Array.from({length: 9}, (_, i) => watchRun(cutRun.id + 1 + i, 'cancelled')), jobsOf, limits), []);
  assert.equal(read.length, 5, 'a row of stops costs at most five reads');
}

const timedOut = watchdogIssues([watchRun(23, 'timed_out')], () => [
  publicationFailure,
  {name: 'catchup', conclusion: 'timed_out'},
  publicationFailure,
]);
assert.equal(timedOut.length, 1);
assert.equal(timedOut[0].key, 'watchdog:catchup,publication_check');
assert.match(timedOut[0].reason, /timed_out.*catchup.*publication_check/);

// Exercise the notifier with the same flag as CI, including GitHub API call counts and Issue recovery.
fs.writeFileSync(path.join(root, 'data/update-health.json'), JSON.stringify({issues: [alert('a')]}));
const runsQuery = 'runs?branch=main&status=completed&per_page=100';
const actionsPath = 'repos/{owner}/{repo}/actions/';
const pagesPath = actionsPath + 'workflows/check-pages-release.yml/' + runsQuery;
const watchdogPath = actionsPath + 'workflows/watch-data-health.yml/runs?branch=main&status=completed&per_page=30';
const jobsPath = actionsPath + `runs/${failedRun.id}/jobs?per_page=100`;
const cancelledJobsPath = actionsPath + `runs/${cancelledRun.id}/jobs?per_page=100`;
function syncWatchdog(workflowRuns, {open = [], jobsUnavailable = false, runsUnavailable = false, cancelledJobs = [stopped('catchup', 3)]} = {}) {
  const reads = [], issueCalls = [];
  const json = value => ({status: 0, stdout: JSON.stringify(value)});
  const result = run({root, dryRun: false, withPages: true, exec(cmd, args) {
    assert.equal(cmd, 'gh');
    if (args[0] === 'api') {
      reads.push(args[1]);
      if (args[1] === pagesPath) return json({workflow_runs: [release(22, 'success')]});
      if (args[1] === watchdogPath) return runsUnavailable ? {status: null, error: new Error('spawnSync gh ENOBUFS')} : json({workflow_runs: workflowRuns});
      if (args[1] === cancelledJobsPath) return json({jobs: cancelledJobs});
      if (args[1] === jobsPath) {
        return jobsUnavailable ? {status: 1, stderr: 'HTTP 503'} : json({jobs});
      }
      assert.fail('Unexpected API endpoint ' + args[1]);
    }
    issueCalls.push(args.slice(0, 2).join(' '));
    return args[1] === 'list' ? json(open) : {status: 0, stdout: ''};
  }});
  return {result, reads, issueCalls};
}

const openedWatchdog = syncWatchdog([cancelledRun, failedRun]);
assert.deepEqual(openedWatchdog.reads, [pagesPath, watchdogPath, cancelledJobsPath, jobsPath]);
assert.deepEqual(openedWatchdog.issueCalls, ['issue list', 'label create', 'issue create']);
assert.deepEqual(openedWatchdog.result.keys, ['watchdog:publication_check']);
assert.match(openedWatchdog.result.body, /publication_check/);
const fallback = syncWatchdog([failedRun], {jobsUnavailable: true});
assert.deepEqual(fallback.reads, [pagesPath, watchdogPath, jobsPath]);
assert.deepEqual(fallback.issueCalls, openedWatchdog.issueCalls);
assert.deepEqual(fallback.result.keys, ['watchdog:workflow-failure']);
assert.match(fallback.result.body, /失敗したジョブ名を確認できませんでした/);
assert(fallback.result.body.includes(failedRun.html_url));
const recovered = syncWatchdog([recoveredRun, failedRun], {open: [{number: 7, body: openedWatchdog.result.body}]});
assert.deepEqual(recovered.reads, [pagesPath, watchdogPath]);
assert.deepEqual(recovered.issueCalls, ['issue list', 'issue close']);
assert.deepEqual(recovered.result, {action: 'close', number: 7});
const cancelled = syncWatchdog([cancelledRun]);
assert.deepEqual(cancelled.reads, [pagesPath, watchdogPath, cancelledJobsPath]);
assert.deepEqual(cancelled.issueCalls, ['issue list']);
assert.deepEqual(cancelled.result, {action: 'none'});
const limitReached = syncWatchdog([cancelledRun, failedRun], {cancelledJobs: [stopped('catchup', limits.catchup + 0.1)]});
assert.deepEqual(limitReached.issueCalls, ['issue list', 'label create', 'issue create']);
assert.deepEqual(limitReached.result.keys, ['watchdog:time-limit:catchup']);
// 11-30: an oversized watchdog run list (ENOBUFS) must not stop the other alerts, and keeps open watchdog keys.
const unreadable = syncWatchdog([], {runsUnavailable: true, open: [{number: 9, body: openedWatchdog.result.body}]});
assert.deepEqual(unreadable.reads, [pagesPath, watchdogPath]);
assert.deepEqual(unreadable.result, {action: 'none', number: 9});
assert.deepEqual(unreadable.issueCalls, ['issue list']);
const unreadableFresh = syncWatchdog([], {runsUnavailable: true});
assert.deepEqual(unreadableFresh.issueCalls, ['issue list']);
assert.deepEqual(unreadableFresh.result, {action: 'none'});
console.log('PASS monitor alert issue: deduplication, Pages and Watchdog results, cancellation, job lookup fallback and Issue recovery');
