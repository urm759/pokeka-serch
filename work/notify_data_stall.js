// Owner 12-13: data updates stopped for ~10 hours before anyone noticed (the alert sat among old warnings in #211).
// When no Priority or Daily run has succeeded on main for 6 hours, write one @urm759 comment in the digest
// notification issue; write one more when updates resume. Also check the last published watchdog observation.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const LABEL = 'digest-notify';
const TITLE = '日報の更新通知';
const ISSUE_BODY = '日報に変化があったときだけここに書き込みます。通知を止めたいときはこの issue の購読を外す（Unsubscribe）。';
const STALL_HOURS = 6;
const WORKFLOWS = [
  { file: 'priority-price-refresh.yml', label: 'Priority（購入価格の更新）' },
  { file: 'daily-fast-update.yml', label: 'Daily（毎日の更新）' },
];
const MARK = /^<!-- data-stall: (.+) -->$/m;
const MONITOR_MARK = /^<!-- monitor-stall: (.+) -->$/m;
const HOUR = 3600000;

function jst(iso) {
  const t = new Date(Date.parse(iso) + 9 * HOUR).toISOString();
  return t.slice(5, 10) + ' ' + t.slice(11, 16);
}

function previousState(comments, pattern = MARK) {
  for (const comment of comments.slice().reverse()) {
    if (comment.user?.login !== 'github-actions[bot]') continue;
    const marker = comment.body?.match(pattern);
    if (!marker) continue;
    try {
      const state = JSON.parse(marker[1]);
      if (state?.state === 'stalled' || state?.state === 'ok') return state;
    } catch { /* Continue to the last valid marker. */ }
  }
  return null;
}

// runs: [{label, lastSuccess: {at, url}|null, latest: {at, conclusion, url}|null}]
function makeNotice(runs, comments = [], now = new Date()) {
  const successes = runs.map(r => r.lastSuccess).filter(s => s && Number.isFinite(Date.parse(s.at)));
  if (!successes.length) return null; // Nothing to compare against; never guess.
  const last = successes.reduce((a, b) => (Date.parse(a.at) >= Date.parse(b.at) ? a : b));
  const hours = (now.getTime() - Date.parse(last.at)) / HOUR;
  const stalled = hours >= STALL_HOURS;
  const previous = previousState(comments);
  const mark = state => '\n\n<!-- data-stall: ' + JSON.stringify({ state, lastSuccess: last.at, at: now.toISOString() }) + ' -->';

  if (stalled) {
    // One notice per stall: the same last success is not reported twice.
    if (previous?.state === 'stalled' && previous.lastSuccess === last.at) return null;
    const lines = ['@urm759 ⚠ データの更新が止まっています（最後に成功 ' + jst(last.at) + '・' + Math.floor(hours) + '時間前）'];
    for (const r of runs) {
      if (r.latest && r.latest.conclusion && r.latest.conclusion !== 'success') {
        lines.push(r.label + '：直近は失敗（' + jst(r.latest.at) + '） ' + r.latest.url);
      }
    }
    lines.push('日報とサイトの数字は、最後に成功したときのままです。');
    return lines.join('  \n') + mark('stalled');
  }
  if (previous?.state === 'stalled') {
    return '@urm759 ✓ データの更新が再開しました（' + jst(last.at) + ' に成功）' + mark('ok');
  }
  return null;
}

function makeMonitorNotice(observation, comments, now) {
  const last = observation?.lastSuccessAt;
  const time = Date.parse(last);
  if (!Number.isFinite(time) || time > now.getTime()) return null;
  const hours = (now.getTime() - time) / HOUR;
  const previous = previousState(comments, MONITOR_MARK);
  const mark = state => '\n\n<!-- monitor-stall: ' + JSON.stringify({ state, lastSuccess: last, at: now.toISOString() }) + ' -->';
  if (hours > STALL_HOURS) {
    if (previous?.state === 'stalled' && time <= Date.parse(previous.lastSuccess)) return null;
    return '@urm759 ⚠ 見張りの観測が止まっています（最後に観測成功 ' + jst(last) + '・' + Math.floor(hours) + '時間前）' + mark('stalled');
  }
  if (previous?.state === 'stalled' && time > Date.parse(previous.lastSuccess)) {
    return '@urm759 ✓ 見張りの観測が再開しました（' + jst(last) + ' に観測成功）' + mark('ok');
  }
  return null;
}

function readObservation() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/monitor-observation.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function github() {
  const repo = 'repos/{owner}/{repo}';
  function api(endpoint, ...args) {
    const result = spawnSync('gh', ['api', repo + '/' + endpoint, ...args], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      throw new Error('gh api failed: ' + String(result.error?.message || result.stderr || result.status).trim());
    }
    return JSON.parse(result.stdout);
  }
  const list = endpoint => api(endpoint, '--paginate', '--slurp').flat();
  const pick = run => run && { at: run.updated_at || run.created_at, conclusion: run.conclusion, url: run.html_url };
  return {
    observation: readObservation,
    runs: () => WORKFLOWS.map(({ file, label }) => ({
      label,
      lastSuccess: pick(api('actions/workflows/' + file + '/runs?branch=main&status=success&per_page=1').workflow_runs?.[0]),
      latest: pick(api('actions/workflows/' + file + '/runs?branch=main&status=completed&per_page=1').workflow_runs?.[0]),
    })),
    findOpen: () => list('issues?state=open&labels=' + LABEL + '&per_page=100').find(issue => !issue.pull_request)?.number,
    comments: number => list('issues/' + number + '/comments?per_page=100'),
    create: () => {
      if (!list('labels?per_page=100').some(label => label.name === LABEL)) api('labels', '-f', 'name=' + LABEL, '-f', 'color=1D76DB');
      return api('issues', '-f', 'title=' + TITLE, '-f', 'body=' + ISSUE_BODY, '-f', 'labels[]=' + LABEL).number;
    },
    comment: (number, body) => api('issues/' + number + '/comments', '-f', 'body=' + body),
  };
}

function run(gh, now = new Date()) {
  const runs = gh.runs();
  const number = gh.findOpen();
  const comments = number ? gh.comments(number) : [];
  const notices = [makeNotice(runs, comments, now), makeMonitorNotice(gh.observation(), comments, now)].filter(Boolean);
  if (!notices.length) return false;
  const issue = number ?? gh.create();
  for (const notice of notices) gh.comment(issue, notice);
  return true;
}

module.exports = { makeNotice, run, STALL_HOURS };

if (require.main === module) {
  console.log(run(github()) ? 'データ更新・見張りの停止または再開を通知しました' : '通知対象なし');
}
