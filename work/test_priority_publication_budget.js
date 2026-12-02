const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {capture} = require('./capture_unpublished_data');
const {priorityCheckpointJob, selectRecoveryArtifacts} = require('./recover_failed_price_run');
const {runBlocks} = require('./workflow_structure');

const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/priority-price-refresh.yml'), 'utf8');
const steps = workflow.split(/\r?\n      - /).slice(1);
const at = text => steps.findIndex(step => step.includes(text));
const verify = 'Verify safety and incremental acquisition';
const preserve = 'Preserve validated Priority inputs before publication';
const retain = 'Retain validated Priority checkpoint independently of publication';
const publish = 'Publish validated data with conflict protection';
const acquire = 'Refresh due purchase prices without new-set exploration or LLM';
assert(at('Start Priority publication clock') < at('actions/checkout@'));
assert.match(steps[at('Start Priority publication clock')], /30 \* 60/);
assert.match(workflow, /timeout-minutes: 33/, 'the job limit keeps about three minutes after the publication deadline');

// Source acquisition leaves the publication reserve before the deadline (12-01 run 46540487649 timed out in git).
{
  const {sourceTimeBudget, PUBLICATION_RESERVE_MS} = require('./run_priority_price_refresh');
  const deadline = 2_000_000, end = deadline * 1000 - PUBLICATION_RESERVE_MS;
  assert.equal(PUBLICATION_RESERVE_MS, 18 * 60000);
  const none = sourceTimeBudget('work/daily_fast_update.js', {DAILY_RUNTIME_LIMIT_MS: '300000'}, end - 3_600_000, undefined);
  assert.deepEqual([none.deferred, none.env.DAILY_RUNTIME_LIMIT_MS, none.timeout], [false, '300000', 600000]);
  const ample = sourceTimeBudget('work/daily_fast_update.js', {DAILY_RUNTIME_LIMIT_MS: '300000'}, end - 3_600_000, deadline);
  assert.deepEqual([ample.deferred, ample.env.DAILY_RUNTIME_LIMIT_MS, ample.timeout], [false, '300000', 600000]);
  const tight = sourceTimeBudget('work/run_tracked_update.js', {TRACKED_TIMEOUT_MS: '300000'}, end - 120000, deadline);
  assert.deepEqual([tight.deferred, tight.env.TRACKED_TIMEOUT_MS, tight.timeout], [false, '120000', 150000]);
  const camp = sourceTimeBudget('work/run_tracked_update.js', {TORECACAMP_RUNTIME_LIMIT_MS: '90000'}, end - 80000, deadline);
  assert.deepEqual([camp.env.TORECACAMP_RUNTIME_LIMIT_MS, camp.env.TRACKED_TIMEOUT_MS], ['80000', '80000']);
  const shops = sourceTimeBudget('work/refresh_candidate_shops.js', {CANDIDATE_SHOP_MODE: 'deadline'}, end - 90000, deadline);
  assert.deepEqual([shops.env.CANDIDATE_SHOP_TIME_MS, shops.env.CANDIDATE_SHOP_MODE], ['90000', 'deadline']);
  assert.equal(sourceTimeBudget('work/refresh_candidate_shops.js', {}, end - 59999, deadline).deferred, true);
  assert.equal(sourceTimeBudget('work/refresh_candidate_shops.js', {}, end + 1, deadline).deferred, true);
}
assert(at(verify) < at(preserve) && at(preserve) < at(retain) && at(retain) < at(publish));
for (const name of [preserve, retain, publish]) {
  assert.match(steps[at(name)], /if: steps\.refresh\.outputs\.refresh_status == 'processed'/);
}
assert.match(steps[at(retain)], /path: work\/priority-prepublication\//);
assert.match(steps[at(retain)], /if-no-files-found: error/);
const publicationScript = runBlocks(workflow).find(block=>block.includes('PRIORITY_PUBLICATION_DEADLINE:?')).replace(/^ {10}/gm,'');
assert.match(publicationScript,/timeout --verbose --kill-after=5s/);

const job = {name:'refresh', status:'completed', steps:[acquire, verify, retain, publish].map(name=>({name,conclusion:'success'}))};
assert(priorityCheckpointJob([job]).published, 'a later warning does not make a published snapshot eligible for recovery');
job.steps.at(-1).conclusion = 'cancelled';
assert.equal(priorityCheckpointJob([job]).published, false);
assert.throws(()=>priorityCheckpointJob([job, job]), /Exact completed/);
assert.throws(()=>priorityCheckpointJob([{...job,steps:job.steps.slice(1)}]), /acquisition, validation and checkpoint upload/);
const compact = {name:'priority-prepublication-42-2'}, legacy = {name:'priority-price-recovery-42-2'};
const run = {id:42,run_attempt:2};
assert.deepEqual(selectRecoveryArtifacts([legacy, compact],run), [compact]);
assert.deepEqual(selectRecoveryArtifacts([legacy,{...compact,expired:true}],run), [legacy]);
assert.deepEqual(selectRecoveryArtifacts([compact],{...run,run_attempt:1}), []);

const root = fs.mkdtempSync(path.join(os.tmpdir(),'pokeka-priority-publication-'));
function write(file, text, mode) {
  const target = path.join(root,file);
  fs.mkdirSync(path.dirname(target), {recursive:true});
  fs.writeFileSync(target,text,{mode});
}
function git(...args) {
  const result = spawnSync('git',args,{cwd:root,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr || result.error?.message);
}
try {
  git('init');
  write('data/pokemon-cards.json','[{"id":"one","price":10}]');
  write('work/source-update-history.json','[]');
  git('add','.');
  git('-c','user.name=Fixture','-c','user.email=test@example.test','commit','-m','Initial sources');
  write('work/priority-price-checkpoint.json','{"lastAttemptAt":"2026-11-30T02:45:00Z"}');
  git('add','work/priority-price-checkpoint.json');
  write('work/psa10-trade-observations.json','{"observations":[]}');
  write('data/ui/manifest.json','{"derived":true}');
  write('.private/response.json','{"authorization":"private"}');
  const saved = capture({cwd:root,source:'priority-prepublication'});
  const manifest = JSON.parse(fs.readFileSync(path.join(saved.directory,'recovery-manifest.json')));
  assert.deepEqual(manifest.files.map(row=>row.file).sort(),[
    'data/pokemon-cards.json','work/priority-price-checkpoint.json','work/psa10-trade-observations.json'
  ]);
  assert(saved.verified && saved.directory.startsWith(path.join(root,'work','priority-prepublication')));
  assert(!fs.existsSync(path.join(root,'work','unpublished-recovery')));
  write('work/source-update-history.json','{"apiKey":"restricted"}');
  assert.throws(()=>capture({cwd:root,source:'priority-prepublication'}),/Unsafe Priority recovery input: work\/source-update-history.json/);
  assert.equal(fs.readFileSync(path.join(saved.directory,'data','pokemon-cards.json'),'utf8'),'[{"id":"one","price":10}]');

  // GitHub runs this workflow with Bash and GNU timeout on Ubuntu.
  if (process.platform === 'linux' || process.env.PRIORITY_TEST_BASH) {
    write('bin/node',`#!/usr/bin/env bash
echo "fixture: $*"
if [[ $1 == work/build_ui_data.js ]]; then
  if [[ $MODE == failure ]]; then exit 7; fi
  if [[ $MODE == slow ]]; then
    ( sleep 3; touch escaped-child ) &
    wait
  fi
fi
`,0o755);
    write('bin/git','#!/usr/bin/env bash\necho "fixture: git $*"\n',0o755);
    function simulate(mode, seconds) {
      const result = spawnSync(process.env.PRIORITY_TEST_BASH || 'bash',['-e','-s'],{input:publicationScript,cwd:root,encoding:'utf8',timeout:12000,env:{...process.env,
        PATH:path.join(root,'bin')+path.delimiter+process.env.PATH, MODE:mode,
        PRIORITY_PUBLICATION_DEADLINE:String(Math.floor(Date.now()/1000)+seconds)}});
      assert.ifError(result.error);
      return result;
    }
    const expired = simulate('success',-1);
    assert.equal(expired.status,124,expired.stderr);
    assert.doesNotMatch(expired.stdout,/fixture:/);
    // 60s, not 15s: a loaded CI runner once failed this fixture run (12-01 run 46547797402 attempt 1).
    const success = simulate('success',60);
    assert.equal(success.status,0,success.stdout+success.stderr);
    const spans = success.stdout.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
    assert.deepEqual(spans.filter(row=>row.phase==='started').map(row=>row.publicationStage),[
      'priority-publication','scheduled-cycle-evidence','build-ui-data','test-ui-data','git-config-name','git-config-email','git-stage-data','publish-checkpoint'
    ]);
    const unfinished = spans.filter(row=>row.phase==='finished' && !(row.exitCode===0 && row.durationMs>=0));
    assert.deepEqual(unfinished,[],'every stage finishes with exit 0 and a non-negative duration: '+success.stdout+success.stderr);
    const failed = simulate('failure',60);
    assert.equal(failed.status,7,failed.stderr);
    assert.doesNotMatch(failed.stdout,/fixture: git/);
    const timedOut = simulate('slow',1);
    assert.equal(timedOut.status,124,timedOut.stderr);
    assert.match(timedOut.stdout,/"publicationStage":"build-ui-data","phase":"started"/);
    assert.match(timedOut.stdout,/"publicationStage":"priority-publication","phase":"finished".*"exitCode":124/);
    assert.doesNotMatch(timedOut.stdout,/fixture: git/);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,3100);
    assert(!fs.existsSync(path.join(root,'escaped-child')),'timeout must terminate the in-flight descendant too');
    assert(fs.existsSync(path.join(saved.directory,'recovery-manifest.json')));
  }
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
console.log('PASS Priority checkpoint isolation, recovery selection and job deadline safeguards');
