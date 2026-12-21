const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),assert=require('node:assert/strict');
const worker=require('./run_gemrate_worker'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'gemrate-worker-')),root=path.join(temp,'repo'),store=path.join(temp,'private-research','gemrate'),remote=path.join(temp,'remote.git');
fs.mkdirSync(root);fs.mkdirSync(store,{recursive:true});
const git=(a,cwd=root)=>cp.execFileSync('git',a,{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const write=(f,s)=>{const p=path.join(root,f);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);};
try{
 git(['init','--bare',remote],temp);git(['init','-b','main']);git(['config','user.name','fixture']);git(['config','user.email','fixture@example.invalid']);git(['remote','add','origin',remote]);
 // The receiver validates the exact export binding through this nested dependency.
 // A root-only *.js sparse checkout used to omit it despite full-checkout tests passing.
 write('work/gemrate-collector-extension/core.js',fs.readFileSync(path.join(__dirname,'gemrate-collector-extension/core.js'),'utf8'));
 write('work/run_gemrate_reference_pipeline.js',"const fs=require('fs'),p=require('path'),core=require('./gemrate-collector-extension/core');if(typeof core.bindingMatches!=='function')throw Error('export binding validator missing');if(!process.env.GEMRATE_PRIVATE_STORE)throw Error('private store missing');if(process.env.GEMRATE_FIXTURE_FAILURE==='yes')throw Error('fixture import failure');fs.writeFileSync(p.join(process.env.GEMRATE_PRIVATE_STORE,'fixture-worker-called.json'),JSON.stringify({cwd:process.cwd()}));fs.writeFileSync('data/gemrate-reference-summary.json','worker projection');console.log('fixture isolated pipeline called');");
 for(const name of ['run_gemrate_worker','acquisition_retry','gemrate_reference_checkpoint','gemrate_collection_expansion','gemrate_private_store','gemrate_csv_import','run_pc_freshness_bridge','pc_domestic_freshness_policy']){
  write('work/'+name+'.js',fs.readFileSync(path.join(__dirname,name+'.js'),'utf8'));
 }
 write('work/pc_priority_watchdog.js',`exports.run=async()=>{
  require('node:child_process').spawnSync=()=>{throw Error('unexpected domestic Git or subprocess call');};
  globalThis.fetch=()=>{throw Error('unexpected acquisition');};
  const outcome=process.env.GEMRATE_FIXTURE_WATCH;
  if(outcome==='throw')throw Error('fixture unexpected watchdog exception');
  if(outcome==='fail')return {status:'watchdog-failed',reason:'fixture watchdog failure'};
  return {status:'not-dispatched'};
 };`);
 write('data/gemrate-reference-summary.json','original main');write('private-development.txt','initial');
 write('work/yuyutei_catalog.json','[{"fixture":"complete domestic data"}]');
 git(['add','.']);git(['commit','-m','fixture']);git(['push','-u','origin','main']);
 write('private-development.txt','staged personal work');git(['add','private-development.txt']);
 const before=git(['status','--porcelain']),head=git(['rev-parse','HEAD']);
 const result=worker.run(root,store);assert(result.isolatedMain);assert.equal(git(['status','--porcelain']),before);assert.equal(git(['rev-parse','HEAD']),head);
 assert.equal(fs.readFileSync(path.join(store,'worker/work/gemrate-collector-extension/core.js'),'utf8'),fs.readFileSync(path.join(root,'work/gemrate-collector-extension/core.js'),'utf8'),'released nested binding validator is present in the actual sparse worker');
 assert(fs.readFileSync(path.join(store,'worker/data/gemrate-reference-summary.json'),'utf8').includes('worker projection'));
 worker.run(root,store);assert.equal(git(['status','--porcelain']),before,'repeat worker must not touch parent staging');assert(fs.readdirSync(path.join(store,'worker-projections')).length);
 assert.equal(JSON.parse(fs.readFileSync(path.join(store,'fixture-worker-called.json'))).cwd,path.join(store,'worker'));
 const domestic=path.join(store,'domestic-worker');git(['worktree','add','--detach',domestic,'origin/main'],path.join(store,'worker'));
 git(['sparse-checkout','disable'],domestic);
 assert(fs.existsSync(path.join(domestic,'work/yuyutei_catalog.json')),'domestic lane must materialize JSON omitted by inherited GemRate sparse patterns');
 assert.equal(fs.readFileSync(path.join(root,'private-development.txt'),'utf8'),'staged personal work');
 assert(!fs.existsSync(path.join(store,'worker/work/yuyutei_catalog.json')),'GemRate worktree stays sparse');

 const ownerFile=path.join(store,'pc-domestic-owner.json'),bundle=path.join(domestic,'work/publish-recovery.bundle');
 const owner=JSON.stringify({base:head});fs.writeFileSync(ownerFile,owner);fs.writeFileSync(bundle,'saved bundle fixture');
 fs.writeFileSync(path.join(domestic,'work/yuyutei_catalog.json'),'[{"fixture":"unpublished domestic data"}]');
 git(['commit','-am','unpublished domestic checkpoint'],domestic);
 const pending=git(['rev-parse','HEAD'],domestic),domesticStatus=git(['status','--porcelain'],domestic);
 const policy=require('./pc_domestic_freshness_policy'),history=path.join(store,'pc-freshness-history.jsonl');
 for(const [gemrateFailure,watch,exitCode,cloudStatus,stderr] of [
  ['no','ok',0,'not-dispatched',null],
  ['yes','ok',1,'not-dispatched','Received-reference pipeline failed'],
  ['no','fail',1,'watchdog-failed','fixture watchdog failure'],
  ['no','throw',1,'failed','fixture unexpected watchdog exception'],
 ]){
  const cli=cp.spawnSync(process.execPath,['work/run_gemrate_worker.js'],{cwd:root,encoding:'utf8',env:{...process.env,GEMRATE_FIXTURE_FAILURE:gemrateFailure,GEMRATE_FIXTURE_WATCH:watch}});
  assert.ifError(cli.error);assert.equal(cli.status,exitCode,cli.stderr);
  if(stderr)assert(cli.stderr.includes(stderr),cli.stderr);
  const record=JSON.parse(fs.readFileSync(path.join(store,'last-pc-freshness-run.json'),'utf8'));
  for(const key of Object.keys(policy))assert.equal(record[key],policy[key]);
  assert.equal(record.status,'paused-by-policy');assert.equal(record.sourceAcquisitions,0);assert.equal(record.cloud.status,cloudStatus);
  assert.deepEqual(record.stages.map(({name,status})=>[name,status]),[
   ['cloud-run-creation-watch',watch==='ok'?'success':'failed'],['domestic-freshness-policy','success'],
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(history,'utf8').trimEnd().split('\n').at(-1)),record);
 }
 assert.equal(fs.readFileSync(history,'utf8').trimEnd().split('\n').length,4);
 assert.equal(git(['rev-parse','HEAD'],domestic),pending);
 assert.equal(git(['status','--porcelain'],domestic),domesticStatus);
 assert.equal(fs.readFileSync(ownerFile,'utf8'),owner);
 assert.equal(fs.readFileSync(bundle,'utf8'),'saved bundle fixture');
 assert.equal(git(['status','--porcelain']),before);
 git(['worktree','remove','--force',domestic]);
 console.log('PASS private sparse-main receiver and policy deployment, checkpoint preservation, and independent GemRate/Watch failure exit codes');
}finally{
 const candidate=path.join(store,'worker');if(fs.existsSync(path.join(candidate,'.git')))git(['worktree','remove','--force',candidate]);
 assert(path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(temp).startsWith('gemrate-worker-'));fs.rmSync(temp,{recursive:true,force:true});
}
