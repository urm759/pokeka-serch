const { readHistory } = require('./history_partitions');
// 4-J C: silent-stop detection. Local fixtures and saved main data only; no requests.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.join(__dirname, '..');
const checks = require('./silent_stop_checks');
const invariants = require('./post_publication_invariants');
const H = 3600000, NOW = Date.parse('2026-11-24T00:00:00Z'), iso = h => new Date(NOW - h * H).toISOString();

// C1 weekly: last completed main run must pass, and one must complete within 8 days.
const run = (h, conclusion, extra = {}) => ({ status: 'completed', conclusion, head_branch: 'main', created_at: iso(h), updated_at: iso(h - 0.3), html_url: 'u' + h, id: 1000 + h, ...extra });
assert.deepEqual(checks.weeklyIssues([run(30, 'success'), run(200, 'failure')], NOW), []);
assert.deepEqual(checks.weeklyIssues([run(30, 'failure'), run(200, 'success')], NOW).map(i => i.key), ['weekly-tests:failure:1030']);
assert.deepEqual(checks.weeklyIssues([run(30, 'timed_out')], NOW).map(i => i.key), ['weekly-tests:failure:1030']);
// A second failed week is a new alert key, so it is reported again.
assert.notEqual(checks.weeklyIssues([run(30, 'failure')], NOW)[0].key, checks.weeklyIssues([run(30, 'failure', { id: 2 })], NOW)[0].key);
assert.deepEqual(checks.weeklyIssues([run(200, 'success')], NOW).map(i => i.key), ['weekly-tests:stale']);
assert.deepEqual(checks.weeklyIssues([], NOW).map(i => i.key), ['weekly-tests:stale']);
assert.deepEqual(checks.weeklyIssues([run(5, 'failure', { head_branch: 'feature' }), run(30, 'success'), { ...run(1, null), status: 'in_progress' }], NOW), []);

// C2 buyback observations: fetched store without observations for 24h alerts; held stores do not.
const quote = (h, price = 1000) => ({ price, observedAt: iso(h) });
const summary = { shops: { a: { name: 'A店' }, b: { name: 'B店' }, held: { name: '保留店' } },
  cards: { c1: { shops: { a: quote(1), b: quote(1), held: quote(60), z: quote(1, null) } } } };
const obs = (h) => ({ c1: { '2026-11-23': { price: 1000, observedAt: iso(h) } } });
assert.deepEqual(checks.buybackObservationIssues({ shops: { a: obs(1), b: obs(1), held: obs(60) } }, summary, NOW), []);
const stalled = checks.buybackObservationIssues({ shops: { a: obs(1), b: obs(26), held: obs(60) } }, summary, NOW);
assert.deepEqual(stalled.map(i => i.key), ['buyback-observation:b:stalled']);
assert.match(stalled[0].reason, /B店/);
assert.deepEqual(checks.buybackObservationIssues({ shops: { a: obs(1) } }, summary, NOW).map(i => i.key), ['buyback-observation:b:stalled']);
assert.deepEqual(checks.buybackObservationIssues({ shops: { a: obs(30), b: obs(30) } },
  { cards: { c1: { shops: { a: quote(30), b: quote(30) } } } }, NOW).map(i => i.key), ['buyback-observation:all:stalled']);
assert.deepEqual(checks.buybackObservationIssues({ shops: { a: obs(1), b: obs(23) } }, summary, NOW), []);
// The saved main data has no stall at its own fetch time.
const savedSummary = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/shop-buyback-summary.json'), 'utf8'));
const savedObs = readHistory(ROOT, 'work/buyback-price-observations.json');
const lastFetch = Math.max(...Object.values(checks.latestFetchByShop(savedSummary)));
assert.deepEqual(checks.buybackObservationIssues(savedObs, savedSummary, lastFetch), []);

