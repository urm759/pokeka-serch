const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),assert=require('node:assert/strict'),checkpoint=require('./gemrate_reference_checkpoint');
const expansion=require('./gemrate_collection_expansion'),{mock}=require('node:test');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'gemrate-checkpoint-')),root=path.join(temp,'repo'),remote=path.join(temp,'remote.git'),store=path.join(temp,'private');
for(const d of [root,store])fs.mkdirSync(d);
const git=(args,cwd=root)=>cp.execFileSync('git',args,{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const write=(f,x)=>{fs.mkdirSync(path.dirname(path.join(root,f)),{recursive:true});fs.writeFileSync(path.join(root,f),typeof x==='string'?x:JSON.stringify(x));};
try{
 git(['init','--bare',remote],temp);git(['init','-b','main']);git(['config','user.name','test']);git(['config','user.email','test@example.invalid']);git(['remote','add','origin',remote]);
 const cards=Array.from({length:50},(_,i)=>({id:'test-'+i,identityKey:'identity-'+i}));
 const legacy=cards.map(c=>c.id),registration={version:1,rule:'exact-reviewed-set-v1',legacyIds:legacy,automatic:{}};
 const reference={version:2,source:'GemRate',grader:'PSA',scope:'reviewed-csv-reference',fields:['identityKey','psa10','total','sourceDate','sourceUrl'],cards:Object.fromEntries(cards.map(c=>[c.id,[c.identityKey,8,10,'2026-10-30','https://www.gemrate.com/item-details?grader=psa']]))};
 write('data/pokemon-cards.json',cards);write(checkpoint.FILES[0],reference);write(checkpoint.FILES[1],registration);write('work/gemrate-legacy-reference-ids.json',{version:1,ids:legacy});write('private.csv','do-not-publish');
 git(['add','.']);git(['commit','-m','fixture']);git(['push','-u','origin','main']);
 write('unrelated-code.js','staged user code');git(['add','unrelated-code.js']);write('private.csv','uncommitted private CSV');
 const indexBefore=git(['diff','--cached','--name-only']),head=git(['rev-parse','HEAD']),status=git(['status','--porcelain']);
 reference.cards['test-0'][1]=9;reference.cards['test-0'][3]='2026-10-31';write(checkpoint.FILES[0],reference);
 const first=checkpoint.push(root,store);assert.equal(first.queued,true);assert.deepEqual(first.changed,[checkpoint.FILES[0]]);
 const consumer=path.join(temp,'consumer');fs.mkdirSync(consumer);git(['init','--quiet'],consumer);git(['remote','add','origin',remote],consumer);
 const tip='refs/remotes/origin/codex/gemrate-reference-data';
 git(['fetch','--no-tags','--depth=1','origin','codex/gemrate-reference-data:'+tip],consumer);
 assert.equal(git(['rev-list','--count',tip],consumer),'1','reference consumer needs only one source commit');
 for(const file of checkpoint.FILES.filter(f=>f!==expansion.PROGRESS))assert.deepEqual(JSON.parse(git(['show',tip+':'+file],consumer)),JSON.parse(git(['show',first.commit+':'+file])),'bounded fetch retains exact validation inputs');
 assert.equal(git(['rev-parse','HEAD']),head);assert.equal(git(['diff','--cached','--name-only']),indexBefore,'user staging untouched');
 assert.equal(git(['show',first.commit+':private.csv']),'do-not-publish');assert.throws(()=>git(['show',first.commit+':unrelated-code.js']));
 assert.equal(checkpoint.push(root,store).status,'already-queued','unchanged CSV must not create repeated checkpoints');
 write('work/gemrate-collection-expansion.json',require('./gemrate-collection-expansion.json'));
 const progress={version:1,sets:{M6A:{status:'failed',at:'2026-12-05T15:32:27.000Z',reason:'set-option-mismatch'}}};
 write(expansion.PROGRESS,progress);
 const withProgress=checkpoint.push(root,store);
 assert.deepEqual(JSON.parse(git(['show',withProgress.commit+':'+expansion.PROGRESS])),progress);
 assert.equal(checkpoint.push(root,store).status,'already-queued','progress also participates in checkpoint deduplication');
 write(expansion.PROGRESS,{version:1,sets:{M6A:{status:'untried'}}});
 const rebuild=mock.method(require('./build_ui_data'),'build',()=>{});
 try{
  assert.equal(checkpoint.apply(root,withProgress.commit).changed,true,'progress publishes even when references are unchanged');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,expansion.PROGRESS))),progress);
  assert.equal(checkpoint.apply(root,first.commit).changed,false,'older checkpoints without progress still apply without erasing it');
  assert.equal(rebuild.mock.callCount(),1);
  write('work/gemrate-reviewed-sets.json',{version:1,sets:[]});
  const guessed=expansion.active(expansion.load(root)).find(s=>s.setCode==='M6A');
  const correctedProgress={version:1,sets:{M6A:{status:'untried',correction:{
   status:'confirmed-from-page',configuredSetName:guessed.set,previousSetName:guessed.set,
   set:'Pokemon Japanese m6a-Fixture Anniversary',year:guessed.year,at:progress.sets.M6A.at
  }}}};
  write(expansion.PROGRESS,correctedProgress);
  const correctedCheckpoint=checkpoint.push(root,store);
  write(expansion.PROGRESS,progress);
  assert.equal(checkpoint.apply(root,correctedCheckpoint.commit).changed,true);
  const publishedConfig=JSON.parse(fs.readFileSync(path.join(root,'data/gemrate-collector-config.json')));
  assert.equal(publishedConfig.advancedExpansion.targets.find(s=>s.setCode==='M6A').set,
   correctedProgress.sets.M6A.correction.set,'checkpoint application makes the correction available to Chrome');
  assert.deepEqual(require('./build_gemrate_collector_config').build(root),publishedConfig,'later config rebuilds reuse the correction');
  assert.equal(checkpoint.apply(root,withProgress.commit).changed,false,'earlier failure cannot revert the published config');
  assert.equal(rebuild.mock.callCount(),2);
 }finally{rebuild.mock.restore();}
 const before=structuredClone(reference);assert.throws(()=>checkpoint.validateTransition(before,{cards:{}}));
 const old=structuredClone(reference);old.cards['test-0'][3]='2026-10-29';assert.throws(()=>checkpoint.validateTransition(before,old));
 assert(checkpoint.superseded(before,old),'a validated older queue is a no-op, never a rollback or daily failure');
 assert(!checkpoint.superseded(before,before),'equal inputs retain the ordinary no-change path');
 const conflict=structuredClone(reference);conflict.cards['test-0'][1]=7;assert.throws(()=>checkpoint.validateTransition(before,conflict));
 assert(!checkpoint.superseded(before,conflict),'same-date contradictions remain held');
 const mixed=structuredClone(old);mixed.cards.new=['new',1,2,'2026-10-31','https://www.gemrate.com/item-details?grader=psa'];assert(!checkpoint.superseded(before,mixed),'a divergent queue is not silently discarded');
 const badRegistry={...registration,legacyIds:[...legacy.slice(1),'unknown']};assert.throws(()=>require('./gemrate_confirmed_links').validatePublic(root,reference,badRegistry));
 assert.throws(()=>checkpoint.enqueue(root,root),'private outbox cannot be in public repository');
 console.log('PASS isolated checkpoint with optional expansion progress, dirty user index/worktree safety, dedup, legacy allowlist and monotonic observations');
}finally{assert(path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(temp).startsWith('gemrate-checkpoint-'));fs.rmSync(temp,{recursive:true,force:true});}
