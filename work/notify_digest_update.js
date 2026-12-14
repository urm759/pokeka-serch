const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const LABEL = 'digest-notify';
const TITLE = '日報の更新通知';
const ISSUE_BODY = '日報に変化があったときだけここに書き込みます。通知を止めたいときはこの issue の購読を外す（Unsubscribe）。';
const URL = 'https://urm759.github.io/pokeka-serch/digest.html';
const CATEGORIES = ['gained', 'lost', 'ai'];
const MARK = /^<!-- digest-notify: (.+) -->$/m;

function uniqueCards(cards) {
  const unique = new Map();
  for (const card of cards) {
    if (card?.id && !unique.has(card.id)) unique.set(card.id, card);
  }
  return [...unique.values()];
}

function collect(digest) {
  const own = digest.profiles.filter(profile => /^user-/.test(profile.id));
  const gained = uniqueCards(own.flatMap(profile => profile.gained || []));
  const lost = uniqueCards(own.flatMap(profile => profile.lost || []));
  // Match the digest's upper AI group, which reclassifies both picks and waits.
  const sheet = new Map((digest.storeSheet?.rows || []).map(row => [row.id, row]));
  const ai = [];
  for (const card of [...(digest.aiPicks?.picks || []), ...(digest.aiPicks?.waits || [])]) {
    const row = sheet.get(card.id);
    const cap = row ? row.cap : card.cap;
    if (Number.isFinite(card.buy) && Number.isFinite(cap) && card.buy <= cap) {
      ai.push({ ...card, conditionLimit: row ? row.limits?.store : cap, ...(row && { stressLimit: row.limits?.stress }) });
    }
  }
  return { gained, lost, ai: uniqueCards(ai) };
}

// Keep the card names consistent with digest.html.
function shortName(card) {
  return String(card.name || card.id)
    .replace(/\s*[（(](?:拡張|強化|プロモ|ハイクラス|構築|その他).*/, '')
    .replace(/\s*\[[^\s\]]+\s+([^\]]+)\]/, ' $1').trim();
}

function previousIds(comments) {
  for (const comment of comments.slice().reverse()) {
    if (comment.user?.login !== 'github-actions[bot]') continue;
    const marker = comment.body?.match(MARK);
    if (!marker) continue;
    try {
      const state = JSON.parse(marker[1]);
      if (CATEGORIES.every(key => Array.isArray(state?.[key]))) return state;
    } catch { /* Continue to the last valid notification. */ }
  }
  return null;
}

function makeNotification(digest, comments = [], now = new Date()) {
  const cards = collect(digest);
  const ids = Object.fromEntries(CATEGORIES.map(key => [key, cards[key].map(card => card.id).sort()]));
  if (CATEGORIES.every(key => !ids[key].length)) return null;

  const previous = previousIds(comments);
  if (previous && CATEGORIES.every(key => JSON.stringify(ids[key]) === JSON.stringify([...new Set(previous[key])].sort()))) {
    return null;
  }

  const jst = new Date(Date.parse(digest.generatedAt) + 9 * 3600000).toISOString();
  const yen = value => Number.isFinite(value) ? '¥' + value.toLocaleString('ja-JP') : '—';
  const lines = ['@urm759 日報 ' + jst.slice(5, 10) + ' ' + jst.slice(11, 16)];
  function addLine(label, rows, format = shortName) {
    if (!rows.length) return;
    const names = rows.slice(0, 5).map(format).join('、');
    const more = rows.length > 5 ? '、ほか ' + (rows.length - 5) + '枚' : '';
    lines.push(label + ' ' + rows.length + '枚：' + names + more);
  }
  addLine('✓ 新しく入った', cards.gained);
  addLine('✗ 外れた', cards.lost);
  addLine('AI おすすめ 上限以下', cards.ai, card =>
    shortName(card) + '（' + yen(card.buy) + '／条件の上限 ' + yen(card.conditionLimit) +
      (Object.hasOwn(card, 'stressLimit') ? '・ギリギリ ' + yen(card.stressLimit) : '') + '）');
  lines.push(URL);
  const state = JSON.stringify({ at: now.toISOString(), ...ids }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return lines.join('  \n') + '\n\n<!-- digest-notify: ' + state + ' -->';
}

function githubIssues() {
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
  function list(endpoint) {
    return api(endpoint, '--paginate', '--slurp').flat();
  }
  return {
    findOpen: () => list('issues?state=open&labels=' + LABEL + '&per_page=100')
      .find(issue => !issue.pull_request)?.number,
    comments: number => list('issues/' + number + '/comments?per_page=100'),
    create: () => {
      if (!list('labels?per_page=100').some(label => label.name === LABEL)) {
        api('labels', '-f', 'name=' + LABEL, '-f', 'color=1D76DB');
      }
      return api('issues', '-f', 'title=' + TITLE, '-f', 'body=' + ISSUE_BODY, '-f', 'labels[]=' + LABEL).number;
    },
    comment: (number, body) => api('issues/' + number + '/comments', '-f', 'body=' + body),
  };
}

function run(digest, issues, now = new Date()) {
  const preview = makeNotification(digest, [], now);
  if (!preview) return false;
  const number = issues.findOpen();
  if (number && !makeNotification(digest, issues.comments(number), now)) return false;
  issues.comment(number ?? issues.create(), preview);
  return true;
}

module.exports = { makeNotification, run };

if (require.main === module) {
  const digest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/daily-digest.json'), 'utf8'));
  if (process.argv.includes('--dry-run')) {
    console.log(makeNotification(digest) ?? '通知対象なし');
  } else {
    console.log(run(digest, githubIssues()) ? '日報の更新を通知しました' : '通知対象なし');
  }
}
