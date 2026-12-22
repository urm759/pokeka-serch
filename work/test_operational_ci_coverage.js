const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{inventory,WORKFLOWS}=require('./operational_test_inventory'),{jobProperty}=require('./workflow_structure');
const root=path.join(__dirname,'..'),plan=inventory(root),tests=new Set(plan.tests);
assert.equal(Object.keys(plan.workflows).length,4);
for(const file of WORKFLOWS){assert(plan.workflows[file].length>0,'operational tests missing for '+file);for(const test of plan.workflows[file])assert(tests.has(test),file+' CI omission: '+test);}
for(const test of plan.required)assert(tests.has(test),'mandatory publication test omitted: '+test);
assert(plan.workflows['watch-data-health.yml'].includes('work/test_watch_catchup_trigger.js'));assert(tests.has('work/test_watch_catchup_trigger.js'));
assert(plan.workflows['watch-data-health.yml'].includes('work/test_post_publication_recovery.js'));assert(tests.has('work/test_post_publication_recovery.js'),'publication failure/cancellation matrix is part of the operational union');
const text=fs.readFileSync(path.join(root,'.github/workflows/operational-path-checks.yml'),'utf8');
for(const filter of ["'.github/workflows/**'","'work/**/*.js'","'*.js'","'data/psa-japan-services.json'"])
  assert(text.includes(filter),'runtime/code and PSA plan changes must trigger operational CI');
assert(tests.has('work/test_psa_plan_sources.js'),'PSA plan guard must run in the operational suite');
assert.equal(jobProperty(text,'operational-regressions','if'),null,'prepublication suite must not silently skip a PR');
assert(text.includes('run: node work/run_operational_regressions.js'));assert(!text.includes('continue-on-error'));
// Every test runs on a pull request: in the operational union, by name in a pull request check, or in the remaining job.
const {run,remaining,NEEDS_HISTORY}=require('./run_weekly_suite'),rest=remaining(root);
const checks=fs.readdirSync(path.join(root,'.github/workflows')).map(f=>fs.readFileSync(path.join(root,'.github/workflows',f),'utf8')).filter(t=>/^  pull_request:/m.test(t)).join('\n');
for(const f of fs.readdirSync(__dirname).filter(f=>/^test_.*\.js$/.test(f)))
  assert(tests.has('work/'+f)||rest.includes(f)||NEEDS_HISTORY.includes(f)||checks.includes('node work/'+f),'no pull request check runs '+f);
assert(rest.includes('test_daily_digest.js'),'the digest wording test was only in the weekly run until 12-23');
assert(text.includes('run: node work/run_weekly_suite.js --remaining'));assert.equal(jobProperty(text,'remaining-regressions','if'),null);
const ran=[];const fake=run({only:['test_daily_digest.js'],env:{},log:()=>{},spawn:(x,[file])=>{ran.push(path.basename(file));return {status:1};}});
assert.deepEqual(ran,['test_daily_digest.js']);assert.equal(fake.failed.length,1,'a failing remaining test fails the job');
console.log('PASS dynamic prepublication union of all Watch/Priority/Daily/Safe tests and mandatory checks; workflow/code triggers and no failure suppression');
