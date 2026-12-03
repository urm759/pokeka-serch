const BRANCH = 'automation/magi-checkpoint';
const FILE = 'work/magi-collection-checkpoint.json';

async function openCheckpoint(env, request = fetch, {readOnly = false} = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/main' || !env.GH_TOKEN
      || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || '') || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '')) {
    throw Error('magi の永続台帳は main の GitHub Actions で利用できます');
  }
  const base = 'https://api.github.com/repos/' + env.GITHUB_REPOSITORY;
  async function api(endpoint, method = 'GET', payload, allowMissing = false) {
    const response = await request(base + endpoint, {method, redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + env.GH_TOKEN,
        'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28'},
      ...(payload && {body: JSON.stringify(payload)})});
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw Error('magi の永続台帳を更新・確認できません（GitHub HTTP ' + response.status + '）');
    return response.json();
  }

  if (!readOnly && !await api('/git/ref/heads/' + BRANCH, 'GET', null, true)) {
    await api('/git/refs', 'POST', {ref: 'refs/heads/' + BRANCH, sha: env.GITHUB_SHA});
  }
  const endpoint = '/contents/' + FILE;
  const receipt = await api(endpoint + '?ref=' + encodeURIComponent(BRANCH), 'GET', null, readOnly);
  if (!receipt) return null;
  let sha = receipt.sha;
  if (!/^[a-f0-9]{40}$/.test(sha || '')) throw Error('magi の永続台帳の形式が不明です');
  const blob = receipt.encoding === 'base64' ? receipt : await api('/git/blobs/' + sha);
  if (blob.encoding !== 'base64' || !blob.content) {
    throw Error('magi の永続台帳の形式が不明です');
  }
  const state = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
  if (readOnly) return {state};
  return {state, async save(value) {
    const content = Buffer.from(JSON.stringify(value)).toString('base64');
    const response = await api(endpoint, 'PUT', {message: 'Save magi collection checkpoint',
      branch: BRANCH, sha, content});
    sha = response.content?.sha;
    if (!/^[a-f0-9]{40}$/.test(sha || '')) throw Error('magi の永続台帳の保存確認がありません');
  }};
}

module.exports = {openCheckpoint};
