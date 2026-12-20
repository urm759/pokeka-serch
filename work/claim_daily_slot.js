const fs = require('node:fs');
const {slotForEvent} = require('./daily_slots');

async function claimDailySlot(env, request = fetch, shopDay = null) {
  const {GITHUB_EVENT_NAME: event, DAILY_SCHEDULE: schedule, DAILY_SLOT: input} = env;
  if (!shopDay && event === 'workflow_dispatch' && !input) return {acquire: true};
  const {GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GITHUB_SHA: sha, GH_TOKEN: token} = env;
  if (env.GITHUB_REF !== 'refs/heads/main' || !/^[\w.-]+\/[\w.-]+$/.test(repo || '')
      || !/^\d+$/.test(runId || '') || !/^[a-f0-9]{40}$/.test(sha || '') || !token) {
    throw Error('Daily slot claims require the main branch and GitHub Actions credentials');
  }

  function api(path, body) {
    return request(`https://api.github.com/repos/${repo}${path}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28'},
      ...(body && {body: JSON.stringify(body)}),
    });
  }

  const current = await api(`/actions/runs/${runId}`);
  if (!current.ok) throw Error(`Could not read current Daily run (GitHub HTTP ${current.status})`);
  const run = await current.json();
  if (String(run.id) !== runId || run.event !== event || run.head_branch !== 'main') {
    throw Error('Daily run identity could not be verified');
  }
  // A store day spans both timer slots and manual retries, including failed publications.
  const key = shopDay || slotForEvent(event, schedule, input, run.created_at).key;
  const tag = `tags/daily-slots/${key}`;
  const ref = `refs/${tag}`;

  // Create is atomic. Keep the claim even if the run fails after beginning acquisition.
  const created = await api('/git/refs', {ref, sha});
  if (created.status === 201) {
    const value = await created.json();
    if (value.ref === ref && value.object?.sha === sha) return {acquire: true, key};
    throw Error(`Could not verify newly created Daily slot claim ${key}`);
  }
  if (created.status === 409 || created.status === 422) {
    const existing = await api(`/git/ref/${tag}`);
    if (existing.ok && (await existing.json()).ref === ref) return {acquire: false, key};
  }
  throw Error(`Could not establish Daily slot claim ${key} (GitHub HTTP ${created.status})`);
}

if (require.main === module) {
  claimDailySlot(process.env).then(({acquire, key}) => {
    console.log(acquire ? `Daily acquisition authorized for ${key}` : `Daily slot ${key} already claimed. Skipping acquisition.`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `acquire=${acquire}\nattempt=${process.env.GITHUB_RUN_ATTEMPT}\n`);
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {claimDailySlot};
