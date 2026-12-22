const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { mock } = require("node:test");
const childProcess = require("node:child_process");
const { spawnSync } = require("node:child_process");
const { publish } = require("./publish_data_checkpoint");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pokeka-publish-test-"));
const remote = path.join(root, "remote.git");
const repo = path.join(root, "publisher");
const other = path.join(root, "other");
function git(args, cwd = root) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}
function config(cwd) {
  git(["config", "user.name", "Checkpoint Test"], cwd);
  git(["config", "user.email", "checkpoint@example.test"], cwd);
}
git(["init", "--bare", "--initial-branch=main", remote]);
git(["clone", remote, repo]); config(repo);
fs.mkdirSync(path.join(repo, "data")); fs.mkdirSync(path.join(repo, "work"));
fs.writeFileSync(path.join(repo, "data", "base.json"), '{"value":1}');
git(["add", "data"], repo); git(["commit", "-m", "Initial"], repo); git(["push", "origin", "main"], repo);
git(["clone", remote, other]); config(other);
fs.writeFileSync(path.join(other, "README.md"), "User change must survive.\n");
git(["add", "README.md"], other); git(["commit", "-m", "Remote user change"], other); git(["push", "origin", "main"], other);
fs.writeFileSync(path.join(repo, "data", "base.json"), '{"value":2}'); git(["add", "data"], repo);
assert.equal(publish({ cwd: repo, message: "New source checkpoint" }).status, "published");
assert.equal(fs.readFileSync(path.join(repo, "README.md"), "utf8").replace(/\r\n/g, "\n"), "User change must survive.\n");
assert.equal(git(["show", "main:data/base.json"], remote), '{"value":2}');
assert.equal(publish({ cwd: repo }).status, "unchanged", "no change must not create another commit");
git(["pull", "--ff-only"], other);
fs.writeFileSync(path.join(other, "data", "base.json"), '{"value":3}');
git(["add", "data"], other); git(["commit", "-m", "Conflicting remote source"], other); git(["push", "origin", "main"], other);
fs.writeFileSync(path.join(repo, "data", "base.json"), '{"value":4}'); git(["add", "data"], repo);
assert.throws(() => publish({ cwd: repo }), /checkpoint bundle saved/);
assert.equal(git(["show", "main:data/base.json"], remote), '{"value":3}', "conflict must not overwrite remote data");
assert.equal(JSON.parse(fs.readFileSync(path.join(repo, "work", "publish-recovery.json"))).status, "manual-merge-required");
git(["bundle", "verify", path.join(repo, "work", "publish-recovery.bundle")], repo);
const portable = spawnSync(process.execPath, ["-e", "Object.defineProperty(process,'platform',{value:'linux'});require('./work/update_psa_official_populations.js');console.log('portable import passed')"], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
assert.equal(portable.status, 0, portable.stderr);
console.log("Portable PSA import, recoverable publication, non-overlapping merge and conflicting data isolation passed");

function dailyPublicationFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pokeka-daily-publication-'));
  const origin = path.join(dir, 'remote.git');
  const writer = path.join(dir, 'writer');
  const data = 'data/source.json';
  const readRecovery = cwd => JSON.parse(fs.readFileSync(path.join(cwd,'work/publish-recovery.json'),'utf8'));
  const write = (cwd, file, value) => fs.writeFileSync(path.join(cwd,file),value);
  function checkout(name) {
    const cwd = path.join(dir,name);
    git(['clone','--depth=1',pathToFileURL(origin).href,cwd],dir);
    config(cwd);
    fs.mkdirSync(path.join(cwd,'work'));
    return cwd;
  }
  function advance(file, value) {
    write(writer,file,value);
    git(['add',file],writer);
    git(['commit','-m','Advance remote'],writer);
    git(['push','origin','main'],writer);
  }
  function stage(cwd, value) {
    write(cwd,data,JSON.stringify({value}));
    git(['add',data],cwd);
  }
  try {
    git(['init','--bare','--initial-branch=main',origin],dir);
    git(['clone',origin,writer],dir);
    config(writer);
    fs.mkdirSync(path.join(writer,'data'));
    advance(data,'{"value":1}');

    const direct = checkout('direct');
    stage(direct,2);
    assert.equal(publish({cwd:direct,deferWriteConflict:true}).status,'published');
    assert.deepEqual(readRecovery(direct).attempts.map(({stage,ok})=>[stage,ok]),[['push',true]]);
    assert.equal(publish({cwd:direct,deferWriteConflict:true}).status,'unchanged');
    git(['pull','--ff-only'],writer);

    const retry = checkout('retry');
    stage(retry,3);
    advance('README.md','Keep the concurrent update.');
    assert.equal(publish({cwd:retry,deferWriteConflict:true}).status,'published');
    assert.deepEqual(readRecovery(retry).attempts.map(({stage,ok})=>[stage,ok]),
      [['push',false],['fetch',true],['merge',true],['push',true]]);
    assert.equal(git(['show','main:README.md'],origin),'Keep the concurrent update.');
    assert.equal(git(['show','main:'+data],origin),'{"value":3}');
    git(['pull','--ff-only'],writer);

    const slow = checkout('slow');
    const conflict = checkout('conflict');
    stage(slow,4);
    stage(conflict,4);
    advance(data,'{"value":5}');
    const fetch = mock.method(childProcess,'spawnSync',(command,args,options)=>{
      if (command !== 'git' || args[0] !== 'fetch') return spawnSync(command,args,options);
      assert.deepEqual(args,['fetch','--deepen=1','--no-tags','--no-recurse-submodules','origin',
        '+refs/heads/main:refs/remotes/origin/main']);
      assert.equal(options.timeout,120_000);
      assert.equal(options.killSignal,'SIGKILL');
      return spawnSync(process.execPath,['-e','setTimeout(()=>{}, 10000)'],{...options,timeout:50});
    });
    try {
      const result = publish({cwd:slow,deferWriteConflict:true});
      assert.equal(result.status,'write-conflict-deferred');
      assert.equal(result.reason,'fetch-timeout');
      assert.equal(result.published,false);
    } finally { fetch.mock.restore(); }
    const slowRecovery = readRecovery(slow);
    assert.equal(slowRecovery.status,'write-conflict-deferred');
    assert.equal(slowRecovery.attempts.at(-1).timedOut,true);
    assert.deepEqual(slowRecovery.attempts.map(row=>row.stage),['push','fetch']);
    assert.equal(git(['show',slowRecovery.checkpointCommit+':'+data],slow),'{"value":4}');
    git(['bundle','verify',path.join(slow,slowRecovery.bundle)],slow);

    const publisher = path.join(conflict,'work/publish_data_checkpoint.js');
    const outputs = path.join(conflict,'outputs.txt');
    fs.copyFileSync(path.join(__dirname,'publish_data_checkpoint.js'),publisher);
    fs.copyFileSync(path.join(__dirname,'git_push_options.js'),path.join(conflict,'work/git_push_options.js'));
    fs.copyFileSync(path.join(__dirname,'publication_file_size.js'),path.join(conflict,'work/publication_file_size.js'));
    const cli = spawnSync(process.execPath,[publisher,'--defer-write-conflict','Daily fixture'],{
      cwd:conflict,encoding:'utf8',env:{...process.env,GITHUB_OUTPUT:outputs}
    });
    assert.equal(cli.status,1,cli.stderr || cli.stdout);
    assert.equal(fs.readFileSync(outputs,'utf8'),'status=write-conflict-deferred\n');
    const conflictRecovery = readRecovery(conflict);
    assert.equal(conflictRecovery.reason,'merge-conflict');
    assert.deepEqual(conflictRecovery.blockedFiles,[data]);
    assert.deepEqual(conflictRecovery.attempts.map(row=>row.stage),['push','fetch','merge']);
    assert.equal(git(['show','main:'+data],origin),'{"value":5}');
    git(['bundle','verify',path.join(conflict,conflictRecovery.bundle)],conflict);
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
dailyPublicationFixture();
console.log('PASS Daily normal publish, shallow fetch retry, timeout, merge conflict and retained bundles');

function generatedFixture(failValidation, equalCadenceTime = false) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pokeka-generated-merge-'));
  const origin=path.join(dir,'origin.git'),left=path.join(dir,'left'),right=path.join(dir,'right');
  git(['init','--bare','--initial-branch=main',origin]);git(['clone',origin,left]);config(left);
  fs.mkdirSync(path.join(left,'data/ui'),{recursive:true});fs.mkdirSync(path.join(left,'work'));
  const put=(cwd,file,value)=>fs.writeFileSync(path.join(cwd,file),JSON.stringify(value));
  function generated(cwd,day){
    put(cwd,'data/update-status.json',{completeDate:day});
    put(cwd,'data/performance-history.json',{version:1,records:[{generatedAt:day+'T00:00:00Z',value:day}]});
    put(cwd,'data/runtime-availability-audit.json',{at:day});
    put(cwd,'data/ui/manifest.json',{revision:day});
  }
  generated(left,'2026-10-01');put(left,'data/source.json',{price:12345,observedAt:'2026-10-01'});
  const cadence='data/refresh-cadence-audit.json';
  const snapshot=(day,run)=>({version:2,checkedAt:day+'T00:00:00Z',runStages:[{id:run}]});
  put(left,cadence,snapshot('2026-10-01',1));
  git(['add','data'],left);git(['commit','-m','Initial derived snapshots'],left);git(['push','origin','main'],left);
  git(['clone',origin,right]);config(right);generated(right,'2026-10-02');
  const newer=snapshot('2026-10-04',4);
  put(right,cadence,newer);
  git(['add','data'],right);git(['commit','-m','Remote generated update'],right);git(['push','origin','main'],right);
  generated(left,'2026-10-03');put(left,cadence,snapshot(equalCadenceTime?'2026-10-04':'2026-10-03',3));
  git(['add','data'],left);git(['commit','-m','Local generated update'],left);git(['fetch','origin','main'],left);
  assert.notEqual(spawnSync('git',['merge','--no-edit','origin/main'],{cwd:left,encoding:'utf8'}).status,0);
  const head=git(['rev-parse','HEAD'],left),incoming=git(['rev-parse','MERGE_HEAD'],left);
  const resolve=require('./resolve_generated_merge').resolve;
  const rebuild=()=>{
    if(failValidation)throw Error('Required validation failed');
    const history=JSON.parse(fs.readFileSync(path.join(left,'data/performance-history.json')));
    assert.deepEqual(history.records.map(r=>r.generatedAt),['2026-10-02T00:00:00Z','2026-10-03T00:00:00Z']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(left,'data/update-status.json'))).completeDate,'2026-10-02');
    assert.equal(JSON.parse(fs.readFileSync(path.join(left,'data/source.json'))).price,12345);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(left,cadence))),newer,'retain the newer complete GitHub observation before rebuilding dependent audits');
  };
  if(equalCadenceTime){
    assert.throws(()=>resolve(left,{rebuild:()=>assert.fail('ambiguous observations must stop before regeneration')}),/without distinct timestamps/);
    assert.equal(git(['rev-parse','HEAD'],left),head);
    assert(git(['diff','--name-only','--diff-filter=U'],left).includes(cadence));
  } else if(failValidation){assert.throws(()=>resolve(left,{rebuild}),/Required validation failed/);assert.equal(git(['rev-parse','HEAD'],left),head);}
  else {assert(resolve(left,{rebuild}));assert.equal(git(['diff','--name-only','--diff-filter=U'],left),'');}
  for(const stage of [1,2,3])assert(fs.existsSync(path.join(left,'work/generated-merge-stages',incoming,String(stage),'data/ui/manifest.json')));
  for(const stage of [1,2,3])assert(fs.existsSync(path.join(left,'work/generated-merge-stages',incoming,String(stage),cadence)));
}
generatedFixture(false);generatedFixture(true);generatedFixture(false,true);
console.log('PASS generated-only publication conflicts, all-side archive, history preservation and failed validation publication stop');