// C3 weekly runner: every test runs to the end and each failure is listed.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weekly-suite-'));
fs.mkdirSync(path.join(dir, 'work'));
for (const [name, code] of [['test_a.js', 0], ['test_b.js', 1], ['test_c.js', 2], ['helper.js', 3]]) fs.writeFileSync(path.join(dir, 'work', name), `process.exit(${code});`);
const summaryFile = path.join(dir, 'summary.md'), lines = [];
const weekly = require('./run_weekly_suite').run({ dir: path.join(dir, 'work'), env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile }, log: l => lines.push(l) });
assert.equal(weekly.total, 3);
assert.deepEqual(weekly.failed.map(r => r.file), ['test_b.js', 'test_c.js']);
assert.equal(lines.filter(l => l.startsWith('::error')).length, 2);
assert.match(fs.readFileSync(summaryFile, 'utf8'), /test_b\.js[\s\S]*test_c\.js/);
fs.rmSync(dir, { recursive: true, force: true });

// C4 post-publication invariants: saved main data matches, and a single changed published
// value is detected by each check without touching any file.
const read = invariants.reader(ROOT), ev = require('./psa10_observation_evidence');
const base = {
  periodMeans: () => invariants.periodMeans(read, ROOT, ev), rawReference: () => invariants.rawReference(read, ROOT),
  listings: () => invariants.listings(read, ROOT), priceGap: () => invariants.priceGap(read, ROOT, ev), buybackHolds: () => invariants.buybackHolds(read),
};
for (const [name, check] of Object.entries(base)) {
  const r = check();
  assert.ok(r.compared > 0, name + ' compared nothing');
  assert.equal(r.mismatches, 0, name + ' ' + JSON.stringify(r.examples));
}
const mutate = (file, pick, change, check) => {
  const target = pick(read(file)), saved = JSON.stringify(target);
  change(target);
  try { assert.ok(check().mismatches >= 1, 'not detected: ' + file); } finally { Object.assign(target, JSON.parse(saved)); }
};
const summaryData = read('data/psa10-period-summary.json');
const gapId = Object.keys(summaryData.priceGap.cards).find(id => summaryData.priceGap.cards[id][1] != null);
mutate('data/psa10-period-summary.json', s => s.priceGap.cards[gapId], r => { r[1] += 1; }, base.priceGap);
const periodId = Object.keys(summaryData.cards).find(id => summaryData.cards[id][0] != null);
mutate('data/psa10-period-summary.json', s => s.cards[periodId], r => { r[0] += 1; }, base.periodMeans);
const shard = fs.readdirSync(path.join(ROOT, 'data/raw-condition-reference'))[0];
const refId = Object.keys(read('data/raw-condition-reference/' + shard).cards).find(id => read('data/raw-condition-reference/' + shard).cards[id].stores?.mean != null);
mutate('data/raw-condition-reference/' + shard, f => f.cards[refId].stores, s => { s.mean += 10; }, base.rawReference);
const listing = read('data/mintore-listing-summary.json'), listId = Object.keys(listing.cards).find(id => listing.cards[id][0]);
mutate('data/mintore-listing-summary.json', f => f.cards[listId][0], row => { row[0] += 1; }, base.listings);
const buyback = read('data/shop-buyback-summary.json');
const [heldCard, heldShop] = Object.entries(buyback.cards).flatMap(([id, c]) => Object.entries(c.shops).filter(([, r]) => r.identityHeld).map(([shop]) => [id, shop]))[0];
mutate('data/shop-buyback-summary.json', b => b.cards[heldCard].shops[heldShop], r => { r.price = 155000; }, base.buybackHolds);

// Issues: mismatches and errors become monitor alert keys; a clean result raises none.
assert.deepEqual(invariants.issues({ checks: { a: { name: 'x', compared: 3, mismatches: 0, examples: [] } } }), []);
assert.deepEqual(invariants.issues({ checks: { a: { name: 'x', compared: 3, mismatches: 2, examples: [['m']] }, b: { name: 'y', error: 'boom' } } }).map(i => i.key),
  ['post-publication:x:mismatch', 'post-publication:y:error']);

