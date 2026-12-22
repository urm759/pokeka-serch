const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const codec=require('../ui-data-codec'),search=require('../search-index-model');
const root=path.join(__dirname,'..');
const budgets=require('../data/performance-budgets.json');
const comparison=require('./performance_comparison');
const os=require('node:os');
function median(a){return [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];}
function withEvaluationDate(at,run){
  const RealDate=global.Date;
  class EvaluationDate extends RealDate {constructor(...args){super(...(args.length?args:[at]));}static now(){return at;}}
  global.Date=EvaluationDate;
  try{return run(EvaluationDate);}finally{global.Date=RealDate;}
}
function violations(result,limits=budgets){
  return Object.entries(limits.maximum).filter(([key,max])=>!Number.isFinite(result[key]) || result[key]>max).map(([key,max])=>`${key}: ${result[key]} / maximum ${max}`);
}
// The card body is built only while its details are open. Checked by work/test_performance_guard.js too, so a
// rewrite of app.js that this guard cannot read fails in the PR, not in the scheduled price refresh (2026-12-22).
function detailsStayLazy(app){
  const open=/const detailsOpen = state\.openCardDetails\.has\(String\(card\.id\)\);/.test(app);
  return open&&/<details class="card-details"[^>]*\$\{detailsOpen \? "open" : ""\}>[\s\S]{0,400}?<div class="card-details-body">\s*\$\{detailsOpen \? `/.test(app);
}
function startupFiles(root,manifest){
  const glance=path.join(root,'data/psa-pop-glance');
  const fixed=['data/ui/manifest.json','data/update-health-banner.json','data/market-source-freshness.json',manifest.aliases['data/gemrate-reference-summary.json']||'data/gemrate-reference-summary.json'];
  return [...fixed.filter(f=>fs.existsSync(path.join(root,f))),...(fs.existsSync(glance)?fs.readdirSync(glance).filter(n=>n.endsWith('.json')).sort().map(n=>'data/psa-pop-glance/'+n):[])];
}
function measure(){
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'data/ui/manifest.json')));
  const app=fs.readFileSync(path.join(root,'app.js'),'utf8');
  const files=[...app.match(/const initialFiles = \[([\s\S]*?)\];/)[1].matchAll(/"([^"]+)"/g)].map(m=>'data/'+m[1]+'.json');
  const initialBytes=files.reduce((n,f)=>n+fs.statSync(path.join(root,manifest.aliases[f]||f)).size,0);
  // 4-F B-2: everything the browser can read at startup on the default view. PSA POP glance
  // shards depend on the visible cards, so all of them are counted (an upper bound).
  const startup=startupFiles(root,manifest);
  const startupBytes=initialBytes+startup.reduce((n,f)=>n+fs.statSync(path.join(root,f)).size,0);
  const doubledPayload=require('./ui_double_fixture').fixture(root);
  const doubleInitialBytes=files.reduce((n,f)=>n+(doubledPayload.get(manifest.aliases[f]||f)?.length || fs.statSync(path.join(root,manifest.aliases[f]||f)).size),0);
  const parsePayload=double=>{
    const texts=files.map(f=>(double && doubledPayload.get(manifest.aliases[f]||f) || fs.readFileSync(path.join(root,manifest.aliases[f]||f))).toString('utf8'));
    const t=performance.now();texts.forEach(text=>JSON.parse(text));return performance.now()-t;
  };
  const jsonParseMs=median(Array.from({length:3},()=>parsePayload(false))),doubleJsonParseMs=median(Array.from({length:3},()=>parsePayload(true)));
  const index=search.hydrate(codec.decode(JSON.parse(fs.readFileSync(path.join(root,manifest.aliases['data/card-catalog/search-index.json'])))).cards);
  const searchTimes=[];
  const doubledIndex=search.hydrate(codec.decode(JSON.parse(doubledPayload.get(manifest.aliases['data/card-catalog/search-index.json']))).cards);
  const doubleSearchTimes=[];
  for(let repeat=0;repeat<5;repeat++){
    const t=performance.now();const found=search.search(index,'M2 110/080');searchTimes.push(performance.now()-t);
    assert(found.length && found[0].s.toUpperCase()==='M2' && found[0].no==='110/080');
    const doubleStart=performance.now();const more=search.search(doubledIndex,'M2 110/080');doubleSearchTimes.push(performance.now()-doubleStart);
    assert.deepEqual(more.filter(row=>!row.id.startsWith('scale-')).map(row=>row.id),found.map(row=>row.id));
  }
  const builder=fs.readFileSync(path.join(__dirname,'build_purchase_limit_audit.js'),'utf8');
  const prefix=builder.slice(0,builder.indexOf('const calculated = prepareCalculatedCards(state.cards);'));
  const inject="window.ReleaseYearFilter=require('../release-year-filter');window.CandidateVisibility=require('../candidate-visibility');window.PurchaseRatioModel=require('../purchase-ratio-model');";
  const suffix=`
    vm.runInContext('globalThis.guardApi={calculatedCardsForSearch,gradeRateSummary};',context);
    const api=context.guardApi, timings=[], cached=[];
    const financial=row=>JSON.stringify([row.buyLimits?.clean,row.purchaseDecision,row.psaDecision]);
    let first;
    for(let i=0;i<3;i++){
      let t=performance.now();const rows=api.calculatedCardsForSearch(state.cards,{force:true});timings.push(performance.now()-t);
      if(first)assert.deepEqual(rows.map(financial),first.map(financial));else first=rows;
      t=performance.now();assert.strictEqual(api.calculatedCardsForSearch(state.cards),rows);cached.push(performance.now()-t);
    }
    const doubleTimes=[],detailTimes=[];
    for(let i=0;i<3;i++){
      const t=performance.now();const doubled=api.calculatedCardsForSearch(state.cards.concat(state.cards),{force:true});
      doubleTimes.push(performance.now()-t);
      assert.deepEqual(doubled.slice(0,first.length).map(financial),first.map(financial));
      assert.deepEqual(doubled.slice(first.length).map(financial),first.map(financial));
      const detailStart=performance.now();for(const card of first.slice(0,25))api.gradeRateSummary(card);
      detailTimes.push(performance.now()-detailStart);
    }
    return {fullCalculationMs:median(timings),cacheMs:median(cached),doubleCalculationMs:median(doubleTimes),detailSummary25Ms:median(detailTimes),
      samples:{fullCalculationMs:timings,cacheMs:cached,doubleCalculationMs:doubleTimes,detailSummary25Ms:detailTimes},
      cardCount:state.cards.length,calculationValuesEqual:true};`;
  const evaluatedAt=Date.now();
  const measuredPrefix=prefix.replace('const source = fs.readFileSync',inject+'\nconst source = fs.readFileSync')
    .replace('const context = vm.createContext({','const context = vm.createContext({ Date: EvaluationDate,');
  const modelResult=withEvaluationDate(evaluatedAt,EvaluationDate=>new Function('require','__dirname','process','assert','median','EvaluationDate',measuredPrefix+suffix)(require,__dirname,process,assert,median,EvaluationDate));
  const result={initialBytes,startupBytes,startupExtraFiles:startup.length,doubleInitialBytes,jsonParseMs,doubleJsonParseMs,searchMs:median(searchTimes),doubleSearchMs:median(doubleSearchTimes),...modelResult};
  const errors=violations(result);
  assert(detailsStayLazy(app),'closed details must stay lazy');
  assert(!files.some(f=>/psa-mapping-review|psa-history|performance-(?:guard|history)|scheduled-cycle/.test(f)),'raw audit/history must not become startup payload');
  return {generatedAt:new Date().toISOString(),environment:'Node.js same production calculation/index; not browser paint or gzip transfer',
    fixedQuery:'M2 110/080',repeats:3,settings:'production audit defaults / 119 days',...result,
    comparisonKey:`node-production-v2/${process.platform}/${process.arch}/node${process.versions.node.split('.')[0]}/${os.cpus()[0]?.model||'unknown-cpu'}/${os.cpus().length}/119days/M2-110-080`,
    hardware:{cpu:os.cpus()[0]?.model||null,logicalCores:os.cpus().length,node:process.versions.node},
    codeFingerprint:comparison.fingerprint(root,[...fs.readdirSync(root).filter(f=>f.endsWith('.js')),'work/measure_performance_guard.js','work/performance_comparison.js','work/build_purchase_limit_audit.js','data/performance-budgets.json']),
    dataFingerprint:comparison.fingerprint(root,files.map(f=>manifest.aliases[f]||f)),
    measurementScope:{initial:'JSON本文サイズ・解析（通信/ブラウザpaintは未計測）',startup:'起動時に読む全部の本文サイズ（計算用30本＋照合表・監視バナー・相場元データの鮮度・GemRate・PSA POP表示用シャード全部。シャードは上限）',search:'軽量インデックス固定検索',calculation:'本番計算・値一致',detail:'25件の率表示文字列。実DOM展開/描画は別の実画面試験で確認'},
    limits:budgets.maximum,errors,status:errors.length?'regression':'pass',llmCalls:0,codexCalls:0};
}
if(require.main===module){
  const result=measure(),historyFile=path.join(root,'data/performance-history.json');
  const history=fs.existsSync(historyFile)?JSON.parse(fs.readFileSync(historyFile,'utf8')):null;
  const next=comparison.append(history,result);
  fs.writeFileSync(historyFile,JSON.stringify(next));
  fs.writeFileSync(path.join(root,'data/performance-guard.json'),JSON.stringify(result));
  console.log(JSON.stringify(result));
  if(result.comparison.warnings.length)console.warn(`::warning::同条件の前回比性能悪化: ${result.comparison.warnings.join(', ')}`);
  if(result.fixedComparison.warnings.length)console.warn(`::warning::同条件の固定基準比性能悪化: ${result.fixedComparison.warnings.join(', ')}`);
  if(result.errors.length)process.exitCode=1;
}
module.exports={detailsStayLazy,violations,measure,withEvaluationDate,startupFiles};
