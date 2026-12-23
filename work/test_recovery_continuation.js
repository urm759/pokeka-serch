const assert=require('node:assert/strict');
const cp=require('node:child_process');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const zip=require('./fixtures/recovery_zip');
const {main,latestDaily,inspectedForRun}=require('./recover_failed_price_run');
const {decide}=require('./catchup_validation_mode');

const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/watch-data-health.yml'),'utf8');
const dailyWorkflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/daily-fast-update.yml'),'utf8');
const planStep=workflow.indexOf('id: catchup_plan');
assert.match(workflow,/id: restore_daily[\s\S]*--latest-daily/);
assert.match(workflow,/outputs\.mode != 'reuse' \|\| steps\.restore_daily\.outputs\.inspection_run_id != ''/);
assert.match(workflow,/git add "work\/recovery-inspected-\$\{DAILY_INSPECTION_RUN_ID\}\.json"/);
assert.match(dailyWorkflow,/node work\/publish_data_checkpoint\.js --defer-write-conflict/);
assert.match(dailyWorkflow,/name: Record Daily write-conflict deferral\s+if: failure\(\) && steps\.publication\.outputs\.status == 'write-conflict-deferred'/);
assert.match(dailyWorkflow,/name: Upload recovery checkpoint if publication or validation failed\s+if: failure\(\) && steps\.publication\.outcome != 'success'/);
const file='data/pokemon-cards.json';
const original=JSON.stringify([{id:'one',price:100}]);
const incoming=JSON.stringify([{id:'one',price:110}]);
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');

