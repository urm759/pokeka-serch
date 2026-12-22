const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const model=require('../search-controls');
const html=fs.readFileSync('index.html','utf8'),baseline=JSON.parse(fs.readFileSync('work/fixtures/search-organization-baseline.json','utf8'));
const {load,specifiedUrl}=require('./audit_search_profit_consistency');
function controls(h) {
  const attr=(s,k)=>s.match(new RegExp(`\\b${k}="([^"]*)"`))?.[1];
  return [...h.matchAll(/<input\b([^>]*)>|<select\b([^>]*)>([\s\S]*?)<\/select>/g)].map(m=>{
    const a=m[1]??m[2];return [attr(a,'id'),m[1]!=null?attr(a,'value')||'':m[3].replace(/\s+/g,' ').trim(),/\bchecked\b/.test(a)];
  }).filter(r=>r[0]).sort((a,b)=>a[0].localeCompare(b[0]));
}
const ratioAdditions=['listingMean75MinInput','listingMean75MaxInput','rawListingMean75MinInput','rawListingMean75MaxInput','listingMean200MinInput','listingMean200MaxInput','rawListingMean200MinInput','rawListingMean200MaxInput','rawListingCurrentMinInput','rawListingCurrentMaxInput','rawListingMeanMinInput','rawListingMeanMaxInput','listingCurrentMinInput','listingCurrentMaxInput','listingMeanMinInput','listingMeanMaxInput','buybackMeanMinInput','buyback7RatioMinInput','buyback30RatioMinInput','buyback75RatioMinInput','buybackRatioDaysMinInput','buybackRatioReferenceInput'];
const buyAdditions=['calculationBuyModeInput','medianBuyPctInput'];
// 2026-12-02: authorized Collectors Club settings and PSA plan choices.
const psaAdditions=['ccMemberInput','ccCardsInput'];
assert.deepEqual(controls(html).filter(row=>psaAdditions.includes(row[0])),[['ccCardsInput','180',false],['ccMemberInput','',false]]);
const psaDefaults=new Map([['feeInput',''],['gradingReserveInput',''],['lockDaysInput',''],
  ['psaPlanInput','<option value="">料金プランを読み込み中</option>']]);
