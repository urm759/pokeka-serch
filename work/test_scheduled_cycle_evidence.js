const assert=require('node:assert/strict');
const {verify,hash}=require('./scheduled_cycle_evidence');
const run={id:1,event:'schedule',conclusion:'success',created_at:'2026-10-07T00:00:00Z'};
const jobs={jobs:[{steps:['Continue bounded source checkpoints','Check publication safety','Commit safe progress'].map(name=>({name,conclusion:'success'}))}]};
const receipt={runId:'1',hashes:{'data/example.json':hash('{"n":1}')},outcomes:{newAnalyzable:0}};
const pages={id:2,conclusion:'success',created_at:'2026-10-07T00:02:00Z'};
assert(verify(run,jobs,receipt,{'data/example.json':'{"n":1}'},pages).confirmed);
assert(!verify({...run,event:'workflow_dispatch'},jobs,receipt,{'data/example.json':'{"n":1}'},pages).confirmed);
assert(!verify(run,jobs,receipt,{'data/example.json':'{"n":2}'},pages).confirmed);
assert(!verify(run,jobs,{...receipt,runId:'2'}, {},pages).confirmed);
assert(!verify(run,jobs,receipt,{'data/example.json':'{"n":1}'},{...pages,created_at:'2026-10-06'}).confirmed);
assert(!verify(run,{jobs:[]},receipt,{'data/example.json':'{"n":1}'},pages).confirmed);
assert.equal(verify(run,jobs,receipt,{'data/example.json':'{"n":1}'},pages).outcomes.newAnalyzable,0);
const partialReceipt={...receipt,sourceIsolation:{runId:'1',status:'partial-with-failure'}};
const partialJobs={jobs:[{steps:[...jobs.jobs[0].steps,{name:'Report independent acquisition failures without hiding them',conclusion:'failure'}]}]};
assert(verify({...run,conclusion:'failure'},partialJobs,partialReceipt,{'data/example.json':'{"n":1}'},pages).confirmed);
assert(!verify({...run,conclusion:'failure'},{jobs:[{steps:[...partialJobs.jobs[0].steps,{name:'Run fast regression tests',conclusion:'failure'}]}]},partialReceipt,{'data/example.json':'{"n":1}'},pages).confirmed);
assert(verify({...run,event:'workflow_run'},jobs,{...receipt,pipeline:'catchup'},{'data/example.json':'{"n":1}'},pages).confirmed);
for(const event of ['schedule','workflow_run']){
  const checked=verify({...run,event,run_attempt:2},jobs,{...receipt,pipeline:'catchup'},{'data/example.json':'{"n":1}'},pages);
  assert(checked.publicationConfirmed);assert(!checked.confirmed);assert(checked.rerun);assert.equal(checked.runAttempt,2);
  assert(verify({...run,event,run_attempt:1},jobs,{...receipt,pipeline:'catchup'},{'data/example.json':'{"n":1}'},pages).confirmed);
}
console.log('PASS: scheduled stages, exact public hashes, receipt identity and Pages chronology');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pokeka-cycle-test-'));
fs.mkdirSync(path.join(temp,'data'));fs.mkdirSync(path.join(temp,'work'));
const put=(file,value)=>fs.writeFileSync(path.join(temp,file),JSON.stringify(value));
put('data/pokemon-cards.json',[{id:'fixture'}]);
put('data/card-catalog-completion.json',{cards:{fixture:{s:'データ不足',i:{}}}});
put('data/completion-outcomes.json',{counts:{analyzable:0},previousObservation:{newlyAnalyzable:999}});
put('data/acquisition-progress-audit.json',{sources:{fixture:{newLinked:2,usableNet:1}}});
put('data/priority-price-monitor.json',{fixedCohortFreshness:{sources:{shop:{latest:{cohort:192,fresh6h:114}}}}});
put('work/priority-search-profiles.json',{profiles:[]});
for(const file of ['app.js','decision-model.js','purchase-ratio-model.js','price-integrity.js','current-market-model.js','exploration-metrics.js',
  'work/profile_discovery_gates.js','work/candidate_entry.js','work/build_buyback_observation_summary.js','work/build_psa10_period_statistics.js','work/reconcile_shop_observations.js']){
  fs.copyFileSync(path.join(__dirname,'..',file),path.join(temp,file));
}
const {execFileSync}=require('node:child_process');
const git=(...args)=>execFileSync('git',args,{cwd:temp,encoding:'utf8'}).trim();
const saved=process.env.GITHUB_RUN_ID, savedAttempt=process.env.GITHUB_RUN_ATTEMPT;
process.env.GITHUB_RUN_ID='test-only';
process.env.GITHUB_RUN_ATTEMPT='1';
try{
  git('init','-q');
  fs.copyFileSync(path.join(__dirname,'../.gitignore'),path.join(temp,'.gitignore'));
  const cycle=require('./scheduled_cycle_evidence');cycle.baseline('safe',temp);
  put('data/card-catalog-completion.json',{cards:{fixture:{s:'分析可能',i:{psaOfficial:'取得済み'}}}});
  // Rebuilding a summary can erase its previousObservation; the run baseline must survive it.
  put('data/completion-outcomes.json',{counts:{analyzable:1},previousObservation:{newlyAnalyzable:0}});
  put('data/priority-price-monitor.json',{fixedCohortFreshness:{sources:{shop:{latest:{cohort:192,fresh6h:124}}}}});
  // A different workflow step reads the files in a fresh process, as does a
  // publication retry after a merge. Both must use the original baseline.
  execFileSync(process.execPath,['-e','require(process.argv[1]).record("safe",process.cwd())',require.resolve('./scheduled_cycle_evidence')],{cwd:temp});
  cycle.record('safe',temp);
  const read=file=>JSON.parse(fs.readFileSync(path.join(temp,file)));
  const result=read('data/scheduled-cycle-receipts.json');
  assert.equal(result.pipelines.safe.outcomes.runDelta.newlyAnalyzable,1);
  assert.equal(result.pipelines.safe.outcomes.runDelta.filledCards,1);
  assert.equal(result.pipelines.safe.outcomes.fixedCohortFreshness.before.sources.shop.latest.fresh6h,114);
  assert.equal(result.pipelines.safe.outcomes.fixedCohortFreshness.after.sources.shop.latest.fresh6h,124);
  assert(result.pipelines.safe.hashes['data/priority-price-monitor.json']);
  assert.equal(result.pipelines.safe.outcomes.counts.analyzable,1);
  assert.equal(result.pipelines.safe.outcomes.sources.fixture.newLinked,2);
  assert(result.pipelines.safe.hashes['data/pokemon-cards.json']);
  assert.equal(read('data/search-profile-cycle-progress.json').cycles.length,1);
  assert.equal(read('data/search-profile-cycle-progress.json').cycles[0].savedDataDelta.newlyAnalyzable,1);
  git('add','work');
  const staged=git('diff','--cached','--name-only').split('\n');
  assert(staged.includes('work/priority-search-profiles.json'));
  assert(!staged.some(file=>file.includes('baseline')));
  process.env.GITHUB_RUN_ATTEMPT='2';
  cycle.record('safe',temp);
  assert.equal(read('data/scheduled-cycle-receipts.json').pipelines.safe.outcomes.runDelta,null);
  assert.equal(read('data/scheduled-cycle-receipts.json').pipelines.safe.outcomes.fixedCohortFreshness.before,null);
  assert.equal(read('data/search-profile-cycle-progress.json').cycles.length,1);
  process.env.GITHUB_RUN_ATTEMPT='1';
  process.env.GITHUB_RUN_ID='other-run';
  cycle.record('safe',temp);
  assert.equal(read('data/scheduled-cycle-receipts.json').pipelines.safe.outcomes.runDelta,null);
  assert.equal(read('data/search-profile-cycle-progress.json').cycles.length,1);
  cycle.record('catchup',temp);
  assert.equal(read('data/scheduled-cycle-receipts.json').pipelines.catchup,undefined);
}finally{
  if(saved===undefined)delete process.env.GITHUB_RUN_ID;else process.env.GITHUB_RUN_ID=saved;
  if(savedAttempt===undefined)delete process.env.GITHUB_RUN_ATTEMPT;else process.env.GITHUB_RUN_ATTEMPT=savedAttempt;
}
console.log('PASS: repeated summary generation cannot erase per-run completion gains');
