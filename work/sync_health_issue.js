// 4-J T1: tell the owner about NEW monitor alerts through one GitHub issue. No AI, no source requests.
// Alerts listed in work/health-issue-baseline.json are already known and never notify. A new alert opens the
// issue (or comments when more appear); when no new alert remains the issue is closed. Failures here only warn:
// the monitor itself must never stop because a notification could not be sent.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..'), LABEL = 'monitor-alert', MARK = /<!-- monitor-keys: ([^>]*) -->/;
const TITLE = 'サイトの監視：新しい警告があります';

function plan(issues, acknowledged, open) {
  const known = new Set(acknowledged || []);
  const fresh = (issues || []).filter(i => i && i.key && !known.has(i.key));
  const keys = [...new Set(fresh.map(i => i.key))].sort();
  const openKeys = open ? (String(open.body || '').match(MARK)?.[1] || '').split('|').filter(Boolean) : [];
  if (!keys.length) return open ? { action: 'close', number: open.number } : { action: 'none' };
  const lines = fresh.map(i => `- **${i.category || '確認が必要'}** ${String(i.reason || i.key).slice(0, 300)}${i.url ? ` ([詳細](${i.url}))` : ''}`);
  const body = [`監視（毎時の Watch Data Health）が、既知ではない警告を ${keys.length} 件見つけました。AI は使っていません。`, '',
    ...lines, '', '既知の警告は work/health-issue-baseline.json にあります。対応が済んだら、この Issue は次の監視で自動的に閉じます。',
    `<!-- monitor-keys: ${keys.join('|')} -->`].join('\n');
  if (!open) return { action: 'create', title: TITLE, body, keys };
  const added = keys.filter(k => !openKeys.includes(k));
  if (!added.length && keys.length === openKeys.length) return { action: 'none', number: open.number };
  const comment = added.length ? `新しい警告が ${added.length} 件増えました。\n\n` + fresh.filter(i => added.includes(i.key)).map(i => `- ${String(i.reason || i.key).slice(0, 300)}`).join('\n') : null;
  return { action: 'update', number: open.number, body, comment, keys };
}

