// Weekly full regression runner (4-J C). Runs every work/test_*.js to the end instead of
// stopping at the first failure, lists each failure as a GitHub error annotation and in
// the step summary, and exits 1 when any test failed. It adds no acquisition or AI call.
// --remaining runs only the tests that no other pull request check runs, so a test left behind
// by a screen change is found on the pull request and not on the next Sunday.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');

// Replays a digest saved at an older commit; the pull request checkout lacks it, the weekly job fetches that one commit.
const NEEDS_HISTORY = ['test_review_table.js'];
function remaining(root = path.join(__dirname, '..')) {
  const dir = path.join(root, '.github/workflows');
  const checks = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).filter(t => /^  pull_request:/m.test(t)).join('\n');
  const covered = new Set(require('./operational_test_inventory').inventory(root).tests.map(f => path.basename(f)));
  return fs.readdirSync(path.join(root, 'work')).filter(f => /^test_.*\.js$/.test(f) && !covered.has(f) && !checks.includes('node work/' + f) && !NEEDS_HISTORY.includes(f)).sort();
}

function run({ dir = path.join(__dirname), pattern = /^test_.*\.js$/, only = null, title = 'Weekly full regression', timeoutMs = 10 * 60000, env = process.env,
  log = line => console.log(line), spawn = cp.spawnSync } = {}) {
  const files = fs.readdirSync(dir).filter(f => pattern.test(f) && (!only || only.includes(f))).sort(), results = [];
  const started = Date.now();
  for (const file of files) {
    const t0 = Date.now();
    log(`::group::${file}`);
    const r = spawn(process.execPath, [path.join(dir, file)], { cwd: path.join(dir, '..'), env, stdio: 'inherit', timeout: timeoutMs });
    const timedOut = r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM';
    const status = r.status === 0 ? 'passed' : timedOut ? 'timeout' : 'failed';
    results.push({ file, status, exitCode: r.status, ms: Date.now() - t0 });
    log('::endgroup::');
    if (status !== 'passed') log(`::error title=Weekly test ${status}::${file} (exit ${r.status ?? r.signal ?? r.error?.code})`);
  }
  const failed = results.filter(r => r.status !== 'passed');
  const summary = [`## ${title}`, '', `${results.length} tests, ${failed.length} not passed, ${Math.round((Date.now() - started) / 1000)}s. Source requests 0, AI calls 0.`, '',
    ...(failed.length ? ['| Test | Result | Exit |', '|---|---|---|', ...failed.map(r => `| ${r.file} | ${r.status} | ${r.exitCode ?? ''} |`)] : ['All tests passed.'])].join('\n');
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
  log(summary);
  return { total: results.length, failed, results };
}

if (require.main === module) {
  require('./publication_file_size').warnTracked(path.join(__dirname,'..'));
  const result = process.argv.includes('--remaining') ? run({ only: remaining(), title: 'Tests outside the other checks' }) : run();
  if (result.failed.length) process.exitCode = 1;
}
module.exports = { run, remaining, NEEDS_HISTORY };
