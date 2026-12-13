const customPath = '.github/workflows/deploy-pages.yml';
const shaPattern = /^[a-f0-9]{40}$/;
const legacyName = 'pages build and deployment';

function kindOfRun(run, repo) {
  if (run.head_branch !== 'main' || run.head_repository?.full_name !== repo
      || run.repository?.full_name !== repo || !shaPattern.test(run.head_sha || '')) return null;
  if (run.event === 'dynamic' && run.name === legacyName) return 'legacy';
  if (run.path?.split('@')[0] === customPath
      && ['push', 'workflow_dispatch', 'workflow_run', 'repository_dispatch'].includes(run.event)) return 'workflow';
  return null;
}

const missing = error => error.status === 404 || /\bHTTP 404\b/.test(error.message);

async function listPublishedRuns({ getJson, api, repo, limit = 1, since = -Infinity, until = Infinity, oldestFirst = false }) {
  const query = 'branch=main&status=success&per_page=50';
  const [legacy, custom] = await Promise.all([
    getJson(api + '/actions/runs?event=dynamic&' + query),
    getJson(api + '/actions/workflows/deploy-pages.yml/runs?' + query).catch(error => {
      // The workflow may not exist yet when the deployment source is a branch.
      if (!missing(error)) throw error;
      return {};
    })
  ]);
  const runs = [...(legacy.workflow_runs || []), ...(custom.workflow_runs || [])]
    .map(run => ({ ...run, pagesKind: kindOfRun(run, repo) }))
    .filter(run => run.pagesKind && run.conclusion === 'success'
      && Date.parse(run.created_at) >= since && Date.parse(run.created_at) <= until)
    .sort((a, b) => oldestFirst ? Date.parse(a.created_at) - Date.parse(b.created_at)
      : Date.parse(b.updated_at || b.created_at) - Date.parse(a.updated_at || a.created_at));
  const published = [];
  for (const run of runs) {
    if (run.pagesKind === 'workflow') {
      // A pre-cutover or superseded run may be green with no deployment.
      const jobs = await getJson(api + '/actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs');
      if (!(jobs.jobs || []).some(job => job.name === 'Deploy Pages' && job.conclusion === 'success'
          && job.steps?.some(step => step.name === 'Publish Pages artifact' && step.conclusion === 'success'))) continue;
    }
    published.push(run);
    if (published.length === limit) break;
  }
  return published;
}

async function latest() {
  const repo = process.env.GITHUB_REPOSITORY || 'urm759/pokeka-serch';
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GH_TOKEN) headers.Authorization = 'Bearer ' + process.env.GH_TOKEN;
  const getJson = async url => {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error('GitHub API HTTP ' + response.status);
    return response.json();
  };
  const [release] = await listPublishedRuns({ getJson, api: 'https://api.github.com/repos/' + repo, repo });
  if (!release) throw Error('成功した Pages 公開が見つかりません');
  console.log(release.head_sha + ' ' + release.pagesKind);
}

if (require.main === module) latest().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { kindOfRun, listPublishedRuns, missing };