// Reproduce an already-running publisher whose modules predate a concurrent
// evidence-policy update. Each post-merge check must use the merged code graph.
function runtimePolicyFixture(invalid=false) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pokeka-publish-runtime-'));
  const origin=path.join(dir,'remote.git'),left=path.join(dir,'left'),right=path.join(dir,'right');
  const write=(cwd,file,text)=>{fs.mkdirSync(path.dirname(path.join(cwd,file)),{recursive:true});fs.writeFileSync(path.join(cwd,file),text);};
  try {
    git(['init','--bare','--initial-branch=main',origin]);git(['clone',origin,left]);config(left);
    write(left,'work/publish_data_checkpoint.js',fs.readFileSync(path.join(__dirname,'publish_data_checkpoint.js')));
    write(left,'work/git_push_options.js',fs.readFileSync(path.join(__dirname,'git_push_options.js')));
    write(left,'work/publication_file_size.js',fs.readFileSync(path.join(__dirname,'publication_file_size.js')));
    write(left,'ui-data-codec.js','// fixture');
    write(left,'work/enforce_overseas_publication.js',"exports.enforce=()=>{};exports.verify=root=>{const v=JSON.parse(require('fs').readFileSync(require('path').join(root,'data/gemrate-reference-summary.json'))).version;if(v!==require('./runtime-policy').required)throw Error('Public policy uses wrong runtime');};");
    write(left,'work/runtime-policy.js','exports.required=1;');
    write(left,'work/gemrate_confirmed_links.js',"exports.validatePublic=(root,data)=>{if(data.version!==require('./runtime-policy').required)throw Error('Reviewed addition evidence incomplete');};");
    write(left,'work/ui_projection_cache.js','exports.current=()=>false;');
    write(left,'work/build_ui_data.js',"exports.build=root=>require('fs').writeFileSync(require('path').join(root,'data/ui/manifest.json'),JSON.stringify({policy:require('./runtime-policy').required}));");
    write(left,'data/ui/manifest.json','{}');write(left,'data/gemrate-reference-summary.json','{"version":1}');
    write(left,'data/overseas-access-policy.json','{}');
    write(left,'work/gemrate-confirmed-reference-registry.json','{}');
    git(['add','.'],left);git(['commit','-m','policy one'],left);git(['push','origin','main'],left);
    const publisher=require(path.join(left,'work/publish_data_checkpoint.js'));
    publisher.preparePublication(left);git(['commit','-am','initial projection'],left);git(['push','origin','main'],left);
    git(['clone',origin,right]);config(right);
    write(right,'work/runtime-policy.js','exports.required=2;');
    write(right,'data/gemrate-reference-summary.json',JSON.stringify({version:invalid?3:2}));
    git(['add','.'],right);git(['commit','-m','new evidence and required policy'],right);git(['push','origin','main'],right);
    write(left,'data/local-monitor.json','{"observedAt":"2026-11-21T00:00:00Z"}');git(['add','data'],left);
    if(invalid) {
      assert.throws(()=>publisher.publish({cwd:left}),/Merged publication validation failed.*checkpoint bundle retained/s);
      const saved=JSON.parse(fs.readFileSync(path.join(left,'work/publish-recovery.json')));
      assert.equal(saved.status,'merged-validation-failed');assert.equal(saved.attempts.at(-1).ok,false);
      git(['bundle','verify',path.join(left,'work/publish-recovery.bundle')],left);
      assert.throws(()=>git(['show','main:data/local-monitor.json'],origin),'invalid merged evidence must not be pushed');
    } else {
      const result=publisher.publish({cwd:left});assert.equal(result.status,'published');
      assert(result.timings.projectionChecks.every(r=>r.runtime==='fresh-node-current-tree'));
      assert(result.timings.attempts.filter(r=>r.stage==='fresh-pre-push-policy').length>=2,'both initial and merged pushes retain the final current-code policy check');
      assert.equal(JSON.parse(git(['show','main:data/ui/manifest.json'],origin)).policy,2);
      assert.equal(JSON.parse(git(['show','main:data/local-monitor.json'],origin)).observedAt,'2026-11-21T00:00:00Z');
      assert.throws(()=>publisher.preparePublication(left),/Reviewed addition evidence incomplete/,'the stale parent graph reproduces the actual old-validator error');
    }
  } finally {
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert(path.basename(dir).startsWith('pokeka-publish-runtime-'));
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
runtimePolicyFixture();runtimePolicyFixture(true);
console.log('PASS fresh merged validation graph, real stale-module reproduction, invalid evidence stop, saved bundle and unchanged source timestamps');

function cardrushReportFixture() {
  const {countLinkChanges}=require('./report_cardrush_publication');
  assert.deepEqual(countLinkChanges([
    {id:'missing-card-after',cardrushUrl:'old'}, {id:'quarantined'}, {id:'unlinked-before'},
  ],[
    {id:'new-card',cardrushUrl:'new'}, {id:'quarantined'}, {id:'unlinked-before',cardrushUrl:'attached'},
  ]),{added:2,removed:1,replaced:0});

  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pokeka-cardrush-report-'));
  const origin=path.join(dir,'remote.git'),left=path.join(dir,'left'),right=path.join(dir,'right');
  const summary=path.join(dir,'summary.md'), priorSummary=process.env.GITHUB_STEP_SUMMARY;
  process.env.GITHUB_STEP_SUMMARY=summary;
  const write=(cwd,cards)=>fs.writeFileSync(path.join(cwd,'data/pokemon-cards.json'),
    '[\n'+cards.map(card=>JSON.stringify(card)).join(',\n')+'\n]');
  const cards=[{id:'add'}, {id:'remove',cardrushUrl:'old'}, {id:'replace',cardrushUrl:'old'},
    {id:'keep',cardrushUrl:'same'}, {id:'unlinked'}, {id:'parallel'}];
  try {
    git(['init','--bare','--initial-branch=main',origin]);git(['clone',origin,left]);config(left);
    fs.mkdirSync(path.join(left,'data'));
    write(left,cards);git(['add','data'],left);git(['commit','-m','base'],left);git(['push','origin','main'],left);
    git(['clone',origin,right]);config(right);
    write(right,cards.map(card=>card.id==='parallel'?{...card,cardrushUrl:'parallel-link'}:card));
    git(['commit','-am','parallel Cardrush change'],right);git(['push','origin','main'],right);
    const previousMain=git(['rev-parse','HEAD'],right);
    const own={add:'new',remove:null,replace:'replacement'};
    write(left,cards.map(card=>Object.hasOwn(own,card.id)?{id:card.id,cardrushUrl:own[card.id]}:card));
    git(['add','data'],left);
    const published=publish({cwd:left,reportCardrushLinks:true});
    assert.equal(published.status,'published');
    assert.equal(git(['rev-parse','HEAD^2'],left),previousMain);
    const markdown=fs.readFileSync(summary,'utf8');
    assert.match(markdown,/新規 \*\*1\*\* 件、削除 \*\*1\*\* 件、差し替え \*\*1\*\* 件/);
    assert(markdown.includes(previousMain) && markdown.includes(published.commit));
    assert.equal(JSON.parse(git(['show','main:data/pokemon-cards.json'],origin)).at(-1).cardrushUrl,'parallel-link');

    // A blocked publication must not report an unpushed candidate as real.
    git(['pull','--ff-only'],right);
    const current=JSON.parse(git(['show','HEAD:data/pokemon-cards.json'],right));
    write(right,current.map(card=>card.id==='add'?{...card,cardrushUrl:'later'}:card));
    git(['commit','-am','new data conflict'],right);git(['push','origin','main'],right);
    write(left,current.map(card=>card.id==='add'?{...card,cardrushUrl:'conflict'}:card));
    git(['add','data'],left);
    assert.throws(()=>publish({cwd:left,reportCardrushLinks:true}),/checkpoint bundle saved/);
    assert.equal(fs.readFileSync(summary,'utf8'),markdown);
  } finally {
    if(priorSummary===undefined)delete process.env.GITHUB_STEP_SUMMARY;else process.env.GITHUB_STEP_SUMMARY=priorSummary;
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));
    assert(path.basename(dir).startsWith('pokeka-cardrush-report-'));
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
cardrushReportFixture();
console.log('PASS Cardrush report compares the actual prior main after a retry and omits blocked candidates');