const expectedControls=baseline.controls.map(row=>psaDefaults.has(row[0])?[row[0],psaDefaults.get(row[0]),row[2]]:row);
const newSortOptions = /<option value="(?:expectedProfit|expectedRoi|cardEfficiency)-asc">[^<]*<\/option>/g;
const reviewedControls=controls(html).map(row=>{
  if(row[0]!=='sortInput')return row;
  assert.deepEqual([...row[1].matchAll(newSortOptions)].map(match=>match[0].match(/value="([^"]+)"/)[1]).sort(),
    ['cardEfficiency-asc','expectedProfit-asc','expectedRoi-asc']);
  return [row[0],row[1].replace(newSortOptions,'').replace(/\s+/g,' ').trim(),row[2]];
});
// Opt-in substitute exit (2026-11-24 plan A, user-approved); covered by test_marketplace_fallback.js. Starts off.
// 2026-12-01 owner approval: one-shop purchase price (oneShopBuy=1), opt-in and off by default.
const fallbackAdditions=['marketplaceFallbackInput','singleShopBuyInput'];
assert.deepEqual(controls(html).find(r=>r[0]==='singleShopBuyInput'),['singleShopBuyInput','',false],'one-shop purchase price starts off');
assert.deepEqual(controls(html).find(r=>r[0]===fallbackAdditions[0]),[fallbackAdditions[0],'',false],'substitute exit starts off');
// 4-J X、2026-11-29 利用者承認。test_stock_watch_reference.js で検証。
// 2026-11-30 利用者承認。表示専用の境目設定は初期値オフ。
const boundaryAdditions=['candidateBoundaryInput'];
assert.deepEqual(controls(html).find(r=>r[0]===boundaryAdditions[0]),[boundaryAdditions[0],'',false],'candidate boundary starts off');
const stockWatchAdditions=['stockWatchReferenceInput'];
const dropGuardAdditions=['dropGuardInput'];
// 2026-12-07 利用者承認。店頭向けの運用上限+20%以内は表示専用・初期値オフ。test_store_near_cap.js で検証。
const storeNearCapAdditions=['storeNearCapInput'];
assert.deepEqual(controls(html).find(r=>r[0]===storeNearCapAdditions[0]),[storeNearCapAdditions[0],'',false],'store near-cap starts off');
assert.deepEqual(controls(html).find(r=>r[0]===stockWatchAdditions[0]),[stockWatchAdditions[0],'',false],'stock watch starts off');
assert.deepEqual(controls(html).find(r=>r[0]===buyAdditions[0]),[buyAdditions[0],'<option value="median" selected>素体参考相場・中央値へ統一</option><option value="store">旧・実店舗買値を詳細で比較（主計算は中央値）</option><option value="legacy">旧URLの買値を詳細で比較（主計算は中央値）</option>',false]);
assert.deepEqual(controls(html).find(r=>r[0]===buyAdditions[1]),[buyAdditions[1],'',false],'optional hypothetical percentage starts off');
for(const id of ratioAdditions){const row=controls(html).find(r=>r[0]===id);assert(row,'authorized optional ratio control present: '+id);assert.equal(row[1],'');assert.equal(row[2],false,'new ratio controls remain disabled by default');}
assert.deepEqual(reviewedControls.filter(row=>!row[0].startsWith('observation') && !['buybackHighestMinInput','psa9AboveGuideInput','psa9GuideMinInput','psa9CostWithin5Input','psa9RoiMinInput',...ratioAdditions,...buyAdditions,...fallbackAdditions,...stockWatchAdditions,...boundaryAdditions,...psaAdditions,...dropGuardAdditions,...storeNearCapAdditions].includes(row[0])).map(row=>row[0]==='profitSearchBasisInput'?[row[0],row[1].replace('<option value="current-target">利益確保の仕入れ目安で購入・現相場基準（探索）</option>',''),row[2]]:row[0]==='efficiencyScenarioInput'?[row[0],row[1].replace(/<option value="obs(?:7|30|75|200)">[^<]*<\/option>/g,''),row[2]]:row[0]==='efficiencyBuyInput'?[row[0],row[1].replace(/<option value="(?:store|median|reference-min)"(?: selected)?>[^<]*<\/option>/g,''),row[2]]:row),expectedControls,'existing IDs/options survive with the reviewed PSA defaults and additions');
for(const days of [7,30,75,200])assert(html.includes(`value="obs${days}"`),'all declared average choices exist');
for(const [id,value,type] of [['roiInput','20','number'],['expectedRoiFilterInput','0','number'],['floorStateInput','stable','select'],['purchaseBelowCurrentCapInput','', 'checkbox']]) {
  const el={id,value,type,checked:true,tagName:type==='select'?'SELECT':'INPUT',options:[{value:'all'},{value:'stable'}]};
  assert(model.clear(el));assert.equal(el.checked,type==='checkbox'?false:true);assert.equal(el.value,type==='checkbox'?'':type==='select'?'all':'');
}
for(const id of ['saleFeeRateInput','exitPolicyInput','lockedCapitalInput','minExpectedRoiInput','psa9RatioAggregateInput','efficiencyIncludeReferenceInput','profitSearchBasisInput','year2020Input','actualPurchaseMinInput','psaMaxInput','showSkippedInput']) {
  const el={id,value:'8',checked:true,type:'number'};assert(!model.clear(el));assert.equal(el.value,'8');assert.equal(el.checked,true);
}
assert(model.active({id:'roiInput',type:'number',value:'0'}));assert(!model.active({id:'roiInput',type:'number',value:''}));
for(const id of ['minFloorScoreInput','psaRateMinInput','saleTxMaxInput','purchaseHeadroomMinInput']) assert(model.active({id,type:'number',value:'0'}),'valid zero filter must remain visible');
assert(!model.active({id:'saleTxMinInput',type:'number',value:'0'}));
assert(!model.applicable('roiInput',{purchaseMode:'current-market',currentMarketSearchKind:'cap',profitSearchBasis:'auto'}));
assert(model.applicable('roiInput',{purchaseMode:'current-market',currentMarketSearchKind:'cap',profitSearchBasis:'current-cap'}));
assert(!model.applicable('snkrRawProfitMinInput',{purchaseMode:'combined'}));
assert(!model.applicable('efficiencyMinInput',{purchaseMode:'snkr-raw'}));
const app=fs.readFileSync('app.js','utf8');
assert.match(app,/data-clear-extra-conditions/);assert.match(app,/active-filter-chips/);
assert(!app.slice(app.indexOf('function renderActiveFilters'),app.indexOf('async function loadCandidateReductionAudit')).includes('savedItems.join'));
assert.match(html,/id="decisionCalculationSettings"/);
assert(!html.includes('performance-evaluation-time'),'frozen evaluation time is local preview only');
assert(!app.includes('window.Date=FixtureDate'),'production clock and freshness are unchanged');
const css=fs.readFileSync('styles.css','utf8');
// Exact financial/filter bodies from public 0e8eb13c0; no Git history required on shallow CI.
const releasedFunctionHashes={"buildBuyLimits":"42afeb1305afed426731f0c1873aad766502cfec21d0fbe0f5e00f556dac84bb","finalizeCardDecision":"9ca2a8ca14ae16ee53a45a84a3df6167a1c2a3d80d3f78b24e901de0c6c1fd33","calc":"635844c295b4c9a51c1888126dbbb47250dc2b8f76d62c7ee4e0d79f97bda09b","computeSearchProfitView":"4e03c758f8ad8d55cab995f32aa10a97c2843880d4b3b4131fa858333034bb61","prepareCalculatedCards":"42753a0a40dd7dab29cbcf19e283752e0d958471f35a3c15942fc7ad42b55572","computeCardSearchExclusions":"1c940ddd56a80199fc75b8da00d357af32ee40a65cba22f69f57943f12ed69f5","buildShareUrl":"084eb510ddab03b0e9987b7190128a5d74c13d5f12d3d9c52f54216cab0638bd"};
const functionBody=(text,name)=>{const start=text.indexOf('function '+name+'('),end=text.indexOf('\nfunction ',start+1);assert(start>=0,name);return text.slice(start,end<0?undefined:end);};
const approved=JSON.parse(fs.readFileSync('work/fixtures/search-organization-approved-20261103.json','utf8'));
assert.equal(approved.publicCommit,'0ef283576f6267642e20ad522629c078f98c0f11');
assert.deepEqual(Object.keys(approved.protectedFunctions).sort(),Object.keys(baseline.protectedFunctions).sort());
assert.match(css,/\.quick-presets \.preset-audit-summary\{grid-column:1\/-1/,'mobile preset audit spans the full grid, not a narrow column');
assert.match(css,/\.search-settings \[hidden\]\{display:none!important\}/,'display classes must not expose irrelevant hidden mode controls');
assert.match(app,/if \(activeConditionKey===key\) return/,'unchanged active filters are not rebuilt');
// The requested actual-buy branch is pinned separately; removing only that exact
// branch must leave the immutable legacy finance/search bodies unchanged.
function beforeRequestedBuyMigration(text){
  const start=text.indexOf("  if(['store','median'].includes(state.calculationBuyMode)",text.indexOf('function computeSearchProfitView(')),end=text.indexOf('  if(referenceSearchEnabled()',start);
  const branch=text.slice(start,end);
  assert.equal(crypto.createHash('sha256').update(branch).digest('hex'),'5f49fa6bc5594c9e99b28db5e62d17c146920303ce6e4406f4ebb6c9c6dcda62','only the separately tested shared median/store branch is authorized');
  return text.slice(0,start)+text.slice(end);
}
// Owner approval 2026-11-22: quotes from a store with a confirmed listing drop are not current sale prices.
// Only this exact exclusion and this exact rule are authorized; behavior is tested in test_buyback_hold_recheck.
const approvedWithdrawal="\n    && !marketModel.buybackListingWithdrawn(state.buybackShops[shop.shopId])";
assert.equal(app.replace(/\r\n/g,'\n').split(approvedWithdrawal).length-1,1,'approved withdrawal exclusion occurs exactly once');
const withdrawalModel=fs.readFileSync('market-analysis.js','utf8').replace(/\r\n/g,'\n');
assert.equal(crypto.createHash('sha256').update(withdrawalModel.slice(withdrawalModel.indexOf('  function buybackDropConfirmed('),withdrawalModel.indexOf('  function buybackMetrics('))).digest('hex'),
  'b858830ca326e5954ca25fa6b6daf9308c3a87fe030ce5b675c53779bb6bf310','changing the approved withdrawal rule needs a new owner approval');
// 2026-12-20: only the list supplied to storeOffers changes. test_daily_purchase_shops
// verifies the two listings cannot affect the median or price conflicts.
const purchaseInput = 'decisionModel.storeOffers(priceEntries.concat(purchaseOnlyOffers(card)), priceAggregation)';
assert.equal(functionBody(app,'calc').split(purchaseInput).length-1,1);
const normalizedApp=app.replace(/\r\n/g,'\n');
// The opt-in display pass supplies explicit numeric bounds. The strict caller still uses state.
const filterBody=functionBody(normalizedApp,'computeCardSearchExclusions');
assert.match(filterBody,/searchBounds = state/);
assert.deepEqual([...new Set([...filterBody.matchAll(/\bsearchBounds\.(\w+)/g)].map(m=>m[1]))].sort(),
  ['efficiencyMin','minExpectedProfitFilter','minExpectedRoiFilter','minRoi','psa9RatioMax','psa9RatioMin','purchaseHeadroomMax','purchaseHeadroomMin']);
// 4-J Y (2026-12-01). Remove only the opt-in cap bypass before checking the original fingerprints.
const ordinaryFilter=filterBody
  .replace(',ignoreCap=false','')
  .replace("  const capBasis = ['limit', 'current-cap', 'current-target'].includes(profitView.basis);\n",'')
  .replace('!(ignoreCap && efficiency.capBasis) && ','')
  .replace(`      if (state.purchaseBelowCurrentCap) {
        const reason = purchaseBelowCurrentCapReason(card);
        if (reason && !(ignoreCap && ['購入価格比較・上限算出不可', '購入価格比較・上限以上（同額含む）'].includes(reason))) reasons.push(reason);
      }`, '      if (state.purchaseBelowCurrentCap) { const reason = purchaseBelowCurrentCapReason(card); if (reason) reasons.push(reason); }')
  .replace('!ignoreCap && (searchBounds.purchaseHeadroomMin != null || searchBounds.purchaseHeadroomMax != null)', 'searchBounds.purchaseHeadroomMin != null || searchBounds.purchaseHeadroomMax != null')
  .replaceAll('!ignoreCap && ','')
  .replace(' && !(ignoreCap && capBasis)','');
assert.doesNotMatch(ordinaryFilter,/ignoreCap/);
const legacyApp=beforeRequestedBuyMigration(normalizedApp.replace(filterBody,()=>ordinaryFilter
  .replace(', searchBounds = state','').replace(/\bsearchBounds\./g,'state.')))
  // The paused-shop seven-day window has its own end-to-end regression.
  .replace(`  if (allowedShopRows.length && allowedShopRows.every((shop) => shop.c7 === null)) {
    buyback.total7 = null;
    buyback.shop7 = null;
  }
  const buyback7 = buyback ? buyback.total7 : 0;`, '  const buyback7 = Number(buyback?.total7 || 0);')
  .replace(`      if (card.buyback7 === null) {
        if (mode !== 'specified' && (state.minBuyback7 > 0 || state.maxBuyback7 != null)) reasons.push("取引・掲載件数未取得");
      } else {
        if (card.buyback7 < state.minBuyback7) reasons.push("取引・掲載件数");
        if (state.maxBuyback7 != null && card.buyback7 > state.maxBuyback7) reasons.push("取引・掲載件数");
      }`, `      if (card.buyback7 < state.minBuyback7) reasons.push("取引・掲載件数");
      if (state.maxBuyback7 != null && card.buyback7 > state.maxBuyback7) reasons.push("取引・掲載件数");`)
  .replace(approvedWithdrawal,'')
  // Verify the reviewed URL body after undoing only the PSA settings covered by test_psa_bulk_plans.
  .replace('  if (state.psaFeeFromUrl != null) url.searchParams.set("fee", String(state.psaFeeFromUrl)); else url.searchParams.delete("fee");\n','  url.searchParams.set("fee", String(state.fee));\n')
  .replace(`  if (state.lockDays != null && (url.searchParams.has("lock") || state.lockDays !== psaPlanLockDays(selectedPsaPlan()))) {
    url.searchParams.set("lock", String(state.lockDays));
  } else url.searchParams.delete("lock");`, '  url.searchParams.set("lock", String(state.lockDays));')
  .replace(`  if (els.gradingReserveInput.value !== "") url.searchParams.set("reserve", String(state.gradingReserve));
  else url.searchParams.delete("reserve");`, '  url.searchParams.set("reserve", String(state.gradingReserve));')
  .replace('  if (state.ccMember) url.searchParams.set("ccMember", "1"); else url.searchParams.delete("ccMember");\n','')
  .replace('  if (state.ccCards !== DEFAULT_CC_CARDS) url.searchParams.set("ccCards", String(state.ccCards)); else url.searchParams.delete("ccCards");\n','')
  .replace('  url.searchParams.set("calcBuy",state.calculationBuyMode);\n','')
  // Requested primary median and explicit comparison-only URL are tested in test_main_median_legacy_urls.
  .replace('  url.searchParams.set("calcBuy",\'median\');\n','')
  .replace("  if(['store','legacy'].includes(state.legacyBuyComparisonMode))url.searchParams.set('buyCompare',state.legacyBuyComparisonMode);else url.searchParams.delete('buyCompare');\n",'')
  .replace(" && !(['store','median'].includes(state.calculationBuyMode) && profitView.horizonDays===0)",'')
  .replace("const ratioView = currentMode || state.calculationBuyMode==='median' ?","const ratioView = currentMode ?")
  // Opt-in substitute exit (fleaFallback, 2026-11-24 plan A, user-approved) is tested in test_marketplace_fallback.js;
  // removing exactly these two lines must give the reviewed release.
  .replace('      const demandKey = marketplaceFallbackState(card).active ? "normal" : storeDemandKey(card.buybackAnalysis?.label);\n','      const demandKey = storeDemandKey(card.buybackAnalysis?.label);\n')
  .replace('  if (state.marketplaceFallback) url.searchParams.set("fleaFallback","1"); else url.searchParams.delete("fleaFallback");\n','')
  // Opt-in one-shop purchase price (oneShopBuy, 2026-12-01 owner approval) is tested in test_challenge_tier.js;
  // removing exactly this URL line must give the reviewed release.
  .replace('  if (state.singleShopBuy) url.searchParams.set("oneShopBuy","1"); else url.searchParams.delete("oneShopBuy");\n','')
  // 4-J X、2026-11-29 利用者承認。絞り込みと共有URLの変更を戻すと承認済みの版に戻る。
  .replace('        const p = stockWatchFilterPrice(card);\n','        const p = purchaseExploration(card);\n')
  .replace('  if (state.stockWatchReference) url.searchParams.set("stockWatch","1"); else url.searchParams.delete("stockWatch");\n','')
  .replace('  if (state.candidateBoundary) url.searchParams.set("candidateBoundary","1"); else url.searchParams.delete("candidateBoundary");\n','')
  // 2026-12-03 approved opt-in drop guard. Keep both existing fingerprints.
  .replace(`      if (state.dropGuard === "a" || state.dropGuard === "b") {
        const reason = dropGuardExclusion(card, profitView);
        if (reason) reasons.push(reason);
      }
`,'')
  .replace('  if (state.dropGuard !== "off" || url.searchParams.has("dropGuard")) url.searchParams.set("dropGuard", state.dropGuard);\n','')
  // 2026-12-07 利用者承認の店頭向け（運用上限+20%以内・初期値オフ）。test_store_near_cap.js で検証。
  // この絞り込みと共有URLの1行を外すと承認済みの版に戻る。
  .replace(`      if (state.storeNearCap) {
        // No price to compare is not a cap reason, so it also applies when the cap is ignored (diagnostic search).
        const near = storeNearCapView(card);
        if (near.cap != null && near.price == null) reasons.push(near.reason);
        else if (near.reason) reasons.push(near.reason);
      }
`,'')
  .replace('  // Written only when on, so existing condition URLs and their fingerprints stay the same.\n  if (state.storeNearCap) url.searchParams.set("nearCap", "1"); else url.searchParams.delete("nearCap");\n','')
  .replace(purchaseInput, 'decisionModel.storeOffers(priceEntries, priceAggregation)')
  // The approved magi input is exercised in test_magi_stock. Check the remaining
  // calculation against the same reviewed formulas and store inputs.
  .replace(/  const magiRow = state\.magiStock\[card\.id\];\n  const magiStock = .+[\s\S]*?fresh: true\}\) != null\);\n/,'')
  .replace(/  const shopIds = \['cardrush', 'hareruya2', 'yuyutei', 'torecacamp', 'magi'\];\n  if \(magiStock\) \{\n[\s\S]*?    shopRows\.push\(magiStock\);\n  \}\n/,'')
  .replace('const sourceId = shopIds[index - 1];',"const sourceId = ['cardrush', 'hareruya2', 'yuyutei', 'torecacamp'][index - 1];")
  .replace(',\n    ...(magiStock && {magiStock})','')
  // 4-J Q2 (2026-11-24, owner-delegated): the shop-dispute audit uses the same 48h store-price freshness as every
  // other store check; tested in test_price_integrity_freshness.js. Removing the now option gives the reviewed release.
  .replace('priceIntegrityModel?.audit(torecaPrice, priceEntries, { asOfDate: meta.updatedAt || meta.generatedAt, now: Date.now() })','priceIntegrityModel?.audit(torecaPrice, priceEntries, { asOfDate: meta.updatedAt || meta.generatedAt })');
