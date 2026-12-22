const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const { spawnSync } = childProcess;
const { withPushConfig, sentSize, withoutProgress } = require("./git_push_options");
const WRITE_CONFLICT_DEFERRED = 'write-conflict-deferred';
const CONFLICT_FETCH_TIMEOUT_MS = 120_000;

function timePriorityStage(stage, operation, successful = () => true) {
  if (process.env.PRIORITY_PUBLICATION_TIMING !== '1') return operation();
  const started = performance.now();
  console.error(JSON.stringify({publicationStage:stage,phase:'started',at:new Date().toISOString()}));
  let ok = false;
  try {
    const result = operation();
    ok = successful(result);
    return result;
  } finally {
    console.error(JSON.stringify({publicationStage:stage,phase:'finished',durationMs:Math.round(performance.now()-started),ok}));
  }
}

function git(args, cwd, timeout) {
  const started=Date.now();
  const timed=process.env.PRIORITY_PUBLICATION_TIMING==='1'||['commit','bundle','push','fetch','merge'].includes(args[0]);
  if(timed)console.log(JSON.stringify({publicationStage:'git-'+args[0],phase:'started',at:new Date(started).toISOString()}));
  const run = childProcess.spawnSync("git", withPushConfig(args), { cwd, encoding: "utf8", maxBuffer:64*1024*1024,
    ...(timeout ? {timeout, killSignal:'SIGKILL'} : {}) });
  if(timed)console.log(JSON.stringify({publicationStage:'git-'+args[0],phase:'finished',durationMs:Date.now()-started,ok:run.status===0,...(args[0]==='push'?{sent:sentSize(run.stderr)}:{})}));
  if(args[0]==='push')run.stderr=withoutProgress(run.stderr);
  return { ok: run.status === 0, status:run.status, timedOut:run.error?.code==='ETIMEDOUT',
    durationMs:Date.now()-started, stdout:run.stdout || "", output: `${run.stdout || ""}${run.stderr || ""}`.trim() };
}

// A merge can update validation code and its transitive dependencies while the
// publishing Node process still holds the previous modules in require.cache.
// Validate and project in a fresh process, using the merged tree on disk.
function preparePublication(cwd = path.join(__dirname, '..')) {
  const started=Date.now();let mode='no-ui-codec';
  if (fs.existsSync(path.join(cwd, 'ui-data-codec.js'))) {
    timePriorityStage('enforce-overseas-publication',()=>require('./enforce_overseas_publication').enforce(cwd));
    const registry=path.join(cwd,'work/gemrate-confirmed-reference-registry.json');
    if(fs.existsSync(registry))timePriorityStage('validate-gemrate-reference',()=>require('./gemrate_confirmed_links').validatePublic(cwd,JSON.parse(fs.readFileSync(path.join(cwd,'data/gemrate-reference-summary.json'))),JSON.parse(fs.readFileSync(registry))));
    const reused=timePriorityStage('check-ui-projection-cache',()=>require('./ui_projection_cache').current(cwd));
    if(!reused)timePriorityStage('rebuild-ui-projection',()=>require('./build_ui_data.js').build(cwd));
    mode=reused?'exact-input-code-output-reuse':'rebuild';
    timePriorityStage('stage-ui-projection',()=>{const added=git(['add','data/ui'],cwd);if(!added.ok)throw Error(added.output);});
  }
  if(fs.existsSync(path.join(cwd,'data/card-catalog-completion.json')))timePriorityStage('verify-publication-lineage',()=>require('./publication_lineage').verify(cwd,{staged:true}));
  if(fs.existsSync(path.join(cwd,'data/overseas-access-policy.json')))timePriorityStage('verify-staged-public-policy',()=>require('./enforce_overseas_publication').verify(cwd,{staged:true}));
  return {mode,durationMs:Date.now()-started,runtime:'fresh-node-current-tree'};
}