function gh(args, run = spawnSync) {
  // Actions run lists can exceed spawnSync's 1 MB default buffer (ENOBUFS on 11-30), so allow up to 64 MB.
  const r = run('gh', args, { cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw Error(`gh ${args[0]} ${args[1]} failed: ${String(r.error?.message || r.stderr || r.status).slice(0, 300)}`);
  return r.stdout;
}

function pagesIssues(runs) {
  const watched = r => r.event === 'workflow_run' && /^Pages release from (schedule|workflow_dispatch)$/.test(r.display_title);
  const latest = runs.filter(r => Number.isSafeInteger(r.id) && r.head_branch === 'main'
      && (['schedule','workflow_dispatch'].includes(r.event) || watched(r))
      && ['success','failure','timed_out','action_required'].includes(r.conclusion))
    .sort((a,b) => b.id-a.id || b.run_attempt-a.run_attempt)[0];
  if (!latest || latest.conclusion === 'success') return [];
  return [{key:'pages:release-verification', reason:'公開後の版・改ざん防止・manifest・独立検査の確認に失敗しました。実行ログで対象を確認してください。', url:latest.html_url}];
}

// The watchdog ends as "failure" on purpose when it finds a new alert, after saving it. That alert is already
// listed in this issue by name, so the failed run itself must not add a second, vaguer line.
const ALERT_STEP = 'Report newly detected alerts';
const onlyReportedAlerts = jobs => jobs.length > 0 && jobs.every(job => {
  const steps = (job.steps || []).filter(step => ['failure', 'timed_out', 'cancelled'].includes(step.conclusion));
  return job.conclusion === 'failure' && steps.length > 0 && steps.every(step => step.name === ALERT_STEP);
});

// GitHub ends a job that hits its timeout-minutes as "cancelled", the same word as a stop by hand. A cancelled
// job that ran for its whole limit was cut off (12-29 catchup, 25 minutes), so it is told apart by its length.
function jobLimits(workflow) {
  const limits = {};
  for (const block of workflow.replace(/\r\n/g, '\n').split(/\n  (?=[a-zA-Z_][\w-]*:\n)/).slice(1)) {
    const minutes = block.match(/\n    timeout-minutes: (\d+)/);
    if (minutes) limits[block.split(':')[0]] = Number(minutes[1]);
  }
  return limits;
}
const cutOffJobs = (jobs, limits) => jobs.filter(job => job.conclusion === 'cancelled'
  && Date.parse(job.completed_at) - Date.parse(job.started_at) >= (limits[job.name] || Infinity) * 60000)
  .map(job => job.name).sort();

const STOPS_READ = 5;
function watchdogIssues(runs, readJobs, limits = {}) {
  const failed = conclusion => ['failure', 'timed_out'].includes(conclusion);
  const completed = runs.filter(r => Number.isSafeInteger(r.id) && r.head_branch === 'main'
      && ['schedule', 'workflow_run', 'workflow_dispatch'].includes(r.event) && r.status === 'completed')
    .sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt);
  // Every stop since the last finished run is looked at: a short stop by hand right after must not hide a cut-off.
  const stops = Object.keys(limits).length ? completed.slice(0, completed.findIndex(r => r.conclusion !== 'cancelled') >>> 0).slice(0, STOPS_READ) : [];
  for (const stop of stops) {
    let names = [];
    try { names = cutOffJobs(readJobs(stop.id), limits); }
    catch (error) { console.log(`::warning::cancelled watchdog jobs not read: ${String(error.message).slice(0, 200)}`); }
    if (names.length) return [{
      key: `watchdog:time-limit:${names.map(encodeURIComponent).join(',')}`,
      reason: `Data Update Health Watchdog が時間の上限で打ち切られました。対象は ${names.map(name => `${name}（${limits[name]}分）`).join('、')} です。`,
      url: stop.html_url,
    }];
  }
  const latest = completed.find(r => r.conclusion !== 'cancelled');
  if (!latest || !failed(latest.conclusion)) return [];

  let names = [];
  try {
    const jobs = readJobs(latest.id).filter(job => failed(job.conclusion));
    if (onlyReportedAlerts(jobs)) return [];
    names = [...new Set(jobs.filter(job => job.name).map(job => job.name))].sort();
  } catch { /* The run conclusion still warrants an alert when its jobs cannot be read. */ }
  const detail = names.length
    ? `失敗したジョブは ${names.join('、')} です。`
    : '失敗したジョブ名を確認できませんでした。';
  return [{
    key: `watchdog:${names.map(encodeURIComponent).join(',') || 'workflow-failure'}`,
    reason: `Data Update Health Watchdog の実行が ${latest.conclusion} で終了しました。${detail}`,
    url: latest.html_url,
  }];
}

function run({ root = ROOT, exec = spawnSync, dryRun = process.argv.includes('--dry-run'), withPages = false } = {}) {
  const health = JSON.parse(fs.readFileSync(path.join(root, 'data/update-health.json'), 'utf8'));
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'work/health-issue-baseline.json'), 'utf8'));
  const call = args => gh(args, exec);
  const listed = dryRun ? [] : JSON.parse(call(['issue', 'list', '--label', LABEL, '--state', 'open', '--json', 'number,body', '--limit', '5']) || '[]');
  const extra = [];
  if (withPages) {
    const actions = endpoint => JSON.parse(call(['api', `repos/{owner}/{repo}/actions/${endpoint}`]));
    const completedRuns = (workflow, perPage = 100) => actions(`workflows/${workflow}/runs?branch=main&status=completed&per_page=${perPage}`).workflow_runs;
    extra.push(...pagesIssues(completedRuns('check-pages-release.yml')));
    // The watchdog check is additive: if GitHub cannot be read this time, keep any watchdog keys the open
    // issue already carries and still deliver the other alerts (11-30: an oversized run list stopped them all).
    try {
      extra.push(...watchdogIssues(completedRuns('watch-data-health.yml', 30),
        id => actions(`runs/${id}/jobs?per_page=100`).jobs,
        jobLimits(fs.readFileSync(path.join(ROOT, '.github/workflows/watch-data-health.yml'), 'utf8'))));
    } catch (error) {
      console.log(`::warning::watchdog run check skipped: ${String(error.message).slice(0, 300)}`);
      const openKeys = String(listed[0]?.body || '').match(MARK)?.[1]?.split('|') || [];
      extra.push(...openKeys.filter(k => k.startsWith('watchdog:'))
        .map(key => ({ key, reason: `前回までに見つかった見張りの失敗（${key}）。今回は GitHub の実行一覧を読めず、確認できませんでした。` })));
    }
  }
  const step = plan([...health.issues, ...extra], baseline.acknowledged, listed[0] || null);
  if (dryRun) { console.log(JSON.stringify({ dryRun: true, ...step, body: undefined })); return step; }
  if (step.action === 'create') {
    try { call(['label', 'create', LABEL, '--color', 'D93F0B', '--description', 'New site monitor alerts (automatic)']); } catch { /* label exists */ }
    call(['issue', 'create', '--title', step.title, '--label', LABEL, '--body', step.body]);
  } else if (step.action === 'update') {
    call(['issue', 'edit', String(step.number), '--body', step.body]);
    if (step.comment) call(['issue', 'comment', String(step.number), '--body', step.comment]);
  } else if (step.action === 'close') {
    call(['issue', 'close', String(step.number), '--comment', '新しい警告はなくなりました（監視による自動の終了）。']);
  }
  console.log(JSON.stringify({ action: step.action, number: step.number ?? null, keys: step.keys?.length ?? 0, llmCalls: 0, sourceRequests: 0 }));
  return step;
}

module.exports = { plan, run, pagesIssues, watchdogIssues, jobLimits, LABEL, TITLE };
if (require.main === module) {
  const withPages = process.argv.includes('--with-pages');
  try { run({withPages}); } catch (error) {
    console.log(`::warning::monitor alert issue not updated: ${String(error.message).slice(0, 300)}`);
    if (withPages) process.exitCode = 1;
  }
}
