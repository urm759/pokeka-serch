const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const {verify} = require('./check_pages_release');
const {listPublishedRuns} = require('./pages_release_runs');
const root = path.resolve(__dirname, '..');
const read = file => Buffer.from(fs.readFileSync(path.join(root, file.split('?')[0]), 'utf8').replace(/\r\n/g,'\n'));
const checks = Object.fromEntries(['periodMeans','rawReference','listings','priceGap','buybackHolds','transitionLog'].map(k => [k,{mismatches:0,compared:2}]));
const good = () => ({checks, status:'ok'});
async function main() {
  const result = await verify(root,read,good);
  assert(result.protectedScripts > 0 && result.scripts >= result.protectedScripts);
  await assert.rejects(verify(root, f => f.includes('app.js?') ? Buffer.concat([read(f),Buffer.from(' ')]) : read(f),good), /integrity 不一致/);
  await assert.rejects(verify(root, f => f === 'data/ui/manifest.json' ? Buffer.from('{}') : read(f),good), /manifest/);
  await assert.rejects(verify(root,read,() => ({checks:{...checks, transitionLog:{mismatches:1,compared:1}},status:'alert'})), /transitionLog/);
  const repo = 'urm759/pokeka-serch', api = 'https://api.github.com/repos/' + repo;
  const origin = { full_name: repo };
  const common = {head_branch:'main',head_repository:origin,repository:origin,conclusion:'success',
    head_sha:'a'.repeat(40),created_at:'2026-12-10T11:00:00Z',run_attempt:2};
  const legacy = {...common,id:10,event:'dynamic',name:'pages build and deployment'};
  const custom = {...common,id:11,event:'push',path:'.github/workflows/deploy-pages.yml',head_sha:'b'.repeat(40),
    updated_at:'2026-12-10T11:02:00Z'};
  const mock = deployConclusion => async url => {
    if (url.includes('event=dynamic')) return {workflow_runs:[legacy]};
    if (url.includes('/workflows/')) return {workflow_runs:[custom,
      {...custom,id:12,head_repository:{full_name:'different/repo'}},
      {...custom,id:13,path:'.github/workflows/unrelated.yml'}]};
    assert(url.endsWith('/11/attempts/2/jobs'), url);
    return {jobs:[{name:'Deploy Pages',conclusion:'success',steps:[{name:'Publish Pages artifact',conclusion:deployConclusion}]}]};
  };
  const args = {api,repo};
  assert.equal((await listPublishedRuns({...args,getJson:mock('skipped')}))[0].id,legacy.id);
  assert.equal((await listPublishedRuns({...args,getJson:mock('success')}))[0].id,custom.id);
  assert.equal((await listPublishedRuns({...args,getJson:async url => {
    if (url.includes('/workflows/')) throw Error('GitHub API HTTP 404');
    return mock('success')(url);
  }}))[0].id,legacy.id);
  const quick = (commit, cards = 5000, lines = 20) => Buffer.from(JSON.stringify({version:1,commit,cards:Array(cards).fill(['a','b']),lines:Object.fromEntries(Array.from({length:lines},(_,i)=>[i,[]])),none:[]}));
  const released = (commit, list = quick(commit)) => file => file === 'pages-release.json' ? Buffer.from(JSON.stringify({commit}))
    : file === 'data/quick-lookup.json' ? list || read('data/missing.json') : read(file);
  assert((await verify(root,released(custom.head_sha),good,custom.head_sha)).protectedScripts);
  await assert.rejects(verify(root,released(legacy.head_sha),good,custom.head_sha), /コミット/);
  for (const list of [null, Buffer.from('{}'), quick(legacy.head_sha), quick(custom.head_sha,1), quick(custom.head_sha,5000,0)]) await assert.rejects(verify(root,released(custom.head_sha,list),good,custom.head_sha), /先出しの一覧/);
  console.log('PASS published release, changed script bytes, manifest mismatch and offline invariant failure');
}
main().catch(error => { console.error(error); process.exitCode=1; });
