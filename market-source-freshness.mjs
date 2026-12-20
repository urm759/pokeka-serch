export const FILE = 'data/market-source-freshness.json';
export const SOURCE = 'toreca-souba';
const DAY = 24 * 60 * 60 * 1000;
const jstDate = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' });
const jstTime = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function frozen(freshness) {
  if (freshness?.version !== 1 || freshness.source !== SOURCE || !freshness.payloadHash) return null;
  const first = Date.parse(freshness.firstSeenAt);
  const last = Date.parse(freshness.lastCheckedAt);
  return last - first >= DAY ? { first, last } : null;
}

export function frozenNote(freshness) {
  const period = frozen(freshness);
  return period ? `相場は${jstDate.format(period.first)}時点（元サイトの更新停止中）` : '';
}

export function payloadUnchangedIssues(freshness, now = Date.now()) {
  const period = frozen(freshness);
  if (!period || !(now >= period.last && now - period.last < DAY)) return [];
  return [{
    key: 'source:toreca-souba:payload-unchanged',
    reason: `みんなのトレカ相場：元データが${jstDate.format(period.first)} ${jstTime.format(period.first)}から更新なし（取得は正常・相場は古いまま）`,
    url: null,
  }];
}

export async function loadFrozenNote() {
  try {
    const response = await fetch('./data/market-source-freshness.json', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    return response.ok ? frozenNote(await response.json()) : '';
  } catch {
    return '';
  }
}

const note = typeof document !== 'undefined' && document.getElementById('market-source-note');
if (note) loadFrozenNote().then(text => {
  if (!text) return;
  note.textContent = text;
  note.hidden = false;
});