async function runFixture(mode,problem){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'recovery-continuation-'));
  try{
    const write=(name,value)=>{
      const target=path.join(root,name);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.writeFileSync(target,value);
    };
    const git=(...args)=>cp.execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
    fs.mkdirSync(path.join(root,'work'));
    write(file,original);
    git('init','--quiet');
    git('add','data');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--quiet','-m','base');
    const head=git('rev-parse','HEAD');
    const monitor=mode==='monitor',priority=mode==='priority';
    const repository={full_name:'urm759/pokeka-serch'};
    const run={id:123,run_attempt:2,name:monitor?'Data Update Health Watchdog':priority?'Priority Purchase Price Refresh':'Daily Fast Update',
      event:monitor?'workflow_run':'schedule',conclusion:'failure',path:monitor?'.github/workflows/watch-data-health.yml':'.github/workflows/daily-fast-update.yml',
      head_branch:'main',repository,head_repository:repository,head_sha:head,updated_at:new Date().toISOString()};
    const started='2026-12-01T00:00:00Z',completed='2026-12-01T00:00:10Z';
    const job={id:789,run_id:run.id,name:monitor?'catchup':priority?'refresh':'update',status:'completed',conclusion:'failure',steps:[
      {name:'Run actions/checkout@v7',conclusion:'success',started_at:started,completed_at:completed},
      ...(monitor ? [
        {name:'Fill missed price intervals with shared cooldown and access budgets',conclusion:'success'},
        {name:'Validate catchup data without changing purchase criteria',conclusion:problem==='stage'?'skipped':'success'},
        {name:'Publish changed health state only',conclusion:'failure'}
      ] : [
        {name:'Retain prevalidation checkpoint independently of later cancellation',conclusion:'success'},
        {name:'Commit changed data only',conclusion:'failure'},
        {name:'Record Daily write-conflict deferral',conclusion:'success'}
      ])
    ]};
    const checkoutLog=[
      '2026-12-01T00:00:01Z [command]/usr/bin/git checkout --progress --force -B main refs/remotes/origin/main',
      '2026-12-01T00:00:02Z [command]/usr/bin/git log -1 --format=%H',
      '2026-12-01T00:00:03Z '+head
    ].join('\n');
    const prefix='work/unpublished-recovery/123-2/';
    const bytes=zip({
      [prefix+'recovery-manifest.json']:JSON.stringify({workflowRunId:'123',files:[{file,bytes:Buffer.byteLength(incoming),sha256:sha(incoming)}]}),
      [prefix+file]:incoming,
      ...(problem==='unsafe'?{[prefix+'bad name.json']:'{}'}:{})
    });
    const artifact={id:456,name:(priority?'priority-price-recovery':(monitor?'monitor':'daily')+'-prevalidation')+'-123-2',digest:'sha256:'+sha(bytes),
      size_in_bytes:bytes.length,archive_download_url:'https://api.github.com/fixture.zip'};
    const responses=new Map([
      ['/repos/urm759/pokeka-serch/actions/workflows/'+(monitor?'watch-data-health.yml':'daily-fast-update.yml')+'/runs',{workflow_runs:[run]}],
      ['/repos/urm759/pokeka-serch/actions/runs/123',run],
      ['/repos/urm759/pokeka-serch/actions/runs/123'+(monitor?'/attempts/2':'')+'/jobs',{jobs:[job]}],
      ['/repos/urm759/pokeka-serch/actions/runs/123/artifacts',{artifacts:[artifact]}],
      ['/repos/urm759/pokeka-serch/actions/jobs/789/logs',problem==='checkout'?'':checkoutLog],
      ['/fixture.zip',bytes]
    ]);
    const requested=[];
    const args=priority?[]:['--latest-'+mode];
    const request=async url=>{
      const endpoint=new URL(url).pathname;
      assert(responses.has(endpoint),endpoint);
      requested.push(endpoint);
      const value=responses.get(endpoint);
      return typeof value==='string'||Buffer.isBuffer(value)?new Response(value):Response.json(value);
    };
    const commands=[];
    const execute=(command,argv,options)=>{
      commands.push(argv);
      if(problem==='fetch'){
        if(argv[0]==='cat-file')return {status:1};
        return {status:128,stderr:'fatal: remote unavailable'};
      }
      assert.equal(argv[0],'cat-file','successful fixtures never fetch a remote');
      return cp.spawnSync(command,argv,options);
    };
    const recover=()=>main({root,env:{GITHUB_TOKEN:'fixture',GITHUB_RUN_ID:'432',...(priority?{FAILED_PRICE_RUN_ID:'123'}:{})},args,request,execute});
    const archive=path.join(root,'work/recovery-123-456.zip');
    const receipt=path.join(root,'work/recovery-applied-123.json');
    if(problem==='checkout'){
      await assert.rejects(recover,/Unique main checkout proof unavailable/);
      assert.equal(commands.length,0);
      assert.deepEqual(fs.readFileSync(archive),bytes);
    }else{
      const result=await recover();
      assert.equal(result.sourceRequests,0);
      const call=priority?'FAILED_PRICE_RUN_ID:':args[0];
      assert(workflow.indexOf(call)>=0&&workflow.indexOf(call)<planStep);
      assert.equal(decide(root).mode,'rebuild','existing planner runs on fixture data');
      if(problem==='stage'){
        assert.equal(result.status,'monitor-checkpoint-evidence-incomplete');
        assert.equal(result.runId,'123');
        assert.equal(result.runAttempt,2);
        assert.match(result.missingEvidence.join(),/Validate catchup data/);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'work/recovery-inspected-123.json'))),result);
        assert.equal((await recover()).status,'no-unpublished-monitor-checkpoint');
        assert(!requested.some(endpoint=>endpoint.endsWith('/artifacts')));
      }else if(problem==='unsafe'){
        assert.equal(result.status,(mode==='daily'?'daily-':'')+'source-checkpoint-unreadable');
        assert.equal(result.reason,'Unsafe/unsupported ZIP entry');
        assert.equal(result.recoveryApplied,false);
        assert.deepEqual(fs.readFileSync(archive),bytes,'the refused archive is kept');
        assert(inspectedForRun(root,run),'the same run is not scanned again');
        assert.equal((await recover()).status,priority?'source-checkpoint-unreadable':'no-unpublished-'+mode+'-checkpoint');
      }else if(problem==='fetch'){
        assert.equal(result.status,'daily-trusted-source-base-unavailable');
        assert.equal(result.runId,'123');
        assert.equal(result.runAttempt,2);
        assert.equal(result.artifactId,456);
        assert.equal(result.requiredSha,head);
        assert.equal(result.git.command,'fetch');
        assert.equal(result.git.status,128);
        assert.equal(result.git.stderr,'fatal: remote unavailable');
        assert.equal(commands.filter(argv=>argv[0]==='fetch').length,1);
        assert.deepEqual(fs.readFileSync(archive),bytes);
        const endpoints=requested.length;
        assert.equal((await recover()).status,'no-unpublished-daily-checkpoint');
        assert.deepEqual(requested.slice(endpoints),[...responses.keys()].slice(0,1));
        assert.equal(commands.filter(argv=>argv[0]==='fetch').length,1);
        const saved=JSON.parse(fs.readFileSync(path.join(root,'work/recovery-inspected-123.json')));
        assert.equal(saved.requiredSha,head);
        assert.equal(saved.headSha,run.head_sha);
        assert.equal(saved.git.stderr,undefined,'keep raw Git diagnostics out of the published inspection');
        assert(!inspectedForRun(root,{...run,run_attempt:run.run_attempt+1}));
        assert(!inspectedForRun(root,{...run,head_sha:'a'.repeat(40)}));
        const older={...run,id:122,updated_at:new Date(Date.parse(run.updated_at)-1000).toISOString()};
        assert.equal(latestDaily([run,older],{alreadyApplied:(_,candidate)=>inspectedForRun(root,candidate)}),older);
      }else{
        assert.deepEqual(result.restored,[file]);
        assert.equal(result.acquisitionCheckoutCommit,head);
      }
      if(problem)assert.equal(result.normalUpdatesMayContinue,true);
    }
    assert.equal(fs.readFileSync(path.join(root,file),'utf8'),problem?original:incoming);
    assert.equal(fs.existsSync(receipt),!problem);
  }finally{
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    fs.rmSync(root,{recursive:true,force:true});
  }
}

(async()=>{
  for(const [mode,problem] of [['monitor','stage'],['monitor'],['daily','fetch'],['daily','unsafe'],['priority','unsafe'],['monitor','unsafe'],['daily'],['daily','checkout']]){
    await runFixture(mode,problem);
  }
  console.log('PASS recovery continuation: 8 fixtures, sourceRequests 0');
})().catch(error=>{console.error(error);process.exitCode=1;});