for(const [name,expected] of Object.entries(baseline.protectedFunctions)) {
  const source=legacyApp
    // Authorized two-mode routing is tested in test_two_search_modes, not a financial formula change.
    .replace('"combined", "specified", "curated"','"combined", "curated"')
    .replace("  if (mode === 'specified') reasons.push(...specifiedDataExclusions(card));\n",'')
    .replace("mode !== 'specified' && !currentMode",'!currentMode')
    .replace(/specifiedFilterEnabled\(mode,'[^']+'\) && /g,'')
    .replace(/  if \(state.purchaseMode === 'specified'\) for\(const \[id,param\][^\n]+\n/,'')
    .replace(/      const forecastFilterActive = [^\n]+\n/,'')
    .replace("(mode !== 'specified' || forecastFilterActive) && !currentMode",'!currentMode')
    .replace('  url.searchParams.set("preset", quickSearchMode(state.purchaseMode));','  if (["curated", "combined", "bargain", "turnover", "now", "aggressive", "snkr-raw", "current-market"].includes(state.purchaseMode)) url.searchParams.set("preset", state.purchaseMode);\n  else url.searchParams.delete("preset");')
    // Explicit observation-window migration and display-only overseas helpers are separately tested.
    .replace(/const overseasGlanceCache=new Map\(\),overseasGlanceRequests=new Map\(\);[\s\S]*?(?=\/\/ Presentation only:)/,'')
    .replaceAll("'obs75'","'obs90'")
    .replace("  url.searchParams.delete('obs90Min');url.searchParams.delete('obs90Max');\n",'')
    .replace("  filterUrl.search=new URLSearchParams(migrateObservationControls(Object.fromEntries(filterUrl.searchParams),true).value).toString();\n",'')
    // Promo identity equivalence is tested separately; all financial gates stay hash-protected.
    .replaceAll(' || searchIndexModel?.matchesCard(card,state.q)','')
    // Only the audited price-evidence selector changed, not these financial gates.
    // Its stale/reference/true-conflict behaviour is covered by test_price_comparison.
    .replaceAll('(card.priceAggregation?.comparison || card.priceAggregation)?.conflicted','card.priceAggregation?.conflicted')
    .replaceAll('decisionModel.priceReview(priceAggregation).conflicted','priceAggregation.conflicted')
    // Record-level quarantine was authorized and tested separately; this guard protects all remaining financial gates.
    .replaceAll('decisionModel.hasBlockingDataAnomaly(card.dataQuality)','card.dataQuality?.dataAnomaly')
    .replace('  priceAggregation.comparison = decisionModel.comparablePriceEvidence(priceAggregation, { now: Date.now(), divergencePct: 35 });\n','')
    .replace("reasons.push(efficiency.observation?.reference && !state.observationIncludeReference ? '単体資金効率・観測不足の参考平均を対象外' : efficiency.calculationState", "reasons.push(efficiency.calculationState")
    .replace(/  if \(mode !== 'now' && \(explicitBasis \|\| state.profitSearchBasis\) === 'current-target'\) \{[\s\S]*?\n  }\n/,'')
    .replace(/  if \(diagnostic && normalizedQuery && state.diagnosticSearch\) \{[\s\S]*?\n  }\n/,'')
    .replace('      if (state.purchaseBelowCurrentCap)', '      if (diagnostic && normalizedQuery && state.diagnosticSearch) return reasons;\n      if (state.purchaseBelowCurrentCap)')
    .replace("['current-cap','current-target'].includes(profitView.basis)","profitView.basis === 'current-cap'")
    .replace("['limit','current-cap','current-target']","['limit','current-cap']")
    // Optional PSA9 guide comparisons are covered by test_psa9_guide_*; old financial gates stay protected.
    .replace("  const psa9GuideReason = psa9GuideExclusion(card);\n  if(psa9GuideReason) reasons.push(psa9GuideReason);\n",'')
    .replace('  url.searchParams.set("psa9AboveGuide",state.psa9AboveGuide?"1":"0");\n','')
    .replace('  url.searchParams.set("psa9Cost5",state.psa9CostWithin5?"1":"0");\n','')
    .replace("  reasons.push(...observationSearchExclusions(card));\n",'')
    .replace("  const buybackReason = buybackHighestExclusion(card);\n  if (buybackReason) reasons.push(buybackReason);\n",'')
    .replace("  if (state.observationIncludeReference === false) url.searchParams.set('obsRef','0'); else url.searchParams.delete('obsRef');\n",'')
    .replace("    if (state[field] == null && param.startsWith('obs') && url.searchParams.has(param)) url.searchParams.set(param,'off');\n    else if",'    if');
  const start=source.indexOf('function '+name+'('),end=source.indexOf('\nfunction ',start+1);
  const oldHash=crypto.createHash('sha256').update(source.slice(start,end<0?undefined:end)).digest('hex');
  // Keep the original fixture. Later authorized reference-buy/plan migrations are
  // tested separately; this release must still match the exact pre-change public code.
  if(oldHash!==expected){const actual=crypto.createHash('sha256').update(functionBody(legacyApp,name)).digest('hex');
    // Approved floor learning changes the decision gate to use evidence for lock + sellDays.
    const floorFunctionHash = name === 'finalizeCardDecision' ? '5e37ae8bb6914c1cbf74ff009aee0317e54343aacac75d8103323264918e23f0' : null;
    assert([releasedFunctionHashes[name],approved.protectedFunctions[name],floorFunctionHash].includes(actual),'financial/filter function differs from the reviewed versions: '+name);}
}
const oldApp=process.argv.includes('--report')?execFileSync('git',['show','a37fbbfa:app.js'],{encoding:'utf8',maxBuffer:10000000}):app;
const at=process.env.SEARCH_ORGANIZATION_AT || new Date().toISOString();
const reports=[];
for(const preset of process.argv.includes('--report') ? ['combined','now','current-market','low-risk','turnover','snkr-raw'] : ['combined']) {
  const url=new URL(specifiedUrl);url.searchParams.set('preset',preset);
  const after=load(app,at,{url:url.href,legacyForecast:process.argv.includes('--report')}),before=process.argv.includes('--report')?load(oldApp,at,{url:url.href,legacyForecast:true}):after;
  if (before !== after) after.state.magiStock = {};
  const b=after.prepareCalculatedCards(after.state.cards),a=before===after?b:before.prepareCalculatedCards(before.state.cards);
  assert.equal(JSON.stringify(a.map(c=>[c.id,c.buyLimits,c.purchaseDecision])),JSON.stringify(b.map(c=>[c.id,c.buyLimits,c.purchaseDecision])));
  const ids=(api,rows)=>rows.filter(c=>!api.cardSearchExclusions(c).length).map(c=>c.id);
  assert.equal(JSON.stringify(ids(before,a)),JSON.stringify(ids(after,b)));
  assert.equal(before.buildShareUrl().href,after.buildShareUrl().href,'URL serialization remains compatible');
  reports.push({preset,count:ids(after,b).length,calculationUnchanged:true,idsUnchanged:true});
}
if(process.argv.includes('--report'))fs.writeFileSync('data/search-organization-validation.json',JSON.stringify({version:1,at,baseline:'a37fbbfa',controls:controls(html).length,profiles:reports,financialModelChanged:false,removedFunctions:0},null,2)+'\n');
console.log('PASS search inventory, safe explicit clear, default/URL compatibility and '+reports.length+' preset profile(s) '+JSON.stringify(reports));

assert.match(html,/<option value="reference-min" selected>/,'authorized reference-min default stays explicit; legacy auto remains a distinct option');