function publish({ cwd = path.join(__dirname, ".."), message = "Publish deterministic data checkpoint", retries = 2,
  captureOnly = false, reportCardrushLinks = false, deferWriteConflict = false } = {}) {
  const began=Date.now(),projectionChecks=[];
  function syncUiData() {
    const started=performance.now();
    console.log(JSON.stringify({publicationStage:'fresh-projection-and-required-validation',phase:'started',at:new Date().toISOString()}));
    const current=path.join(cwd,'work/publish_data_checkpoint.js');
    const timing = process.env.PRIORITY_PUBLICATION_TIMING === '1';
    const child=spawnSync(process.execPath,[fs.existsSync(current)?current:__filename,'--prepare-publication'],{cwd,encoding:'utf8',maxBuffer:16*1024*1024,timeout:180000,
      stdio:timing?['ignore','pipe','inherit']:undefined});
    if(child.status!==0||child.error){
      console.log(JSON.stringify({publicationStage:'fresh-projection-and-required-validation',phase:'finished',durationMs:Math.round(performance.now()-started),ok:false}));
      throw Error(child.stderr||child.error?.message||child.stdout||'Fresh publication validation failed');
    }
    const line=child.stdout.trim().split(/\r?\n/).at(-1);
    const proof=JSON.parse(line);if(proof.runtime!=='fresh-node-current-tree')throw Error('Fresh publication validation proof missing');
    projectionChecks.push(proof);
    console.log(JSON.stringify({publicationStage:'fresh-projection-and-required-validation',phase:'finished',...proof}));
  }
  if (captureOnly) {
    const raw = require('./capture_unpublished_data.js').capture({cwd, source:'capture-only'});
    return {status:'raw-recovery-saved', published:false, raw};
  }
  if (!captureOnly) syncUiData();
  const staged = git(["diff", "--cached", "--quiet"], cwd);
  if (staged.ok) return { status: "unchanged", published: false };
  const base = git(["rev-parse", "HEAD"], cwd).output;
  require('./publication_file_size').checkStaged(cwd);
  const commit = git(["commit", "-m", message], cwd);
  if (!commit.ok) throw new Error(commit.output);
  const saved = git(["rev-parse", "HEAD"], cwd).output;
  const recovery = path.join(cwd, "work", "publish-recovery.json");
  const bundle = path.join(cwd, "work", "publish-recovery.bundle");
  fs.mkdirSync(path.dirname(recovery), { recursive: true });
  const record = { savedAt: new Date().toISOString(), base, checkpointCommit: saved, commitMs:commit.durationMs,bundleMs:null,
    workflowRunId: process.env.GITHUB_RUN_ID || null, bundle: "work/publish-recovery.bundle", attempts: [], status: "committed-awaiting-bundle" };
  const save = () => fs.writeFileSync(recovery, JSON.stringify(record, null, 2));
  save();
  const bundled = git(["bundle", "create", bundle, "HEAD", `^${base}`], cwd);
  record.bundleMs=bundled.durationMs;record.status=bundled.ok?'saved-before-publication':'bundle-failed';save();
  if (!bundled.ok) throw new Error(`Recovery bundle failed; publication stopped: ${bundled.output}`);
  if (captureOnly) return { status: "recovery-saved", published: false, commit: saved };
  function defer(reason) {
    record.status = WRITE_CONFLICT_DEFERRED;
    record.reason = reason;
    record.totalMs = Date.now()-began;
    record.projectionChecks = projectionChecks;
    save();
    return {status:record.status, published:false, reason, commit:saved};
  }
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    // Retain the last pre-push safeguard as well as preparation-time checks,
    // but never reuse the parent's policy module after a concurrent merge.
    if(fs.existsSync(path.join(cwd,'data/overseas-access-policy.json'))) {
      const local=path.join(cwd,'work/enforce_overseas_publication.js'),started=Date.now();
      const checked=timePriorityStage('fresh-pre-push-policy',()=>spawnSync(process.execPath,['-e',"require(process.argv[1]).verify(process.cwd(),{staged:true})",fs.existsSync(local)?local:path.join(__dirname,'enforce_overseas_publication.js')],{cwd,encoding:'utf8',maxBuffer:16*1024*1024,timeout:180000}),r=>r.status===0&&!r.error);
      record.attempts.push({at:new Date().toISOString(),stage:'fresh-pre-push-policy',durationMs:Date.now()-started,ok:checked.status===0&&!checked.error});save();
      if(checked.status!==0||checked.error)throw Error(checked.stderr||checked.error?.message||'Pre-push public policy verification failed');
    }
    const pushed = git(["push", "--progress", ...(reportCardrushLinks?["--porcelain"]:[]), "origin", "HEAD:main"], cwd);
    record.attempts.push({ at: new Date().toISOString(), stage: "push", durationMs:pushed.durationMs, ok: pushed.ok, message: pushed.output });
    if (pushed.ok) {
      const commit=git(["rev-parse", "HEAD"], cwd).output;
      record.status = "published";record.totalMs=Date.now()-began;record.projectionChecks=projectionChecks; save();
      if(reportCardrushLinks) {
        try { require('./report_cardrush_publication').report(cwd,pushed.stdout,commit); }
        catch(error) { console.warn('Cardrush publication report unavailable: '+error.message); }
      }
      return { status: "published", published: true, commit,
        timings:{totalMs:record.totalMs,projectionChecks,commitMs:record.commitMs,bundleMs:record.bundleMs,bundleBytes:fs.statSync(bundle).size,attempts:record.attempts.map(({stage,durationMs,ok})=>({stage,durationMs:durationMs??null,ok}))} };
    }
    const writeConflict = /\[rejected\][^\r\n]*\((?:fetch first|non-fast-forward)\)/i.test(pushed.output);
    if (!(deferWriteConflict ? writeConflict : /rejected|fetch first|non-fast-forward/i.test(pushed.output))) break;
    if (attempt === retries) {
      if (deferWriteConflict) return defer('push-retries-exhausted');
      break;
    }
    const fetchArgs = ['fetch'];
    if (deferWriteConflict) {
      // Preserve access to the shared base in Actions' shallow checkout.
      // Using --depth=1 on the incoming tip cuts off even its immediate parent.
      const shallow = git(['rev-parse','--is-shallow-repository'],cwd).output === 'true';
      if (shallow) fetchArgs.push('--deepen=1');
      fetchArgs.push('--no-tags','--no-recurse-submodules','origin','+refs/heads/main:refs/remotes/origin/main');
    } else fetchArgs.push('origin','main');
    const fetched = git(fetchArgs, cwd, deferWriteConflict ? CONFLICT_FETCH_TIMEOUT_MS : undefined);
    record.attempts.push({ at: new Date().toISOString(), stage: "fetch", durationMs:fetched.durationMs, ok: fetched.ok,
      message: fetched.output, ...(fetched.timedOut ? {timedOut:true} : {}) });
    if (deferWriteConflict && fetched.timedOut) return defer('fetch-timeout');
    if (!fetched.ok) break;
    if (deferWriteConflict && git(['merge-base','HEAD','origin/main'],cwd).status === 1) return defer('merge-base-unavailable');
    // Git's three-way merge keeps independent source changes. Conflicts require review, never "ours" or force push.
    const merged = git(["merge", "--no-edit", "--no-commit", "origin/main"], cwd);
    record.attempts.push({ at: new Date().toISOString(), stage: "merge", durationMs:merged.durationMs, ok: merged.ok, message: merged.output });
    if (!merged.ok) {
      if (deferWriteConflict) {
        const blocked = git(['diff','--name-only','-z','--diff-filter=U'],cwd);
        if (blocked.ok && blocked.stdout) {
          record.blockedFiles = blocked.stdout.split('\0').filter(Boolean);
          return defer('merge-conflict');
        }
        break;
      }
      let resolved=false;
      const regenerationStarted=Date.now();
      try { resolved=timePriorityStage('reconcile-generated-conflicts',()=>require('./resolve_generated_merge.js').resolve(cwd),Boolean); }
      catch(error) { record.attempts.push({stage:'regenerate-derived',durationMs:Date.now()-regenerationStarted,ok:false,message:error.message}); }
      if (!resolved) {
        timePriorityStage('save-conflicting-inputs',()=>require('./capture_unpublished_data.js').capture({cwd,source:'publication-conflict'}));
        const blocked=git(['diff','--name-only','--diff-filter=U'],cwd).output.split('\n').filter(Boolean);
        const resolver=require('./resolve_generated_merge'),typed=require('./publication_merge_inputs');
        record.blockedFiles=blocked;record.unsupportedFiles=blocked.filter(f=>!resolver.projection(f)&&!resolver.RECONCILABLE.has(f)&&!typed.TYPES.has(f));
        record.status = "manual-merge-required"; save();
        const cause=record.attempts.filter(r=>r.stage==='regenerate-derived'&&!r.ok).at(-1)?.message||('Unsupported paths: '+record.unsupportedFiles.join(', '));
        throw new Error(`Publication conflict; checkpoint bundle saved. ${cause}\n${merged.output}`);
      }
      record.attempts.push({stage:'regenerate-derived',durationMs:Date.now()-regenerationStarted,ok:true});
    }
    if (merged.ok && git(['rev-parse', '--verify', 'MERGE_HEAD'], cwd).ok) {
      require('./publication_file_size').checkStaged(cwd);
      const mergeCommit = git(['commit', '--no-edit'], cwd);
      if (!mergeCommit.ok) throw Error(mergeCommit.output);
    }
    try { syncUiData(); }
    catch(error) {
      record.status='merged-validation-failed';record.projectionChecks=projectionChecks;
      record.attempts.push({at:new Date().toISOString(),stage:'fresh-merged-validation',ok:false,message:error.message});save();
      throw Error('Merged publication validation failed; checkpoint bundle retained: '+error.message);
    }
    if (!git(['diff', '--cached', '--quiet'], cwd).ok) {
      require('./publication_file_size').checkStaged(cwd);
      const reconciled = git(['commit', '-m', 'Reconcile pinned UI summaries after data merge'], cwd);
      if (!reconciled.ok) throw new Error(reconciled.output);
    }
  }
  record.status = "publication-failed"; save();
  throw new Error("Data acquired and committed, but publication failed. Restore the saved checkpoint bundle; do not skip unpersisted data.");
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const flags = ['--capture-only','--report-cardrush-links','--defer-write-conflict'];
    const result = args.includes('--prepare-publication') ? preparePublication(process.cwd()) : publish({
      captureOnly:args.includes('--capture-only'), reportCardrushLinks:args.includes('--report-cardrush-links'),
      deferWriteConflict:args.includes('--defer-write-conflict'), message:args.filter(arg=>!flags.includes(arg)).join(' ') || undefined });
    console.log(JSON.stringify(result));
    if (result.status === WRITE_CONFLICT_DEFERRED) {
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${result.status}\n`);
      // The unsuccessful step keeps the existing artifact upload and catchup path active.
      process.exitCode = 1;
    }
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { publish, preparePublication };
