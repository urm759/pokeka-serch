const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto'), assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const specifiedUrl = 'https://urm759.github.io/pokeka-serch/?fee=10980&tx=0&tx7=0&psaTx=0&psaTx7=0&roi=20&psaMin=10000&psaMax=200000&sort=expectedProfit-desc&priceMax=25000&guide=70&cap=800000&lock=147&expProfit=0&expRoi=10&annual=40&maxShare=120000&batch=10&reserve=300000&sellFee=8&extraCost=0&psaPlan=standard&bb7=0&bb30=0&bb90=0&bbShops=0&locked=0&priceMin=0&buyLimitRatio=0&buybackDeduction=5&preset=combined&psa9RatioMin=70&psa9Aggregate=1&psa9Estimate=0&psa9Market=1&exitPolicy=both&buybackStores=all&selectedStores=&storeTravel=0&snkrFee=7&snkrShip=210&snkrOther=0&snkrTx7=0&snkrTx30=3&snkrProfit=0&snkrRoi=0&snkrAge=48&year2020=0&includeUnknownYear=0&profitBasis=auto&periodReference=1&psa9RatioMax=120&filterExpRoi=10&marketSearch=cap&marketCapMin=0&filterStressRoi=0&filterStressProfit=0';
function inputs() {
  const map = new Map();
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const attr = (text, key) => text.match(new RegExp(`\\b${key}="([^"]*)"`))?.[1];
  for (const match of html.matchAll(/<input\b([^>]*)>|<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
    const tag = match[1] || match[2], id = attr(tag, 'id'); if (!id) continue;
    const options = [...(match[3] || '').matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)];
    const selected = options.find(m => /(?:^|\s)selected\b/.test(m[1])) || options[0]; // not value="selected"
    map.set(id, {value:match[1] != null ? attr(tag, 'value') || '' : attr(selected?.[1] || '', 'value') || '',
      checked:/\bchecked\b/.test(tag), classList:{toggle(){}}, textContent:'',innerHTML:'',dataset:{}});
  }
  return map;
}
function load(appSource, at, options = {}) {
  const inputElements = inputs();
  const NativeDate = Date;
  class FixedDate extends NativeDate { constructor(...args) { super(...(args.length ? args : [at])); } static now() { return NativeDate.parse(at); } }
  let prefix = fs.readFileSync(path.join(__dirname, 'build_purchase_limit_audit.js'), 'utf8').split('const calculated = prepareCalculatedCards(state.cards);')[0];
  prefix = prefix.replace('const source = fs.readFileSync(path.join(root, "app.js"), "utf8");', `window.location={href:specifiedUrl};
    window.ReleaseYearFilter=require('../release-year-filter.js');window.CandidateVisibility=require('../candidate-visibility.js');window.PurchaseRatioModel=require('../purchase-ratio-model.js');window.ChallengeTier=require('../challenge-tier-model.js');
    window.DropGuardRecovery=require('../drop-guard-recovery.js');window.PurchaseMemoModel=require('../purchase-memo-model.js');
    const source=appSource;`);
  prefix = prefix.replace('getElementById: () => null', "getElementById: id => {if(!inputElements.has(id)) inputElements.set(id,{value:'',checked:false,classList:{toggle(){}},dataset:{}});return inputElements.get(id);}");
  prefix = prefix.replace(/  console,\r?\n/, '  Date:FixedDate,\n  console,\n');
  prefix = prefix.replace('state.fixedPriceReference =', `if (state.floorCalibration?.updatedAt > new Date(FixedDate.now()+9*3600000).toISOString().slice(0,10)
      || options.legacyForecast) state.floorCalibration = null;
    state.fixedPriceReference =`);
  const tail = `if(storage) { context.localStorage=storage; vm.runInContext("restoreQuickFilters()",context); }
    vm.runInContext("render=()=>{};updateUrl=()=>{};saveQuickFilters=()=>{};scheduleCatalogQueryLoad=()=>{};readUrl();syncFromUI();globalThis.searchApi={state,prepareCalculatedCards,searchProfitView,cardSearchExclusions,presetQualifications,searchProfitPanel:typeof searchProfitPanel==='function'?searchProfitPanel:null,purchaseExploration:typeof purchaseExploration==='function'?purchaseExploration:null,currentMarketView,cardEfficiency:typeof cardEfficiency==='function'?cardEfficiency:null,cardEfficiencyPanel:typeof cardEfficiencyPanel==='function'?cardEfficiencyPanel:null,profitOutcomeAudit:typeof profitOutcomeAudit==='function'?profitOutcomeAudit:null,profitOutcomeCsvFields:typeof profitOutcomeCsvFields==='function'?profitOutcomeCsvFields:null,saleReferenceShell:typeof saleReferenceShell==='function'?saleReferenceShell:null,computationKey,calculatedCardsForSearch,buildShareUrl,priceComparisonCells:typeof priceComparisonCells==='function'?priceComparisonCells:null,purchaseBelowCurrentCapReason:typeof purchaseBelowCurrentCapReason==='function'?purchaseBelowCurrentCapReason:null,sorters,buildSearchAudit};",context);
    vm.runInContext("Object.assign(searchApi,{psa9GuideView:typeof psa9GuideView==='function'?psa9GuideView:null,psa9GuideExclusion:typeof psa9GuideExclusion==='function'?psa9GuideExclusion:null,psa9GuideCsvFields:typeof psa9GuideCsvFields==='function'?psa9GuideCsvFields:null,cardEfficiencyCsvFields:typeof cardEfficiencyCsvFields==='function'?cardEfficiencyCsvFields:null,periodEfficiencyPanel,cardBuybackSupport,buybackSupportHtml,buybackSupportCsvFields,purchasePsa9Ratio,currentProfitGuide:typeof currentProfitGuide==='function'?currentProfitGuide:null,selectedLimitDisplay:typeof selectedLimitDisplay==='function'?selectedLimitDisplay:null,efficiencySummary:typeof efficiencySummary==='function'?efficiencySummary:null,efficiencySearchValue:typeof efficiencySearchValue==='function'?efficiencySearchValue:null});",context);
    vm.runInContext("Object.assign(searchApi,{candidateSearchResults:typeof candidateSearchResults==='function'?candidateSearchResults:null,candidateBoundaryBounds:typeof candidateBoundaryBounds==='function'?candidateBoundaryBounds:null,candidateBoundaryEvidence:typeof candidateBoundaryEvidence==='function'?candidateBoundaryEvidence:null,candidateBoundaryMatch:typeof candidateBoundaryMatch==='function'?candidateBoundaryMatch:null,persistExplicitSearchSettings,restoreQuickFilters});",context);
    vm.runInContext("Object.assign(searchApi,{challengeTierCandidate:typeof challengeTierCandidate==='function'?challengeTierCandidate:null,stockWatchBadge:typeof stockWatchBadge==='function'?stockWatchBadge:null,computeCardSearchExclusions,resultSorter,getPsaPlanSummary:()=>els.psaPlanSummary.textContent});",context);
    context.searchApi.psa9LossReference = vm.runInContext("typeof psa9LossReference==='function' ? psa9LossReference : null",context);
    context.searchApi.threeLineLimits = vm.runInContext("typeof threeLineLimits==='function' ? threeLineLimits : null",context);
    context.searchApi.dropGuardFairPrice = vm.runInContext("typeof dropGuardFairPrice==='function' ? dropGuardFairPrice : null",context);
    context.searchApi.buybackReference = vm.runInContext("typeof buybackReference==='function' ? buybackReference : null",context);
    context.searchApi.dropGuardHolds = vm.runInContext("typeof dropGuardHolds==='function' ? dropGuardHolds : null",context);
    vm.runInContext("Object.assign(searchApi,{candidateMedianEvidence:typeof candidateMedianEvidence==='function'?candidateMedianEvidence:null,storeNearCapPct:typeof STORE_NEAR_CAP_PCT==='number'?STORE_NEAR_CAP_PCT:null});",context);
    vm.runInContext("Object.assign(searchApi,{candidateSoldOutBasis:typeof candidateSoldOutBasis==='function'?candidateSoldOutBasis:null,candidateConditionMargin:typeof candidateConditionMargin==='function'?candidateConditionMargin:null,candidateEntryView:typeof candidateEntryView==='function'?candidateEntryView:null});",context);
    vm.runInContext("Object.assign(searchApi,{profitAlternative:typeof profitAlternative==='function'?profitAlternative:null,sheetStressLine:typeof sheetStressLine==='function'?sheetStressLine:null,publishedSheetPlans:typeof publishedSheetPlans==='function'?publishedSheetPlans:null,marketplaceFallbackState:typeof marketplaceFallbackState==='function'?marketplaceFallbackState:null,storeBuybackExitUsable:typeof storeBuybackExitUsable==='function'?storeBuybackExitUsable:null,hasCardMismatchSignal:typeof hasCardMismatchSignal==='function'?hasCardMismatchSignal:null});",context);
    context.searchApi.buildReturnPeriodTrial = vm.runInContext("typeof buildReturnPeriodTrial === 'function' ? buildReturnPeriodTrial : null",context);
    return context.searchApi;`;
  prefix=prefix.replace('state.psaPopulation = sourceFiles.psa.cards || {};',`state.psaPopulation = sourceFiles.psa.cards || {};
    state.psaSpecificationHeld=sourceFiles.psa.specificationHeld || {};
    state.buybackPostingCoverage=read('data/buyback-posting-coverage.json');
    state.psa10PeriodSummary=read('data/psa10-period-summary.json');
    if ('dropGuardThresholds' in state) state.dropGuardThresholds=read('data/drop-guard-thresholds.json');
    if ('dropGuardRecoveryRecent' in state) state.dropGuardRecoveryRecent=read('data/drop-guard-recovery-recent.json');
    state.buybackObservationSummary=read('data/buyback-observation-summary.json');`);
  const missing=[],cache=new Map();
  const psaServices = options.psaServices == null ? null : Buffer.from(JSON.stringify(options.psaServices));
  const historical=file=>{
    const relative=path.relative(ROOT,String(file)).replace(/\\/g,'/');
    if (relative === 'data/psa-japan-services.json' && psaServices) return psaServices;
    if(options.dataDirectory && relative.startsWith('data/')) {
      if(!cache.has(relative)) {
        const saved=path.join(options.dataDirectory,relative);
        if(fs.existsSync(saved))cache.set(relative,fs.readFileSync(saved));
        else {cache.set(relative,false);missing.push(relative);}
      }
      return cache.get(relative);
    }
    if(!options.dataRef || !relative.startsWith('data/')) return null;
    if(!cache.has(relative)) {
      try {cache.set(relative,execFileSync('git',['show',`${options.dataRef}:${relative}`],{cwd:ROOT,maxBuffer:64000000,stdio:['ignore','pipe','pipe']}));}
      catch {cache.set(relative,false);missing.push(relative);}
    }
    return cache.get(relative);
  };
  const dataFs={...fs,existsSync:file=>{const value=historical(file);return value===null?fs.existsSync(file):value!==false;},
    readFileSync:(file,encoding)=>{const value=historical(file);if(value===false)throw Error(`Historical input missing: ${file}`);return value===null?fs.readFileSync(file,encoding):encoding?value.toString(encoding):value;}};
  const modelCache=new Map();
  const clockModels=new Set(['decision-model.js','current-market-model.js','market-analysis.js','exploration-metrics.js','psa10-listing-counts.js','price-integrity.js','limit-display-model.js','snkr-raw-flip-model.js']);
  const auditRequire=name=>{
    if(['fs','node:fs'].includes(name))return dataFs;
    if(options.explorationMetrics && /exploration-metrics/.test(name))return options.explorationMetrics;
    if(options.fixedModelClock !== false && clockModels.has(path.basename(name))) {
      const file=path.join(ROOT,path.basename(name));
      if(!modelCache.has(file)) {
        const module={exports:{}};modelCache.set(file,module);
        const source = path.basename(file) === 'decision-model.js' && options.decisionModelSource || fs.readFileSync(file,'utf8');
        vm.runInNewContext(source,{module,exports:module.exports,require:auditRequire,Date:FixedDate,URL,URLSearchParams,console},{filename:file});
      }
      return modelCache.get(file).exports;
    }
    return require(name);
  };
  const api=new Function('require','__dirname','appSource','specifiedUrl','inputElements','FixedDate','process','storage','options', prefix + tail)(auditRequire,__dirname,appSource,options.url || specifiedUrl,inputElements,FixedDate,{env:{}},options.storage,options);
  api.missingHistoricalInputs=missing;
  return api;
}
function build() {
  const at = new Date().toISOString();
  const beforeSource = execFileSync('git', ['show','7efb1da4:app.js'], {cwd:ROOT,encoding:'utf8',maxBuffer:10000000});
  const afterSource = fs.readFileSync(path.join(ROOT,'app.js'),'utf8');
  const before=load(beforeSource,at,{legacyForecast:true}),after=load(afterSource,at,{legacyForecast:true});
  for(const api of [before,after]) {
    assert.equal(api.state.fee,10980);assert.equal(api.state.saleFeeRate,8);assert.equal(api.state.buybackDeductionRate,5);
    assert.equal(api.state.exitPolicy,'both');assert.equal(api.state.lockDays,147);assert.equal(api.state.minRoi,20);
  }
  const oldCards=before.prepareCalculatedCards(before.state.cards),newCards=after.prepareCalculatedCards(after.state.cards);
  const digest = cards => crypto.createHash('sha256').update(JSON.stringify(cards.map(c=>[c.id,c.buyLimits,c.purchaseDecision]))).digest('hex');
  assert.equal(digest(oldCards),digest(newCards),'limits/GO must not change under the same data/settings/time');
  const final = (api,cards) => cards.filter(c=>!api.cardSearchExclusions(c).length);
  const oldFinal=final(before,oldCards),newFinal=final(after,newCards);
  for(const card of newFinal) assert(after.searchProfitView(card).psa10Roi >= 20,'20% filter and result must agree');
  const example = newCards.find(c=>c.id==='pk-17457');
  const oldExample=oldCards.find(c=>c.id===example.id);
  const variants={};
  for(const basis of ['limit','store','current']) {after.state.profitSearchBasis=basis;variants[basis]=after.searchProfitView(example);}
  after.state.profitSearchBasis='auto';
  const specifiedFee = Number(new URL(specifiedUrl).searchParams.get('fee'));
  const plainCalculation = price => ({purchasePrice:price,psa10Price:33000,net:30360,fee:specifiedFee,
    profit:30360-price-specifiedFee,psa10Roi:(30360-price-specifiedFee)/(price+specifiedFee)*100});
  const privateFields=new Set(['cap','locked','reserve','maxShare','batch']);
  const report={version:1,referenceCommit:'7efb1da4',at,checkedUrlHash:crypto.createHash('sha256').update(specifiedUrl).digest('hex'),
    parameters:Object.fromEntries([...new URL(specifiedUrl).searchParams].filter(([key])=>!privateFields.has(key))),
    privacyNote:'指定URLをそのまま検証。資金設定の数値は公開監査に転載せず、検証URLのハッシュだけ保存。',
    calculationUnchanged:true,calculationHash:digest(newCards),catalog:newCards.length,
    before:{final:oldFinal.length,ids:oldFinal.map(c=>c.id)},after:{final:newFinal.length,ids:newFinal.map(c=>c.id)},
    gained:newFinal.filter(c=>!oldFinal.some(o=>o.id===c.id)).map(c=>c.id),lost:oldFinal.filter(c=>!newFinal.some(o=>o.id===c.id)).map(c=>c.id),
    example:{id:example.id,name:example.name,oldFilter:before.searchProfitView(oldExample),oldDetail:{purchasePrice:oldExample.price,psa10Roi:oldExample.roi},
      unified:variants,exclusions:after.cardSearchExclusions(example)},
    marketplaceExample:[plainCalculation(9000),plainCalculation(19000)],
    audit:after.buildSearchAudit(newCards),browserVerification:'この監査はNodeによる同一データの計算・候補照合。実画面の別時点計測は data/exploration-browser-validation.json を参照し、定期取得の実証とは区別する。',
    newSourceAcquisitionCards:0,newlyAnalyzableCards:0};
  fs.writeFileSync(path.join(ROOT,'data/search-profit-consistency-audit.json'),JSON.stringify(report));
  console.log(JSON.stringify({catalog:report.catalog,before:report.before.final,after:report.after.final,limitsUnchanged:true,
    example:report.example,marketplaceExample:report.marketplaceExample}));
  return report;
}
// Check current browser inputs against the digest's uncompressed inputs. The historical
// 7efb1da4 migration audit above remains a separate, unchanged comparison.
function checkDailyShops(at = new Date().toISOString(), options = {}) {
  const {project} = require('./build_ui_data');
  const codec = require('../ui-data-codec');
  const {cardFacts} = require('./profile_candidate_evidence');
  const {digestPurchase} = require('./build_daily_digest');
  const source = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const search = load(source, at, options), digest = load(source, at, options);
  const ids = new Set();
  for (const id of ['cardlabo', 'fukufuku']) {
    const key = id + 'Stock', name = id + '-stock-summary';
    const original = {cards:digest.state[key]};
    for (const cardId of Object.keys(original.cards)) ids.add(cardId);
    search.state[key] = codec.decode(codec.encode(project(name, original), {version:2})).cards;
  }
  const selected = api => api.state.cards.filter(c => ids.has(c.id));
  const browser = search.prepareCalculatedCards(selected(search));
  const reports = digest.prepareCalculatedCards(selected(digest));
  let purchases = 0;
  for (const [i, card] of browser.entries()) {
    const row = reports[i];
    assert.equal(card.id, row.id);
    assert.deepEqual(JSON.stringify(card.priceAggregation), JSON.stringify(row.priceAggregation), card.id);
    assert.equal(JSON.stringify(search.cardSearchExclusions(card)), JSON.stringify(digest.cardSearchExclusions(row)), card.id);
    assert.equal(JSON.stringify(search.searchProfitView(card)), JSON.stringify(digest.searchProfitView(row)), card.id);
    const metrics = cardFacts(digest, row), purchase = digestPurchase({metrics});
    assert.equal(purchase.buy, card.currentStoreOffer?.value ?? null, card.id);
    assert.equal(metrics.purchase?.url, card.currentStoreOffer?.url, card.id);
    if (['カードラボ','福福トレカ通販'].includes(metrics.purchase?.source)) purchases++;
  }
  return {checked:browser.length, purchases};
}
module.exports={load,build,specifiedUrl,checkDailyShops};
if(require.main===module) {
  if (process.argv.includes('--daily-shops')) console.log(JSON.stringify(checkDailyShops()));
  else build();
}