// The hourly monitor wires all three without any new request type.
const watch = fs.readFileSync(path.join(__dirname, 'watch_update_health.js'), 'utf8');
assert.match(watch, /silent_stop_checks'\)\.weeklyIssues/);
assert.match(watch, /buybackObservationIssues/);
assert.match(watch, /checks\.workflowIssues\(workflows,runsById\)/);
{
  // Any workflow, listed nowhere, is covered by its newest automatic result.
  const flow = (id, name, state = 'active') => ({ id, name, state, path: '.github/workflows/' + id + '.yml' });
  const run = (id, conclusion, event = 'schedule', status = 'completed') => ({ id, conclusion, event, status, created_at: '2026-12-22T11:09:31Z', html_url: 'u' + id });
  const found = checks.workflowIssues([flow(1, 'Added later'), flow(2, 'Healthy again'), flow(3, 'Only a pull request failed'), flow(4, 'Priority Purchase Price Refresh'),
    flow(5, 'Switched off by GitHub', 'disabled_inactivity'), flow(6, 'Switched off by the owner', 'disabled_manually'), flow(7, 'Running after a failure'), flow(8, 'Never ran')], {
    1: [run(13, 'failure', 'push'), run(12, 'cancelled'), run(11, 'timed_out'), run(10, 'success')],
    2: [run(21, 'success'), run(20, 'failure')], 3: [run(31, 'failure', 'pull_request'), run(30, 'success')], 4: [run(41, 'failure')],
    7: [run(72, null, 'schedule', 'in_progress'), run(71, 'failure'), run(70, 'success')] });
  assert.deepEqual(found.map(row => row.key), ['workflow:.github/workflows/1.yml:failing:11', 'workflow:.github/workflows/5.yml:disabled', 'workflow:.github/workflows/7.yml:failing:71']);
  assert.match(found[0].reason, /続けて2回/);
}
assert.match(watch, /post_publication_invariants'\)\.record/);
for (const file of ['post_publication_invariants.js', 'silent_stop_checks.js', 'run_weekly_suite.js'])
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, file), 'utf8'), /fetch\(|https?:\/\/|require\('node:https?'\)/, file);
const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/weekly-full-tests.yml'), 'utf8');
assert.match(yml, /node work\/run_weekly_suite\.js/);
assert.match(yml, /if: success\(\) \|\| failure\(\)/);
{
  // The full history outgrew the weekly time limit (2026-12-27); the job fetches only the commits its tests replay.
  assert.doesNotMatch(yml, /fetch-depth:\s*0\b/, 'weekly job must not download the full history');
  const fetched = [...yml.matchAll(/git fetch --no-tags --depth=1 origin ([0-9a-f]{40})\b/g)].map(m => m[1]);
  for (const file of require('./run_weekly_suite').NEEDS_HISTORY) {
    const refs = [...fs.readFileSync(path.join(__dirname, file), 'utf8').matchAll(/\bref: '([0-9a-f]{7,40})'/g)].map(m => m[1]);
    assert(refs.length, file + ' names no commit');
    for (const ref of refs) assert(fetched.some(sha => sha.startsWith(ref)), file + ' replays ' + ref + ', which the weekly job does not fetch');
  }
}
console.log('PASS silent-stop detection: weekly result/stale, buyback observation stall, run-to-end weekly runner, post-publication invariants');

// A dropped GitHub API connection is retried once; HTTP replies and timeouts are not retried.
(async () => {
  const { fetchGithubOnce } = require('./watch_update_health');
  const dropped = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
  let calls = 0;
  const flaky = async () => { calls++; if (calls === 1) throw dropped(); return { ok: true, status: 200 }; };
  assert.equal((await fetchGithubOnce('u', () => ({}), flaky, 0)).status, 200);
  assert.equal(calls, 2);
  calls = 0;
  const down = async () => { calls++; throw dropped(); };
  await assert.rejects(fetchGithubOnce('u', () => ({}), down, 0), /fetch failed（UND_ERR_SOCKET）・再試行後も失敗/);
  assert.equal(calls, 2);
  calls = 0;
  const reply = async () => { calls++; return { ok: false, status: 403 }; };
  assert.equal((await fetchGithubOnce('u', () => ({}), reply, 0)).status, 403);
  assert.equal(calls, 1);
  calls = 0;
  const timeout = async () => { calls++; throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); };
  await assert.rejects(fetchGithubOnce('u', () => ({}), timeout, 0), /aborted/);
  assert.equal(calls, 1);
  console.log('PASS monitor GitHub API: one retry only for a dropped connection, none for HTTP replies or timeouts');
})().catch(error => { console.error(error); process.exitCode = 1; });
