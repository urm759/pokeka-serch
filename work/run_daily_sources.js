const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {atomicWrite}=require('./acquisition_retry');
const ROOT=path.join(__dirname,'..');
function failureKinds(message) {
  return [['access-restricted',/HTTP 403|認証|sign.in/i],['permission-wait',/許諾|商業利用禁止/],
    ['empty-result',/取得0件|zero records/i],['format-review',/形式変更|商品属性がない/],
    ['temporary',/429|timeout|timed.out|HTTP 5\d\d/i]].filter(([,pattern])=>pattern.test(message||'')).map(([kind])=>kind);
}
function run(tasks, execute, root=ROOT) {
  const result={version:1,runId:process.env.GITHUB_RUN_ID||null,startedAt:new Date().toISOString(),sources:[],llmCalls:0,codexCalls:0};
  for(const task of tasks) {
    const at=Date.now(); let child;
    try {child=execute(task);}catch(error){child={status:1,stderr:error.message};}
    const details=String(child.stdout||'').trim().split(/\r?\n/).reverse().map(l=>{try{return JSON.parse(l)}catch{return null}}).find(Boolean);
    const record={source:task.source,startedAt:new Date(at).toISOString(),endedAt:new Date().toISOString(),durationMs:Date.now()-at,
      status:child.status===0&&!child.error?'process-success':'failed',error:child.status===0?null:String(child.error?.message||child.stderr||'exit '+child.status).slice(-600)};
    if (task.source === 'shopBuyback' && details?.shopBuyback) record.shopBuyback = details.shopBuyback;
    if(record.status==='process-success'&&(details?.held===true||details?.waiting===true)){record.status=details.held?'held':'retry-wait';record.hold=details;record.error=details.reason||null;}
    result.sources.push(record);result.status=result.sources.some(r=>r.status==='failed')?'partial-with-failure':result.sources.some(r=>r.status==='held')?'partial-with-hold':result.sources.some(r=>r.status==='retry-wait')?'partial-with-wait':'process-success';
    record.failureKinds=record.status==='failed'?failureKinds(record.error):[];
    record.stage='acquisition';record.publication='後続の必須検証・保存・公開受領証で別確認';
    atomicWrite(path.join(root,'data/daily-source-isolation.json'),result,0);
  }
  result.endedAt=new Date().toISOString();atomicWrite(path.join(root,'data/daily-source-isolation.json'),result,0);
  return result;
}
const tasks=[{source:'psaJapan',args:['work/run_tracked_update.js','psaJapan','work/update_psa_japan_services.js']},
  {source:'shopBuyback',args:['work/run_tracked_update.js','shopBuyback','work/update_shop_buybacks.js']},
  {source:'snkrRaw',args:['work/run_tracked_update.js','snkrRaw','work/update_snkr_raw_flip.js']},
  ...['cardrush','hareruya2'].map(source=>({source,args:['work/refresh_candidate_shops.js',source]})),
  ...(process.env.MAGI_DAILY === '1' ? [{source:'magi',args:['work/update_magi_stock.js','--actions']}] : []),
  // 12-16 承認：シンソクの PSA9 売り場を1日1回（最大19ページ・参考表示だけ）。同じ日の2回目は読まない。
  ...(process.env.SHINSOKU_PSA9_DAILY === '1' ? [{source:'shinsokuPsa9',args:['work/update_shinsoku_psa9.js']}] : []),
  ...(process.env.NEW_SHOPS_DAILY === '1' ? ['cardlabo','fukufuku'].map(source =>
    ({source, args:['work/update_daily_purchase_shops.js', source]})) : [])];
if(require.main===module){
  if(process.argv.includes('--report-failures')) {const d=JSON.parse(fs.readFileSync(path.join(ROOT,'data/daily-source-isolation.json')));if(d.sources.some(r=>r.status==='failed')){console.error('Independent acquisition failures retained: '+d.sources.filter(r=>r.status==='failed').map(r=>r.source).join(','));process.exitCode=1;}}
  else console.log(JSON.stringify(run(tasks, task => {
    // Five additional requests can each take 12 seconds after the 15-second interval.
    const timeout = task.source === 'magi' ? 465000 : 330000;
    const result = spawnSync(process.execPath, task.args, {cwd: ROOT, env: {...process.env, TRACKED_TIMEOUT_MS:'300000'},
      encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024});
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    return result;
  })));
}
module.exports={run,failureKinds};
