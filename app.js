const fmt = new Intl.NumberFormat("ja-JP");
const decisionModel = window.PurchaseDecisionModel;
const marketModel = window.MarketAnalysisModel;
const backtestModel = window.BacktestModel;
const gradeCalibration = window.GradeCalibrationModel;
const searchIndexModel = window.CardSearchIndexModel;
const snkrRawFlipModel = window.SnkrRawFlipModel;
const rawPsa9GapModel = window.RawPsa9GapModel;
const candidateVisibility = window.CandidateVisibility;
const catalogIndexAdapter = window.CatalogIndexAdapter;
const limitDisplayModel = window.LimitDisplayModel;
const purchaseMemoModel = window.PurchaseMemoModel;
const releaseYearFilter = window.ReleaseYearFilter;
const priceIntegrityModel = window.PriceIntegrity;
const FORECAST_HORIZON_DAYS = 91;
const DEFAULT_CC_CARDS = 180;
const returnHorizonModel = window.ReturnHorizonModel;
const floorLearningModel = window.FloorLearningModel;
const priceReferenceModel = window.PriceReferenceModel;
const purchaseRatioModel = window.PurchaseRatioModel;
const currentMarketModel = window.CurrentMarketModel;
const explorationMetrics = window.ExplorationMetrics;
const efficiencyFields = [['medianBuyPct','medianBuyPct',null],['effMin','efficiencyMin',null],['effManual','efficiencyManualPrice',null],['sellDays','efficiencySaleDays',7],['payoutDays','efficiencyPayoutDays',3]];
function readiness2020Text(value) {
  if(!value?.srFamily||!value?.arChr)return '';
  const x=value.srFamily,a=value.arChr,p=n=>n==null?'未判定':n.toFixed(1)+'%';
  const c=value.classification;
  return `<small>2020年以降SR系：取得元${x.sourceTarget}／掲載${x.listed}（${p(x.listingPct)}）／分析可能${x.analyzable}（${p(x.analysisPct)}／目標90%）。必須PSA不足${value.requiredAvailability?.permissionWait ?? '未集計'}件は許諾待ちで自動補完停止。年・レア未判定の可能対象${x.unknown}枚は別計上、達成扱いにしません。AR/CHR：掲載${a.listed}／分析可能${a.analyzable}（${p(a.analysisPct)}）。${c?`取得元日本語全体：明示された低レア${c.confirmedLowRarity}／分類不明${c.unclassified}／その他の既知ラベル${c.knownOther}（高レア・AR/CHRとは別）。分類母数の訂正を実補完とは数えません。`:''}詳細は同じ監査JSONのreadiness2020。</small>`;
}
let efficiencyCache = new WeakMap();
let observationEfficiencyCache = new WeakMap();
let efficiencyRenderPass = null;
let efficiencyViewCache = new WeakMap();
const explorationFields = [
  ['psa9GuideMin','psa9GuideMin'],
  ['psa9RoiMin','psa9RoiMin'],
  ...['listingCurrentMin','listingCurrentMax','listingMeanMin','listingMeanMax','rawListingCurrentMin','rawListingCurrentMax','rawListingMeanMin','rawListingMeanMax','listingMean200Min','listingMean200Max','rawListingMean200Min','rawListingMean200Max','listingMean75Min','listingMean75Max','rawListingMean75Min','rawListingMean75Max'].map(key=>[key,key]),
  ['purchaseMin','actualPurchaseMin'],['purchaseMax','actualPurchaseMax'],
  ['headroomMin','purchaseHeadroomMin'],['headroomMax','purchaseHeadroomMax'],
  ['buybackMaxMin','buybackHighestMin'],
  ...[['bbMeanMin','buybackMeanMin'],['bbRatio7Min','buyback7RatioMin'],['bbRatio30Min','buyback30RatioMin'],['bbRatio75Min','buyback75RatioMin'],['bbRatioDays','buybackRatioDaysMin']],
  ['postingRate30','postingRate30Min'],['postingShops30','postingShops30Min'],
  ['postingDays','postingDaysMin'],['postingCoverage','postingCoverageMin'],
  ...[7,30,75,200].flatMap(days=>[['obs'+days+'Min','observation'+days+'Min'],['obs'+days+'Max','observation'+days+'Max']]),
];
let currentMarketViewCache = new WeakMap();
let loadedDataRevision = 0;
let calculatedCardCache = null;
let freshnessRenderTimer = null;
let calculationCacheHit = false;
let forceNextSearchCalculation = false;
let lastSearchTiming = null;
let renderMemo = null;
let searchMemoCache = null;
let cardMarkupCache = null;
// While one pass goes over all cards nothing changes the settings, so what depends only on them is worked out
// once. Outside a pass, or when a trial has put in another fee, period or buying mode, it is worked out each time.
let settingsPass = null;
const settingsIds = new Map();
// finishedCards: the cards are complete, so their own part of the cache keys can be kept for the pass as well.
function withSettingsPass(run, {finishedCards=false} = {}) {
  const previous = settingsPass;
  settingsPass = {shared:new Map(), cards:finishedCards ? new WeakMap() : null, fee:state.fee, lockDays:state.lockDays, buyMode:state.calculationBuyMode};
  try { return run(); } finally { settingsPass = previous; }
}
function oncePerPass(name, make) {
  if (!settingsPass || settingsPass.fee !== state.fee || settingsPass.lockDays !== state.lockDays || settingsPass.buyMode !== state.calculationBuyMode) return make();
  if (!settingsPass.shared.has(name)) settingsPass.shared.set(name, make());
  return settingsPass.shared.get(name);
}
// A short number that stands for exactly this list of settings.
function settingsId(name, values) {
  return oncePerPass(name, () => {
    const text = JSON.stringify([name, values()]);
    if (!settingsIds.has(text)) settingsIds.set(text, settingsIds.size + 1);
    return settingsIds.get(text);
  });
}
function searchMemoFor(cards) {
  const entries = Object.entries(state).filter(([key]) => !['cardById','openCardDetails','visibleLimit','sort','snkrObserver'].includes(key));
  const key = JSON.stringify([entries.filter(([,value]) => value == null || typeof value !== 'object'),
    [...state.favorites],state.gradeObservations,state.actualResults]);
  const refs = entries.filter(([,value]) => value != null && typeof value === 'object').map(([,value]) => value);
  const now = Date.now();
  if (searchMemoCache?.cards !== cards || searchMemoCache.key !== key || now >= searchMemoCache.expires
    || refs.length !== searchMemoCache.refs.length || refs.some((ref,i) => ref !== searchMemoCache.refs[i])) {
    searchMemoCache = {cards,key,refs,expires:calculatedCardCache?.expires ?? now,values:new WeakMap(),audits:new Map()};
  }
  return searchMemoCache.values;
}
function renderValue(card, key, calculate) {
  if (!renderMemo) return calculate();
  let values = renderMemo.get(card);
  if (!values) renderMemo.set(card, values = new Map());
  if (!values.has(key)) values.set(key, calculate());
  return values.get(key);
}
function markupCacheFor(cards,now=Date.now()) {
  const entries = Object.entries(state).filter(([key]) => key !== 'cardById');
  const key = JSON.stringify(entries.filter(([,value]) => value == null || typeof value !== 'object'));
  const refs = entries.filter(([,value]) => value != null && typeof value === 'object').map(([,value]) => value);
  if (!cardMarkupCache || now>=cardMarkupCache.expires || cardMarkupCache.key !== key || refs.length !== cardMarkupCache.refs.length || refs.some((ref,i) => ref !== cardMarkupCache.refs[i])) {
    const saved=new Map();
    let expires=Math.min(now+60000,Math.floor((now+9*3600000)/86400000+1)*86400000-9*3600000,
      typeof calculatedCardCache==='undefined'?Infinity:calculatedCardCache?.expires ?? Infinity);
    for(const at of state.psa10PeriodSummary?.tradeDemand?.times || []) {
      const end=Date.parse(at)+48*3600000+1;if(Number.isFinite(end)&&end>now)expires=Math.min(expires,end);
    }
    // Only visible cards are fingerprinted; identical recomputed values can reuse HTML.
    const rows={get(card){const row=saved.get(card.id || card);return row && row.fingerprint===JSON.stringify(card)?row.value:undefined;},
      set(card,value){const id=card.id || card;if(!saved.has(id)&&saved.size>=256)saved.delete(saved.keys().next().value);
        saved.set(id,{fingerprint:JSON.stringify(card),value});}};
    cardMarkupCache = {key,refs,expires,rows};
  }
  return cardMarkupCache.rows;
}
let favoriteCalculationCache = null;
let uiDataManifest = null;
let uiDataInvalid = false;
let uiDataError = null;
const uiFetchCache = new Map();
const uiLoadMetrics = [];
const computationFields = ["fee","psaPlan","psaHandlingFee","guideMode","psaCapital","lockedCapital","lockDays","efficiencySaleDays","minExpectedProfit","minExpectedRoi","minAnnualEfficiency","maxCapitalShare","submissionCount","gradingReserve","saleFeeRate","saleExtraCost","buybackDeductionRate","exitPolicy","buybackStoreMode","selectedBuybackStores","storeTravelCost","snkrRawFeeRate","snkrRawShipping","snkrRawOtherCost","snkrRawMaxAgeHours"];
const computationSources = ["catalogCompletion","priceEvidence","cardrushStock","hareruya2Stock","yuyuteiStock","torecacampStock","magiStock","cardlaboStock","fukufukuStock","shopBuybacks","buybackShops","buybackDates","buybackUpdatedAt","marketStability","marketStabilityMeta","psaPopulation","gemrateSupply","snkrListingSummary","snkrRawFlipSummary","snkrRawFlipMeta","pokedataSummary","psaServices","evaluationModel","evaluationGovernance","operationalLimitHistory","regulationPolicy","returnCalibration","floorCalibration","fixedPriceReference","marketResearch","supplyMaturityHypothesis","updateStatus"];
function computationKey() {
  return JSON.stringify([loadedDataRevision,meta,computationFields.map(key=>key === "efficiencySaleDays" && !state.floorCalibration ? null : state[key]),
    psaPlanProblem(),psaPlanSubmissionProblem(),
    state.purchaseMode === 'specified' ? 'combined' : state.purchaseMode === "current-market" ? "normal" : state.purchaseMode,state.sourceUpdates,state.gradeObservations]);
}
function freshnessDeadline(cards, now) {
  // Refresh at exact known expiries as well as day boundaries used by older models. Between them no result
  // changes (15 times over a day, all cards, both plans, 2026-12-23), so the extra refresh is only a safety net.
  let deadline = Math.min(now + 600000, Math.floor(now / 86400000 + 1) * 86400000,
    Math.floor((now + 9 * 3600000) / 86400000 + 1) * 86400000 - 9 * 3600000);
  const consider = (date, hours) => {
    const expiry = decisionModel.observationTime(date) + hours * 3600000 + 1;
    if (Number.isFinite(expiry) && expiry > now) deadline = Math.min(deadline,expiry);
  };
  consider(state.updateStatus?.sources?.toreca?.lastSuccessAt,30);
  consider(state.sourceUpdates.toreca,30);
  for (const card of cards) {
    consider(card.psa10ObservedAt,30);
    for (const row of Object.values(state.buybackObservationSummary?.support?.cards?.[card.id] || {})) {
      consider(row.current?.[3],48); consider(row.current?.[4],48);
    }
    consider(card.currentStoreOffer?.updatedAt,48);
    consider(card.currentStoreOffer?.inventoryAt,48);
    consider(card.magiStock?.inventoryObservedAt,48);
    consider(card.psa9Audit?.latestSaleAt || card.psa9Audit?.updatedAt,720);
    consider(card.psa10Audit?.lastTradeAt,720);
    consider(card.official?.f,48);
    const gemrateExpiry = state.gemrateSupply?.[card.id]?.expiresAt;
    if (gemrateExpiry > now) deadline = Math.min(deadline, gemrateExpiry);
    for (const row of card.priceAggregation?.comparison?.included || []) consider(row.updatedAt,48);
    for (const row of card.buybackAnalysis?.rows || []) consider(row.updatedAt || row.priceDate,168);
  }
  return deadline;
}
function calculatedCardsForSearch(cards, {force=false,now=Date.now(),lookupOnly=false} = {}) {
  const key = computationKey();
  const sources = [...computationSources.map(name=>state[name]),state.buybackObservationSummary];
  const matches = lookupOnly ? siteLookupMatches(cards) : null;
  const reusable = !force && calculatedCardCache?.cards === cards
    && calculatedCardCache.length === cards.length && calculatedCardCache.key === key
    && now < calculatedCardCache.expires && sources.every((source,i)=>source === calculatedCardCache.sources[i]);
  calculationCacheHit = reusable && (!calculatedCardCache.matches || Boolean(matches) && matches.length === calculatedCardCache.matches.length
    && matches.every((card,i) => card === calculatedCardCache.matches[i]));
  if (calculationCacheHit) return calculatedCardCache.value;
  currentMarketViewCache = new WeakMap();
  if (matches && matches.length < cards.length) {
    const lookup = reusable ? calculatedCardCache.lookup : buildLookupPeers(cards,now);
    const value = lookup && calculateLookupMatches(matches,lookup);
    if (value && Date.now() < lookup.expires) {
      calculatedCardCache = {cards,length:cards.length,key,sources,matches,lookup,value,expires:lookup.expires};
      return value;
    }
  }
  const value = withSettingsPass(() => prepareCalculatedCards(cards));
  calculatedCardCache = {cards,length:cards.length,key,sources,value,expires:freshnessDeadline(value,now)};
  return value;
}
function auditIsOpen(element) {
  let parent = element?.parentElement;
  while (parent) {
    if (parent.tagName === "DETAILS" && !parent.open) return false;
    parent = parent.parentElement;
  }
  return Boolean(element);
}
function renderPsa9RatioCoverage(cards) {
  if (!auditIsOpen(els.psa9RatioCoverage)) return;
  searchMemoFor(cards);
  let counts = searchMemoCache.audits.get('psa9-ratio-coverage');
  if (!counts) {
    counts = {total:0,eligible:0,"data-missing":0,"reference-disabled":0,"circular-estimate":0};
    const normalizedQuery = normalize(state.q), compactQuery = compactSearch(state.q);
    const options = psa9RatioOptions();
    for (const card of cards) {
      if (!releaseYearFilter.matches(card,card.catalogCompletion,state.year2020Only,state.includeUnknownYear)) continue;
      if (normalizedQuery && !normalize(`${card.name} ${card.model} ${card.id}`).includes(normalizedQuery) && !compactSearch(`${card.name} ${card.model} ${card.id}`).includes(compactQuery) && !searchIndexModel?.matchesCard(card,state.q)) continue;
      counts.total++;
      counts[purchaseRatioModel.eligibility(purchasePsa9Ratio(card),options)]++;
    }
    searchMemoCache.audits.set('psa9-ratio-coverage',counts);
  }
  els.psa9RatioCoverage.textContent = `読込済み・名称/年条件内 ${fmt.format(counts.total)}枚：比率検索対象 ${fmt.format(counts.eligible)}枚／データ不足・対立・古値 ${fmt.format(counts["data-missing"])}枚／参考値OFF ${fmt.format(counts["reference-disabled"])}枚／素体由来推定 ${fmt.format(counts["circular-estimate"])}枚。上下限やその他の仕入れ条件による除外は別です。`;
}
function bindPsa9RatioCoverage() {
  // Capture non-bubbling toggles, including parents created by settings organization.
  document.addEventListener('toggle',event=>{
    if (event.target.tagName === 'DETAILS' && event.target.contains(els.psa9RatioCoverage)
      && auditIsOpen(els.psa9RatioCoverage)) renderPsa9RatioCoverage(calculatedCardsForSearch(state.cards));
  },true);
}

const state = {
  cards: [],
  catalogCompletion: null,
  priceEvidence: null,
  candidateDailyAudit: null,
  candidateAvailabilityAudit: null,
  catalogManifest: null,
  catalogIndex: [],
  searchIndex: [],
  searchRankById: new Map(),
  searchRequestId: 0,
  openCardDetails: new Set(),
  catalogScope: "analysis",
  catalogLoadedChunks: new Set(),
  catalogLoadingChunks: new Set(),
  cardrushStock: Object.create(null),
  hareruya2Stock: Object.create(null),
  yuyuteiStock: Object.create(null),
  torecacampStock: Object.create(null),
  magiStock: Object.create(null),
  cardlaboStock: Object.create(null),
  fukufukuStock: Object.create(null),
  shopBuybacks: Object.create(null),
  buybackShops: Object.create(null),
  buybackDates: [],
  buybackUpdatedAt: null,
  marketStability: Object.create(null),
  marketStabilityMeta: null,
  marketBacktest: null,
  actualResults: Object.create(null),
  gradeObservations: Object.create(null),
  psaPopulation: Object.create(null),
  gemrateSupply: Object.create(null),
  psaSpecificationHeld: Object.create(null),
  psaHistoryCache: Object.create(null),
  snkrListingSummary: Object.create(null),
  snkrRawFlipSummary: Object.create(null),
  snkrRawFlipMeta: null,
  pokedataSummary: Object.create(null),
  pokedataManifest: null,
  pokedataSetDiscovery: null,
  marketResearch: null,
  supplyMaturityHypothesis: null,
  regulationPolicy: null,
  modernHighRarityAudit: null,
  pokedataAuditRecords: [],
  pokedataAuditSetFile: "",
  pokedataShardPayloads: Object.create(null),
  pokedataLoadedFiles: new Set(),
  pokedataLoadingFiles: new Set(),
  pokedataFailedFiles: new Set(),
  psaServices: null,
  evaluationModel: null,
  evaluationGovernance: null,
  updateStatus: null,
  updateHistory: null,
  linkCoverage: null,
  sourceUpdates: Object.create(null),
  operationalLimitHistory: Object.create(null),
  snkrUrlCache: Object.create(null),
  cardById: Object.create(null),
  snkrObserver: null,
  fee: null,
  psaPlan: "priority",
  psaHandlingFee: null,
  psaFeeFromUrl: null,
  ccMember: false,
  ccCards: DEFAULT_CC_CARDS,
  guideMode: "80",
  minSaleTx: 30,
  maxSaleTx: null,
  minSaleTx7: 0,
  maxSaleTx7: null,
  minPsaTx: 0,
  maxPsaTx: null,
  minPsaTx7: 0,
  maxPsaTx7: null,
  minBuyback7: 0,
  maxBuyback7: null,
  minBuyback30: 0,
  maxBuyback30: null,
  minBuyback90: 0,
  maxBuyback90: null,
  minBuybackShops: 0,
  minBuybackPrice: null,
  maxBuybackPrice: null,
  minRoi: 40,
  minExpectedRoiFilter: 0,
  minExpectedProfitFilter: 0,
  profitSearchBasis: "auto", calculationBuyMode: "legacy", legacyBuyComparisonMode: "median", medianBuyPct: null,
  efficiencyMin: null, efficiencyManualPrice: null, efficiencySaleDays: 7, efficiencyPayoutDays: 3,
  efficiencyBuy: 'reference-min', efficiencyScenario: 'current',
  efficiencyIncludeReference: false,
  purchaseBelowCurrentCap: false,
  storeNearCap: false,
  stockWatchReference: false,
  candidateBoundary: false,
  dropGuard: "off",
  dropGuardThresholds: undefined,
  dropGuardRecoveryRecent: undefined,
  psa9CostWithin5: false,
  buybackRatioReference: false,
  marketplaceFallback: false,
  singleShopBuy: false,
  psa9RoiMin: null,
  psa9AboveGuide: false,
  psa9GuideMin: null,
  psa10PeriodSummary: null,
  verifiedListingReferences: null,
  verifiedListingStatus: "unrequested",
  buybackObservationSummary: null, psa10StandIn: null,
  includePeriodReference: true,
  minStressExpectedRoiFilter: 0,
  minStressExpectedProfitFilter: 0,
  minPsa10: 0,
  maxPsa10: 200000,
  minPrice: null,
  maxPrice: null,
  minPurchaseLimitRatio: null,
  psa9RatioMin: null,
  psa9RatioMax: null,
  psa9RatioAggregate: false,
  psa9RatioEstimate: false,
  psa9RatioMarket: false,
  minPsaRate: null,
  overallFilter: "all",
  minExitLiquidity: 0,
  minEconomics: 0,
  minMarketStability: 0,
  minSupplyRisk: 0,
  minFuturePriceScore: 0,
  maxFuturePriceScore: null,
  minForecastPrice: null,
  maxForecastPrice: null,
  minForecastDownside: null,
  maxForecastDownside: null,
  minForecastGap: null,
  maxForecastGap: null,
  forecastPhase: "all",
  forecastConfidence: "all",
  forecastSupplyPressure: "all",
  minForecastAge: null,
  forecastMaturity: "all",
  maxForecastMonthlyIncrease: null,
  stockDemand: "all",
  dataQualityFilter: "all",
  goConfidenceFilter: "all",
  floorState: "all",
  priceDirection: "all",
  supplyState: "all",
  minFloorScore: null,
  storeDemand: "all",
  showSkipped: false,
  hideThinDemand: false,
  hideReview: false,
  fundingOnly: false,
  officialOnly: false,
  sort: "overall-desc",
  q: "",
  visibleLimit: 60,
  favorites: new Set(),
  favoriteQuantities: Object.create(null),
  favoriteCosts: Object.create(null),
  favoritePlans: Object.create(null),
  favoriteBreakEvenAnchors: Object.create(null),
  returnCalibration: null,
  floorCalibration: null,
  fixedPriceReference: null,
  referenceChunks: new Map(),
  favoriteQuery: "",
  purchaseMode: "normal",
  currentMarketCapMin: null,
  currentMarketManualPrice: null,
  currentMarketSearchKind: "cap",
  includeAggressiveInCombined: false,
  lowRiskAvailability: "all",
  psaCapital: 500000,
  lockedCapital: 0,
  lockDays: null,
  minExpectedProfit: 10000,
  minExpectedRoi: 30,
  minAnnualEfficiency: 40,
  maxCapitalShare: 10,
  submissionCount: 10,
  gradingReserve: null,
  saleFeeRate: 0,
  saleExtraCost: 0,
  buybackDeductionRate: 3,
  exitPolicy: "buyback",
  buybackStoreMode: "mail",
  selectedBuybackStores: [],
  storeTravelCost: 0,
  snkrRawFeeRate: 7,
  snkrRawShipping: 210,
  snkrRawOtherCost: 0,
  snkrRawMinTx7: 0,
  snkrRawMinTx30: 3,
  snkrRawMinProfit: 0,
  snkrRawMinRoi: 0,
  snkrRawMaxPurchase: null,
  snkrRawMaxReleaseMonths: null,
  snkrRawMaxAgeHours: 48,
  snkrRawCurrentOnly: false,
  snkrRawRecentOnly: false,
  snkrRawIncludeReference: false,
  diagnosticSearch: false,
  year2020Only: false,
  includeUnknownYear: false,
  limitModelAudit: null,
};

const FAVORITES_STORAGE_KEY = "pokeka-buy-favorites-v1";
const FAVORITE_QUANTITIES_STORAGE_KEY = "pokeka-buy-favorite-quantities-v1";
const FAVORITE_COSTS_STORAGE_KEY = "pokeka-buy-favorite-costs-v1";
const FAVORITE_PLANS_STORAGE_KEY = "pokeka-buy-favorite-plans-v1";
const FAVORITE_ANCHORS_STORAGE_KEY = 'pokeka-fixed-purchase-anchor-v1';
const favoriteStorageKeys = [FAVORITES_STORAGE_KEY, FAVORITE_QUANTITIES_STORAGE_KEY, FAVORITE_COSTS_STORAGE_KEY,
  FAVORITE_PLANS_STORAGE_KEY, FAVORITE_ANCHORS_STORAGE_KEY];
const ACTUAL_RESULTS_STORAGE_KEY = "pokeka-backtest-actual-results-v1";
const GRADE_OBSERVATIONS_STORAGE_KEY = "pokeka-grade-observations-v1";
const QUICK_FILTER_STORAGE_KEY = "pokeka-quick-filter-preferences-v1";
let favoriteQuantityRenderTimer = null;

let meta = window.POKEMON_CARDS_META || {};
const guideModes = {
  "80": { label: "自己実績約80%・利用者申告値", hitRate: 0.8 },
  "50": { label: "10率50%基準", hitRate: 0.5 },
};
const guideRanges = [
  { label: "40,000〜70,000", start: 40000, end: 70000 },
  { label: "71,000〜100,000", start: 71000, end: 100000 },
  { label: "101,000〜150,000", start: 101000, end: 150000 },
];
const guideLines = [
  { key: "ideal", label: "理想仕入れ", roi: 20, caption: "高利益ライン", className: "ideal" },
  { key: "recommended", label: "おすすめ仕入れ", roi: 10, caption: "標準ライン", className: "recommended" },
  { key: "upper", label: "上限仕入れ", roi: 0, caption: "これ以上は買わない", className: "upper" },
];

const els = {
  psa9RatioMinInput: document.getElementById("psa9RatioMinInput"),
  psa9RatioMaxInput: document.getElementById("psa9RatioMaxInput"),
  psa9RatioAggregateInput: document.getElementById("psa9RatioAggregateInput"),
  psa9RatioEstimateInput: document.getElementById("psa9RatioEstimateInput"),
  psa9RatioMarketInput: document.getElementById("psa9RatioMarketInput"),
  psa9RatioCoverage: document.getElementById("psa9RatioCoverage"),
  roiFocusButton: document.getElementById("roiFocusButton"),
  profitHurdleStatus: document.getElementById("profitHurdleStatus"),
  qInput: document.getElementById("qInput"),
  year2020Input: document.getElementById("year2020Input"),
  includeUnknownYearInput: document.getElementById("includeUnknownYearInput"),
  diagnosticSearchInput: document.getElementById("diagnosticSearchInput"),
  searchDiagnostic: document.getElementById("searchDiagnostic"),
  limitModelAudit: document.getElementById("limitModelAudit"),
  catalogScopeInput: document.getElementById("catalogScopeInput"),
  catalogCoverageSummary: document.getElementById("catalogCoverageSummary"),
  catalogCompletionDetails: document.getElementById("catalogCompletionDetails"),
  feeInput: document.getElementById("feeInput"),
  psaPlanInput: document.getElementById("psaPlanInput"),
  psaPlanSummary: document.getElementById("psaPlanSummary"),
  ccMemberInput: document.getElementById("ccMemberInput"),
  ccCardsInput: document.getElementById("ccCardsInput"),
  saleTxMinInput: document.getElementById("saleTxMinInput"),
  saleTxMaxInput: document.getElementById("saleTxMaxInput"),
  saleTx7MinInput: document.getElementById("saleTx7MinInput"),
  saleTx7MaxInput: document.getElementById("saleTx7MaxInput"),
  psaTxMinInput: document.getElementById("psaTxMinInput"),
  psaTxMaxInput: document.getElementById("psaTxMaxInput"),
  psaTx7MinInput: document.getElementById("psaTx7MinInput"),
  psaTx7MaxInput: document.getElementById("psaTx7MaxInput"),
  buyback7MinInput: document.getElementById("buyback7MinInput"),
  buyback7MaxInput: document.getElementById("buyback7MaxInput"),
  buyback30MinInput: document.getElementById("buyback30MinInput"),
  buyback30MaxInput: document.getElementById("buyback30MaxInput"),
  buyback90MinInput: document.getElementById("buyback90MinInput"),
  buyback90MaxInput: document.getElementById("buyback90MaxInput"),
  buybackShopsMinInput: document.getElementById("buybackShopsMinInput"),
  buybackPriceMinInput: document.getElementById("buybackPriceMinInput"),
  buybackPriceMaxInput: document.getElementById("buybackPriceMaxInput"),
  psaRateMinInput: document.getElementById("psaRateMinInput"),
  overallFilterInput: document.getElementById("overallFilterInput"),
  minExitLiquidityInput: document.getElementById("minExitLiquidityInput"),
  minEconomicsInput: document.getElementById("minEconomicsInput"),
  minMarketStabilityInput: document.getElementById("minMarketStabilityInput"),
  minSupplyRiskInput: document.getElementById("minSupplyRiskInput"),
  minFuturePriceScoreInput: document.getElementById("minFuturePriceScoreInput"),
  maxFuturePriceScoreInput: document.getElementById("maxFuturePriceScoreInput"),
  minForecastPriceInput: document.getElementById("minForecastPriceInput"),
  maxForecastPriceInput: document.getElementById("maxForecastPriceInput"),
  minForecastDownsideInput: document.getElementById("minForecastDownsideInput"),
  maxForecastDownsideInput: document.getElementById("maxForecastDownsideInput"),
  minForecastGapInput: document.getElementById("minForecastGapInput"),
  maxForecastGapInput: document.getElementById("maxForecastGapInput"),
  forecastPhaseInput: document.getElementById("forecastPhaseInput"),
  forecastConfidenceInput: document.getElementById("forecastConfidenceInput"),
  forecastSupplyPressureInput: document.getElementById("forecastSupplyPressureInput"),
  minForecastAgeInput: document.getElementById("minForecastAgeInput"),
  forecastMaturityInput: document.getElementById("forecastMaturityInput"),
  maxForecastMonthlyIncreaseInput: document.getElementById("maxForecastMonthlyIncreaseInput"),
  stockDemandInput: document.getElementById("stockDemandInput"),
  dataQualityFilterInput: document.getElementById("dataQualityFilterInput"),
  goConfidenceFilterInput: document.getElementById("goConfidenceFilterInput"),
  floorStateInput: document.getElementById("floorStateInput"),
  priceDirectionInput: document.getElementById("priceDirectionInput"),
  supplyStateInput: document.getElementById("supplyStateInput"),
  minFloorScoreInput: document.getElementById("minFloorScoreInput"),
  storeDemandInput: document.getElementById("storeDemandInput"),
  showSkippedInput: document.getElementById("showSkippedInput"),
  hideThinDemandInput: document.getElementById("hideThinDemandInput"),
  hideReviewInput: document.getElementById("hideReviewInput"),
  fundingOnlyInput: document.getElementById("fundingOnlyInput"),
  officialOnlyInput: document.getElementById("officialOnlyInput"),
  lowRiskAvailabilityInput: document.getElementById("lowRiskAvailabilityInput"),
  lowRiskAvailabilityControl: document.getElementById("lowRiskAvailabilityControl"),
  includeAggressiveInput: document.getElementById("includeAggressiveInput"),
  presetAuditSummary: document.getElementById("presetAuditSummary"),
  snkrRawReferenceControl: document.getElementById("snkrRawReferenceControl"),
  snkrRawIncludeReferenceInput: document.getElementById("snkrRawIncludeReferenceInput"),
  snkrRawFeeRateInput: document.getElementById("snkrRawFeeRateInput"),
  snkrRawShippingInput: document.getElementById("snkrRawShippingInput"),
  snkrRawOtherCostInput: document.getElementById("snkrRawOtherCostInput"),
  snkrRawTx7MinInput: document.getElementById("snkrRawTx7MinInput"),
  snkrRawTx30MinInput: document.getElementById("snkrRawTx30MinInput"),
  snkrRawProfitMinInput: document.getElementById("snkrRawProfitMinInput"),
  snkrRawRoiMinInput: document.getElementById("snkrRawRoiMinInput"),
  snkrRawPurchaseMaxInput: document.getElementById("snkrRawPurchaseMaxInput"),
  snkrRawReleaseMonthsInput: document.getElementById("snkrRawReleaseMonthsInput"),
  snkrRawMaxAgeInput: document.getElementById("snkrRawMaxAgeInput"),
  snkrRawCurrentOnlyInput: document.getElementById("snkrRawCurrentOnlyInput"),
  snkrRawRecentOnlyInput: document.getElementById("snkrRawRecentOnlyInput"),
  snkrRawCoverageSummary: document.getElementById("snkrRawCoverageSummary"),
  resetFiltersBtn: document.getElementById("resetFiltersBtn"),
  roiInput: document.getElementById("roiInput"),
  expectedRoiFilterInput: document.getElementById("expectedRoiFilterInput"),
  expectedProfitFilterInput: document.getElementById("expectedProfitFilterInput"),
  stressExpectedRoiFilterInput: document.getElementById("stressExpectedRoiFilterInput"),
  stressExpectedProfitFilterInput: document.getElementById("stressExpectedProfitFilterInput"),
  psaMinInput: document.getElementById("psaMinInput"),
  psaMaxInput: document.getElementById("psaMaxInput"),
  priceMinInput: document.getElementById("priceMinInput"),
  priceMaxInput: document.getElementById("priceMaxInput"),
  purchaseLimitRatioMinInput: document.getElementById("purchaseLimitRatioMinInput"),
  sortInput: document.getElementById("sortInput"),
  grid: document.getElementById("grid"),
  totalStat: document.getElementById("totalStat"),
  countStat: document.getElementById("countStat"),
  topRoiStat: document.getElementById("topRoiStat"),
  topProfitStat: document.getElementById("topProfitStat"),
  topRoiLabel: document.getElementById("topRoiLabel"),
  topProfitLabel: document.getElementById("topProfitLabel"),
  topProfitNote: document.getElementById("topProfitNote"),
  goCountLabel: document.getElementById("goCountLabel"),
  conditionalCountLabel: document.getElementById("conditionalCountLabel"),
  reviewCountLabel: document.getElementById("reviewCountLabel"),
  goCountStat: document.getElementById("goCountStat"),
  conditionalCountStat: document.getElementById("conditionalCountStat"),
  reviewCountStat: document.getElementById("reviewCountStat"),
  dataShortageCountStat: document.getElementById("dataShortageCountStat"),
  outlierExcludedCountStat: document.getElementById("outlierExcludedCountStat"),
  operationalConcentrationStat: document.getElementById("operationalConcentrationStat"),
  majorDataUpdatedAt: document.getElementById("majorDataUpdatedAt"),
  allDataUpdatedAt: document.getElementById("allDataUpdatedAt"),
  dataFreshness: document.getElementById("dataFreshness"),
  freshnessSummary: document.getElementById("freshnessSummary"),
  cardrushCoverage: document.getElementById("cardrushCoverage"),
  linkCoverageDetails: document.getElementById("linkCoverageDetails"),
  pokedataCoverage: document.getElementById("pokedataCoverage"),
  pokedataCoverageDetails: document.getElementById("pokedataCoverageDetails"),
  copyLinkBtn: document.getElementById("copyLinkBtn"),
  exportSearchBtn: document.getElementById("exportSearchBtn"),
  importSearchInput: document.getElementById("importSearchInput"),
  guidePanels: document.getElementById("guidePanels"),
  guideHitRateStat: document.getElementById("guideHitRateStat"),
  guidePsa9RateStat: document.getElementById("guidePsa9RateStat"),
  guideFeeStat: document.getElementById("guideFeeStat"),
  guideButtons: [...document.querySelectorAll("[data-guide-mode]")],
  loadMoreBtn: document.getElementById("loadMoreBtn"),
  resultProgress: document.getElementById("resultProgress"),
  favoritesPanel: document.getElementById("favoritesPanel"),
  favoritesList: document.getElementById("favoritesList"),
  favoritesHint: document.getElementById("favoritesHint"),
  favoritesPortfolioSummary: document.getElementById("favoritesPortfolioSummary"),
  favoritesStressSummary: document.getElementById("favoritesStressSummary"),
  favoriteCount: document.getElementById("favoriteCount"),
  favoriteCountToolbar: document.getElementById("favoriteCountToolbar"),
  openFavoritesBtn: document.getElementById("openFavoritesBtn"),
  copyFavoritesBtn: document.getElementById("copyFavoritesBtn"),
  exportFavoritesBtn: document.getElementById("exportFavoritesBtn"),
  importFavoritesInput: document.getElementById("importFavoritesInput"),
  favoriteSearchInput: document.getElementById("favoriteSearchInput"),
  clearFavoritesBtn: document.getElementById("clearFavoritesBtn"),
  psaCapitalInput: document.getElementById("psaCapitalInput"),
  lockedCapitalInput: document.getElementById("lockedCapitalInput"),
  lockDaysInput: document.getElementById("lockDaysInput"),
  minExpectedProfitInput: document.getElementById("minExpectedProfitInput"),
  minExpectedRoiInput: document.getElementById("minExpectedRoiInput"),
  minAnnualEfficiencyInput: document.getElementById("minAnnualEfficiencyInput"),
  maxCapitalShareInput: document.getElementById("maxCapitalShareInput"),
  submissionCountInput: document.getElementById("submissionCountInput"),
  gradingReserveInput: document.getElementById("gradingReserveInput"),
  saleFeeRateInput: document.getElementById("saleFeeRateInput"),
  saleExtraCostInput: document.getElementById("saleExtraCostInput"),
  buybackDeductionRateInput: document.getElementById("buybackDeductionRateInput"),
  exitPolicyInput: document.getElementById("exitPolicyInput"),
  buybackStoreModeInput: document.getElementById("buybackStoreModeInput"),
  selectedBuybackStoresInput: document.getElementById("selectedBuybackStoresInput"),
  storeTravelCostInput: document.getElementById("storeTravelCostInput"),
  gradingReserveStatus: document.getElementById("gradingReserveStatus"),
  capitalAvailabilityStatus: document.getElementById("capitalAvailabilityStatus"),
  shopReferenceLinks: document.getElementById("shopReferenceLinks"),
  shopRateSummary: document.getElementById("shopRateSummary"),
  marketBacktestSummary: document.getElementById("marketBacktestSummary"),
  actualResultForm: document.getElementById("actualResultForm"),
  actualCardIdInput: document.getElementById("actualCardIdInput"),
  actualBaseDateInput: document.getElementById("actualBaseDateInput"),
  actualGradeInput: document.getElementById("actualGradeInput"),
  actualSpecimenInput: document.getElementById("actualSpecimenInput"),
  actualInspectionInput: document.getElementById("actualInspectionInput"),
  actualSalePriceInput: document.getElementById("actualSalePriceInput"),
  actualGradingFeeInput: document.getElementById("actualGradingFeeInput"),
  actualSaleFeeInput: document.getElementById("actualSaleFeeInput"),
  actualResultStatus: document.getElementById("actualResultStatus"),
  gradeHistorySummary: document.getElementById("gradeHistorySummary"),
  exportGradeHistoryBtn: document.getElementById("exportGradeHistoryBtn"),
  importGradeHistoryInput: document.getElementById("importGradeHistoryInput"),
};

const searchRuntime = { phase: 'loading', booted: false, pending: 0, queryPending: false, queryError: null, catalogError: null, bootError: null, error: null, count: null, evaluatedAt: null };
const initialSearchUrl = window.location?.href || '';
const siteSearchLimit = 50;
function isSiteLookupUrl(value) {
  return Boolean(value) && [...new URL(value).searchParams.keys()].every(key => key === 'q');
}
let siteLookupMode = isSiteLookupUrl(initialSearchUrl);
// One-shop purchase price: on by default when the search is simply opened (owner decision 2026-12-24). A link that
// carries conditions still means what it says, so the formal conditions stay at two shops. Only the owner's own
// switch is remembered; the value saved while a condition link was open is not a choice.
let singleShopChoice = null;
function singleShopSetting(url, saved = null) {
  if (url.searchParams.has('oneShopBuy')) return url.searchParams.get('oneShopBuy') === '1';
  if (![...url.searchParams.keys()].every(key => ['q', 'card', 'catalog'].includes(key))) return false;
  return singleShopChoice ?? (typeof saved?.singleShopBuyChosen === 'boolean' ? saved.singleShopBuyChosen : true);
}
// The same rule for the exit and the selling costs (owner decision 2026-12-24): a search that is simply opened counts like
// the digest, フリマ手数料10%＋450円 and the flea exit for a card without two buyback shops. Both go together, because the
// flea price without its fee shows too much profit. A link that carries conditions still means what it says.
const PLAIN_SELLING_COSTS = Object.freeze({ feeRate: 10, extraCost: 450 });
let fleaFallbackChoice = null;
function plainSearchUrl(url) { return [...url.searchParams.keys()].every(key => ['q', 'card', 'catalog'].includes(key)); }
function fleaFallbackSetting(url, saved = null) {
  if (url.searchParams.has('fleaFallback')) return url.searchParams.get('fleaFallback') === '1';
  if (!plainSearchUrl(url)) return false;
  return fleaFallbackChoice ?? (typeof saved?.marketplaceFallbackChosen === 'boolean' ? saved.marketplaceFallbackChosen : true);
}
function savedSingleShopChoice() {
  if (urlOnlySearch()) return null;
  try { return JSON.parse(localStorage.getItem(QUICK_FILTER_STORAGE_KEY) || '{}'); } catch { return null; }
}
function urlOnlySearch() { return new URL(window.location.href).searchParams.get('savedFilters') === 'ignore'; }
function searchResultStatus(phase, error = null) {
  searchRuntime.phase = phase;
  searchRuntime.error = error ? String(error.message || error) : null;
  const target = document.getElementById('searchResultState');
  if (els.countStat && phase !== 'ready') els.countStat.textContent = '—';
  if (els.resultProgress && phase !== 'ready') {
    els.resultProgress.textContent = phase === 'error' ? '検索結果は未確定（エラー）'
      : phase === 'idle' || siteLookupMode && !state.q ? '' : '検索結果を読込・計算中';
  }
  if (!target) return;
  target.dataset.phase = phase;
  target.setAttribute('role', phase === 'error' ? 'alert' : 'status');
  const message = phase === 'error' ? '検索を完了できません：' + searchRuntime.error
    : phase === 'loading' ? '読込・計算中です。条件一致0件とは別です。'
    : phase === 'idle' ? 'カード名・型番で検索'
    : '検索完了：' + fmt.format(searchRuntime.count) + '件（' + (urlOnlySearch() ? 'URLのみ・端末保存条件は不適用／保存保持' : 'URL＋この端末の保存追加条件') + '）';
  const url = new URL(initialSearchUrl || window.location.href); url.searchParams.set('savedFilters','ignore');
  const saved = [...searchConditionOrigins].filter(([id,row]) => row.origin === '保存追加' && document.getElementById(id) && window.SearchControls?.active(document.getElementById(id)) && window.SearchControls.applicable(id,state));
  const note = phase === 'ready' && saved.length ? `<strong>端末の保存追加条件 ${saved.length}項目も適用中。</strong><small>${saved.map(([id])=>{const el=document.getElementById(id);return escapeHtml((el.closest('label')?.dataset.searchLabel||id)+'：'+conditionValue(el));}).join('／')}</small>` : '';
  target.innerHTML = `<span>${escapeHtml(message)}</span>${phase==='ready'&&saved.length?'<small>保存追加 '+saved.length+'項目・詳細で出所確認</small>':''}`;
  const buyingStatus = document.getElementById("todayBuyingStatus");
  if (buyingStatus && phase !== "ready") {
    buyingStatus.textContent = phase === "error" ? message : "候補を確認中";
    buyingStatus.setAttribute("role", phase === "error" ? "alert" : "status");
    const picks = document.getElementById("todayBuyingPicks");
    if (picks) picks.hidden = true;
    if (phase === "error") target.closest("details")?.setAttribute("open", "");
  }

}
function failSearch(error) {
  if (window.QuickLook) window.QuickLook.taken = true;
  searchResultStatus('error',error);
  els.grid?.replaceChildren();
}
function showStatus(message, kind = "info") {
  els.grid.innerHTML = `
    <div class="card" style="padding:20px">
      <h3 style="margin:0 0 8px">${kind === "error" ? "読み込みできません" : "案内"}</h3>
      <p style="margin:0;color:var(--muted);white-space:pre-wrap">${message}</p>
    </div>
  `;
}

function psaChangeBadge(change, days) {
  if (!change) return `<span class="psa-change pending"><b>${days}日</b> 蓄積中</span>`;
  const className = change.s === "急増化" ? "surge" : change.s === "増加" ? "increase" : change.s === "少ない" ? "small" : "flat";
  const delta = Number(change.d10 || 0);
  const observed = change.partial && Number(change.days) > 0 ? `（観測${fmt.format(change.days)}日）` : "";
  return `<span class="psa-change ${className}"><b>${days}日 ${escapeHtml(change.s)}</b> ${delta >= 0 ? "+" : ""}${fmt.format(delta)}枚${observed}</span>`;
}

function psaGrowthSummary(official) {
  const entry = [[7, official?.w7], [30, official?.w30], [90, official?.w90]].find(([, change]) => change);
  if (!entry) return { label: "推移蓄積中", className: "pending" };
  const [days, change] = entry;
  const className = change.s === "急増化" ? "surge" : change.s === "増加" ? "increase" : change.s === "少ない" ? "small" : "flat";
  return { label: `${days}日 ${change.s}${change.partial && Number(change.days) > 0 ? `（観測${change.days}日）` : ""}`, className };
}

function sourceAgeDays(value) {
  const date = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return Infinity;
  return Math.max(0, Math.floor((Date.now() - new Date(`${date}T00:00:00+09:00`).getTime()) / 86400000));
}

function releaseMaturityFromOfficial(official, card) {
  const match = String(official?.u || "").match(/\/(19|20)(\d{2})\//);
  if (!match) return { year: null, ageYears: null, key: "unknown", label: "発売年未取得", score: 45, legacyPromo: false };
  const year = Number(`${match[1]}${match[2]}`);
  const ageYears = Math.max(0, new Date().getFullYear() - year);
  const legacyPromo = ageYears >= 3 && /プロモ|promo/i.test(String(card?.name || ""));
  if (ageYears >= 3) return { year, ageYears, key: "mature", label: legacyPromo ? "旧プロモ・供給成熟" : "供給成熟・再販リスク低め", score: legacyPromo ? 95 : 90, legacyPromo };
  if (ageYears >= 1) return { year, ageYears, key: "established", label: "供給成熟途中", score: 68, legacyPromo: false };
  return { year, ageYears, key: "recent", label: "新しいカード", score: 30, legacyPromo: false };
}

function availablePsaPlans() {
  return Array.isArray(state.psaServices?.plans) ? state.psaServices.plans : [];
}

function selectedPsaPlan() {
  const compatibleId = state.psaPlan === "regular" ? "priority" : state.psaPlan;
  return availablePsaPlans().find(plan => plan.id === compatibleId);
}

function psaPriceBand(price) {
  const value = Math.max(0, Number(price || 0));
  const width = value < 30000 ? 5000 : value < 100000 ? 10000 : value < 300000 ? 25000 : 50000;
  const min = Math.floor(value / width) * width;
  return { key: `${width}:${min}`, min, max: min + width, width };
}

function evaluationPriceBand(price) {
  const value = Number(price || 0);
  if (value < 30000) return "under30k";
  if (value < 50000) return "30k-50k";
  if (value < 100000) return "50k-100k";
  if (value < 200000) return "100k-200k";
  return "over200k";
}

function learnedPercentileScore(value, distribution) {
  const number = Number(value || 0);
  if (!distribution || distribution.count < 8) return 50;
  const q25 = Number(distribution.q25 || 0);
  const q50 = Number(distribution.q50 || q25);
  const q75 = Number(distribution.q75 || q50);
  const q90 = Number(distribution.q90 || q75);
  if (number <= q25) return q25 > 0 ? Math.max(0, Math.round(number / q25 * 25)) : (number > 0 ? 25 : 0);
  if (number <= q50) return 25 + Math.round((number - q25) / Math.max(1, q50 - q25) * 25);
  if (number <= q75) return 50 + Math.round((number - q50) / Math.max(1, q75 - q50) * 25);
  if (number <= q90) return 75 + Math.round((number - q75) / Math.max(1, q90 - q75) * 15);
  return 100;
}

const median = decisionModel.median;
function psaPlanProblem() {
  if (state.psaServicesReadAttempted && !state.psaServices?.plans?.length) return 'PSA料金プラン未取得・判断保留';
  const plan = selectedPsaPlan();
  if (state.psaServicesReadAttempted && !plan) return '選択PSAプラン未取得・判断保留';
  return window.PsaPlanModel ? window.PsaPlanModel.problem(plan)
    : (!plan || !(Number(plan.price) > 0) || plan.validationStatus === 'held' ? 'PSA料金・納期確認待ち' : null);
}

function psaPlanSubmissionProblem() {
  const plan = selectedPsaPlan();
  if (plan?.membershipRequired && !state.ccMember) return "Collectors Club 未入会・バルクは比較試算のみ";
  return window.PsaPlanModel?.submissionProblem?.(plan, Date.now()) || null;
}

// Cards the owner really puts in one submission (same numbers as work/digest-user-profiles.json, held together by
// test_usual_submission). Only a search opened without conditions starts from these: the formal conditions and their
// audits keep the number they were approved with.
const USUAL_SUBMISSION = { priority: 3, value: 6 };

// A plan set beside the searched one is worked out with its own usual number of cards, unless a number was typed in.
function psaPlanCosts(plan, searched = state.psaPlan) {
  const usual = plan?.id !== searched && state.submissionCount === USUAL_SUBMISSION[searched] ? USUAL_SUBMISSION[plan?.id] : null;
  return window.PsaPlanModel.costs(state.psaServices, plan, usual || state.submissionCount, state.ccCards);
}

function psaPlanLockDays(plan) {
  return window.PsaPlanModel?.lockDays(plan) ?? null;
}

function applyPsaPlan({ updateLockDays = false } = {}) {
  const plan = selectedPsaPlan();
  if (!plan) {
    state.fee = state.psaFeeFromUrl;
    state.psaHandlingFee = null;
    els.feeInput.value = state.fee ?? "";
    if (updateLockDays) els.lockDaysInput.value = "";
    if (els.psaPlanSummary) els.psaPlanSummary.textContent = "PSA料金プラン未取得・判断保留";
    return;
  }
  const costs = psaPlanCosts(plan);
  const {share} = costs;
  state.psaHandlingFee = share.perCard;
  state.fee = state.psaFeeFromUrl ?? costs.total;
  const lockDays = psaPlanLockDays(plan);
  els.psaPlanInput.value = plan.id;
  els.feeInput.value = state.fee ?? "";
  if (updateLockDays) els.lockDaysInput.value = lockDays ?? "";
  if (els.psaPlanSummary) {
    const delivery = plan.businessDays ? `${fmt.format(plan.businessDays)}営業日（約${fmt.format(plan.calendarDays)}日）` : "納期未取得";
    const lockEstimate = lockDays != null ? ` / 資金ロック目安 ${fmt.format(lockDays)}日` : "";
    const checkedAt = plan.verifiedAt || state.psaServices?.checkedAt || state.psaServices?.updatedAt;
    const checkStatus = { "official-page-normal-browser": "（公式ページを手動確認）", "official-announcement": "（公式告知）" }[plan.verificationMethod]
      ?? (state.psaServices?.checkStatus === "failed" ? "（確認失敗・前回値）" : "");
    const checkedText = checkedAt ? ` / 料金確認 ${checkedAt}${checkStatus}` : "";
    const membershipCost = costs.annual ? `＋¥${fmt.format(costs.perCard)}（年会費 ¥${fmt.format(costs.annual)}÷${fmt.format(state.ccCards)}枚＝¥${fmt.format(costs.perCard)}/枚）` : "";
    const shareLabel = share.total == null ? "手数料"
      : `申込ごとの事務手数料・保険 ¥${fmt.format(share.total)}÷${fmt.format(share.cards)}枚`;
    const price = costs.total == null ? "料金未取得"
      : `公式 ¥${fmt.format(plan.price)}＋${shareLabel} ¥${fmt.format(state.psaHandlingFee)}${membershipCost}＝¥${fmt.format(costs.total)}`;
    els.psaPlanSummary.textContent = `${price} / ${delivery}${lockEstimate} / 申告価格 ¥${fmt.format(plan.declaredValueMax)}以下${checkedText}`;
    if (state.psaFeeFromUrl != null && costs.official != null && state.psaFeeFromUrl !== costs.official) {
      els.psaPlanSummary.textContent += ` / URL の鑑定費 ¥${fmt.format(state.psaFeeFromUrl)} は現在の公式料金 ¥${fmt.format(costs.official)} と違います`;
    } else if (state.fee !== costs.total) {
      els.psaPlanSummary.textContent += ` / 計算に使うURLの鑑定費 ¥${fmt.format(state.fee)}`;
    }
    const minimum = plan.minCardsPerSubmission;
    if (state.submissionCount < minimum) {
      els.psaPlanSummary.textContent += ` / ${plan.name}は1回${fmt.format(minimum)}枚以上が必要`;
    }
    if(plan.calendarDaysBasis==='weekday-estimate')els.psaPlanSummary.textContent+=' / 暦日は週5営業日の概算・祝日未加算、輸送余裕7日と売却/入金待ちは別';
    const submissionProblem = psaPlanSubmissionProblem();
    if (submissionProblem) els.psaPlanSummary.textContent += ` / ${submissionProblem}`;
    const planProblem = psaPlanProblem();
    if (planProblem) els.psaPlanSummary.textContent = `判断保留：${planProblem} / ${els.psaPlanSummary.textContent}`;
  }
}

function populatePsaPlans({ updateLockDays = false } = {}) {
  const plans = availablePsaPlans();
  const missing = selectedPsaPlan() ? [] : [{id: state.psaPlan, name: "選択プラン未取得"}];
  els.psaPlanInput.innerHTML = [...missing, ...plans].map((plan) =>
    `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.name)}${plan.available === false ? "（受付停止）" : ""}</option>`).join("");
  els.psaPlanInput.value = state.psaPlan;
  applyPsaPlan({ updateLockDays });
}

function mergePsaDisplayHistory(data,recovered={cards:{}}){
  return Object.fromEntries(Object.entries(data?.cards||{}).map(([key,original])=>{
    const identity=data.identities?.[key],source=data.sources?.[key],extra=recovered?.cards?.[key];
    const known=new Set(original.filter(r=>r[3]?.sourceUrl===source&&r[3]?.specificationIdentity===identity&&/T\d{2}:/.test(r[3]?.observedAt||'')).map(r=>r[0]));
    const add=identity&&source&&extra?.identity===identity&&extra?.sourceUrl===source?(extra.points||[]).filter(r=>!known.has(r[0])):[];
    let segment=[];
    for(const r of [...original,...add].sort((a,b)=>Date.parse(a[3]?.observedAt)-Date.parse(b[3]?.observedAt))){
      const at=Date.parse(r[3]?.observedAt);if(!/T\d{2}:/.test(r[3]?.observedAt||'')||!Number.isFinite(at)||at>Date.now())continue;
      if(!identity||!source||r[3]?.specificationIdentity!==identity||r[3]?.sourceUrl!==source){segment=[];continue;}
      if(!Number.isInteger(r[1])||!Number.isInteger(r[2])||r[1]<0||r[2]<r[1])continue;
      segment.push(r);
    }
    return [key,segment];
  }));
}
async function renderPsaHistory(details) {
  const revision=uiDataManifest?.revision||'legacy';
  if (details.dataset.loaded === "1"&&details.dataset.popHistoryRevision===revision) return;
  if(state.psaHistoryRevision!==revision){state.psaHistoryCache={};state.psaHistoryRevision=revision;}
  const id = details.dataset.psaHistory;
  const shard = details.dataset.psaShard;
  const target = details.querySelector("[data-psa-chart]");
  if (!id || !shard || !target) return;
  target.textContent = "履歴を読み込み中…";
  try {
    if (!state.psaHistoryCache[shard]) {
      const data = await fetchJsonMaybe(`./data/psa-history/${shard}.json`,{detail:true,affectsCalculation:false});
      const recoveryFile=`data/psa-pop-recovered/${shard}.json`;
      const recovered=uiDataManifest?.hashes?.[recoveryFile]?await fetchJsonMaybe('./'+recoveryFile,{detail:true,affectsCalculation:false}):null;
      if(!data||(uiDataManifest?.hashes?.[recoveryFile]&&!recovered))throw new Error('履歴原票の読込失敗・比較不足とは別です');
      if((uiDataManifest?.revision||'legacy')!==revision)return;
      state.psaHistoryCache[shard] = mergePsaDisplayHistory(data,recovered);
    }
    const rows = state.psaHistoryCache[shard]?.[id] || [];
    if (rows.length < 2) {
      target.innerHTML = '<p class="psa-chart-empty">推移を蓄積中です。2回目の取得後から線グラフを表示します。</p>';
      details.dataset.loaded = "1";
      details.dataset.popHistoryRevision=revision;
      return;
    }
    const width = 360, height = 120, left = 72, pad = 13;
    const maxValue = Math.max(...rows.flatMap((row) => [Number(row[1] || 0), Number(row[2] || 0)]), 1);
    const start = Date.parse(rows[0][3].observedAt), end = Date.parse(rows.at(-1)[3].observedAt);
    const yAt = value => height - pad - value / maxValue * (height - pad * 2);
    const points = (index) => rows.map(row => {
      const time = end > start ? (Date.parse(row[3].observedAt) - start) / (end - start) : 0;
      const x = left + time * (width - left - pad);
      return `${x.toFixed(1)},${yAt(Number(row[index] || 0)).toFixed(1)}`;
    }).join(" ");
    const ticks = [...new Set([0, Math.floor(maxValue / 2), maxValue])].map(value => {
      const y = yAt(value);
      return `<line class="psa-chart-gridline" x1="${left}" x2="${width - pad}" y1="${y}" y2="${y}"></line>
        <text class="psa-chart-tick" x="${left - 6}" y="${y + 4}" text-anchor="end">${fmt.format(value)}</text>`;
    }).join("");
    const first = rows[0], last = rows[rows.length - 1];
    target.innerHTML = `${psaOfficialPopGlance({id,official:state.psaPopulation[id]},true)}
      <svg class="psa-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="PSA10枚数とTOTAL枚数の推移">
        ${ticks}
        <polyline class="psa-line-total" points="${points(2)}"></polyline>
        <polyline class="psa-line-ten" points="${points(1)}"></polyline>
      </svg>
      <div class="psa-chart-legend"><span class="ten">PSA10</span><span class="total">TOTAL</span><small>${first[0]} → ${last[0]} / ${rows.length}記録</small></div>
    `;
    details.dataset.loaded = "1";
    details.dataset.popHistoryRevision=revision;
  } catch {
    target.textContent = "履歴を読み込めませんでした。";
  }
}

const sorters = {
  "currentBreakEven-desc": (a, b) => currentMarketModel.compareCaps(currentMarketView(a), currentMarketView(b)),
  "roi-desc": (a, b) => compareSearchNumbers(searchProfitView(a).psa10Roi, searchProfitView(b).psa10Roi),
  "roi-asc": (a, b) => compareSearchNumbers(searchProfitView(a).psa10Roi, searchProfitView(b).psa10Roi, true),
  "profit-desc": (a, b) => compareSearchNumbers(searchProfitView(a).psa10Profit, searchProfitView(b).psa10Profit),
  "profit-asc": (a, b) => compareSearchNumbers(searchProfitView(a).psa10Profit, searchProfitView(b).psa10Profit, true),
  "expectedRoi-desc": (a, b) => compareSearchNumbers(searchProfitView(a).economics?.expectedRoi, searchProfitView(b).economics?.expectedRoi),
  "expectedRoi-asc": (a, b) => compareSearchNumbers(searchProfitView(a).economics?.expectedRoi, searchProfitView(b).economics?.expectedRoi, true),
  "psaRecommend-desc": (a, b) => Number(b.psaDecision?.recommended) - Number(a.psaDecision?.recommended) || (b.psaDecision?.annualEfficiency ?? -Infinity) - (a.psaDecision?.annualEfficiency ?? -Infinity),
  "overall-desc": (a, b) => (b.overallAssessment?.score ?? -Infinity) - (a.overallAssessment?.score ?? -Infinity) || b.roi - a.roi,
  "buyLimitClean-desc": (a, b) => (b.buyLimits?.clean?.maxPrice ?? -Infinity) - (a.buyLimits?.clean?.maxPrice ?? -Infinity),
  "buyLimitScratch-desc": (a, b) => (b.buyLimits?.scratch?.maxPrice ?? -Infinity) - (a.buyLimits?.scratch?.maxPrice ?? -Infinity),
  "exit-desc": (a, b) => (b.overallAssessment?.exitLiquidity ?? -Infinity) - (a.overallAssessment?.exitLiquidity ?? -Infinity) || b.psaTx30d - a.psaTx30d,
  "futureScore-desc": (a, b) => (b.futurePriceForecast?.score ?? -Infinity) - (a.futurePriceForecast?.score ?? -Infinity) || b.roi - a.roi,
  "floorScore-desc": (a, b) => (b.marketStability?.score ?? -Infinity) - (a.marketStability?.score ?? -Infinity) || b.roi - a.roi,
  "storeDemand-desc": (a, b) => (b.buybackAnalysis?.score ?? -Infinity) - (a.buybackAnalysis?.score ?? -Infinity) || b.buybackShops - a.buybackShops,
  "buybackRatio-desc": (a, b) => (b.buybackAnalysis?.ratioMedian ?? -Infinity) - (a.buybackAnalysis?.ratioMedian ?? -Infinity) || b.buybackPrice - a.buybackPrice,
  "downside-asc": (a, b) => (a.futurePriceForecast?.downsidePct ?? Infinity) - (b.futurePriceForecast?.downsidePct ?? Infinity),
  "forecastPrice-desc": (a, b) => (b.futurePriceForecast?.predictedPrice ?? -Infinity) - (a.futurePriceForecast?.predictedPrice ?? -Infinity),
  "forecastPrice-asc": (a, b) => (a.futurePriceForecast?.predictedPrice ?? Infinity) - (b.futurePriceForecast?.predictedPrice ?? Infinity),
  "expectedProfit-desc": (a, b) => (searchProfitView(b).economics?.expectedProfit ?? -Infinity) - (searchProfitView(a).economics?.expectedProfit ?? -Infinity),
  "expectedProfit-asc": (a, b) => compareSearchNumbers(searchProfitView(a).economics?.expectedProfit, searchProfitView(b).economics?.expectedProfit, true),
  "stressExpectedProfit-desc": (a, b) => (b.buyLimits?.clean?.supplyStressAtFinal?.expectedProfit ?? -Infinity) - (a.buyLimits?.clean?.supplyStressAtFinal?.expectedProfit ?? -Infinity),
  "stressExpectedRoi-desc": (a, b) => (b.buyLimits?.clean?.supplyStressAtFinal?.expectedRoi ?? -Infinity) - (a.buyLimits?.clean?.supplyStressAtFinal?.expectedRoi ?? -Infinity),
  "annualEfficiency-desc": (a, b) => (b.psaDecision?.annualEfficiency ?? -Infinity) - (a.psaDecision?.annualEfficiency ?? -Infinity),
  "cardEfficiency-desc": (a,b) => compareSearchNumbers(efficiencySearchValue(cardEfficiency(a)),efficiencySearchValue(cardEfficiency(b))),
  "cardEfficiency-asc": (a,b) => compareSearchNumbers(efficiencySearchValue(cardEfficiency(a)),efficiencySearchValue(cardEfficiency(b)),true),
  "capitalShare-asc": (a, b) => (a.psaDecision?.capitalShare ?? Infinity) - (b.psaDecision?.capitalShare ?? Infinity),
  "tx-desc": (a, b) => b.saleTx30d - a.saleTx30d,
  "tx-asc": (a, b) => a.saleTx30d - b.saleTx30d,
  "tx7-desc": (a, b) => b.saleTx7d - a.saleTx7d,
  "tx7-asc": (a, b) => a.saleTx7d - b.saleTx7d,
  "combined30-desc": (a, b) => b.combined30 - a.combined30,
  "combined7-desc": (a, b) => b.combined7 - a.combined7,
  "cardrushDrop30-desc": (a, b) => (b.shopDrop30 ?? -Infinity) - (a.shopDrop30 ?? -Infinity),
  "cardrushDrop7-desc": (a, b) => (b.shopDrop7 ?? -Infinity) - (a.shopDrop7 ?? -Infinity),
  "buyback90-desc": (a, b) => b.buyback90 - a.buyback90,
  "buyback30-desc": (a, b) => b.buyback30 - a.buyback30,
  "buyback7-desc": (a, b) => b.buyback7 - a.buyback7,
  "buybackPrice-desc": (a, b) => b.buybackPrice - a.buybackPrice,
  "buybackPrice-asc": (a, b) => (a.buybackPrice || Infinity) - (b.buybackPrice || Infinity),
  "buybackAvg30-desc": (a, b) => b.buybackAvg30 - a.buybackAvg30,
  "buybackAvg30-asc": (a, b) => (a.buybackAvg30 || Infinity) - (b.buybackAvg30 || Infinity),
  "buybackShops-desc": (a, b) => b.buybackShops - a.buybackShops,
  "psaTx-desc": (a, b) => b.psaTx30d - a.psaTx30d,
  "psaTx-asc": (a, b) => a.psaTx30d - b.psaTx30d,
  "psaTx7-desc": (a, b) => b.psaTx7d - a.psaTx7d,
  "psaTx7-asc": (a, b) => a.psaTx7d - b.psaTx7d,
  "chg30-desc": (a, b) => (b.chg30 ?? -Infinity) - (a.chg30 ?? -Infinity),
  "chg30-asc": (a, b) => (a.chg30 ?? Infinity) - (b.chg30 ?? Infinity),
  "chg7-desc": (a, b) => (b.chg7 ?? -Infinity) - (a.chg7 ?? -Infinity),
  "chg7-asc": (a, b) => (a.chg7 ?? Infinity) - (b.chg7 ?? Infinity),
  "psa-desc": (a, b) => b.psa10 - a.psa10,
  "psa-asc": (a, b) => a.psa10 - b.psa10,
  "psaMin-desc": (a, b) => (b.snkPsa10Min ?? -Infinity) - (a.snkPsa10Min ?? -Infinity),
  "psaMin-asc": (a, b) => (a.snkPsa10Min ?? Infinity) - (b.snkPsa10Min ?? Infinity),
  "price-asc": (a, b) => a.price - b.price,
  "price-desc": (a, b) => b.price - a.price,
  "listings-desc": (a, b) => (b.snkListings ?? -Infinity) - (a.snkListings ?? -Infinity),
  "listings-asc": (a, b) => (a.snkListings ?? Infinity) - (b.snkListings ?? Infinity),
  "days-desc": (a, b) => (b.days ?? -Infinity) - (a.days ?? -Infinity),
  "days-asc": (a, b) => (a.days ?? Infinity) - (b.days ?? Infinity),
  "updated-desc": (a, b) => String(b.tLastAt || "").localeCompare(String(a.tLastAt || "")),
  "updated-asc": (a, b) => String(a.tLastAt || "").localeCompare(String(b.tLastAt || "")),
  "tvel-desc": (a, b) => (b.tvel ?? -Infinity) - (a.tvel ?? -Infinity),
  "tvel-asc": (a, b) => (a.tvel ?? Infinity) - (b.tvel ?? Infinity),
  "snkrRawProfit-desc": (a, b) => (b.snkrRawFlip?.profit ?? -Infinity) - (a.snkrRawFlip?.profit ?? -Infinity),
  "snkrRawRoi-desc": (a, b) => (b.snkrRawFlip?.roi ?? -Infinity) - (a.snkrRawFlip?.roi ?? -Infinity),
  "snkrRawTx30-desc": (a, b) => (b.snkrRawFlip?.sold30Count ?? -Infinity) - (a.snkrRawFlip?.sold30Count ?? -Infinity),
};

function normalize(v) {
  return searchIndexModel?.normalize ? searchIndexModel.normalize(v) : String(v || "").toLowerCase().trim();
}

function compactSearch(v) {
  return searchIndexModel?.compact ? searchIndexModel.compact(v) : normalize(v).replace(/[^0-9a-z\u3040-\u30ff\u3400-\u9fff]+/gi, "");
}

function roundToStep(value, step = 1000) {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value / step) * step);
}

function floorToStep(value, step = 500) {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value / step) * step);
}

function calcGuideBuyPrice(psa10, hitRate, fee, targetRoi, psa9Rate = 0.75) {
  const roi = targetRoi / 100;
  const saleMultiplier = Math.max(0, 1 - state.saleFeeRate / 100);
  const numerator = hitRate * psa10 * saleMultiplier - state.saleExtraCost - fee * (1 + roi);
  const denominator = roi + 1 - (1 - hitRate) * psa9Rate * saleMultiplier;
  if (!(denominator > 0)) return null;
  return roundToStep(numerator / denominator);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatJstTimestamp(value) {
  if (!value) return "未記録";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return `${value}（時刻未取得）`;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return String(value);
  const formatter = formatJstTimestamp.formatter ||= new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  });
  return formatter.format(parsed);
}

function cardDate(value) {
  return value ? formatJstTimestamp(value).slice(0, 10).replaceAll("/", "-") : "未取得";
}

function cardDays(value) {
  return Number.isFinite(value) ? `${Number(value.toFixed(1))}日` : "—";
}

function cardYen(value) {
  return Number.isFinite(value) ? `¥${fmt.format(Math.round(value))}` : "—";
}

function cardPercent(value) {
  return Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";
}

function formatDuration(milliseconds) {
  if (!Number.isFinite(milliseconds)) return "未記録";
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}分${String(seconds % 60).padStart(2, "0")}秒`;
}

function formatRate(value) {
  return Number.isFinite(value) ? `${Number(value).toFixed(2)}%` : "算出不可";
}

function renderCollectorDiagnostics(sourceId, diagnostics) {
  if (!diagnostics) return "";
  const failures = diagnostics.recentFailures || (diagnostics.lastFailure ? [diagnostics.lastFailure] : []);
  const failureRows = failures.length ? failures.slice(-5).reverse().map((failure) => `
    <tr>
      <td>${escapeHtml(failure.pageKey || failure.page || failure.cardId || "-")}</td>
      <td>${escapeHtml(String(failure.httpStatus ?? "通信未完了"))}</td>
      <td>${escapeHtml(failure.stage || "不明")}</td>
      <td>${fmt.format(Number(failure.retryCount || 0))}</td>
      <td><a href="${escapeHtml(failure.url || "#")}" target="_blank" rel="noreferrer">失敗URL</a></td>
      <td>${escapeHtml(failure.error || failure.exceptionName || "不明")}</td>
    </tr>`).join("") : "";
  const linkageMisses = diagnostics.linkageMisses || [];
  const linkageMissRows = linkageMisses.length ? linkageMisses.slice(-10).reverse().map((miss) => `
    <tr>
      <td>${escapeHtml(miss.cardId || "-")}</td>
      <td>${escapeHtml(miss.cardName || "-")}</td>
      <td>${escapeHtml(miss.reason || "一致候補なし")}</td>
      <td>${fmt.format(miss.candidateCount || 0)} / ${fmt.format(miss.matchCount || 0)}</td>
      <td><a href="${escapeHtml(miss.url || "#")}" target="_blank" rel="noreferrer">検索URL</a></td>
    </tr>`).join("") : "";
  const health = diagnostics.progressHealth;
  const healthHtml = health ? `<span>進捗状態 <b>${health.status === "stalled" ? `停滞（${fmt.format(health.stagnantRuns || 0)}回連続）` : "進行中"}</b></span>` : "";
  const campProgress = sourceId === "torecacamp" ? `
    <div class="collector-progress-grid">
      ${diagnostics.maintenanceMode ? `<span>運転区分 <b>初回一巡済み・新商品差分探索／既存価格再確認</b></span><span>再確認累計 <b>${fmt.format(diagnostics.maintenance?.refreshed || 0)}件・全価格最新とは別</b></span>` : ""}
      <span>現在位置 <b>${diagnostics.paginationMode === "sitemap" ? `${fmt.format(diagnostics.currentSitemapIndex || 1)}/${fmt.format(diagnostics.totalSitemaps || 44)}番目・${fmt.format(diagnostics.currentEntryIndex || 0)}件処理済み` : `${fmt.format(diagnostics.currentCursor || 0)}ページ`}</b></span>
      <span>完了単位 <b>${diagnostics.paginationMode === "sitemap" ? `${fmt.format(diagnostics.processedSitemapCount || 0)} / ${fmt.format(diagnostics.totalSitemaps || 44)}サイトマップ` : `${fmt.format(diagnostics.processedPageCount || 0)}ページ`}</b></span>
      <span>残りサイトマップ <b>${diagnostics.paginationMode === "sitemap" ? `${fmt.format(Math.max(0, (diagnostics.totalSitemaps || 44) - (diagnostics.processedSitemapCount || 0)))}件` : "旧一覧API"}</b></span>
      <span>初回巡回の推定残り商品 <b>${Number.isFinite(diagnostics.estimatedRemainingProducts) ? `${fmt.format(diagnostics.estimatedRemainingProducts)}件` : "集計中"}</b></span>
      ${diagnostics.maintenanceMode ? `<span>個別価格の再確認待ち <b>${Number.isFinite(diagnostics.maintenancePendingCount) ? `${fmt.format(diagnostics.maintenancePendingCount)}件` : "集計中"}</b></span>` : ""}
      <span>累計商品数 <b>${fmt.format(diagnostics.cumulativeProductCount || 0)}件</b></span>
      <span>累計紐付け <b>${fmt.format(diagnostics.cumulativeMatchedCount || 0)}件</b></span>
      <span>今回の新規紐付け <b>${fmt.format(diagnostics.newLinkCount || 0)}件</b></span>
      <span>今回の商品詳細取得 <b>${fmt.format(diagnostics.detailFetched || 0)}件</b></span>
      <span>重複URL除外 <b>${fmt.format(diagnostics.duplicateUrlCount || 0)}件</b></span>
      <span>重複商品ID除外 <b>${fmt.format(diagnostics.duplicateProductIdCount || 0)}件</b></span>
      ${healthHtml}
      <span>最後に成功 <b>${escapeHtml(String(diagnostics.lastSuccessfulPage || "未記録"))}</b></span>
      ${diagnostics.currentSitemapUrl ? `<span class="collector-stop-reason">処理URL <b><a href="${escapeHtml(diagnostics.currentSitemapUrl)}" target="_blank" rel="noreferrer">現在のサイトマップ</a></b></span>` : ""}
      ${diagnostics.stoppingReason ? `<span class="collector-stop-reason">停止理由 <b>${escapeHtml(diagnostics.stoppingReason)}</b></span>` : ""}
    </div>` : sourceId === "yuyutei" ? `
    <div class="collector-progress-grid">
      <span>今回の検索 <b>${fmt.format(diagnostics.startedTargetCount || 0)}件</b></span>
      <span>照合対象 <b>${fmt.format(diagnostics.searchableTargetCount || 0)}件</b></span>
      <span>現行検索済み <b>${fmt.format(diagnostics.searchedCurrentCount || 0)}件</b></span>
      <span>未検索・再確認待ち <b>${fmt.format(diagnostics.remainingSearchCount || 0)}件</b></span>
      <span>1回の処理上限 <b>${fmt.format(diagnostics.batchLimit || 0)}件</b></span>
      <span>再開位置 <b>${fmt.format(diagnostics.resumePosition || diagnostics.searchedCurrentCount || 0)}件処理後</b></span>
      <span>HTTP取得失敗 <b>${fmt.format(diagnostics.fetchFailureCount || 0)}件</b></span>
      <span>一致候補なし <b>${fmt.format(diagnostics.linkageMissCount || 0)}件</b></span>
      <span>今回の紐付け <b>${fmt.format(diagnostics.matchedCount || 0)}件</b></span>
      <span>一致なし <b>${fmt.format(diagnostics.noCandidateCount || 0)}件</b></span>
      <span>条件不一致 <b>${fmt.format(diagnostics.identityMismatchCount || 0)}件</b></span>
      <span>曖昧候補 <b>${fmt.format(diagnostics.ambiguousCount || 0)}件</b></span>
      <span>再試行キュー <b>${fmt.format(diagnostics.retryQueueCount || 0)}件</b></span>
      ${healthHtml}
      <span>最後に成功 <b>${escapeHtml(String(diagnostics.lastSuccessfulPage || "未記録"))}</b></span>
      ${diagnostics.priorityRemaining ? `<span class="collector-stop-reason">優先キュー残数 <b>${escapeHtml(Object.entries(diagnostics.priorityRemaining).map(([label, count]) => `${label} ${fmt.format(count)}件`).join(" / "))}</b></span>` : ""}
    </div>` : sourceId === "pokedata" ? `
    <div class="collector-progress-grid">
      <span>展開済みセット <b>${fmt.format(diagnostics.setCount || 0)}セット</b></span>
      <span>認証画面確認済み <b>${fmt.format(diagnostics.browserValidatedCards || 0)}/${fmt.format(diagnostics.linkedCards || 0)}枚・${formatRate(diagnostics.browserValidationPct)}</b></span>
      <span>価格付き成約1件以上 <b>${fmt.format(diagnostics.browserPricedCards || 0)}/${fmt.format(diagnostics.linkedCards || 0)}枚・${formatRate(diagnostics.pricedCardPct)}</b></span>
      <span>参照ページ無効 <b>${fmt.format(diagnostics.browserUnavailableCards || 0)}枚</b></span>
      <span>認証画面の取得行 <b>${fmt.format(diagnostics.browserCapturedRows || 0)}件</b></span>
      <span>価格付き行 <b>${fmt.format(diagnostics.browserPricedRows || 0)}件</b></span>
      <span>Raw / PSA10 / PSA9 採用 <b>${fmt.format(diagnostics.adoptedRawRows || 0)} / ${fmt.format(diagnostics.adoptedPsa10Rows || 0)} / ${fmt.format(diagnostics.adoptedPsa9Rows || 0)}件</b></span>
      <span>Raw有効中央値 <b>${fmt.format(diagnostics.usableRawMedianCards || 0)}/${fmt.format(diagnostics.linkedCards || 0)}枚・${formatRate(diagnostics.usableRawMedianPct)}</b></span>
      <span>PSA10有効中央値 <b>${fmt.format(diagnostics.usablePsa10MedianCards || 0)}/${fmt.format(diagnostics.linkedCards || 0)}枚・${formatRate(diagnostics.usablePsa10MedianPct)}</b></span>
      <span>PSA9有効中央値 <b>${fmt.format(diagnostics.usablePsa9MedianCards || 0)}/${fmt.format(diagnostics.linkedCards || 0)}枚・${formatRate(diagnostics.usablePsa9MedianPct)}</b></span>
      <span>全グレード十分 <b>${fmt.format(diagnostics.allGradesSufficientCards || 0)}/${fmt.format(diagnostics.linkedCards || 0)}枚・${formatRate(diagnostics.allGradesSufficientPct)}</b></span>
      <span class="collector-stop-reason">有効中央値の条件 <b>採用${fmt.format(diagnostics.medianPolicy?.minimumAdoptedCount || 3)}件以上 / ${escapeHtml(diagnostics.medianPolicy?.targetPeriod || "全取得期間（直近90日を加重）")}</b></span>
      <span>商品名確認不能 <b>${fmt.format(diagnostics.titleUnavailableRows || 0)}件</b></span>
      <span>公開API価格マスク <b>${fmt.format(diagnostics.publicApiMaskedRows || 0)}件</b></span>
      <span>元データ価格欠損 <b>${fmt.format(diagnostics.sourcePriceMissingRows || 0)}件</b></span>
      <span>価格形式解析失敗 <b>${fmt.format(diagnostics.formatParseFailureRows || 0)}件</b></span>
      <span>取得状態 <b>検証中／部分取得</b></span>
    </div>` : "";
  return `<details class="collector-diagnostics"><summary>取得処理の詳細</summary>
    ${campProgress}
    ${failureRows ? `<div class="collector-failure-table"><table><thead><tr><th>ページ・カード</th><th>HTTP</th><th>失敗工程</th><th>再試行</th><th>URL</th><th>例外</th></tr></thead><tbody>${failureRows}</tbody></table></div>` : `<p>直近バッチに通信・解析の失敗はありません。</p>`}
    ${linkageMissRows ? `<div class="collector-failure-table"><table><thead><tr><th>カードID</th><th>カード名</th><th>未紐付け理由</th><th>候補 / 一致</th><th>URL</th></tr></thead><tbody>${linkageMissRows}</tbody></table></div>` : ""}
  </details>`;
}

function renderSourceObservability() {
  const sources = state.updateStatus?.sources || {};
  const sourceList = Object.values(sources);
  if (els.freshnessSummary) {
    const failed = sourceList.filter((source) => source.status === "failed").length;
    const partial = sourceList.filter((source) => source.status === "partial").length;
    const stale = sourceList.filter((source) => !source.fresh && !["failed", "partial"].includes(source.status)).length;
    els.freshnessSummary.textContent = failed ? `失敗 ${fmt.format(failed)}件` : partial ? `部分取得 ${fmt.format(partial)}件` : stale ? `未完了 ${fmt.format(stale)}件` : "全取得元 更新済み";
  }
  if (auditIsOpen(els.dataFreshness)) {
    const cadenceLink = `<p>通常ジョブの間隔と、補完込みのカード別確認間隔は別集計です。<a href="./data/effective-price-cadence.json" target="_blank" rel="noopener">公開まで照合済みの実効確認間隔・6時間鮮度</a>（観測不足は蓄積中）</p>`;
    const pipelines = state.updateStatus?.pipelines || {};
    const stageLabels = { yuyutei: "遊々亭", priceEvidence: "状態A実売確認", psaLinkage: "PSA紐づけ候補", torecacamp: "トレカキャンプ", psaJapan: "PSA日本料金", shopBuyback: "Web買取表", snkrRaw: "スニダン素体", cardrush: "カードラッシュ", hareruya2: "晴れる屋2" };
    const stageStates = { completed: "対象の巡回完了", "reviewed-with-unavailable": "全件確認・取得不能あり", partial: "部分取得", "time-budget": "時間枠終了・次回再開", "queue-updated": "候補キュー更新（公式POP取得ではない）", stopped: "停止", "manual-action-required": "要手動対応", stalled: "進捗停滞" };
    const pipelineCards = cadenceLink + Object.values(pipelines).map((pipeline) => `<article class="source-status-card pipeline-card">
      <div class="source-status-head"><strong>${escapeHtml(pipeline.label || "更新処理")}</strong><b>${escapeHtml(pipeline.runClass || pipeline.status || "未記録")}</b></div>
      <dl>
        <div><dt>最終実行</dt><dd>${escapeHtml(formatJstTimestamp(pipeline.updatedAt))}</dd></div>
        <div><dt>処理 / 変更カード</dt><dd>${Number.isFinite(pipeline.processedCards) ? fmt.format(pipeline.processedCards) : "-"} / ${Number.isFinite(pipeline.changedCards) ? fmt.format(pipeline.changedCards) : "-"}</dd></div>
        <div><dt>外部取得 / 外部変更</dt><dd>${Number.isFinite(pipeline.externalFetchedCards) ? fmt.format(pipeline.externalFetchedCards) : "-"} / ${Number.isFinite(pipeline.externalChangedCards) ? fmt.format(pipeline.externalChangedCards) : "-"}</dd></div>
        <div><dt>既存データ再計算</dt><dd>${Number.isFinite(pipeline.recalculatedCards) ? fmt.format(pipeline.recalculatedCards) : "-"}</dd></div>
        <div><dt>変更なし / 取得失敗</dt><dd>${Number.isFinite(pipeline.unchangedCards) ? fmt.format(pipeline.unchangedCards) : "-"} / ${Number.isFinite(pipeline.fetchFailures) ? fmt.format(pipeline.fetchFailures) : "-"}</dd></div>
        <div><dt>HTTP / キャッシュ</dt><dd>${Number.isFinite(pipeline.httpRequests) ? fmt.format(pipeline.httpRequests) : "-"} / ${Number.isFinite(pipeline.cacheHits) ? fmt.format(pipeline.cacheHits) : "-"}</dd></div>
        <div><dt>キャッシュ率</dt><dd>${Number.isFinite(pipeline.cacheRatePct) ? `${pipeline.cacheRatePct.toFixed(1)}%` : "-"}</dd></div>
        <div><dt>処理時間</dt><dd>${escapeHtml(formatDuration(pipeline.durationMs))}</dd></div>
        <div><dt>再生成ファイル</dt><dd>${Number.isFinite(pipeline.regeneratedFiles) ? fmt.format(pipeline.regeneratedFiles) : "-"}</dd></div>
        <div><dt>LLM / Codex</dt><dd>${fmt.format(pipeline.llmCalls || 0)} / ${fmt.format(pipeline.codexCalls || 0)}回</dd></div>
      </dl>
      <p>チェックポイント: ${escapeHtml(pipeline.checkpoint || "不要")}</p>
      ${pipeline.sourceStages ? `<details class="backfill-stage-details"><summary>取得元ごとの進捗・停止理由・実行時間</summary>${Object.entries(pipeline.sourceStages).map(([id, stage]) => {
        const position = stage.position || {};
        const resume = id === "yuyutei" ? `残り${fmt.format(position.remaining ?? 0)}件 / 最終ページ ${position.lastSuccessfulPage || "未記録"}`
          : id === "priceEvidence" ? `確認${fmt.format(position.inspected ?? 0)}件 / 取得不能${fmt.format(position.unavailable ?? 0)}件 / 残り${fmt.format(position.remaining ?? 0)}件 / 次 ${position.resumeCardId || "未記録"}`
          : id === "torecacamp" ? `サイトマップ${position.sitemap || "-"}/${position.totalSitemaps || "-"} / 商品位置${position.productIndex ?? "-"}`
          : id === "psaLinkage" ? `未紐づけ${fmt.format(position.unlinked ?? 0)}件（候補整理のみ）` : "取得処理結果・補完成果は別集計";
        const stageState = stage.status === 'process-success' ? '処理成功（停止・取得成果は取得元の欄で確認）' : stage.status === 'failed' ? '取得失敗・正常値保持' : stage.status === "time-budget" && !stage.batches ? "未実行・時間枠終了" : stageStates[stage.status] || stage.status || "未実行";
        return `<div class="backfill-stage-row"><strong>${escapeHtml(stageLabels[id] || id)}：${escapeHtml(stageState)}</strong><span>${escapeHtml(resume)}</span><small>実行 ${escapeHtml(formatDuration(stage.durationMs))} / ${fmt.format(stage.batches || 0)}バッチ${stage.reason ? ` / 停止理由：${escapeHtml(stage.reason)}` : ""}</small></div>`;
      }).join("")}</details>` : ""}
    </article>`).join("");
    const sourceCards = Object.entries(sources).map(([sourceId, source]) => {
      const className = source.status === "failed" ? "failed" : source.status === "partial" ? "partial" : source.fresh ? "fresh" : "stale";
      const statusLabel = source.acquisitionStopped || ["manual-wait", "manual-action-required"].includes(source.status) ? "停止・手動対応待ち" : source.status === "failed" ? "失敗" : source.status === "partial" ? sourceId === "yuyutei" ? "巡回中／部分成功" : Number(source.fetchFailureCount || 0) > 0 ? "一部失敗" : "部分成功" : source.fresh ? "成功・最新" : source.status === "success" ? "成功・日付が古い" : "未記録";
      const count = Number.isFinite(source.acquiredCount) ? fmt.format(source.acquiredCount) : "未記録";
      const failures = Number.isFinite(source.fetchFailureCount) ? fmt.format(source.fetchFailureCount) : "未記録";
      const updated = Number.isFinite(source.updatedCount) ? fmt.format(source.updatedCount) : "未記録";
      const history = (state.updateHistory?.sources?.[sourceId] || []).slice(-5).reverse();
      const previousAcquired = Number(history[1]?.acquiredCount);
      const acquiredDelta = Number.isFinite(previousAcquired) && Number.isFinite(source.acquiredCount)
        ? Number(source.acquiredCount) - previousAcquired
        : null;
      const previousComparison = Number.isFinite(acquiredDelta) ? `${acquiredDelta >= 0 ? "+" : ""}${fmt.format(acquiredDelta)}件` : "比較不可";
      const diagnosticsHtml = renderCollectorDiagnostics(sourceId, source.diagnostics);
      const monitor = state.updateStatus?.unifiedMonitor?.rows?.[sourceId];
      const operation = state.updateStatus?.unifiedMonitor?.operation?.sources?.[sourceId];
      const operationHtml = operation ? `<p class="source-operation"><b>${escapeHtml(operation.states.join("／"))}</b><br><small>最終取得 ${escapeHtml(formatJstTimestamp(operation.acquiredAt))} / 保存 ${escapeHtml(formatJstTimestamp(operation.savedAt))} / 公開 ${escapeHtml(formatJstTimestamp(operation.publishedAt))}</small></p><details><summary>稼働判定の根拠</summary><p>定期取得・保存・公開確認 ${escapeHtml(formatJstTimestamp(operation.periodicSuccessAt))} / 最後の定期 ${escapeHtml(operation.latestScheduledStatus)}</p><p>${escapeHtml(operation.publicationBasis)}</p>${operation.scheduledError ? `<p>最後の定期失敗は、手動取得成功とは別記録です。</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(operation.scheduledError)}</pre>` : ""}</details>` : "";
      const monitorHtml = monitor ? `<details class="source-run-history"><summary>統一監視・カード別鮮度</summary><p>公開main反映 ${escapeHtml(formatJstTimestamp(monitor.publishedAt))} / 残件 ${monitor.remaining ?? "未記録"}</p><p>新規取得 ${monitor.newAcquired ?? "未記録"} / 新規紐付け ${monitor.newLinked ?? "未記録"} / 有効値純増 ${monitor.usableNet ?? "未記録"}</p><p>最後の進捗 ${escapeHtml(formatJstTimestamp(monitor.lastProgressAt))}</p><p>鮮度充足 ${monitor.freshnessPct == null ? "カード別日時未記録" : `${monitor.freshnessPct}%（${monitor.freshCards}/${monitor.targetCards}枚）`}。48時間以内、素体24時間以内／全掲載カード</p>${monitor.stopReason ? `<p>停止理由 ${escapeHtml(monitor.stopReason)}</p>` : ""}${monitor.failureUrl ? `<a href="${escapeHtml(monitor.failureUrl)}" target="_blank" rel="noreferrer">対応するActions実行を確認</a>` : ""}</details>` : "";
      const historyHtml = history.length ? `<details class="source-run-history"><summary>直近${fmt.format(history.length)}回の処理履歴</summary>${history.map((run) => `<div><b>${escapeHtml(formatJstTimestamp(run.startedAt || run.lastAttemptAt))}</b><span>${escapeHtml(run.sourceState || run.status || "未記録")}</span><small>終了 ${escapeHtml(formatJstTimestamp(run.endedAt))} / 取得 ${Number.isFinite(run.acquiredCount) ? fmt.format(run.acquiredCount) : "-"} / 更新 ${Number.isFinite(run.updatedCount) ? fmt.format(run.updatedCount) : "-"}${run.lastError ? ` / ${escapeHtml(run.lastError)}` : ""}</small></div>`).join("")}</details>` : "";
      return `<article class="source-status-card ${className}">
        <div class="source-status-head"><strong>${escapeHtml(source.label)}</strong><b>${escapeHtml(operation ? operation.states.filter(s => s !== "設定有効").join("／") : statusLabel)}</b></div>
        ${operationHtml}
        <p>取得結果：${escapeHtml(statusLabel)}（定期稼働・全カード鮮度とは別）</p>
        <dl>
          <div><dt>最終試行</dt><dd>${escapeHtml(formatJstTimestamp(source.lastAttemptAt))}</dd></div>
          <div><dt>開始・終了</dt><dd>${escapeHtml(formatJstTimestamp(source.startedAt))}<br>${escapeHtml(formatJstTimestamp(source.endedAt))}</dd></div>
          <div><dt>最終成功</dt><dd>${escapeHtml(formatJstTimestamp(source.lastSuccessAt))}</dd></div>
          <div><dt>所要時間</dt><dd>${escapeHtml(formatDuration(source.durationMs))}</dd></div>
          <div><dt>取得件数</dt><dd>${count}</dd></div>
          <div><dt>前回比</dt><dd>${previousComparison}</dd></div>
          <div><dt>更新件数</dt><dd>${updated}</dd></div>
          <div><dt>取得失敗数</dt><dd>${failures}</dd></div>
          <div><dt>実行workflow</dt><dd>${escapeHtml(source.workflow || "未記録")}</dd></div>
          <div><dt>実行環境</dt><dd>${escapeHtml(source.executionEnvironment || "過去履歴・未記録")}</dd></div>
          <div><dt>予定</dt><dd>${escapeHtml(source.scheduleLabel || "自動更新なし")}</dd></div>
          <div><dt>Actions遅延</dt><dd>${Number.isFinite(source.actionsDelayMinutes) ? `${fmt.format(source.actionsDelayMinutes)}分` : "対象外／未記録"}</dd></div>
          <div><dt>連続失敗</dt><dd>${fmt.format(source.consecutiveFailures || 0)}回</dd></div>
          <div><dt>更新期限</dt><dd>${source.stale ? `期限超過（${Number.isFinite(source.ageHours) ? `${source.ageHours}時間` : "成功履歴なし"}）` : `期限内（${fmt.format(source.updateTtlHours || 0)}時間）`}</dd></div>
          <div><dt>次回予定</dt><dd>${source.automatic ? escapeHtml(formatJstTimestamp(source.nextScheduledAt)) : "自動更新なし"}</dd></div>
        </dl>
        <p>${escapeHtml(source.sourceState || "処理履歴を次回更新から記録")}</p>
        ${source.diagnostics?.externalBlock ? `<p class="source-blocked">外部要因: ${escapeHtml(source.diagnostics.externalBlock.message || "アクセス制限")}</p>` : ""}
        ${source.syncStatus ? `<p>Git同期: ${escapeHtml(source.syncStatus)}${source.syncError ? ` / ${escapeHtml(source.syncError)}` : ""}</p>` : ""}
        ${source.publishStatus ? `<p>公開: ${escapeHtml(source.publishStatus)}${source.publishError ? ` / ${escapeHtml(source.publishError)}` : ""}</p>` : ""}
        ${source.lastError ? `<details><summary>直近エラー・詳細ログ</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(source.lastError)}</pre></details>` : ""}
        ${diagnosticsHtml}
        ${monitorHtml}
        ${sourceId === "psaOfficial" && state.updateStatus?.unifiedMonitor?.pc ? `<details class="source-run-history"><summary>PCタスク独立監視：${escapeHtml(state.updateStatus.unifiedMonitor.pc.health?.status || "未観測")}</summary><p>${escapeHtml(state.updateStatus.unifiedMonitor.pc.health?.reason || "")}</p><p>観測 ${escapeHtml(formatJstTimestamp(state.updateStatus.unifiedMonitor.pc.observedAt))}</p>${(state.updateStatus.unifiedMonitor.pc.tasks || []).map((t) => `<p>${escapeHtml(t.name)} / ${escapeHtml(t.target)} / 結果 ${t.result} / ${escapeHtml(formatJstTimestamp(t.lastRun))}${t.preStartFailure ? " / 起動前失敗" : ""}</p>`).join("")}</details>` : ""}
        ${historyHtml}
      </article>`;
    }).join("");
    const governance = state.evaluationGovernance;
    const learningCard = governance ? `<article class="source-status-card ${governance.appliedToProduction ? "fresh" : "stale"}">
      <div class="source-status-head"><strong>評価モデル学習</strong><b>${governance.appliedToProduction ? "本番反映済み" : "候補のみ・本番固定"}</b></div>
      <dl>
        <div><dt>候補データ件数</dt><dd>${fmt.format(governance.candidateSampleSize || 0)}</dd></div>
        <div><dt>候補ID</dt><dd>${escapeHtml(governance.candidateHash || "未生成")}</dd></div>
        <div><dt>30日検証</dt><dd>${fmt.format(governance.validation?.walkForward30Evaluated || 0)} / ${fmt.format(governance.minimums?.walkForward30 || 0)}件</dd></div>
        <div><dt>出口検証</dt><dd>${fmt.format(governance.validation?.exitEvaluated || 0)} / ${fmt.format(governance.minimums?.exit || 0)}件</dd></div>
        <div><dt>係数変更上限</dt><dd>${fmt.format(governance.minimums?.maximumParameterChangePct || 0)}%</dd></div>
        <div><dt>ロールバック</dt><dd>${governance.rollbackAvailable ? "可能" : "初回"}</dd></div>
      </dl>
      <p>${escapeHtml(governance.reason || "検証状況未記録")}</p>
      <p>需給の時系列検証は別のシャドーモデルです。本番上限・GOへ未適用。<a href="./data/supply-demand-validation-summary.json" target="_blank" rel="noreferrer">期間別の標本・採用条件</a>／<a href="./data/supply-demand-validation-details.json" target="_blank" rel="noreferrer">必要時のみ検証詳細</a></p>
    </article>` : "";
    const unified = state.updateStatus?.unifiedMonitor;
    const operationSummary = unified?.operation ? `<article class="source-status-card"><details><summary>自動更新の稼働と空白補完</summary><p>${escapeHtml(unified.operation.constraints)}</p><p>国内PSA9個別成約：${escapeHtml(unified.operation.domesticPsa9?.states?.join("／") || "未実装")}</p><p>空白補完：${escapeHtml(unified.operation.catchup?.status || "未実行")} / ${escapeHtml(formatJstTimestamp(unified.operation.catchup?.startedAt))}。取得成功と公開確認は別に検証します。</p><a href="./data/operation-improvement-audit.json" target="_blank" rel="noreferrer">今回の実補完・鮮度復帰・定期未検証の監査</a></details></article>` : "";
    const valueOrUnknown = (v) => v == null ? "未記録" : escapeHtml(String(v));
    const outcomes = unified?.outcomes;
    const change = outcomes?.sinceBaseline;
    const sourceLabels = { cardrush: "カードラッシュ", hareruya2: "晴れる屋2", yuyutei: "遊々亭", torecacamp: "トレカキャンプ", psaOfficial: "PSA公式POP", pokedata: "海外参考相場" };
    const outcomesHtml = outcomes ? `<article class="source-status-card"><details><summary>全カードの補完成果：掲載・紐付け・分析・鮮度を分離</summary>
      <p>掲載 ${valueOrUnknown(outcomes.counts.listed)}枚 / 分析可能 ${valueOrUnknown(outcomes.counts.analyzable)}枚 / 必須補完待ち ${valueOrUnknown(outcomes.counts.pending)}枚</p>
      <p>比較開始 ${escapeHtml(formatJstTimestamp(change?.baselineAt))}：不足が埋まった ${valueOrUnknown(change?.filledCards)}枚（${valueOrUnknown(change?.filledItems)}項目） / 新たに分析可能 ${valueOrUnknown(change?.newlyAnalyzable)}枚。新規掲載 ${valueOrUnknown(change?.addedCards)}枚は別集計。</p>
      <div style="overflow-x:auto"><table class="completion-outcome-table"><thead><tr><th>取得元</th><th>紐付け</th><th>有効保存値</th><th>48時間鮮度</th><th>新規紐付け</th><th>有効純増</th><th>鮮度回復</th></tr></thead><tbody>${Object.entries(outcomes.sources).map(([s, row]) => `<tr><th>${escapeHtml(sourceLabels[s] || s)}</th><td>${row.linked}</td><td>${row.valid}</td><td>${row.fresh}</td><td>${valueOrUnknown(change?.sources?.[s]?.newLinked)}</td><td>${valueOrUnknown(change?.sources?.[s]?.usableNet)}</td><td>${valueOrUnknown(change?.sources?.[s]?.freshnessRecovered)}</td></tr>`).join("")}</tbody></table></div>
      <p>あと1項目で分析可能：${valueOrUnknown(outcomes.counts.oneAway)}枚 / PSAのみ不足：${valueOrUnknown(outcomes.oneAway.psaOfficial)}枚。国内PSA9個別実成約：${valueOrUnknown(outcomes.domesticPsa9IndividualCards)}枚（未実装）。</p>
      <p>海外成約精査済み詳細 ${valueOrUnknown(outcomes.overseasAcquisition?.linkedCards)}枚 / 認証価格確認 ${valueOrUnknown(outcomes.overseasAcquisition?.browserPricedCards)}枚 / PSA10有効参考中央値 ${valueOrUnknown(outcomes.overseasAcquisition?.usablePsa10MedianCards)}枚。国内仕入れ上限には不使用。</p>
      <p>7日・30日比較：${escapeHtml(outcomes.sevenDays.status || "記録あり")} / ${escapeHtml(outcomes.thirtyDays.status || "記録あり")}。${escapeHtml(outcomes.definitions)}</p>
      <p>${escapeHtml((change?.nonComparableSources || []).join(" / "))}</p>
      <details><summary>不足項目ごとの取得先・停止理由</summary>${outcomes.routes.map((r) => `<p>${escapeHtml(r.key)}：${r.count}枚 / ${escapeHtml(r.source)} / ${escapeHtml(r.mode)} / ${escapeHtml(r.status)}<br><small>${escapeHtml(r.reason)}</small></p>`).join("")}</details>
      <p>PC PSA：${escapeHtml(unified.pc?.phases?.startup || "未観測")} / ${escapeHtml(unified.pc?.phases?.acquisition || "未観測")} / 公開 ${escapeHtml(unified.pc?.phases?.publication || "未観測")}<br>${escapeHtml(unified.pc?.phases?.acquisitionStop || "")}</p>
      <a href="./data/completion-outcomes.json" target="_blank" rel="noreferrer">全件補完監査JSON</a> / <a href="./data/psa-saved-recovery.json" target="_blank" rel="noreferrer">未公開PSA回収の根拠</a> / <a href="./data/scheduled-execution-audit.json" target="_blank" rel="noreferrer">定期実行ログ確認結果</a> / <a href="./data/search-profile-cycle-progress.json" target="_blank" rel="noreferrer">固定URL A/B・定期キュー消費と実補完</a>
    </details></article>` : "";
    const unifiedHtml = unified ? `<article class="source-status-card"><details><summary>全取得元・残件の統一監視</summary><p>${escapeHtml(unified.freshnessDefinition || "")}</p><div style="overflow-x:auto"><table><thead><tr><th>取得元</th><th>最終試行</th><th>最終成功</th><th>公開反映</th><th>残件</th><th>新規取得／有効純増</th><th>最終進捗</th><th>停止理由</th></tr></thead><tbody>${Object.values(unified.rows || {}).map((r) => `<tr><th>${escapeHtml(r.label)}${r.fulfilment === "store" ? "（店頭）" : ""}</th><td>${escapeHtml(formatJstTimestamp(r.lastAttempt))}</td><td>${escapeHtml(formatJstTimestamp(r.lastSuccess))}</td><td>${escapeHtml(formatJstTimestamp(r.publishedAt))}</td><td>${valueOrUnknown(r.remaining)}</td><td>${valueOrUnknown(r.newAcquired)}／${valueOrUnknown(r.usableNet)}</td><td>${escapeHtml(formatJstTimestamp(r.lastProgressAt))}</td><td>${escapeHtml(r.stopReason || "未記録・停止なし")}${r.failureUrl ? `<a href="${escapeHtml(r.failureUrl)}" target="_blank" rel="noreferrer">失敗実行</a>` : ""}</td></tr>`).join("")}</tbody></table></div><p>価格確認残 ${valueOrUnknown(unified.backlogs?.priceConfirmation)} / PSA未紐付け ${valueOrUnknown(unified.backlogs?.psaUnlinked)} / 国内PSA9：${escapeHtml(unified.backlogs?.domesticPsa9Status || "未記録")}</p><p>${escapeHtml(unified.backlogs?.returnBacktest || "")}</p><details><summary>補完キューの実取得と対応状況</summary><p>試行 ${valueOrUnknown(unified.completion?.attempted)} / 再取得 ${valueOrUnknown(unified.completion?.acquired)} / 新規取得 ${valueOrUnknown(unified.completion?.newAcquired)} / ${escapeHtml(unified.completion?.status || "未実行")}</p>${Object.entries(unified.completion?.support || {}).map(([id, row]) => `<p><b>${escapeHtml(id)}：${escapeHtml(row.status)}</b> ${escapeHtml(row.method || row.reason || "")}</p>`).join("")}<a href="./data/completion-acquisition.json" target="_blank" rel="noreferrer">カード別試行・再開位置</a></details><p><a href="./data/psa-set-discovery.json" target="_blank" rel="noreferrer">公式セットURL候補・停止理由</a></p></details></article>` : "";
    const resilience = state.updateStatus?.acquisitionResilience;
    const resilienceHtml = resilience ? `<article class="source-status-card"><details><summary>取得の耐障害性・処理量・初回巡回の見通し</summary><p>${escapeHtml(resilience.note)}</p><p>一時障害は1/2/4/8/16時間待機・最大5回。認証/403は取得元停止、表なし/仕様/形式は対象URLを隔離。通常処理：LLM/Codex 0回。</p>${(resilience.rows || []).map(row => `<details><summary>${escapeHtml(row.label)}：${escapeHtml(row.sourceState || "未記録")} / 未巡回 ${valueOrUnknown(row.remaining)}</summary><p>${escapeHtml(row.queueDefinition)}<br>今回試行 ${valueOrUnknown(row.lastRun?.attempted ?? row.lastRun?.detailFetched)} / 新規取得 ${valueOrUnknown(row.lastRun?.newAcquired ?? row.lastRun?.publicNewRecords ?? row.lastRun?.newLinkCount)} / 有効値純増 ${valueOrUnknown(row.usableNet)} / ${row.lastRun?.durationMs == null ? "時間未記録" : `${Math.round(row.lastRun.durationMs / 1000)}秒`}<br>観測実行日平均 ${valueOrUnknown(row.processedPerExecutionDay)}件 / 初回巡回 ${row.firstPassDaysEstimate == null ? "見込み未算出・停止中または観測不足" : `約${row.firstPassDaysEstimate}実行日（条件付き推計）`}<br>${escapeHtml(row.estimateConditions)}<br>停止理由：${escapeHtml(row.stopReason || "停止なし・部分取得")}</p>${row.checkpoint ? `<p>再開位置：${escapeHtml(JSON.stringify(row.checkpoint))}</p>` : ""}${(row.retryUrls || []).map(r => `<p>${escapeHtml(r.url || "対象URL")}：${escapeHtml(r.kind)} / ${escapeHtml(r.scope)}停止 / ${r.attempts}/${r.maxAttempts}回 / 次回${escapeHtml(formatJstTimestamp(r.nextRetryAt))}</p>`).join("")}</details>`).join("")}<p>PSAのみ不足 ${valueOrUnknown(resilience.psaOnly.count)}枚：${Object.entries(resilience.psaOnly.causes).map(([k, v]) => `${escapeHtml(k)} ${v}枚`).join(" / ")}</p><a href="./data/acquisition-resilience.json" target="_blank" rel="noreferrer">カード別の停止範囲・原因・再開位置</a></details></article>` : "";
    const focus = state.updateStatus?.focusMonitor;
    const focusLabels = { psaPopulation: "PSA公式POP", psaRate: "公式10率", domesticRaw: "国内美品", domesticPsa10: "国内PSA10", buyback: "買取価格", shopStateA: "在庫あり状態A取得価格（GOとは別）" };
    const focusHtml = focus ? `<article class="source-status-card"><details><summary>重点監視：スターミーV・S6aブイズ ${fmt.format(focus.count)}種</summary><p>重点処理枠は最大${Math.round(focus.maxFocusedShare * 100)}%。通常巡回を維持。鮮度基準48時間。監視だけで仕入れ上限を上げません。</p><div class="focus-summary">${Object.entries(focus.totals || {}).map(([key, t]) => `<p>${focusLabels[key]}：取得済み${t.valid}／鮮度適合${t.fresh}／古い${t.stale}／不足${t.missing}</p>`).join("")}</div><p>最後の改善：${escapeHtml(formatJstTimestamp(focus.lastProgress?.at))} / 有効値純増${valueOrUnknown(focus.lastProgress?.newValid)} / 鮮度回復${valueOrUnknown(focus.lastProgress?.newlyFresh)}項目（カード数・純増とは別）</p><div style="overflow-x:auto"><table><thead><tr><th>カード</th>${Object.values(focusLabels).map((label) => `<th>${label}</th>`).join("")}<th>優先理由／最終進捗</th></tr></thead><tbody>${Object.values(focus.cards || {}).map((row) => `<tr><th><a href="?q=${encodeURIComponent(row.name)}&diagnostic=1">${escapeHtml(row.name)}</a></th>${Object.keys(focusLabels).map((key) => { const item = row.items[key]; return `<td>${item.value == null ? "未取得" : key === "psaRate" ? `${item.value.toFixed(1)}%` : fmt.format(item.value)}<br><small>${escapeHtml(item.status)} / ${escapeHtml(formatJstTimestamp(item.at))}${key === "domesticRaw" ? "（取得日。状態A成約証明とは別）" : ""}</small></td>`; }).join("")}<td>${escapeHtml(row.priorityReason)}<br>${escapeHtml(formatJstTimestamp(row.lastProgressAt))}</td></tr>`).join("")}</tbody></table></div><a href="./data/focus-monitor.json" target="_blank" rel="noreferrer">重点カード別監査JSON</a> / <a href="./data/focus-acquisition-audit.json" target="_blank" rel="noreferrer">今回の実取得・純増</a></details></article>` : "";
    const backlogHtml = unified?.backlogStates ? `<article class="source-status-card"><details><summary>残件：自動巡回・未実装・認証待ち・時間待ち</summary><p>有効値純増は取得監査の比較基準からの差です。今回の取得だけの件数は「今回の実取得・純増」で確認できます。未記録は推定しません。</p>${unified.backlogStates.map((r) => `<p><b>${escapeHtml(r.label)}：${escapeHtml(r.category)}</b> / 残件${valueOrUnknown(r.remaining)} / 有効値純増${valueOrUnknown(r.usableNet)} / 最終進捗${escapeHtml(formatJstTimestamp(r.lastProgressAt))}<br><small>${escapeHtml(r.nextAction)}</small></p>`).join("")}</details></article>` : "";
    const observationHtml = `<article class="source-status-card"><details><summary>店舗価格・在庫の個別確認日時</summary><p>カードラッシュ・晴れる屋2・遊々亭・トレカキャンプはカード個別の確認日時を使用します。ファイル更新日や在庫履歴の日付では代用しません。価格・在庫が48時間以内の場合だけ購入先へ採用し、日時不明・古値は履歴として保持します。日付だけの記録は時刻未取得と表示し、鮮度はその日の日本時間0時から保守的に判定します。</p><p>参考相場の外れ値除外と購入先の除外は別です。同一仕様・状態A・在庫が確認された正常な安値は、価格差だけでは除外しません。価格対立・誤紐付け・既存の異常値隔離は引き続きGOを保留します。</p><a href="./data/shop-observation-audit.json" target="_blank" rel="noreferrer">同一価格での修正前後・カード別除外理由</a> / <a href="./data/shop-observation-reconciliation.json" target="_blank" rel="noreferrer">保存済み個別日時の復元結果</a></details></article>`;
    const recovered=state.updateStatus?.recoveredCompletion;
    const spec=state.updateStatus?.specificationRecheck;
    const specificationHtml=spec ? `<article class="source-status-card"><details><summary>PSA仕様再照合・再探索（${escapeHtml(formatJstTimestamp(spec.generatedAt))}）</summary><p>有効POP紐付け ${spec.beforeLinked}→${spec.afterLinked}枚：新規${spec.newLinked}／再照合で保留${spec.lostLinked}／純増${spec.usableNet}。旧仕様保留${spec.beforeHeld}候補のうち、根拠確認で復帰${spec.restoredHeld}枚・未解決${spec.originalStillUnresolved}枚。追加検出を含む現在の保留は${spec.currentHeld}枚。</p><p>不足補完${spec.filledCards}枚／新規分析可能${spec.newAnalyzable}枚／分析保留${spec.lostAnalyzable}枚。通常版POPで代用せず、誤仕様疑いの過去履歴は保管して推移計算から隔離。モデル・仕入れ条件の緩和なし。</p><p>URL探索${spec.discoveryAttempted}枚→${spec.discoveryLinked}URL／実価格新規${spec.actualNewPrice}枚。再探索は発売90日以内1日、買取掲載優先3日、あと1項目・発売2年以内7日、通常30日。一覧変更は該当セットだけ再照合、曖昧保留は自動解除しません。</p><a href="./data/specification-recheck-audit.json" target="_blank" rel="noreferrer">カード別の根拠・未解決一覧</a> / <a href="./data/performance-guard.json" target="_blank" rel="noreferrer">固定条件の性能検査（Node・実描画とは別）</a></details></article>` : '';
    const recoveryHtml=recovered ? `<article class="source-status-card"><details><summary>公開失敗の回収と実補完（${escapeHtml(formatJstTimestamp(recovered.generatedAt))}）</summary><p>失敗実行 ${escapeHtml(recovered.recoveredRun)}：取得済み${recovered.recoveredChecks}件を再取得せず回収。不足補完 ${recovered.filledCards}枚／新規分析可能 ${recovered.newlyAnalyzable}枚。PSA POP紐付け ${recovered.psaBefore}→${recovered.psaAfter}枚（新規正常 ${recovered.psaNewLinked}／誤仕様疑い保留 ${recovered.psaHeld}）。仕様確認待ちで分析保留 ${recovered.lostAnalyzable}枚。相場下落による減少とは別です。正規商品URL探索 ${recovered.urlDiscovery.attempted}枚→${recovered.urlDiscovery.newLinked}URL／実価格新規 ${recovered.newShopPrices}枚。</p><p>回収した旧実行と今回の新規取得は別集計。全データ完了・購入GOへの昇格を意味しません。</p><a href="./data/recovery-completion-audit.json" target="_blank" rel="noreferrer">回収・補完カードID・チェックポイントを確認</a></details></article>` : '';
    const runtimeLink = '<article class="source-status-card"><details><summary>PC非稼働時の取得経路・暦日進捗</summary><p>国内相場・正常店舗・買取表・新規探索・公開PokeDATAはGitHubの独立経路。PSA正規認証・認証実成約はPCが必要。記録なしをPC停止と断定せず、稼働中速度と暦日進捗、取得・保存・公開を分けます。</p><a href="./data/runtime-availability-audit.json" target="_blank" rel="noreferrer">取得元別経路・既存PCタスク・暦日能力の監査</a></details></article>';
    els.dataFreshness.innerHTML = pipelineCards + operationSummary + runtimeLink + sourceCards + specificationHtml + recoveryHtml + observationHtml + outcomesHtml + unifiedHtml + resilienceHtml + focusHtml + backlogHtml + learningCard + renderPriorityPriceMonitor() + renderPriceCapacityNotice();
  }

  const coverage = state.linkCoverage?.current?.storeCoverage;
  const stores = coverage?.linkageSources
    ? Object.values(coverage.linkageSources)
    : coverage?.stores ? Object.values(coverage.stores) : [];
  if (els.cardrushCoverage) {
    const problemCount = stores.filter((store) => store.unmatched > 0).length;
    const uniqueUnmatched = Number(coverage?.uniqueUnmatchedCards || 0);
    els.cardrushCoverage.textContent = stores.length ? `${fmt.format(stores.length)}データ元 / 未紐付けがあるデータ元：${fmt.format(problemCount)} / 国内4店のいずれか未紐付け：${fmt.format(uniqueUnmatched)}枚` : "開いて確認";
  }
  if (auditIsOpen(els.linkCoverageDetails)) {
    const acquisition = coverage?.acquisitionAudit;
    const countOrUnknown = (value) => Number.isFinite(value) ? fmt.format(value) : "未記録";
    const progressHtml = acquisition ? `<article class="coverage-card"><h3>実取得と有効値の増加監査</h3>
      <p>基準 ${escapeHtml(formatJstTimestamp(acquisition.baselineAt))} → ${escapeHtml(formatJstTimestamp(acquisition.generatedAt))}。処理成功と新しい判断材料を分けます。新規取得は初めて取得したID、再取得は既存価格・枚数の確認です。</p>
      <div style="overflow-x:auto"><table><thead><tr><th>データ元</th><th>直近試行</th><th>再取得</th><th>新規取得</th><th>新規紐づけ</th><th>保存有効値</th><th>鮮度適合・判定用</th><th>判定用純増</th><th>最終成功</th></tr></thead><tbody>
      ${Object.values(acquisition.sources || {}).map((item) => `<tr><th>${escapeHtml(item.label)}</th><td>${countOrUnknown(item.attempted)}</td><td>${countOrUnknown(item.refreshed)}</td><td>${countOrUnknown(item.newAcquired)}</td><td>${countOrUnknown(item.newLinked)}</td><td>${countOrUnknown(item.usableValues)}${item.referenceOnly ? "（参考）" : ""}</td><td>${countOrUnknown(item.effectiveForDecision)}</td><td>${countOrUnknown(item.effectiveNet)}</td><td>${escapeHtml(formatJstTimestamp(item.lastSuccessAt))}</td></tr>`).join("")}
      </tbody></table></div><p>PSA＝有効Population、国内店＝状態A販売価格（成約ではない）、PokeDATA＝実成約採用3件以上の海外PSA10中央値。古い価格は購入可能価格に使用しません。海外価格は参考表示のみ。</p>
      <p>PSA対象内：未取得 ${countOrUnknown(acquisition.psa?.notAcquired)}枚／取得後の不一致 ${countOrUnknown(acquisition.psa?.counts?.acquiredUnmatched)}枚。旧94.85%は異なる母数の比率で、取得行の照合率へ訂正しました。</p>
      ${Object.values(acquisition.sources || {}).filter((item) => item.stopReason || item.manualWaitCount > 0).map((item) => `<p><b>${escapeHtml(item.label)}：</b>${escapeHtml(item.stopReason || `個別商品 ${item.manualWaitCount}件は確認待ち・残りの巡回は継続`)}／再開 ${escapeHtml(item.checkpoint || "個別確認待ち")}</p>`).join("")}
      <p>価格待ちの基準：${countOrUnknown(acquisition.shopEffect?.before?.priceWait)}枚（購入価格なし ${countOrUnknown(acquisition.shopEffect?.before?.missingOffer)}／上限超過 ${countOrUnknown(acquisition.shopEffect?.before?.aboveLimit)}）。カード別更新日の訂正後：${countOrUnknown(acquisition.shopEffect?.afterTimestampCorrection?.priceWait)}枚。取得後：${countOrUnknown(acquisition.shopEffect?.after?.priceWait)}枚（購入価格なし ${countOrUnknown(acquisition.shopEffect?.after?.missingOffer)}／上限超過 ${countOrUnknown(acquisition.shopEffect?.after?.aboveLimit)}）。固定カード群で購入先確認済みへ移行 ${countOrUnknown(acquisition.shopEffect?.promoted)}枚。安全基準は維持。</p>
      ${acquisition.shopEffect?.isolated ? `<p><b>PSAを固定したショップ更新だけの効果：</b>価格待ち ${countOrUnknown(acquisition.shopEffect.isolated.before?.priceWait)} → ${countOrUnknown(acquisition.shopEffect.isolated.after?.priceWait)}枚、購入先確認済みへの移行 ${countOrUnknown(acquisition.shopEffect.isolated.comparison?.promoted)}枚。<a href="./data/shop-refresh-isolated-effect.json" target="_blank" rel="noreferrer">分離比較JSON</a></p>` : ""}
      <a href="./data/acquisition-progress-audit.json" target="_blank" rel="noreferrer">全件監査・カード別前後値</a> ／ <a href="./data/psa-scheduler-audit.json" target="_blank" rel="noreferrer">PSA実行経路の修復記録</a>
      </article>` : "";
    const coverageDefinition = coverage?.uniqueUnmatchedDefinition
      ? `<p class="coverage-scope-note"><b>「国内4店のいずれか未紐付け」の定義</b>${escapeHtml(coverage.uniqueUnmatchedDefinition)}</p>`
      : "";
    els.linkCoverageDetails.innerHTML = stores.length ? progressHtml + coverageDefinition + stores.map((store) => {
      const reasons = (store.mainUnmatchedReasons || []).map((item) => `${escapeHtml(item.label)} ${fmt.format(item.count)}件`).join(" / ") || "なし";
      const failures = Number.isFinite(store.fetchFailureCount) ? fmt.format(store.fetchFailureCount) : "未記録";
      return `<article class="coverage-card">
        <div class="coverage-head"><strong>${escapeHtml(store.label)}</strong><b>対象内 ${formatRate(store.targetCoveragePct)}</b></div>
        <p class="coverage-definition">照合対象: ${escapeHtml(store.targetDefinition)}</p>
        <dl>
          <div><dt>取得商品数</dt><dd>${fmt.format(store.fetchedProducts)}</dd></div>
          <div><dt>取得一意カード数</dt><dd>${fmt.format(store.fetchedUniqueCards)}</dd></div>
          <div><dt>サイト全カード数</dt><dd>${fmt.format(store.totalCards)}</dd></div>
          <div><dt>照合対象カード数</dt><dd>${fmt.format(store.targetCards)}</dd></div>
          <div><dt>自動紐付け</dt><dd>${fmt.format(store.automaticMatched || 0)}</dd></div>
          <div><dt>手動紐付け</dt><dd>${fmt.format(store.manualMatched || 0)}</dd></div>
          <div><dt>対象内 未紐付け</dt><dd>${fmt.format(store.unmatched)}</dd></div>
          <div><dt>曖昧候補</dt><dd>${fmt.format(store.ambiguous || 0)}</dd></div>
          <div><dt>紐付け率</dt><dd>${formatRate(store.targetCoveragePct)}</dd></div>
          <div><dt>取得商品内の成功率</dt><dd>${formatRate(store.fetchedProductMatchRatePct)}</dd></div>
          <div><dt>全${fmt.format(store.totalCards)}枚中のカバー率</dt><dd>${formatRate(store.totalCoveragePct)}</dd></div>
          <div><dt>最終成功</dt><dd>${escapeHtml(formatJstTimestamp(store.lastSuccessAt))}</dd></div>
          <div><dt>取得失敗数</dt><dd>${failures}</dd></div>
          ${Number.isFinite(store.linkageMissCount) ? `<div><dt>一致候補なし</dt><dd>${fmt.format(store.linkageMissCount)}</dd></div>` : ""}
        </dl>
        <p class="coverage-reasons"><b>主な未紐付け理由</b> ${reasons}</p>
        ${renderCollectorDiagnostics(store.label === "遊々亭" ? "yuyutei" : store.label === "トレカキャンプ" ? "torecacamp" : "", store.diagnostics)}
      </article>`;
    }).join("") : `<p class="empty-note">連携監査データを生成中です。</p>`;
  }
  const overseasCancelled=state.updateStatus?.sources?.pokedata?.status==='cancelled'||state.pokedataManifest?.publicationStatus==='cancelled';
  const pokedata = overseasCancelled?null:coverage?.overseasSources?.pokedata || null;
  if (els.pokedataCoverage) {
    els.pokedataCoverage.textContent = pokedata
      ? `${pokedata.statusLabel || `検証中／部分取得（${fmt.format(pokedata.acquired || 0)}件）`} / 全カードカバー率 ${formatRate(pokedata.totalCoveragePct)}`
      : overseasCancelled?"海外価格：利用者判断で中止（保存データは非公開保持）":"PokeDATA 検証状況を確認中";
  }
  if (overseasCancelled&&els.pokedataCoverageDetails)els.pokedataCoverageDetails.innerHTML='利用者判断で中止';
  if (!overseasCancelled&&auditIsOpen(els.pokedataCoverageDetails)) {
    const records = state.pokedataAuditRecords.length ? state.pokedataAuditRecords : pokedata?.records || [];
    const manifestSets = state.pokedataManifest?.sets || [];
    const globalAcquisition = state.pokedataManifest?.acquisition || {};
    const selectedSet = manifestSets.find((entry) => entry.file === state.pokedataAuditSetFile)
      || manifestSets.find((entry) => entry.setName === "Pokemon Card 151 Japanese")
      || manifestSets[0]
      || null;
    const selectedAcquisition = selectedSet?.acquisition || {};
    const statusLabel = (status) => ({
      "manual-confirmed": "手動確認済み", "auto-matched": "自動紐付け",
      "auto-confirmed": "自動紐付け保存済み", ambiguous: "要確認",
      "domestic-base-missing": "国内基礎データなし",
    })[status] || status || "未判定";
    const rowHtml = (record) => {
      const searchText = compactSearch(`${record.localCardId || ""} ${record.localCardName || ""} ${record.pokedataName || ""} ${record.setCode || ""} ${record.cardNumber || ""} ${statusLabel(record.status)}`);
      return `<tr data-pokedata-record data-search="${escapeHtml(searchText)}">
        <td>${escapeHtml(record.localCardId || "-")}</td>
        <td>${record.localDirectUrl ? `<a href="${escapeHtml(record.localDirectUrl)}">${escapeHtml(record.localCardName || record.localCardId)}</a>` : `<b class="missing-source">国内基礎データなし</b>`}</td>
        <td>${escapeHtml(record.pokedataName || "-")}</td>
        <td>${escapeHtml(record.setCode || "-")}</td>
        <td>${escapeHtml(record.cardNumber || "-")}</td>
        <td>${escapeHtml(record.language || "-")}</td>
        <td>${escapeHtml(statusLabel(record.status))}</td>
        <td><a href="${escapeHtml(record.sourceUrl || "#")}" target="_blank" rel="noreferrer">PokeDATA参照</a></td>
      </tr>`;
    };
    els.pokedataCoverageDetails.innerHTML = pokedata ? `
      <div class="overseas-summary-grid">
        <span>分割済みセット <b>${fmt.format(manifestSets.length)}セット</b></span>
        <span>PokeDATA掲載総数（展開済み${fmt.format(manifestSets.length)}セット合計）<b>${fmt.format(pokedata.sourceSetTotal || 0)}件</b></span>
        <span>優先／選択セット進捗 <b>${selectedSet ? `${escapeHtml(selectedSet.setName)} ${fmt.format(selectedSet.linkageCount || 0)}/${fmt.format(selectedSet.sourceCount || 0)}件` : "未選択"}</b></span>
        <span>優先／選択セット・認証画面確認済み <b>${selectedSet ? `${fmt.format(selectedAcquisition.browserValidatedCards || 0)}/${fmt.format(selectedSet.count || 0)}枚・${formatRate(selectedAcquisition.browserValidationPct)}` : "未選択"}</b></span>
        <span>優先／選択セット・価格付き成約1件以上 <b>${selectedSet ? `${fmt.format(selectedAcquisition.browserPricedCards || 0)}/${fmt.format(selectedSet.count || 0)}枚・${formatRate(selectedAcquisition.pricedCardPct)}` : "未選択"}</b></span>
        <span>優先／選択セット・Raw有効中央値 <b>${selectedSet ? `${fmt.format(selectedAcquisition.usableRawMedianCards || 0)}/${fmt.format(selectedSet.count || 0)}枚・${formatRate(selectedAcquisition.usableRawMedianPct)}` : "未選択"}</b></span>
        <span>優先／選択セット・PSA10有効中央値 <b>${selectedSet ? `${fmt.format(selectedAcquisition.usablePsa10MedianCards || 0)}/${fmt.format(selectedSet.count || 0)}枚・${formatRate(selectedAcquisition.usablePsa10MedianPct)}` : "未選択"}</b></span>
        <span>優先／選択セット・PSA9有効中央値 <b>${selectedSet ? `${fmt.format(selectedAcquisition.usablePsa9MedianCards || 0)}/${fmt.format(selectedSet.count || 0)}枚・${formatRate(selectedAcquisition.usablePsa9MedianPct)}` : "未選択"}</b></span>
        <span>優先／選択セット・全グレード十分 <b>${selectedSet ? `${fmt.format(selectedAcquisition.allGradesSufficientCards || 0)}/${fmt.format(selectedSet.count || 0)}枚・${formatRate(selectedAcquisition.allGradesSufficientPct)}` : "未選択"}</b></span>
        <span>全体・認証画面確認済み <b>${fmt.format(globalAcquisition.browserValidatedCards || 0)}/${fmt.format(globalAcquisition.linkedCards || 0)}枚・${formatRate(globalAcquisition.browserValidationPct)}</b></span>
        <span>全体・価格付き成約1件以上 <b>${fmt.format(globalAcquisition.browserPricedCards || 0)}/${fmt.format(globalAcquisition.linkedCards || 0)}枚・${formatRate(globalAcquisition.pricedCardPct)}</b></span>
        <span>全体・Raw有効中央値 <b>${fmt.format(globalAcquisition.usableRawMedianCards || 0)}/${fmt.format(globalAcquisition.linkedCards || 0)}枚・${formatRate(globalAcquisition.usableRawMedianPct)}</b></span>
        <span>全体・PSA10有効中央値 <b>${fmt.format(globalAcquisition.usablePsa10MedianCards || 0)}/${fmt.format(globalAcquisition.linkedCards || 0)}枚・${formatRate(globalAcquisition.usablePsa10MedianPct)}</b></span>
        <span>全体・PSA9有効中央値 <b>${fmt.format(globalAcquisition.usablePsa9MedianCards || 0)}/${fmt.format(globalAcquisition.linkedCards || 0)}枚・${formatRate(globalAcquisition.usablePsa9MedianPct)}</b></span>
        <span>参照ページ無効 <b>${fmt.format(globalAcquisition.browserUnavailableCards || 0)}枚</b></span>
        <span>認証画面の価格付き行 <b>${fmt.format(pokedata.browserPricedRows || 0)}件</b></span>
        <span>Raw 採用 <b>${fmt.format(pokedata.adoptedRawRows || 0)}件</b></span>
        <span>PSA10 採用 <b>${fmt.format(pokedata.adoptedPsa10Rows || 0)}件</b></span>
        <span>PSA9 採用 <b>${fmt.format(pokedata.adoptedPsa9Rows || 0)}件</b></span>
        <span>有効中央値 Raw / PSA10 / PSA9 <b>${fmt.format(pokedata.usableRawMedianCards || 0)} / ${fmt.format(pokedata.usablePsa10MedianCards || 0)} / ${fmt.format(pokedata.usablePsa9MedianCards || 0)}枚</b></span>
        <span>全体・全グレード十分 <b>${fmt.format(globalAcquisition.allGradesSufficientCards || 0)}/${fmt.format(globalAcquisition.linkedCards || 0)}枚・${formatRate(globalAcquisition.allGradesSufficientPct)}</b></span>
        <span class="collector-stop-reason">有効中央値の条件 <b>採用${fmt.format(globalAcquisition.medianPolicy?.minimumAdoptedCount || 3)}件以上 / ${escapeHtml(globalAcquisition.medianPolicy?.targetPeriod || "全取得期間（直近90日を加重）")}</b></span>
        <span>商品名確認不能 <b>${fmt.format(pokedata.titleUnavailableRows || 0)}件</b></span>
        <span>公開API価格マスク <b>${fmt.format(pokedata.publicApiMaskedRows || 0)}件</b></span>
        <span>元データ価格欠損 / 形式解析失敗 <b>${fmt.format(pokedata.sourcePriceMissingRows || 0)} / ${fmt.format(pokedata.formatParseFailureRows || 0)}件</b></span>
        <span>自動一致 / 曖昧 / 対象外 / 確認不能 <b>${fmt.format(pokedata.classificationCounts?.["auto-matched"] || 0)} / ${fmt.format(pokedata.classificationCounts?.ambiguous || 0)} / ${fmt.format(pokedata.classificationCounts?.["out-of-scope"] || 0)} / ${fmt.format(pokedata.classificationCounts?.unverifiable || 0)}件</b></span>
        <span>自動紐付け <b>${fmt.format(pokedata.automaticMatched || 0)}</b></span>
        <span>手動紐付け <b>${fmt.format(pokedata.manualMatched || 0)}</b></span>
        <span>要確認 <b>${fmt.format(pokedata.ambiguous || 0)}</b></span>
        <span>国内基礎データなし <b>${fmt.format(pokedata.unmatched || 0)}</b></span>
        <span>展開済みセット内の紐付け率 <b>${formatRate(pokedata.validationMatchRatePct)}</b></span>
        <span>全${fmt.format(pokedata.totalCards || 0)}枚に対するカバー率 <b>${formatRate(pokedata.totalCoveragePct)}</b></span>
        ${state.pokedataManifest?.qualityAudit ? `<span class="collector-stop-reason">自動一致監査 <b>${fmt.format(state.pokedataManifest.qualityAudit.sampleSize || 0)}行 / 誤一致 ${fmt.format(state.pokedataManifest.qualityAudit.mismatchCount || 0)}行（${formatRate(state.pokedataManifest.qualityAudit.mismatchRatePct)}）/ 95%信頼上限 ${formatRate(state.pokedataManifest.qualityAudit.upper95Pct)} / ${escapeHtml(state.pokedataManifest.qualityAudit.precisionStatus || "精度確認中")}</b><small>監査シード ${escapeHtml(state.pokedataManifest.qualityAudit.seed || "未取得")} / 層別 ${escapeHtml((state.pokedataManifest.qualityAudit.strata || []).map((entry) => `${entry.name} ${entry.sampleSize}行・誤一致${entry.mismatchCount}`).join(" / ") || "対象行なし")}</small>${state.pokedataManifest.qualityAudit.specialVariantAudit ? `<small>SV2a特殊ミラー全件監査 ${fmt.format(state.pokedataManifest.qualityAudit.specialVariantAudit.audited || 0)}件 / ${escapeHtml((state.pokedataManifest.qualityAudit.specialVariantAudit.strata || []).map((entry) => `${entry.name} ${entry.audited}件・誤一致${entry.mismatchCount}・95%上限${formatRate(entry.upper95Pct)}`).join(" / ") || "対象なし")}</small>` : ""}</span>` : ""}
        ${state.marketResearch ? `<span class="collector-stop-reason">国内季節性 <b>${fmt.format(state.marketResearch.seasonality?.savedDateCount || 0)}日 / ${escapeHtml(state.marketResearch.seasonality?.status || "仮説・蓄積中")}</b><small>市場全体・買取掲載・非掲載を分離。仕入れ上限へ未反映</small></span>` : ""}
        ${state.pokedataSetDiscovery ? `<span class="collector-stop-reason">日本語セット自動発見 <b>${fmt.format(state.pokedataSetDiscovery.eligibleSets || 0)}セット候補 / 確認待ち ${fmt.format(state.pokedataSetDiscovery.manualReviewCount || 0)}件</b><small>${escapeHtml(state.pokedataSetDiscovery.status || "未取得")} / ${escapeHtml((state.pokedataSetDiscovery.topSets || []).slice(0, 3).map((row) => `${row.setCode} ${row.setName} ${row.completed}/${row.sourceCount ?? "?"}`).join("・") || "巡回候補なし")}。403・曖昧コード・形式変更は自動採用しません。</small></span>` : ""}
        ${state.supplyMaturityHypothesis ? `<span class="collector-stop-reason">供給成熟・需要の仮説 <b>${fmt.format(state.supplyMaturityHypothesis.counts?.hypothesis || 0)}枚 / ${escapeHtml(state.supplyMaturityHypothesis.returnDateBacktest?.status || "蓄積中")}</b><small>絶版確認ではありません。供給警戒 ${fmt.format(state.supplyMaturityHypothesis.counts?.supplyWarningAmongHypothesis || 0)}枚は既存リスクと分離。返却時の国内売却検証は ${fmt.format(state.supplyMaturityHypothesis.returnDateBacktest?.hypothesis?.evaluated || 0)}件。仕入れ上限へ未反映。</small></span>` : ""}
        ${state.modernHighRarityAudit ? `<span class="collector-stop-reason">2020年以降・高レア掲載と分析 ${readiness2020Text(state.modernHighRarityAudit.readiness2020)}<small>SR系ホワイトリスト ${escapeHtml((state.modernHighRarityAudit.config?.rarityWhitelist || []).join("・"))}／AR・CHRは別集計。公式マスタ・個別根拠のみ、旧2015監査の系列年推定を今回の率へ混ぜません。</small></span>` : ""}
        ${state.pokedataManifest?.nextSetPriorities?.length ? `<span class="collector-stop-reason">次セット候補 <b>${escapeHtml(state.pokedataManifest.nextSetPriorities.slice(0, 3).map((entry, index) => `${index + 1}. ${entry.label}：${entry.reason}`).join(" / "))}</b></span>` : ""}
      </div>
      <label class="pokedata-record-search"><span>監査するセット</span><select id="pokedataAuditSet"><option value="">セットを選択</option>${manifestSets.map((entry) => `<option value="${escapeHtml(entry.file)}"${entry.file === state.pokedataAuditSetFile ? " selected" : ""}>${escapeHtml(entry.setName)}（詳細 ${fmt.format(entry.count || 0)}枚 / 照合 ${fmt.format(entry.linkageCount || 0)}件）</option>`).join("")}</select></label>
      <label class="pokedata-record-search"><span>紐付け結果を検索</span><input id="pokedataRecordSearch" type="search" placeholder="国内名・PokeDATA名・型番・状態"></label>
      <div class="pokedata-record-table"><table><thead><tr><th>国内ID</th><th>国内カード名</th><th>PokeDATA名</th><th>セット</th><th>番号</th><th>言語</th><th>状態</th><th>参照</th></tr></thead><tbody id="pokedataRecordRows"></tbody></table></div>
      <div class="pokedata-record-pager"><span id="pokedataRecordCount"></span><button id="pokedataLoadMore" type="button">さらに25件表示</button></div>
      ${renderCollectorDiagnostics("pokedata", pokedata.diagnostics)}` : `<p class="empty-note">PokeDATAの段階検証データを生成中です。</p>`;
    const input = document.getElementById("pokedataRecordSearch");
    const setSelect = document.getElementById("pokedataAuditSet");
    const rowsElement = document.getElementById("pokedataRecordRows");
    const countElement = document.getElementById("pokedataRecordCount");
    const loadMore = document.getElementById("pokedataLoadMore");
    let visiblePokedataRecords = 25;
    const renderPokedataRecords = () => {
      const query = compactSearch(input?.value || "");
      const filtered = query ? records.filter((record) => compactSearch(`${record.localCardId || ""} ${record.localCardName || ""} ${record.pokedataName || ""} ${record.setCode || ""} ${record.cardNumber || ""} ${statusLabel(record.status)}`).includes(query)) : records;
      const visible = filtered.slice(0, visiblePokedataRecords);
      if (rowsElement) rowsElement.innerHTML = visible.map(rowHtml).join("");
      if (countElement) countElement.textContent = `${fmt.format(filtered.length)}件中 ${fmt.format(visible.length)}件を表示`;
      if (loadMore) loadMore.hidden = visible.length >= filtered.length;
    };
    input?.addEventListener("input", () => { visiblePokedataRecords = 25; renderPokedataRecords(); });
    loadMore?.addEventListener("click", () => { visiblePokedataRecords += 25; renderPokedataRecords(); });
    setSelect?.addEventListener("change", async () => {
      if (!setSelect.value) {
        state.pokedataAuditSetFile = "";
        state.pokedataAuditRecords = [];
        renderSourceObservability();
        return;
      }
      await loadPokedataShard(setSelect.value, { audit: true });
      renderSourceObservability();
    });
    renderPokedataRecords();
  }
}

function loadFavorites() {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_STORAGE_KEY) || "[]");
    state.favorites = new Set(Array.isArray(saved) ? saved.map(String) : []);
  } catch {
    state.favorites = new Set();
  }
  try {
    const savedQuantities = JSON.parse(localStorage.getItem(FAVORITE_QUANTITIES_STORAGE_KEY) || "{}");
    state.favoriteQuantities = savedQuantities && typeof savedQuantities === "object" ? savedQuantities : Object.create(null);
  } catch {
    state.favoriteQuantities = Object.create(null);
  }
  try {
    const savedCosts = JSON.parse(localStorage.getItem(FAVORITE_COSTS_STORAGE_KEY) || "{}");
    state.favoriteCosts = savedCosts && typeof savedCosts === "object" ? savedCosts : Object.create(null);
  } catch {
    state.favoriteCosts = Object.create(null);
  }
  try { state.favoritePlans = JSON.parse(localStorage.getItem(FAVORITE_PLANS_STORAGE_KEY) || "{}") || {}; }
  catch { state.favoritePlans = Object.create(null); }
  try { state.favoriteBreakEvenAnchors = JSON.parse(localStorage.getItem(FAVORITE_ANCHORS_STORAGE_KEY) || '{}') || {}; }
  catch { state.favoriteBreakEvenAnchors = Object.create(null); }
  state.favorites.forEach((id) => {
    state.favoriteQuantities[id] = Math.max(1, Math.floor(Number(state.favoriteQuantities[id] || 1)));
    const savedCost = Number(state.favoriteCosts[id]);
    if (!(savedCost >= 0 && Number.isFinite(savedCost))) delete state.favoriteCosts[id];
  });
}

function saveFavorites() {
  localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...state.favorites]));
  localStorage.setItem(FAVORITE_QUANTITIES_STORAGE_KEY, JSON.stringify(state.favoriteQuantities));
  localStorage.setItem(FAVORITE_COSTS_STORAGE_KEY, JSON.stringify(state.favoriteCosts));
  localStorage.setItem(FAVORITE_PLANS_STORAGE_KEY, JSON.stringify(state.favoritePlans));
  localStorage.setItem(FAVORITE_ANCHORS_STORAGE_KEY, JSON.stringify(state.favoriteBreakEvenAnchors));
  globalThis.PokekaSync?.changed(...favoriteStorageKeys);
}

function loadActualResults() {
  try {
    const saved = JSON.parse(localStorage.getItem(ACTUAL_RESULTS_STORAGE_KEY) || "{}");
    state.actualResults = saved && typeof saved === "object" ? saved : Object.create(null);
  } catch {
    state.actualResults = Object.create(null);
  }
}

function saveActualResults() {
  localStorage.setItem(ACTUAL_RESULTS_STORAGE_KEY, JSON.stringify(state.actualResults));
  globalThis.PokekaSync?.changed(ACTUAL_RESULTS_STORAGE_KEY);
}

function loadGradeObservations() {
  try {
    const saved = JSON.parse(localStorage.getItem(GRADE_OBSERVATIONS_STORAGE_KEY) || "{}");
    state.gradeObservations = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : Object.create(null);
  } catch {
    state.gradeObservations = Object.create(null);
  }
}

function saveGradeObservations() {
  localStorage.setItem(GRADE_OBSERVATIONS_STORAGE_KEY, JSON.stringify(state.gradeObservations));
  globalThis.PokekaSync?.changed(GRADE_OBSERVATIONS_STORAGE_KEY);
}

function migrateLegacyGradeResults() {
  let migrated = 0;
  for (const [key, row] of Object.entries(state.actualResults)) {
    const separator = key.lastIndexOf(":");
    const cardId = key.slice(0, separator);
    const baseDate = key.slice(separator + 1);
    const catalogRow = state.catalogIndex.find((card) => String(card.id) === cardId);
    const observationKey = `${cardId}:${baseDate}:旧記録`;
    if (!catalogRow || !["PSA10", "PSA9", "PSA8以下"].includes(row?.grade) || state.gradeObservations[observationKey]) continue;
    state.gradeObservations[observationKey] = {
      cardId, cardName: catalogRow.name, baseDate, specimenId: "旧記録",
      releaseYear: catalogRow.releaseYear || null, inspection: "未記録",
      grade: row.grade, salePrice: row.salePrice ?? null, recordedAt: row.recordedAt || null,
    };
    migrated += 1;
  }
  if (migrated) saveGradeObservations();
}

function gradeRecords() {
  return Object.values(state.gradeObservations).filter((row) => row && row.cardId && row.specimenId);
}

function gradeAssessment(card) {
  return gradeCalibration.assess({
    records: gradeRecords(),
    cardId: card.id,
    releaseYear: card.catalogCompletion?.ry || null,
    officialRate: card.official?.rate,
  });
}

function renderGradeHistorySummary() {
  if (!els.gradeHistorySummary) return;
  const records = gradeRecords();
  const all = gradeCalibration.summarize(records);
  const interval = all.interval95 ? `${all.interval95.low.toFixed(1)}～${all.interval95.high.toFixed(1)}%` : "未算出";
  els.gradeHistorySummary.innerHTML = `<strong>自己鑑定記録 ${fmt.format(all.count)}枚 / ${fmt.format(all.distinctCards)}種類</strong><span>PSA10 ${fmt.format(all.psa10)}枚・PSA9 ${fmt.format(all.psa9)}枚・PSA8以下 ${fmt.format(all.below9)}枚</span><small>自己PSA10率 ${all.rate == null ? "蓄積中" : `${all.rate.toFixed(1)}%`} / 95%区間 ${interval}。カード別30枚以上または年代別100枚以上などが揃うまで補正候補を出しません。記録は端末内だけで、本番上限・GOには自動反映しません。</small>`;
}

function favoriteQuantity(id) {
  return Math.max(1, Math.floor(Number(state.favoriteQuantities[String(id)] || 1)));
}

function favoritePurchasePrice(card) {
  const raw = state.favoriteCosts[String(card.id)];
  const saved = raw == null || raw === "" ? NaN : Number(raw);
  return Number.isFinite(saved) && saved >= 0 ? saved : Math.max(0, Number(card.price || 0));
}

function favoriteGuide(card) {
  const cfg = guideConfig();
  const psa10 = Number(card.futurePriceForecast?.predictedPrice || card.snkPsa10Price || card.psa10 || 0);
  const fee = Number(state.fee || 0);
  return {
    ideal: calcGuideBuyPrice(psa10, cfg.hitRate, fee, 20),
    recommended: calcGuideBuyPrice(psa10, cfg.hitRate, fee, 10),
    upper: calcGuideBuyPrice(psa10, cfg.hitRate, fee, 0),
  };
}

function renderPriceCapacityNotice() {
  const row = state.updateStatus?.priorityPriceMonitor?.sources?.hareruya2;
  if (!row) return "";
  return `<p class="helper">通常巡回は${Number(row.normalTargetHours || 720) / 24}日目標。実測の通常枠${row.normalCardsPerMinute ?? "未計測"}枚/分、一巡約${row.estimatedNormalSweepDays ?? "未計測"}日（通信・Actions遅延別）。古い価格をGOへ使える期間は延長しません。</p>`;
}
function renderPriorityPriceMonitor() {
  const dateText = formatJstTimestamp;
  const monitor = state.updateStatus?.priorityPriceMonitor, fixed = monitor?.fixedCohortFreshness;
  const stats = fixed ? `<article class="source-status-card"><details><summary>同一カード群の6時間確認率・確認待ち分類</summary><p>${escapeHtml(fixed.method)}／比較開始 ${escapeHtml(formatJstTimestamp(fixed.baselineAt))}</p>${Object.entries(fixed.sources).map(([id,r])=>`<p><b>${escapeHtml(id)}</b>：${r.latest.fresh6h}/${r.latest.cohort}枚（${r.latest.fresh6hPct?.toFixed(1) ?? '未計測'}%）／開始時 ${r.baseline?.fresh6hPct?.toFixed(1) ?? '未観測'}%／前回 ${r.previous?.fresh6hPct?.toFixed(1) ?? '未観測'}%／最大期限超過 ${r.latest.maxOverdueHours?.toFixed(1) ?? '未計測'}時間<br>6時間超過の巡回待ち ${r.latest.autoWait}／手動確認待ち ${r.latest.manualWait}／アクセス停止 ${r.latest.accessStopped}／確認日時なし ${r.latest.unconfirmed}。対象追加${r.latest.added}・現在優先外${r.latest.missingFromCurrent}（うち6時間超過${r.latest.outsidePriorityStale ?? "未集計"}）は相場変動と別集計。優先外は通常巡回期限で処理します。</p>`).join('')}<a href="./data/freshness-correction-audit.json">同じ旧データ・時刻での鮮度集計修正</a> / <a href="./data/priority-manual-wait-audit.json">商品の確認待ち原因・巡回復帰結果</a></details></article>` : '';
  const policy = state.updateStatus?.sourceAccessPolicy;
  const permission = policy ? `<article class="source-status-card"><details><summary>スニダン取得経路：${escapeHtml(policy.status)}</summary>${policy.routes.map(r=>`<p>${escapeHtml(r.route)}：${escapeHtml(r.method)}／許諾 ${escapeHtml(r.permission)}／${escapeHtml(r.status)}</p>`).join('')}<p>${escapeHtml(policy.nextAction)}</p><a href="./data/snkr-access-policy.json">許諾・経路監査</a></details></article>` : '';
  const ahead = monitor ? `<article class="source-status-card"><details><summary>先回り価格更新・実行間の最低鮮度</summary><p>鮮度基準は6時間のまま。期限超過を先に、次回完了前に期限切れとなる重要カードを追加。通常巡回枠・再試行上限は維持。</p>${Object.entries(monitor.sources).map(([id,r])=>`<p>${escapeHtml(id)}：先回り待ち${r.proactivePending ?? '未集計'}枚／先回り幅${r.proactiveWindow ? Math.round(r.proactiveWindow.leadMs/60000)+'分' : '一括更新の期限判定'}。${escapeHtml(r.proactiveWindow?.delayBasis || '')}<br>前回観測から今回直前の最低鮮度 ${fixed?.sources[id]?.intervalMinimum?.minimumFreshnessPct?.toFixed(1) ?? '蓄積中'}%／最大期限超過 ${fixed?.sources[id]?.intervalMinimum?.maxOverdueHours?.toFixed(1) ?? '蓄積中'}時間。区間中の未観測更新は含まない保守的指標。</p>`).join('')}</details></article>` : '';
const capacity = monitor ? `<article class="source-status-card"><details><summary>6時間更新目標の処理能力・不足量</summary><p>能力は成功件数と実測時間に基づく推計です。先回り幅は既存の実行間隔・観測遅延から算出。6時間基準・通常巡回枠は変更していません。</p>${Object.entries(monitor.sources).filter(([,r])=>r.capacity).map(([id,r])=>{const c=r.capacity;return `<p><b>${escapeHtml(id)}</b>：重要${c.importantCount}枚／今回対象${c.eligibleCount}枚／${c.measuredCardsPerMinute?.toFixed(1) ?? '未測定'}枚/分<br>1回必要${c.requiredPerRun}枚・利用枠${c.availablePerRun ?? '未測定'}枚／能力不足${c.deficitPerRun ?? '未測定'}枚・今回枠超過${c.queueOverflow ?? '未測定'}枚／手動待ち${c.manualCount}・再試行待ち${c.retryCount}枚。${escapeHtml(c.reason)}<br>先回り試行${r.proactiveAttempted ?? '未記録'}・再確認成功${r.proactiveVerified ?? '未記録'}。${escapeHtml(c.basis)}</p>`}).join('')}<a href="./data/proactive-refresh-audit.json">実測実行・観測最低率・保守的推計の比較</a></details></article>` : '';
  const recovery = state.updateStatus?.purchasePriceRecovery, audit = state.updateStatus?.purchasePriceFreshness;
  const recovered = recovery ? `<article class="source-status-card"><details><summary>購入価格の鮮度回復（処理成功・新規補完とは別）</summary><p>比較期間：${escapeHtml(dateText(recovery.baselineAt))}→${escapeHtml(dateText(recovery.generatedAt))}。固定${recovery.fixedCohort}枚：購入価格あり${recovery.purchasableBefore}→${recovery.purchasableAfter}枚／鮮度回復${recovery.freshnessRecovered}・既存再確認${recovery.freshnessReconfirmed}・離脱${recovery.lost}枚。新規分析可能${recovery.newAnalyzable ?? '未記録'}枚／全体集計の分析可能純増${recovery.analyzableNet ?? recovery.analyzedAfter - recovery.analyzedBefore}枚（母数増減とは別）。購入価格の確認だけでGOへ昇格しません。</p><p>現相場探索の更新対象${audit?.currentMarketCandidates ?? '未集計'}枚／購入価格再確認待ち${audit?.readyByPurchaseRefresh ?? '未集計'}枚（公開監査の既定費用・売却先）。古値との最新価格乖離${audit?.freshVsOldCount ?? '未集計'}枚・価格誤りと自動断定しない。通常巡回枠25%を維持。</p><a href="./data/purchase-price-recovery.json">回復前後・カード別結果</a>／<a href="./data/purchase-price-freshness-audit.json">全カード・参考中央値の鮮度監査</a></details></article>` : '';
  const change = state.uiImprovementAudit;
  const improvement = change ? `<article class="source-status-card"><details><summary>軽量化と実補完の検証（${escapeHtml(dateText(change.generatedAt))}時点）</summary><p>比較元 ${escapeHtml(change.baseCommit)}／新規掲載${change.newListings.length}枚・不足項目が埋まった${change.filledCards.length}枚・新規分析可能${change.newlyAnalyzable.length}枚。購入価格復帰${change.purchaseRecovery.freshnessRecovered}枚は新規補完と別。仕入れ基準・計算式の変更なし。</p><p>現在${change.modelPerformance.cases[0].cards}枚／合成2倍${change.modelPerformance.cases[1].cards}枚で、各3回の計算値・候補ID一致。通信削減とJSON展開の追加負荷を分けて計測。PC・スマホ幅は同じPCの試験であり、携帯実機の速度ではありません。</p><a href="./data/ui-improvement-audit.json">純増・容量・通信/解析/DOM測定の全結果</a></details></article>` : '';
  const cadence = monitor ? `<article class="source-status-card"><details><summary>設定間隔と実際の成功間隔</summary>${Object.entries(monitor.sources).filter(([,r])=>r.proactiveWindow).map(([id,r])=>`<p>${escapeHtml(id)}：設定 ${(r.proactiveWindow.configuredIntervalMs/3600000).toFixed(1)}時間／実績成功間隔（直近最大） ${r.proactiveWindow.observedIntervalMs ? (r.proactiveWindow.observedIntervalMs/3600000).toFixed(2)+'時間' : '未観測'}。${escapeHtml(r.proactiveWindow.capacityWarning || '')}。先回り幅は鮮度6時間未満を上限にし、通信間隔や対象母数は変更しません。</p>`).join('')}<a href="./data/refresh-cadence-audit.json">実行空白・失敗実行の監査</a></details></article>` : '';
  return improvement + recovered + renderPriorityPriceRows() + ahead + cadence + stats + capacity + permission + renderTaskOperations();
}
function renderTaskOperations() {
  const operations = state.updateStatus?.taskOperations;
  if (!operations) return "";
  const pc = operations.pcObservation;
  const pcNote = pc ? `<p>PC登録の最終観測：${escapeHtml(formatJstTimestamp(pc.at))}／${escapeHtml(pc.status)}。独立観測タスク：${pc.independentObserverRegistered === false ? "未登録・既知の権限制約" : "登録状態は観測値を参照"}。過去観測の次回時刻は現在の実行成功を保証しません。</p>` : "";
return `<article class="source-status-card"><details><summary>スクリプト取得とAI確認タスク（別運用）</summary><p>日常取得・探索・監視はスクリプトでLLM/Codex 0回。AI確認の完了は元の開発依頼の完了ではありません。AIタスクの作成・再開には事前確認が必要です。</p>${operations.scripts.map(r=>`<p><b>${escapeHtml(r.name)}</b>／${escapeHtml(r.platform)}／${escapeHtml(r.schedule)}／${escapeHtml(r.status || "スクリプト運用")} ${r.url ? `<a href="${escapeHtml(r.url)}" target="_blank" rel="noreferrer">workflow</a>` : ""}</p>`).join("")}${pcNote}<p>AI確認：${escapeHtml(operations.aiFollowup.name)}／${escapeHtml(operations.aiFollowup.status)}（確認日 ${escapeHtml(operations.aiFollowup.checkedAt)}。保存済み監査であり、アプリの現在状態を日次取得するものではありません）</p><p>国内PSA9個別成約：${escapeHtml(operations.domesticPsa9.status)}。${escapeHtml(operations.domesticPsa9.reason)}</p><a href="./data/domestic-psa9-route-audit.json">国内PSA9取得経路の調査</a> / <a href="./data/psa9-provenance-audit.json">最新カタログのPSA9出典監査</a> / <a href="./data/linkage-evidence-audit.json">全取得元の紐付け根拠監査</a> / <a href="./docs/REQUEST_STATUS.md">中断依頼と継続残件</a></details></article>`;
}
function renderPriorityPriceRows() {
  const monitor = state.updateStatus?.priorityPriceMonitor;
  if (!monitor) return "";
  const value = (n) => n == null ? "未計測" : fmt.format(n);
  const priceSourceNames = { hareruya2: "晴れる屋2", cardrush: "カードラッシュ", toreca: "みんトレ国内相場", shopBuyback: "店舗買取表" };
  return `<article class="source-status-card"><details><summary>購入価格の期限付き更新（探索とは別）</summary><p>2時間ごとに期限判定・重要価格${monitor.targetHours}時間目標。通常巡回も継続。お気に入りはブラウザ内保存のため同期済みIDのみ優先。LLM/Codex呼び出し0。確認日時なしは期限超過と別集計。</p>${Object.entries(monitor.sources).map(([id, r]) => `<details><summary>${escapeHtml(priceSourceNames[id] || id)}：優先${r.priorityCards}枚／期限超過${r.overdue}枚／確認日時なし${value(r.unconfirmed)}枚</summary><p>${escapeHtml(r.status)}／${escapeHtml(r.stopReason || "停止なし")}<br>再確認${value(r.refreshed)}・変更${value(r.changed)}枚／${value(r.durationMs == null ? null : Math.round(r.durationMs / 1000))}秒／${value(r.cardsPerMinute)}枚/分<br>HTTP${value(r.httpRequests)}・キャッシュ${value(r.cacheHits)}／一巡の実処理見込み${value(r.estimatedSweepActiveMinutes)}分（Actions待機別）／再開${escapeHtml(r.checkpoint || "未記録")}</p><div style="overflow-x:auto"><table><thead><tr><th>カード</th><th>最終確認</th><th>次回期限</th><th>状態</th></tr></thead><tbody>${r.cards.map((row) => `<tr><td><a href="?q=${encodeURIComponent(row.name)}&diagnostic=1">${escapeHtml(row.name)}</a><small>${escapeHtml(row.priorityReason)}</small></td><td>${escapeHtml(formatJstTimestamp(row.lastConfirmedAt))}</td><td>${escapeHtml(formatJstTimestamp(row.nextDueAt))}</td><td>${escapeHtml(row.status)}</td></tr>`).join("")}</tbody></table></div></details>`).join("")}<a href="./data/priority-price-monitor.json">カード別期限・実測監査JSON</a></details></article>`;
}

function favoriteTrial(card) {
  const plan = availablePsaPlans().find((p) => p.id === state.favoritePlans[card.id]);
  const fee = plan ? psaPlanCosts(plan).total : state.fee;
  const lockDays = plan ? psaPlanLockDays(plan) : state.lockDays;
  const period = buildReturnPeriodTrial(card, lockDays, fee, favoritePurchasePrice(card));
  const trial = purchaseMemoModel.trial({ limit: period.limit || card.buyLimits?.clean, purchasePrice: favoritePurchasePrice(card), currentPrice: card.psa10, fee, lockDays,
    forecastHorizonDays: period.available ? lockDays : FORECAST_HORIZON_DAYS, forecastReferenceOnly: period.referenceOnly, forecastUnavailable: !period.available }, decisionModel);
  const inputs = {purchasePrice:favoritePurchasePrice(card),gradingFee:fee,extraCost:state.saleExtraCost,feeRate:state.saleFeeRate,hitRate:card.buyLimits?.clean?.assumptions?.hitRate,lowerGradePrice:card.buyLimits?.clean?.assumptions?.lowerGradePrice};
  const exit = card.buyLimits?.clean?.exitPolicy?.adoptedPolicy || 'marketplace', quote=card.buyLimits?.clean?.buybackExit?.scenarios?.current;
  const marketMultiplier=1-state.saleFeeRate/100, shopMultiplier=quote?.grossPrice>0 && card.psa10>0 ? quote.grossPrice/card.psa10*(1-Number(quote.deductionRate||0)/100) : null;
  inputs.psa10Multiplier=exit==='marketplace'?marketMultiplier:exit==='both'&&shopMultiplier!=null?Math.min(marketMultiplier,shopMultiplier):shopMultiplier;
  inputs.exitPolicy=exit;
  const signature = JSON.stringify([inputs.purchasePrice,fee,lockDays,state.saleExtraCost,state.saleFeeRate,exit,state.buybackDeductionRate]);
  if (Object.hasOwn(state.favoriteCosts, card.id) && Number.isFinite(inputs.hitRate) && Number.isFinite(inputs.lowerGradePrice) && Number.isFinite(inputs.psa10Multiplier) && inputs.psa10Multiplier>0) {
    const savedAnchor = state.favoriteBreakEvenAnchors[card.id];
    if (savedAnchor?.signature !== signature && (!savedAnchor || !globalThis.PokekaSync?.received(FAVORITE_ANCHORS_STORAGE_KEY, card.id))) {
      state.favoriteBreakEvenAnchors[card.id] = {signature,inputs,price:priceReferenceModel?.fixedBreakEven(inputs),recordedAt:new Date().toISOString(),basis:'入力買値と費用・保存時点の率/PSA9想定を固定。出口相場は別に再評価'};
      try {
        localStorage.setItem(FAVORITE_ANCHORS_STORAGE_KEY, JSON.stringify(state.favoriteBreakEvenAnchors));
        globalThis.PokekaSync?.changed(FAVORITE_ANCHORS_STORAGE_KEY);
      } catch { /* Storage is optional. */ }
    }
  }
  return { ...trial, period, fixedBreakEvenAnchor:state.favoriteBreakEvenAnchors[card.id] || null,
    planName: plan?.name || "共通設定", declaredValueWarning: plan && card.psa10 > plan.declaredValueMax ? "申告価格上限超過・プランを確認" : null };
}

function buildReturnPeriodTrial(card, days = state.lockDays, fee = state.fee, purchasePrice = card.price) {
  const projection = returnHorizonModel?.resolve({ currentPrice:card.psa10, days:Number(days), calibration:state.returnCalibration });
  if (!projection?.available || !card.buyLimits?.clean) return { ...projection, available:false, horizonDays:Number(days), limit:null, centralProfit:null, stressProfit:null };
  const oldFee=state.fee, oldDays=state.lockDays;
  try {
    state.fee=fee; state.lockDays=Number(days);
    const referenceCard={...card,futurePriceForecast:{...card.futurePriceForecast,...projection,floorLearning:null,predictedPrice:projection.centralPrice}};
    referenceCard.supplyStress=buildSupplyStress(referenceCard);
    const limit=buildBuyLimitScenario(referenceCard,'clean');
    const trial=purchaseMemoModel.trial({limit,purchasePrice,currentPrice:card.psa10,fee,lockDays:Number(days),forecastHorizonDays:Number(days),forecastReferenceOnly:projection.referenceOnly},decisionModel);
    return {...projection,limit,centralProfit:trial.rows.central?.expectedProfit??null,stressProfit:trial.rows.stress?.expectedProfit??null,stressPrice:limit.stressForecastPrice,
      normalLimit:limit.economicMaxPrice,stressLimit:limit.stressBreakEvenMaxPrice,appliedToDecision:false};
  } finally {state.fee=oldFee;state.lockDays=oldDays;}
}

function renderReturnReference(card) {
  const selected = buildReturnPeriodTrial(card), money=v=>v==null||!Number.isFinite(v)?'算出不可':`${v<0?'-':''}¥${fmt.format(Math.abs(Math.round(v)))}`;
  const index=v=>v==null?'蓄積中':v.toFixed(1);
  const change=v=>v==null?'蓄積中':`${v.toFixed(1)}%`;
  const market=state.fixedPriceReference;
  const last=market?.indices?.at(-1);
  return `<details class="return-reference-panel"><summary>返却${state.lockDays}日・固定基準日の価格推移（参考）</summary>
    <p>${escapeHtml(selected.status || '期間履歴を蓄積中')}。以下は基準仕入値 ${money(card.price)}／鑑定費等 ${money(state.fee)}・現在設定の出口と費用を固定し、期間だけを比較した参考試算。プラン別の費用と入力買値はお気に入りのプラン選択で確認してください。</p>
    <div class="table-scroll"><table><thead><tr><th>期間</th><th>中央 / ストレス</th><th>入力価格での期待利益</th><th>独立開始日 / 状態</th></tr></thead><tbody>${[42,91,119,147].map(days=>{const p=buildReturnPeriodTrial(card,days);return `<tr><th>${days}日</th><td>${money(p.centralPrice)} / ${money(p.stressPrice)}</td><td>中央 ${money(p.centralProfit)}<br>ストレス ${money(p.stressProfit)}</td><td>${p.evidence?.originDates??0}日 / ${escapeHtml(p.status||'算出不可')}</td></tr>`}).join('')}</tbody></table></div>
    <p>固定基準日 ${escapeHtml(market?.baselineDate||'蓄積中')}＝100 / 固定${fmt.format(market?.cohortCount||0)}カード群。国内素体指数 ${index(last?.rawIndex)} / 国内PSA10指数 ${index(last?.psa10Index)}。観測：素体${fmt.format(last?.rawObserved||0)}／PSA10 ${fmt.format(last?.psa10Observed||0)}</p>
    <p>固定群の絶対騰落：素体30日 ${change(market?.marketReturns?.raw30)}／90日 ${change(market?.marketReturns?.raw90)}、PSA10 30日 ${change(market?.marketReturns?.psa1030)}／90日 ${change(market?.marketReturns?.psa1090)}</p>
    <details class="fixed-reference-card" data-reference-id="${escapeHtml(card.id)}"><summary>個別の絶対下落・市場比・支持帯割れ履歴</summary><div class="reference-content">開くと該当JSONだけ読み込みます。</div></details>
    <a href="./data/fixed-price-reference-index.json">固定指数の対象・集計方法</a> / <a href="./data/return-horizon-calibration.json">期間別根拠</a> / <a href="./data/return-reference-audit.json">同一入力でのモデル変更・実取得変更の分離監査</a> / <a href="./data/scheduled-verification.json">直近定期実行の取得・保存工程</a></details>`;
}

function bindReferenceHistory() {
document.addEventListener('toggle', async (event) => {
  const panel = event.target;
  if (!panel.matches?.('.fixed-reference-card') || !panel.open || !priceReferenceModel) return;
  const content = panel.querySelector('.reference-content'), id = panel.dataset.referenceId;
  const file = priceReferenceModel.bucket(id);
  try {
    if (!state.referenceChunks.has(file)) state.referenceChunks.set(file, fetchJsonMaybe(`./data/fixed-price-reference/${file}.json`));
    const payload = await state.referenceChunks.get(file), row = payload?.cards?.[id];
    if (!row) { content.textContent = 'このカードは固定基準日の価格履歴なし・蓄積中'; return; }
    const num=v=>v==null?'蓄積中':v.toFixed(1), pct=v=>v==null?'蓄積中':`${v.toFixed(1)}%`;
    content.innerHTML = `<p>個別指数（基準日＝100）：素体 ${num(row.rawIndex)}／PSA10 ${num(row.psa10Index)}</p><p>絶対騰落率：素体30日 ${pct(row.raw30)}／90日 ${pct(row.raw90)}、PSA10 30日 ${pct(row.psa1030)}／90日 ${pct(row.psa1090)}</p><p>市場比30日 ${pct(row.relativePsa1030)}（ポイント差）</p><strong>${escapeHtml(row.floorReference)}</strong><ul>${row.supportEvents.map(e=>`<li>${escapeHtml(e.detectedAt)}に支持帯 ¥${fmt.format(e.low)}～¥${fmt.format(e.high)}割れを観測／${e.resolvedAt?`${escapeHtml(e.resolvedAt)}維持条件確認（参考）`:'警戒継続・帯の下方変更だけでは解除しない'}</li>`).join('') || '<li>保存開始後の確定支持帯割れ記録なし（過去の割れがなかった証明ではありません）</li>'}</ul>`;
  } catch { state.referenceChunks.delete(file); content.textContent = '履歴読込失敗・閉じて再度開くと再試行'; }
}, true);
}

function memoMoney(value) {
  return value == null || !Number.isFinite(Number(value)) ? "算出不可" : `${Number(value) < 0 ? "-" : "+"}\u00a5${fmt.format(Math.abs(Math.round(value)))}`;
}

function signedExpectedMoney(value) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return {className:"value-unavailable",text:"算出不可"};
  const amount = Number(value);
  return {className:numericTone(amount),text:`${amount < 0 ? "-" : amount > 0 ? "+" : ""}¥${fmt.format(Math.abs(Math.round(amount)))}`};
}

function numericTone(value) {
  return typeof value !== 'number' || !Number.isFinite(value) ? 'value-unavailable'
    : value > 0 ? 'positive' : value < 0 ? 'negative' : 'neutral';
}

function buyLimitText(limit) {
  if (!limit || limit.maxPrice == null || !Number.isFinite(limit.maxPrice)) return "算出不可・データ不足";
  if (!(limit.maxPrice > 0)) return "設定条件を満たす上限なし";
  return limit?.maxPrice > 0 ? `¥${fmt.format(limit.maxPrice)}以下` : "仕入れ見送り";
}

const ONLINE_MISS_FACTOR = 1.2;
const threeLineLimitsCache = new WeakMap();

function threeLineLimits(card) {
  if (threeLineLimitsCache.has(card)) return threeLineLimitsCache.get(card);
  const clean = card.buyLimits?.clean;
  const store = clean?.finalMaxPrice;
  const rate = clean?.hitRate;
  let online = null;
  if (store > 0 && Number.isFinite(store) && Number.isFinite(rate) && card.buyLimits.capital) {
    const capAtRate = assumedRate => {
      const scenario = buildBuyLimitScenario(card, "clean", assumedRate);
      return decisionModel.purchaseCaps({
        capital: card.buyLimits.capital,
        economicMaxPrice: scenario.economicMaxPrice,
        stressBreakEvenMaxPrice: scenario.stressBreakEvenMaxPrice,
        ultraLowRiskMaxPrice: scenario.ultraLowRiskMaxPrice,
        lowRiskMode: state.purchaseMode === "low-risk",
        maxCapitalShare: state.maxCapitalShare,
      }).finalMaxPrice;
    };
    const baselineCap = capAtRate(rate);
    if (Number.isFinite(baselineCap) && baselineCap > 0) {
      const onlineRate = Math.max(1, 100 - (100 - rate) * ONLINE_MISS_FACTOR);
      const onlineCap = capAtRate(onlineRate);
      if (Number.isFinite(onlineCap)) online = Math.min(store, floorToStep(store * onlineCap / baselineCap, 500));
    }
  }
  // The online estimate is only quotable at a positive price after rounding.
  // Keep the original value for the existing purchase warnings.
  const onlineDisplayPrice = Number.isFinite(online) && online > 0 ? online : null;
  const limits = { store, online, onlineDisplayPrice, stress: clean?.stressBreakEvenMaxPrice, stressPrice: clean?.stressForecastPrice };
  threeLineLimitsCache.set(card, limits);
  return limits;
}

// Owner 12-22: the ギリギリライン shown here is the digest's one (it still meets the plan conditions, 期待利益率 included),
// not the zero-profit line. null = no price meets the conditions. Display only: limits, verdicts and filters are unchanged.
// Owner 12-23: it also keeps the 下落ガード. Without its thresholds no line is shown, instead of the higher one.
const sheetStressLines = new WeakMap();
function sheetLines(card) {
  const model = window.SheetLimitsModel, pass = efficiencyRenderPass;
  if (!model || ["a", "b"].includes(state.dropGuard) && !state.dropGuardThresholds) return null;
  const saved = pass && sheetStressLines.get(pass)?.get(card);
  if (saved) return saved.value;
  let value;
  // The render pass remembers one manual-price result per card, so the search over prices must run outside it.
  efficiencyRenderPass = null;
  try {
    const api = { state, cardEfficiency, purchasePsa9Ratio, purchaseExploration, threeLineLimits, dropGuardHolds };
    const challengeOnly = challengeMode() && cardSearchExclusions(card, {diagnostic: false}).length > 0;
    const atPrice = model.minimumAtPrice(api, card, {skipUnset: true});
    value = model.checkedSheetLimits(api, card, atPrice, challengeOnly);
    if (value?.stress > 0) value = { ...value, stressAnnual: atPrice(value.stress).search?.annual };
  } finally { efficiencyRenderPass = pass; }
  if (pass) {
    if (!sheetStressLines.has(pass)) sheetStressLines.set(pass, new WeakMap());
    sheetStressLines.get(pass).set(card, { value });
  }
  return value;
}

// Owner 12-24: opened plainly, a 早見表 card shows the digest's own line with its plan, because the page's defaults (plan,
// target profit, 上限の範囲) are not the digest's. As in the digest, the highest plan comes first. Once a condition is
// changed by hand, or on a link with conditions, the line follows those conditions. Display only.
let publishedSheetLines = null, publishedSheetOn = true;
function readPublishedSheet(digest, now = Date.now()) {
  const age = now - Date.parse(digest?.auditAt);
  if (!(age >= 0 && age <= 48 * 3600000)) return null;
  return new Map((digest.storeSheet?.rows || []).map(row => [row.id, (row.plans || [])
    .filter(plan => plan.limits?.stress > 0)
    .map(plan => ({ plan: plan.plan, label: plan.label, stress: plan.limits.stress, profit: plan.stressProfit, roi: plan.stressRoi, annual: plan.stressAnnual }))
    .sort((a, b) => b.stress - a.stress)]).filter(([, plans]) => plans.length));
}
function publishedSheetPlans(card) {
  return publishedSheetOn && publishedSheetLines?.get(card.id) || null;
}

function sheetStressLine(card) {
  return publishedSheetPlans(card)?.[0].stress ?? sheetLines(card)?.stress ?? null;
}

// Owner 12-22: 仕入れ上限 is also the digest's one, so it never exceeds the conditions (e.g. 仕入れ値 99,999円まで).
function shownCaps(card, limits, limitDisplay) {
  const usable = value => Number.isFinite(value) && value >= 0;
  const lines = sheetLines(card), most = publishedSheetPlans(card)?.[0].stress ?? Infinity;
  const within = (value, line) => !usable(value) ? null : value === 0 ? 0 : usable(line) ? Math.min(value, line, most) : null;
  const online = usable(limits.onlineDisplayPrice);
  const stable = within(limitDisplay.stableCap, lines?.cap);
  const cap = online ? within(limits.onlineDisplayPrice, lines?.online) : stable;
  const before = online ? limits.onlineDisplayPrice : limitDisplay.stableCap;
  // The warning for a price above the line stays even when no price meets the conditions.
  return { online, cap, stable, store: within(limits.store, lines?.store),
    unmet: cap == null && usable(before), over: price => price != null && usable(cap ?? before) && price > (cap ?? before) };
}

function cardPriceRow(card, offer, limits, psa9, limitDisplay) {
  const { online, cap, unmet, over } = shownCaps(card, limits, limitDisplay);
  const gap = offer.price != null && cap != null ? cap - offer.price : null;
  const cell = (label, value, kind, note = "") => `<div data-price-kind="${kind}"><dt>${label}</dt><dd>${value}</dd>${note ? `<dd class="card-price-note">${note}</dd>` : ""}</div>`;
  const price = cardYen(offer.price);
  const store = offer.url ? `<a class="state-a-purchase-link" href="${escapeHtml(offer.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(offer.source)} ${price} ↗</a>`
    : offer.price != null ? `${escapeHtml(offer.source)} ${price}` : escapeHtml(offer.status);
  const psa10 = card.psa10Audit?.adoptedPrice ?? card.psa10;
  return `<dl class="card-price-row" aria-label="買値と仕入れ上限">
    ${cell("今の最安", store, "store", offer.price != null && !offer.url ? "直リンク未取得" : "")}
    ${cell("仕入れ上限", cardYen(cap), "limit", unmet ? `${online ? "通販基準では" : ""}条件に合う買値なし` : cap == null ? "" : `${online ? "通販基準" : "安定重視"}${cap === 0 ? "・仕入れ不可" : ""}`)}
    ${cell("差額", gap == null ? "—" : `<span${gap < 0 ? ' class="reference-warning"' : ""}>${gap > 0 ? "+" : gap < 0 ? "−" : ""}${cardYen(Math.abs(gap))}</span>`, "gap", over(offer.price) ? '<span class="reference-warning">上限超え</span>' : "上限 − 最安")}
    ${cell("PSA10相場", psa10 > 0 && Number.isFinite(psa10) ? cardYen(psa10) : "未取得", "psa10")}
    ${cell(psa9.measurementType === "estimate" ? "PSA9推定価格" : "PSA9価格", cardYen(psa9.price > 0 ? psa9.price : null), "psa9")}
  </dl>`;
}

// Display only: the same yardstick as the digest, so "+0.8%" can be read as many or few.
let popGrowthRanking = null;
function popGrowthRank(card, now = Date.now()) {
  const data = gemRateReferencePayload, model = window.GemRatePopModel;
  if (!data?.population || !model?.growthComparison) return null;
  const day = Math.floor((now + 9 * 3600000) / 86400000) * 86400000;
  if (popGrowthRanking?.data !== data || popGrowthRanking.cards !== state.cards || popGrowthRanking.day !== day) {
    popGrowthRanking = { data, cards: state.cards, day, of: model.growthComparison(data, day, state.cards) };
  }
  const of = popGrowthRanking.of, rank = of(card.id);
  if (!rank) return null;
  return { ...rank, rate: of.rateOf(card.id) };
}

function compactPsaGrowth(card, now = Date.now()) {
  const official = card.official?.bundle ? null : card.official;
  const date = String(official?.f || "").slice(0, 10);
  const previous = official && (official.w7 || official.w30 || official.w90) ? psaGrowthSummary(official) : null;
  const officialText = previous && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? `公式 ${date.slice(5)}まで ${previous.label}` : null;
  if (officialText && sourceAgeDays(date) <= 2) return officialText;

  const row = gemRateReferenceRevision === (uiDataManifest?.revision || 'legacy')
    ? gemRateReferencePayload?.cards?.[card.id] : null;
  if (gemRateReferenceValue(card, row, now)) {
    const summary = gemRateReferencePayload?.population?.cards?.[card.id];
    const model = window.GemRatePopModel;
    const rank = popGrowthRank(card, now);
    if (rank) {
      const one = value => (value > 0 ? '+' : '') + value.toFixed(1) + '%';
      return `GemRate 1か月 ${one(rank.rate)}・${rank.word}（真ん中 ${one(rank.median)}）・${row[3].slice(5)}時点`;
    }
    for (const days of model?.DAYS || []) {
      const change = model.compare(row, summary, days, now);
      if (!change.available) continue;
      const signed = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
      const ratio = change.rate == null ? '' : `（${signed.format(change.rate)}%）`;
      return `GemRate ${change.span}日 ${signed.format(change.delta)}枚${ratio}・${change.end.slice(5)}時点`;
    }
  }
  return officialText || '記録なし';
}

function compactStatsHtml(card, view, efficiency = cardEfficiency(card)) {
  const profitRate = view.assumptions?.hitRate ?? view.assumedRate;
  const rate = Number.isFinite(profitRate) ? 100 * profitRate : card.buyLimits?.clean?.hitRate;
  const guard = state.dropGuard === "off" ? null : dropGuardAssessment(card, view);
  const tolerance = guard?.tolerance == null ? "—" : guard.tolerance === 100
    ? (guard.buybackFloor ? "65%以上" : "試算範囲で黒字") : dropGuardToleranceText(guard.tolerance);
  return cardComparisonHtml(card, view, efficiency.annual, rate, sheetStressLine(card), tolerance, efficiency.reason, publishedSheetPlans(card), sheetLines(card));
}

// Why 期待利益 is a dash, in plain words. The full reason stays in the detail section.
function profitGapText(reason) {
  const text = String(reason || "");
  const found = [
    [/価格対立|照合保留/, "店どうしの値段の食い違い・カードの確認待ち"],
    [/独立2店舗|1元以下/, state.singleShopBuy ? "在庫のある店の新しい値段がない（48時間以内）" : "新しい値段の店が2店ない"],
    [/古値・日時不明/, "店の値段が古い"],
    [/買取出口データ不足/, "買取店の値段が足りない"],
    [/PSA9価格自体が未取得/, "PSA9の値段がない"],
    [/PSA9価格が古い/, "PSA9の値段が古い"],
  ].filter(([pattern]) => pattern.test(text)).slice(0, 2).map(([, label]) => label);
  return found.length ? found.join("・") : text.split("／")[0] || "計算の材料が足りない";
}

// Two buyback shops are missing and フリマ was not taken instead: say why, so the dash does not look like a fault.
function fleaGapNote(card, reason) {
  const flea = /買取出口データ不足/.test(reason || "") ? marketplaceFallbackState(card) : null;
  return flea?.reason ? `（${fleaGapText(flea.reason)}）` : "";
}

// Owner 12-24: when only the purchase price is missing, show the profit at 今の最安 (any shop with stock) or, without one,
// at ギリギリライン, and say which. Display only: the calculation, sorting, filters and verdicts still have no profit.
const PURCHASE_PRICE_GAPS = /独立2店舗|1元以下|古値・日時不明|素体参考中央値未取得/;
// Owner 12-27: shops that disagree on the price (one asks far more) also leave only the purchase price open. The trial runs on a
// copy without that one mark; any other doubt (wrong card, disputed or quarantined data) keeps the dash, and the card stays on hold.
function priceSplitTrial(card) {
  const review = card.priceAggregation?.comparison, reasons = card.dataQuality?.manualReviewReasons || [];
  const stale = reasons.some(reason => reason.startsWith("古値だけの価格乖離"));
  if (!review?.conflicted && !stale || card.priceIntegrity?.disputed || card.identityReviewRequired || card.buybackAggregation?.conflicted
    || decisionModel.hasBlockingDataAnomaly(card.dataQuality) || !reasons.every(reason => /^(?:新鮮な状態A価格の対立|古値だけの価格乖離)/.test(reason))) return null;
  const prices = (review?.included || []).map(row => Number(row.value));
  return { gap: prices.length > 1 ? `店の値段が ¥${fmt.format(Math.min(...prices))}〜¥${fmt.format(Math.max(...prices))} と食い違う` : "店の古い値段と開きが大きい",
    card: { ...card, dataQuality: { ...card.dataQuality, manualReview: false, manualReviewReasons: [] },
      priceAggregation: { ...card.priceAggregation, conflicted: false, comparison: { ...review, conflicted: false } } } };
}
// Owner 12-29 (ミミッキュ 058/049): with neither a shop nor a line, the profit at the raw card's market price is shown instead of
// a dash, for the page's plan and beside it the other plan, because a card can lose with one and earn with the other.
// The exit is the digest's (MARKET_TRIAL_EXIT), stricter than the page's own default, as the number is used for buying.
const MARKET_TRIAL_EXIT = { exitPolicy: "both", buybackDeductionRate: 5, buybackStoreMode: "all" };
const marketTrials = new WeakMap(); // card -> what the trial counted, for the table 根拠 under the same card
function marketPriceTrial(card, at, split) {
  const raw = card.price > 0 && state.cards?.find(row => row.id === card.id);
  if (!raw) return null;
  const { psaPlan, fee, lockDays, exitPolicy, buybackDeductionRate, buybackStoreMode } = state;
  const plans = availablePsaPlans(), own = plans.find(plan => plan.id === psaPlan);
  const trial = (plan, max = plan) => {
    if (max && card.psa10 > max.declaredValueMax) return null;
    try {
      Object.assign(state, MARKET_TRIAL_EXIT, plan && { psaPlan: plan.id, fee: psaPlanCosts(plan, psaPlan).total, lockDays: psaPlanLockDays(plan) });
      const fresh = calc(raw), result = at(card.price, split ? { ...fresh, dataQuality: split.card.dataQuality, priceAggregation: split.card.priceAggregation } : fresh);
      if (!result) return null;
      const nets = [fresh.psa10Net, fresh.buyLimits?.clean?.buybackExit?.scenarios?.current?.netPsa10].filter(Number.isFinite);
      return { ...result, psa10Net: nets.length ? Math.min(...nets) : null, saleNote: buybackBasisNote(fresh, result.exitLabel) };
    } finally { Object.assign(state, { psaPlan, fee, lockDays, exitPolicy, buybackDeductionRate, buybackStoreMode }); }
  };
  const now = trial(null, own);
  if (!now) return null;
  marketTrials.set(card, now);
  const others = ["priority", "value"].filter(id => id !== psaPlan).map(id => plans.find(plan => plan.id === id)).filter(Boolean)
    .map(plan => [plan, trial(plan)]).filter(([, other]) => other).map(([plan, other]) => `${plan.name}なら ${signedExpectedMoney(other.profit).text}${lineAnnualText(other.annual)}`);
  return { ...now, ...(split && { card: split.card }), note: `期待利益は 素体の相場 ¥${fmt.format(card.price)} で買った場合（48時間以内に在庫を確かめた店がない）${others.length ? "。" + others.join("／") : ""}${split ? `。${split.gap}ので、買う前に型番と状態を確認` : ""}` };
}

function profitAlternative(card, stress, reason, sheet = null) {
  const gaps = String(reason || "").split("／").filter(Boolean);
  const split = gaps.some(gap => /価格対立/.test(gap)) ? priceSplitTrial(card) : null;
  if (!gaps.length || !gaps.every(gap => PURCHASE_PRICE_GAPS.test(gap) || split && /価格対立/.test(gap))) return null;
  const base = split?.card || card;
  const at = (price, on = base) => {
    if (!(price > 0)) return null;
    // Same price trial as the ギリギリライン search; the render pass keeps one manual result per card, so stay outside it.
    const pass = efficiencyRenderPass, manual = state.efficiencyManualPrice;
    efficiencyRenderPass = null;
    try {
      state.efficiencyManualPrice = price;
      const result = cardEfficiency(on, undefined, undefined, undefined, "manual");
      return Number.isFinite(result?.profit) ? { price, profit: result.profit, roi: result.roi, annual: result.annual, exitLabel: result.exitLabel } : null;
    } finally { state.efficiencyManualPrice = manual; efficiencyRenderPass = pass; }
  };
  const offer = card.currentStoreOffer, line = sheet ? null : at(stress), now = at(explorationMetrics.offerPrice(offer, Date.now()));
  const money = value => signedExpectedMoney(value).text;
  // With shops that disagree, only the price of a real shop is tried: the line is not published for a card on hold.
  if (split && !now) return marketPriceTrial(card, at, split);
  if (split) return { ...now, card: base, note: `期待利益は 今の最安 ¥${fmt.format(now.price)}（${offer.source}）で買った場合。${split.gap}ので、候補には入れていない。買う前に型番と状態を確認` };
  if (now) return { ...now, note: `期待利益は 今の最安 ¥${fmt.format(now.price)}（${offer.source}・1店だけの値段）で買った場合`
    + (line && line.price !== now.price ? `。ギリギリライン ¥${fmt.format(line.price)} なら ${money(line.profit)}${lineAnnualText(line.annual)}` : "") };
  if (sheet) {
    const [best] = sheet;
    return Number.isFinite(best.profit) && Number.isFinite(best.roi) ? { price: best.stress, profit: best.profit, roi: best.roi, annual: sheetPlanAnnual(best), fromSheet: true,
      note: `期待利益は 日報のギリギリライン ¥${fmt.format(best.stress)}（${best.label}）で買えた場合（48時間以内に在庫を確かめた店がない）` } : null;
  }
  if (!line) return marketPriceTrial(card, at, null);
  return { ...line, note: `期待利益は ギリギリライン ¥${fmt.format(line.price)} で買えた場合（48時間以内に在庫を確かめた店がない）` };
}

// Owner 12-28: みんトレ has no PSA10 price yet for new sets, but a buyback shop may already quote the card. Try the usual
// calculation with the highest fresh quote as the PSA10 price (フリマ fee and the usual fall still taken off, so it is on the
// strict side) and show the line as a reference. Owner 2027-01-01: a recent flea-market sale recorded from ポケチャ is used as
// well, and the lower of the two counts. Display only: the card itself keeps no PSA10 price, so candidates, sorting,
// filters, verdicts and the digest are unchanged.
// The exit settings are the digest's, not the page's own defaults, so the line does not come out higher than there.
const BUYBACK_REFERENCE_PLANS = ["priority", "value"];
const BUYBACK_REFERENCE_EXIT = { exitPolicy: "both", buybackDeductionRate: 5, buybackStoreMode: "all" };
const PSA10_STAND_IN_DAYS = 14;
function recentPsa10StandIn(card) {
  const [price, date] = state.psa10StandIn?.[card.id] || [], age = (Date.now() - Date.parse(date)) / 86400000;
  return price > 0 && age <= PSA10_STAND_IN_DAYS + 1 ? { price, date } : null;
}
// What buying at the reference line brings in, from the same exit and cost model (owner: a buying price is always shown with both figures).
function referenceEconomics(card, line) {
  const clean = card.buyLimits?.clean, shop = clean?.buybackExit?.usable ? clean.buybackExit.scenarios.current : null;
  if (!(line > 0) || !clean?.assumptions) return null;
  const { fee, saleFeeRate, saleExtraCost, lockDays } = state;
  const market = decisionModel.expectedEconomics({ assumptions: clean.assumptions, forecastPrice: card.psa10, purchasePrice: line,
    fee, saleFeeRate, saleExtraCost, riskBufferPct: 0, lockDays });
  const { profit, annual } = explorationMetrics.efficiency({ expectedSale: Math.min(market.expectedSale, shop?.expectedSale ?? Infinity) },
    line, fee, saleExtraCost + (shop?.travelCost || 0), lockDays, state.efficiencySaleDays, state.efficiencyPayoutDays);
  return Number.isFinite(annual) ? { profit, annual, hitRate: clean.assumptions.hitRate, miss: market.lowerGradeNet - fee - line } : null;
}
function buybackReference(card) {
  if (card.psa10 > 0 || card.identityReviewRequired) return null;
  const quotes = (card.buybackAnalysis?.referenceRows || []).filter(row => Number(row.price) > 0 && row.listingActive !== false && !row.stale
    && !row.quarantined && !row.campaign && !row.temporaryCampaign && buybackCardMatched(card, row)
    && !marketModel.buybackListingWithdrawn(state.buybackShops[row.shopId])).sort((a, b) => b.price - a.price), quote = quotes[0];
  const sold = recentPsa10StandIn(card), prices = [Number(quote?.price), sold?.price].filter(price => price > 0);
  const raw = prices.length && state.cards.find(row => row.id === card.id);
  if (!raw) return null;
  const price = Math.min(...prices);
  const pass = efficiencyRenderPass, { psaPlan, fee, lockDays, exitPolicy, buybackDeductionRate, buybackStoreMode } = state;
  efficiencyRenderPass = null;
  try {
    const plans = BUYBACK_REFERENCE_PLANS.map(id => availablePsaPlans().find(plan => plan.id === id)).filter(Boolean).map(plan => {
      if (price > plan.declaredValueMax) return { id: plan.id, label: plan.name, overDeclared: plan.declaredValueMax };
      Object.assign(state, BUYBACK_REFERENCE_EXIT, { psaPlan: plan.id, fee: psaPlanCosts(plan, psaPlan).total, lockDays: psaPlanLockDays(plan) });
      const trial = calc({ ...raw, snkPsa10Price: price }), line = threeLineLimits(trial).stress;
      return { id: plan.id, label: plan.name, line: Number.isFinite(line) ? line : null, ...referenceEconomics(trial, line) };
    });
    return { price, quotes: quotes.map(row => ({ shopId: row.shopId, price: Number(row.price) })), ...(quote && { quote: Number(quote.price), shop: String(quote.shopName || quote.shopId).replace(/（.*$/, "") }), ...(sold && { sold }), plans };
  } finally { Object.assign(state, { psaPlan, fee, lockDays, exitPolicy, buybackDeductionRate, buybackStoreMode }); efficiencyRenderPass = pass; }
}
function buybackReferenceNote(card) {
  const reference = buybackReference(card);
  if (!reference || !reference.plans.some(plan => plan.line != null)) return "";
  const text = reference.plans.filter(plan => plan.overDeclared || plan.line != null).map(plan => `${plan.label} ${plan.overDeclared
    ? `対象外（PSA10が${fmt.format(plan.overDeclared / 10000)}万円超）` : plan.line > 0 ? `¥${fmt.format(plan.line)}${Number.isFinite(plan.annual)
      ? `（期待利益 ${fmt.format(Math.round(plan.profit / 100) * 100)}円・資金効率 年${Math.round(plan.annual)}%）` : ""}` : "赤字にならない買値なし"}`).join("／");
  const { quote, shop, sold } = reference, from = [sold && `フリマの売値 ¥${fmt.format(sold.price)}（ポケチャ・${Number(sold.date.slice(5, 7))}/${Number(sold.date.slice(8))}）`,
    quote && `買取店の値段 ¥${fmt.format(quote)}（${shop}）`].filter(Boolean);
  return `<p class="comparison-basis"><b>参考のライン：${escapeHtml(text)}</b><br>${escapeHtml(`${from.join("と")}${from.length > 1 ? "の低いほう" : ""}をPSA10の値段として計算。候補には入れていない。出たばかりのカードは値下がりが速く、鑑定から戻る頃には下がっていることがある`)}</p>`;
}

function lineAnnualText(annual) {
  return Number.isFinite(annual) ? `・資金効率 年${Math.round(annual)}%` : "";
}

function sheetPlanAnnual(plan) {
  if (Number.isFinite(plan.annual)) return plan.annual;
  const lock = psaPlanLockDays(availablePsaPlans().find(row => row.id === plan.plan));
  const days = lock > 0 ? lock + state.efficiencySaleDays + state.efficiencyPayoutDays : null;
  return days > 0 ? plan.roi * 365 / days : null;
}

// Names the plan of the digest's line next to the profit at that price; the profit above it is the page's own plan.
// On a link with conditions the page's own line is used, so 資金効率 can be compared with 早見表 (owner 12-24). Display only.
function sheetPlanNote(sheet, other, line = null, boughtAt = null) {
  if (!sheet) return !other && boughtAt > 0 && line?.stress > 0 && line.stress !== boughtAt && Number.isFinite(line.stressProfit)
    ? `<p class="comparison-basis">ギリギリライン ¥${fmt.format(line.stress)} で買うと 期待利益 ${signedExpectedMoney(line.stressProfit).text}${lineAnnualText(line.stressAnnual)}</p>` : "";
  const plans = (sheet || []).filter(plan => Number.isFinite(plan.profit)).slice(other?.fromSheet ? 1 : 0);
  return plans.length ? `<p class="comparison-basis">日報のギリギリライン：${plans.map(plan =>
    `${escapeHtml(plan.label)} ¥${fmt.format(plan.stress)} なら 期待利益 ${signedExpectedMoney(plan.profit).text}${lineAnnualText(sheetPlanAnnual(plan))}`).join("／")}</p>` : "";
}

function cardComparisonHtml(card, view, annual, rate, stress, tolerance, reason = null, sheet = null, line = null) {
  const percent = value => Number.isFinite(value) ? `${value.toFixed(1)}%` : null;
  const own = signedExpectedMoney(view?.economics?.expectedProfit);
  const other = own.className === "value-unavailable" ? profitAlternative(card, stress, reason, sheet) : null;
  const profit = other ? signedExpectedMoney(other.profit) : own;
  const roi = other ? other.roi : view?.economics?.expectedRoi;
  if (other) annual = other.annual;
  const hasTrades = card.p10tv30 != null && card.p10tv30 !== "" && Number.isFinite(card.psaTx30d);
  const hasStress = Number.isFinite(stress) && stress > 0;
  // Without a PSA10 price nothing can be worked out, whatever the shops say, so name that first.
  const noPsa10 = !hasStress && !(card.psa10 > 0);
  // The first three decide a purchase, so they are drawn large; the rest supports them.
  const cells = [
    ["ギリギリライン", "ギリギリライン", hasStress ? `¥${fmt.format(stress)}` : noPsa10 ? "PSA10の値段なし" : "条件内の買値なし", false, hasStress ? "lead" : "lead lead-text"],
    ["期待利益", "期待利益", profit.className === "value-unavailable" ? null : profit.text, profit.className === "negative", "lead"],
    ["期待利益率", "期待利益率", percent(roi), roi < 0, "lead"],
    ["資金効率/年", "期待資金効率（年換算）", percent(annual), annual < 0],
    ["PSA10率", "PSA10率（計算に使う率）", percent(rate), false, "", allTimeRateNote(card.official, rate)],
    ["耐える下落", "耐えられる下落", tolerance === "—" ? null : tolerance],
    ["30日取引数", "PSA10の30日取引数", hasTrades ? `${fmt.format(card.psaTx30d)}件` : null],
  ];
  // The digest shows the profit at ギリギリライン; here it is the profit at the price used in the calculation.
  const ownPlan = sheet && !other?.fromSheet && selectedPsaPlan()?.name, planName = ownPlan ? `（${ownPlan}）` : "";
  const basis = other ? `<p class="comparison-basis">${escapeHtml(other.note + planName)}</p>`
    : profit.className !== "value-unavailable" && view.purchasePrice > 0
    ? `<p class="comparison-basis">期待利益は ¥${fmt.format(view.purchasePrice)}（${escapeHtml(calculationBuyBasis(view))}）で買った場合${escapeHtml(planName)}</p>`
    : profit.className === "value-unavailable" && noPsa10 ? `<p class="comparison-basis">期待利益が出ない理由：PSA10の値段がまだない（元のみんトレに出ていない）</p>${buybackReferenceNote(card)}`
    : profit.className === "value-unavailable" && reason ? `<p class="comparison-basis">期待利益が出ない理由：${escapeHtml(profitGapText(reason) + fleaGapNote(card, reason))}</p>` : "";
  return `<dl class="card-comparison" aria-label="仕入れの比較">${cells.map(([label, full, value, loss, lead, note]) =>
    `<div${lead ? ` class="${lead}"` : ""}${full === label ? "" : ` title="${full}"`}><dt>${label}</dt><dd${value == null ? ' class="value-unavailable"' : loss ? ' class="negative"' : ""}>${value == null ? "—" : escapeHtml(value)}${note ? `<small>${escapeHtml(note)}</small>` : ""}</dd></div>`).join("")}</dl>${basis}${sheetPlanNote(sheet, other, line, profit.className === "value-unavailable" ? null : view?.purchasePrice)}`;
}

function compactCardName(card) {
  const source = String(card.name || '').replace(/\s+/g, ' ').trim();
  const printed = source.match(/^(.*?)\s*\[([^\s\]]+)\s+([^\]]+)\]/);
  const base = printed?.[1] || source;
  const rarity = base.match(/(?:^|\s)(ACE SPEC|[A-Z]{1,5})$/)?.[1];
  const title = rarity ? base.slice(0, -rarity.length).trim() : base;
  const model = printed?.[3] || card.model || '';
  const set = printed?.[2] || card.setCode;
  const series = printed && source.slice(printed[0].length).match(/「([^」]+)」/)?.[1];
  return { title: title && model && !title.endsWith(model) ? `${title} ${model}` : title,
    rarity: card.rarity || rarity, set: set ? `[${set}]${series ? ' ' + series : ''}` : '' };
}

function recentReleaseWarning(card, today) {
  const { key, date } = releaseYearFilter.releaseAgeBand(card, today);
  if (key !== "under6" && key !== "under18") return null;
  const newest = key === "under6";
  return { key: newest ? "release-early" : "release", label: `新しいカード（発売${newest ? 6 : 18}か月未満）・値下がりしやすい`,
    evidence: `発売・配布開始日 ${date}。過去の値下がり局面で、発売${newest ? "6か月未満の88%" : "6〜18か月の71%"}が91日で10%以上下落（72か月以上は44%）。` };
}

function marketConfirmationAt(card) {
  const source = state.updateStatus?.sources?.toreca;
  return Object.hasOwn(card, "psa10ObservedAt") ? card.psa10ObservedAt : source?.lastSuccessAt
    && source.date === String(state.sourceUpdates.toreca || "").slice(0, 10)
    ? source.lastSuccessAt : state.sourceUpdates.toreca;
}

const MARKET_DECLINE_WARNING_PCT = 20;
function marketDeclineScenario(card, view, marketConfirmedAt) {
  const buy = Number.isFinite(view?.purchasePrice) ? view.purchasePrice : card.currentStoreOffer?.value;
  if (!Number.isFinite(buy) || buy < 0 || !(card.psa10 > 0) || !card.buyLimits?.clean || psaPlanProblem()) return null;
  const input = buildScenarioInput(card, "clean", card.psa10);
  const now = Date.now(), stressedCard = { ...card, currentStoreOffer: null };
  const priceAt = dropPct => card.psa10 * (1 - dropPct / 100);
  const evaluateAt = dropPct => {
    const stressedPrice = priceAt(dropPct);
    // Keep the lower-grade estimate and scale the PSA10 buyback exit from today's anchor.
    const buyback = decisionModel.conservativeBuybackExit({ ...input, currentPsa10Price: card.psa10,
      centralPsa10Price: stressedPrice, rows: card.buybackAnalysis?.rows,
      buybackStoreMode: state.buybackStoreMode, selectedBuybackStores: state.selectedBuybackStores,
      storeTravelCost: state.storeTravelCost, deductionRate: state.buybackDeductionRate });
    stressedCard.psa10 = stressedPrice;
    return currentMarketModel.evaluateReference({ card: stressedCard,
      assumptions: input.assumptions, marketUpdatedAt: marketConfirmedAt, now, manualPrice: buy, fee: input.fee,
      feeRate: input.saleFeeRate, extraCost: input.saleExtraCost, lockDays: input.lockDays, exitPolicy: state.exitPolicy,
      buybackExit: { ...buyback, scenarios: { current: buyback.scenarios.central } },
      marketplaceFallback: marketplaceFallbackState(card, buyback).active }, decisionModel);
  };
  return { buy, priceAt, profitAt: dropPct => evaluateAt(dropPct).economics?.expectedProfit,
    usesBuybackAt: dropPct => state.exitPolicy !== 'marketplace' && !evaluateAt(dropPct).marketplaceFallback };
}

function marketDeclineWarning(card, view, marketConfirmedAt) {
  const scenario = marketDeclineScenario(card, view, marketConfirmedAt);
  const profit = scenario?.profitAt(MARKET_DECLINE_WARNING_PCT);
  if (!Number.isFinite(profit) || profit > 0) return null;
  return { key: "decline", label: "相場20%下落で利益0円以下・余裕が薄い",
    evidence: `買値 ¥${fmt.format(scenario.buy)}、PSA10相場 ¥${fmt.format(card.psa10)} → ¥${fmt.format(scenario.priceAt(MARKET_DECLINE_WARNING_PCT))}で期待利益 ${signedExpectedMoney(profit).text}。過去のGO 179件で、この条件に該当した3件は全件赤字。` };
}

function dropGuardMode(value) {
  return value === "a" || value === "b" ? value : "off";
}

const dropGuardLoads = new Map();
function loadDropGuardData(mode) {
  if (mode === "off") return;
  const files = [["dropGuardThresholds", "drop-guard-thresholds"]];
  if (mode === "b") files.push(["dropGuardRecoveryRecent", "drop-guard-recovery-recent"]);
  return Promise.all(files.map(([key, name]) => {
    if (state[key] !== undefined) return;
    if (!dropGuardLoads.has(key)) {
      dropGuardLoads.set(key, fetchJsonMaybe(`./data/${name}.json`, {affectsCalculation: false}).then(data => {
        state[key] = data;
        if (searchRuntime.booted) render();
      }));
    }
    return dropGuardLoads.get(key);
  }));
}

function tolerableMarketDecline(scenario, limit = 100) {
  if (!scenario) return null;
  const { profitAt } = scenario;
  // The current-market evaluator requires a positive PSA10 price.
  const last = limit === 100 ? 100 - Number.EPSILON * 100 : limit;
  const endProfit = profitAt(last);
  if (!Number.isFinite(endProfit)) return null;
  if (endProfit > 0) return limit === 100 ? 100 : null;
  if (profitAt(0) <= 0) return 0;
  let low = 0, high = last;
  // Seed the bracket at the exact warning boundary, including a rounded buyback plateau.
  if (last > MARKET_DECLINE_WARNING_PCT) {
    if (profitAt(MARKET_DECLINE_WARNING_PCT) <= 0) high = MARKET_DECLINE_WARNING_PCT;
    else low = MARKET_DECLINE_WARNING_PCT;
  }
  while (high - low > 1e-9) {
    const middle = (high + low) / 2;
    if (profitAt(middle) <= 0) high = middle;
    else low = middle;
  }
  return high;
}

const DROP_GUARD_RECOVERY_NOTE = "すぐ戻って保っている（9月）→基準A";

// The 30-day average, only when today's price is above it.
function dropGuardFairPrice(card) {
  const price = floorLearningModel?.fairPrice?.(state.floorCalibration, card.id);
  return price > 0 && price < card.psa10 ? price : null;
}

function dropGuardFairNote({ base, fairPrice }) {
  return base == null || fairPrice == null ? "" : `・適正価格 ¥${fmt.format(fairPrice)} から ${base.toFixed(1)}%`;
}

function dropGuardRule(card) {
  const table = state.dropGuardThresholds;
  const today = csvJstDate();
  const { key, registrationYear } = releaseYearFilter.dropGuardReleaseAgeBand(card, today,
    state.psaPopulation[card.id], state.psaSpecificationHeld[card.id]);
  const band = table?.version === 1 ? table.bands?.[key] : null;
  const relaxed = state.dropGuard === "b" && Number.isFinite(band?.a) && band.a >= 0 && band.a <= 100
    && window.DropGuardRecovery?.qualifies(state.dropGuardRecoveryRecent, card.id, today);
  const value = band?.[relaxed ? "a" : state.dropGuard];
  const base = Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  // Owner 2026-12-31: the fall starts from the card's fair price. A price of the day above it has further to fall;
  // one already below it starts from today, so the condition is never looser than before.
  const fairPrice = dropGuardFairPrice(card);
  const threshold = base == null || fairPrice == null ? base : 100 - fairPrice / card.psa10 * (100 - base);
  return { threshold, base, fairPrice, relaxed,
    label: releaseYearFilter.releaseAgeBands[key] + (registrationYear ? `（PSA登録年 ${registrationYear}）` : "") };
}

function dropGuardAssessment(card, view, forSearch = false) {
  const rule = dropGuardRule(card), { threshold } = rule;
  const scenario = forSearch && threshold == null ? null : marketDeclineScenario(card, view, marketConfirmationAt(card));
  const tolerance = tolerableMarketDecline(scenario, forSearch ? threshold : 100);
  const buybackFloor = !forSearch && tolerance >= 65 && scenario.usesBuybackAt(65);
  return { ...rule, tolerance, buybackFloor };
}

// The same rule as dropGuardExclusion at one buy price, without searching for the exact tolerable drop.
function dropGuardHolds(card, purchasePrice) {
  const { threshold } = dropGuardRule(card);
  if (threshold == null) return true;
  const profit = marketDeclineScenario(card, { purchasePrice }, marketConfirmationAt(card))?.profitAt(threshold);
  return !(Number.isFinite(profit) && profit <= 0);
}

function dropGuardToleranceText(tolerance) {
  return `${(Math.floor(tolerance * 10) / 10).toFixed(1)}%`;
}

function dropGuardExclusion(card, view) {
  const assessment = dropGuardAssessment(card, view, true), { threshold, tolerance, relaxed } = assessment;
  if (tolerance == null || !(tolerance < threshold)) return null;
  const recovery = relaxed ? `・${DROP_GUARD_RECOVERY_NOTE}` : "";
  return `下落に弱い（耐えられる下落 ${dropGuardToleranceText(tolerance)} ＜ 基準 ${threshold.toFixed(1)}%${dropGuardFairNote(assessment)}${recovery}）`;
}

function dropGuardNoteHtml(card, view) {
  if (state.dropGuard === "off") return "";
  const assessment = dropGuardAssessment(card, view), { threshold, label, relaxed, buybackFloor } = assessment;
  const basis = threshold == null ? "基準なし" : `基準 ${threshold.toFixed(1)}%`;
  const recovery = relaxed ? `・${DROP_GUARD_RECOVERY_NOTE}` : "";
  const floor = buybackFloor ? "・65%下落以降の買取想定額は固定" : "";
  return `<small class="drop-guard-note">下落ガード ${basis}${dropGuardFairNote(assessment)}・${label}${recovery}${floor}</small>`;
}

function weeklyPsa10RiseWarning(card, today, marketConfirmedAt) {
  const summary = state.psa10PeriodSummary;
  const row = summary?.weeklyPsa10Rises?.[card.id];
  if (!Array.isArray(row) || summary.asOf !== today || card.identityReviewRequired || card.psa10Audit?.measured !== false) return null;
  const [before, current, observedAt, identity] = row;
  const confirmed = Date.parse(marketConfirmedAt);
  if (!Number.isFinite(before) || !(before > 0) || current * 10 < before * 11
    || current !== card.psa10 || current !== card.snkPsa10Price || identity !== card.identityKey
    || !Number.isFinite(confirmed) || confirmed !== Date.parse(observedAt) || confirmed > Date.now()) return null;
  const rise = (current - before) / before * 100;
  return { key: "rise", label: `PSA10が7日で+${fmt.format(rise)}%急騰直後`,
    evidence: `みんトレの同一カード・国内PSA10集約相場で7日前 ¥${fmt.format(before)} → 現在 ¥${fmt.format(current)}。過去の値下がり局面では、急騰後の72%が91日で10%以上下落（ほかは59%）。` };
}

function cardMarketWarnings(card, view, marketConfirmedAt) {
  const today = csvJstDate();
  return [recentReleaseWarning(card, today), marketDeclineWarning(card, view, marketConfirmedAt),
    weeklyPsa10RiseWarning(card, today, marketConfirmedAt)].filter(Boolean);
}

function favoriteCards() {
  const byId = new Map(state.cards.map((card) => [String(card.id), card]));
  return [...state.favorites].map((id) => byId.get(id)).filter(Boolean);
}

function renderFavorites() {
  if (!els.favoritesList) return;
  const allCards = favoriteCards();
  const key = computationKey();
  const sources = computationSources.map(name=>state[name]);
  if (!favoriteCalculationCache || favoriteCalculationCache.key !== key
    || Date.now() >= favoriteCalculationCache.expires
    || !sources.every((source,i)=>source === favoriteCalculationCache.sources[i])
    || allCards.length !== favoriteCalculationCache.cards.length
    || !allCards.every((card,i)=>card === favoriteCalculationCache.cards[i])) {
    const value = allCards.map(calc);
    favoriteCalculationCache = {key,sources,cards:allCards,value,expires:freshnessDeadline(value,Date.now())};
  }
  const evaluatedCards = favoriteCalculationCache.value;
  const capital = decisionModel.capitalPlan({
    totalCapital: state.psaCapital,
    lockedCapital: state.lockedCapital,
    gradingReserve: state.gradingReserve,
    submissionCount: state.submissionCount,
    fee: state.fee,
  });
  const portfolio = decisionModel.portfolioPlan(evaluatedCards.map((card) => ({
    price: favoritePurchasePrice(card),
    quantity: favoriteQuantity(card.id),
  })), capital);
  const stressRows = decisionModel.portfolioStress(evaluatedCards.map((card) => ({
    ...(card.buyLimits?.clean?.modelInput || {}),
    fee: favoriteTrial(card).fee,
    lockDays: favoriteTrial(card).lockDays,
    assumptions: card.buyLimits?.clean?.assumptions,
    purchasePrice: favoritePurchasePrice(card),
    currentPsa10Price: card.psa10,
    quantity: favoriteQuantity(card.id),
  })));
  const favoriteQuery = compactSearch(state.favoriteQuery);
  const cards = favoriteQuery
    ? evaluatedCards.filter((card) => compactSearch(`${card.name} ${card.model} ${card.id}`).includes(favoriteQuery))
    : evaluatedCards;
  if (els.favoriteCount) els.favoriteCount.textContent = fmt.format(portfolio.unitCount);
  if (els.favoriteCountToolbar) els.favoriteCountToolbar.textContent = fmt.format(portfolio.unitCount);
  if (els.favoritesHint) {
    els.favoritesHint.textContent = allCards.length
      ? `${fmt.format(allCards.length)}種類・合計${fmt.format(portfolio.unitCount)}枚${favoriteQuery ? ` / ${fmt.format(cards.length)}種類を表示` : ""}。数量は同じカードを複数買う場合だけ増やしてください。`
      : "各カードの「仕入れ候補に追加」から登録してください。";
  }
  if (els.favoritesPortfolioSummary) {
    const balance = Math.abs(portfolio.remainingCapital);
    els.favoritesPortfolioSummary.className = `favorites-portfolio-summary ${portfolio.affordable ? "enough" : "short"}`;
    els.favoritesPortfolioSummary.innerHTML = allCards.length
      ? `<div><span>選択中の合計仕入れ額</span><strong>¥${fmt.format(Math.round(portfolio.totalPurchase))}</strong></div><div><span>使用可能資金</span><strong>¥${fmt.format(Math.round(portfolio.availableCapital))}</strong></div><div><span>${portfolio.affordable ? "残り資金" : "不足額"}</span><strong>${portfolio.affordable ? "" : "-"}¥${fmt.format(Math.round(balance))}</strong></div>`
      : "";
  }
  if (els.favoritesStressSummary) {
    const holdings = evaluatedCards.map((card) => favoritePurchasePrice(card) * favoriteQuantity(card.id));
    const largestHolding = holdings.length ? Math.max(...holdings) : 0;
    const concentration = portfolio.totalPurchase > 0 ? largestHolding / portfolio.totalPurchase * 100 : 0;
    const concentrationWarning = evaluatedCards.length < 2
      ? "1銘柄のみです。市場全体の暴落に備えて銘柄分散も検討してください"
      : concentration > state.maxCapitalShare
        ? `最大1銘柄 ${concentration.toFixed(1)}%で設定上限${fmt.format(state.maxCapitalShare)}%を超えています`
        : `最大1銘柄 ${concentration.toFixed(1)}% / ${fmt.format(evaluatedCards.length)}銘柄に分散`;
    els.favoritesStressSummary.innerHTML = allCards.length ? `
      <div class="favorites-stress-head"><div><span>保有・仕入れ候補の暴落耐性</span><strong>PSA10相場が一律下落した場合</strong></div><small>${escapeHtml(concentrationWarning)}。予備資金と仕入れ時期の分散も併用してください。</small></div>
      <div class="favorites-stress-grid">${stressRows.map((row) => `
        <div class="${row.expectedProfit < 0 ? "loss" : "gain"}">
          <span>-${fmt.format(row.declineRate)}%</span>
          <strong>期待利益 ${row.expectedProfit < 0 ? "-" : ""}¥${fmt.format(Math.abs(Math.round(row.expectedProfit)))}</strong>
          <small>赤字 ${fmt.format(row.lossCardCount)}種類 / ${fmt.format(row.lossUnitCount)}枚</small>
          <small>赤字総額 ¥${fmt.format(Math.round(row.lossTotal))}</small>
          <b>必要予備資金 ¥${fmt.format(Math.round(row.requiredReserve))}</b>
        </div>`).join("")}</div>
    ` : "";
  }
  els.copyFavoritesBtn.disabled = allCards.length === 0;
  els.exportFavoritesBtn.disabled = allCards.length === 0;
  els.clearFavoritesBtn.disabled = allCards.length === 0;
  if (!allCards.length) {
    els.favoritesList.innerHTML = '<div class="favorites-empty">まだ仕入れ候補はありません。</div>';
    return;
  }
  if (!cards.length) {
    els.favoritesList.innerHTML = '<div class="favorites-empty">この検索条件に一致するお気に入りはありません。</div>';
    return;
  }
  els.favoritesList.innerHTML = cards.map((card) => {
    const limits = card.buyLimits;
    const verdict = card.goConfidence || card.purchaseDecision?.verdict || "未判定";
    const verdictRecommended = verdict === "GO・確認済み" || verdict === "暫定GO";
    const quantity = favoriteQuantity(card.id);
    const purchasePrice = favoritePurchasePrice(card);
    const trial = favoriteTrial(card);
    const name = escapeHtml(String(card.name || "").replace(/\s+/g, " "));
    return `
      <article class="favorite-row" data-favorite-id="${escapeHtml(card.id)}">
        <img src="${escapeHtml(card.img)}" alt="" loading="lazy" />
        <div class="favorite-main">
          <h3>${name}</h3>
          <div class="favorite-decision ${verdictRecommended ? "recommended" : "not-recommended"}">一覧の相場基準判断：${escapeHtml(verdict)}</div>
          <div class="favorite-position-inputs">
            <label class="favorite-plan"><span>仮定試算のPSAプラン</span><select data-favorite-plan="${escapeHtml(card.id)}"><option value="">共通設定（\u00a5${fmt.format(state.fee)}）</option>${availablePsaPlans().map((p) => `<option value="${escapeHtml(p.id)}" ${state.favoritePlans[card.id] === p.id ? "selected" : ""}>${escapeHtml(p.name)}・\u00a5${fmt.format(psaPlanCosts(p).total)}</option>`).join("")}</select></label>
            <label class="favorite-quantity"><span>購入枚数</span><input type="number" min="1" step="1" value="${quantity}" data-favorite-quantity="${escapeHtml(card.id)}" /></label>
            <label class="favorite-cost"><span>仕入れ単価</span><input type="number" min="0" step="500" value="${Math.round(purchasePrice)}" data-favorite-cost="${escapeHtml(card.id)}" /></label>
            <b>仕入れ総額 ¥${fmt.format(Math.round(purchasePrice * quantity))}</b>
          </div>
          <div class="favorite-prices">
            <div><span>現在 / 返却${trial.lockDays}日中央（参考）</span><strong>¥${fmt.format(card.psa10)} / ${trial.period?.centralPrice == null ? '算出不可' : `¥${fmt.format(Math.round(trial.period.centralPrice))}`}</strong></div>
            <div class="recommended"><span>美品なら</span><strong>${buyLimitText(limits?.clean)}</strong></div>
            <div class="scratch"><span>多少の傷ありなら</span><strong>${buyLimitText(limits?.scratch)}</strong></div>
            <div><span>相場基準PSA10時 利益率</span><strong>${Number.isFinite(card.roi) ? `${Math.round(card.roi)}%` : "未判定"}</strong></div>
          </div>
        </div>
        <details class="favorite-trial" open><summary>入力した買値での仮定試算（判定には反映しない）</summary><p>\u00a5${fmt.format(purchasePrice)}／1枚・${escapeHtml(trial.planName)}・鑑定費等\u00a5${fmt.format(trial.fee || 0)}・返却目安${fmt.format(trial.lockDays || 0)}日</p><div class="favorite-prices"><div><span>現相場・期待損益</span><strong>${memoMoney(trial.rows?.current?.expectedProfit)}</strong></div><div><span>中央予測・期待損益</span><strong>${memoMoney(trial.rows?.central?.expectedProfit)}</strong></div><div><span>供給ストレス・期待損益</span><strong>${memoMoney(trial.rows?.stress?.expectedProfit)}</strong></div><div><span>PSA9以下想定売価での損益</span><strong>${memoMoney(trial.lowerGradeProfit)}</strong></div></div><small>${escapeHtml(trial.warning || trial.reason)} ${escapeHtml(trial.declaredValueWarning || "")} 下位グレード売価：${escapeHtml(trial.lowerGradeSource || "未取得")}</small></details>
        <p class="helper">${state.favoriteCosts[card.id] != null ? "手入力買値" : "相場参考買値"}＋鑑定費が分母。現相場の期待利益率 ${Number.isFinite(trial.rows?.current?.expectedRoi) ? `${trial.rows.current.expectedRoi.toFixed(1)}%` : "算出不可"}／返却期間中央の期待利益率 ${Number.isFinite(trial.rows?.central?.expectedRoi) ? `${trial.rows.central.expectedRoi.toFixed(1)}%` : "期間根拠不足"}。運用上限で買った利益率とは別です。</p>
        ${purchasePsa9RatioHtml(card, purchasePrice, {fee:trial.fee, purchaseKind:state.favoriteCosts[card.id] != null ? "manual" : "market"})}
        ${trial.fixedBreakEvenAnchor ? `<p class="helper">保存した購入条件の固定損益分岐PSA10：¥${fmt.format(Math.round(trial.fixedBreakEvenAnchor.price))}（${escapeHtml(formatJstTimestamp(trial.fixedBreakEvenAnchor.recordedAt))}）。買値・費用・プランを変更しない限り相場下落では書き換えません。保存時点の率・PSA9想定も固定。最新出口での損益は上の試算で別に再評価。</p>` : ''}
        <button class="remove-favorite" type="button" data-remove-favorite="${escapeHtml(card.id)}" title="お気に入りを解除" aria-label="${name}をお気に入りから解除">×</button>
      </article>
    `;
  }).join("");
}

function toggleFavorite(id, { confirmRemoval = false } = {}) {
  const key = String(id);
  if (state.favorites.has(key)) {
    if (confirmRemoval && !window.confirm("このカードをお気に入りから解除しますか？")) return;
    state.favorites.delete(key);
    delete state.favoriteQuantities[key];
    delete state.favoriteCosts[key];
    delete state.favoritePlans[key];
    delete state.favoriteBreakEvenAnchors[key];
  } else {
    state.favorites.add(key);
    state.favoriteQuantities[key] = 1;
  }
  saveFavorites();
  renderFavorites();
  document.querySelectorAll(`[data-toggle-favorite="${CSS.escape(key)}"]`).forEach((button) => {
    const active = state.favorites.has(key);
    button.classList.toggle("active", active);
    button.textContent = active ? "★ お気に入り登録済み" : "☆ お気に入りに追加";
    button.setAttribute("aria-pressed", String(active));
  });
}

function favoritesMemo() {
  const header = "仕入れ候補・入力買値の仮定試算 / 期待黒字は損失保証ではありません";
  const rows = favoriteCards().map((rawCard) => {
    const card = calc(rawCard);
    const limits = card.buyLimits;
    const trial = favoriteTrial(card);
    const quantity = favoriteQuantity(card.id);
    return `${String(card.name || "").replace(/\s+/g, " ")} ×${quantity} / 買値 ¥${fmt.format(favoritePurchasePrice(card))} / 安定上限 ${buyLimitText(limits?.clean)} / ${trial.planName} 鑑定費等¥${fmt.format(trial.fee || 0)} / 現相場EV ${memoMoney(trial.rows?.current?.expectedProfit)} / ストレスEV ${memoMoney(trial.rows?.stress?.expectedProfit)}`;
  });
  return [header, ...rows].join("\n");
}

function csvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Some mobile browsers only allow the legacy copy path.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function currentCapCsvFields(view) {
  return [view.cap ?? '', view.capLabel || 'データ不足で算出不可', view.rawCap ?? '', view.capNote || '', view.reasons.join('／')];
}

// File names carry the Japan calendar day the user saved on, not the UTC day.
function csvJstDate(now = Date.now()) {
  return new Date(now + 9 * 3600000).toISOString().slice(0, 10);
}

async function exportFavoritesCsv() {
  await ensureVerifiedListingReferences(favoriteCards(),true);
  if(state.buybackStoreMode==='selected') await Promise.all(favoriteCards().map(card=>loadBuybackSupportDetail(card.id)));
  await Promise.all(favoriteCards().map(card=>loadRecentPsa9(card.id)));
  const cfg = guideConfig();
  const rows = [["id", "カード名", "型番", "数量", "仕入れ単価", "現在PSA10価格", "91日後中央推計", "予測下落余地%", "将来価格評価", "最終仕入れ上限", "通常上限", "供給ストレス時赤字回避上限", "超低リスク上限", "PSA9赤字回避上限", "現在の資金で買える上限", "傷あり仕入れ上限", "期待値損益分岐PSA10価格", "供給ストレス時期待利益", "美品PSA10想定率%", "傷ありPSA10想定率%", "取得率基準", "基準", "理想仕入れ", "おすすめ仕入れ", "上限仕入れ", "今回の仕入れ判断", "実店舗での仕入れ可否", "期待利益（現在仕入値×中央予測）", "期待利益率（現在仕入値×中央予測）", "年換算資金効率", "資金占有率", "判断理由", "みんトレURL", "カードラッシュURL", "晴れる屋2URL", "遊々亭URL", "トレカキャンプURL"]];
  rows[0][6] = '従来91日モデル中央（参考・選択返却期間とは別）';
  rows[0][9] = '一覧の安定上限（既存モデル・返却期間検証不足）';
  rows[0][27] = '従来91日モデル期待利益（参考・返却時損益ではない）';
  rows[0][28] = '従来91日モデル期待利益率（参考）';
  favoriteCards().forEach((rawCard) => {
    const card = calc(rawCard);
    const guide = favoriteGuide(card);
    const limits = card.buyLimits;
    const decision = card.psaDecision;
    const forecast = card.futurePriceForecast;
    const trial = favoriteTrial(card);
    rows.push([card.id, card.name, card.model || "", favoriteQuantity(card.id), favoritePurchasePrice(card), card.psa10, forecast?.centralPrice || card.psa10, forecast ? forecast.downsidePct.toFixed(1) : "", forecast?.score ?? "", limits?.clean?.maxPrice ?? "", limits?.clean?.economicMaxPrice ?? "", limits?.clean?.stressBreakEvenMaxPrice ?? "", limits?.clean?.ultraLowRiskMaxPrice ?? "", Math.floor(limits?.clean?.resilience?.psa9NonLossMaxPrice || 0), limits?.clean?.capitalMaxPrice ?? "", limits?.scratch?.maxPrice ?? "", Math.round(limits?.clean?.resilience?.expectedBreakEvenPrice || 0), Math.round(limits?.clean?.resilience?.bearishExpectedProfit || 0), limits?.clean?.hitRate?.toFixed(1) ?? "", limits?.scratch?.hitRate?.toFixed(1) ?? "", limits?.rateSource || "", cfg.label, guide.ideal, guide.recommended, guide.upper, card.goConfidence || card.purchaseDecision?.verdict || "未判定", card.purchaseAvailability?.label || "未判定", Math.round(decision?.expectedProfit || 0), Math.round(decision?.expectedRoi || 0), Math.round(decision?.annualEfficiency || 0), Number(decision?.capitalShare || 0).toFixed(1), decision?.reasons.join(" / ") || "", buildTorecaCardUrl(card), card.cardrushUrl || "", card.hareruya2Url || "", card.yuyuteiUrl || "", card.torecacampUrl || ""]);
  });
  favoriteCards().forEach((rawCard, index) => {
    const card = calc(rawCard), trial = favoriteTrial(card);
    rows[index + 1][14] = psa9NonLossDisplay(card.buyLimits?.clean?.resilience);
    const currentCap = state.profitSearchBasis === 'current-target' ? currentGuideBreakEven(card) : currentMarketView(card);
    rows[index + 1].push(state.favoritePlans[card.id] || "", trial.fee ?? "", trial.lockDays ?? "", trial.rows?.current?.expectedProfit ?? "", trial.rows?.central?.expectedProfit ?? "", trial.rows?.stress?.expectedProfit ?? "", trial.lowerGradeProfit ?? "", trial.period?.status || '期間履歴不足', trial.period?.centralPrice ?? '', trial.period?.stressPrice ?? '', trial.period?.normalLimit ?? '', trial.period?.stressLimit ?? '', trial.period?.version || '', JSON.stringify(trial.fixedBreakEvenAnchor || null), ...currentCapCsvFields(currentCap));
  });
  rows[0].push("試算PSAプランID", "試算鑑定費等", "試算返却目安日数", "入力買値×現相場期待利益", "入力買値×中央予測期待利益", "入力買値×供給ストレス期待利益", "入力買値PSA9以下想定損益", "返却期間試算状態（参考・判定未適用）", "選択返却期間中央価格", "選択返却期間ストレス価格", "選択返却期間参考通常上限", "選択返却期間参考ストレス上限", "返却期間モデル版", "購入時固定損益分岐JSON");
  rows[0].push('現相場探索上限（現在の共通設定・推奨買値ではない）', '現相場探索上限の状態', '現相場探索上限の切下げ前値', '現相場探索上限の端数区分', '現相場探索の算出不可理由');
  rows[0].push('現在買える状態A価格','仕入れ余裕率%（利益率とは別）','検索採用買値','検索採用買値基準','検索期待利益','検索PSA10時利益率%','30日買取掲載率%','30日平均掲載店舗数','正常観測日数','取得カバー率%','余裕率の比較上限（一覧と同じ）','余裕率の参考警告','余裕率の比較不可理由');
  rows[0].push('単体資金効率・買値','単体資金効率・買値基準','単体資金効率・売値基準','単体資金効率・売却先','単体期待利益','総投下額','単体期待利益率%','想定資金拘束日数','単体年換算効率%（参考）','単体資金効率・算出不可理由','単体資金効率・計算区分','単体資金効率・参考警告','単体資金効率・検索採用');
  for (const days of [7,30,75,200]) rows[0].push(`${days}日観測平均`,`${days}日乖離率%`,`${days}日観測日数`,`${days}日最終観測`,`${days}日観測状態`);
  rows[0].push('PSA9価格','PSA9価格区分','PSA9取得元','PSA9価格日時（集計確認／個別最終成約／推定基準）','PSA9比較の仕入れ目安','PSA9価格／仕入れ目安%','目安購入時PSA9総投資','目安購入時PSA9利益','PSA9取得時利益率・フリマ売却%','PSA9売却先','PSA9利益算出不可理由','PSA9参考値の検索採用','PSA9目安超チェック','PSA9目安比の下限%','PSA9取得元URL','PSA9確認日時','PSA9最終成約日時','PSA9推定方法','PSA9比較費用（目安＋鑑定費）','PSA9価格／比較費用%','PSA9費用割れ5%以内条件','PSA9時利益率下限%');
  rows[0].push('利益確保の仕入れ目安・現相場基準','目安の切下げ前値','目安の最低期待利益','目安の最低期待利益率%','目安の状態','目安の売却先','素体参考相場70%（上限ではない）');
  rows[0].push('資金効率採用平均・暦日期間','資金効率採用平均価格','資金効率平均・観測日数','資金効率平均・欠測日数','資金効率平均・最終観測日','平均資金効率・非10価格基準','資金効率平均・根拠未確認日数');
  rows[0].push('中央値買値・参考年換算効率%','実店舗買値・年換算効率%','中央値採用元数','中央値独立店舗数','中央値内訳未確認元数','中央値価格下端','中央値価格上端','中央値個別根拠JSON','中央値比較不可理由');
  rows[0].push('最高買取倍率（減額前・選択受付）','最高提示店舗','最高提示受付','最高提示確認日時','同店・他カードの通常倍率（中央値）','通常倍率の比較枚数','最高買取倍率・下限条件','最高提示の価格日','倍率分母の相場確認日時','倍率比較の確認時差（時間）','全体平均買取倍率（同一店の有効な最高提示1件）','全体平均の採用店舗数','倍率の対象独立店舗数','倍率比較可能店舗数','相場以上の比較可能店舗数','掲載確認店舗数（倍率採用と別）','75日平均買取倍率（日次店舗間平均の観測日平均）','75日倍率の観測日数','75日倍率の期間日数','75日倍率の独立店舗数','75日倍率の最終観測日','75日倍率の参考区分','75日倍率の集計定義','直近比較成立時の参考最高倍率（現在検索不採用）','直近比較成立時の参考平均倍率','参考倍率の比較日','参考倍率の独立店舗数','参考最高の店舗','現在倍率の不足原因','全体平均倍率の下限条件','7日平均倍率の下限条件','30日平均倍率の下限条件','75日平均倍率の下限条件','倍率観測日数の下限条件','倍率の参考値採用','7日平均倍率（日次店舗間平均）','7日倍率の観測日数','7日倍率の最終確認日時','30日平均倍率（日次店舗間平均）','30日倍率の観測日数','30日倍率の最終確認日時','追加倍率検索の除外理由','75日倍率集計状態','75日倍率元集計日','75日倍率最終集計日時','前回75日参考倍率（現在検索不採用）');
  rows[0].push('計算買値（検索・一覧共通）','計算買値の採用元','計算採用10率%','計算採用10率の出典','参考ガイド率%','参考ガイド出典','主計算買値モード','採用店舗','買値確認日時','中央値購入割合%（10率とは別）','仮定買値','仮定期待利益','仮定利益率%','仮定年換算%','仮定売値シナリオ','仮定売却先','旧買値比較の表示モード');
  for(const d of [30,7])rows[0].push(`${d}日PSA9実成約平均（計算不採用）`,`${d}日PSA9採用成約件数`,`${d}日PSA9最終成約日時`,`${d}日PSA9対象期間`,`${d}日PSA9出典URL`,`${d}日PSA9平均の区分`);
  for(const label of ['みんトレ掲載PSA10','みんトレ掲載美品'])rows[0].push(label+'現在出品数（下限）',label+'現在件数が上限なし',label+'掲載値確認日時',label+'元更新日時（未提供は空欄）',label+'現在値の不足理由',label+'30日平均出品数（下限）',label+'平均件数が上限なし',label+'平均の実観測日数',label+'観測開始日',label+'最終観測日');
  for(const days of [200,75])for(const label of ['みんトレ掲載PSA10','みんトレ掲載美品'])rows[0].push(label+days+'日平均出品数（下限）',label+days+'日平均が上限なし',label+days+'日平均の実観測日数',label+days+'日観測開始日',label+days+'日最終観測日');
  rows[0].push(...verifiedListingFields.map(key=>'出品数条件・'+key),'出品数読込状態');
  rows[0].push('参考PSA10現相場売却・中央値買値','参考PSA10現相場売価','参考PSA10現相場フリマ手取り','参考PSA10現相場売却利益','参考PSA10現相場売却利益率%','参考PSA10現相場売却ROI分母','PSA10現相場確認日時','参考PSA10現相場売却不可理由','主計算採用出口','主計算売価シナリオ','主計算採用PSA10売価','主計算採用PSA10手取り','主計算採用出口PSA10売却利益','主計算採用出口PSA10売却利益率%','主計算期待利益・監査','主計算期待利益率%・監査','主計算ROI分母・監査','主計算年換算効率%・監査','計算採用10率（0〜1）・監査','計算採用10率出典・監査','非10仮定売価・監査','非10フリマ手取り・監査','鑑定費・監査','設定済み諸費用・監査','採用出口交通費・監査');
  rows[0].push('参考PSA10フリマ販売手数料率%','参考PSA10フリマ販売手数料額');
  favoriteCards().forEach((rawCard,index)=>{
    const card = calc(rawCard), p = purchaseExploration(card), v = searchProfitView(card), c = postingCoverage(card);
    rows[index+1].push(p.price ?? '',p.headroom ?? '',v.purchasePrice ?? '',v.label,v.economics?.expectedProfit ?? '',v.psa10Roi ?? '',c.rate30 ?? '',c.averageShops30 ?? '',c.observedDays,c.retrievalCoverage ?? '',p.cap ?? '',p.warnings.join('／'),p.headroom == null ? p.reason : '');
    const e = cardEfficiency(card);
    rows[index+1].push(...cardEfficiencyCsvFields(card,e));
    for (const days of [7,30,75,200]) {
      const o = explorationMetrics.observation(state.psa10PeriodSummary,card.id,card.psa10,days,Date.now());
      rows[index+1].push(o.mean ?? '',o.delta ?? '',o.count ?? '',o.latest || '',o.mean == null ? '未取得' : `${o.reference ? '参考・観測不足' : '観測充足'}${o.stale ? '／古い観測' : ''}`);
    }
    rows[index+1].push(...psa9GuideCsvFields(card));
    const g=currentProfitGuide(card);
    rows[index+1].push(g.cap ?? '',g.rawCap ?? '',g.minProfit ?? '',g.minRoi ?? '',g.capState,g.exitLabel,g.practicalPrice ?? '');
    const o=e.observation;
    rows[index+1].push(o?.days ?? '',o?.mean ?? '',o?.count ?? '',o ? o.days-(o.count ?? 0) : '',o?.latest || '',o ? '現在の国内PSA9・非10仮置き／PSA8以下未評価' : '',o?.unverifiedDays ?? '');
    const median=cardEfficiency(card,Date.now(),state.purchaseMode,state.efficiencyScenario,'median'), evidence=median.medianEvidence;
    rows[index+1].push(median.annual ?? '',cardEfficiency(card,Date.now(),state.purchaseMode,state.efficiencyScenario,'store').annual ?? '',evidence.count,evidence.independent,evidence.unknown,evidence.min ?? '',evidence.max ?? '',JSON.stringify(evidence.rows),median.reason || '');
    rows[index+1].push(...buybackSupportCsvFields(card),...calculationBasisCsvFields(card,v),...recentPsa9CsvFields(card.id),...verifiedListingCsvFields(card),...profitOutcomeCsvFields(card));
  });
  const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `pokeka-buy-list-${csvJstDate()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function exportSearchCsv() {
  const urlWithConditions = buildShareUrl();
  urlWithConditions.searchParams.set("dropGuard", state.dropGuard);
  const rows = [["項目", "値"], ["検索URL", urlWithConditions.toString()]];
  const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `pokeka-search-conditions-${csvJstDate()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

async function importSearchCsv(file) {
  const lines = (await file.text()).replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  const rows = lines.map(parseCsvLine);
  const row = rows.slice(1).find((cells) => String(cells[0] || "").trim() === "検索URL");
  const savedUrl = String(row?.[1] || "").trim();
  if (!savedUrl) throw new Error("検索URLが見つかりません。サイトから保存した条件CSVを選んでください。");
  const target = new URL(savedUrl, window.location.href);
  if (target.origin !== window.location.origin) throw new Error("別のサイトの条件CSVは読み込めません。");
  window.location.assign(target.toString());
}

function parseCsvLine(line) {
  const cells = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"' && quoted && line[i + 1] === '"') { value += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { cells.push(value); value = ""; }
    else value += char;
  }
  cells.push(value);
  return cells;
}

function buildTorecaCardUrl(card) {
  if (card.officialSource && String(card.sourceId || '').startsWith('official-')) return card.officialSource;
  return `https://toreca-souba.com/cards/${card.sourceId || card.id}`;
}

function cardSourceLabel(card) {
  return card.officialSource && String(card.sourceId || "").startsWith("official-") ? "公式収録情報" : "トレカ相場";
}

function buildSnkrUrl(card) {
  const query = String(card.name || card.psaQuery || "")
    .split("[")[0]
    .trim();
  if (!query) return "https://snkrdunk.com/search/";
  return `https://snkrdunk.com/search?brandId=pokemon&categoryId=25&isUnderRetail=false&keywords=${encodeURIComponent(query)}`;
}

function buildSnkrSearchUrl(card) {
  const query = String(card.name || card.psaQuery || "")
    .split("[")[0]
    .replace(/\(.+?\)/g, "")
    .trim();
  if (!query) return "https://snkrdunk.com/search/";
  return `https://snkrdunk.com/search?brandId=pokemon&categoryId=25&isUnderRetail=false&keywords=${encodeURIComponent(query)}`;
}

function extractSnkrProductUrl(html) {
  const candidates = [];
  const regexes = [
    /(?:www\.)?snkrdunk\.com\/(?:apparels|trading-cards|products)\/\d+(?:\/used\/\d+)?/gi,
    /https?:\/\/(?:www\.)?snkrdunk\.com\/(?:apparels|trading-cards|products)\/\d+(?:\/used\/\d+)?/gi,
    /href=["']([^"']*\/(?:apparels|trading-cards|products)\/\d+(?:\/used\/\d+)?)["']/gi,
  ];
  for (const regex of regexes) {
    for (const match of String(html || "").matchAll(regex)) {
      const raw = match[1] || match[0] || "";
      if (!raw) continue;
      const normalized = raw.startsWith("http")
        ? raw
        : raw.startsWith("snkrdunk.com/")
          ? `https://${raw}`
          : `https://snkrdunk.com${raw.startsWith("/") ? raw : `/${raw}`}`;
      candidates.push(normalized.replace(/\/used\/\d+.*$/i, ""));
    }
  }
  return [...new Set(candidates)].find(Boolean) || "";
}

async function resolveSnkrUrl(card) {
  const key = String(card.id || "").trim();
  if (!key) return buildSnkrUrl(card);
  if (state.snkrUrlCache[key]) return state.snkrUrlCache[key];
  if (/snkrdunk\.com\/(apparels|trading-cards|products)\/\d+/i.test(card.snkUrl || "")) {
    state.snkrUrlCache[key] = card.snkUrl;
    return card.snkUrl;
  }
  const pageUrl = buildTorecaCardUrl(card);
  const searchUrl = buildSnkrSearchUrl(card);
  try {
    const pageRes = await fetch(pageUrl, { cache: "no-store" });
    if (pageRes.ok) {
      const pageHtml = await pageRes.text();
      const directUrl = extractSnkrProductUrl(pageHtml);
      if (directUrl) {
        state.snkrUrlCache[key] = directUrl;
        return directUrl;
      }
    }
    const res = await fetch(searchUrl, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    state.snkrUrlCache[key] = extractSnkrProductUrl(html) || searchUrl;
  } catch {
    state.snkrUrlCache[key] = searchUrl;
  }
  return state.snkrUrlCache[key];
}

function hydrateSnkrLink(card, url) {
  const article = document.querySelector(`[data-card-id="${card.id}"]`);
  if (!article) return;
  const link = article.querySelector("[data-snk-link]");
  if (!link) return;
  link.href = url;
  const label = link.querySelector("strong");
  if (label) {
    label.textContent = /snkrdunk\.com\/(apparels|trading-cards|products)\/\d+/i.test(url)
      ? "スニダン"
      : "スニダン検索";
  }
}

function ensureSnkrObserver() {
  if (state.snkrObserver) return state.snkrObserver;
  state.snkrObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const id = entry.target?.dataset?.cardId || "";
        const card = state.cardById[id];
        if (!card) continue;
        entry.target && state.snkrObserver.unobserve(entry.target);
        resolveSnkrUrl(card).then((url) => hydrateSnkrLink(card, url));
      }
    },
    { rootMargin: "250px 0px" }
  );
  return state.snkrObserver;
}

function normalizeGuideMode(mode) {
  return String(mode)==='70'?'80':guideModes[String(mode)]?String(mode):null;
}
function guideConfig() {
  return guideModes[normalizeGuideMode(state.guideMode)] || guideModes["80"];
}

function setGuideMode(mode) {
  const selected=normalizeGuideMode(mode);
  if (!selected) return;
  state.guideMode = selected;
  publishedSheetOn = false;
  render();
  updateUrl();
  saveQuickFilters();
}

function syncGuideButtons() {
  els.guideButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.guideMode === state.guideMode);
  });
}

function renderGuide() {
  const cfg = guideConfig();
  syncGuideButtons();
  const fee = Number(state.fee || 0);
  const hitRateLabel = `${Math.round(cfg.hitRate * 100)}%`;
  if (els.guideHitRateStat) els.guideHitRateStat.textContent = hitRateLabel;
  if (els.guidePsa9RateStat) els.guidePsa9RateStat.textContent = "75%";
  if (els.guideFeeStat) els.guideFeeStat.textContent = `¥${fmt.format(fee)}`;
  if (!els.guidePanels) return;

  const panels = guideRanges.map((range) => {
    const rows = [];
    for (let price = range.start; price <= range.end; price += 1000) {
      const cells = guideLines
        .map((line) => {
          const value = calcGuideBuyPrice(price, cfg.hitRate, fee, line.roi);
          const display = value == null ? "—" : `¥${fmt.format(value)}`;
          return `<td class="guide-cell ${line.className}">${display}</td>`;
        })
        .join("");
      rows.push(`<tr><th scope="row">¥${fmt.format(price)}</th>${cells}</tr>`);
    }
    return `
      <section class="guide-block card">
        <div class="guide-block-head">
          <h3>${range.label}</h3>
          <p>${cfg.label} / 鑑定費 ¥${fmt.format(fee)} / PSA9換金率 75% / 売却手数料 ${Number(state.saleFeeRate).toFixed(1)}%</p>
        </div>
        <div class="guide-table-wrap">
          <table class="guide-table">
            <thead>
              <tr>
                <th class="guide-sticky">PSA10売値</th>
                ${guideLines
                  .map((line) => `<th class="guide-head-${line.className}">${line.label}<span>${line.caption}</span></th>`)
                  .join("")}
              </tr>
            </thead>
            <tbody>${rows.join("")}</tbody>
          </table>
        </div>
      </section>
    `;
  });
  els.guidePanels.innerHTML = panels.join("");
}

function attachBundlePopulations(population) {
  const parts = [
    ["x-516413", "左上"],
    ["x-516414", "右上"],
    ["x-516415", "左下"],
    ["x-516416", "右下"],
  ]
    .map(([id, label]) => ({ id, label, ...(population[id] || {}) }))
    .filter((part) => Number.isFinite(part.rate));
  if (parts.length !== 4) return;
  const allTenRate = parts.reduce((probability, part) => probability * (part.rate / 100), 1) * 100;
  population["x-141447"] = {
    n: "Pikachu V-Union 4 Card Set",
    rate: allTenRate,
    u: parts[0].u,
    m: "four-card-independent-estimate",
    bundle: true,
    parts,
    f: parts.map((part) => part.f || "").sort().at(0) || "",
    w7: null,
    w30: null,
    w90: null,
  };
}

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, value));
}

function legacyFuturePrices(card, stock, { currentPrice, rawPrice, rawTrend30, buybackRatio,
  supplyAbsorbed, psa10Rate, supplyPressure, releaseMaturity, downtrendRegime }) {
  // The raw-card anchor follows the A-condition market instead of treating 1.5x as a fixed floor.
  const projectedRawChange = rawTrend30 == null ? 0 : clamp(rawTrend30, -35, 25) * 0.35;
  const projectedRawPrice = rawPrice * (1 + projectedRawChange / 100);
  let convergenceMultiple = 1.5;
  if (rawTrend30 != null) {
    if (rawTrend30 <= -20) convergenceMultiple -= 0.16;
    else if (rawTrend30 <= -8) convergenceMultiple -= 0.09;
    else if (rawTrend30 >= 15) convergenceMultiple += 0.12;
    else if (rawTrend30 >= 5) convergenceMultiple += 0.06;
  }
  if (card.psaTx30d < 2) convergenceMultiple -= 0.08;
  else if (supplyAbsorbed && card.psaTx30d >= 20) convergenceMultiple += 0.1;
  else if (supplyAbsorbed && card.psaTx30d >= 5) convergenceMultiple += 0.05;
  if (card.buybackShops === 0) convergenceMultiple -= 0.05;
  else if (supplyAbsorbed && buybackRatio >= 0.8) convergenceMultiple += 0.1;
  else if (supplyAbsorbed && buybackRatio >= 0.65) convergenceMultiple += 0.05;
  if (supplyAbsorbed && card.buybackShops >= 2) convergenceMultiple += 0.04;
  if (psa10Rate != null) {
    if (psa10Rate < 35) convergenceMultiple += 0.18;
    else if (psa10Rate < 55) convergenceMultiple += 0.1;
    else if (psa10Rate > 90) convergenceMultiple -= 0.05;
  }
  if (stock?.demand === "買う人が多い") convergenceMultiple -= 0.08;
  else if (stock?.demand === "少ない") convergenceMultiple += 0.04;
  const maturityWeight = supplyPressure === "高い" ? 0.15 : supplyPressure === "普通" ? 0.55 : supplyPressure === "低い" ? 1 : 0.75;
  if (supplyPressure === "高い") convergenceMultiple -= 0.14;
  else if (supplyPressure === "普通") convergenceMultiple -= 0.05;
  else if (supplyPressure === "低い") convergenceMultiple += 0.07;
  const maturityMultipleBoost = releaseMaturity.ageYears >= 5 ? 0.25 : releaseMaturity.ageYears >= 3 ? 0.18 : releaseMaturity.ageYears >= 1 ? 0.06 : 0;
  convergenceMultiple += maturityMultipleBoost * maturityWeight;
  if (releaseMaturity.legacyPromo) convergenceMultiple += 0.04 * maturityWeight;
  convergenceMultiple = clamp(convergenceMultiple, 1.22, 2.05);

  let predictedPrice = projectedRawPrice * convergenceMultiple;
  let scarcityRetention = psa10Rate == null ? 0 : psa10Rate < 35 ? 0.28 : psa10Rate < 55 ? 0.18 : psa10Rate < 70 ? 0.08 : 0;
  if (supplyPressure === "低い") scarcityRetention += 0.12;
  else if (supplyPressure === "高い") scarcityRetention -= 0.08;
  const maturityRetention = releaseMaturity.ageYears >= 5 ? 0.65 : releaseMaturity.ageYears >= 3 ? 0.48 : releaseMaturity.ageYears >= 1 ? 0.16 : 0;
  scarcityRetention += maturityRetention * maturityWeight;
  if (releaseMaturity.legacyPromo) scarcityRetention += 0.06 * maturityWeight;
  if (releaseMaturity.ageYears >= 3 && card.psaTx30d >= 20 && supplyPressure !== "高い") scarcityRetention += 0.06;
  scarcityRetention = clamp(scarcityRetention, 0, 0.72);
  predictedPrice = predictedPrice * (1 - scarcityRetention) + currentPrice * scarcityRetention;
  if (card.buybackPrice > 0) {
    const buybackBlend = predictedPrice * 0.82 + card.buybackPrice * 0.18;
    predictedPrice = supplyAbsorbed ? buybackBlend : Math.min(predictedPrice, buybackBlend);
  }
  if (card.saleTx30d < 5) predictedPrice = predictedPrice * 0.4 + currentPrice * 0.6;
  else if (card.saleTx30d < 15) predictedPrice = predictedPrice * 0.7 + currentPrice * 0.3;
  predictedPrice = roundToStep(clamp(predictedPrice, rawPrice, currentPrice * 1.15), 1000);
  const lifecyclePenaltyPct = Number(card.supplyLifecycle?.forecastPenaltyPct || 0);
  if (lifecyclePenaltyPct > 0) predictedPrice = roundToStep(predictedPrice * (1 - lifecyclePenaltyPct / 100), 1000);
  if (Number.isFinite(downtrendRegime.maxCentralPrice)) {
    predictedPrice = roundToStep(Math.min(predictedPrice, downtrendRegime.maxCentralPrice), 1000);
  }
  return { centralPrice: predictedPrice, convergenceMultiple, projectedRawPrice: roundToStep(projectedRawPrice, 100) };
}

function floorCalibrationForPlan(ratio) {
  if (!floorLearningModel || state.floorCalibration?.version !== floorLearningModel.VERSION) return null;
  const days = Math.round(Number(state.lockDays) + Number(state.efficiencySaleDays ?? 0));
  return floorLearningModel.resolve(state.floorCalibration, days, ratio);
}

function floorDescription(forecast) {
  const floor = forecast?.floorLearning;
  if (!floor?.average) return "平均なし";
  const { price, observations } = floor.average;
  const averageLabel = observations >= floorLearningModel.AVERAGE_DAYS ? "200日平均" : `${observations}観測日平均（直近200日内）`;
  const pct = value => `${Number((100 * value).toFixed(1))}%`;
  const stateLabel = [floor.periodShortage ? "仮・期間不足" : floor.provisional ? "仮" : "", `${fmt.format(floor.pairs)}組`].filter(Boolean).join("・");
  const basis = floor.floorBasis === "current" ? `今の値段から（下げ幅 ${pct(floor.k_now)}・${floor.nowProvisional ? "仮・" : ""}${fmt.format(floor.nowPairs)}組）`
    : floor.floorBasis === "central" ? "今の値段から（中央の上限）" : "長い平均から";
  return `${averageLabel} ¥${fmt.format(Math.round(price))} から学習した下げ幅 ${pct(floor.k_f)}（${stateLabel}）／底は${basis}${floor.temperatureLearning ? "／温度別は学習中" : ""}`;
}

function forecastPeriodMismatch(forecast) {
  const floor = forecast?.floorLearning;
  return floor ? floor.periodShortage || forecast.horizonDays !== floor.requestedDays
    : Number(state.lockDays) !== FORECAST_HORIZON_DAYS;
}

function forecastPeriodWarning(forecast) {
  const floor = forecast?.floorLearning;
  if (!floor) return `期間不一致・返却時試算不可（予測${FORECAST_HORIZON_DAYS}日／返却${state.lockDays}日）。上限は91日モデルの参考値`;
  const requested = floor?.requestedDays ?? state.lockDays;
  const used = forecast?.horizonDays ?? FORECAST_HORIZON_DAYS;
  const reason = floor?.periodShortage ? "仮・期間不足" : floor && !floor.average ? "平均なし" : "参考";
  return `期間不一致（返却・売却まで${requested}日／${used}日予測・${reason}）。購入GOは保留`;
}

function forecastDownsideScore(pct) {
  return pct <= 5 ? 100 : pct <= 10 ? 88 : pct <= 20 ? 68 : pct <= 30 ? 43 : pct <= 40 ? 23 : 8;
}

function buildFuturePriceForecast(card, official, stock) {
  const currentPrice = Number(card.psa10);
  const rawPrice = Number(card.price);
  if (!(currentPrice > 0) || !(rawPrice > 0)) return null;

  const rawTrend30 = card.chg30 == null || card.chg30 === "" || !Number.isFinite(Number(card.chg30)) ? null : Number(card.chg30);
  const rawTrend7 = card.chg7 == null || card.chg7 === "" || !Number.isFinite(Number(card.chg7)) ? null : Number(card.chg7);
  const gapRatio = currentPrice / rawPrice;
  const calibration = floorCalibrationForPlan(currentPrice / (card.torecaPrice > 0 ? card.torecaPrice : rawPrice));
  const average = calibration && floorLearningModel.observationAverage(state.floorCalibration, card.id);
  const learned = average && floorLearningModel.predict(currentPrice, average.price, calibration);
  const rawActivityScore = clamp(Number(card.saleTx30d || 0) / 40 * 100);
  const psaActivityScore = clamp(Number(card.psaTx30d || 0) / 20 * 100);
  const turnoverScore = Math.round(rawActivityScore * 0.45 + psaActivityScore * 0.55);
  const buybackRatio = card.buybackPrice > 0 ? card.buybackPrice / currentPrice : 0;
  const buybackPriceScore = buybackRatio >= 0.85 ? 100 : buybackRatio >= 0.75 ? 85 : buybackRatio >= 0.6 ? 65 : buybackRatio > 0 ? 35 : 15;
  const shopCoverageScore = clamp(Number(card.buybackShops || 0) / 3 * 100);
  const convertibilityScore = Math.round(buybackPriceScore * 0.65 + shopCoverageScore * 0.35);

  const officialFresh = sourceAgeDays(official?.f) <= 2;
  const gemrateEntry = state.gemrateSupply?.[card.id];
  const gemrate = !officialFresh && gemrateEntry?.expiresAt > Date.now() ? gemrateEntry : null;
  const growthEntry = officialFresh
    ? [[30, official?.w30], [7, official?.w7], [90, official?.w90]].find(([, value]) => value)
    : gemrate?.w30 ? [30, gemrate.w30] : gemrate?.w7 ? [7, gemrate.w7] : null;
  const growthWindow = growthEntry?.[1] || null;
  const growthDays = Math.max(1, Number(growthWindow?.days || growthEntry?.[0] || 0));
  const growthIncrease = gemrate ? growthWindow?.observedD10 : growthWindow?.d10;
  const supplySource = gemrate
    ? `GemRate ${growthEntry[0]}日（${growthDays}日間の実測）で PSA10 +${fmt.format(growthIncrease)}枚`
    : growthWindow ? `PSA公式 ${growthEntry[0]}日` : null;
  const growthPopulation = Number(gemrate ? gemrate.psa10 : official?.ten);
  const monthlyPsa10Increase = growthWindow ? Math.max(0, Number(growthIncrease || 0)) / growthDays * 30 : null;
  const monthlyGrowthRate = Number.isFinite(monthlyPsa10Increase) && growthPopulation > 0
    ? monthlyPsa10Increase / growthPopulation * 100
    : null;
  const supplyDemandRatio = Number.isFinite(monthlyPsa10Increase)
    ? monthlyPsa10Increase / Math.max(1, Number(card.psaTx30d || 0))
    : null;
  const supplyAbsorbed = Number.isFinite(supplyDemandRatio) && supplyDemandRatio < 1
    && !card.marketStability?.supportBroken && !String(card.marketStability?.direction || "").includes("下降");
  const psa10Rate = Number.isFinite(official?.rate) ? Number(official.rate) : null;
  const supplyPressure = !Number.isFinite(monthlyPsa10Increase)
    ? "未判定"
    : monthlyGrowthRate >= 8 || (monthlyPsa10Increase >= 100 && supplyDemandRatio >= 2)
      ? "高い"
      : monthlyGrowthRate >= 3 || supplyDemandRatio >= 1
        ? "普通"
        : "低い";
  const releaseMaturity = releaseMaturityFromOfficial(official, card);
  const downtrendRegime = marketModel.evaluateDowntrendRegime({
    currentPrice,
    rawTrend7,
    rawTrend30,
    direction: card.marketStability?.direction,
    supportBroken: card.marketStability?.supportBroken,
    supportConfirmed: card.marketStability?.supportConfirmed,
    newLow14: card.marketStability?.newLow14 ?? card.marketStability?.stats14?.newLowCount,
    newLow30: card.marketStability?.newLow30 ?? card.marketStability?.stats30?.newLowCount,
    psaIncrease7: card.marketStability?.psaIncrease7 ?? official?.w7?.d10,
    psaTx7: card.psaTx7d,
    psaTx30: card.psaTx30d,
    pressureRatio: supplyDemandRatio,
    storeDemandLabel: card.buybackAnalysis?.label,
  });
  const legacyInputs = { currentPrice, rawPrice, rawTrend30, buybackRatio, supplyAbsorbed,
    psa10Rate, supplyPressure, releaseMaturity, downtrendRegime };
  const prices = learned || legacyFuturePrices(card, stock, legacyInputs);
  const predictedPrice = prices.centralPrice;
  const signedChangePct = (predictedPrice - currentPrice) / currentPrice * 100;
  const downsidePct = Math.max(0, -signedChangePct);
  const downsideScore = forecastDownsideScore(downsidePct);
  const rawStabilityScore = rawTrend30 == null ? 45 : rawTrend30 < -20 ? 12 : rawTrend30 < -8 ? 38 : rawTrend30 > 30 ? 38 : rawTrend30 >= -5 && rawTrend30 <= 10 ? 92 : 65;
  const scarcityScore = psa10Rate == null ? 45 : psa10Rate < 35 ? 95 : psa10Rate < 55 ? 80 : psa10Rate < 75 ? 62 : psa10Rate < 90 ? 45 : 25;
  const supplySafetyScore = supplyPressure === "低い" ? 92 : supplyPressure === "普通" ? 58 : supplyPressure === "高い" ? 18 : releaseMaturity.ageYears >= 3 ? 65 : 45;
  const scoreWithDownside = downside => Math.round(downside * 0.3 + rawStabilityScore * 0.15 + turnoverScore * 0.15 + convertibilityScore * 0.15 + scarcityScore * 0.1 + supplySafetyScore * 0.1 + releaseMaturity.score * 0.05);
  const score = scoreWithDownside(downsideScore);

  const evidenceCount = Number(card.saleTx30d >= 10) + Number(card.psaTx30d >= 5) + Number(card.buybackShops > 0) + Number(officialFresh && Number.isFinite(official?.rate)) + Number(Boolean(growthWindow)) + Number(Boolean(card.cardrushUrl || card.hareruya2Url || card.yuyuteiUrl || card.torecacampUrl));
  const dataCompleteness = evidenceCount >= 5 ? "高" : evidenceCount >= 3 ? "中" : "低";
  const uncertaintyPct = dataCompleteness === "高" ? 0.1 : dataCompleteness === "中" ? 0.18 : 0.28;
  // In an active breakdown, the raw-card market is not a valid downside floor.
  // A bearish scenario must never sit above the central scenario.
  const bearishFloor = downtrendRegime.active ? 0 : Math.min(rawPrice, predictedPrice);
  const bearishPrice = learned?.bearishPrice ?? roundToStep(Math.min(predictedPrice, Math.max(bearishFloor, predictedPrice * (1 - uncertaintyPct))), 1000);
  const bullishPrice = learned ? currentPrice : roundToStep(Math.min(currentPrice * 1.2, predictedPrice * (1 + uncertaintyPct * 0.75)), 1000);
  const phase = downtrendRegime.phaseOverride
    || (downsidePct >= 30 ? "下落余地大" : downsidePct >= 18 ? "調整警戒" : downsidePct <= 7 && gapRatio <= 1.7 && downtrendRegime.bottomCandidateAllowed ? "底値圏候補" : downsidePct <= 10 ? "横ばい・安定候補" : "小幅調整候補");
  const reasons = [];
  if (gapRatio >= 2) reasons.push(`PSA10が平均美品の${gapRatio.toFixed(2)}倍`);
  else if (gapRatio >= 1.35 && gapRatio <= 1.7) reasons.push(`平均美品との倍率が収束圏（${gapRatio.toFixed(2)}倍）`);
  if (releaseMaturity.ageYears >= 3 && supplyPressure === "高い") reasons.push(`${releaseMaturity.year}年セットだがPSA10供給増を優先`);
  else if (releaseMaturity.legacyPromo) reasons.push(`${releaseMaturity.year}年の旧プロモ・供給成熟で価格差リスクを軽減`);
  else if (releaseMaturity.ageYears >= 3) reasons.push(`${releaseMaturity.year}年セット・供給成熟で価格差リスクを軽減`);
  else if (releaseMaturity.ageYears >= 1) reasons.push(`${releaseMaturity.year}年セット・発売後約${releaseMaturity.ageYears}年`);
  if (rawTrend30 != null && rawTrend30 <= -8) reasons.push(`状態Aが30日で${rawTrend30.toFixed(1)}%下落`);
  else if (rawTrend30 != null && rawTrend30 >= 5) reasons.push(`状態Aが30日で${rawTrend30.toFixed(1)}%上昇`);
  if (card.psaTx30d >= 20) reasons.push("PSA10の売買が活発");
  else if (card.psaTx30d < 5) reasons.push("PSA10の売買が少ない");
  if (buybackRatio >= 0.75 && card.buybackShops > 0) reasons.push(supplyAbsorbed ? "店舗買取があり、供給吸収も確認" : "店舗買取需要は強いが、価格上昇根拠には未採用");
  if (psa10Rate != null && psa10Rate < 55) reasons.push(`PSA10取得率${psa10Rate.toFixed(1)}%で10の供給が限定的`);
  const supplyReason = supplySource
    ? `${supplySource}／PSA10は30日換算+${fmt.format(Math.round(monthlyPsa10Increase))}枚・供給圧力${supplyPressure}`
    : null;
  if (downtrendRegime.active) reasons.unshift(...downtrendRegime.reasons);
  if (calibration) reasons.unshift(average ? "PSA10観測平均と学習した下げ幅" : "平均なし");

  const forecast = {
    predictedPrice,
    downsidePct,
    signedChangePct,
    gapRatio,
    convergenceMultiple: prices.convergenceMultiple ?? null,
    projectedRawPrice: prices.projectedRawPrice ?? null,
    score,
    downsideScore,
    turnoverScore,
    convertibilityScore,
    rawStabilityScore,
    scarcityScore,
    supplySafetyScore,
    psa10Rate,
    monthlyPsa10Increase,
    monthlyGrowthRate,
    supplyDemandRatio,
    supplyPressure,
    supplySource,
    supplyEvidence: growthWindow ? {
      source: gemrate ? "GemRate" : "PSA公式",
      days: growthEntry[0],
      increase: Number(growthIncrease || 0),
      trades30: Number(card.psaTx30d || 0),
    } : null,
    releaseYear: releaseMaturity.year,
    releaseAgeYears: releaseMaturity.ageYears,
    maturityKey: releaseMaturity.key,
    maturityLabel: releaseMaturity.label,
    maturityScore: releaseMaturity.score,
    legacyPromo: releaseMaturity.legacyPromo,
    growthDays: growthWindow ? growthDays : null,
    growthPartial: Boolean(growthWindow?.partial),
    horizonDays: learned ? calibration.horizonDays : FORECAST_HORIZON_DAYS,
    ...(calibration && { floorLearning: { ...calibration, average, floorBasis: learned?.floorBasis } }),
    bearishPrice,
    centralPrice: predictedPrice,
    bullishPrice,
    dataCompleteness,
    confidence: dataCompleteness,
    phase,
    demandSupplyClass: downtrendRegime.demandSupplyClass,
    downtrendActive: downtrendRegime.active,
    bottomRecovered: downtrendRegime.bottomRecovered,
    bottomRecoveryConditions: downtrendRegime.recoveryConditions,
    supplyPressureRatio7: downtrendRegime.pressureRatio,
    reasons: supplyReason ? [...reasons.slice(0, 3), supplyReason] : reasons.slice(0, 4),
    rawTrend30,
    rawTrend7,
  };
  if (learned) {
    // Keep the current-price search's original quality gate independent of the forecast used by the three lines.
    forecast.currentMarketQualityScore = () => {
      const legacyCentral = legacyFuturePrices(card, stock, legacyInputs).centralPrice;
      const downsidePct = Math.max(0, -(legacyCentral - currentPrice) / currentPrice * 100);
      const downsideScore = forecastDownsideScore(downsidePct);
      const legacyScore = { ...forecast, downsidePct, downsideScore, score: scoreWithDownside(downsideScore) };
      return buildOverallAssessment({ ...card, futurePriceForecast: legacyScore }, official, stock).score;
    };
  }
  return forecast;
}

function buildSupplyLifecycle(card, official, shopDrop30, marketStability) {
  const catalog = state.catalogCompletion?.cards?.[card.id] || {};
  const releaseDate = catalog.rd || null;
  const releaseYear = Number(catalog.ry || String(releaseDate || "").slice(0, 4)) || null;
  const explicitMark = String(card.regulationMark || "").trim().toUpperCase() || null;
  const estimatedMark = explicitMark || (releaseYear === 2026 ? "J" : releaseYear === 2025 ? "I" : releaseYear === 2024 ? "H" : null);
  const activeMarks = state.regulationPolicy?.activeStandardMarks || [];
  const standardLegal = explicitMark ? activeMarks.includes(explicitMark) : null;
  const shopInventoryIncreasing = Number.isFinite(shopDrop30) && shopDrop30 < 0;
  const psaIncrease = sourceAgeDays(official?.f) <= 2 ? Number(official?.w30?.d10) : NaN;
  const supplyOutrunsDemand = Number.isFinite(psaIncrease) && psaIncrease > Math.max(1, Number(card.p10tv30 || 0));
  const priceFalling = String(marketStability?.direction || "").includes("下降") || Number(card.chg30) <= -8;
  const supportBroken = marketStability?.supportBroken === true;
  const restockCount = Number.isFinite(card.restockCount) ? Number(card.restockCount) : null;
  const officialReprint = card.officialReprint?.confirmed === true ? card.officialReprint : null;
  const onSale = typeof card.onSale === "boolean" ? card.onSale : null;
  const confirmedSupplySignals = [shopInventoryIncreasing, supplyOutrunsDemand, priceFalling, supportBroken].filter(Boolean).length;
  let reprintRisk = "未確認";
  if (officialReprint || (restockCount >= 2 && confirmedSupplySignals >= 2)) reprintRisk = "高い";
  else if (shopInventoryIncreasing && supplyOutrunsDemand && priceFalling) reprintRisk = "警戒";
  else if (releaseYear && releaseYear <= 2022 && !shopInventoryIncreasing) reprintRisk = "低い";
  const forecastPenaltyPct = reprintRisk === "高い" ? 10 : reprintRisk === "警戒" ? 5 : 0;
  const rarity = (String(card.name || "").match(/\b(SAR|SR|UR|HR|SSR|CSR|MUR|BWR)\b/i) || [])[1]?.toUpperCase() || null;
  const demandType = rarity ? "コレクション需要中心" : standardLegal === true ? "プレイ需要を含む可能性" : "未判定";
  return {
    regulationMark: explicitMark,
    estimatedRegulationMark: explicitMark ? null : estimatedMark,
    standardLegal,
    releaseDate,
    onSale,
    officialReprint,
    restockCount,
    lastRestockAt: card.lastRestockAt || null,
    reprintRisk,
    demandType,
    forecastPenaltyPct,
    source: state.regulationPolicy?.officialSource || null,
    checkedAt: state.regulationPolicy?.checkedAt || null,
    reason: forecastPenaltyPct > 0
      ? `在庫再増加・PSA供給超過・価格下降など${confirmedSupplySignals}条件が重複`
      : "現行マークだけでは減点せず、再販・供給・価格下降の重複を確認",
  };
}

function buildOverallAssessment(card, official, stock) {
  const strengths = [];
  const cautions = [];
  const learned = state.evaluationModel?.bands?.[evaluationPriceBand(card.psa10)] || state.evaluationModel?.global || null;
  const psa30Score = learnedPercentileScore(card.psaTx30d, learned?.psaTx30);
  const psa7Score = learnedPercentileScore(card.psaTx7d, learned?.psaTx7);
  const shopScore = learnedPercentileScore(card.buybackShops, learned?.buybackShops);
  const listingScore = learnedPercentileScore(card.buyback30, learned?.buyback30);
  const stabilityScore = !Number.isFinite(card.chg30) ? 45 : card.chg30 < -20 ? 10 : card.chg30 > 35 ? 30 : card.chg30 >= -5 && card.chg30 <= 12 ? 90 : 60;
  const forecast = card.futurePriceForecast;
  const baseExitLiquidity = psa30Score * 0.4 + psa7Score * 0.15 + shopScore * 0.2 + listingScore * 0.15 + stabilityScore * 0.1;
  const exitLiquidity = Math.round(baseExitLiquidity * 0.75 + (forecast?.turnoverScore ?? 45) * 0.15 + (forecast?.convertibilityScore ?? 35) * 0.1);
  let marketStability = Math.round(stabilityScore * 0.45 + (forecast?.rawStabilityScore ?? 45) * 0.2 + (forecast?.downsideScore ?? 40) * 0.35);
  let supplyRisk = 65;
  if (stock?.demand === "買う人が多い") { supplyRisk -= 30; cautions.push("状態A在庫の減少が速くPSA供給増リスク"); }
  else if (stock?.demand === "普通") supplyRisk -= 10;
  else if (stock?.demand === "少ない") supplyRisk += 15;
  const officialFresh = sourceAgeDays(official?.f) <= 2;
  if (!officialFresh && official) cautions.push("PSA公式枚数が更新待ち");
  else if (forecast?.supplyPressure === "高い") { supplyRisk -= 25; cautions.push("PSA10の供給増が売買量に対して多い"); }
  else if (forecast?.supplyPressure === "普通") supplyRisk -= 8;
  else if (forecast?.supplyPressure === "低い") { supplyRisk += 12; strengths.push("PSA10の供給増が少ない"); }
  if (forecast?.releaseAgeYears >= 3 && forecast?.supplyPressure !== "高い") { supplyRisk += 10; strengths.push("旧シリーズで供給が成熟"); }
  if (Number.isFinite(official?.rate) && official.rate < 40) supplyRisk += 15;
  supplyRisk = supplyRisk * 0.75 + (forecast?.downsideScore ?? 40) * 0.25;
  supplyRisk = Math.max(0, Math.min(100, supplyRisk));
  if (exitLiquidity >= 75) strengths.push("同価格帯よりPSA10を売りやすい");
  else if (exitLiquidity < 35) cautions.push("PSA10の出口・換金先が弱い");
  if (card.buybackShops >= 2) strengths.push("複数店舗の買取出口がある");
  if (card.saleTx30d >= 30 && card.psaTx30d < 5) cautions.push("素体の全状態取引は多いがPSA10取引が少ない（状態A件数は別）");
  if (forecast?.downsidePct <= 10) strengths.push("PSA10予測の下落余地が小さい");
  else if (forecast?.downsidePct >= 25) cautions.push(`PSA10予測に約${Math.round(forecast.downsidePct)}%の下落余地`);
  if (forecast?.gapRatio >= 1.35 && forecast?.gapRatio <= 1.7 && forecast.rawTrend30 >= -5) strengths.push("状態Aとの価格差が収束圏");
  const futurePrice = forecast?.score ?? 35;
  let score = Math.round(exitLiquidity * 0.35 + marketStability * 0.25 + supplyRisk * 0.15 + futurePrice * 0.25);
  const completeEvidence = Number.isFinite(official?.rate) && Boolean(card.cardrushUrl || card.hareruya2Url || card.yuyuteiUrl || card.torecacampUrl);
  if (!Number.isFinite(official?.rate)) cautions.push("PSA公式データ未紐づけ");
  if (!card.cardrushUrl && !card.hareruya2Url && !card.yuyuteiUrl && !card.torecacampUrl) cautions.push("ショップ状態A未紐づけ");
  score = Math.max(0, Math.min(100, score));
  const aEligible = completeEvidence
    && score >= 78
    && exitLiquidity >= 55
    && marketStability >= 55
    && supplyRisk >= 50
    && futurePrice >= 60
    && forecast?.confidence !== "低";
  const grade = aEligible ? "A" : score >= 62 ? "B" : score >= 47 ? "C" : "D";
  const label = { A: "高品質", B: "良好", C: "注意", D: "高リスク" }[grade];
  return { score, grade, label, exitLiquidity, economics: 0, marketStability, supplyRisk: Math.round(supplyRisk), futurePrice, completeEvidence, aEligible, strengths: strengths.slice(0, 3), cautions: cautions.slice(0, 3) };
}

// A sales row the identity check already rejected (another product under the same number).
// Its price is invalid in calc() and storeOffers(), so only that row is lost, not the card.
function isolatedShopRow(row) {
  return row?.identityVerified === false && decisionModel.isSuspectedCardMismatch(row);
}

function hasCardMismatchSignal(card) {
  // A rejected shop record stays visible as a warning, but must not invalidate
  // unrelated, verified exits. Quarantined rows are excluded from both the
  // trusted buyback aggregation and buybackMetrics before this decision.
  const unquarantinedBuybacks = Object.values(card.buyback?.shops || {}).filter(shop => shop?.quarantined !== true);
  const salesRows = [card.cardrushStock, card.hareruya2Stock, card.yuyuteiStock, card.torecacampStock].filter(row => !isolatedShopRow(row));
  return [card, ...salesRows, card.buyback, ...unquarantinedBuybacks]
    .filter(Boolean)
    .some((source) => decisionModel.isSuspectedCardMismatch(source));
}

function classifyDecisionData(card) {
  const priceAggregation = card.priceAggregation || {};
  const priceReview = decisionModel.priceReview(priceAggregation);
  const buybackAggregation = card.buybackAggregation || {};
  const trustedPriceCount = Number(priceAggregation.included?.length || 0);
  const manualReviewReasons = [];
  if (card.priceIntegrity?.disputed) manualReviewReasons.push(card.priceIntegrity.reason);
  if (priceReview.conflicted) manualReviewReasons.push(`新鮮な状態A価格の対立 ${Math.round(priceReview.spreadPct || 0)}%`);
  if (priceAggregation.comparison && !priceReview.included.length
    && (priceAggregation.conflicted || priceAggregation.priceDivergence && !priceAggregation.outliers?.length))
    manualReviewReasons.push('古値だけの価格乖離・再確認待ち（最新価格同士の対立は未確認）');
  if (buybackAggregation.conflicted) manualReviewReasons.push("PSA10買取価格が複数グループに分かれて対立");
  if (hasCardMismatchSignal(card)) manualReviewReasons.push("カード違い・型番違いの疑い");
  if (trustedPriceCount === 0 || !(Number(priceAggregation.value) > 0)) manualReviewReasons.push("信頼できる状態A価格が0件");
  if (!(Number(card.psa10) > 0)) manualReviewReasons.push("信頼できるPSA10価格が0件");

  const dataShortageReasons = [];
  if (!Number.isFinite(card.official?.rate)) dataShortageReasons.push("PSA公式未取得");
  if (trustedPriceCount === 1) dataShortageReasons.push("状態A価格が1件のみ");
  if (card.referenceEvidence === "unbacked") dataShortageReasons.push("みんトレ参考価格に実売の裏付けなし");
  if (!card.futurePriceForecast) dataShortageReasons.push("将来価格予測未取得");
  if (card.psa10Audit?.confidence === "低") dataShortageReasons.push("PSA10相場の信頼度が低い");

  const outlierExcludedReasons = [];
  if (!decisionModel.priceReview(priceAggregation).conflicted && trustedPriceCount >= 2 && priceAggregation.outliers?.length) {
    outlierExcludedReasons.push(...priceAggregation.outliers.map((entry) => `${entry.source} ¥${fmt.format(entry.value)}`));
  }
  const priceQuarantineReasons = (priceAggregation.quarantined || []).map((entry) => `${entry.source} ¥${fmt.format(entry.value)}：${entry.quarantineReason || "異常値として計算対象外"}`);
  outlierExcludedReasons.push(...priceQuarantineReasons);
  const dataAnomalyReasons = Object.values(card.buyback?.shops || {})
    .filter((shop) => shop?.quarantined)
    .map((shop) => shop.quarantineReason || "店舗カード紐付けを自動隔離");
  const dataAnomalyIsolated = dataAnomalyReasons.length > 0 && Array.isArray(card.buybackAnalysis?.rows)
    && Object.entries(card.buyback?.shops || {}).filter(([,shop]) => shop?.quarantined)
      .every(([id]) => !card.buybackAnalysis.rows.some(row => row.shopId === id && row.valid !== false));
  if (dataAnomalyReasons.length && !dataAnomalyIsolated) manualReviewReasons.push('隔離データの計算除外が未確認');

  const severeShortage = !card.futurePriceForecast || (trustedPriceCount <= 1 && !Number.isFinite(card.official?.rate));
  const shortageRiskPct = dataShortageReasons.length ? (severeShortage ? 5 : 3) : 0;
  return {
    manualReview: manualReviewReasons.length > 0,
    manualReviewReasons,
    dataShortage: dataShortageReasons.length > 0,
    dataShortageReasons,
    outlierExcluded: outlierExcludedReasons.length > 0,
    outlierExcludedReasons,
    priceQuarantined: priceQuarantineReasons.length > 0,
    priceQuarantineReasons,
    shortageRiskPct,
    confidence: dataShortageReasons.length ? (shortageRiskPct >= 5 ? "低" : "中") : "高",
    trustedPriceCount,
    dataAnomaly: dataAnomalyReasons.length > 0,
    dataAnomalyIsolated,
    dataAnomalyReasons: [...new Set(dataAnomalyReasons)],
  };
}

function applyGoConfidence(card) {
  card.goConfidence = backtestModel.goConfidence({
    verdict: card.purchaseDecision?.verdict,
    direction: card.marketStability?.direction,
    floorState: card.marketStability?.state,
    floorScore: card.marketStability?.score,
    demandLabel: card.buybackAnalysis?.label,
    demandScore: card.buybackAnalysis?.score,
    dataShortage: card.dataQuality?.dataShortage,
    manualReview: card.dataQuality?.manualReview,
  });
  return card;
}

function buildScenarioInput(card, condition, forecastPrice = Number(card.futurePriceForecast?.predictedPrice || card.psa10 || 0), hypotheticalRate = null) {
  const psa9Audit = card.psa9Audit || buildPsa9Audit(card, card.price, card.psa10);
  const hasActualPsa9 = psa9Audit?.estimated === false && Number(psa9Audit?.value) > 0;
  const assumptions = decisionModel.gradeAssumptions({
    condition,
    officialRate: card.official?.rate,
    officialRateLabel: card.official?.recentGrades ? "累計＋最近の鑑定" : null,
    fallbackRate: guideConfig().hitRate,
    fallbackLabel: `${guideConfig().label}（公式未取得の代用）`,
    psa9Price: hasActualPsa9 ? psa9Audit.value : null,
    psa9Source: psa9Audit?.source,
    fallbackLowerGradePrice: Number(psa9Audit?.value) > 0 ? psa9Audit.value : card.price * 0.75,
    fallbackLowerGradeSource: psa9Audit?.source,
    forecastPrice,
  });
  if (Number.isFinite(hypotheticalRate)) {
    assumptions.hitRate = Math.min(0.98, Math.max(0.01, hypotheticalRate / 100));
    assumptions.hitRateSource = "目視選別の仮定・本番不採用";
  }
  return {
    assumptions,
    forecastPrice,
    fee: state.fee,
    saleFeeRate: state.saleFeeRate,
    saleExtraCost: state.saleExtraCost,
    // Supply and downside risk are already expressed by the forecast price.
    // Keeping this at zero avoids discounting the same risk twice.
    riskBufferPct: 0,
    lockDays: state.lockDays,
    minExpectedProfit: state.minExpectedProfit,
    minExpectedRoi: state.minExpectedRoi,
    minAnnualEfficiency: state.minAnnualEfficiency,
    maxCapitalShare: state.maxCapitalShare,
    totalCapital: state.psaCapital,
  };
}

function buildSupplyPipeline(card) {
  if (!card.futurePriceForecast) {
    return marketModel.evaluateSupplyPipeline({
      psaIncrease7: null,
      psaIncrease30: null,
      psaTx7: card.psaTx7d,
      psaTx30: card.psaTx30d,
      rawTx7: card.saleTx7d,
      rawTx30: card.saleTx30d,
    });
  }
  const normalInput = buildScenarioInput(card, "clean");
  const economics = decisionModel.expectedEconomics({ ...normalInput, purchasePrice: card.price });
  const fresh = sourceAgeDays(card.official?.f) <= 2 ? card.official : null;
  // 12-17 承認: PSA公式が古いときは、同じ印刷の GemRate 実測（週1・7日以内）の増え方で供給圧力比を出す。
  const gemrateEntry = state.gemrateSupply?.[card.id];
  const gemrate = !fresh && gemrateEntry?.expiresAt > Date.now() ? gemrateEntry : null;
  const official = fresh || gemrate;
  const demandLabel = card.buybackAnalysis?.absoluteStrongEligible ? "強い" : card.buybackAnalysis?.label;
  const shopStockValues = [card.cardrushStock, card.hareruya2Stock, card.yuyuteiStock].filter((entry) => !isolatedShopRow(entry))
    .map((entry) => Number(entry?.stock))
    .filter(Number.isFinite);
  const previousListings30 = Number(card.snkrListing?.current) - Number(card.snkrListing?.change30);
  const listingTrendPct = card.snkrListing?.status === "判定可" && previousListings30 > 0
    ? Number(card.snkrListing.change30) / previousListings30 * 100
    : null;
  const pipeline = marketModel.evaluateSupplyPipeline({
    psaIncrease7: official?.w7?.d10,
    psaIncrease30: official?.w30?.d10,
    psaDays7: official?.w7?.days,
    psaDays30: official?.w30?.days,
    psaPartial7: official?.w7?.partial,
    psaPartial30: official?.w30?.partial,
    psaTx7: card.psaTx7d,
    psaTx30: card.psaTx30d,
    rawTx7: card.saleTx7d,
    rawTx30: card.saleTx30d,
    psa10Rate: card.official?.rate,
    releaseAgeMonths: Number.isFinite(card.futurePriceForecast?.releaseAgeYears) ? card.futurePriceForecast.releaseAgeYears * 12 : null,
    expectedProfit: economics.expectedProfit,
    shopStock: shopStockValues.length ? shopStockValues.reduce((sum, value) => sum + value, 0) : null,
    psaListings: card.snkListings,
    stockDrop30: card.shopDrop30,
    listingTrendPct,
    storeDemandLabel: demandLabel,
    buybackShops: card.buybackShops,
    priceDirection: card.marketStability?.direction,
    supportBroken: card.marketStability?.supportBroken,
    newLow30: card.marketStability?.newLow30 ?? card.marketStability?.stats30?.newLowCount,
    buybackRatio: card.buybackAnalysis?.ratioMedian,
    buybackTrendPct: card.buybackAnalysis?.priceTrendPct,
  });
  if (gemrate && pipeline.sourceWindowDays) {
    pipeline.psaSource = "GemRate";
    pipeline.evidence = pipeline.evidence.map((text) => /供給圧力比/.test(text) ? `${text}（GemRate ${gemrate.date}まで）` : text);
  }
  return pipeline;
}

// 計算に使う PSA10率へ、保存した公式の枚数より後に鑑定された分を混ぜる（12-23 承認）。
function applyRecentGradeRates(population, data) {
  return window.GemRatePopModel?.applyGradeRates?.(population, data) || 0;
}
function recentGradeNote(official) {
  const mix = official?.recentGrades;
  if (!mix) return "";
  return mix.recent == null ? `累計 ${mix.cumulative.toFixed(1)}%（${mix.to}時点・最近の鑑定が少なく累計のまま）`
    : `累計 ${mix.cumulative.toFixed(1)}% に、${mix.from}〜${mix.to} の${fmt.format(mix.count)}枚（${mix.recent.toFixed(1)}%）を混ぜた率`;
}

// 計算の率が累計（PSA公式のページに出る率）と大きく違うカードだけ、累計も並べる（12-31 利用者）。表示だけ。
function allTimeRateNote(official, rate) {
  const all = official?.recentGrades?.apart;
  return Number.isFinite(all) && Math.abs(rate - official.rate) < 0.05 ? `累計${Math.round(all)}%` : "";
}

// GemRate の同じ印刷の実測から、7日・30日の PSA10 増加を期間の日数にそろえて出す。
// 古い（7日超）・減った（訂正）・比較できる実測がないものは使わない。
// 30日の実測が21日に満たないカードは、7日分も含めて使わない（12-25 承認。2日で+14枚を「月210枚」と読んでいた）。
function gemRateSupplyWindows(data, now = Date.now()) {
  const model = window.GemRatePopModel, result = Object.create(null);
  if (!model || data?.source !== "GemRate" || data?.grader !== "PSA"
    || data?.population?.rule !== "same-source-exact-print-dated-v1") return result;
  for (const [id, row] of Object.entries(data.cards || {})) {
    const summary = data.population.cards?.[id];
    if (!model.valid(row, summary)) continue;
    const entry = { date: row[3], source: "GemRate", psa10: row[1], expiresAt: model.day(row[3]) + 7 * 86400000 + 1 };
    for (const days of [7, 30]) {
      const change = model.compare(row, summary, days, now);
      if (!change.available || change.stale || change.correction || !(change.span > 0)) continue;
      // The pipeline uses a window-scaled count; the forecast scales the observed delta itself.
      entry[`w${days}`] = { d10: Math.round(change.delta * days / change.span), days: change.span, partial: false, observedD10: change.delta };
    }
    if (entry.w30?.days >= model.MONTHLY_MIN_SPAN) result[id] = entry;
  }
  return result;
}

function buildSupplyStress(card) {
  const forecast = card.futurePriceForecast;
  if (forecast?.floorLearning?.average) {
    return { price: forecast.bearishPrice, bearishPrice: forecast.bearishPrice,
      provisional: forecast.floorLearning.provisional, reasons: [floorDescription(forecast)] };
  }
  return marketModel.supplyStressPrice({
    centralPrice: card.futurePriceForecast?.centralPrice,
    bearishPrice: card.futurePriceForecast?.bearishPrice,
    pipeline: card.supplyPipeline,
    buybackRows: card.buybackAnalysis?.rows,
    supportConfirmed: card.marketStability?.supportConfirmed,
    supportLow: card.marketStability?.supportClose?.low ?? card.marketStability?.supportLow,
    listingTrendPct: card.marketStability?.listingTrendPct,
    marketRelativeStrength: card.marketStability?.marketRelativeStrength,
    step: 500,
  });
}

function buildBuyLimitScenario(card, condition, hypotheticalRate = null) {
  const input = buildScenarioInput(card, condition, Number(card.futurePriceForecast?.predictedPrice || card.psa10 || 0), hypotheticalRate);
  const currentInput = buildScenarioInput(card, condition, Number(card.psa10 || input.forecastPrice), hypotheticalRate);
  const marketplaceCurrentBreakEvenMaxPrice = decisionModel.targetProfitMaxBuyPrice(currentInput, 0);
  const marketplaceEconomicMaxPrice = decisionModel.maxBuyPrice(input);
  const stressForecastPrice = Number(card.supplyStress?.price) > 0 ? Number(card.supplyStress.price) : input.forecastPrice;
  const stressInput = buildScenarioInput(card, condition, stressForecastPrice, hypotheticalRate);
  const marketplaceStressBreakEvenMaxPrice = decisionModel.targetProfitMaxBuyPrice(stressInput, 0);
  const marketplaceUltraLowRiskMaxPrice = decisionModel.maxBuyPrice(stressInput);
  const buybackExit = decisionModel.conservativeBuybackExit({
    buybackStoreMode: state.buybackStoreMode,
    selectedBuybackStores: state.selectedBuybackStores,
    storeTravelCost: state.storeTravelCost,
    rows: card.buybackAnalysis?.rows,
    currentPsa10Price: card.psa10,
    centralPsa10Price: input.forecastPrice,
    stressPsa10Price: stressForecastPrice,
    deductionRate: state.buybackDeductionRate,
    saleExtraCost: state.saleExtraCost,
    saleFeeRate: state.saleFeeRate,
    assumptions: input.assumptions,
    fee: state.fee,
    minExpectedProfit: state.minExpectedProfit,
    minExpectedRoi: state.minExpectedRoi,
    minAnnualEfficiency: state.minAnnualEfficiency,
    lockDays: state.lockDays,
    step: 500,
  });
  const exitPolicy = decisionModel.exitPolicyCaps({
    policy: state.exitPolicy,
    marketplaceCurrentBreakEvenCap: marketplaceCurrentBreakEvenMaxPrice,
    marketplaceCentralTargetCap: marketplaceEconomicMaxPrice,
    marketplaceStressBreakEvenCap: marketplaceStressBreakEvenMaxPrice,
    buyback: buybackExit,
  });
  const currentBreakEvenMaxPrice = exitPolicy.currentBreakEvenCap;
  // Display metadata only: preserve the signed pre-rounding value, not a new decision cap.
  const marketplaceCurrentRaw = decisionModel.expectedEconomics({ ...currentInput, purchasePrice: 0, riskBufferPct: 0 }).expectedSale - state.fee;
  const buybackCurrentRaw = buybackExit.usable ? buybackExit.scenarios.current.expectedSale - state.fee : null;
  const currentBreakEvenRaw = exitPolicy.adoptedPolicy === 'buyback' ? buybackCurrentRaw
    : exitPolicy.adoptedPolicy === 'both' ? Math.min(marketplaceCurrentRaw, buybackCurrentRaw) : marketplaceCurrentRaw;
  const economicMaxPrice = exitPolicy.centralTargetCap;
  const stressBreakEvenMaxPrice = exitPolicy.stressBreakEvenCap;
  const ultraLowRiskMaxPrice = exitPolicy.adoptedPolicy === "buyback"
    ? buybackExit.targetMaxPrice
    : exitPolicy.adoptedPolicy === "both"
      ? exitPolicy.bothSafeCap
      : marketplaceUltraLowRiskMaxPrice;
  const atLimit = decisionModel.expectedEconomics({ ...input, purchasePrice: economicMaxPrice });
  const atStressLimit = decisionModel.expectedEconomics({ ...stressInput, purchasePrice: stressBreakEvenMaxPrice });
  const resilience = decisionModel.resilienceMetrics({
    ...input,
    purchasePrice: card.price,
    currentPsa10Price: card.psa10,
    bearishPsa10Price: stressForecastPrice,
    targetProfit: state.minExpectedProfit,
  });

  return {
    maxPrice: economicMaxPrice,
    economicMaxPrice,
    normalMaxPrice: economicMaxPrice,
    currentBreakEvenMaxPrice,
    currentBreakEvenRaw,
    stressMaxPrice: stressBreakEvenMaxPrice,
    stressBreakEvenMaxPrice,
    ultraLowRiskMaxPrice,
    stressForecastPrice,
    marketplaceCurrentBreakEvenMaxPrice,
    marketplaceEconomicMaxPrice,
    marketplaceStressBreakEvenMaxPrice,
    marketplaceUltraLowRiskMaxPrice,
    buybackExit,
    exitPolicy,
    stressExpectedSale: floorToStep(atStressLimit.expectedSale, 500),
    hitRate: input.assumptions.hitRate * 100,
    lowerGradePrice: floorToStep(input.assumptions.lowerGradePrice, 500),
    lowerGradeSource: input.assumptions.lowerGradeSource,
    expectedSale: floorToStep(atLimit.expectedSale, 500),
    riskBufferPct: 0,
    requiredRoi: Math.max(state.minExpectedRoi, state.minAnnualEfficiency * state.lockDays / 365),
    assumptions: input.assumptions,
    modelInput: input,
    stressModelInput: stressInput,
    resilience,
  };
}

function buildBuyLimits(card) {
  if (!card.futurePriceForecast) return null;
  const capital = decisionModel.capitalPlan({ totalCapital: state.psaCapital, lockedCapital: state.lockedCapital, gradingReserve: state.gradingReserve, submissionCount: state.submissionCount, fee: state.fee });
  const capitalLimits = decisionModel.capitalLimits({ capital, maxCapitalShare: state.maxCapitalShare });
  const clean = buildBuyLimitScenario(card, "clean");
  const scratch = buildBuyLimitScenario(card, "scratch");
  if (!clean || !scratch) return null;
  scratch.economicMaxPrice = Math.min(scratch.economicMaxPrice, clean.economicMaxPrice);
  scratch.normalMaxPrice = scratch.economicMaxPrice;
  scratch.stressBreakEvenMaxPrice = Math.min(scratch.stressBreakEvenMaxPrice, clean.stressBreakEvenMaxPrice);
  scratch.stressMaxPrice = scratch.stressBreakEvenMaxPrice;
  scratch.ultraLowRiskMaxPrice = Math.min(scratch.ultraLowRiskMaxPrice, clean.ultraLowRiskMaxPrice);
  [clean, scratch].forEach((scenario) => {
    const caps = decisionModel.purchaseCaps({
      capital,
      economicMaxPrice: scenario.economicMaxPrice,
      stressBreakEvenMaxPrice: scenario.stressBreakEvenMaxPrice,
      ultraLowRiskMaxPrice: scenario.ultraLowRiskMaxPrice,
      lowRiskMode: state.purchaseMode === "low-risk",
      maxCapitalShare: state.maxCapitalShare,
    });
    scenario.normalMaxPrice = floorToStep(caps.normalMaxPrice, 500);
    scenario.stressMaxPrice = floorToStep(caps.stressBreakEvenMaxPrice, 500);
    scenario.stressBreakEvenMaxPrice = scenario.stressMaxPrice;
    scenario.ultraLowRiskMaxPrice = floorToStep(caps.ultraLowRiskMaxPrice, 500);
    scenario.psa9NonLossMaxPrice = floorToStep(scenario.resilience?.psa9NonLossMaxPrice, 500) || 0;
    scenario.effectiveEconomicMaxPrice = floorToStep(caps.effectiveEconomicMaxPrice, 500);
    scenario.capitalMaxPrice = floorToStep(caps.capitalMaxPrice, 500);
    scenario.theoreticalFinalMaxPrice = floorToStep(caps.finalMaxPrice, decisionModel.capRoundingStep(caps.finalMaxPrice));
    scenario.operationalSignals = limitSignals(card, scenario);
    const conditionKey = scenario === clean ? "clean" : "scratch";
    const currentDataDate = String(sharedOperationalSettingsMatch()
      ? state.operationalLimitHistory.currentDataDate
      : (meta.updatedAt || meta.generatedAt || new Date().toISOString())).slice(0, 10);
    const history = operationalHistory(card.id, conditionKey)
      .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(String(row?.date || "").slice(0, 10)) && String(row.date).slice(0, 10) < currentDataDate);
    const previousLimit = history.at(-1) || null;
    scenario.operationalLimit = decisionModel.operationalCap({
      theoreticalCap: scenario.theoreticalFinalMaxPrice,
      history,
      asOfDate: currentDataDate,
      modelVersion: decisionModel.MODEL_VERSION,
      materialDataChange: hasMaterialLimitSignalChange(previousLimit, scenario.operationalSignals),
      config: { initialSafetyFactor: 0.9 },
    });
    scenario.finalMaxPrice = scenario.operationalLimit.operational;
    scenario.operationalMaxPrice = scenario.finalMaxPrice;
    scenario.previousOperationalMaxPrice = scenario.operationalLimit.previous;
    scenario.limitChangeDrivers = limitChangeDrivers(history.at(-1), scenario.operationalSignals);
    scenario.baseLimitingFactor = caps.limitingFactor;
    scenario.limitingFactor = scenario.finalMaxPrice < scenario.theoreticalFinalMaxPrice ? "operational" : caps.limitingFactor;
    scenario.modelVersion = decisionModel.MODEL_VERSION;
    scenario.supplyRiskReflected = caps.supplyRiskReflected;
    scenario.lowRiskMode = caps.lowRiskMode;
    scenario.provisional = Boolean(card.supplyStress?.provisional || scenario.operationalLimit.provisional);
    scenario.maxPrice = scenario.finalMaxPrice;
    scenario.normalBearishPrice = Number(card.futurePriceForecast?.bearishPrice || 0);
    scenario.supplyStressPrice = Number(card.supplyStress?.price || scenario.stressForecastPrice || 0);
    scenario.economicsScenarios = decisionModel.economicsScenarioMatrix({
      ...scenario.modelInput,
      currentPurchasePrice: card.price,
      storeOfferPrice: card.currentStoreOffer?.value,
      operationalLimitPrice: scenario.finalMaxPrice,
      currentPsa10Price: card.psa10,
      centralForecastPrice: card.futurePriceForecast?.centralPrice || scenario.modelInput.forecastPrice,
      supplyStressPrice: scenario.supplyStressPrice,
    });
    const buybackScenarios = scenario.buybackExit?.scenarios || {};
    const buybackEconomicsAt = (purchasePrice) => Number(purchasePrice) >= 0 ? {
      currentMarket: decisionModel.economicsFromExpectedSale({ purchasePrice, fee: state.fee, expectedSale: buybackScenarios.current?.expectedSale, lockDays: state.lockDays }),
      centralForecast: decisionModel.economicsFromExpectedSale({ purchasePrice, fee: state.fee, expectedSale: buybackScenarios.central?.expectedSale, lockDays: state.lockDays }),
      supplyStress: decisionModel.economicsFromExpectedSale({ purchasePrice, fee: state.fee, expectedSale: buybackScenarios.stress?.expectedSale, lockDays: state.lockDays }),
    } : null;
    scenario.buybackEconomics = scenario.buybackExit?.usable
      ? {
          scenarios: buybackScenarios,
          currentPurchase: buybackEconomicsAt(card.price),
          storeOffer: card.currentStoreOffer ? buybackEconomicsAt(card.currentStoreOffer.value) : null,
          operationalLimit: buybackEconomicsAt(scenario.finalMaxPrice),
        }
      : null;
    const adoptedEconomics = scenario.exitPolicy?.adoptedPolicy === "buyback" && scenario.buybackEconomics
      ? scenario.buybackEconomics
      : scenario.economicsScenarios;
    scenario.currentMarketAtFinal = adoptedEconomics.operationalLimit.currentMarket;
    scenario.centralAtFinal = adoptedEconomics.operationalLimit.centralForecast;
    scenario.supplyStressAtFinal = adoptedEconomics.operationalLimit.supplyStress;
    scenario.supplyStressAtUltra = scenario.ultraLowRiskMaxPrice > 0
      ? decisionModel.expectedEconomics({ ...scenario.stressModelInput, purchasePrice: scenario.ultraLowRiskMaxPrice, riskBufferPct: 0 })
      : null;
  });
  return {
    clean,
    scratch,
    capital,
    capitalLimits,
    rateSource: clean.assumptions.hitRateSource,
    forecastPrice: card.futurePriceForecast.predictedPrice,
    stressPrice: card.supplyStress?.price || null,
  };
}

function inspectionRateWhatIf(card) {
  const officialRate = Number(card.official?.rate);
  if (card.official?.rate == null || !Number.isFinite(officialRate) || !card.buyLimits?.capital) return null;
  return [5, 10].map((bonus) => {
    const assumedRate = Math.min(98, officialRate + bonus);
    const scenario = buildBuyLimitScenario(card, "clean", assumedRate);
    const caps = decisionModel.purchaseCaps({
      capital: card.buyLimits.capital,
      economicMaxPrice: scenario.economicMaxPrice,
      stressBreakEvenMaxPrice: scenario.stressBreakEvenMaxPrice,
      ultraLowRiskMaxPrice: scenario.ultraLowRiskMaxPrice,
      lowRiskMode: state.purchaseMode === "low-risk",
      maxCapitalShare: state.maxCapitalShare,
    });
    const currentPrice = Number(card.price || 0);
    const central = scenario.exitPolicy.adoptedPolicy === "buyback" && scenario.buybackExit.usable
      ? decisionModel.economicsFromExpectedSale({ purchasePrice: currentPrice, fee: state.fee, expectedSale: scenario.buybackExit.scenarios.central.expectedSale, lockDays: state.lockDays })
      : decisionModel.expectedEconomics({ ...scenario.modelInput, purchasePrice: currentPrice });
    const stress = scenario.exitPolicy.adoptedPolicy === "buyback" && scenario.buybackExit.usable
      ? decisionModel.economicsFromExpectedSale({ purchasePrice: currentPrice, fee: state.fee, expectedSale: scenario.buybackExit.scenarios.stress.expectedSale, lockDays: state.lockDays })
      : decisionModel.expectedEconomics({ ...scenario.stressModelInput, purchasePrice: currentPrice });
    return {
      bonus,
      assumedRate,
      currentPrice,
      centralProfit: central.expectedProfit,
      stressProfit: stress.expectedProfit,
      theoreticalLimit: floorToStep(caps.finalMaxPrice, decisionModel.capRoundingStep(caps.finalMaxPrice)),
      capitalLimit: caps.capitalMaxPrice,
      source: scenario.exitPolicy.label,
    };
  });
}

function finalizeCardDecision(card) {
  card.dataQuality = classifyDecisionData(card);
  card.supplyPipeline = buildSupplyPipeline(card);
  card.supplyStress = buildSupplyStress(card);
  card.buyLimits = buildBuyLimits(card);
  const cleanInput = card.buyLimits?.clean?.modelInput;
  const scenarioMatrix = card.buyLimits?.clean?.economicsScenarios || {};
  const buybackEconomics = card.buyLimits?.clean?.buybackEconomics || null;
  const useBuybackEconomics = card.buyLimits?.clean?.exitPolicy?.adoptedPolicy === "buyback" && buybackEconomics;
  const marketEconomics = cleanInput ? (useBuybackEconomics ? buybackEconomics.currentPurchase?.centralForecast : scenarioMatrix.currentPurchase?.centralForecast) : null;
  const storeEconomics = cleanInput && card.currentStoreOffer ? (useBuybackEconomics ? buybackEconomics.storeOffer?.centralForecast : scenarioMatrix.storeOffer?.centralForecast) : null;
  const operationalEconomics = cleanInput ? (useBuybackEconomics ? buybackEconomics.operationalLimit?.centralForecast : scenarioMatrix.operationalLimit?.centralForecast) : null;
  const capital = card.buyLimits?.capital;
  const cleanLimits = card.buyLimits?.clean;
  const capitalShare = state.psaCapital > 0 ? card.price / state.psaCapital * 100 : Infinity;
  const riskReasons = [];
  if (Number(card.overallAssessment?.exitLiquidity || 0) < 30) riskReasons.push("売却しやすさ30点未満");
  const priceManagedDowntrend = card.futurePriceForecast?.demandSupplyClass === "高需要／供給多"
    && Number(card.supplyStress?.price) > 0
    && Number(cleanLimits?.stressBreakEvenMaxPrice) > 0;
  if (Number(card.overallAssessment?.marketStability || 0) < 30 && !priceManagedDowntrend) riskReasons.push("価格安定性30点未満");
  if (Number(card.overallAssessment?.supplyRisk || 0) < 30) riskReasons.push("供給リスク耐性30点未満");
  if (Number(card.overallAssessment?.futurePrice || 0) < 30) riskReasons.push("将来価格評価30点未満");
  const decisionInput = cleanLimits ? {
    capital,
    economicMaxPrice: cleanLimits.economicMaxPrice,
    stressBreakEvenMaxPrice: cleanLimits.stressBreakEvenMaxPrice,
    ultraLowRiskMaxPrice: cleanLimits.ultraLowRiskMaxPrice,
    operationalMaxPrice: cleanLimits.operationalMaxPrice,
    lowRiskMode: state.purchaseMode === "low-risk",
    qualityScore: card.overallAssessment?.score,
    requiresManualReview: card.dataQuality.manualReview,
    manualReviewReasons: card.dataQuality.manualReviewReasons,
    dataShortageReasons: card.dataQuality.dataShortageReasons,
    riskEligible: riskReasons.length === 0,
    riskReasons,
    minExpectedProfit: state.minExpectedProfit,
    minExpectedRoi: state.minExpectedRoi,
    minAnnualEfficiency: state.minAnnualEfficiency,
    maxCapitalShare: state.maxCapitalShare,
    targetProfitOnly: false,
  } : null;
  const decide = (economics) => economics && capital && decisionInput
    ? decisionModel.purchaseDecision({ ...decisionInput, economics })
    : null;
  const marketDecision = decide(marketEconomics);
  const storeDecision = decide(storeEconomics);
  const operationalDecision = decide(operationalEconomics);
  const economics = storeEconomics || marketEconomics;
  const finalDecision = storeDecision || marketDecision;
  card.decisionScenarios = {
    market: { economics: marketEconomics, decision: marketDecision, purchasePrice: Number(card.price) || null },
    store: { economics: storeEconomics, decision: storeDecision, purchasePrice: Number(card.currentStoreOffer?.value) || null, offer: card.currentStoreOffer || null },
    operational: { economics: operationalEconomics, decision: operationalDecision, purchasePrice: Number(card.buyLimits?.clean?.finalMaxPrice) || null },
    adopted: storeDecision ? "store" : "market",
  };
  card.purchaseAvailability = decisionModel.purchaseAvailability({
    marketPrice: card.price,
    finalLimit: card.buyLimits?.clean?.finalMaxPrice,
    offer: card.currentStoreOffer,
    verdict: finalDecision?.verdict,
    decisionReasons: finalDecision?.reasons,
    priceReviewRequired: Boolean(card.dataQuality?.manualReview || decisionModel.hasBlockingDataAnomaly(card.dataQuality) || (card.priceAggregation?.comparison || card.priceAggregation)?.conflicted),
  });
  const storeStressEconomics = scenarioMatrix.storeOffer?.supplyStress || null;
  const storeCentralEconomics = scenarioMatrix.storeOffer?.centralForecast || null;
  const storeResilience = cleanInput && card.currentStoreOffer
    ? decisionModel.resilienceMetrics({
      ...cleanInput,
      purchasePrice: card.currentStoreOffer.value,
      currentPsa10Price: card.psa10,
      bearishPsa10Price: card.supplyStress?.price || card.futurePriceForecast?.bearishPrice,
      targetProfit: state.minExpectedProfit,
    })
    : null;
  card.aggressivePurchase = decisionModel.aggressivePurchaseZone({
    offer: card.currentStoreOffer,
    operationalLimit: cleanLimits?.finalMaxPrice,
    stressBreakEvenLimit: cleanLimits?.stressBreakEvenMaxPrice,
    centralExpectedProfit: storeCentralEconomics?.expectedProfit,
    stressExpectedProfit: storeStressEconomics?.expectedProfit,
    psa9Profit: storeResilience?.psa9Profit,
    priceReviewRequired: Boolean(card.dataQuality?.manualReview || decisionModel.hasBlockingDataAnomaly(card.dataQuality) || (card.priceAggregation?.comparison || card.priceAggregation)?.conflicted),
  });
  if (card.aggressivePurchase.eligible) {
    card.purchaseAvailability = {
      ...card.purchaseAvailability,
      label: card.aggressivePurchase.label,
      reason: `店舗価格¥${Math.floor(card.aggressivePurchase.offerPrice).toLocaleString("ja-JP")}は安定重視上限を超えるため通常GOとは別枠です`,
      aggressive: true,
      verifiedNow: false,
    };
  }
  if (card.overallAssessment) {
    card.overallAssessment.economics = economics
      ? Math.round(clamp((economics.expectedRoi + 20) / 80 * 100, 0, 100))
      : 0;
  }
  card.psaDecision = economics ? {
    recommended: finalDecision?.verdict === "GO",
    reasons: finalDecision?.reasons || [],
    ...economics,
    capitalShare,
    availableCapital: capital.availableCapital,
    requiredReserve: capital.requiredReserve,
    singleCardSpend: finalDecision?.singleCardSpend,
    economicMaxPrice: finalDecision?.economicMaxPrice,
    stressMaxPrice: finalDecision?.stressBreakEvenMaxPrice,
    stressBreakEvenMaxPrice: finalDecision?.stressBreakEvenMaxPrice,
    ultraLowRiskMaxPrice: finalDecision?.ultraLowRiskMaxPrice,
    resilience: card.buyLimits?.clean?.resilience,
    capitalMaxPrice: finalDecision?.capitalMaxPrice,
    finalMaxPrice: finalDecision?.finalMaxPrice,
    limitingFactor: finalDecision?.limitingFactor,
    forecastPsa10Net: economics.psa10Net,
    calculationBasis: useBuybackEconomics
      ? `${storeEconomics ? "現在購入できる実店舗価格" : "現在の基準相場"} × 買取店保守出口`
      : `${storeEconomics ? "現在購入できる実店舗価格" : "現在の基準相場"} × 中央予測`,
  } : null;
  card.purchaseDecision = finalDecision;
  if (forecastPeriodMismatch(card.futurePriceForecast)) {
    const reason = forecastPeriodWarning(card.futurePriceForecast);
    card.purchaseDecision = { ...finalDecision, verdict: finalDecision?.verdict === "GO" ? "要確認" : finalDecision?.verdict, reasons: [reason, ...(finalDecision?.reasons || [])] };
    card.forecastPeriodMismatch = true;
    if (card.psaDecision) { card.psaDecision.recommended = false; card.psaDecision.reasons = card.purchaseDecision.reasons; card.psaDecision.calculationBasis = card.futurePriceForecast?.floorLearning ? reason : "91日モデルの参考計算・返却時は試算不可"; }
    card.purchaseAvailability = { ...card.purchaseAvailability, verifiedNow: false, label: "期間不一致・返却時試算不可", reason };
    card.aggressivePurchase = { ...card.aggressivePurchase, eligible: false };
  }
  if (card.buyLimits?.clean?.exitPolicy?.dataShortage) {
    const message = card.buyLimits.clean.exitPolicy.reason || "買取データ不足";
    card.dataQuality.dataShortage = true;
    card.dataQuality.dataShortageReasons = [...new Set([...(card.dataQuality.dataShortageReasons || []), message])];
  }
  card.hasPricingAnomaly = card.dataQuality.manualReview;
  const planProblem = psaPlanProblem();
  if (planProblem) {
    card.dataQuality.manualReview = true;
    card.dataQuality.manualReviewReasons = [planProblem, ...card.dataQuality.manualReviewReasons];
    card.purchaseDecision = {...card.purchaseDecision, verdict:'要確認', reasons:[planProblem, ...(card.purchaseDecision?.reasons || [])]};
    card.purchaseAvailability = {...card.purchaseAvailability, verifiedNow:false, label:'PSAプラン判断保留', reason:planProblem};
    if (card.psaDecision) card.psaDecision.recommended = false;
    card.aggressivePurchase = {...card.aggressivePurchase, eligible:false};
  }
  const submissionProblem=psaPlanSubmissionProblem();
  if(submissionProblem){
    card.purchaseDecision={...card.purchaseDecision,verdict:'要確認',reasons:[submissionProblem,...(card.purchaseDecision?.reasons||[])]};
    if(card.psaDecision)card.psaDecision.recommended=false;
    card.aggressivePurchase={...card.aggressivePurchase,eligible:false};
  }
  return card;
}

function combineShopStock(...sources) {
  const available = sources.filter((source) => source && !isolatedShopRow(source));
  if (!available.length) return null;
  const sum = (key) => {
    const values = available.map((source) => Number(source[key])).filter(Number.isFinite);
    return values.length ? values.reduce((total, value) => total + value, 0) : null;
  };
  const demandRank = { "蓄積中": 0, "少ない": 1, "普通": 2, "買う人が多い": 3 };
  const demand = available
    .map((source) => source.demand || "蓄積中")
    .sort((left, right) => (demandRank[right] ?? 0) - (demandRank[left] ?? 0))[0] || "蓄積中";
  return {
    stock: sum("stock"),
    avg7: sum("avg7"),
    avg30: sum("avg30"),
    avg90: sum("avg90"),
    drop7: sum("drop7"),
    drop30: sum("drop30"),
    samples: Math.max(0, ...available.map((source) => Number(source.samples) || 0)),
    demand,
  };
}

function buybackCardMatched(card, shop) {
  return ![card, shop].some((source) => decisionModel.isSuspectedCardMismatch(source));
}

function buildBuybackAnalysis(card, shops, marketPrice) {
  const rows = shops.map((shop) => {
    const metrics = marketModel.buybackMetrics({
      marketPrice,
      buybackPrice: shop.price,
      saleFeeRate: state.saleFeeRate,
      saleExtraCost: state.saleExtraCost,
      priceDate: shop.priceDate,
      asOfDate: state.buybackUpdatedAt,
      cardMatched: buybackCardMatched(card, shop),
      dataQuarantined: shop.quarantined,
      listingWithdrawn: marketModel.buybackListingWithdrawn(state.buybackShops[shop.shopId]),
    });
    return {
      ...shop,
      ...metrics,
      shopName: shop.sourceName || state.buybackShops[shop.shopId]?.name || shop.shopId,
      exitProfit: decisionModel.buybackExitProfit({
        buybackPrice: shop.price,
        purchasePrice: marketPrice,
        gradingFee: state.fee,
        extraCost: state.saleExtraCost,
        deductionRate: state.buybackDeductionRate,
        observedDeductionRate: shop.observedDeductionRate,
        mode: shop.observedDeductionRate != null ? "observed" : "fixed",
      }),
    };
  });
  return marketModel.evaluateStoreDemand({ rows, psaTx30: card.p10tv30 });
}

function floorStateKey(value) {
  return { "安定": "stable", "形成中": "forming", "未形成": "unformed", "下値割れ": "broken", "蓄積中": "collecting" }[value] || "collecting";
}

function directionKey(value) {
  return { "上昇": "up", "暫定上昇": "up", "横ばい": "flat", "暫定横ばい": "flat", "下降": "down", "暫定下降": "down" }[value] || "collecting";
}

function supplyStateKey(value) {
  return { "買い優勢": "buy", "均衡": "balanced", "売り優勢": "sell", "蓄積中": "collecting" }[value] || "collecting";
}

function storeDemandKey(value) {
  return { "強い": "strong", "普通": "normal", "弱い": "weak", "蓄積中": "collecting" }[value] || "collecting";
}

function buildPsa9Audit(card, cleanPrice, psa10Price) {
  const trades = Array.isArray(card.snkPsa9Trades) ? card.snkPsa9Trades : [];
  const audit = decisionModel.resolvePsa9Price({
    directPrice: card.snkPsa9Price,
    directKind: "aggregate",
    directSource: card.psa9Held?.price > 0
      ? `PSA9集計値（今の集計値 ¥${fmt.format(card.psa9Held.price)} はPSA10より高いため、その前の値）`
      : "PSA9集計値（個別実成約未取得）",
    directCount: card.snkPsa9Count,
    directPeriodDays: card.snkPsa9PeriodDays,
    trades,
    asOfDate: meta.updatedAt || meta.generatedAt,
    psa10Price,
    cohortRatio: card.psa9CohortRatio,
    cohortCount: card.psa9CohortCount,
    fallbackPrice: cleanPrice * 0.75,
    fallbackSource: "平均美品価格の75%推定（実成約未取得）",
  });
  if (audit.measurementType === 'aggregate' && audit.estimated === false && Number.isFinite(Date.parse(card.psa9ObservedAt))) {
    audit.updatedAt = card.psa9ObservedAt;
    audit.confirmationKind = '集計値の再取得日時・個別成約日ではない';
  }
  return audit;
}

function buildPsa10Audit(card, psa10Price) {
  const tradeRows = (Array.isArray(card.snkPsa10Trades) ? card.snkPsa10Trades : [])
    .map((trade) => ({
      value: Number(trade?.price ?? trade?.value),
      updatedAt: String(trade?.date || trade?.soldAt || trade?.updatedAt || "").slice(0, 10),
      source: String(trade?.source || "スニダン個別成約"),
      weight: sourceAgeDays(trade?.date || trade?.soldAt || trade?.updatedAt) <= 7 ? 2 : 1,
    }))
    .filter((trade) => trade.value > 0 && trade.updatedAt);
  const tradeAggregate = tradeRows.length
    ? decisionModel.aggregatePrices(tradeRows, {
      asOfDate: meta.updatedAt || meta.generatedAt,
      staleAfterDays: 30,
      excludeAfterDays: 90,
      minRatio: 0.55,
      maxRatio: 1.8,
    })
    : null;
  const hasIndividualTrades = Number(tradeAggregate?.value) > 0 && tradeAggregate.included.length > 0;
  const trades30 = Math.max(0, Number(card.p10tv30 || 0));
  const trades7 = Math.max(0, Number(card.p10tv7 || 0));
  const lastTradeAt = (tradeRows.map((trade) => trade.updatedAt).sort().at(-1) || String(card.tLastAt || "").slice(0, 10)) || null;
  const age = sourceAgeDays(lastTradeAt);
  const confidence = trades30 >= 5 && age <= 14 ? "高" : trades30 >= 2 && age <= 30 ? "中" : "低";
  const warnings = [];
  if (/V-UNION|VUNION/i.test(String(card.name || ""))) warnings.push("複数枚セット商品のため構成確認が必要");
  if (!(Number(card.snkPsa10Min) > 0)) warnings.push("現在の掲載下限未取得");
  if (age > 30) warnings.push("最終取引が30日超前");
  return {
    adoptedPrice: hasIndividualTrades ? tradeAggregate.value : psa10Price,
    median: hasIndividualTrades ? decisionModel.median(tradeAggregate.included.map((trade) => trade.value)) : psa10Price,
    weightedMedian: hasIndividualTrades ? tradeAggregate.value : psa10Price,
    priceRange: hasIndividualTrades ? `¥${fmt.format(Math.round(tradeAggregate.min))}～¥${fmt.format(Math.round(tradeAggregate.max))}` : null,
    rawPriceRange: tradeRows.length ? `¥${fmt.format(Math.min(...tradeRows.map((trade) => trade.value)))}～¥${fmt.format(Math.max(...tradeRows.map((trade) => trade.value)))}` : null,
    rawCount: tradeRows.length || trades30,
    includedCount: hasIndividualTrades ? tradeAggregate.included.length : trades30,
    excludedCount: hasIndividualTrades ? tradeAggregate.outliers.length + tradeAggregate.excluded.length : null,
    trades7,
    listingFloor: Number(card.snkPsa10Min) > 0 ? Number(card.snkPsa10Min) : null,
    lastTradeAt,
    source: hasIndividualTrades ? [...new Set(tradeAggregate.included.map((trade) => trade.source))].join("・") : "みんトレ（スニダンPSA10集約値）",
    aggregation: hasIndividualTrades ? "個別成約の外れ値除外後・直近成約加重中央値" : "個別成約明細未取得のため、取得元集約値を採用",
    confidence: hasIndividualTrades ? tradeAggregate.confidence : confidence,
    warnings,
    measured: hasIndividualTrades,
    limitations: hasIndividualTrades ? null : "個別成約明細と成約価格範囲がないため、他鑑定会社・海外版・取消取引の再監査は取得元集約に依存",
  };
}

function buildSnkrRawFlip(card, currentStoreOffer, priceIntegrity, referenceEvidence) {
  const source = state.snkrRawFlipSummary[card.id] || null;
  if (!source || !snkrRawFlipModel) return null;
  const completion = state.catalogCompletion?.cards?.[card.id] || null;
  const releaseDate = completion?.rd || null;
  const releaseTimestamp = Date.parse(releaseDate || "");
  const releaseMonths = Number.isFinite(releaseTimestamp)
    ? Math.max(0, (Date.now() - releaseTimestamp) / (30.4375 * 86400000))
    : null;
  const currentRegulation = releaseMonths != null ? releaseMonths <= 32 : null;
  const result = snkrRawFlipModel.classify({
    ...source,
    purchasePrice: currentStoreOffer?.value,
  }, {
    feeRate: state.snkrRawFeeRate,
    shipping: state.snkrRawShipping,
    otherCost: state.snkrRawOtherCost,
    minSold7: state.snkrRawMinTx7,
    minSold30: state.snkrRawMinTx30,
    minProfit: state.snkrRawMinProfit,
    minRoi: state.snkrRawMinRoi,
    maxAgeHours: state.snkrRawMaxAgeHours,
  });
  return {
    ...source,
    ...result,
    domesticAveragePrice: !priceIntegrity?.disputed && referenceEvidence !== "unbacked" && Number(card.price) > 0 ? Number(card.price) : null,
    purchaseStore: currentStoreOffer?.source || null,
    purchaseUrl: currentStoreOffer?.url || null,
    releaseDate,
    releaseMonths,
    currentRegulation,
    recentRelease: Boolean(completion?.rr),
  };
}

function snkrRawMatchesFilters(card) {
  const raw = card.snkrRawFlip;
  if (!raw || raw.tier === "none") return false;
  if (!state.snkrRawIncludeReference && raw.tier === "reference") return false;
  if (raw.sold7Count != null && raw.sold7Count < state.snkrRawMinTx7) return false;
  if (raw.sold30Count != null && raw.sold30Count < state.snkrRawMinTx30 && raw.tier !== "reference") return false;
  if (!Number.isFinite(raw.profit) || raw.profit < state.snkrRawMinProfit) return false;
  if (!Number.isFinite(raw.roi) || raw.roi < state.snkrRawMinRoi) return false;
  if (state.snkrRawMaxPurchase != null && (!Number.isFinite(raw.purchasePrice) || raw.purchasePrice > state.snkrRawMaxPurchase)) return false;
  if (state.snkrRawMaxReleaseMonths != null && (!Number.isFinite(raw.releaseMonths) || raw.releaseMonths > state.snkrRawMaxReleaseMonths)) return false;
  if (state.snkrRawCurrentOnly && raw.currentRegulation !== true) return false;
  if (state.snkrRawRecentOnly && raw.recentRelease !== true) return false;
  return true;
}

// 4-J: in some upstream rows the state-A raw reference equals the SNKRDUNK PSA10 lowest
// listing to the yen and moves with it. Such a value is not a raw price: keep it as evidence only.
function rawReferenceSameAsPsa10Min(card) {
  const raw = Number(card?.price), psa10Min = Number(card?.snkPsa10Min);
  return raw > 0 && psa10Min > 0 && raw === psa10Min;
}
const RAW_REFERENCE_PSA10_HOLD = "PSA10最安値と同額・素体価格として不使用";

// These listings are purchase options only. Never pass them to price integrity or aggregation.
const purchaseOnlyShops = {cardlabo: 'カードラボ', fukufuku: '福福トレカ通販'};
function purchaseOnlyOffers(card) {
  const entries = [];
  for (const [id, source] of Object.entries(purchaseOnlyShops)) {
    const row = state[id + 'Stock'][card.id];
    if (!row || row.identityVerified !== true || !row.identityKey || row.identityKey !== card.identityKey
        || card.identityReviewRequired || row.conditionAccepted !== true || row.grade !== 'raw') continue;
    const url = explorationMetrics.purchaseProductUrl({source, url: row.detailUrl});
    if (!url) continue;
    const known = Number.isInteger(row.stock) && row.stock >= 0;
    entries.push({source, value: row.price, kind: '販売価格', purchaseOnly: true, condition: '美品扱い・購入先のみ',
      conditionAccepted: true, identityVerified: true, valid: true, url, stock: row.stock,
      inventoryKnown: known, available: known && row.stock > 0 && row.available !== false,
      sourceBlocked: state.updateStatus?.unifiedMonitor?.rows?.[id]?.stopReason || null,
      updatedAt: row.observedAt, inventoryAt: row.observedAt});
  }
  return entries;
}

function calc(card) {
  if (rawReferenceSameAsPsa10Min(card)) card = { ...card, price: null, rawReferenceHeldPrice: Number(card.price), rawReferenceHoldReason: RAW_REFERENCE_PSA10_HOLD };
  const torecaPrice = Number(card.price);
  const referenceEvidence = state.priceEvidence?.cards?.[card.id]?.status || "unknown";
  const cardrushStock = state.cardrushStock[card.id] || null;
  const hareruya2Stock = state.hareruya2Stock[card.id] || null;
  const yuyuteiStock = state.yuyuteiStock[card.id] || null;
  const torecacampStock = state.torecacampStock[card.id] || null;
  const magiRow = state.magiStock[card.id];
  const magiStock = magiRow && [magiRow, ...(magiRow.alternates || [])].find(row =>
    row.state === 'A' && row.identityVerified === true && row.conditionAccepted === true
    && explorationMetrics.offerPrice({value: row.magiPrice, updatedAt: row.priceObservedAt,
      inventoryAt: row.inventoryObservedAt, available: row.available, fresh: true}) != null);
  const stock = combineShopStock(cardrushStock, hareruya2Stock, yuyuteiStock);
  const snkrListing = state.snkrListingSummary[card.id] || null;
  const rawCardrushPrice = Number(cardrushStock?.cardrushPrice);
  const cardrushPrice = rawCardrushPrice > 0 ? rawCardrushPrice : NaN;
  const rawHareruya2Price = Number(hareruya2Stock?.hareruya2Price);
  const hareruya2Price = rawHareruya2Price > 0 ? rawHareruya2Price : NaN;
  const rawYuyuteiPrice = Number(yuyuteiStock?.yuyuteiPrice);
  const yuyuteiPrice = rawYuyuteiPrice > 0 ? rawYuyuteiPrice : NaN;
  const rawTorecacampPrice = Number(torecacampStock?.torecacampPrice);
  const torecacampPrice = rawTorecacampPrice > 0 ? rawTorecacampPrice : NaN;
  const priceEntries = [
    { source: "みんトレ状態A", value: card.rawReferenceHeldPrice ?? torecaPrice, kind: referenceEvidence === "backed" ? "成約相場" : "参考価格", condition: "状態A", conditionAccepted: true, valid: !card.rawReferenceHoldReason && referenceEvidence !== "unbacked", invalidReason: card.rawReferenceHoldReason || "実売の裏付けなし・計算対象外", updatedAt: Object.hasOwn(card, "priceObservedAt") ? card.priceObservedAt : state.sourceUpdates.toreca || meta.updatedAt, url: buildTorecaCardUrl(card) },
    { source: "カードラッシュ状態A", value: cardrushPrice, kind: "販売価格", condition: "状態A", conditionAccepted: cardrushStock?.conditionAccepted !== false, conditionReason: cardrushStock?.conditionReason, updatedAt: decisionModel.shopObservation(cardrushStock || {}).priceAt, url: card.cardrushUrl, available: Number(cardrushStock?.stock) > 0 || cardrushStock?.available === true, availabilityLabel: Number(cardrushStock?.stock) > 0 || cardrushStock?.available === true ? "在庫あり" : "在庫なし・未確認", valid: !decisionModel.isSuspectedCardMismatch(cardrushStock) },
    { source: "晴れる屋2状態A", value: hareruya2Price, kind: "販売価格", condition: "状態Aまたは状態表記なし", conditionAccepted: hareruya2Stock?.conditionAccepted !== false, conditionReason: hareruya2Stock?.conditionReason, updatedAt: decisionModel.shopObservation(hareruya2Stock || {}).priceAt, url: card.hareruya2Url, available: Number(hareruya2Stock?.stock) > 0 || hareruya2Stock?.available === true, availabilityLabel: Number(hareruya2Stock?.stock) > 0 || hareruya2Stock?.available === true ? "在庫あり" : "在庫なし・未確認", valid: !decisionModel.isSuspectedCardMismatch(hareruya2Stock) },
    { source: "遊々亭状態A", value: yuyuteiPrice, kind: "販売価格", condition: "美品扱い", conditionAccepted: yuyuteiStock?.conditionAccepted !== false, updatedAt: decisionModel.shopObservation(yuyuteiStock || {}).priceAt, url: card.yuyuteiUrl, available: Number(yuyuteiStock?.stock) > 0, availabilityLabel: Number(yuyuteiStock?.stock) > 0 ? "在庫あり" : "在庫なし・未確認", valid: !decisionModel.isSuspectedCardMismatch(yuyuteiStock) },
    { source: "トレカキャンプ状態A", value: torecacampPrice, kind: "販売価格", condition: "美品扱い", conditionAccepted: torecacampStock?.conditionAccepted !== false, updatedAt: decisionModel.shopObservation(torecacampStock || {}).priceAt, url: card.torecacampUrl, available: torecacampStock?.available === true, availabilityLabel: torecacampStock?.available === true ? "在庫あり" : "在庫なし・未確認", valid: !decisionModel.isSuspectedCardMismatch(torecacampStock) && torecacampStock?.priceQuarantined !== true, invalidReason: torecacampStock?.quarantineReason || undefined },
  ];
  const shopRows = [cardrushStock, hareruya2Stock, yuyuteiStock, torecacampStock];
  const shopIds = ['cardrush', 'hareruya2', 'yuyutei', 'torecacamp', 'magi'];
  if (magiStock) {
    priceEntries.push({source: 'magi状態A', value: magiStock.magiPrice, kind: '販売価格', condition: '状態ランクA',
      conditionAccepted: true, url: magiStock.detailUrl, available: true, availabilityLabel: '在庫あり', valid: true});
    shopRows.push(magiStock);
  }
  for (let index = 1; index < priceEntries.length; index += 1) {
    const row = shopRows[index - 1] || {};
    const observed = decisionModel.shopObservation(row);
    const sourceId = shopIds[index - 1];
    const sourceStop = state.updateStatus?.priorityPriceMonitor?.sources?.[sourceId]?.stopReason || state.updateStatus?.sources?.[sourceId]?.lastError;
    Object.assign(priceEntries[index], { updatedAt: observed.priceAt, inventoryAt: observed.inventoryAt,
      stock: row.stock ?? null, inventoryKnown: typeof row.available === 'boolean' || Number.isFinite(row.stock),
      sourceBlocked: /403|認証|アクセス確認|sign.?in/i.test(sourceStop || '') ? sourceStop : null,
      identityVerified: row.identityVerified === true || Boolean(row.identityVerifiedAt) });
  }
  const priceIntegrity = priceIntegrityModel?.audit(torecaPrice, priceEntries, { asOfDate: meta.updatedAt || meta.generatedAt, now: Date.now() }) || { disputed: false };
  const priceAggregation = decisionModel.aggregatePrices(priceEntries, { asOfDate: meta.updatedAt || meta.generatedAt, staleAfterDays: 14, excludeAfterDays: 45, minRatio: 0.55, maxRatio: 1.8, clusterRatio: 1.35, divergencePct: 35 });
  priceAggregation.comparison = decisionModel.comparablePriceEvidence(priceAggregation, { now: Date.now(), divergencePct: 35 });
  // A split between a reference quote and multiple exact-card shop quotes needs manual resolution.
  const price = !priceIntegrity.disputed && priceAggregation.value > 0 ? Math.round(priceAggregation.value) : NaN;
  const psa10SummaryPrice = Number(card.snkPsa10Price);
  const psa10Audit = buildPsa10Audit(card, psa10SummaryPrice);
  const psa10 = Number(psa10Audit.adoptedPrice);
  const saleTx30d = Number(card.tv30 || 0);
  const saleTx7d = Number(card.tv7 || 0);
  const stateATx30d = card.stateATv30 == null ? null : Number(card.stateATv30);
  const stateATx7d = card.stateATv7 == null ? null : Number(card.stateATv7);
  const cardrushDrop30 = Number.isFinite(cardrushStock?.drop30) ? Number(cardrushStock.drop30) : null;
  const cardrushDrop7 = Number.isFinite(cardrushStock?.drop7) ? Number(cardrushStock.drop7) : null;
  const hareruya2Drop30 = Number.isFinite(hareruya2Stock?.drop30) ? Number(hareruya2Stock.drop30) : null;
  const hareruya2Drop7 = Number.isFinite(hareruya2Stock?.drop7) ? Number(hareruya2Stock.drop7) : null;
  const shopDrop30 = Number.isFinite(stock?.drop30) ? Number(stock.drop30) : null;
  const shopDrop7 = Number.isFinite(stock?.drop7) ? Number(stock.drop7) : null;
  const combined30 = saleTx30d + (shopDrop30 || 0);
  const combined7 = saleTx7d + (shopDrop7 || 0);
  const originalBuyback = state.shopBuybacks[card.id] || null;
  const allowedBuybackShops = Object.fromEntries(Object.entries(originalBuyback?.shops || {}).filter(([shopId, shop]) => {
    if (state.buybackStoreMode === "selected") return state.selectedBuybackStores.includes(shopId);
    return state.buybackStoreMode === "all" || (shop.fulfilment || state.buybackShops[shopId]?.fulfilment) !== "store";
  }));
  const allowedShopRows = Object.values(allowedBuybackShops);
  const buyback = originalBuyback ? { ...originalBuyback, shops: allowedBuybackShops,
    ...Object.fromEntries([7, 30, 90].map((days) => { const values = allowedShopRows.map((shop) => shop[`avg${days}`]).filter((value) => Number(value) > 0); return [`avg${days}`, values.length ? Math.round(values.reduce((sum, value) => sum + Number(value), 0) / values.length) : null]; })),
    ...Object.fromEntries([7, 30, 90].flatMap((days) => [[`total${days}`, Object.values(allowedBuybackShops).reduce((sum, shop) => sum + Number(shop[`c${days}`] || 0), 0)], [`shop${days}`, Object.values(allowedBuybackShops).filter((shop) => Number(shop[`c${days}`]) > 0).length]])) } : null;
  if (allowedShopRows.length && allowedShopRows.every((shop) => shop.c7 === null)) {
    buyback.total7 = null;
    buyback.shop7 = null;
  }
  const buyback7 = buyback ? buyback.total7 : 0;
  const buyback30 = Number(buyback?.total30 || 0);
  const buyback90 = Number(buyback?.total90 || 0);
  const buybackShopValues = Object.entries(buyback?.shops || {}).map(([shopId, shop]) => ({
    ...shop,
    shopId,
    sourceName: state.buybackShops[shopId]?.name || shopId,
  }));
  const buybackAnalysis = buildBuybackAnalysis(card, buybackShopValues, psa10);
  buybackAnalysis.referenceRows = buildBuybackAnalysis(card, Object.entries(originalBuyback?.shops || {}).map(([shopId, shop]) => ({ ...shop, shopId, sourceName: state.buybackShops[shopId]?.name || shopId })), psa10).rows;
  const trustedBuybackShopValues = buybackShopValues.filter((shop) => !shop.quarantined && buybackCardMatched(card, shop)
    && !marketModel.buybackListingWithdrawn(state.buybackShops[shop.shopId]));
  const marketStability = state.marketStability[card.id] || {
    score: null, state: "蓄積中", direction: "蓄積中", supplyState: "蓄積中",
    supportLow: null, supportHigh: null, inventoryDays: null, historyDays: 0, samples: 0,
    evidence: [], cautions: ["価格・出品・在庫履歴を蓄積中"],
  };
  const latestBuybackDate = trustedBuybackShopValues.reduce((latest, shop) => String(shop.priceDate || "") > latest ? String(shop.priceDate) : latest, "");
  const latestBuybackShops = latestBuybackDate ? trustedBuybackShopValues.filter((shop) => String(shop.priceDate || "") === latestBuybackDate) : trustedBuybackShopValues;
  const buybackAggregation = decisionModel.aggregatePrices(latestBuybackShops.map((shop, index) => ({
    source: shop.sourceName || shop.name || shop.shopName || `買取店舗${index + 1}`,
    value: Number(shop.price || 0),
  })), { minRatio: 0.55, maxRatio: 1.55, clusterRatio: 1.25 });
  const buybackPrice = buybackAggregation.value > 0 ? Math.round(buybackAggregation.value) : 0;
  const buybackBestPrice = latestBuybackShops.length ? Math.max(...latestBuybackShops.map((shop) => Number(shop.price) || 0)) : 0;
  const buybackAvg30 = Number(buyback?.avg30 || 0);
  const buybackShops = Number(buyback?.shop30 || 0);
  const psaTx30d = Number(card.p10tv30 || 0);
  const psaTx7d = Number(card.p10tv7 || 0);
  const storePriceAudit = decisionModel.storeOffers(priceEntries.concat(purchaseOnlyOffers(card)), priceAggregation);
  const currentStoreOffer = storePriceAudit.offer;
  // Keep every saved quote visible in details, including expired and undated observations.
  card = { ...card, storePriceAudit: storePriceAudit.rows, purchasePriceStatus: storePriceAudit.state,
    ...(magiStock && {magiStock}) };
  const snkrRawFlip = buildSnkrRawFlip(card, currentStoreOffer, priceIntegrity, referenceEvidence);
  const psa9Audit = buildPsa9Audit(card, price, psa10);
  const official = state.psaPopulation[card.id] || null;
  const rawPsa9Gap = rawPsa9GapModel?.evaluate({
    cardId: card.id, identity: rawPsa9GapModel.identityFromCard(card),
    raw: state.snkrRawFlipSummary[card.id], psa9Trades: card.snkPsa9Trades,
    psa9Aggregate: card.snkPsa9Price, psa10Price: psa10, psa10Rate: official?.rate,
    gradingFee: state.fee, lockDays: state.lockDays, saleFeeRate: state.saleFeeRate,
    priceConflict: Boolean(priceIntegrity.disputed || decisionModel.priceReview(priceAggregation).conflicted || referenceEvidence === "unbacked"),
  });
  if (!(price > 0) || !(psa10 > 0)) {
    const incomplete = { ...card, price, torecaPrice, referenceEvidence, priceIntegrity, cardrushPrice, hareruya2Price, yuyuteiPrice, torecacampPrice, priceAggregation, currentStoreOffer, snkrRawFlip, rawPsa9Gap, psa9Audit, psa10Audit, cardrushStock, hareruya2Stock, yuyuteiStock, torecacampStock, snkrListing, snkListings: snkrListing?.current ?? card.snkListings, psa10, psa10Net: NaN, profit: NaN, roi: NaN, futurePriceForecast: null, psaDecision: null, purchaseDecision: null, overallAssessment: null, official, saleTx30d, saleTx7d, stateATx30d, stateATx7d, psaTx30d, psaTx7d, cardrushDrop30, cardrushDrop7, hareruya2Drop30, hareruya2Drop7, shopDrop30, shopDrop7, combined30, combined7, buyback, buyback7, buyback30, buyback90, buybackPrice, buybackBestPrice, buybackAggregation, buybackAvg30, buybackShops, buybackAnalysis, marketStability };
    incomplete.dataQuality = classifyDecisionData(incomplete);
    return incomplete;
  }
  const saleMultiplier = Math.max(0, 1 - state.saleFeeRate / 100);
  const psa10Net = psa10 * saleMultiplier - state.saleExtraCost;
  const profit = psa10Net - price - state.fee;
  const roiBase = price + state.fee;
  const roi = roiBase > 0 ? (profit / roiBase) * 100 : NaN;
  const supplyLifecycle = buildSupplyLifecycle(card, official, shopDrop30, marketStability);
  const forecastBase = { ...card, price, torecaPrice, referenceEvidence, priceIntegrity, cardrushPrice, hareruya2Price, yuyuteiPrice, torecacampPrice, priceAggregation, currentStoreOffer, snkrRawFlip, rawPsa9Gap, psa9Audit, psa10Audit, cardrushStock, hareruya2Stock, yuyuteiStock, torecacampStock, snkrListing, snkListings: snkrListing?.current ?? card.snkListings, psa10, psa10Net, profit, roi, official, saleTx30d, saleTx7d, stateATx30d, stateATx7d, psaTx30d, psaTx7d, cardrushDrop30, cardrushDrop7, hareruya2Drop30, hareruya2Drop7, shopDrop30, shopDrop7, combined30, combined7, buyback, buyback7, buyback30, buyback90, buybackPrice, buybackBestPrice, buybackAggregation, buybackAvg30, buybackShops, buybackAnalysis, marketStability, supplyLifecycle };
  const futurePriceForecast = buildFuturePriceForecast(forecastBase, official, stock);
  const returnForecast = returnHorizonModel?.resolve({currentPrice:psa10,days:Number(state.lockDays),calibration:state.returnCalibration}) || null;
  const calculated = { ...forecastBase, futurePriceForecast, returnForecast };
  calculated.overallAssessment = buildOverallAssessment(calculated, official, stock);
  return finalizeCardDecision(calculated);
}

function optionalConditionText(value, unit) {
  return value == null ? '条件なし' : `${fmt.format(value)}${unit}`;
}

function parseOptionalNumber(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function purchasePsa9Ratio(card, manualPrice, purchaseKind, fee = state.fee) {
  if(manualPrice===undefined&&purchaseKind===undefined&&state.calculationBuyMode==='median'){
    manualPrice=cardEfficiency(card).purchasePrice;purchaseKind='median';
  }
  else if(manualPrice===undefined&&purchaseKind===undefined&&state.efficiencyBuy==='reference-min'){
    manualPrice=referenceBuyView(card).value;purchaseKind='reference-min';
  }
  const referenceSelection=['reference-min','median'].includes(purchaseKind);
  if (manualPrice === undefined && !referenceSelection) manualPrice = state.favoriteCosts[card.id];
  const manual = manualPrice != null && Number.isFinite(Number(manualPrice));
  const verified = card.rawPsa9Gap?.psa9;
  const psa9 = verified?.count >= 3 && verified.median > 0 ? {value:verified.median,measurementType:"actual",count:verified.count,
    updatedAt:verified.latestSaleAt,country:"jp",currency:"JPY",identityConfirmed:true} : card.psa9Audit;
  return purchaseRatioModel?.evaluate({ purchasePrice: referenceSelection ? manual ? Number(manualPrice) : null : manual ? Number(manualPrice) : card.currentStoreOffer?.value ?? card.price,
    purchaseKind: referenceSelection ? purchaseKind : purchaseKind || (manual ? "manual" : card.currentStoreOffer ? "store" : "market"), psa9,
    psa9SalePrice: psa9?.measurementType === "estimate" ? psa9.value : decisionModel.capPsa9SalePrice(psa9?.value, card.psa10),
    asOf: meta.generatedAt || meta.updatedAt, conflicted: (card.priceAggregation?.comparison || card.priceAggregation)?.conflicted || card.dataQuality?.manualReview,
    fee, saleFeeRate: state.saleFeeRate, extraCost: state.saleExtraCost }) || {ratio:null,reasons:["未取得"]};
}

function psa9RatioOptions() {
  return {aggregate:state.psa9RatioAggregate,estimate:state.psa9RatioEstimate,market:state.psa9RatioMarket,
    referenceBuy:state.efficiencyBuy==='reference-min'};
}

function psa9NonLossDisplay(metrics) {
  const value = metrics?.psa9NonLossRawPrice;
  return purchaseRatioModel.capLabel({nonLossCap:value,nonLossStatus:value == null ? "unavailable" : value < 0 ? "impossible" : value === 0 ? "zero" : "available"}, n => fmt.format(floorToStep(n,500)));
}

function purchasePsa9RatioHtml(card, manualPrice, costs = {}) {
  const row = purchasePsa9Ratio(card, manualPrice, costs.purchaseKind, costs.fee ?? state.fee);
  const cap = purchaseRatioModel.capLabel(row, value => fmt.format(value));
  const source = {actual:"国内実成約",aggregate:"国内集計値・実成約未取得",estimate:"推定値",missing:"未取得"}[row.measurementType] || "未取得";
  const usesGuide = row.purchaseKind === "current-target" || row.purchaseKind === "guide"
    || (row.purchaseKind === "reference-min" && referenceBuyView(card).kind === "guide");
  const purchaseLabel = row.purchasePrice == null ? "未取得" : usesGuide ? "上限の内訳の仕入れ目安" : cardYen(row.purchasePrice);
  return `<details class="purchase-ratio-details"><summary>仕入れ値／国内PSA9：${row.ratio == null ? "検証不能" : `${row.ratio.toFixed(1)}%`}・${escapeHtml(source)}</summary><p class="helper">${escapeHtml(row.purchaseKind === "manual" ? "手入力買値" : row.purchaseKind === "store" ? "店舗状態A価格" : row.purchaseKind==='reference-min' ? '参考買値（採用可能な最安）' : "相場参考値")} ${purchaseLabel}／国内PSA9 ${row.psa9Price > 0 ? `¥${fmt.format(row.psa9Price)}` : "未取得"}。${row.reference ? "参考値・実成約基準ではありません。" : ""}${row.circularEstimate ? "素体由来の循環推定のため割安検索には使用しません。" : ""}<br>PSA9費用込み赤字回避上限：${escapeHtml(cap)}（${escapeHtml(source)}・フリマ手数料${state.saleFeeRate}%、追加費用、鑑定費を控除）／更新日 ${escapeHtml(row.updatedAt?.slice(0,10) || "未確認")} ${escapeHtml(row.reasons.join("／"))}。比率・仮定試算は本番の仕入れ判定に反映しません。</p></details>`;
}

const searchConditionOrigins = new Map();
// URL buy-basis overrides belong to this comparison page, not the normal-page preference.
// updateUrl() later writes all parameters, so capture these once when reading the input URL.
const pageBuyBasisOverrides = new Set();
const buyBasisControlFields={calculationBuyModeInput:'legacyBuyComparisonMode',efficiencyBuyInput:'efficiencyBuy',profitSearchBasisInput:'profitSearchBasis'};
function capturePageBuyBasisOverrides(params) {
  pageBuyBasisOverrides.clear();
  if(params.has('calcBuy')||params.has('effBuy')||params.has('profitBasis'))pageBuyBasisOverrides.add('calculationBuyMode');
  if(params.has('calcBuy')||params.has('buyCompare')||params.has('effBuy')||params.has('profitBasis'))pageBuyBasisOverrides.add('legacyBuyComparisonMode');
  if(params.has('effBuy'))pageBuyBasisOverrides.add('efficiencyBuy');
  if(params.has('profitBasis'))pageBuyBasisOverrides.add('profitSearchBasis');
}
function preserveNormalBuyPreferences(next, previous) {
  for(const field of pageBuyBasisOverrides) {
    if(Object.hasOwn(previous,field))next[field]=previous[field];else delete next[field];
  }
  return next;
}
function recordBuyBasisPreferenceChange(event) {
  const field=buyBasisControlFields[event?.target?.id];
  if(field)pageBuyBasisOverrides.delete(field);
}
const conditionValue = el => el.type === 'checkbox' ? String(el.checked) : String(el.value);
function conditionBindings() {
  const bindings = new Map([['calcBuy','calculationBuyMode'],...efficiencyFields,...explorationFields].map(([param,field])=>[field+'Input',param]));
  for(const [id,param] of Object.entries({roiInput:'roi',expectedProfitFilterInput:'filterExpProfit',expectedRoiFilterInput:'filterExpRoi',
    psa9RatioMinInput:'psa9RatioMin',psa9RatioMaxInput:'psa9RatioMax',psa9RatioAggregateInput:'psa9Aggregate',psa9RatioEstimateInput:'psa9Estimate',psa9RatioMarketInput:'psa9Market',
    efficiencyIncludeReferenceInput:'effRef',observationIncludeReferenceInput:'obsRef',efficiencyBuyInput:'effBuy',efficiencyScenarioInput:'effScenario',purchaseBelowCurrentCapInput:'buyBelowCap',storeNearCapInput:'nearCap',psa9AboveGuideInput:'psa9AboveGuide',psa9CostWithin5Input:'psa9Cost5',buybackRatioReferenceInput:'bbRatioRef',marketplaceFallbackInput:'fleaFallback',stockWatchReferenceInput:'stockWatch',candidateBoundaryInput:'candidateBoundary',
    priceMinInput:'priceMin',priceMaxInput:'priceMax',psaMinInput:'psaMin',psaMaxInput:'psaMax',year2020Input:'year2020',dropGuardInput:'dropGuard'})) bindings.set(id,param);
  for(const [id,param] of Object.entries({saleTxMinInput:'tx',saleTxMaxInput:'txMax',saleTx7MinInput:'tx7',saleTx7MaxInput:'tx7Max',psaTxMinInput:'psaTx',psaTxMaxInput:'psaTxMax',psaTx7MinInput:'psaTx7',psaTx7MaxInput:'psaTx7Max',buyback7MinInput:'bb7',buyback30MinInput:'bb30',buyback90MinInput:'bb90',buybackShopsMinInput:'bbShops',purchaseLimitRatioMinInput:'buyLimitRatio',stressExpectedProfitFilterInput:'filterStressProfit',stressExpectedRoiFilterInput:'filterStressRoi',currentMarketCapMinInput:'marketCapMin',includePeriodReferenceInput:'periodReference',profitSearchBasisInput:'profitBasis',sortInput:'sort'})) bindings.set(id,param);
  for (const [id,param] of Object.entries({includeUnknownYearInput:'includeUnknownYear',diagnosticSearchInput:'diagnostic',psaRateMinInput:'psaRate',overallFilterInput:'overall',minExitLiquidityInput:'exit',minEconomicsInput:'economics',minMarketStabilityInput:'stability',minSupplyRiskInput:'supply',minFuturePriceScoreInput:'futureScore',maxFuturePriceScoreInput:'futureScoreMax',minForecastPriceInput:'forecastMin',maxForecastPriceInput:'forecastMax',minForecastDownsideInput:'downsideMin',maxForecastDownsideInput:'downsideMax',minForecastGapInput:'gapMin',maxForecastGapInput:'gapMax',forecastPhaseInput:'forecastPhase',forecastConfidenceInput:'forecastConfidence',forecastSupplyPressureInput:'forecastSupply',minForecastAgeInput:'releaseAge',forecastMaturityInput:'forecastMaturity',maxForecastMonthlyIncreaseInput:'psaGrowthMax',stockDemandInput:'stockDemand',dataQualityFilterInput:'dataQuality',goConfidenceFilterInput:'goTrust',floorStateInput:'floorState',priceDirectionInput:'priceDirection',supplyStateInput:'supplyState',minFloorScoreInput:'floorScore',storeDemandInput:'storeDemand',showSkippedInput:'showSkipped',hideThinDemandInput:'hideThin',hideReviewInput:'hideReview',fundingOnlyInput:'fundingOnly',officialOnlyInput:'officialOnly',buyback7MaxInput:'bb7Max',buyback30MaxInput:'bb30Max',buyback90MaxInput:'bb90Max',buybackPriceMinInput:'bbPriceMin',buybackPriceMaxInput:'bbPriceMax',snkrRawTx7MinInput:'snkrTx7',snkrRawTx30MinInput:'snkrTx30',snkrRawProfitMinInput:'snkrProfit',snkrRawRoiMinInput:'snkrRoi',snkrRawPurchaseMaxInput:'snkrBuyMax',snkrRawReleaseMonthsInput:'snkrMonths'})) bindings.set(id,param);
  for (const [id,param] of Object.entries({feeInput:'fee',psaPlanInput:'psaPlan',ccMemberInput:'ccMember',ccCardsInput:'ccCards',lockDaysInput:'lock',saleFeeRateInput:'sellFee',saleExtraCostInput:'extraCost',exitPolicyInput:'exitPolicy',buybackStoreModeInput:'buybackStores',selectedBuybackStoresInput:'selectedStores',buybackDeductionRateInput:'buybackDeduction',storeTravelCostInput:'storeTravel',catalogScopeInput:'catalog',currentMarketSearchKindInput:'marketSearch',psaCapitalInput:'cap',lockedCapitalInput:'locked',gradingReserveInput:'reserve',submissionCountInput:'batch',maxCapitalShareInput:'maxShare',minExpectedProfitInput:'expProfit',minExpectedRoiInput:'expRoi',minAnnualEfficiencyInput:'annual'})) bindings.set(id,param);
  return bindings;
}
function searchConditionElements() {
  return [...document.querySelectorAll('.search-settings input, .search-settings select'), els.sortInput].filter(Boolean);
}

function captureConditionOrigins(defaults, restored) {
  const params = new URLSearchParams(explorationMetrics.migrateObservationSettings(Object.fromEntries(new URL(window.location.href).searchParams),true).value);
  let saved={};try{saved=JSON.parse(localStorage.getItem(QUICK_FILTER_STORAGE_KEY)||'{}');}catch{}
  const bindings = conditionBindings();
  for(const el of searchConditionElements()) {
    const value=conditionValue(el),urlSpecified=params.has(bindings.get(el.id));
    const stored=Object.hasOwn(saved,el.id.replace(/Input$/,'')) || Object.hasOwn(saved,({roiInput:'minRoi',saleTxMinInput:'minSaleTx',psaMaxInput:'maxPsa10',expectedProfitFilterInput:'minExpectedProfitFilter',expectedRoiFilterInput:'minExpectedRoiFilter',stressExpectedProfitFilterInput:'minStressExpectedProfitFilter',stressExpectedRoiFilterInput:'minStressExpectedRoiFilter',purchaseLimitRatioMinInput:'minPurchaseLimitRatio'})[el.id] || '');
    searchConditionOrigins.set(el.id,{value,origin:urlSpecified||value!==restored.get(el.id)?'URL指定':!urlOnlySearch()&&(stored||restored.get(el.id)!==defaults.get(el.id))?'保存追加':'初期・詳細設定'});
  }
}
const EFFICIENCY_BASIS_MIGRATION_KEY=QUICK_FILTER_STORAGE_KEY+':median-basis-v1';
function migrateObservationControls(input, url = false) {
  const result=explorationMetrics.migrateObservationSettings(input,url);
  if(result.changed) {
    try {
      const key=QUICK_FILTER_STORAGE_KEY+':observation-90-to-75-v1';
      const archive=JSON.parse(localStorage.getItem(key)||'{}');
      if(!archive[url?'url':'saved']) archive[url?'url':'saved']={at:new Date().toISOString(),previous:input};
      localStorage.setItem(key,JSON.stringify(archive));
    } catch { /* Storage denial must not block searching. */ }
    const notice=document.getElementById('observationPeriodMigrationNotice');
    if(notice) {notice.hidden=false;notice.textContent='旧90日観測条件の数値を75日条件へ引継ぎました。旧設定は端末内に退避。75暦日の原票で再集計し、91日予測・返却日数・取得元独自90日統計は変更しません。';}
  }
  return result;
}
function restoreQuickFilters(sourceUrl = new URL(window.location.href), migrate = !globalThis.PokekaSync?.received(QUICK_FILTER_STORAGE_KEY)) {
  if (urlOnlySearch()) return;
  try {
    const migration=migrateObservationControls(JSON.parse(localStorage.getItem(QUICK_FILTER_STORAGE_KEY) || "{}"));
    const saved = migration.value;
    const url = new URL(sourceUrl);
    const savedGuide=normalizeGuideMode(saved.guideMode);
    if(!url.searchParams.has('guide')&&savedGuide)state.guideMode=savedGuide;
    if(migrate&&saved.guideMode==='70'){
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':guide70-before80',JSON.stringify({at:new Date().toISOString(),guideMode:'70'}));
      saved.guideMode='80';localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
    }
    for(const [param,field,id] of [['filterStressProfit','minStressExpectedProfitFilter','stressExpectedProfitFilterInput'],['filterStressRoi','minStressExpectedRoiFilter','stressExpectedRoiFilterInput'],['tx','minSaleTx','saleTxMinInput'],['psaMax','maxPsa10','psaMaxInput']]) if(!url.searchParams.has(param) && Object.hasOwn(saved,field)) document.getElementById(id).value=saved[field] ?? '';
    if (!url.searchParams.has('preset') && !url.searchParams.has('riskMode')) state.purchaseMode = quickSearchMode(saved.purchaseMode);
    if(migrate&&migration.changed) localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
    const dropGuardInput = document.getElementById("dropGuardInput");
    if (dropGuardInput && !url.searchParams.has("dropGuard")) dropGuardInput.value = dropGuardMode(saved.dropGuard);
    // Buy basis only: preserve every other saved filter and the pre-migration copy.
    if(migrate && Object.keys(saved).length && !localStorage.getItem(QUICK_FILTER_STORAGE_KEY+':median-main-v1')) {
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':before-median-main-v1',JSON.stringify(saved));
      saved.calculationBuyMode='median';
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':median-main-v1','1');
    }
    // Repair preferences polluted by browsing an old URL before comparison isolation existed.
    // Archive the exact prior record and migrate only the main buy basis, once.
    if(migrate&&Object.keys(saved).length&&!localStorage.getItem(QUICK_FILTER_STORAGE_KEY+':url-buy-isolation-v1')) {
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':before-url-buy-isolation-v1',JSON.stringify(saved));
      saved.calculationBuyMode='median';
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':url-buy-isolation-v1','1');
    }
    if(migrate&&Object.keys(saved).length&&!localStorage.getItem(QUICK_FILTER_STORAGE_KEY+':main-median-all-urls-v2')) {
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':before-main-median-all-urls-v2',JSON.stringify(saved));
      saved.calculationBuyMode='median';
      saved.legacyBuyComparisonMode ||= 'median';
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
      localStorage.setItem(QUICK_FILTER_STORAGE_KEY+':main-median-all-urls-v2','1');
    }
    if(!url.searchParams.has('calcBuy')&&!url.searchParams.has('buyCompare') && Object.keys(saved).length) {
      const control=document.getElementById('calculationBuyModeInput');if(control)control.value=saved.legacyBuyComparisonMode||'median';
    }
    url.search=new URLSearchParams(migrateObservationControls(Object.fromEntries(url.searchParams),true).value).toString();
    if(migrate&&!url.searchParams.has('effBuy')&&!localStorage.getItem(EFFICIENCY_BASIS_MIGRATION_KEY)) {
      const migrate=!url.searchParams.has('effBuy')&&saved.efficiencyBuy==='auto';
      localStorage.setItem(EFFICIENCY_BASIS_MIGRATION_KEY,JSON.stringify({version:1,at:new Date().toISOString(),
        status:migrate?'migrated-explicit-median':'explicit-choice-retained',previous:migrate?saved:null}));
      if(migrate) {
        saved.efficiencyBuy='median';
        localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
        const notice=document.getElementById('efficiencyBuyMigrationNotice');
        if(notice)notice.textContent='依頼に基づき保存済み買値をautoから明示的な中央値へ移行しました。旧設定は端末内に退避。他の条件は保持し、この選択から旧autoへ戻せます。中央値で買える保証や購入GOではありません。';
      }
    }
    if (!url.searchParams.has('obsRef') && typeof saved.observationIncludeReference === 'boolean') document.getElementById('observationIncludeReferenceInput').checked = saved.observationIncludeReference;
    if (!url.searchParams.has('effRef') && Object.hasOwn(saved,'efficiencyIncludeReference')) document.getElementById('efficiencyIncludeReferenceInput').checked = saved.efficiencyIncludeReference === true;
    for (const [param,field] of efficiencyFields) if (!url.searchParams.has(param) && Object.hasOwn(saved,field)) document.getElementById(field+'Input').value = saved[field] ?? '';
    for (const [param,field] of [['effBuy','efficiencyBuy'],['effScenario','efficiencyScenario']]) if (!url.searchParams.has(param) && saved[field]) document.getElementById(field+'Input').value = saved[field];
    for (const [param,field] of explorationFields) {
      const input = document.getElementById(field + 'Input');
      if (input && !url.searchParams.has(param) && Object.hasOwn(saved,field)) input.value = saved[field] ?? '';
    }
    for (const [param, field, id] of [["marketCapMin","currentMarketCapMin","currentMarketCapMinInput"],["marketBuy","currentMarketManualPrice","currentMarketManualPriceInput"]]) {
      if (!url.searchParams.has(param) && saved[field] != null) document.getElementById(id).value = String(saved[field]);
    }
    if (!url.searchParams.has("profitBasis") && ["auto", "limit", "store", "current", "current-cap", "current-target"].includes(saved.profitSearchBasis)) document.getElementById("profitSearchBasisInput").value = saved.profitSearchBasis;
    if (!url.searchParams.has("buyBelowCap") && typeof saved.purchaseBelowCurrentCap === "boolean") document.getElementById("purchaseBelowCurrentCapInput").checked = saved.purchaseBelowCurrentCap;
    // 店頭向け is not restored from saved settings: a bookmark without nearCap=1 must open with the switch off,
    // even after a store bookmark was used on this device.
    if (!url.searchParams.has("psa9Cost5") && typeof saved.psa9CostWithin5 === "boolean") document.getElementById("psa9CostWithin5Input").checked = saved.psa9CostWithin5;
    if (!url.searchParams.has("bbRatioRef") && typeof saved.buybackRatioReference === "boolean") document.getElementById("buybackRatioReferenceInput").checked = saved.buybackRatioReference;
    if (!url.searchParams.has("fleaFallback") && typeof saved.marketplaceFallback === "boolean" && document.getElementById("marketplaceFallbackInput")) document.getElementById("marketplaceFallbackInput").checked = saved.marketplaceFallback;
    if (plainSearchUrl(sourceUrl) && document.getElementById("marketplaceFallbackInput")) document.getElementById("marketplaceFallbackInput").checked = fleaFallbackSetting(sourceUrl, saved);
    if (document.getElementById("singleShopBuyInput")) document.getElementById("singleShopBuyInput").checked = singleShopSetting(sourceUrl, saved);
    if (!url.searchParams.has("stockWatch") && typeof saved.stockWatchReference === "boolean" && document.getElementById("stockWatchReferenceInput")) document.getElementById("stockWatchReferenceInput").checked = saved.stockWatchReference;
    if (!url.searchParams.has("candidateBoundary") && typeof saved.candidateBoundary === "boolean" && document.getElementById("candidateBoundaryInput")) document.getElementById("candidateBoundaryInput").checked = saved.candidateBoundary;
    if (!url.searchParams.has("psa9AboveGuide") && typeof saved.psa9AboveGuide === "boolean") document.getElementById("psa9AboveGuideInput").checked = saved.psa9AboveGuide;
    if (!url.searchParams.has("periodReference") && typeof saved.includePeriodReference === "boolean") document.getElementById("includePeriodReferenceInput").checked = saved.includePeriodReference;
    for (const [parameter, field, el] of [["filterExpProfit", "minExpectedProfitFilter", els.expectedProfitFilterInput], ["filterExpRoi", "minExpectedRoiFilter", els.expectedRoiFilterInput]]) {
      if (!url.searchParams.has(parameter) && Object.hasOwn(saved, field)) el.value = saved[field] == null ? "" : String(saved[field]);
    }
    for (const [key, field] of [["expProfit", "minExpectedProfit"], ["expRoi", "minExpectedRoi"], ["annual", "minAnnualEfficiency"], ["psa9RatioMin", "psa9RatioMin"], ["psa9RatioMax", "psa9RatioMax"]]) {
      const element = els[`${field}Input`];
      if (!url.searchParams.has(key) && element && saved[field] != null && Number.isFinite(Number(saved[field]))) element.value = String(saved[field]);
    }
    for (const [key, field] of [["psa9Aggregate", "psa9RatioAggregate"], ["psa9Estimate", "psa9RatioEstimate"], ["psa9Market", "psa9RatioMarket"]]) {
      if (!url.searchParams.has(key) && !url.searchParams.has("psa9RatioRef")) els[`${field}Input`].checked = saved[field] ?? saved.psa9RatioReference ?? false;
    }
    if (!url.searchParams.has("year2020")) els.year2020Input.checked = saved.year2020Only === true;
    if (!url.searchParams.has("includeUnknownYear")) els.includeUnknownYearInput.checked = saved.includeUnknownYear === true;
    // A shared or bookmarked URL always wins over this device's last-used values.
    if (!url.searchParams.has("marketSearch") && ["cap","purchase"].includes(saved.currentMarketSearchKind)) document.getElementById("currentMarketSearchKindInput").value = saved.currentMarketSearchKind;
    if (!url.searchParams.has("roi") && Object.hasOwn(saved,"minRoi") && (saved.minRoi == null || Number.isFinite(Number(saved.minRoi)))) {
      els.roiInput.value = saved.minRoi == null ? "" : String(saved.minRoi);
    }
    if (!url.searchParams.has("buyLimitRatio") && saved.minPurchaseLimitRatio != null && Number.isFinite(Number(saved.minPurchaseLimitRatio))) {
      els.purchaseLimitRatioMinInput.value = String(saved.minPurchaseLimitRatio);
    }
  } catch {
    // Private browsing or disabled local storage should not stop the page.
  }
}

function persistExplicitSearchSettings() {
  if (urlOnlySearch()) return;
  try {
    const params=new URLSearchParams(migrateObservationControls(Object.fromEntries(new URL(window.location.href).searchParams),true).value);
    const saved=JSON.parse(localStorage.getItem(QUICK_FILTER_STORAGE_KEY)||'{}');
    const fields=[...efficiencyFields.map(([p,f])=>[p,f,f+'Input','number']),
      ...explorationFields.map(([p,f])=>[p,f,f+'Input','number']),
      ['roi','minRoi','roiInput','number'],['filterExpProfit','minExpectedProfitFilter','expectedProfitFilterInput','number'],
      ['filterExpRoi','minExpectedRoiFilter','expectedRoiFilterInput','number'],
      ['effRef','efficiencyIncludeReference','efficiencyIncludeReferenceInput','boolean'],
      ['obsRef','observationIncludeReference','observationIncludeReferenceInput','boolean'],
      ['psa9AboveGuide','psa9AboveGuide','psa9AboveGuideInput','boolean'],
      ['psa9Cost5','psa9CostWithin5','psa9CostWithin5Input','boolean'],
      ['bbRatioRef','buybackRatioReference','buybackRatioReferenceInput','boolean'],
      ['fleaFallback','marketplaceFallback','marketplaceFallbackInput','boolean'],
      ['oneShopBuy','singleShopBuy','singleShopBuyInput','boolean'],
      ['stockWatch','stockWatchReference','stockWatchReferenceInput','boolean'],
      ['candidateBoundary','candidateBoundary','candidateBoundaryInput','boolean'],
      ['dropGuard','dropGuard','dropGuardInput','string'],
      ['calcBuy','calculationBuyMode','calculationBuyModeInput','string'],
      ['profitBasis','profitSearchBasis','profitSearchBasisInput','string'],
      ['effBuy','efficiencyBuy','efficiencyBuyInput','string'],['effScenario','efficiencyScenario','efficiencyScenarioInput','string']];
    let changed=false;
    for(const [param,field,id,type]of fields) {
      const input=document.getElementById(id);
      if(!params.has(param)||!input||pageBuyBasisOverrides.has(field))continue;
      saved[field]=type==='boolean'?input.checked:type==='number'?parseOptionalNumber(input.value):input.value;
      changed=true;
    }
    // Persist only explicit URL choices before awaiting data; an early close must not revive old filters.
    if(changed)localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(saved));
  } catch { /* Storage restrictions do not alter the visible search conditions. */ }
}

function saveQuickFilters(share = true) {
  if (urlOnlySearch()) return;
  try {
    let previous={};
    try {const stored=JSON.parse(localStorage.getItem(QUICK_FILTER_STORAGE_KEY)||'{}');if(stored&&typeof stored==='object'&&!Array.isArray(stored))previous=stored;}catch{}
    const preferences={...previous,
      purchaseMode: quickSearchMode(state.purchaseMode),
      specifiedImplicitInputs: state.specifiedImplicitInputs || [],
      minSaleTx:state.minSaleTx,maxPsa10:state.maxPsa10,
      minStressExpectedProfitFilter:state.minStressExpectedProfitFilter,minStressExpectedRoiFilter:state.minStressExpectedRoiFilter,
      minRoi: state.minRoi,
      observationIncludeReference: state.observationIncludeReference,
      efficiencyIncludeReference: state.efficiencyIncludeReference,
      ...Object.fromEntries([...efficiencyFields.map(([,field])=>[field,state[field]]),['efficiencyBuy',state.efficiencyBuy],['efficiencyScenario',state.efficiencyScenario]]),
      currentMarketSearchKind: state.currentMarketSearchKind,
      currentMarketCapMin: state.currentMarketCapMin, currentMarketManualPrice: state.currentMarketManualPrice,
      calculationBuyMode:state.calculationBuyMode,legacyBuyComparisonMode:state.legacyBuyComparisonMode,profitSearchBasis: state.profitSearchBasis, includePeriodReference: state.includePeriodReference,
      purchaseBelowCurrentCap: state.purchaseBelowCurrentCap, storeNearCap: state.storeNearCap, psa9AboveGuide:state.psa9AboveGuide,psa9CostWithin5:state.psa9CostWithin5,buybackRatioReference:state.buybackRatioReference,marketplaceFallback:state.marketplaceFallback,singleShopBuy:state.singleShopBuy,
      ...(singleShopChoice === null ? {} : {singleShopBuyChosen: singleShopChoice}),
      ...(fleaFallbackChoice === null ? {} : {marketplaceFallbackChosen: fleaFallbackChoice}),
      stockWatchReference: state.stockWatchReference,
      candidateBoundary: state.candidateBoundary,
      dropGuard: state.dropGuard,
      ...Object.fromEntries(explorationFields.map(([,field])=>[field,state[field] ?? null])),
      minExpectedProfitFilter: state.minExpectedProfitFilter, minExpectedRoiFilter: state.minExpectedRoiFilter,
      minPurchaseLimitRatio: state.minPurchaseLimitRatio,
      year2020Only: state.year2020Only,
      includeUnknownYear: state.includeUnknownYear,
      minExpectedProfit: state.minExpectedProfit, minExpectedRoi: state.minExpectedRoi, minAnnualEfficiency: state.minAnnualEfficiency,
      psa9RatioMin: state.psa9RatioMin, psa9RatioMax: state.psa9RatioMax,
      psa9RatioAggregate:state.psa9RatioAggregate,psa9RatioEstimate:state.psa9RatioEstimate,psa9RatioMarket:state.psa9RatioMarket,
    };
    localStorage.setItem(QUICK_FILTER_STORAGE_KEY,JSON.stringify(preserveNormalBuyPreferences(preferences,previous)));
    if (share) globalThis.PokekaSync?.changed(QUICK_FILTER_STORAGE_KEY);
  } catch {
    // The current in-memory filter remains usable even if browser storage fails.
  }
}

function operationalSettings() {
  return {
    fee: state.fee, saleFeeRate: state.saleFeeRate, saleExtraCost: state.saleExtraCost,
    buybackDeductionRate: state.buybackDeductionRate, minExpectedProfit: state.minExpectedProfit,
    minExpectedRoi: state.minExpectedRoi, minAnnualEfficiency: state.minAnnualEfficiency,
    lockDays: state.lockDays, capital: state.psaCapital, lockedCapital: state.lockedCapital,
    ...(state.floorCalibration && { floorModelVersion: state.floorCalibration.version, sellDays: state.efficiencySaleDays,
      floorHorizonDays: floorCalibrationForPlan()?.horizonDays }),
    gradingReserve: state.gradingReserve, submissionCount: state.submissionCount,
    maxCapitalShare: state.maxCapitalShare, exitPolicy: state.exitPolicy,
    buybackStoreMode: state.buybackStoreMode, selectedBuybackStores: [...state.selectedBuybackStores].sort().join(","), storeTravelCost: state.storeTravelCost,
    purchaseMode: state.purchaseMode === 'specified' ? 'combined' : state.purchaseMode === "current-market" ? "normal" : state.purchaseMode, guideMode: state.guideMode,
  };
}

function sharedOperationalSettingsMatch() {
  return oncePerPass('shared-limit-settings', compareSharedOperationalSettings);
}
function compareSharedOperationalSettings() {
  const shared = state.operationalLimitHistory;
  const current = operationalSettings();
  const previousSettings = { buybackStoreMode: "mail", selectedBuybackStores: "", storeTravelCost: 0, ...shared?.settings };
  if (Array.isArray(previousSettings.selectedBuybackStores)) previousSettings.selectedBuybackStores = [...previousSettings.selectedBuybackStores].sort().join(",");
  return shared?.modelVersion === decisionModel.MODEL_VERSION
    && Object.keys(current).every((key) => previousSettings[key] === current[key]);
}

function operationalHistory(cardId, condition) {
  if (!sharedOperationalSettingsMatch()) return [];
  const {cards, comparableFrom} = state.operationalLimitHistory;
  const rows = cards?.[String(cardId)]?.[condition];
  return Array.isArray(rows) ? rows.filter(row => !comparableFrom || row.date >= comparableFrom) : [];
}

function limitSignals(card, scenario) {
  return {
    marketPrice: Math.round(Number(card.price || 0)),
    fee: Math.round(Number(state.fee || 0)),
    saleFeeRate: Number(state.saleFeeRate || 0),
    targetProfit: Math.round(Number(state.minExpectedProfit || 0)),
    hitRate: Number(scenario.hitRate || 0),
    forecastPrice: Math.round(Number(scenario.modelInput?.forecastPrice || 0)),
    stressPrice: Math.round(Number(scenario.stressForecastPrice || 0)),
    ...(card.futurePriceForecast?.floorLearning && { forecastHorizonDays: card.futurePriceForecast.horizonDays }),
    capitalMax: Math.round(Number(scenario.capitalMaxPrice || 0)),
  };
}

function limitChangeDrivers(previous, current) {
  if (!previous?.signals) return ["履歴蓄積中"];
  const labels = {
    marketPrice: "相場変化", fee: "鑑定料", saleFeeRate: "手数料", targetProfit: "目標利益",
    hitRate: "PSA10率", forecastPrice: "弱気・中央予測", stressPrice: "供給ストレス", capitalMax: "資金上限",
  };
  return Object.keys(labels)
    .filter((key) => Math.abs(Number(previous.signals[key] || 0) - Number(current[key] || 0)) > (key === "saleFeeRate" || key === "hitRate" ? 0.05 : 1))
    .map((key) => labels[key]);
}

function hasMaterialLimitSignalChange(previous, current) {
  if (!previous?.signals) return true;
  const relativeChanged = (key, thresholdPct = 10) => {
    const before = Number(previous.signals[key]);
    const after = Number(current[key]);
    if (!Number.isFinite(before) || !Number.isFinite(after)) return before !== after;
    if (before === 0) return after !== 0;
    return Math.abs(after - before) / Math.abs(before) * 100 >= thresholdPct;
  };
  return relativeChanged("marketPrice", 10)
    || relativeChanged("forecastPrice", 10)
    || relativeChanged("stressPrice", 10)
    || relativeChanged("capitalMax", 10)
    || Math.abs(Number(previous.signals.hitRate || 0) - Number(current.hitRate || 0)) >= 5
    || Math.abs(Number(previous.signals.fee || 0) - Number(current.fee || 0)) >= 500
    || Math.abs(Number(previous.signals.saleFeeRate || 0) - Number(current.saleFeeRate || 0)) >= 0.5
    || Math.abs(Number(previous.signals.targetProfit || 0) - Number(current.targetProfit || 0)) >= 500;
}

async function fetchJsonMaybe(url, { detail = false, affectsCalculation = true, catalogChunk = false } = {}) {
  const original = String(url).replace(/^\.\//, "");
  const optionalTradeAudit = !affectsCalculation && original === "data/domestic-trade-source-audit.json";
  const optionalMagiReference = !affectsCalculation && ["data/magi-psa10-reference.json", "data/shinsoku-psa9-reference.json", "data/psa10-stand-in.json"].includes(original);
  const recoverySearchConfig = original === "data/drop-guard-recovery-recent.json";
  const optionalSearchConfig = !affectsCalculation && (recoverySearchConfig
    || ["data/challenge-tier-config.json", "data/drop-guard-thresholds.json"].includes(original));
  // Callers cannot opt real financial inputs out of cache invalidation.
  const displayOnly = /^data\/(?:overseas-glance\/|psa-pop-glance\/|psa-pop-recovered\/|psa-history\/|raw-condition-reference\/|price-dynamics\/|psa10-rate-reference\.json$|mintore-listing-summary\.json$|psa-verified-spec-links\.json$|link-coverage\.json$|previous-qualified-reference\.json$)/.test(original);
  const file = !detail && uiDataManifest?.aliases?.[original] || original;
  const cacheKey = `${uiDataManifest?.revision || "legacy"}:${file}`;
  if (uiFetchCache.has(cacheKey)) return uiFetchCache.get(cacheKey);
  const request = (async () => {
  let transportFailed = true;
  try {
    const start = performance.now();
    const expected = uiDataManifest?.hashes?.[file];
    if ((optionalTradeAudit || recoverySearchConfig) && !expected) return null;
    const res = await fetch(`./${file}${expected ? `?v=${expected}` : ""}`, { cache: expected ? "default" : "no-store" });
    if (!res.ok) {
      if (expected) throw new Error(`同じ公開版のデータ取得失敗: ${file} HTTP ${res.status}`);
      return null;
    }
    const text = await res.text();
    transportFailed = false;
    const networkMs = performance.now() - start;
    const verifyStart = performance.now();
    const raw = new TextEncoder().encode(text);
    if (expected) {
      const canonical = text.includes("\r\n") ? new TextEncoder().encode(text.replace(/\r\n/g, "\n")) : raw;
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", canonical))].map(v => v.toString(16).padStart(2, "0")).join("");
      if (digest !== expected) throw new Error(`公開版が切り替わりました。再読込してください: ${file}`);
    }
    const verifyMs = performance.now() - verifyStart;
    const parseStart = performance.now();
    const parsed = JSON.parse(text);
    const jsonParseMs = performance.now() - parseStart;
    const decodeStart = performance.now();
    const payload = window.UiDataCodec ? await window.UiDataCodec.decodeAsync(parsed) : parsed;
    const resource = performance.getEntriesByName(res.url).at(-1);
    uiLoadMetrics.push({ file, bytes: raw.byteLength, networkMs, verifyMs, jsonParseMs, decodeMs: performance.now() - decodeStart,
      transferBytes: resource?.transferSize ?? null, compressedBodyBytes: resource?.encodedBodySize ?? null,
      expandedBodyBytes: resource?.decodedBodySize ?? null });
    if (!optionalTradeAudit && !optionalSearchConfig && !optionalMagiReference && (affectsCalculation || !displayOnly)) loadedDataRevision++;
    return payload;
  } catch (error) {
    if (!optionalTradeAudit && !optionalSearchConfig && !optionalMagiReference && uiDataManifest?.hashes?.[file] && !(catalogChunk && transportFailed)) {
      uiDataInvalid = true;
      uiDataError ||= error;
      failSearch(uiDataError);
      if (els.catalogCoverageSummary) els.catalogCoverageSummary.textContent = `${error.message}（異なる版を混在させず停止）`;
      console.error(error);
    }
    return null;
  }
  })();
  uiFetchCache.set(cacheKey, request);
  if (catalogChunk) void request.then(payload => {
    if (payload === null && uiFetchCache.get(cacheKey) === request) uiFetchCache.delete(cacheKey);
  });
  return request;
}

async function loadDeferredAudits(element) {
  if(element===els.linkCoverageDetails&&!state.linkCoverage) {
    state.linkCoverage=await fetchJsonMaybe('./data/link-coverage.json',{affectsCalculation:false});
  }
  if(element===els.shopRateSummary&&!state.storeWideRatios) {
    state.storeWideRatios=await fetchJsonMaybe('./data/store-buyback-ratios.json',{detail:true,affectsCalculation:false});
    renderStoreWideRatios();
  }
  const fields = { updateHistory: "update-history", candidateDailyAudit: "candidate-daily-audit",
    candidateAvailabilityAudit: "candidate-availability-audit", marketBacktest: "market-backtest-summary",
    modernHighRarityAudit: "modern-high-rarity-audit", uiImprovementAudit: "ui-improvement-audit" };
  const wanted = element === els.marketBacktestSummary ? ['marketBacktest']
    : element === els.dataFreshness ? ['updateHistory','candidateDailyAudit','candidateAvailabilityAudit','modernHighRarityAudit','uiImprovementAudit'] : [];
  for (const key of wanted) if (!state[key]) state[key] = await fetchJsonMaybe(`./data/${fields[key]}.json`);
}

function pokedataShardFilesForCardIds(cardIds) {
  const wanted = new Set((cardIds || []).map(String));
  if (!wanted.size) return [];
  return (state.pokedataManifest?.sets || [])
    .filter((entry) => (entry.localCardIds || []).some((id) => wanted.has(String(id))))
    .map((entry) => entry.file)
    .filter(Boolean);
}

async function loadPokedataShard(file, { audit = false } = {}) {
  if (!file) return false;
  let payload = state.pokedataShardPayloads[file] || null;
  if (!payload && !state.pokedataLoadingFiles.has(file) && !state.pokedataFailedFiles.has(file)) {
    state.pokedataLoadingFiles.add(file);
    try {
      payload = await fetchJsonMaybe(`./${String(file).replace(/^\.?\//, "")}`);
      if (!payload) {
        state.pokedataFailedFiles.add(file);
        return false;
      }
      state.pokedataShardPayloads[file] = payload;
      state.pokedataLoadedFiles.add(file);
      Object.assign(state.pokedataSummary, payload.cards || {});
    } finally {
      state.pokedataLoadingFiles.delete(file);
    }
  }
  if (audit && payload) {
    state.pokedataAuditSetFile = file;
    state.pokedataAuditRecords = payload.linkageRecords || [];
  }
  return Boolean(payload);
}

async function ensurePokedataForCardIds(cardIds) {
  if(state.pokedataManifest?.publicationStatus==='permission-wait')return;
  const pendingFiles = pokedataShardFilesForCardIds(cardIds)
    .filter((file) => !state.pokedataLoadedFiles.has(file) && !state.pokedataFailedFiles.has(file));
  if (!pendingFiles.length) return false;
  const loaded = await Promise.all(pendingFiles.map((file) => loadPokedataShard(file)));
  if (loaded.some(Boolean) && !state.marketResearch?.comparisons) {
    const details = await fetchJsonMaybe("./data/market-research-summary.json", { detail: true });
    if (details && state.marketResearch) state.marketResearch.comparisons = details.comparisons;
  }
  return loaded.some(Boolean);
}

function mergeCatalogCards(rows) {
  const byId = new Map(state.cards.map((card) => [String(card.id), card]));
  for (const card of rows || []) byId.set(String(card.id), card);
  state.cards = [...byId.values()];
}

const catalogChunkRequests = new Map();
async function loadCatalogChunk(chunkNumber) {
  const key = Number(chunkNumber);
  if (!Number.isInteger(key) || state.catalogLoadedChunks.has(key)) return false;
  const requestKey = `${uiDataManifest?.revision || 'legacy'}:${key}`;
  if(catalogChunkRequests.has(requestKey))return catalogChunkRequests.get(requestKey);
  const file = state.catalogManifest?.files?.[key]?.file;
  if (!file) return false;
  const request=(async()=>{
  state.catalogLoadingChunks.add(key);
  try {
    const payload = await fetchJsonMaybe(`./${String(file).replace(/^\.\//, "")}`, { catalogChunk: true });
    if (!Array.isArray(payload)) throw new Error('対象カードの分割データを取得できません：' + file);
    mergeCatalogCards(payload);
    state.catalogLoadedChunks.add(key);
    return true;
  } finally {
    state.catalogLoadingChunks.delete(key);
  }
  })();
  catalogChunkRequests.set(requestKey,request);
  try{return await request;}finally{catalogChunkRequests.delete(requestKey);}
}

function catalogIndexMatches(scope, query = "", lookup = false) {
  const statusMatches = (entry) => {
    const statusMatch = scope === "all"
      || scope === "new" && (entry.siteNew || entry.isNew)
      || scope === "recent" && entry.recentRelease
      || scope === "relisted" && entry.relisted
      || scope === "completing" && entry.status === "データ補完中"
      || scope === "shortage" && entry.status === "データ不足"
      || scope === "analysis" && entry.status === "分析可能";
    return statusMatch;
  };
  if (!query) return state.catalogIndex.filter((entry) => statusMatches(entry) && !isForeignEdition(entry));
  if (lookup && !compactSearch(query)) {
    state.searchRankById = new Map();
    return [];
  }
  // Search must load matching cards even when the current catalog scope omits incomplete ones.
  if (searchIndexModel && state.searchIndex.length) {
    const catalogById = new Map(state.catalogIndex.map((entry) => [String(entry.id), entry]));
    const matches = searchIndexModel.search(state.searchIndex, query, { limit: lookup ? Infinity : 250 })
      .map((entry) => catalogById.get(String(entry.id)) || { id: entry.id, chunk: entry.c })
      .filter((entry) => !isForeignEdition(entry));
    state.searchRankById = new Map(matches.map((entry, index) => [String(entry.id), index]));
    // Count all matches without increasing the existing shard requests.
    return lookup ? matches.slice(0, 250) : matches;
  }
  const queryKey = compactSearch(query);
  const matches = state.catalogIndex.filter((entry) => compactSearch(`${entry.name || ""} ${entry.model || ""} ${entry.setCode || ""} ${entry.cardNumber || ""} ${entry.id || ""}`).includes(queryKey) && !isForeignEdition(entry));
  state.searchRankById = new Map(matches.map((entry, index) => [String(entry.id), index]));
  return matches;
}

// Owner 2026-12-24: 英語版 and other foreign editions are left out of search and lists. Their data stays, and a
// direct link to one still opens. Two 台湾版 rows are stored as Japanese, so the name is read as well. 【日本語版】
// must not match. 54 rows numbered like [236/204•JA•14] are Disney Lorcana, not Pokemon, and are left out too.
function isForeignEdition(card) {
  const name = card?.name || "";
  return Boolean(card?.language && card.language !== "ja") || /【[^】]*(?:台湾版|海外版|(?<!日本)語版)[^】]*】/.test(name) || /•[A-Z]{2}•\d/.test(name);
}

async function loadCatalogEntries(entries, { query = false } = {}) {
  const chunks = [...new Set((entries || []).map((entry) => Number(entry.chunk)).filter(Number.isInteger))]
    .filter((chunk) => !state.catalogLoadedChunks.has(chunk));
  let changed = false;
  if (!chunks.length) return changed;
  if (!query) {
    searchRuntime.pending++;
    searchResultStatus('loading');
  }
  try {
    for (let offset = 0; offset < chunks.length; offset += 6) {
      const loaded = await Promise.allSettled(chunks.slice(offset, offset + 6).map(loadCatalogChunk));
      const failed = loaded.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      changed ||= loaded.some(result => result.value);
    }
    if (uiDataInvalid) throw uiDataError || new Error('公開データの版不一致。再読込してください。');
    return changed;
  } finally {
    if (!query) searchRuntime.pending--;
  }
}

// Opened for a name search: the name index arrives first, so a card can be found while the calculation inputs are still
// on the way. Names only, in the same order and count as the result; dropped once the first calculated result is drawn.
let earlyNameIndex = null;
function renderEarlyNames() {
  if (!earlyNameIndex || uiDataInvalid || searchRuntime.bootError) return;
  const query = els.qInput.value.trim(); // state.q is filled only when the first calculation starts
  if (!siteLookupMode || !query) { els.grid.replaceChildren(); return; }
  const { html, progress } = window.QuickLook.view(earlyNameIndex, query); // quick-look.js draws the same rows before this file runs
  els.grid.innerHTML = html;
  if (els.resultProgress) els.resultProgress.textContent = progress;
}

let catalogQueryTimer = null;
function scheduleCatalogQueryLoad({ redraw = true } = {}) {
  clearTimeout(catalogQueryTimer);
  const requestId = ++state.searchRequestId;
  searchRuntime.queryError = null;
  searchRuntime.queryPending = false;
  if (!searchRuntime.booted) { renderEarlyNames(); return; }
  const query = state.q;
  const scope = state.catalogScope;
  if (!query || !state.catalogIndex.length && !siteLookupMode) {
    state.searchRankById = new Map();
    if (redraw) render();
    return;
  }
  searchRuntime.queryPending = true;
  searchResultStatus('loading');
  if (earlyNameIndex) renderEarlyNames();
  catalogQueryTimer = setTimeout(async () => {
    try {
      await loadCatalogEntries(catalogIndexMatches(scope, query, siteLookupMode), { query: true });
    } catch (error) {
      if (requestId === state.searchRequestId) searchRuntime.queryError = error;
    } finally {
      if (requestId === state.searchRequestId) {
        searchRuntime.queryPending = false;
        try { render(); } catch (error) { console.error(error); }
      }
    }
  }, 200);
}

async function setCatalogScope(scope) {
  state.catalogScope = ["analysis", "all", "new", "recent", "relisted", "completing", "shortage"].includes(scope) ? scope : "analysis";
  if (els.catalogScopeInput) els.catalogScopeInput.value = state.catalogScope;
  if (els.catalogCoverageSummary) els.catalogCoverageSummary.textContent = "対象カードを分割読込中";
  searchRuntime.catalogError = null;
  const requestedScope = state.catalogScope;
  try {
    if (searchRuntime.booted) await loadCatalogEntries(catalogIndexMatches(requestedScope));
  } catch (error) {
    if (requestedScope === state.catalogScope) searchRuntime.catalogError = error;
  }
  state.visibleLimit = 60;
  render();
  updateUrl();
}

function syncLowRiskAvailabilityControl() {
  const active = state.purchaseMode === "low-risk";
  if (els.lowRiskAvailabilityControl) els.lowRiskAvailabilityControl.hidden = !active;
  if (els.lowRiskAvailabilityInput) els.lowRiskAvailabilityInput.value = active ? state.lowRiskAvailability : "all";
}

function quickSearchMode(value) {
  return value === 'combined' || !value ? 'combined' : 'specified';
}
function migrateQuickSearchMode(url) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(QUICK_FILTER_STORAGE_KEY) || '{}'); } catch {}
  const previous = url.searchParams.get('riskMode') === 'low' ? 'low-risk' : url.searchParams.get('preset') || saved.purchaseMode;
  const mode = quickSearchMode(previous);
  const optionalSiteFilters=[['stressExpectedProfitFilterInput','filterStressProfit','minStressExpectedProfitFilter'],['stressExpectedRoiFilterInput','filterStressRoi','minStressExpectedRoiFilter'],['purchaseLimitRatioMinInput','buyLimitRatio','minPurchaseLimitRatio'],['roiInput','roi','minRoi'],['expectedProfitFilterInput','filterExpProfit','minExpectedProfitFilter'],['expectedRoiFilterInput','filterExpRoi','minExpectedRoiFilter'],['saleTxMinInput','tx','minSaleTx'],['psaMaxInput','psaMax','maxPsa10']];
  state.specifiedImplicitInputs=optionalSiteFilters.filter(([id,param,field])=>!url.searchParams.has(param) && (!Object.hasOwn(saved,field) || saved.specifiedImplicitInputs?.includes(id))).map(([id])=>id);
  state.quickModeOrigin = url.searchParams.has('preset') || url.searchParams.has('riskMode') ? 'URL指定' : saved.purchaseMode ? '保存条件' : '初期値';
  if (previous && previous !== mode) {
    try {
      const key = QUICK_FILTER_STORAGE_KEY + ':two-modes-v1';
      const archive = JSON.parse(localStorage.getItem(key) || '[]');
      if (!archive.some(row => row.url === url.href)) archive.push({at:new Date().toISOString(),url:url.href,saved,from:previous,to:mode});
      localStorage.setItem(key,JSON.stringify(archive));
    } catch { /* Storage denial must not retain a removed preset's gates. */ }
    const notice = document.getElementById('quickModeMigrationNotice');
    if (notice) { notice.hidden=false;notice.textContent='旧プリセットを「指定条件で検索」へ移行。数値・保存追加条件は保持、旧設定は端末内へ退避。購入GOは別判定。'; }
  }
  return mode;
}
function readUrl() {
  const filterUrl = new URL(window.location.href);
  const chosen = savedSingleShopChoice(), singleShop = singleShopSetting(filterUrl, chosen), fleaFallback = fleaFallbackSetting(filterUrl, chosen);
  const plainCosts = plainSearchUrl(filterUrl) ? PLAIN_SELLING_COSTS : null;
  const dropGuardInput = document.getElementById("dropGuardInput");
  if (dropGuardInput && filterUrl.searchParams.has("dropGuard")) dropGuardInput.value = dropGuardMode(filterUrl.searchParams.get("dropGuard"));
  capturePageBuyBasisOverrides(filterUrl.searchParams);
  if (filterUrl.searchParams.get('buyLimitRatio') === 'off') els.purchaseLimitRatioMinInput.value='';
  for(const [param,id] of [['tx','saleTxMinInput'],['psaMax','psaMaxInput']]) if(filterUrl.searchParams.get(param)==='off') document.getElementById(id).value='';
  filterUrl.search=new URLSearchParams(migrateObservationControls(Object.fromEntries(filterUrl.searchParams),true).value).toString();
  if (filterUrl.searchParams.has('effRef')) document.getElementById('efficiencyIncludeReferenceInput').checked = filterUrl.searchParams.get('effRef') === '1';
  const buyModeInput=document.getElementById('calculationBuyModeInput');
  if(buyModeInput){
    const explicit=filterUrl.searchParams.get('buyCompare')||filterUrl.searchParams.get('calcBuy');
    if(['median','store','legacy'].includes(explicit))buyModeInput.value=explicit;
    else if(filterUrl.searchParams.has('effBuy')||filterUrl.searchParams.has('profitBasis'))buyModeInput.value='median';
  }
  syncMainBuyMode();
  for (const [param,field] of efficiencyFields) if (filterUrl.searchParams.has(param)) document.getElementById(field+'Input').value = parseOptionalNumber(filterUrl.searchParams.get(param)) ?? '';
  for (const [param,field,allowed] of [['effBuy','efficiencyBuy',['auto','store','median','manual','current-cap','reference-min']],['effScenario','efficiencyScenario',['current','central','stress','obs7','obs30','obs75','obs200']]]) if (allowed.includes(filterUrl.searchParams.get(param))) document.getElementById(field+'Input').value=filterUrl.searchParams.get(param);
  for (const [param,id] of [["marketCapMin","currentMarketCapMinInput"],["marketBuy","currentMarketManualPriceInput"]]) {
    if (filterUrl.searchParams.has(param)) document.getElementById(id).value = filterUrl.searchParams.get(param);
  }
  if (["cap","purchase"].includes(filterUrl.searchParams.get("marketSearch"))) document.getElementById("currentMarketSearchKindInput").value = filterUrl.searchParams.get("marketSearch");
  if (filterUrl.searchParams.get("roi") === "off" || filterUrl.searchParams.has("roi") && filterUrl.searchParams.get("roi") === "") els.roiInput.value = "";
  for (const [param,id] of [["filterStressProfit","stressExpectedProfitFilterInput"],["filterStressRoi","stressExpectedRoiFilterInput"]]) {
    if (filterUrl.searchParams.get(param) === "off") document.getElementById(id).value = "";
  }
  const profitBasisInput = document.getElementById("profitSearchBasisInput");
  const belowCapInput = document.getElementById("purchaseBelowCurrentCapInput");
  if (belowCapInput && filterUrl.searchParams.has("buyBelowCap")) belowCapInput.checked = filterUrl.searchParams.get("buyBelowCap") === "1";
  const nearCapInput = document.getElementById("storeNearCapInput");
  if (nearCapInput && filterUrl.searchParams.has("nearCap")) nearCapInput.checked = filterUrl.searchParams.get("nearCap") === "1";
  if(filterUrl.searchParams.has("psa9Cost5")) document.getElementById("psa9CostWithin5Input").checked=filterUrl.searchParams.get("psa9Cost5")==="1";
  if(filterUrl.searchParams.has("bbRatioRef")) document.getElementById("buybackRatioReferenceInput").checked=filterUrl.searchParams.get("bbRatioRef")==="1";
  if(document.getElementById("marketplaceFallbackInput")) document.getElementById("marketplaceFallbackInput").checked=fleaFallback;
  if(document.getElementById("singleShopBuyInput")) document.getElementById("singleShopBuyInput").checked=singleShop;
  const stockWatchInput = document.getElementById("stockWatchReferenceInput");
  if (stockWatchInput && filterUrl.searchParams.has("stockWatch")) stockWatchInput.checked = filterUrl.searchParams.get("stockWatch") === "1";
  const candidateBoundaryInput = document.getElementById("candidateBoundaryInput");
  if (candidateBoundaryInput && filterUrl.searchParams.has("candidateBoundary")) candidateBoundaryInput.checked = filterUrl.searchParams.get("candidateBoundary") === "1";
  if(filterUrl.searchParams.has("psa9AboveGuide")) document.getElementById("psa9AboveGuideInput").checked=filterUrl.searchParams.get("psa9AboveGuide")==="1";
  if (profitBasisInput && ["auto", "limit", "store", "current", "current-cap", "current-target"].includes(filterUrl.searchParams.get("profitBasis"))) profitBasisInput.value = filterUrl.searchParams.get("profitBasis");
  for (const [param,field] of explorationFields) if (filterUrl.searchParams.has(param)) document.getElementById(field+'Input').value = parseOptionalNumber(filterUrl.searchParams.get(param)) ?? '';
  if (filterUrl.searchParams.has('obsRef')) document.getElementById('observationIncludeReferenceInput').checked = filterUrl.searchParams.get('obsRef') !== '0';
  const periodReferenceInput = document.getElementById("includePeriodReferenceInput");
  if (periodReferenceInput && filterUrl.searchParams.has("periodReference")) periodReferenceInput.checked = filterUrl.searchParams.get("periodReference") !== "0";
  for (const [parameter, element] of [["filterExpProfit", els.expectedProfitFilterInput], ["filterExpRoi", els.expectedRoiFilterInput]]) {
    if (element && filterUrl.searchParams.get(parameter) === "off") element.value = "";
  }
  const url = new URL(window.location.href);
  for (const [key, el] of [["psa9RatioMin", els.psa9RatioMinInput], ["psa9RatioMax", els.psa9RatioMaxInput]]) {
    if (url.searchParams.has(key)) el.value = url.searchParams.get(key);
  }
  for (const [key, field] of [["psa9Aggregate", "psa9RatioAggregate"], ["psa9Estimate", "psa9RatioEstimate"], ["psa9Market", "psa9RatioMarket"]]) {
    if (url.searchParams.has(key) || url.searchParams.has("psa9RatioRef")) els[`${field}Input`].checked = url.searchParams.get(key) === "1" || !url.searchParams.has(key) && url.searchParams.get("psa9RatioRef") === "1";
  }
  const catalogScope = url.searchParams.get("catalog");
  const guide = url.searchParams.get("guide");
  const fee = parseOptionalNumber(url.searchParams.get("fee"));
  const psaPlanParam = url.searchParams.get("psaPlan");
  const psaPlan = psaPlanParam === "regular" ? "priority" : psaPlanParam;
  const saleTx = parseOptionalNumber(url.searchParams.get("tx"));
  const saleTxMax = parseOptionalNumber(url.searchParams.get("txMax"));
  const saleTx7 = parseOptionalNumber(url.searchParams.get("tx7"));
  const saleTx7Max = parseOptionalNumber(url.searchParams.get("tx7Max"));
  const psaTx = parseOptionalNumber(url.searchParams.get("psaTx"));
  const psaTxMax = parseOptionalNumber(url.searchParams.get("psaTxMax"));
  const psaTx7 = parseOptionalNumber(url.searchParams.get("psaTx7"));
  const psaTx7Max = parseOptionalNumber(url.searchParams.get("psaTx7Max"));
  const buyback7 = parseOptionalNumber(url.searchParams.get("bb7"));
  const buyback7Max = parseOptionalNumber(url.searchParams.get("bb7Max"));
  const buyback30 = parseOptionalNumber(url.searchParams.get("bb30"));
  const buyback30Max = parseOptionalNumber(url.searchParams.get("bb30Max"));
  const buyback90 = parseOptionalNumber(url.searchParams.get("bb90"));
  const buyback90Max = parseOptionalNumber(url.searchParams.get("bb90Max"));
  const buybackShops = parseOptionalNumber(url.searchParams.get("bbShops"));
  const buybackPriceMin = parseOptionalNumber(url.searchParams.get("bbPriceMin"));
  const buybackPriceMax = parseOptionalNumber(url.searchParams.get("bbPriceMax"));
  const roi = parseOptionalNumber(url.searchParams.get("roi"));
  const expectedRoiFilter = parseOptionalNumber(url.searchParams.get("filterExpRoi"));
  const expectedProfitFilter = parseOptionalNumber(url.searchParams.get("filterExpProfit"));
  const stressExpectedRoiFilter = parseOptionalNumber(url.searchParams.get("filterStressRoi"));
  const stressExpectedProfitFilter = parseOptionalNumber(url.searchParams.get("filterStressProfit"));
  const psaMin = parseOptionalNumber(url.searchParams.get("psaMin"));
  const psaMax = parseOptionalNumber(url.searchParams.get("psaMax"));
  const priceMin = parseOptionalNumber(url.searchParams.get("priceMin"));
  const priceMax = parseOptionalNumber(url.searchParams.get("priceMax"));
  const minPurchaseLimitRatio = parseOptionalNumber(url.searchParams.get("buyLimitRatio"));
  const psaRateMin = parseOptionalNumber(url.searchParams.get("psaRate"));
  const overallFilter = url.searchParams.get("overall");
  const minExitLiquidity = parseOptionalNumber(url.searchParams.get("exit"));
  const minEconomics = parseOptionalNumber(url.searchParams.get("economics"));
  const minMarketStability = parseOptionalNumber(url.searchParams.get("stability"));
  const minSupplyRisk = parseOptionalNumber(url.searchParams.get("supply"));
  const minFuturePriceScore = parseOptionalNumber(url.searchParams.get("futureScore"));
  const maxFuturePriceScore = parseOptionalNumber(url.searchParams.get("futureScoreMax"));
  const minForecastPrice = parseOptionalNumber(url.searchParams.get("forecastMin"));
  const maxForecastPrice = parseOptionalNumber(url.searchParams.get("forecastMax"));
  const minForecastDownside = parseOptionalNumber(url.searchParams.get("downsideMin"));
  const maxForecastDownside = parseOptionalNumber(url.searchParams.get("downsideMax"));
  const minForecastGap = parseOptionalNumber(url.searchParams.get("gapMin"));
  const maxForecastGap = parseOptionalNumber(url.searchParams.get("gapMax"));
  const forecastPhase = url.searchParams.get("forecastPhase");
  const forecastConfidence = url.searchParams.get("forecastConfidence");
  const forecastSupplyPressure = url.searchParams.get("forecastSupply");
  const minForecastAge = parseOptionalNumber(url.searchParams.get("releaseAge"));
  const forecastMaturity = url.searchParams.get("forecastMaturity");
  const maxForecastMonthlyIncrease = parseOptionalNumber(url.searchParams.get("psaGrowthMax"));
  const stockDemand = url.searchParams.get("stockDemand");
  const dataQualityFilter = url.searchParams.get("dataQuality");
  const goConfidenceFilter = url.searchParams.get("goTrust");
  const floorState = url.searchParams.get("floorState");
  const priceDirection = url.searchParams.get("priceDirection");
  const supplyState = url.searchParams.get("supplyState");
  const minFloorScore = parseOptionalNumber(url.searchParams.get("floorScore"));
  const storeDemand = url.searchParams.get("storeDemand");
  const showSkipped = url.searchParams.get("showSkipped") === "1";
  const hideThinDemand = url.searchParams.get("hideThin") === "1";
  const legacyHideSkipped = url.searchParams.get("hideSkipped") === "1";
  const hideReview = url.searchParams.get("hideReview") === "1";
  const fundingOnly = url.searchParams.get("fundingOnly") === "1";
  const officialOnly = url.searchParams.get("officialOnly") === "1";
  const psaCapital = parseOptionalNumber(url.searchParams.get("cap"));
  const lockedCapital = parseOptionalNumber(url.searchParams.get("locked"));
  const lockDays = parseOptionalNumber(url.searchParams.get("lock"));
  const minExpectedProfit = parseOptionalNumber(url.searchParams.get("expProfit"));
  const minExpectedRoi = parseOptionalNumber(url.searchParams.get("expRoi"));
  const minAnnualEfficiency = parseOptionalNumber(url.searchParams.get("annual"));
  const maxCapitalShare = parseOptionalNumber(url.searchParams.get("maxShare"));
  const submissionCount = parseOptionalNumber(url.searchParams.get("batch"));
  const gradingReserve = parseOptionalNumber(url.searchParams.get("reserve"));
  const saleFeeRate = parseOptionalNumber(url.searchParams.get("sellFee")) ?? plainCosts?.feeRate;
  const saleExtraCost = parseOptionalNumber(url.searchParams.get("extraCost")) ?? plainCosts?.extraCost;
  const buybackDeductionRate = parseOptionalNumber(url.searchParams.get("buybackDeduction"));
  const riskMode = url.searchParams.get("riskMode");
  const presetMode = url.searchParams.get("preset");
  const lowRiskAvailability = url.searchParams.get("lowRiskBuy");
  const sort = url.searchParams.get("sort");
  const q = url.searchParams.get("q");
  const diagnosticSearch = url.searchParams.get("diagnostic") === "1";
  if (url.searchParams.has("year2020")) els.year2020Input.checked = url.searchParams.get("year2020") === "1";
  if (url.searchParams.has("includeUnknownYear")) els.includeUnknownYearInput.checked = url.searchParams.get("includeUnknownYear") === "1";
  const snkrFee = parseOptionalNumber(url.searchParams.get("snkrFee"));
  const snkrShip = parseOptionalNumber(url.searchParams.get("snkrShip"));
  const snkrOther = parseOptionalNumber(url.searchParams.get("snkrOther"));
  const snkrTx7 = parseOptionalNumber(url.searchParams.get("snkrTx7"));
  const snkrTx30 = parseOptionalNumber(url.searchParams.get("snkrTx30"));
  const snkrProfit = parseOptionalNumber(url.searchParams.get("snkrProfit"));
  const snkrRoi = parseOptionalNumber(url.searchParams.get("snkrRoi"));
  const snkrBuyMax = parseOptionalNumber(url.searchParams.get("snkrBuyMax"));
  const snkrMonths = parseOptionalNumber(url.searchParams.get("snkrMonths"));
  const snkrAge = parseOptionalNumber(url.searchParams.get("snkrAge"));
  if (["analysis", "all", "new", "recent", "relisted", "completing", "shortage"].includes(catalogScope)) state.catalogScope = catalogScope;
  if (els.catalogScopeInput) els.catalogScopeInput.value = state.catalogScope;
  if (guide && normalizeGuideMode(guide)) {
    state.guideMode = normalizeGuideMode(guide);
  }
  if (psaPlan) {
    state.psaPlan = psaPlan;
    els.psaPlanInput.value = psaPlan;
  }
  syncGuideButtons();
  state.psaFeeFromUrl = fee != null && fee >= 0 ? fee : null;
  if (state.psaFeeFromUrl != null) els.feeInput.value = String(state.psaFeeFromUrl);
  if (els.ccMemberInput) els.ccMemberInput.checked = url.searchParams.get("ccMember") === "1";
  if (els.ccCardsInput) els.ccCardsInput.value = String(parseOptionalNumber(url.searchParams.get("ccCards")) ?? DEFAULT_CC_CARDS);
  if (saleTx != null && saleTx >= 0) els.saleTxMinInput.value = String(saleTx);
  if (saleTxMax != null && saleTxMax >= 0) els.saleTxMaxInput.value = String(saleTxMax);
  if (saleTx7 != null && saleTx7 >= 0) els.saleTx7MinInput.value = String(saleTx7);
  if (saleTx7Max != null && saleTx7Max >= 0) els.saleTx7MaxInput.value = String(saleTx7Max);
  if (psaTx != null && psaTx >= 0) els.psaTxMinInput.value = String(psaTx);
  if (psaTxMax != null && psaTxMax >= 0) els.psaTxMaxInput.value = String(psaTxMax);
  if (psaTx7 != null && psaTx7 >= 0) els.psaTx7MinInput.value = String(psaTx7);
  if (psaTx7Max != null && psaTx7Max >= 0) els.psaTx7MaxInput.value = String(psaTx7Max);
  if (buyback7 != null && buyback7 >= 0) els.buyback7MinInput.value = String(buyback7);
  if (buyback7Max != null && buyback7Max >= 0) els.buyback7MaxInput.value = String(buyback7Max);
  if (buyback30 != null && buyback30 >= 0) els.buyback30MinInput.value = String(buyback30);
  if (buyback30Max != null && buyback30Max >= 0) els.buyback30MaxInput.value = String(buyback30Max);
  if (buyback90 != null && buyback90 >= 0) els.buyback90MinInput.value = String(buyback90);
  if (buyback90Max != null && buyback90Max >= 0) els.buyback90MaxInput.value = String(buyback90Max);
  if (buybackShops != null && buybackShops >= 0) els.buybackShopsMinInput.value = String(buybackShops);
  if (buybackPriceMin != null && buybackPriceMin >= 0) els.buybackPriceMinInput.value = String(buybackPriceMin);
  if (buybackPriceMax != null && buybackPriceMax >= 0) els.buybackPriceMaxInput.value = String(buybackPriceMax);
  if (roi != null && roi >= 0) els.roiInput.value = String(roi);
  if (expectedRoiFilter != null) els.expectedRoiFilterInput.value = String(expectedRoiFilter);
  if (expectedProfitFilter != null) els.expectedProfitFilterInput.value = String(expectedProfitFilter);
  if (stressExpectedRoiFilter != null) els.stressExpectedRoiFilterInput.value = String(stressExpectedRoiFilter);
  if (stressExpectedProfitFilter != null) els.stressExpectedProfitFilterInput.value = String(stressExpectedProfitFilter);
  if (psaMin != null && psaMin >= 0) els.psaMinInput.value = String(psaMin);
  if (psaMax != null && psaMax >= 0) els.psaMaxInput.value = String(psaMax);
  if (priceMin != null) els.priceMinInput.value = String(priceMin);
  if (priceMax != null) els.priceMaxInput.value = String(priceMax);
  if (minPurchaseLimitRatio != null && minPurchaseLimitRatio >= 0) els.purchaseLimitRatioMinInput.value = String(minPurchaseLimitRatio);
  if (psaRateMin != null && psaRateMin >= 0) els.psaRateMinInput.value = String(psaRateMin);
  if (["all", "ab", "a"].includes(overallFilter)) els.overallFilterInput.value = overallFilter;
  if (minExitLiquidity != null && minExitLiquidity >= 0) els.minExitLiquidityInput.value = String(minExitLiquidity);
  if (minEconomics != null && minEconomics >= 0) els.minEconomicsInput.value = String(minEconomics);
  if (minMarketStability != null && minMarketStability >= 0) els.minMarketStabilityInput.value = String(minMarketStability);
  if (minSupplyRisk != null && minSupplyRisk >= 0) els.minSupplyRiskInput.value = String(minSupplyRisk);
  if (minFuturePriceScore != null && minFuturePriceScore >= 0) els.minFuturePriceScoreInput.value = String(minFuturePriceScore);
  if (maxFuturePriceScore != null && maxFuturePriceScore >= 0) els.maxFuturePriceScoreInput.value = String(maxFuturePriceScore);
  if (minForecastPrice != null && minForecastPrice >= 0) els.minForecastPriceInput.value = String(minForecastPrice);
  if (maxForecastPrice != null && maxForecastPrice >= 0) els.maxForecastPriceInput.value = String(maxForecastPrice);
  if (minForecastDownside != null && minForecastDownside >= 0) els.minForecastDownsideInput.value = String(minForecastDownside);
  if (maxForecastDownside != null && maxForecastDownside >= 0) els.maxForecastDownsideInput.value = String(maxForecastDownside);
  if (minForecastGap != null && minForecastGap >= 0) els.minForecastGapInput.value = String(minForecastGap);
  if (maxForecastGap != null && maxForecastGap >= 0) els.maxForecastGapInput.value = String(maxForecastGap);
  if (["all", "stable", "small", "caution", "large"].includes(forecastPhase)) els.forecastPhaseInput.value = forecastPhase;
  if (["all", "high", "medium-up", "medium", "low"].includes(forecastConfidence)) els.forecastConfidenceInput.value = forecastConfidence;
  if (["all", "low", "low-normal", "normal", "high", "known"].includes(forecastSupplyPressure)) els.forecastSupplyPressureInput.value = forecastSupplyPressure;
  if (minForecastAge != null && minForecastAge >= 0) els.minForecastAgeInput.value = String(minForecastAge);
  if (["all", "mature", "established", "recent", "known"].includes(forecastMaturity)) els.forecastMaturityInput.value = forecastMaturity;
  if (maxForecastMonthlyIncrease != null && maxForecastMonthlyIncrease >= 0) els.maxForecastMonthlyIncreaseInput.value = String(maxForecastMonthlyIncrease);
  if (["all", "steady", "low", "normal", "high", "known"].includes(stockDemand)) els.stockDemandInput.value = stockDemand;
  if (["all", "manual", "shortage", "outlier", "clean"].includes(dataQualityFilter)) els.dataQualityFilterInput.value = dataQualityFilter;
  if (["all", "verified", "provisional", "high-risk"].includes(goConfidenceFilter)) els.goConfidenceFilterInput.value = goConfidenceFilter;
  if (["all", "stable", "forming", "unformed", "broken", "collecting"].includes(floorState)) els.floorStateInput.value = floorState;
  if (["all", "up", "flat", "down"].includes(priceDirection)) els.priceDirectionInput.value = priceDirection;
  if (["all", "buy", "balanced", "sell", "collecting"].includes(supplyState)) els.supplyStateInput.value = supplyState;
  if (minFloorScore != null && minFloorScore >= 0) els.minFloorScoreInput.value = String(minFloorScore);
  if (["all", "strong", "normal-up", "normal", "weak", "collecting"].includes(storeDemand)) els.storeDemandInput.value = storeDemand;
  els.showSkippedInput.checked = showSkipped && !legacyHideSkipped;
  els.hideThinDemandInput.checked = hideThinDemand;
  els.hideReviewInput.checked = hideReview;
  els.fundingOnlyInput.checked = fundingOnly;
  els.officialOnlyInput.checked = officialOnly;
  if (psaCapital != null && psaCapital >= 0) els.psaCapitalInput.value = String(psaCapital);
  if (lockedCapital != null && lockedCapital >= 0) els.lockedCapitalInput.value = String(lockedCapital);
  const lockEstimate = psaPlanLockDays(selectedPsaPlan());
  if (lockDays != null && lockDays > 0) els.lockDaysInput.value = String(lockDays);
  else if (lockEstimate != null) els.lockDaysInput.value = String(lockEstimate);
  if (minExpectedProfit != null) els.minExpectedProfitInput.value = String(minExpectedProfit);
  if (minExpectedRoi != null && minExpectedRoi >= 0) els.minExpectedRoiInput.value = String(minExpectedRoi);
  if (minAnnualEfficiency != null && minAnnualEfficiency >= 0) els.minAnnualEfficiencyInput.value = String(minAnnualEfficiency);
  if (maxCapitalShare != null && maxCapitalShare >= 0) els.maxCapitalShareInput.value = String(maxCapitalShare);
  if (submissionCount != null && submissionCount > 0) els.submissionCountInput.value = String(submissionCount);
  else if (siteLookupMode && USUAL_SUBMISSION[state.psaPlan]) els.submissionCountInput.value = String(USUAL_SUBMISSION[state.psaPlan]);
  if (gradingReserve != null && gradingReserve >= 0) els.gradingReserveInput.value = String(gradingReserve);
  if (saleFeeRate != null && saleFeeRate >= 0) els.saleFeeRateInput.value = String(saleFeeRate);
  if (saleExtraCost != null && saleExtraCost >= 0) els.saleExtraCostInput.value = String(saleExtraCost);
  if (buybackDeductionRate != null && buybackDeductionRate >= 0 && buybackDeductionRate <= 5) els.buybackDeductionRateInput.value = String(buybackDeductionRate);
  const exitPolicy = url.searchParams.get("exitPolicy");
  if (["buyback", "marketplace", "both"].includes(exitPolicy)) els.exitPolicyInput.value = exitPolicy;
  if (["mail", "all", "selected"].includes(url.searchParams.get("buybackStores"))) els.buybackStoreModeInput.value = url.searchParams.get("buybackStores");
  if (url.searchParams.has("selectedStores")) els.selectedBuybackStoresInput.value = url.searchParams.get("selectedStores");
  if (url.searchParams.has("storeTravel")) els.storeTravelCostInput.value = String(Math.max(0, Number(url.searchParams.get("storeTravel")) || 0));
  if (snkrFee != null) els.snkrRawFeeRateInput.value = String(snkrFee);
  if (snkrShip != null) els.snkrRawShippingInput.value = String(snkrShip);
  if (snkrOther != null) els.snkrRawOtherCostInput.value = String(snkrOther);
  if (snkrTx7 != null) els.snkrRawTx7MinInput.value = String(snkrTx7);
  if (snkrTx30 != null) els.snkrRawTx30MinInput.value = String(snkrTx30);
  if (snkrProfit != null) els.snkrRawProfitMinInput.value = String(snkrProfit);
  if (snkrRoi != null) els.snkrRawRoiMinInput.value = String(snkrRoi);
  if (snkrBuyMax != null) els.snkrRawPurchaseMaxInput.value = String(snkrBuyMax);
  if (snkrMonths != null) els.snkrRawReleaseMonthsInput.value = String(snkrMonths);
  if (snkrAge != null) els.snkrRawMaxAgeInput.value = String(snkrAge);
  els.snkrRawCurrentOnlyInput.checked = url.searchParams.get("snkrCurrent") === "1";
  els.snkrRawRecentOnlyInput.checked = url.searchParams.get("snkrRecent") === "1";
  els.snkrRawIncludeReferenceInput.checked = url.searchParams.get("snkrReference") === "1";
  state.purchaseMode = migrateQuickSearchMode(url);
  state.includeAggressiveInCombined = url.searchParams.get("includeAggressive") === "1";
  if (els.includeAggressiveInput) els.includeAggressiveInput.checked = state.includeAggressiveInCombined;
  state.lowRiskAvailability = ["all", "go", "price"].includes(lowRiskAvailability) ? lowRiskAvailability : "all";
  syncLowRiskAvailabilityControl();
  if (els.snkrRawReferenceControl) els.snkrRawReferenceControl.hidden = state.purchaseMode !== "snkr-raw";
  document.querySelectorAll("[data-preset]").forEach((button) => {
    button.classList.toggle("active", button.dataset.preset === state.purchaseMode || (state.purchaseMode === "low-risk" && button.dataset.preset === "low-risk"));
  });
  if (sort && sorters[sort]) els.sortInput.value = sort;
  if (q && !(window.QuickLook?.typed && !searchRuntime.booted)) els.qInput.value = q; // a word typed while the page was starting stays
  if (els.diagnosticSearchInput) els.diagnosticSearchInput.checked = diagnosticSearch;
}

function updateUrl() {
  const url = buildShareUrl();
  window.history.replaceState({}, "", url);
  const medianLink=document.getElementById('medianBasisLink');
  if(medianLink){const variant=new URL(url);variant.searchParams.set('effBuy','median');medianLink.href=variant.href;medianLink.hidden=false;}
}

function buildShareUrl() {
  const url = new URL(window.location.href);
  if (state.dropGuard !== "off" || url.searchParams.has("dropGuard")) url.searchParams.set("dropGuard", state.dropGuard);
  url.searchParams.delete('obs90Min');url.searchParams.delete('obs90Max');
  if (state.catalogScope === "analysis") url.searchParams.delete("catalog"); else url.searchParams.set("catalog", state.catalogScope);
  url.searchParams.set("guide", state.guideMode);
  if (state.psaFeeFromUrl != null) url.searchParams.set("fee", String(state.psaFeeFromUrl)); else url.searchParams.delete("fee");
  url.searchParams.set("psaPlan", state.psaPlan);
  if (state.ccMember) url.searchParams.set("ccMember", "1"); else url.searchParams.delete("ccMember");
  if (state.ccCards !== DEFAULT_CC_CARDS) url.searchParams.set("ccCards", String(state.ccCards)); else url.searchParams.delete("ccCards");
  url.searchParams.set("tx", String(state.minSaleTx));
  if (state.maxSaleTx == null) url.searchParams.delete("txMax"); else url.searchParams.set("txMax", String(state.maxSaleTx));
  url.searchParams.set("tx7", String(state.minSaleTx7));
  if (state.maxSaleTx7 == null) url.searchParams.delete("tx7Max"); else url.searchParams.set("tx7Max", String(state.maxSaleTx7));
  url.searchParams.set("psaTx", String(state.minPsaTx));
  if (state.maxPsaTx == null) url.searchParams.delete("psaTxMax"); else url.searchParams.set("psaTxMax", String(state.maxPsaTx));
  url.searchParams.set("psaTx7", String(state.minPsaTx7));
  if (state.maxPsaTx7 == null) url.searchParams.delete("psaTx7Max"); else url.searchParams.set("psaTx7Max", String(state.maxPsaTx7));
  url.searchParams.set("bb7", String(state.minBuyback7));
  if (state.maxBuyback7 == null) url.searchParams.delete("bb7Max"); else url.searchParams.set("bb7Max", String(state.maxBuyback7));
  url.searchParams.set("bb30", String(state.minBuyback30));
  if (state.maxBuyback30 == null) url.searchParams.delete("bb30Max"); else url.searchParams.set("bb30Max", String(state.maxBuyback30));
  url.searchParams.set("bb90", String(state.minBuyback90));
  if (state.maxBuyback90 == null) url.searchParams.delete("bb90Max"); else url.searchParams.set("bb90Max", String(state.maxBuyback90));
  url.searchParams.set("bbShops", String(state.minBuybackShops));
  if (state.minBuybackPrice == null) url.searchParams.delete("bbPriceMin"); else url.searchParams.set("bbPriceMin", String(state.minBuybackPrice));
  if (state.maxBuybackPrice == null) url.searchParams.delete("bbPriceMax"); else url.searchParams.set("bbPriceMax", String(state.maxBuybackPrice));
  url.searchParams.set("roi", state.minRoi == null ? "off" : String(state.minRoi));
  url.searchParams.set("marketSearch",state.currentMarketSearchKind);
  for (const [key, value] of [["psa9RatioMin", state.psa9RatioMin], ["psa9RatioMax", state.psa9RatioMax]]) {
    if (value == null) url.searchParams.delete(key); else url.searchParams.set(key, String(value));
  }
  url.searchParams.delete("psa9RatioRef");
  for (const [key, value] of [["psa9Aggregate",state.psa9RatioAggregate],["psa9Estimate",state.psa9RatioEstimate],["psa9Market",state.psa9RatioMarket]]) url.searchParams.set(key,value ? "1" : "0");
  url.searchParams.set("calcBuy",'median');
  if(['store','legacy'].includes(state.legacyBuyComparisonMode))url.searchParams.set('buyCompare',state.legacyBuyComparisonMode);else url.searchParams.delete('buyCompare');
  url.searchParams.set("profitBasis", state.profitSearchBasis);
  for (const [param,field] of efficiencyFields) if (state[field] == null) url.searchParams.set(param,'off'); else url.searchParams.set(param,String(state[field]));
  url.searchParams.set('effBuy',state.efficiencyBuy); url.searchParams.set('effScenario',state.efficiencyScenario);
  url.searchParams.set('effRef',state.efficiencyIncludeReference ? '1' : '0');
  if (state.observationIncludeReference === false) url.searchParams.set('obsRef','0'); else url.searchParams.delete('obsRef');
  for (const [param,field] of explorationFields) {
    if (state[field] == null && param.startsWith('obs') && url.searchParams.has(param)) url.searchParams.set(param,'off');
    else if (state[field] == null) url.searchParams.delete(param);
    else url.searchParams.set(param,String(state[field]));
  }
  url.searchParams.set("buyBelowCap", state.purchaseBelowCurrentCap ? "1" : "0");
  // Written only when on, so existing condition URLs and their fingerprints stay the same.
  if (state.storeNearCap) url.searchParams.set("nearCap", "1"); else url.searchParams.delete("nearCap");
  url.searchParams.set("psa9AboveGuide",state.psa9AboveGuide?"1":"0");
  url.searchParams.set("psa9Cost5",state.psa9CostWithin5?"1":"0");
  url.searchParams.set("bbRatioRef",state.buybackRatioReference?"1":"0");
  if (state.marketplaceFallback) url.searchParams.set("fleaFallback","1"); else url.searchParams.delete("fleaFallback");
  if (state.singleShopBuy) url.searchParams.set("oneShopBuy","1"); else url.searchParams.delete("oneShopBuy");
  if (state.stockWatchReference) url.searchParams.set("stockWatch","1"); else url.searchParams.delete("stockWatch");
  if (state.candidateBoundary) url.searchParams.set("candidateBoundary","1"); else url.searchParams.delete("candidateBoundary");
  for (const [param,value] of [["marketCapMin",state.currentMarketCapMin],["marketBuy",state.currentMarketManualPrice]]) {
    if (value == null) url.searchParams.delete(param); else url.searchParams.set(param,String(value));
  }
  url.searchParams.set("periodReference", state.includePeriodReference ? "1" : "0");
  if (state.minExpectedRoiFilter !== 0) url.searchParams.set("filterExpRoi", state.minExpectedRoiFilter == null ? "off" : String(state.minExpectedRoiFilter)); else url.searchParams.delete("filterExpRoi");
  if (state.minExpectedProfitFilter !== 0) url.searchParams.set("filterExpProfit", state.minExpectedProfitFilter == null ? "off" : String(state.minExpectedProfitFilter)); else url.searchParams.delete("filterExpProfit");
  url.searchParams.set("filterStressRoi",state.minStressExpectedRoiFilter == null ? "off" : String(state.minStressExpectedRoiFilter));
  url.searchParams.set("filterStressProfit",state.minStressExpectedProfitFilter == null ? "off" : String(state.minStressExpectedProfitFilter));
  url.searchParams.set("psaMin", String(state.minPsa10));
  if (state.maxPsa10 == null) url.searchParams.delete("psaMax"); else url.searchParams.set("psaMax", String(state.maxPsa10));
  if (state.minPsaRate == null) url.searchParams.delete("psaRate"); else url.searchParams.set("psaRate", String(state.minPsaRate));
  if (state.overallFilter === "all") url.searchParams.delete("overall"); else url.searchParams.set("overall", state.overallFilter);
  if (state.minExitLiquidity > 0) url.searchParams.set("exit", String(state.minExitLiquidity)); else url.searchParams.delete("exit");
  if (state.minEconomics > 0) url.searchParams.set("economics", String(state.minEconomics)); else url.searchParams.delete("economics");
  if (state.minMarketStability > 0) url.searchParams.set("stability", String(state.minMarketStability)); else url.searchParams.delete("stability");
  if (state.minSupplyRisk > 0) url.searchParams.set("supply", String(state.minSupplyRisk)); else url.searchParams.delete("supply");
  if (state.minFuturePriceScore > 0) url.searchParams.set("futureScore", String(state.minFuturePriceScore)); else url.searchParams.delete("futureScore");
  if (state.maxFuturePriceScore == null) url.searchParams.delete("futureScoreMax"); else url.searchParams.set("futureScoreMax", String(state.maxFuturePriceScore));
  if (state.minForecastPrice == null) url.searchParams.delete("forecastMin"); else url.searchParams.set("forecastMin", String(state.minForecastPrice));
  if (state.maxForecastPrice == null) url.searchParams.delete("forecastMax"); else url.searchParams.set("forecastMax", String(state.maxForecastPrice));
  if (state.minForecastDownside == null) url.searchParams.delete("downsideMin"); else url.searchParams.set("downsideMin", String(state.minForecastDownside));
  if (state.maxForecastDownside == null) url.searchParams.delete("downsideMax"); else url.searchParams.set("downsideMax", String(state.maxForecastDownside));
  if (state.minForecastGap == null) url.searchParams.delete("gapMin"); else url.searchParams.set("gapMin", String(state.minForecastGap));
  if (state.maxForecastGap == null) url.searchParams.delete("gapMax"); else url.searchParams.set("gapMax", String(state.maxForecastGap));
  if (state.forecastPhase === "all") url.searchParams.delete("forecastPhase"); else url.searchParams.set("forecastPhase", state.forecastPhase);
  if (state.forecastConfidence === "all") url.searchParams.delete("forecastConfidence"); else url.searchParams.set("forecastConfidence", state.forecastConfidence);
  if (state.forecastSupplyPressure === "all") url.searchParams.delete("forecastSupply"); else url.searchParams.set("forecastSupply", state.forecastSupplyPressure);
  if (state.minForecastAge == null) url.searchParams.delete("releaseAge"); else url.searchParams.set("releaseAge", String(state.minForecastAge));
  if (state.forecastMaturity === "all") url.searchParams.delete("forecastMaturity"); else url.searchParams.set("forecastMaturity", state.forecastMaturity);
  if (state.maxForecastMonthlyIncrease == null) url.searchParams.delete("psaGrowthMax"); else url.searchParams.set("psaGrowthMax", String(state.maxForecastMonthlyIncrease));
  if (state.stockDemand === "all") url.searchParams.delete("stockDemand"); else url.searchParams.set("stockDemand", state.stockDemand);
  if (state.dataQualityFilter === "all") url.searchParams.delete("dataQuality"); else url.searchParams.set("dataQuality", state.dataQualityFilter);
  if (state.goConfidenceFilter === "all") url.searchParams.delete("goTrust"); else url.searchParams.set("goTrust", state.goConfidenceFilter);
  if (state.floorState === "all") url.searchParams.delete("floorState"); else url.searchParams.set("floorState", state.floorState);
  if (state.priceDirection === "all") url.searchParams.delete("priceDirection"); else url.searchParams.set("priceDirection", state.priceDirection);
  if (state.supplyState === "all") url.searchParams.delete("supplyState"); else url.searchParams.set("supplyState", state.supplyState);
  if (state.minFloorScore == null) url.searchParams.delete("floorScore"); else url.searchParams.set("floorScore", String(state.minFloorScore));
  if (state.storeDemand === "all") url.searchParams.delete("storeDemand"); else url.searchParams.set("storeDemand", state.storeDemand);
  if (state.showSkipped) url.searchParams.set("showSkipped", "1"); else url.searchParams.delete("showSkipped");
  if (state.hideThinDemand) url.searchParams.set("hideThin", "1"); else url.searchParams.delete("hideThin");
  url.searchParams.delete("hideSkipped");
  if (state.hideReview) url.searchParams.set("hideReview", "1"); else url.searchParams.delete("hideReview");
  if (state.fundingOnly) url.searchParams.set("fundingOnly", "1"); else url.searchParams.delete("fundingOnly");
  if (state.officialOnly) url.searchParams.set("officialOnly", "1"); else url.searchParams.delete("officialOnly");
  url.searchParams.set("sort", state.sort);
  url.searchParams.set("cap", String(state.psaCapital));
  url.searchParams.set("locked", String(state.lockedCapital));
  if (state.lockDays != null && (url.searchParams.has("lock") || state.lockDays !== psaPlanLockDays(selectedPsaPlan()))) {
    url.searchParams.set("lock", String(state.lockDays));
  } else url.searchParams.delete("lock");
  url.searchParams.set("expProfit", String(state.minExpectedProfit));
  url.searchParams.set("expRoi", String(state.minExpectedRoi));
  url.searchParams.set("annual", String(state.minAnnualEfficiency));
  url.searchParams.set("maxShare", String(state.maxCapitalShare));
  url.searchParams.set("batch", String(state.submissionCount));
  if (els.gradingReserveInput.value !== "") url.searchParams.set("reserve", String(state.gradingReserve));
  else url.searchParams.delete("reserve");
  url.searchParams.set("sellFee", String(state.saleFeeRate));
  url.searchParams.set("extraCost", String(state.saleExtraCost));
  url.searchParams.set("buybackDeduction", String(state.buybackDeductionRate));
  url.searchParams.set("exitPolicy", state.exitPolicy);
  url.searchParams.set("buybackStores", state.buybackStoreMode);
  url.searchParams.set("selectedStores", state.selectedBuybackStores.join(","));
  url.searchParams.set("storeTravel", String(state.storeTravelCost));
  if (state.purchaseMode === "low-risk") url.searchParams.set("riskMode", "low");
  else url.searchParams.delete("riskMode");
  url.searchParams.set("preset", quickSearchMode(state.purchaseMode));
  if (state.purchaseMode === 'specified') for(const [id,param] of [['stressExpectedProfitFilterInput','filterStressProfit'],['stressExpectedRoiFilterInput','filterStressRoi'],['purchaseLimitRatioMinInput','buyLimitRatio'],['roiInput','roi'],['expectedProfitFilterInput','filterExpProfit'],['expectedRoiFilterInput','filterExpRoi'],['saleTxMinInput','tx'],['psaMaxInput','psaMax']]) if(state.specifiedImplicitInputs?.includes(id)) url.searchParams.set(param,'off');
  if (state.includeAggressiveInCombined) url.searchParams.set("includeAggressive", "1"); else url.searchParams.delete("includeAggressive");
  if (state.purchaseMode === "low-risk" && state.lowRiskAvailability !== "all") url.searchParams.set("lowRiskBuy", state.lowRiskAvailability);
  else url.searchParams.delete("lowRiskBuy");
  url.searchParams.set("snkrFee", String(state.snkrRawFeeRate));
  url.searchParams.set("snkrShip", String(state.snkrRawShipping));
  url.searchParams.set("snkrOther", String(state.snkrRawOtherCost));
  url.searchParams.set("snkrTx7", String(state.snkrRawMinTx7));
  url.searchParams.set("snkrTx30", String(state.snkrRawMinTx30));
  url.searchParams.set("snkrProfit", String(state.snkrRawMinProfit));
  url.searchParams.set("snkrRoi", String(state.snkrRawMinRoi));
  if (state.snkrRawMaxPurchase == null) url.searchParams.delete("snkrBuyMax"); else url.searchParams.set("snkrBuyMax", String(state.snkrRawMaxPurchase));
  if (state.snkrRawMaxReleaseMonths == null) url.searchParams.delete("snkrMonths"); else url.searchParams.set("snkrMonths", String(state.snkrRawMaxReleaseMonths));
  url.searchParams.set("snkrAge", String(state.snkrRawMaxAgeHours));
  if (state.snkrRawCurrentOnly) url.searchParams.set("snkrCurrent", "1"); else url.searchParams.delete("snkrCurrent");
  if (state.snkrRawRecentOnly) url.searchParams.set("snkrRecent", "1"); else url.searchParams.delete("snkrRecent");
  if (state.snkrRawIncludeReference) url.searchParams.set("snkrReference", "1"); else url.searchParams.delete("snkrReference");
  if (state.minPrice == null) {
    url.searchParams.delete("priceMin");
  } else {
    url.searchParams.set("priceMin", String(state.minPrice));
  }
  if (state.maxPrice == null) {
    url.searchParams.delete("priceMax");
  } else {
    url.searchParams.set("priceMax", String(state.maxPrice));
  }
  if (state.minPurchaseLimitRatio == null) url.searchParams.delete("buyLimitRatio");
  else url.searchParams.set("buyLimitRatio", String(state.minPurchaseLimitRatio));
  if (state.q) {
    url.searchParams.set("q", state.q);
  } else {
    url.searchParams.delete("q");
  }
  if (state.diagnosticSearch && state.q) url.searchParams.set("diagnostic", "1");
  else url.searchParams.delete("diagnostic");
  url.searchParams.set("year2020", state.year2020Only ? "1" : "0");
  url.searchParams.set("includeUnknownYear", state.includeUnknownYear ? "1" : "0");
  url.searchParams.delete("showSite");
  url.searchParams.delete("showCalc");
  url.searchParams.delete("hide");
  return url;
}

function usualConditionMatch(current, profiles) {
  const options = profiles.map(profile => {
    const keys = new Set([...current.keys(), ...profile.params.keys()]);
    const different = [...keys].filter(key => key !== 'card' && key !== 'q' &&
      current.get(key) !== profile.params.get(key));
    return { profile, different };
  });
  return options.sort((a, b) => a.different.length - b.different.length)[0];
}

function renderUsualConditions(count, url) {
  const summary = document.getElementById('usualConditionsSummary');
  if (!summary) return;
  const match = usualConditionMatch(url.searchParams, usualProfiles);
  const selected = match && !match.different.length ? match.profile.id : null;
  for (const link of document.querySelectorAll('[data-usual-profile]')) {
    if (link.dataset.usualProfile === selected) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
  summary.textContent = (selected ? `${USUAL_PROFILE_NAMES[selected]}の条件` : match
    ? `いつもと違う条件（${match.different.length}項目）` : '現在の条件') + `・${fmt.format(count)}件`;
  summary.title = match ? match.different.map(key => usualConditionLabels.get(key) || key).join('／') : '';
}

const USUAL_PROFILE_NAMES = { 'user-priority': 'プライオリティ', 'user-value': 'バリュー' };
const SEARCH_SETTINGS_DISCLOSURE_KEY = 'pokeka-search-settings-open';
let usualProfiles = [];
const usualConditionLabels = new Map();

function initUsualConditions() {
  const disclosure = document.getElementById('searchSettingsDisclosure');
  if (disclosure?.addEventListener) {
    try { disclosure.open = localStorage.getItem(SEARCH_SETTINGS_DISCLOSURE_KEY) === '1'; } catch {}
    disclosure.addEventListener('toggle', () => {
      try { localStorage.setItem(SEARCH_SETTINGS_DISCLOSURE_KEY, disclosure.open ? '1' : '0'); } catch {}
    });
    document.querySelector('.return-to-filters')?.addEventListener('click', () => { disclosure.open = true; });
    if (window.location.hash === '#searchSettingsDisclosure') disclosure.open = true;
  }
  const nav = document.getElementById('usualConditions');
  if (!nav?.replaceChildren) return;
  void fetch('./work/digest-user-profiles.json').then(response => {
    if (!response.ok) throw new Error('いつもの条件を読み込めません');
    return response.json();
  }).then(data => {
    if (!Array.isArray(data)) return;
    const profiles = Object.entries(USUAL_PROFILE_NAMES).map(([id, name]) => {
      const url = new URL(data.find(profile => profile.id === id)?.url);
      if (url.protocol !== 'https:' || url.hostname !== 'urm759.github.io' || url.pathname !== '/pokeka-serch/') {
        throw new Error('いつもの条件のURLを確認できません');
      }
      return { id, name, url: url.href, params: url.searchParams };
    });
    const bindings = conditionBindings();
    for (const [id, param] of bindings) {
      const el = document.getElementById(id);
      const label = window.SearchControls?.labels?.[id] || el?.closest('label')?.querySelector('span')?.textContent;
      if (label) usualConditionLabels.set(param, label.trim());
    }
    for (const [param, label] of Object.entries({
      preset:'かんたん絞り込み', guide:'サイト基準', buyback7:'買取の7日条件', singleShopBuy:'1店の購入価格',
      challenge:'挑戦枠', listingCurrentMax:'PSA10の現在出品数上限',
    })) usualConditionLabels.set(param, label);
    usualProfiles = profiles;
    nav.replaceChildren(...profiles.map(profile => {
      const link = document.createElement('a');
      link.href = profile.url;
      link.textContent = profile.name;
      link.dataset.usualProfile = profile.id;
      return link;
    }));
    nav.hidden = false;
    if (searchRuntime.booted) renderUsualConditions(searchRuntime.count, buildShareUrl());
  }).catch(() => {});
}

function ratioLabel(value) {
  return value != null && value !== "" && Number.isFinite(Number(value)) ? Number(value).toFixed(3) : "-";
}

function efficiencyDataKey(card) {
  const o=card.currentStoreOffer,p=card.psa9Audit,a=card.buyLimits?.clean?.assumptions;
  return [card.psa10,card.psa10ObservedAt,o?.value,o?.available,o?.fresh,o?.updatedAt,o?.inventoryAt,
    p?.value,p?.estimated,p?.updatedAt,p?.latestSaleAt,p?.specificationMismatch,p?.identityConfirmed,
    a?.hitRate,a?.lowerGradePrice,card.official?.rate,card.official?.f,card.psa10Audit?.confidence,card.psa10Audit?.lastTradeAt,
    card.dataQuality?.manualReview,decisionModel.hasBlockingDataAnomaly(card.dataQuality),card.priceIntegrity?.disputed,(card.priceAggregation?.comparison || card.priceAggregation)?.conflicted,card.buybackAggregation?.conflicted,
    (card.buybackAnalysis?.rows || []).map(r=>[r.shopId,r.buybackPrice,r.updatedAt,r.priceDate,r.valid,r.stale,r.listingActive])];
}
// Opt-in substitute exit (fleaFallback=1, 2026-11-24 plan A, user-approved). Only for a card whose store
// buyback exit is unusable (under 2 usable stores): the marketplace exit is accepted when PSA10 traded at least
// 5 times in 30 days and the adopted PSA10 market is at most 1.05x the cheapest PSA10 listing. The sale price
// itself is not changed; cards that fail a gate stay unavailable exactly as without the setting.
const MARKETPLACE_FALLBACK_MIN_TRADES30 = 5, MARKETPLACE_FALLBACK_MAX_MARKET_TO_LOWEST = 1.05;
function storeBuybackExitUsable(exit) {
  return Boolean(exit?.usable) && Number(exit.storeCount) >= 2 && Number.isFinite(exit?.scenarios?.current?.expectedSale) && Number.isFinite(exit?.scenarios?.current?.netPsa10);
}
function marketplaceFallbackState(card, exit = card?.buyLimits?.clean?.buybackExit) {
  if (!state.marketplaceFallback || state.exitPolicy === "marketplace" || storeBuybackExitUsable(exit)) return { active: false, reason: null };
  const trades = Number(card.p10tv30), market = Number(card.psa10), lowest = Number(card.snkPsa10Min);
  if (!(trades >= MARKETPLACE_FALLBACK_MIN_TRADES30)) return { active: false, reason: "フリマ代替・PSA10取引30日" + MARKETPLACE_FALLBACK_MIN_TRADES30 + "件未満" };
  if (!(market > 0) || !(lowest > 0)) return { active: false, reason: "フリマ代替・PSA10相場または最安出品が未取得" };
  if (market > lowest * MARKETPLACE_FALLBACK_MAX_MARKET_TO_LOWEST) return { active: false, reason: "フリマ代替・PSA10相場が最安出品より5%超高い" };
  return { active: true, reason: null };
}
function efficiencyDataText(card) {
  const saved = settingsPass?.cards?.get(card);
  if (saved !== undefined) return saved;
  const text = JSON.stringify(efficiencyDataKey(card));
  settingsPass?.cards?.set(card, text);
  return text;
}
function currentMarketView(card, reference = false) {
  const settings = settingsId('market-view', () => [state.currentMarketManualPrice,state.marketplaceFallback,computationFields.map(name=>state[name]),state.sourceUpdates,state.updateStatus?.sources?.toreca]);
  const key = `${reference}|${settings}|${efficiencyDataText(card)}`;
  const cache = reference ? efficiencyViewCache : currentMarketViewCache;
  const cached = cache.get(card);
  if (cached?.key === key && Date.now() < cached.expires) return cached.value;
  if (psaPlanProblem()) return {eligible:false,reasons:[psaPlanProblem()],cap:null,rawCap:null,capState:'unavailable',capLabel:'PSAプラン判断保留',economics:null,psa10Roi:null,warnings:[psaPlanProblem()]};
  if (!currentMarketModel || !card.buyLimits?.clean) return {eligible:false,reasons:["分析データ不足"],cap:null,rawCap:null,capState:'unavailable',capLabel:'データ不足で算出不可',economics:null,psa10Roi:null,warnings:[]};
  const input = buildScenarioInput(card, "clean", card.psa10);
  const buybackExit = decisionModel.conservativeBuybackExit({
    ...input, assumptions:input.assumptions, currentPsa10Price:card.psa10,
    centralPsa10Price:card.psa10, stressPsa10Price:card.psa10,
    rows:card.buybackAnalysis?.rows, buybackStoreMode:state.buybackStoreMode,
    selectedBuybackStores:state.selectedBuybackStores, storeTravelCost:state.storeTravelCost,
    deductionRate:state.buybackDeductionRate,
  });
  const source = state.updateStatus?.sources?.toreca;
  const checkedAt = Object.hasOwn(card, 'psa10ObservedAt') ? card.psa10ObservedAt : source?.date === String(state.sourceUpdates.toreca || "").slice(0,10)
    ? source.lastSuccessAt || state.sourceUpdates.toreca : state.sourceUpdates.toreca;
  const evaluator = reference ? currentMarketModel.evaluateReference : currentMarketModel.evaluate;
  const qualityScore = card.futurePriceForecast?.currentMarketQualityScore?.();
  const result = evaluator({card,qualityScore,assumptions:input.assumptions,
    marketUpdatedAt:checkedAt,manualPrice:state.currentMarketManualPrice,fee:state.fee,
    feeRate:state.saleFeeRate,extraCost:state.saleExtraCost,lockDays:state.lockDays,
    exitPolicy:state.exitPolicy,buybackExit,marketplaceFallback:marketplaceFallbackState(card,buybackExit).active}, decisionModel);
  cache.set(card,{key,value:result,expires:freshnessDeadline([card],Date.now())});
  return result;
}

function searchProfitView(card, mode = state.purchaseMode, explicitBasis = null) {
  return renderValue(card, `profit:${mode}:${explicitBasis}`, () => {
    const view = computeSearchProfitView(card, mode, explicitBasis);
    const forecast = card.futurePriceForecast;
    if (!view?.horizonDays || !forecast?.floorLearning || !view.label?.includes("91日中央予測")) return view;
    return { ...view, horizonDays: forecast.horizonDays, label: view.label.replace("91日中央予測", `${forecast.horizonDays}日中央予測`) };
  });
}

function psa9LossReference(card, buy) {
  const {fee, saleFeeRate, saleExtraCost, exitPolicy, psaPlan, lockDays} = state;
  const audit = card.psa9Audit;
  const price = audit?.estimated === false ? decisionModel.capPsa9SalePrice(audit.value, card.psa10) : audit?.value;
  const sale = explorationMetrics.meanSale(price,buy,fee,saleFeeRate,saleExtraCost);
  const format = value => fmt.format(Math.round(Math.abs(value)));
  const money = value => `${value < 0 ? '−' : value > 0 ? '+' : ''}${format(value)}円`;
  const shop = card.buyLimits?.clean?.buybackExit;
  const shopNet = storeBuybackExitUsable(shop) ? shop.scenarios.current.netPsa10 : null;
  const fleaNet = card.psa10 > 0 && Number.isFinite(card.psa10Net) ? card.psa10Net : null;
  const exits = [['フリマ',fleaNet],['買取',shopNet]];
  const red = exits.filter(([,net]) => Number.isFinite(net) && buy > 0 && net < buy + fee);
  const warnings = red.length ? `・PSA10でも${red.map(([label]) => label).join('・')}は赤字` : '';
  const pct = value => fmt.format(Math.round(value * 10) / 10);
  let retry = null;
  if (psaPlan === 'express') {
    const policy = marketplaceFallbackState(card,shop).active ? 'marketplace' : exitPolicy;
    const psa10Net = policy === 'marketplace' ? fleaNet : policy === 'buyback' ? shopNet
      : Number.isFinite(fleaNet) && Number.isFinite(shopNet) ? Math.min(fleaNet,shopNet) : null;
    // The retry comparison is against an immediate sale at the observed PSA9 price.
    const immediateSale = explorationMetrics.meanSale(audit?.value,buy,fee,saleFeeRate,saleExtraCost);
    const gain = Number.isFinite(psa10Net) && Number.isFinite(immediateSale.net) ? psa10Net - immediateSale.net : null;
    const threshold = gain == null ? '手取りのデータ不足で必要な昇格率は試算できません'
      : gain < fee || gain <= 0 ? 'PSA10に上がっても即売りの損益を下回ります'
      : `即売りより損を増やさないには PSA10 に上がる率が約${pct(fee / gain * 100)}%以上必要（失敗後もPSA9で売る前提）`;
    retry = `出し直し1回：追加 約${format(fee)}円・${lockDays}日。${threshold}`;
  }
  if (!(buy > 0) || sale.profit == null) {
    return {line: `PSA9 なら ${buy > 0 ? '価格・費用不足' : '買値未取得'}で試算できません${warnings}`,retry};
  }
  const source = audit.estimated !== false ? '推定' : audit.measurementType === 'aggregate' ? '国内集計値' : '国内実成約';
  const line = `PSA9 なら 約${money(sale.profit)}（買値の${pct(Math.abs(sale.profit) / buy * 100)}%${sale.profit > 0 ? 'の黒字' : ''}・${source}）${warnings}`;
  const detail = `買値 ${format(buy)}円・PSA9売価 ${format(price)}円・フリマ手取り ${money(sale.net).replace(/^\+/, '')}・鑑定料 ${format(fee)}円`;
  return {line,detail,retry};
}

function currentGuideSource(card) {
  const strict=currentMarketView(card);
  return strict.eligible ? strict : currentMarketView(card,true);
}
function currentProfitGuide(card) {
  return renderValue(card, 'current-profit-guide', () => {
    const view = currentGuideSource(card);
    return {...view,breakEvenCap:view.cap,breakEvenRawCap:view.rawCap,breakEvenState:view.capState,
      breakEvenLabel:view.capLabel,breakEvenNote:view.capNote,
      ...currentMarketModel.targetGuide(view,{fee:state.fee,minProfit:state.minExpectedProfit,
      minRoi:state.minExpectedRoi,rawMarket:card.priceAggregation?.value ?? card.price})};
  });
}
function referenceBuyView(card,now=Date.now()) {
  return renderValue(card,'reference-buy',()=>explorationMetrics.referenceBuy(card,currentProfitGuide(card),now));
}
function referenceSearchEnabled() { return !['store','median'].includes(state.calculationBuyMode) && state.efficiencyBuy==='reference-min'; }
function referenceEconomicsText(row) {
  return Number.isFinite(row?.annual)?'期待利益 '+signedExpectedMoney(row.profit).text+'／利益率 '+row.roi.toFixed(2)+'%／年換算 '+row.annual.toFixed(2)+'%':'算出不可：'+escapeHtml(row?.reason||'計算材料不足');
}
function guidePurchaseReference(card) {
  return renderValue(card,'guide-purchase-reference',()=>{
    const main=cardEfficiency(card),guide=currentProfitGuide(card),buy=guide.cap;
    const usable=guide.eligible&&guide.capState==='available'&&Number.isFinite(buy)&&buy>=0;
    if(!usable||!Number.isFinite(main.profit))return {profit:null,roi:null,annual:null,reason:!usable?'仕入れ目安が算出不可・仕入れ不能':main.reason||'主計算の売却条件が算出不可'};
    const result=explorationMetrics.efficiency({expectedSale:main.profit+main.purchasePrice+state.fee},buy,state.fee,
      main.investment-main.purchasePrice-state.fee,state.lockDays,state.efficiencySaleDays,state.efficiencyPayoutDays);
    return {...result,purchasePrice:buy,reason:result.annual==null?'費用・拘束日数が無効':null};
  });
}
function mainSaleReference(card) {
  return renderValue(card,'main-sale-reference',()=>{
    const e=cardEfficiency(card),view=currentMarketView(card,true),settings={feeRate:state.saleFeeRate,extra:state.saleExtraCost,deduction:state.buybackDeductionRate,travel:state.storeTravelCost,mode:state.buybackStoreMode,selected:state.selectedBuybackStores||[]};
    if(!Number.isFinite(e.profit))return {label:e.exitLabel,reason:e.reason||'主計算が算出不可',gross:null,net:null};
    const store=/^買取店/.test(e.exitLabel),days=/^obs(7|30|75|200)$/.test(state.efficiencyScenario)?Number(state.efficiencyScenario.slice(3)):null;
    if(days&&e.observation){
      const a=explorationMetrics.meanEfficiencyEconomics(state.psa10PeriodSummary,state.buybackObservationSummary,card,view,days,state.exitPolicy,settings);
      const gross=a.observed?.mean,travel=a.travelCost||0;
      return {label:e.exitLabel,scenario:e.scenario,gross,net:Number.isFinite(gross)?gross*(1-(store?state.buybackDeductionRate:state.saleFeeRate)/100)-state.saleExtraCost-travel:null};
    }
    const scenario=/^91日/.test(e.scenario)?state.efficiencyScenario:'current',key={central:'centralForecast',stress:'supplyStress'}[scenario];
    const net=key?(store?card.buyLimits?.clean?.buybackExit?.scenarios?.[scenario]?.netPsa10:card.buyLimits?.clean?.economicsScenarios?.currentPurchase?.[key]?.psa10Net):view.psa10Net;
    const travel=store?(card.buyLimits?.clean?.buybackExit?.scenarios?.current?.travelCost||0):0;
    const gross=Number.isFinite(net)?(net+state.saleExtraCost+travel)/(1-(store?state.buybackDeductionRate:state.saleFeeRate)/100):null;
    return {label:e.exitLabel,scenario:e.scenario,gross,net};
  });
}
function buybackAbsenceNote(card,main) {
  if(!/^買取店/.test(main.label||'')||!Number.isFinite(main.gross)||/^obs/.test(state.efficiencyScenario||''))return '';
  const note=marketModel.buybackExitAbsence(card.buyLimits?.clean?.buybackExit?.trustedRows,state.buybackShops);
  if(!note)return '';
  const stores=note.absent.map(row=>row.name+'（最終確認 '+cardDate(row.observedAt)+'）').join('、');
  const effect=note.ratio==null?'除くと2店未満で売値は算出不可'
    :note.ratio===1?'除いても売値は同じ'
    :'除いた場合の売値 '+saleReferenceYen(main.gross*note.ratio)+'（'+(note.ratio>1?'+':'')+((note.ratio-1)*100).toFixed(1)+'%）';
  return '<small class="buyback-warning buyback-absence-note">売値に使った'+note.total+'店中'+note.absent.length+'店は最新の買取一覧に無し：'+escapeHtml(stores)+'／'+effect+'。計算はこの店の価格を含めたまま（除いた売値は参考）。仕入れ前に店で確認</small>';
}
function saleReferenceShell(card) {
  return `${buybackAbsenceNote(card, mainSaleReference(card))}<details data-sale-reference="${escapeHtml(card.id)}"><summary>売価別の利益比較</summary><div></div></details>`;
}
// Opt-in (oneShopBuy=1, owner approval 2026-12-01): when only one shop has a price within 48 hours, use
// that shop's price as the purchase price instead of leaving the card uncalculated. Only the "one fresh
// source" gap is accepted; disputes, spec holds and other evidence gaps still stop the calculation.
// The Mintore reference price (not a sale price) is shown next to it as a check, never averaged in.
// A price without stock cannot be bought, so it never becomes the purchase price (owner approval 2026-12-24). Only the
// stockWatch evidence marks soldOut; the plain evidence does not, so the shop's own row is checked here for both.
const SINGLE_SHOP_GAPS=/^(?:新鮮な独立2店舗の中央値根拠不足|新鮮な採用根拠が1元以下・過去の複数元を単一店舗で代用しない|中央値の採用価格に古値・日時不明あり)$/;
function singleShopMedian(evidence,card,now=Date.now()){
  if(!state.singleShopBuy||!evidence||Number.isFinite(evidence.value)||evidence.independent!==1||!(evidence.displayValue>0)
    ||!(evidence.reasons||[]).length||!evidence.reasons.every(r=>SINGLE_SHOP_GAPS.test(r)))return evidence;
  const shop=(evidence.rows||[]).find(r=>r.origin&&r.fresh&&!r.soldOut&&r.price===evidence.displayValue);
  if(!shop)return evidence;
  const a=card.priceAggregation||{},rows=a.comparison?[...a.comparison.included,...a.comparison.excluded]:(a.included||[]);
  const listed=rows.filter(r=>r.source===shop.source&&r.value===shop.price);
  if(listed.length&&!listed.some(r=>r.available===true))return evidence;
  const mintore=rows.find(r=>/みんトレ/.test(r.source||'')&&r.value>0&&Date.parse(r.updatedAt)<=now&&now-Date.parse(r.updatedAt)<=48*3600000);
  const gapPct=mintore?Math.round((shop.price/mintore.value-1)*100):null;
  return {...evidence,value:shop.price,reasons:[],
    singleShop:{source:String(shop.source||'').replace(/状態A$/,''),price:shop.price,mintore:mintore?mintore.value:null,gapPct}};
}
function singleShopLabel(x){
  const gap=x.gapPct==null?'みんトレ素体価格なし':x.gapPct===0?'みんトレと同じ':x.gapPct>0?'みんトレより+'+x.gapPct+'%':'みんトレより'+Math.abs(x.gapPct)+'%安い';
  return '1店の値段・'+x.source+'（他店と未比較・'+gap+'）';
}
function profitOutcomeAudit(card,now=Date.now()) {
  return renderValue(card,'profit-outcome-audit',()=>{
    const median=explorationMetrics.referenceMedian(card,now),reasons=[];
    const buy=median.independent>=2?median.value:null;
    if(!Number.isFinite(buy))reasons.push(median.reasons.join('／')||'新鮮な独立2店舗の中央値根拠不足');
    const source=state.updateStatus?.sources?.toreca;
    const at=Object.hasOwn(card,'psa10ObservedAt')?card.psa10ObservedAt:source?.date===String(state.sourceUpdates.toreca||'').slice(0,10)?source.lastSuccessAt||state.sourceUpdates.toreca:state.sourceUpdates.toreca;
    const age=now-Date.parse(at),saleAge=now-Date.parse(card.psa10Audit?.lastTradeAt);
    if(!Number.isFinite(card.psa10)||card.psa10<=0)reasons.push('PSA10現在相場未取得');
    if(!Number.isFinite(age)||age<0||age>30*3600000)reasons.push('PSA10相場が古い・確認日時不明');
    if(card.psa10Audit?.measured&&(!Number.isFinite(saleAge)||saleAge<0||saleAge>30*86400000))reasons.push('個別成約が古い・成約日時不正');
    if(card.identityReviewRequired||card.dataQuality?.manualReview||decisionModel.hasBlockingDataAnomaly(card.dataQuality)||card.priceIntegrity?.disputed)reasons.push('仕様・価格照合保留');
    if(card.psa10Audit?.identityConfirmed===false||card.psa10Audit?.specificationMismatch||card.psa10Audit?.country&&card.psa10Audit.country!=='jp'||card.psa10Audit?.currency&&card.psa10Audit.currency!=='JPY')reasons.push('PSA10国内仕様・通貨の一致未確認');
    if(psaPlanProblem())reasons.push(psaPlanProblem());
    const sale=explorationMetrics.meanSale(card.psa10,buy,state.fee,state.saleFeeRate,state.saleExtraCost);
    if(!Number.isFinite(sale.net))reasons.push('買値・費用設定が無効');
    const market={buy,gross:card.psa10,net:reasons.length?null:sale.net,
      feeAmount:reasons.length?null:card.psa10*state.saleFeeRate/100,
      at,reason:reasons.join('／'),...explorationMetrics.singleGradeSale(reasons.length?null:sale.net,buy,state.fee,state.saleExtraCost)};
    const e=cardEfficiency(card,now),adopted=mainSaleReference(card),view=currentMarketView(card,true);
    const costs=Number.isFinite(e.investment)&&Number.isFinite(e.purchasePrice)?e.investment-e.purchasePrice-state.fee:null;
    const selected={...adopted,buy:e.purchasePrice,...explorationMetrics.singleGradeSale(adopted.net,e.purchasePrice,state.fee,costs)};
    const lowerNet=Number.isFinite(view.lowerGradePrice)?view.lowerGradePrice*(1-state.saleFeeRate/100)-state.saleExtraCost:null;
    const expectedSale=Number.isFinite(e.profit)?e.profit+e.purchasePrice+state.fee:null;
    return {market,selected,expected:{profit:e.profit,roi:e.roi,annual:e.annual,investment:e.investment,net:expectedSale,scenario:e.scenario,reason:e.reason},rate:view.assumedRate,rateSource:view.rateSource,lowerGrade:view.lowerGradePrice,lowerNet,psa9Type:view.psa9Type,psa9At:view.psa9UpdatedAt,fee:state.fee,extra:state.saleExtraCost,saleFee:state.saleFeeRate,deduction:state.buybackDeductionRate,travel:Number.isFinite(costs)?costs-state.saleExtraCost:null};
  });
}
function profitOutcomeMarkup(card) {
  const a=profitOutcomeAudit(card),pct=v=>Number.isFinite(v)?v.toFixed(2)+'%':'算出不可';
  const rows=[['PSA10現在相場・フリマ売却（取得率不使用）',a.market],['主計算の採用出口・PSA10売却（取得率不使用）',a.selected],['計算採用10率・非10売価を反映した期待値',a.expected]];
  return '<div class="sale-reference-rows">'+rows.map(([label,r])=>'<div><b>'+escapeHtml(label)+'</b><small>買値 '+saleReferenceYen(r.buy??a.selected.buy)+(r===a.expected?'／PSA10・非10を確率加重 → 期待手取り ':'／売価 '+saleReferenceYen(r.gross)+' → 手取り ')+saleReferenceYen(r.net)+'</small><span>利益 '+signedExpectedMoney(r.profit).text+'／利益率 '+pct(r.roi)+'</span><small>利益率の分母 '+saleReferenceYen(r.investment)+'（買値＋鑑定費＋投下諸費用）'+(r.reason?'／'+escapeHtml(r.reason):'')+'</small></div>').join('')+'</div><small>'+escapeHtml(a.expected.scenario||'シナリオ未取得')+'／計算採用10率 '+pct(Number.isFinite(a.rate)?a.rate*100:null)+'（'+escapeHtml(a.rateSource||'未取得')+'）／非10はPSA9 '+saleReferenceYen(a.lowerGrade)+' → フリマ手取り '+saleReferenceYen(a.lowerNet)+'（'+escapeHtml(a.psa9Type||'区分未取得')+'・確認 '+escapeHtml(cardDate(a.psa9At))+'）。鑑定費 '+saleReferenceYen(a.fee)+'／フリマ手数料 '+pct(a.saleFee)+'／買取減額 '+pct(a.deduction)+'（採用出口だけ適用）／設定済み諸費用 '+saleReferenceYen(a.extra)+'／店頭交通費 '+saleReferenceYen(a.travel)+'。費用は手取りから1回控除、分母では投下額として計上。買取の採用売価・期待手取りには既存モデルの円丸めあり。未入力のリペア等は含みません。</small>';
}
function profitOutcomeCsvFields(card) {
  const a=profitOutcomeAudit(card);
  return [a.market.buy??'',a.market.gross??'',a.market.net??'',a.market.profit??'',a.market.roi??'',a.market.investment??'',a.market.at||'',a.market.reason||'',a.selected.label||'',a.selected.scenario||'',a.selected.gross??'',a.selected.net??'',a.selected.profit??'',a.selected.roi??'',a.expected.profit??'',a.expected.roi??'',a.expected.investment??'',a.expected.annual??'',a.rate??'',a.rateSource||'',a.lowerGrade??'',a.lowerNet??'',a.fee,a.extra,a.travel??'',a.saleFee,a.market.feeAmount??''];
}
function marketplaceSaleComparisons(card,now=Date.now()) {
  const source=state.updateStatus?.sources?.toreca;
  const at=Object.hasOwn(card,'psa10ObservedAt')?card.psa10ObservedAt:source?.date===String(state.sourceUpdates.toreca||'').slice(0,10)?source.lastSuccessAt||state.sourceUpdates.toreca:state.sourceUpdates.toreca;
  const input=buildScenarioInput(card,'clean',card.psa10);
  const view=currentMarketModel.evaluateReference({card,assumptions:input.assumptions,marketUpdatedAt:at,fee:state.fee,
    feeRate:state.saleFeeRate,extraCost:state.saleExtraCost,lockDays:state.lockDays,exitPolicy:'marketplace',now},decisionModel);
  if(psaPlanProblem()){view.reasons=[...view.reasons,psaPlanProblem()];view.rawCap=null;}
  const median=explorationMetrics.referenceMedian(card,now),guide=currentProfitGuide(card);
  const buys=[{label:'素体中央値',price:median.independent>=2?median.value:null,reason:median.reasons?.join('／')||'新鮮な独立2店舗の中央値根拠不足'},
    {label:'利益確保の仕入れ目安',price:guide.eligible&&guide.capState==='available'?guide.cap:null,reason:'仕入れ目安が算出不可・仕入れ不能'}];
  const sales=[{label:'国内PSA10現在相場',gross:Number.isFinite(card.psa10)&&card.psa10>0?card.psa10:null,expectedSale:view.rawCap==null?null:view.rawCap+state.fee,reason:view.reasons.join('／'),latest:at,days:0,count:null,reference:true},
    ...[75,200].map(days=>{const a=explorationMetrics.observationEconomics(state.psa10PeriodSummary,card,view,days,'marketplace',state.saleFeeRate,state.saleExtraCost,now);return {label:days+'暦日観測平均',gross:a.observed.mean,expectedSale:a.expectedSale,reason:[...view.reasons,...a.reasons].join('／'),latest:a.observed.latest,days,count:a.observed.count,reference:a.observed.reference,warnings:a.warnings};})];
  const rows=sales.flatMap(sale=>buys.map(buy=>{
    const reason=buy.price==null?buy.reason:sale.reason;
    const e=explorationMetrics.efficiency({expectedSale:reason?null:sale.expectedSale},buy.price,state.fee,state.saleExtraCost,state.lockDays,state.efficiencySaleDays,state.efficiencyPayoutDays);
    return {buy:buy.label,purchasePrice:buy.price,...sale,...e,periodDays:sale.days,psa10Net:!sale.reason&&Number.isFinite(sale.gross)?sale.gross*(1-state.saleFeeRate/100)-state.saleExtraCost:null,reason:reason||(!Number.isFinite(e.annual)?'費用・拘束日数が無効':null)};
  }));
  return {rows,rate:view.assumedRate,rateSource:view.rateSource,lowerGrade:view.lowerGradePrice,lowerNet:Number.isFinite(view.lowerGradePrice)?view.lowerGradePrice*(1-state.saleFeeRate/100)-state.saleExtraCost:null,psa9Type:view.psa9Type,psa9At:view.psa9UpdatedAt,fee:state.fee,extra:state.saleExtraCost,feeRate:state.saleFeeRate,days:state.lockDays+state.efficiencySaleDays+state.efficiencyPayoutDays};
}
function mainSaleProvenance(card) {
  const main=cardEfficiency(card),store=/^買取店/.test(main.exitLabel||'');
  if(!Number.isFinite(main.annual))return '主計算の出口：'+(main.reason||'算出不可');
  const shops=main.observation?.stores?.map(id=>state.buybackShops?.[id]?.name||id)
    ||(card.buyLimits?.clean?.buybackExit?.trustedRows||[]).map(r=>r.shopName||r.shopId);
  return '主計算の出口：'+main.exitLabel+'／'+main.scenario+'。'+(store?
    (main.observation?'店舗別観測平均の中央値':'各店の現在・7日・30日の有効価格の保守値を店舗間で中央値化')+'（'+shops.join('／')+'）。店舗の実提示額とは別の保守計算値。実提示額は買取店舗の詳細を参照。フリマ相場や最高買取価格とは別。':
    '国内PSA10集計に販売手数料・設定済み諸費用を適用。');
}
function saleReferenceMarkup(card) {
  const c = marketplaceSaleComparisons(card);
  const rows = c.rows.map(r => {
    const heading = r.periodDays ? `${r.periodDays}日平均` : "現在相場";
    const guide = r.buy === "利益確保の仕入れ目安";
    const buy = guide && Number.isFinite(r.purchasePrice) ? "仕入れ目安" : `${r.buy} ${cardYen(r.purchasePrice)}`;
    return `<tr><th scope="row">${heading} × ${escapeHtml(buy)}</th><td>${cardYen(r.psa10Net)}</td><td>${referenceEconomicsText(r)}${r.warnings?.length ? `<small>${escapeHtml(r.warnings.join("／"))}</small>` : ""}</td></tr>`;
  }).join("");
  return `${profitOutcomeMarkup(card)}<small>${escapeHtml(mainSaleProvenance(card))}</small>
    <div class="table-scroll"><table><thead><tr><th>フリマ売却</th><th>PSA10手取り</th><th>期待値</th></tr></thead><tbody>${rows}</tbody></table></div>
    <small>売却手数料 ${cardPercent(c.feeRate)}／拘束 ${cardDays(c.days)}。評価・検索・並び順・候補・仕入れ上限・GOへ不使用。</small>`;
}
function currentGuideBreakEven(card) {
  const g=currentProfitGuide(card);
  return {...g,cap:g.breakEvenCap,rawCap:g.breakEvenRawCap,capState:g.breakEvenState,capLabel:g.breakEvenLabel,capNote:g.breakEvenNote};
}
let psa9GuideCache = new WeakMap();
function psa9GuideView(card,now=Date.now()) {
  const guide=currentProfitGuide(card), audit=card.psa9Audit || {}, problem=psaPlanProblem();
  const key=JSON.stringify([guide.cap,guide.capState,guide.eligible,state.fee,state.saleExtraCost,state.saleFeeRate,state.exitPolicy,
    state.psa9RatioAggregate,state.psa9RatioEstimate,audit,card.psa10,problem,card.repairRequired,card.repairCost]);
  const saved=psa9GuideCache.get(card);if(saved?.key===key&&now>=saved.at&&now<saved.expires)return saved.value;
  const source=audit.measurementType==='aggregate'&&/^PSA9集計値/.test(audit.source || '')?'みんトレ提供・国内PSA9集計':audit.source;
  const psa9SalePrice = audit.measurementType === "estimate" ? audit.value : decisionModel.capPsa9SalePrice(audit.value, card.psa10);
  const value=purchaseRatioModel.marketplaceAtGuide({guide,psa9:{...audit,source},psa9SalePrice,asOf:new Date(now).toISOString(),
    fee:state.fee,extraCost:state.saleExtraCost,saleFeeRate:state.saleFeeRate,exitPolicy:state.exitPolicy,
    referenceOptions:psa9RatioOptions(),planProblem:problem,repairRequired:card.repairRequired===true,repairCost:card.repairCost});
  const expiry=Date.parse(audit.updatedAt)+30*86400000+1;
  psa9GuideCache.set(card,{key,value,at:now,expires:expiry>now?Math.min(expiry,now+60000):now+60000});return value;
}
function psa9GuideExclusion(card) {
  if(state.purchaseMode==='snkr-raw'||state.purchaseMode==='normal'&&state.catalogScope!=='analysis')return null;
  if(!state.psa9AboveGuide&&state.psa9GuideMin==null&&!state.psa9CostWithin5&&state.psa9RoiMin==null)return null;
  const reasons=purchaseRatioModel.guideSearchReasons(psa9GuideView(card),{above:state.psa9AboveGuide,min:state.psa9GuideMin,within5:state.psa9CostWithin5,roiMin:state.psa9RoiMin});
  return reasons.length?reasons.join("／"):null;
}
function psa9GuideProvenance(card,view) {
  const audit=card.psa9Audit||{},aggregate=view.measurementType==='aggregate';
  const supplied=aggregate&&/みんトレ|PSA9集計値/.test(view.source||'');
  // Only provider-origin aggregates use the provider's page. Never link them
  // as if we collected directly from the upstream marketplace.
  const providerUrl=supplied&&/^(?:pk-|x-)\d+$/.test(card.id||'')?'https://toreca-souba.com/cards/'+card.id:null;
  const candidate=providerUrl||audit.sourceUrl||audit.url;
  let url=null;try{const u=new URL(candidate);if(u.protocol==='https:')url=u.href;}catch{}
  const source=supplied?'みんトレ提供・国内PSA9集計':view.source;
  const confirmation=aggregate?audit.updatedAt:audit.confirmedAt||audit.fetchedAt||audit.observedAt;
  const sale=view.measurementType==='actual'?(audit.latestSaleAt||audit.updatedAt):null;
  const method=view.measurementType==='estimate'?(audit.method||audit.estimationMethod||audit.source||'推定方法未確認'):null;
  return {source,url,confirmation,sale,method};
}
let recentPsa9Promise=null,recentPsa9Data=null,recentPsa9Failure=false;
function recentPsa9Markup(id,detail=false) {
  const known=uiDataManifest?.psa9RecentSaleIds;
  if(!Array.isArray(known))return '直近成約平均：要約版未確認';
  if(!known.includes(id))return '直近30日・7日成約平均 未取得（集計値とは別）';
  const row=recentPsa9Data?.cards?.[id];
  if(!row)return recentPsa9Failure?'直近成約平均：読込失敗（履歴不足とは別）':'直近成約平均あり・詳細で確認';
  return [30,7].map(d=>{const r=row[d];if(!r||!Number.isFinite(r.mean)||r.observedSales<1)return d+'日成約平均 未取得';
    const line=d+'日枠 '+(r.reference?'参考平均 ':'成約平均 ')+'¥'+fmt.format(Math.round(r.mean))+'／採用 '+r.observedSales+'件／最終 '+(r.latestSaleAt?new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date(r.latestSaleAt)):'未取得');
    return escapeHtml(line)+(detail?' <small>'+escapeHtml(r.start+'〜'+r.end+'・'+(r.reference?'期間全件網羅未確認':'期間全件確認')+'／確認 '+(row.confirmedAt||'未取得'))+'</small>'+r.sourceUrls.map(u=>'<a href="'+escapeHtml(u)+'" target="_blank" rel="noreferrer">成約出典</a>').join(' '):'');}).join(detail?'<br>':' ｜ ');
}
async function loadRecentPsa9(id) {
  if(!uiDataManifest?.psa9RecentSaleIds?.includes(id))return;
  if(!recentPsa9Promise){recentPsa9Promise=(async()=>{const r=await fetchJsonMaybe('./data/psa9-provenance-audit.json');
    if(!r?.recentSales?.cards)throw Error('PSA9 recent-sales summary load failed');recentPsa9Data=r.recentSales;})().catch(()=>{recentPsa9Failure=true;});}
  await recentPsa9Promise;
  updateRecentPsa9Markup();
}
function updateRecentPsa9Markup(){
  for(const node of document.querySelectorAll('[data-psa9-recent]'))node.innerHTML=recentPsa9Markup(node.dataset.psa9Recent);
  for(const node of document.querySelectorAll('[data-psa9-means]'))node.innerHTML=recentPsa9Markup(node.dataset.psa9Means,true)+'<small>参考表示のみ。既存集計値・利益計算・検索・GOへの自動切替なし。</small>';
}

const psa9GuideMarkupCache = new WeakMap();
function psa9GuidePanel(card, priceInHeadline = false) {
  const money=n=>Number.isFinite(n)?'¥'+fmt.format(Math.round(n)):'算出不可';
  const v=psa9GuideView(card);
  if(!priceInHeadline && psa9GuideMarkupCache.has(v))return psa9GuideMarkupCache.get(v);
  const p=psa9GuideProvenance(card,v);
  const type={actual:'個別実成約',aggregate:'集計・参考',estimate:'推定・参考'}[v.measurementType] || '区分未確認';
  const kind=v.price>0?(v.measurementType==='estimate'?'PSA9推定価格':'PSA9価格'):'PSA9未取得';
  const source=p.url?'<a href="'+escapeHtml(p.url)+'" target="_blank" rel="noreferrer">'+escapeHtml(p.source)+'</a>':escapeHtml(p.source);
  const stamp=p.confirmation?'確認 '+cardDate(p.confirmation):'確認日時未登録';
  const roi=Number.isFinite(v.roi)?(v.roi>0?'+':'')+v.roi.toFixed(1)+'%':'算出不可：'+(v.profitReasons[0]||'材料不足');
  const details=[
    '鑑定費込み比較：PSA9価格／（仕入れ目安＋鑑定費） '+(Number.isFinite(v.costCoveragePct)?v.costCoveragePct.toFixed(1)+'%':'算出不可')+'。比較費用 '+money(v.comparisonCost)+'、条件は95%以上（手数料前）。',
    '旧比較（鑑定費なし）：PSA9価格／仕入れ目安 '+(Number.isFinite(v.priceRatio)?v.priceRatio.toFixed(1)+'%':'算出不可')+'。PSA10率を掛けた期待利益率・購入GOとは別です。',
    '総投資 '+money(v.investment)+'＝目安＋鑑定費 '+money(v.fee)+'＋設定済み諸費用 '+money(v.extraCost)+(v.repairCost?'＋リペア費 '+money(v.repairCost):'')+'。PSA9売却額 '+money(v.salePrice)+'、PSA提出判断の売却手数料 '+money(v.sellingFee)+'、損益 '+signedExpectedMoney(v.profit).text+'。',
    'PSA8以下は未評価。',
    ...(p.sale?['最終成約 '+cardDate(p.sale)+'。確認日時とは別。']:[]),
    ...(p.method?['推定方法：'+p.method+'。推定基準 '+(v.updatedAt?cardDate(v.updatedAt):'未取得')]:[]),
    ...v.profitReasons
  ];
  const guideBasis = Number.isFinite(v.guide) ? '「上限の内訳」の仕入れ目安で購入' : '仕入れ目安未取得';
  const html='<div class="psa9-guide-inline"><div class="psa9-guide-price"><span>'+kind+'</span> <b class="'+(v.sourceReasons.length?'value-reference':'')+'">'+(priceInHeadline?'上の価格':v.price>0?money(v.price):'未取得')+'</b><small>'+escapeHtml(type)+'／'+source+'／'+escapeHtml(stamp)+'</small>'+(v.sourceReasons.length?'<small class="reference-warning">'+escapeHtml(v.sourceReasons[0])+'</small>':'')+'</div><div>PSA9取得時利益率・フリマ売却 <b class="'+numericTone(v.roi)+'">'+escapeHtml(roi)+'</b><small>'+guideBasis+'</small></div><small data-psa9-recent="'+escapeHtml(card.id)+'">'+recentPsa9Markup(card.id)+'</small><details data-psa9-detail="'+escapeHtml(card.id)+'"><summary>PSA9採算・価格比較</summary><div data-psa9-means="'+escapeHtml(card.id)+'">'+recentPsa9Markup(card.id,true)+'</div>'+details.map(t=>'<small>'+escapeHtml(t)+'</small>').join('')+(v.searchStatus!=='eligible'?'<small class="reference-warning">価格比較の検索：'+escapeHtml(v.searchStatus==='reference-disabled'?'参考採用OFF':v.comparisonReasons[0]||'根拠不足')+'</small>':'')+'</details></div>';
  if (!priceInHeadline) psa9GuideMarkupCache.set(v, html);
  return html;
}
function psa9GuideCsvFields(card) {
  const v=psa9GuideView(card),p=psa9GuideProvenance(card,v);return [v.price??'',v.measurementType,p.source,v.updatedAt||'',v.guide??'',v.priceRatio??'',v.investment??'',v.profit??'',v.roi??'',v.exitLabel,v.profitReasons.join('／'),v.searchStatus,state.psa9AboveGuide?1:0,state.psa9GuideMin??'',p.url||'',p.confirmation||'',p.sale||'',p.method||'',v.comparisonCost??'',v.costCoveragePct??'',state.psa9CostWithin5?1:0,state.psa9RoiMin??''];
}
function computeSearchProfitView(card, mode = state.purchaseMode, explicitBasis = null) {
  if(['store','median'].includes(state.calculationBuyMode) && !explicitBasis && mode!=='snkr-raw') {
    const buyMode=state.calculationBuyMode;
    const e=cardEfficiency(card,Date.now(),mode,state.efficiencyScenario,buyMode),source=currentMarketView(card,true),buy=e.purchasePrice;
    const profit=Number.isFinite(buy)&&Number.isFinite(source.psa10Net)?source.psa10Net-buy-state.fee:null;
    const offer=card.currentStoreOffer,median=e.medianEvidence;
    const dates=(median?.rows||[]).map(r=>r.observedAt).filter(d=>Number.isFinite(Date.parse(d))).sort();
    return {...source,basis:buyMode,purchaseKind:buyMode,purchasePrice:buy,purchaseSource:buyMode==='median'?`素体参考相場・中央値／独立${median?.independent??0}店舗`:offer?.source||'状態A価格未取得',purchaseAt:buyMode==='median'?dates[0]||null:offer?.updatedAt||null,
      eligible:Number.isFinite(e.annual),economics:Number.isFinite(e.profit)?{purchasePrice:buy,expectedProfit:e.profit,expectedRoi:e.roi,investment:e.investment,expectedSale:e.profit+buy+state.fee}:null,
      psa10Profit:profit,psa10Roi:profit!=null&&e.investment>0?profit/e.investment*100:null,
      label:e.basis+' × '+e.scenario,exitLabel:e.exitLabel,referenceOnly:e.calculationState==='reference',horizonDays:state.efficiencyScenario==='current'?0:FORECAST_HORIZON_DAYS,
      reason:e.reason,stress:null,comparisonCard:card};
  }
  if(referenceSearchEnabled() && !explicitBasis && mode!=='now' && mode!=='snkr-raw') {
    const e=cardEfficiency(card,Date.now(),mode), source=currentMarketView(card,true), buy=e.purchasePrice;
    const profit=Number.isFinite(buy)&&Number.isFinite(source.psa10Net)?source.psa10Net-buy-state.fee:null;
    return {...source,basis:'reference-min',purchaseKind:'reference-min',purchasePrice:buy,
      purchaseSource:e.basis,referenceBuyKind:e.referenceEvidence?.kind,eligible:Number.isFinite(e.annual),economics:Number.isFinite(e.profit)?{purchasePrice:buy,expectedProfit:e.profit,expectedRoi:e.roi,expectedSale:e.profit+buy+state.fee}:null,
      psa10Profit:profit,psa10Roi:profit!=null&&buy+state.fee>0?profit/(buy+state.fee)*100:null,
      label:e.basis+' × '+e.scenario,exitLabel:e.exitLabel,referenceOnly:true,horizonDays:state.efficiencyScenario==='current'?0:FORECAST_HORIZON_DAYS,reason:e.reason,stress:null};
  }
  if (mode !== 'now' && (explicitBasis || state.profitSearchBasis) === 'current-target') {
    const guide = currentProfitGuide(card), buy = guide.cap;
    const profit = buy != null && Number.isFinite(guide.psa10Net) ? guide.psa10Net - buy - state.fee : null;
    const psa9 = explorationMetrics.meanSale(guide.lowerGradePrice,buy,state.fee,state.saleFeeRate,state.saleExtraCost);
    return {...guide,eligible:guide.eligible && buy != null,basis:'current-target',purchaseKind:'current-target',purchaseSource:'利益確保の仕入れ目安で購入・仮定',
      purchasePrice:buy,psa9Profit:psa9.profit,psa10Profit:profit,
      psa10Roi:profit != null && guide.economics?.investment > 0 ? profit / guide.economics.investment * 100 : null,
      stress:null,referenceOnly:true,horizonDays:0,
      label:'利益確保の仕入れ目安で購入 × 現在出口相場（維持仮定・購入GOではない）'};
  }
  // Exploration uses the existing current-market economics, never the GO path.
  if (mode !== 'now' && (explicitBasis || state.profitSearchBasis) === 'current-cap') {
    const view = currentMarketView(card);
    const buy = view.eligible && view.capState === 'available' && Number.isFinite(view.cap) ? view.cap : null;
    const economics = explorationMetrics.atPurchase({expectedSale:Number.isFinite(view.rawCap) ? view.rawCap + state.fee : null},buy,state.fee);
    const profit = buy != null && Number.isFinite(view.psa10Net) ? view.psa10Net - buy - state.fee : null;
    const psa9 = explorationMetrics.meanSale(view.lowerGradePrice,buy,state.fee,state.saleFeeRate,state.saleExtraCost);
    return {...view,basis:'current-cap',purchaseKind:'current-cap',purchaseSource:'現相場損益分岐上限で購入・仮定',purchasePrice:buy,economics,psa9Profit:psa9.profit,stress:null,referenceOnly:true,horizonDays:0,
      psa10Profit:profit,psa10Roi:profit != null && buy + state.fee > 0 ? profit/(buy+state.fee)*100 : null,
      label:'現相場の期待損益分岐上限で購入 × 現在出口相場（維持仮定・推奨買値ではない）'};
  }
  if (mode === "current-market") {
    const view = currentMarketView(card);
    return {...view,basis:view.purchaseKind,referenceOnly:true,horizonDays:0,stress:null,
      label:`${view.purchaseKind === "store" ? "実店舗状態A価格" : view.purchaseKind === "manual" ? "手入力試算買値" : "購入価格未取得"} × 現在相場（維持仮定・購入GOではない）`};
  }
  const waitingModes = ["combined", "specified", "curated", "low-risk", "turnover", "bargain"];
  const basis = explicitBasis || (mode === "now" ? "store"
    : state.profitSearchBasis === "auto" ? (waitingModes.includes(mode) ? "limit" : "current") : state.profitSearchBasis);
  const clean = card.buyLimits?.clean;
  const policy = clean?.exitPolicy?.adoptedPolicy || "marketplace";
  const key = basis === "limit" ? "operationalLimit" : basis === "store" ? "storeOffer" : "currentPurchase";
  const purchasePrice = basis === "limit" ? clean?.finalMaxPrice : basis === "store" ? card.currentStoreOffer?.value : card.price;
  const marketRow = clean?.economicsScenarios?.[key];
  const shopRow = clean?.buybackEconomics?.[key];
  const choose = name => policy === "buyback" ? shopRow?.[name] || null
    : policy === "both" ? Number.isFinite(marketRow?.[name]?.expectedSale) && Number.isFinite(shopRow?.[name]?.expectedSale)
      ? marketRow[name].expectedSale <= shopRow[name].expectedSale ? marketRow[name] : shopRow[name] : null
    : marketRow?.[name] || null;
  const economics = choose("centralForecast");
  const shopNet = clean?.buybackExit?.scenarios?.current?.netPsa10;
  const psa10Net = policy === "buyback" ? shopNet
    : policy === "both" ? Number.isFinite(card.psa10Net) && Number.isFinite(shopNet) ? Math.min(card.psa10Net, shopNet) : null
    : card.psa10Net;
  const profit = Number.isFinite(purchasePrice) && Number.isFinite(psa10Net) ? psa10Net - purchasePrice - state.fee : null;
  const denominator = Number.isFinite(purchasePrice) ? purchasePrice + state.fee : 0;
  return {basis, purchasePrice, economics, stress:choose("supplyStress"), psa10Net:psa10Net ?? null, psa10Profit:profit,
    exitLabel:policy === "buyback" ? "買取店" : policy === "both" ? "買取店・フリマの低い手取り" : "フリマ",
    psa10Roi:profit != null && denominator > 0 ? profit / denominator * 100 : null,
    referenceOnly: Boolean(card.forecastPeriodMismatch), horizonDays:FORECAST_HORIZON_DAYS,
    label:`${basis === "limit" ? "安定重視上限" : basis === "store" ? "実店舗在庫価格" : "基準相場"} × ${FORECAST_HORIZON_DAYS}日中央予測${card.forecastPeriodMismatch ? "（期間不一致・参考）" : ""}`};
}

function compareSearchNumbers(a, b, ascending = false) {
  if (!Number.isFinite(a)) return Number.isFinite(b) ? 1 : 0;
  if (!Number.isFinite(b)) return -1;
  return ascending ? a - b : b - a;
}
function resultSorter() {
  if (state.sort === 'cardEfficiency-desc' || referenceSearchEnabled()) return sorters[state.sort];
  return ['combined','curated'].includes(state.purchaseMode) ? combinedPresetSort : sorters[state.sort];
}

const buyingComparisonSorts = /^(expectedProfit|expectedRoi|cardEfficiency)-(asc|desc)$/;
let explicitResultSort = null;

function cardEfficiency(card, now=Date.now(), mode=state.purchaseMode, selectedScenario=state.efficiencyScenario, selectedBuy) {
  if(selectedBuy===undefined)selectedBuy=['store','median'].includes(state.calculationBuyMode)?state.calculationBuyMode:state.efficiencyBuy;
  const passKey=`${mode}|${selectedScenario}|${selectedBuy}`;
  const passEntry=efficiencyRenderPass?.get(card)?.get(passKey);
  if(passEntry && now<passEntry.expires)return passEntry.value;
  const remember=entry=>{
    if(efficiencyRenderPass){let variants=efficiencyRenderPass.get(card);if(!variants)efficiencyRenderPass.set(card,variants=new Map());variants.set(passKey,entry);}
    return entry.value;
  };
  const observationDays = /^obs(7|30|75|200)$/.test(selectedScenario) ? Number(selectedScenario.slice(3)) : null;
  const settings = settingsId('efficiency', () => [state.marketplaceFallback,state.singleShopBuy,candidateStockPolicy(),state.calculationBuyMode,state.guideMode,state.profitSearchBasis,state.currentMarketManualPrice,state.efficiencyScenario,
    efficiencyFields.map(([,f])=>f === 'efficiencyMin' ? null : state[f]),state.fee,state.saleExtraCost,state.storeTravelCost,state.lockDays,state.exitPolicy,
    state.saleFeeRate,state.buybackDeductionRate,state.buybackStoreMode,state.selectedBuybackStores,state.sourceUpdates]);
  const key = `${passKey}|${settings}|${efficiencyDataText(card)}` + JSON.stringify([
    ['median','median-percent','reference-min'].includes(selectedBuy) && [card.priceAggregation?.value,card.priceAggregation?.included,card.priceAggregation?.comparison,card.identityReviewRequired,card.priceIntegrity?.disputed],selectedBuy==='reference-min' && [state.minExpectedProfit,state.minExpectedRoi,state.psaPlan],
    selectedScenario,observationDays && [state.psa10PeriodSummary?.asOf,state.psa10PeriodSummary?.version,state.psa10PeriodSummary?.periods,state.psa10PeriodSummary?.observationEvidenceIndices,state.psa10PeriodSummary?.cards?.[card.id],state.psa10PeriodSummary?.minimumObservationDays,state.psa10PeriodSummary?.staleObservationDays,state.buybackObservationSummary?.asOf,state.buybackObservationSummary?.shops,state.buybackObservationSummary?.cards?.[card.id],state.buybackObservationSummary?.captureHolds?.[card.id],state.buybackObservationSummary?.historyIdentityHolds?.[card.id]],
    ]);
  const variantKey=selectedBuy+':'+selectedScenario;
  const periodCache = observationDays || selectedBuy!==state.efficiencyBuy ? observationEfficiencyCache.get(card) || new Map() : null;
  const cached = periodCache ? periodCache.get(variantKey) : efficiencyCache.get(card);
  if (cached?.key === key && now < cached.expires) return remember(cached);
  const capBasis = selectedBuy === 'current-cap' || selectedBuy === 'auto' && state.profitSearchBasis === 'current-cap';
  const targetBasis = selectedBuy === 'auto' && state.profitSearchBasis === 'current-target' && mode !== 'now';
  const manualBasis = selectedBuy === 'manual' || selectedBuy === 'auto' && mode === 'current-market' && state.currentMarketManualPrice != null;
  const referenceBasis=selectedBuy==='reference-min',referenceEvidence=referenceBasis?referenceBuyView(card,now):null;
  const medianBasis=['median','median-percent'].includes(selectedBuy);
  let medianEvidence=medianBasis?singleShopMedian(candidateMedianEvidence(card,now),card,now):null;
  if(state.calculationBuyMode==='median' && medianBasis && medianEvidence.independent<2 && !medianEvidence.singleShop)medianEvidence={...medianEvidence,value:null,reasons:[...new Set([...medianEvidence.reasons,'新鮮な独立2店舗の中央値根拠不足'])]};
  const source = currentMarketView(card,true);
  const buy = referenceBasis ? referenceEvidence.value : medianBasis ? selectedBuy==='median-percent' ? Number.isFinite(state.medianBuyPct)&&state.medianBuyPct>0&&medianEvidence.value>0 ? Math.floor(medianEvidence.value*state.medianBuyPct/100) || null : null : medianEvidence.value : targetBasis ? currentProfitGuide(card).cap : capBasis ? source.eligible && source.capState === 'available' ? source.cap : null
    : manualBasis ? selectedBuy === 'manual' ? state.efficiencyManualPrice : state.currentMarketManualPrice
    : explorationMetrics.offerPrice(card.currentStoreOffer,now);
  const scenario = observationDays ? selectedScenario : capBasis || targetBasis || mode === 'current-market' ? 'current' : selectedScenario;
  const reason = buy == null ? referenceBasis ? referenceEvidence.reasons.join('／') : medianBasis ? medianEvidence.reasons.join('／') : capBasis ? '損益分岐上限算出不可' : manualBasis ? '手入力買値未設定' : card.purchasePriceStatus?.label || '新鮮な購入価格未取得'
    : !source.eligible ? source.reasons.join('／') : !observationDays && scenario !== 'current' && forecastPeriodMismatch(card.futurePriceForecast) ? forecastPeriodWarning(card.futurePriceForecast) : null;
  let economics = null, exitLabel = source.exitLabel, travel = 0;
  const average = observationDays ? explorationMetrics.meanEfficiencyEconomics(state.psa10PeriodSummary,state.buybackObservationSummary,card,source,observationDays,state.exitPolicy,
    {feeRate:state.saleFeeRate,extra:state.saleExtraCost,deduction:state.buybackDeductionRate,travel:state.storeTravelCost,mode:state.buybackStoreMode,selected:state.selectedBuybackStores||[]},now) : null;
  if (!reason) {
    const storeExit = card.buyLimits?.clean?.buybackExit;
    let usesStore = state.exitPolicy === 'buyback';
    if (average) {
      economics = average.reasons.length ? null : average;
      travel = average.travelCost || 0;
      usesStore = false;
    }
    else if (scenario === 'current') {
      economics = {expectedSale:source.rawCap + state.fee};
      usesStore = state.exitPolicy === 'buyback' || state.exitPolicy === 'both' && Number.isFinite(storeExit?.scenarios?.current?.expectedSale) && Math.abs(storeExit.scenarios.current.expectedSale - economics.expectedSale) < 1e-6;
    }
    else {
      const clean=card.buyLimits?.clean, name=scenario === 'central' ? 'centralForecast' : 'supplyStress';
      const market=clean?.economicsScenarios?.currentPurchase?.[name], store=clean?.buybackEconomics?.currentPurchase?.[name];
      economics = state.exitPolicy === 'marketplace' ? market : state.exitPolicy === 'buyback' ? store
        : Number.isFinite(market?.expectedSale) && Number.isFinite(store?.expectedSale) ? market.expectedSale <= store.expectedSale ? market : store : null;
      usesStore = economics != null && economics === store;
    }
    if (usesStore) travel = storeExit?.scenarios?.current?.travelCost || 0;
    exitLabel = average ? average.exitLabel : source.marketplaceFallback ? source.exitLabel : state.exitPolicy === 'both' ? `${usesStore ? '買取店' : 'フリマ'}（両出口の保守側）` : source.exitLabel;
  }
  const result = {...explorationMetrics.efficiency(economics,buy,state.fee,state.saleExtraCost+travel,state.lockDays,state.efficiencySaleDays,state.efficiencyPayoutDays),
    purchasePrice:buy,singleShop:medianEvidence?.singleShop||null,basis:referenceBasis ? '参考買値・'+referenceEvidence.label+'（購入保証なし）' : medianBasis ? selectedBuy==='median-percent' ? '中央値の'+state.medianBuyPct+'%・仮定（購入保証なし）' : medianEvidence?.singleShop ? singleShopLabel(medianEvidence.singleShop) : '素体参考相場・中央値（購入保証なし）' : targetBasis ? '利益確保の仕入れ目安・仮定' : capBasis ? '現相場損益分岐上限・仮定' : manualBasis ? '手入力買値・仮定' : '実店舗状態A価格',
    scenario:average ? `${observationDays}暦日内PSA10観測平均 × 現在PSA9・混合仮定` : scenario === 'current' ? '現在出口相場が続く仮定' : `${card.futurePriceForecast?.horizonDays ?? FORECAST_HORIZON_DAYS}日${scenario === 'central' ? '中央予測' : card.futurePriceForecast?.floorLearning?.average ? '相場下落想定' : '供給ストレス'}`,
    exitLabel,reason:reason || (average?.reasons.length ? average.reasons.join('／') : !economics ? '選択した出口・シナリオのデータ不足' : null),warnings:[...(source.warnings || []),...(average?.warnings || []),...(medianEvidence?.warnings || [])],capBasis,referenceOnly:true,medianEvidence,referenceEvidence,
    calculationState:referenceBasis || medianBasis || average?.observed.reference ? 'reference' : source.calculationState || 'calculated',blockingReasons:[...(source.reasons || []),...(average?.reasons || []),...(medianEvidence?.reasons || [])],referenceReasons:[...(source.referenceReasons || []),...(medianBasis ? ['中央値で購入する参考比較・実購入とは別'] : []),...(average?.observed.reference ? ['観測平均の欠測・取得根拠不足'] : [])],observation:average?.observed || null};
  if(selectedBuy==='median-percent' && buy==null && !result.reason)result.reason='中央値または購入割合が無効';
  if (result.annual == null && !result.reason) result.reason='拘束日数・費用・投下額を確認';
  if (result.annual == null) result.calculationState='unavailable';
  const nextJstDay = Math.floor((now+9*3600000)/86400000)*86400000+86400000-9*3600000;
  const entry={key,value:result,expires:Math.min(freshnessDeadline([card],now),average ? nextJstDay : Infinity,average?.expiresAt ?? Infinity,medianEvidence?.expiresAt ?? Infinity,referenceEvidence?.expiresAt ?? Infinity)};
  if(periodCache){periodCache.set(variantKey,entry);observationEfficiencyCache.set(card,periodCache);}
  else efficiencyCache.set(card,entry);
  return remember(entry);
}
function cardEfficiencyCsvFields(card,e=cardEfficiency(card)) {
  return [e.purchasePrice ?? '',e.basis,e.scenario,e.exitLabel,e.profit ?? '',e.investment ?? '',e.roi ?? '',e.days ?? '',e.annual ?? '',e.reason || '',e.calculationState,e.warnings.join('／'),efficiencySearchValue(e) != null ? '採用' : '対象外'];
}
function efficiencySearchValue(row) {
  if (row.observation?.reference && !state.observationIncludeReference) return null;
  return row.calculationState === 'reference' && !state.efficiencyIncludeReference ? null : row.annual;
}
function efficiencySummary(cards) {
  const counts={calculated:0,reference:0,unavailable:0,reasons:{},referenceReasons:{},categories:{}};
  for (const card of cards) {
    const row=cardEfficiency(card); counts[row.calculationState]++;
    const reasons=row.calculationState === 'unavailable' ? row.blockingReasons.length ? [...row.blockingReasons,...(row.purchasePrice == null ? [row.reason] : [])] : [row.reason] : [];
    for (const reason of new Set(reasons.filter(Boolean))) counts.reasons[reason]=(counts.reasons[reason]||0)+1;
    const category=r=>/機能|未生成|未整備/.test(r)?'機能・要約未実装':/期間不一致/.test(r)?'中央・ストレスの予測期間不一致':/購入価格|買値|在庫|仕入れ価格|期限/.test(r)?'買値未取得・期限切れ':/買取出口|出口・/.test(r)?'買取出口不足':/平均|観測/.test(r)?'平均未取得・古値':/PSA9|想定10率|取得率/.test(r)?'PSA9・取得率不足':'仕様・価格対立・その他';
    for(const group of new Set(reasons.filter(Boolean).map(category)))counts.categories[group]=(counts.categories[group]||0)+1;
    if (row.calculationState === 'reference') for (const reason of row.referenceReasons) counts.referenceReasons[reason]=(counts.referenceReasons[reason]||0)+1;
  }
  return counts;
}
let efficiencyAuditCards = [], efficiencyAuditFiltered = [];
function renderEfficiencySummary(target) {
  if (!target) return;
  if (!target.dataset.efficiencyListener) {
    target.dataset.efficiencyListener = '1';
    target.addEventListener('toggle', () => renderEfficiencySummary(target));
  }
  let html = '<summary>資金効率の算出状況（開くと集計）</summary>';
  if (target.open) {
    const pool = state.efficiencyMin == null ? efficiencyAuditFiltered
      : (efficiencyAuditCards ?? calculatedCardsForSearch(state.cards)).filter(c => !cardSearchExclusions(c, {efficiency:false}).length);
    const counts = efficiencySummary(pool);
    const reasonList = Object.entries(counts.categories||{}).map(([reason,count]) => `${reason} ${count}枚`).join('／')+'。個別理由：'+Object.entries(counts.reasons).map(([reason,count]) => `${reason} ${count}枚`).join('／');
    const referenceList = Object.entries(counts.referenceReasons).map(([reason,count]) => `${reason} ${count}枚`).join('／')+`。資金効率参考値 ${state.efficiencyIncludeReference ? 'ON' : 'OFF'}／参考平均 ${state.observationIncludeReference ? 'ON' : 'OFF'}（欠測平均の検索・順位採用は両方ONが必要）`;
    html = `<summary>資金効率：算出可能${counts.calculated}／参考計算可能${counts.reference}／算出不可${counts.unavailable}枚</summary><small>資金効率条件適用前の候補${pool.length}枚（読込済み・他検索条件適用後）。最終表示${efficiencyAuditFiltered.length}枚。参考値は${state.efficiencyIncludeReference ? '検索に含む' : '資金効率検索・順位の対象外'}。理由は重複あり・段階除外数とは別。<br>参考理由：${escapeHtml(referenceList||'なし')}<br>算出不可：${escapeHtml(reasonList||'なし')}。参考計算の復帰はデータ補完や購入GOへの昇格ではありません。</small>`;
  }
  if (target.dataset.efficiencyMarkup !== html) {
    target.innerHTML = html;
    target.dataset.efficiencyMarkup = html;
  }
}
function compactWarningText(values) {
  const labels=[
    [/価格対立|誤紐付け|仕様.*(?:不一致|保留)|手動確認/,'価格・仕様の確認待ち'],
    [/PSA9(?:価格|売値|売価)(?:自体)?(?:が|は|[:：])?(?:未取得|不足|なし)/,'PSA9価格未取得'],
    [/PSA9.*(?:日時|確認日|更新日)|日時.*PSA9/,'PSA9日時未確認・参考'],
    [/PSA8|非10/,'非10はPSA9仮置き・PSA8以下未評価'],
    [/PSA10.*(?:古い|古値|日時不明)/,'PSA10相場の鮮度不足'],
    [/古値|古い|期限超過|日時不明/,'古値・日時不明の根拠あり'],
    [/(?:中央値|採用根拠|独立).*?(?:不足|1元|未確認)/,'中央値の新鮮な独立根拠不足'],
    [/買取.*(?:不足|未取得|未確認)|出口.*不足/,'選択した買取出口が不足'],
    [/平均.*現在.*高|平均.*下落/,'平均基準は下落局面で楽観的'],
    [/期間.*(?:未検証|不一致|不足)|返却.*(?:不一致|未評価)/,'返却期間の予測は未検証']
  ];
  return [...new Set((values||[]).filter(Boolean).map(value=>{
    const text=String(value),label=labels.find(([pattern])=>pattern.test(text));
    return label?label[1]:text.length>38?text.slice(0,35)+'…':text;
  }))].join('／');
}
function cardEfficiencyDetails(card, view, row, offer) {
  const now = Date.now();
  const median = cardEfficiency(card, now, state.purchaseMode, state.efficiencyScenario, "median");
  const store = cardEfficiency(card, now, state.purchaseMode, state.efficiencyScenario, "store");
  const evidence = median.medianEvidence;
  const basis = (label, item) => {
    const same = item.purchasePrice === row.purchasePrice && item.annual === row.annual && item.profit === row.profit;
    const price = item.purchasePrice === view.purchasePrice || item.purchasePrice === offer.price ? "" : ` ${cardYen(item.purchasePrice)}`;
    return same ? "" : `<tr><th scope="row">${label}${price}</th><td>${signedExpectedMoney(item.profit).text}／${cardPercent(item.roi)}／${cardPercent(item.annual)}</td></tr>`;
  };
  const comparisons = basis("参考中央値", median) + basis("実店舗状態A", store);
  const o = row.observation;
  const notes = [...new Set([row.reason, ...(row.blockingReasons || []), ...(row.warnings || [])].filter(Boolean))];
  return `<p>${escapeHtml(view.label || "")}／買値確認 ${escapeHtml(cardDate(view.purchaseAt))}</p>
    <table class="card-key-table"><tbody>
      <tr><th scope="row">PSA10時利益／利益率</th><td class="${numericTone(view.psa10Profit)}">${signedExpectedMoney(view.psa10Profit).text}／${cardPercent(view.psa10Roi)}</td></tr>
      <tr><th scope="row">総投下額</th><td>${cardYen(row.investment)}</td></tr>
      <tr><th scope="row">拘束の内訳</th><td>返却 ${cardDays(state.lockDays)}／売却 ${cardDays(state.efficiencySaleDays)}／入金 ${cardDays(state.efficiencyPayoutDays)}</td></tr>
      ${comparisons}
    </tbody></table>
    ${row.capBasis ? "<small>損益分岐上限で購入した場合の期待利益は、切下げ端数を除きほぼ0。</small>" : ""}
    ${o ? `<small>採用 ${o.days}日平均／${o.count ?? 0}観測日／最終 ${escapeHtml(cardDate(o.latest))}／根拠未確認${o.unverifiedDays ?? "—"}日${o.source ? `／${escapeHtml(o.source)}` : ""}${o.stores?.length ? `／${escapeHtml(o.stores.map(id => state.buybackShops[id]?.name || id).join("・"))}` : ""}</small>` : ""}
    ${notes.length ? `<p>${notes.map(escapeHtml).join("／")}</p>` : ""}
    ${evidence ? `<details data-median-evidence="${escapeHtml(card.id)}"><summary>中央値の採用元（${evidence.count ?? 0}元）</summary><div></div></details>` : ""}
    ${periodEfficiencyPanel(card, now)}
    <details data-efficiency-comparison="${escapeHtml(card.id)}"><summary>売却先・期間別の期待利益率</summary><div></div></details>`;
}

function renderMedianEfficiencyEvidence(panel,card) {
  const row=cardEfficiency(card,Date.now(),state.purchaseMode,state.efficiencyScenario,'median'),e=row.medianEvidence;
  const money=n=>Number.isFinite(n)?'¥'+fmt.format(n):'未取得';
  panel.querySelector('div').innerHTML=`<small>採用${e.count}元／独立店舗${e.independent}／内訳未確認${e.unknown}。価格幅 ${money(e.min)}〜${money(e.max)}。同一店舗/転載を重複加算せず、古値を最新扱いしません。販売価格と成約相場は別です。<br>${[...e.rows,...(e.omitted || [])].map(r=>escapeHtml(`${r.source} ${money(r.price)}／${r.kind || r.reason}／個別確認${cardDate(r.observedAt)}／${r.fresh?'48時間内・採用根拠':'不採用・履歴保持'}／${r.origin || '内訳未確認'}`)).join('<br>')}<br>${escapeHtml(row.scenario)}／${escapeHtml(row.exitLabel || '未取得')}／${escapeHtml(row.reason || '参考試算')}。選択した買値の効率だけを検索・順位へ採用。購入GOとは別。</small>`;
}
// Owner 12-24: the four periods follow the profit drawn at the top of the card. When the card has a profit but no period can be
// worked out, they use the same price (今の最安 or ギリギリライン) and the same switch to フリマ, with the same two gates.
// Display only: the 観測平均 scenarios used by search and sorting still go through cardEfficiency.
function periodEfficiencyRows(card,now=Date.now()) {
  const rows=explorationMetrics.observationPeriods.map(days=>cardEfficiency(card,now,state.purchaseMode,'obs'+days));
  if(rows.some(row=>Number.isFinite(row.annual)))return {rows,note:null};
  const main=cardEfficiency(card,now,state.purchaseMode,'current');
  const other=Number.isFinite(main.profit)?null:profitAlternative(card,sheetStressLine(card),main.reason,publishedSheetPlans(card));
  const price=other?.price??(Number.isFinite(main.profit)?main.purchasePrice:null);
  if(!(price>0))return {rows,note:null,gap:profitGapText(main.reason)};
  const view=currentMarketView(other?.card||card,true),flea=view.marketplaceFallback?{active:true}:marketplaceFallbackState(card,null);
  const settings={feeRate:state.saleFeeRate,extra:state.saleExtraCost,deduction:state.buybackDeductionRate,travel:state.storeTravelCost,mode:state.buybackStoreMode,selected:state.selectedBuybackStores||[]};
  const at=policy=>explorationMetrics.observationPeriods.map((days,i)=>{
    const average=explorationMetrics.meanEfficiencyEconomics(state.psa10PeriodSummary,state.buybackObservationSummary,card,view,days,policy,settings,now);
    const usable=!average.reasons.length;
    return {...rows[i],...explorationMetrics.efficiency(usable?average:null,price,state.fee,state.saleExtraCost+(average.travelCost||0),state.lockDays,state.efficiencySaleDays,state.efficiencyPayoutDays),
      purchasePrice:price,basis:other?'期待利益と同じ買値':main.basis,exitLabel:average.exitLabel,observation:average.observed,warnings:average.warnings||[],
      reason:usable?null:average.reasons.join('／'),calculationState:usable?'reference':'unavailable'};
  });
  const own=view.marketplaceFallback?[]:at(state.exitPolicy);
  if(own.some(row=>Number.isFinite(row.annual)))return {rows:own,note:null};
  const market=flea.active?at('marketplace'):[];
  if(market.some(row=>Number.isFinite(row.annual)))return {rows:market,note:'買取店の平均が足りないため、フリマで売った場合'};
  return {rows:own.length?own:market,note:null,gap:[...new Set((own.length?own:market).map(row=>explorationMetrics.efficiencyUnavailableLabel(row)))].join('・')+(flea.reason?'・'+fleaGapText(flea.reason):'')};
}
function fleaGapText(reason) {
  return /5%超高い/.test(reason||'')?'フリマの相場も今の最安出品より5%超高く使えない':/件未満/.test(reason||'')?'フリマの取引も月5件未満で使えない':'フリマの相場も足りない';
}
function periodEfficiencyPanel(card,now=Date.now(),compact=false) {
  const {rows,note,gap}=periodEfficiencyRows(card,now);
  const summary=explorationMetrics.periodEfficiencyAverage(rows);
  const rate=n=>Number.isFinite(n)?n.toFixed(2)+'%':'算出不可';
  const unavailable=rows.filter(r=>!Number.isFinite(r.annual));
  const causes=[...new Set(unavailable.map(r=>explorationMetrics.efficiencyUnavailableLabel(r)))];
  const shortReason=causes.length?`<small class="reference-warning">算出不可：${escapeHtml(causes.join('／'))}</small>`:'';
  if(compact)return `<section class="period-efficiency compact-periods"><div class="period-efficiency-heading"><strong>4期間の資金効率・参考平均</strong><b class="${numericTone(summary.annual)}" data-period-efficiency-mean="${summary.annual??''}">${rate(summary.annual)}</b><span>採用${summary.adopted}/4${summary.reference?'・参考':''}</span></div>${shortReason}<div class="period-efficiency-values">${rows.map((r,i)=>`<div><span>${explorationMetrics.observationPeriods[i]}日 <b class="${numericTone(r.annual)}">${rate(r.annual)}</b></span><small>${r.observation?.count??'未取得'}/${explorationMetrics.observationPeriods[i]}日${r.calculationState==='reference'?'・参考':''}／最終${escapeHtml(r.observation?.latest||'未取得')}</small></div>`).join('')}</div></section>`;
  // Nothing to show for any period: one plain reason instead of the same reason four times.
  if(gap&&!summary.adopted)return `<section class="period-efficiency" data-period-efficiency="${escapeHtml(card.id)}"><div class="period-efficiency-heading"><strong>4期間の資金効率・参考平均</strong><b data-period-efficiency-mean="">—</b><span>採用0/${summary.total}期間</span></div><small>出ない理由：${escapeHtml(gap)}</small></section>`;
  const values=rows.map((e,i)=>{
    const days=explorationMetrics.observationPeriods[i],o=e.observation;
    const count=o?.count,missing=Number.isInteger(count)?days-count:null;
    const evidence=o?.exitObservations ? Object.entries(o.exitObservations).map(([exit,v])=>`${exit==='marketplace'?'フリマ':'買取'} ${v.count??'未取得'}/${days}日・最終${v.latest||'未取得'}・欠測${Number.isInteger(v.count)?days-v.count:'未集計'}日`).join(' / ') : `${count??'未取得'}/${days}日${missing==null?'':'・欠測'+missing+'日'} / 最終${o?.latest||'未取得'}`;
    return `<div><span>${days}日 <b class="${numericTone(e.annual)}">${rate(e.annual)}</b></span><small>${e.annual==null?'算出不可':e.calculationState==='reference'?'参考値':'観測充足'} / ${escapeHtml(evidence)}${o?.unverifiedDays!==0?' / 取得根拠未確認'+(o?.unverifiedDays??'未集計')+'日':''}${e.annual==null?' / '+escapeHtml(e.reason||'材料不足'):efficiencySearchValue(e)==null?' / 検索対象外（参考採用設定）':''}</small></div>`;
  }).join('');
  const first=rows.find(e=>Number.isFinite(e.annual))||rows[0];
  const optimistic=rows.some(e=>e.warnings.some(w=>w.includes('楽観的')));
  return `<section class="period-efficiency" data-period-efficiency="${escapeHtml(card.id)}"><div class="period-efficiency-heading"><strong>4期間の資金効率・参考平均</strong><b class="${numericTone(summary.annual)}" data-period-efficiency-mean="${summary.annual??''}">${rate(summary.annual)}</b><span>採用${summary.adopted}/${summary.total}期間${summary.reference?'・観測不足を含む参考':''}</span></div><div class="period-efficiency-values">${values}</div><small>${note?escapeHtml(note)+'。':''}${escapeHtml(first.basis)} ${Number.isFinite(first.purchasePrice)?'¥'+fmt.format(first.purchasePrice):'未取得'} / 返却・売却・入金待ち計${first.days??'未取得'}日 / 同じ費用・想定10率・出口方針。PSA10だけ期間別平均、非10は現在国内PSA9仮置き・PSA8以下未評価。期間は重複し、4つの独立予測や返却時利益の平均ではありません。表示専用・検索条件/GOへ反映しません。${optimistic?'平均が現在価格より高い期間あり：下落局面で楽観化する可能性。平均回帰・将来売価の保証なし。':''}</small></section>`;
}
function renderEfficiencyComparison(panel, card) {
  const now = Date.now();
  const main = searchProfitView(card);
  const selected = cardEfficiency(card, now), periods = periodEfficiencyRows(card, now).rows;
  const rows = ['current', 'obs7', 'obs30', 'obs75', 'obs200'].map(scenario => {
    const e = scenario === 'current' ? cardEfficiency(card, now, state.purchaseMode, scenario) : periods[explorationMetrics.observationPeriods.indexOf(Number(scenario.slice(3)))];
    const same = e.scenario === selected.scenario && e.roi === main.economics?.expectedRoi;
    const annualText = scenario === 'current' && e.annual !== selected.annual ? `<small>年換算 ${cardPercent(e.annual)}</small>` : '';
    return `<tr><th>${escapeHtml(e.scenario)}</th><td>${escapeHtml(e.exitLabel)}</td><td>${same ? "上の期待利益率" : cardPercent(e.roi)}${annualText}</td><td>${escapeHtml(e.reason || (e.calculationState === 'reference' ? '参考・根拠不足' : '仮定'))}</td></tr>`;
  });
  panel.querySelector('div').innerHTML = `<div class="table-scroll"><table><thead><tr><th>売価仮定</th><th>採用出口</th><th>期待利益率</th><th>状態</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function purchaseBelowCurrentCapReason(card) {
  const status = card.purchasePriceStatus?.code;
  const offer = card.currentStoreOffer;
  if (!offer) return status === "expired" ? "購入価格比較・期限超過" : status === "out-of-stock" ? "購入価格比較・在庫なし" : status === "stopped" ? "購入価格比較・取得停止" : "購入価格比較・未取得";
  const age = offer.updatedAt ? (Date.now() - Date.parse(offer.updatedAt)) / 3600000 : NaN;
  if (offer.available !== true) return "購入価格比較・在庫なし";
  if (offer.fresh !== true || !Number.isFinite(age) || age < 0 || age > 48) return "購入価格比較・期限超過または日時不明";
  const comparison = purchaseExploration(card);
  if (comparison.price == null) return "購入価格比較・期限超過または日時不明";
  if (!Number.isFinite(comparison.cap)) return "購入価格比較・上限算出不可";
  return comparison.price < comparison.cap ? null : "購入価格比較・上限以上（同額含む）";
}

function purchaseExploration(card,now=Date.now()) {
  const price = referenceSearchEnabled() ? referenceBuyView(card,now).value : explorationMetrics.offerPrice(card.currentStoreOffer,now);
  const limit = card.buyLimits?.clean, assumptions = limit?.assumptions;
  const display = state.profitSearchBasis === 'current-target' && state.purchaseMode !== 'now' ? currentGuideBreakEven(card) : state.purchaseMode === 'current-market' || state.profitSearchBasis === 'current-cap' && state.purchaseMode !== 'now' ? currentMarketView(card) : limitDisplayModel.classifyCap(
    card.psa10 > 0 ? Object.hasOwn(limit || {},'currentBreakEvenRaw') ? limit.currentBreakEvenRaw : limit?.currentBreakEvenMaxPrice : null);
  const materialReady = Number.isFinite(assumptions?.hitRate) && assumptions.hitRate >= 0 && assumptions.hitRate <= 1
    && Number.isFinite(assumptions?.lowerGradePrice) && assumptions.lowerGradePrice > 0 && !psaPlanProblem();
  const identityDisputed = card.dataQuality?.manualReview || decisionModel.hasBlockingDataAnomaly(card.dataQuality) || card.priceIntegrity?.disputed
    || (card.priceAggregation?.comparison || card.priceAggregation)?.conflicted || card.buybackAggregation?.conflicted;
  const cap = materialReady && !identityDisputed && display.capState === 'available' ? display.cap : null;
  const warnings = [];
  if (card.psa9Audit?.estimated !== false) warnings.push('参考値・PSA9推定値');
  else if (!Number.isFinite(Date.parse(card.psa9Audit.latestSaleAt || card.psa9Audit.updatedAt))) warnings.push('参考値・PSA9日時未確認');
  else if (now - Date.parse(card.psa9Audit.latestSaleAt || card.psa9Audit.updatedAt) > 30 * 86400000) warnings.push('参考値・PSA9価格が古い');
  if (limit?.exitPolicy?.dataShortage) warnings.push('表示上限は買取不足時のフリマ参考値');
  return {price,cap,headroom:price != null && Number.isFinite(cap) ? explorationMetrics.percent(cap,price) : null,warnings,referenceOnly:true,
    reason:price == null ? card.purchasePriceStatus?.label || '新鮮な購入価格なし' : identityDisputed ? '価格対立・仕様確認待ち'
      : !materialReady ? '上限の計算材料不足' : display.reasons?.[0] || display.capLabel || '上限算出不可'};
}
function postingCoverage(card) {
  return explorationMetrics.coverage(state.buybackPostingCoverage,card.id,state.buybackStoreMode,state.selectedBuybackStores || []);
}
const buybackSupportCache = new WeakMap();
function fulfilmentLabel(mode) {
  return mode === 'both' ? '店頭・郵送' : mode === 'store' ? '店頭' : '郵送';
}
const buybackSupportDetails = new Map(), buybackSupportDetailRequests = new Map();
function cardBuybackSupport(card, now = Date.now(), detailed = false) {
  const summary = state.buybackObservationSummary;
  const currentSource={cards:state.shopBuybacks||{}};
  if (!summary) return explorationMetrics.buybackSupport(null,card.id,state.buybackStoreMode,state.selectedBuybackStores,now,card.psa10);
  const detailRows=buybackSupportDetails.get(card.id);
  let cache = buybackSupportCache.get(summary);
  if (!cache) { cache = new Map(); buybackSupportCache.set(summary,cache); }
  const key = JSON.stringify([card.id,card.identityKey,card.psa10,state.buybackStoreMode,state.selectedBuybackStores,Boolean(detailRows),Object.entries(state.shopBuybacks?.[card.id]?.shops||{}).map(([id,r])=>[id,r.listingActive,r.observedAt,r.quarantined,r.price,r.priceDate,r.matchConfidence,r.maxQuantity])]);
  const previous = cache.get(key);
  if (previous && now >= previous.at && now < previous.expires) return previous.result;
  const resolved=detailRows?{...summary,support:{...summary.support,cards:{[card.id]:detailRows}}}:summary;
  const result = explorationMetrics.buybackSupport(resolved,card.id,state.buybackStoreMode,state.selectedBuybackStores,now,card.psa10,card.identityKey,currentSource);
  const midnight = Date.parse(new Date(now+9*3600000).toISOString().slice(0,10)) + 86400000 - 9*3600000;
  const periodExpiries=Object.values(result.meanWindows||{}).map(w=>w.lastAt);
  const expiries = [...periodExpiries,...result.rows.flatMap(r=>[r.at,r.marketAt]),...result.coverage.rows.flatMap(r=>r.channels.map(c=>c.listingAt))].map(at=>Date.parse(at)+48*3600000+1).filter(at=>at>now);
  cache.set(key,{at:now,expires:Math.min(midnight,...expiries),result}); return result;
}
function buybackRatioMarkup(value, label='') {
  const tone=explorationMetrics.buybackRatioTone(value);
  return `<b class="buyback-ratio ${tone.className}" data-buyback-ratio="${Number.isFinite(value)?value:''}" title="${escapeHtml(tone.label)}">${label}${Number.isFinite(value)?value.toFixed(3)+'倍':'比較不可'}</b>`;
}
function buybackSupportHtml(card, detailed = false) {
  const value = cardBuybackSupport(card,Date.now(),detailed);
  const rate = n => Number.isFinite(n) ? n.toFixed(3) : '算出不可';
  const pct = n => Number.isFinite(n) ? `${n>=0?'+':''}${n.toFixed(1)}%` : '算出不可';
  const highest = value.highestQuote;
  const meanText = Number.isFinite(value.mean) ? `<span class="buyback-mean">${buybackRatioMarkup(value.mean,'全体平均買取倍率 ')} <span class="buyback-adopted-count ${value.meanCount>1?'count-multiple':'count-reference'}">平均の採用${value.meanCount}／対象${value.coverage.target??'未確認'}店舗${value.meanCount===1?'・1店舗参考':'・複数店舗'}</span></span>` : `<span class="buyback-mean">全体平均買取倍率 — <span class="buyback-adopted-count count-reference">平均の採用0／対象${value.coverage.target??'未確認'}店舗・取得不足</span></span>`;
  const w75=value.meanWindows?.[75];
  const previous75=w75?.previous,aggregateTime=escapeHtml(cardDate(w75?.calculatedAt||w75?.sourceAsOf));
  const mean75Text='<small class="buyback-75-mean">75日平均 '+(Number.isFinite(w75?.mean)?buybackRatioMarkup(w75.mean)+'・'+w75.days+'/75日・'+w75.stores+'店'+(w75.reference?'・参考':'')+(w75.stale?'・古値／日時不足':'')+(detailed?'・最終観測'+escapeHtml(w75.lastDate||'未取得')+'／集計'+aggregateTime:''):w75?.status==='recalculation-pending'?'日次再集計待ち'+(Number.isFinite(previous75?.mean)?'／前回参考 '+previous75.mean.toFixed(3)+'倍・集計'+aggregateTime:''):'履歴不足・参考値なし')+'</small>';

  const historicalSearchText=[7,30].map(d=>{const w=value.meanWindows?.[d];return '<small>'+d+'日平均 '+(Number.isFinite(w?.mean)?buybackRatioMarkup(w.mean)+'・'+w.days+'/'+d+'日・'+w.stores+'店'+(w.reference?'・参考':'')+(w.stale?'・古値／日時不足':''):'比較履歴不足')+'</small>';}).join('');
  const trendWindow = days => {
    const row = value.meanWindows?.[days];
    return row&&!row.stale&&{...row,start:row.firstDate,end:row.lastDate,latest:row.lastAt||row.lastDate};
  };
  const ratioTrend = detailed?windowTrendMarkup('店舗買取の相場比',30,75,trendWindow(30),trendWindow(75))
    +'<small>倍率は国内PSA10相場が下がった場合も上がります。提示額・取引件数・出品は個別に確認してください。</small>':'';
  const c=value.coverage;
  const coverageText=c.target==null?'対象店舗の要約未取得':`比較可能${c.comparable}／対象${c.target}店・相場以上${c.above}／${c.comparable}店`;
  const recent=value.recentReference,ref=recent?.highestQuote;
  const referenceText=!highest&&ref?`<div class="buyback-recent-reference"><small>直近比較成立時の参考・${escapeHtml(recent.date)}</small><span>最高 ${ref.ratio.toFixed(3)}倍・${escapeHtml(ref.name)}／平均 ${recent.mean.toFixed(3)}倍（${recent.count}店）</span><small>当時の提示・相場による参考。現在の価格・受付へ代用しません。</small></div>`:'';
  const pendingText=highest?'':`<span class="reference-warning buyback-current-pending">現在の最高買取倍率 — <small>${escapeHtml(value.reason)}</small></span>`;
  if (!detailed) return `<div class="buyback-support-compact" aria-label="減額前の需要倍率・採算用出口とは別" data-buyback-support="${escapeHtml(card.id)}">${highest ? `<span class="buyback-quote-stat">${buybackRatioMarkup(highest.ratio,'最高買取倍率 ')}<span>${escapeHtml(highest.name)}・${fulfilmentLabel(highest.fulfilment)}</span></span>` : pendingText}${meanText}<small class="buyback-scope">${coverageText}</small>${mean75Text}${referenceText}</div>`;
  const highestText = highest ? `${buybackRatioMarkup(highest.ratio,'最高買取 ')}<span>${escapeHtml(highest.name)}・${fulfilmentLabel(highest.fulfilment)}｜同店・他カードの通常倍率 ${buybackRatioMarkup(highest.standard)}${highest.reference?'<span class="reference-warning">・参考</span>':''}｜通常比 ${pct(highest.premium)}${Number.isFinite(highest.topPct)?`｜同店内上位${highest.topPct.toFixed(1)}%`:''}</span><small>確認 ${escapeHtml(cardDate(highest.at))}｜比較${highest.samples}枚${highest.reference?'・標本不足/参考':''}｜減額前・同日同価格帯。他カード比較で、実買取件数・GOの保証ではありません。</small>` : '<b class="reference-warning">最高買取 比較不足</b><small class="reference-warning">選択中の受付に新鮮な同日・同仕様の提示なし（古値・停止・保留は対象外）</small>';
  const windows = [7,30].map(days=>{
    const w=value.windows[days];
    return `<span>${days}日 日次中央値の平均 ${buybackRatioMarkup(w.mean)}／相場以上 ${w.aboveRate==null?'未取得':w.aboveRate.toFixed(1)+'%'} <small>${w.days}/${days}観測日・${w.stores}店・最終${escapeHtml(w.lastDate || '未取得')}${w.reference?'・蓄積中/参考':''}</small></span>`;
  }).join('');
  const highestPeriods = [7,30].map(days=>{
    const p=highest?.periods?.[days];
    return `<span>${days}日 平均 ${buybackRatioMarkup(p?.[0])}／相場以上 ${p?.[2]>0?(p[3]/p[2]*100).toFixed(1)+'%':'未取得'} <small>${p?.[2]??0}/${days}観測日・最終${escapeHtml(p?.[4] || '未取得')}${p?.[2]!==days?'・蓄積中/参考':''}</small></span>`;
  }).join('');
  const timing = r => `提示日 ${escapeHtml(cardDate(r.priceDate))}／実確認 ${escapeHtml(cardDate(r.at))}／相場確認 ${escapeHtml(cardDate(r.marketAt))}／時差 ${Number.isFinite(r.timeSkewHours) ? r.timeSkewHours.toFixed(1)+'時間' : '未確認'}`;
  const bandLabel = {under30k:'PSA10 3万円未満',from30kTo100k:'PSA10 3万～10万円未満',over100k:'PSA10 10万円以上'};
  const rows = value.rows.map(r=>`<tr><th>${escapeHtml(r.name)}<small>${fulfilmentLabel(r.fulfilment)}</small></th><td class="${r.valid?'':'reference-warning'}">${r.valid?buybackRatioMarkup(r.ratio):r.lastComparable?'直近参考 '+r.lastComparable.ratio.toFixed(3)+'倍（'+escapeHtml(r.lastComparable.date)+'）':'倍率根拠不足'}<small>照合対象：提示 ${cardYen(r.price)}／国内PSA10 ${cardYen(r.marketPrice)}</small><small>${timing(r)}</small>${!r.valid&&r.latestQuote?`<small>最新提示 ${cardYen(r.latestQuote.price)}／受付${r.latestQuote.active===false?"終了":r.latestQuote.active===true?"有効":"未確認"}／提示日 ${escapeHtml(cardDate(r.latestQuote.date))}／実確認 ${escapeHtml(cardDate(r.latestQuote.at))}</small>`:""}</td><td>${buybackRatioMarkup(r.standard)}<small>${r.samples}枚・${r.cohort==='common'?'複数店共通カード群':'同店の同価格帯'}・自身/別IDの同一カード除外・外れ値${r.excluded}枚・${escapeHtml(bandLabel[r.band] || '価格帯未確認')}${r.reference?'・標本不足/参考':''}</small></td><td>${pct(r.premium)}${r.reason ? `<small>${escapeHtml(r.reason)}</small>` : ""}</td><td>${[7,30].map(days=>{const p=r.premiumPeriods?.[days];return `${days}日 ${pct(p?.[0])} / ${p?.[1]??0}日${p?.[3]?'・参考':''}`;}).join('<br>')}</td></tr>`).join('');
  const file=state.buybackObservationSummary?.support?.detailFiles?.[card.id];
  return `<section class="buyback-support-detail" data-buyback-support-detail="${escapeHtml(card.id)}"><strong>買取価格支持（点数・採算へ未反映）</strong><div class="buyback-support-compact">${highest?highestText:pendingText}${meanText}${referenceText}${historicalSearchText}${mean75Text}<small>${coverageText}。掲載確認${c.listed}店（倍率採用とは別）。</small></div><small>${c.rows.filter(r=>!r.comparable).map(r=>r.channels.map(ch=>escapeHtml(ch.name)+'：'+escapeHtml(ch.reason)).join('／')).join('；')}</small><strong>現在の最高提示と同じ受付の履歴</strong><div class="buyback-support-windows">${highestPeriods}</div><small>従来の7・30日平均</small><div class="buyback-support-windows">${windows}</div><small>検索用の7・30・75日平均</small>${state.buybackObservationSummary?.support?.compact && !buybackSupportDetails.has(card.id)?'<small>受付別の継続・比較根拠を読込中</small>':''}<div class="shop-rate-table-wrap"><table><thead><tr><th>店舗・観測日</th><th>相場に対して高いか</th><th>同店・他カードの通常倍率（中央値）</th><th>その店舗として高いか</th><th>上乗せ継続</th></tr></thead><tbody>${rows || '<tr><td colspan="5">同日・仕様・価格確認の根拠不足で算出不可</td></tr>'}</tbody></table></div>${file?`<a href="./${escapeHtml(file)}" target="_blank" rel="noreferrer">同日照合の原票・取得日時（必要時のみ読込）</a>`:''}</section>`;
}
function buybackHighestExclusion(card) {
  if (state.buybackHighestMin == null) return null;
  if (!Number.isFinite(state.buybackHighestMin) || state.buybackHighestMin < 0) return '最高買取倍率・下限入力を確認';
  const quote = cardBuybackSupport(card).highestQuote;
  if (!quote) return '最高買取倍率・未取得／古値／仕様・取得保留：'+cardBuybackSupport(card).reason;
  return quote.ratio < state.buybackHighestMin ? '最高買取倍率・下限未達' : null;
}
function buybackAdditionalExclusion(card){
  if(!['buybackMeanMin','buyback7RatioMin','buyback30RatioMin','buyback75RatioMin'].some(k=>state[k]!=null))return null;
  // Substitute exit: the marketplace net ratio (after the sale fee and extra cost) stands in for the store ratios.
  if(marketplaceFallbackState(card).active){
    const ratio=1-state.saleFeeRate/100-(Number(state.saleExtraCost)||0)/Number(card.psa10);
    return [['buybackMeanMin','全体平均'],['buyback7RatioMin','7日'],['buyback30RatioMin','30日'],['buyback75RatioMin','75日']]
      .filter(([k])=>state[k]!=null&&!(ratio>=state[k])).map(([,label])=>'フリマ代替の手取り倍率・'+label+'下限未達').join('／')||null;
  }
  return explorationMetrics.buybackSearch(cardBuybackSupport(card),state).reasons.join('／')||null;
}
function buybackAdditionalCsv(card){const v=explorationMetrics.buybackSearch(cardBuybackSupport(card),state);return [state.buybackMeanMin??'',state.buyback7RatioMin??'',state.buyback30RatioMin??'',state.buyback75RatioMin??'',state.buybackRatioDaysMin??'',state.buybackRatioReference?1:0,...[7,30].flatMap(d=>[v.periods[d]?.mean??'',v.periods[d]?.days??'',v.periods[d]?.lastAt||'']),v.reasons.join('／')];}
function buybackSupportCsvFields(card) {
  const value = cardBuybackSupport(card), q=value.highestQuote, ref=value.recentReference;
  return [q?.ratio ?? '',q?.name || '',q ? fulfilmentLabel(q.fulfilment) : '',q?.at || '',q?.standard ?? '',q?.samples ?? '',state.buybackHighestMin ?? '',q?.priceDate || '',q?.marketAt || '',q?.timeSkewHours ?? '',value.mean ?? '',value.meanCount || '',value.coverage.target ?? '',value.coverage.comparable,value.coverage.above,value.coverage.listed,value.meanWindows?.[75]?.mean??'',value.meanWindows?.[75]?.days??'',75,value.meanWindows?.[75]?.stores??'',value.meanWindows?.[75]?.lastDate||'',value.meanWindows?.[75]?.reference??'','日次店舗間平均の観測日平均（減額前・同店最高1件）',ref?.highestQuote?.ratio??'',ref?.mean??'',ref?.date||'',ref?.count??'',ref?.highestQuote?.name||'',q?'':value.reason].concat(buybackAdditionalCsv(card),[value.meanWindows?.[75]?.status||'',value.meanWindows?.[75]?.sourceAsOf||'',value.meanWindows?.[75]?.calculatedAt||'',value.meanWindows?.[75]?.previous?.mean??'']);
}
let selectedPeriodLoad=null,selectedPeriodError=null,selectedPeriodAttempted=new WeakMap();
function ensureSelectedBuybackPeriods(cards) {
  const summary=state.buybackObservationSummary;
  const required=[7,30,75].filter(d=>state['buyback'+d+'RatioMin']!=null);
  if(!summary?.support?.compact||!required.length||selectedPeriodLoad)return;
  const signature=JSON.stringify([new Date(Date.now()+9*3600000).toISOString().slice(0,10),state.buybackStoreMode,state.selectedBuybackStores,required]);
  const attempted=selectedPeriodAttempted.get(summary)||new Set();if(attempted.has(signature))return;attempted.add(signature);selectedPeriodAttempted.set(summary,attempted);
  selectedPeriodError=null;
  const files=new Map();for(const c of cards){const file=summary.support.detailFiles?.[c.id];if(file&&!buybackSupportDetails.has(c.id)&&required.some(d=>cardBuybackSupport(c).meanWindows?.[d]?.status==='recalculation-pending'))files.set(file,c.id);}
  if(!files.size)return;
  selectedPeriodLoad=(async()=>{const ids=[...files.values()];for(let i=0;i<ids.length;i+=4)await Promise.all(ids.slice(i,i+4).map(loadBuybackSupportDetail));})()
    .then(()=>{selectedPeriodLoad=null;if(state.buybackObservationSummary===summary)render();})
    .catch(error=>{selectedPeriodLoad=null;selectedPeriodError=error;failSearch(error);console.error(error);});
}
async function loadBuybackSupportDetail(id) {
  const file=state.buybackObservationSummary?.support?.detailFiles?.[id];
  if (!file || !state.buybackObservationSummary?.support?.compact) return;
  if (!buybackSupportDetails.has(id)) {
    if (!buybackSupportDetailRequests.has(file)) buybackSupportDetailRequests.set(file,fetchJsonMaybe('./'+file,{detail:true,affectsCalculation:false}));
    const payload=await buybackSupportDetailRequests.get(file);
    if (!payload?.summaries || payload.asOf!==state.buybackObservationSummary?.support?.asOf) throw new Error('選択店舗の倍率履歴を取得できません：' + file);
    for (const [cardId,rows] of Object.entries(payload?.summaries || {})) buybackSupportDetails.set(cardId,rows);
  }
  const target=document.querySelector(`[data-buyback-support-detail="${CSS.escape(id)}"]`),card=state.cardById[id];
  if (target && card && buybackSupportDetails.has(id)) {
    const calculated=calculatedCardCache?.value?.find(row=>row.id===id) || calc(card);
    const template=document.createElement('template');template.innerHTML=buybackSupportHtml(calculated,true);
    target.replaceWith(template.content.firstElementChild);
  }
}
let buybackMeanObserver=null;
const buybackMeanErrors=new Map();
function observePendingBuybackMeans(){
  if(!buybackMeanObserver&&typeof IntersectionObserver==='function')buybackMeanObserver=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){buybackMeanObserver.unobserve(e.target);const id=e.target.dataset.buybackSupport,raw=state.cardById[id],card=calculatedCardCache?.value?.find(c=>c.id===id)||raw;if(!card||cardBuybackSupport(card).meanWindows?.[75]?.status!=='recalculation-pending')continue;
    void loadBuybackSupportDetail(id).then(()=>{const t=document.querySelector('[data-buyback-support="'+CSS.escape(id)+'"]');if(t){const node=document.createElement('template');node.innerHTML=buybackSupportHtml(card);t.replaceWith(node.content.firstElementChild);}}).catch(error=>{buybackMeanErrors.set(id,error.message);const t=e.target.querySelector('.buyback-75-mean');if(t)t.textContent+='／履歴読込失敗（前回参考を保持）';console.error(error);});}},{rootMargin:'200px'});
  for(const node of document.querySelectorAll('[data-buyback-support]'))if(!node.dataset.meanObserved){node.dataset.meanObserved='true';buybackMeanObserver?.observe(node);}
}
function selectedLimitDisplay(card, base, trial) {
  if (state.purchaseMode !== 'current-market' && !(['current-cap','current-target'].includes(state.profitSearchBasis) && state.purchaseMode !== 'now')) return base;
  const value=state.profitSearchBasis === 'current-target' && state.purchaseMode !== 'now' ? currentGuideBreakEven(card) : trial || searchProfitView(card);
  return {...base,currentCap:value.cap,currentCapState:value.capState || 'unavailable',currentCapLabel:value.capLabel || 'データ不足で算出不可',currentCapNote:value.capNote,
    exitLabel:value.exitLabel || '未取得',warnings:[...new Set([...base.warnings.filter(w=>!w.includes('フリマ基準')), ...value.reasons])],
    gap:Number.isFinite(value.cap) && Number.isFinite(base.stableCap) ? value.cap-base.stableCap : null,
    hitRate:Number.isFinite(value.assumedRate) ? value.assumedRate*100 : null};
}
function postingCoverageHtml(card) {
  const c = postingCoverage(card), num = (n,unit='') => Number.isFinite(n) ? `${n.toFixed(1)}${unit}` : '未取得';
  return `<details class="posting-coverage"><summary>PSA10買取掲載：確認${c.confirmedShops}/${c.totalShops}店舗・掲載 ${num(c.listedShops,'店舗')}／30日掲載率 ${num(c.rate30,'%')}</summary><p>現在掲載率 ${num(c.currentRate,'%')}（正常確認できた対象店舗のみ）。30日平均掲載 ${num(c.averageShops30,'店舗')}／正常観測 ${c.observedDays}/30日・取得カバー率 ${num(c.retrievalCoverage,'%')}。掲載店舗日 ${c.postedShopDays}／正常確認店舗日 ${c.observedShopDays}</p></details>`;
}

function medianPurchaseComparison(card) {
  if(!(Number.isFinite(state.medianBuyPct)&&state.medianBuyPct>0))return null;
  return cardEfficiency(card,Date.now(),state.purchaseMode,state.efficiencyScenario,'median-percent');
}
function medianPurchaseComparisonHtml(card) {
  const r=medianPurchaseComparison(card);if(!r)return '';
  return '<div class="median-buy-comparison"><strong>追加試算：中央値の'+state.medianBuyPct+'%で購入</strong><span>仮定買値 '+(Number.isFinite(r.purchasePrice)?'¥'+fmt.format(r.purchasePrice):'算出不可')+'／期待利益 '+signedExpectedMoney(r.profit).text+'／利益率 '+(Number.isFinite(r.roi)?r.roi.toFixed(2)+'%':'算出不可')+'／年換算 '+(Number.isFinite(r.annual)?r.annual.toFixed(2)+'%':'算出不可')+'</span><small>'+escapeHtml(r.exitLabel+'・'+r.scenario)+'。実店舗でこの価格を買える保証なし・検索／GOには不使用。'+escapeHtml(r.reason||'')+'</small></div>';
}
function comparisonYen(value) {return Number.isFinite(value)?'¥'+fmt.format(value):'算出不可';}
function saleReferenceYen(value) {return Number.isFinite(value)?'¥'+fmt.format(Math.round(value)):'算出不可';}
function storeOffersCoverage(card) {
  return decisionModel.stockConfirmationCoverage(card.storePriceAudit||[]);
}
function storeOffersShell(card) {
  return '<details class="store-offer-audit" data-store-offer-details="'+escapeHtml(card.id)+'"><summary>他店の価格・在庫・不採用理由</summary><div>開くと店舗別に比較</div></details>';
}
function storeOffersMarkup(card, headlineOffer = null) {
  const c=storeOffersCoverage(card);
  return '<strong>新鮮な価格・在庫確認 '+c.checked+'／紐付け'+c.linked+'店'+(c.checked<c.linked?'・全店の確認は未完了':'')+'</strong><div class="price-audit-rows">'+c.rows.map(entry=>{
    const direct=explorationMetrics.purchaseProductUrl(entry),chosen=entry.purchaseEligible&&card.currentStoreOffer?.source===entry.source;
    const sourceId=({'カードラッシュ':'cardrush','晴れる屋2':'hareruya2','遊々亭':'yuyutei','トレカキャンプ':'torecacamp'})[entry.source?.replace(/状態A$/,'')],issue=entry.sourceBlocked||state.updateStatus?.sources?.[sourceId]?.lastError;
    const knownNow=entry.fresh&&entry.inventoryKnown&&typeof entry.available==='boolean';
    const inventory=knownNow?(entry.available===true?'在庫あり':'在庫なし'):'現在の在庫未確認'+(entry.inventoryKnown&&typeof entry.available==='boolean'?'（保存時：'+(entry.available?'在庫あり':'在庫なし')+'）':'');
    return '<div class="'+(entry.purchaseEligible?'included':'excluded')+'"><span>'+escapeHtml(entry.source)+(entry.url?'':'・未紐付け')+'</span><strong>'+(isHeadlineOffer(entry, headlineOffer)?'上の最安':comparisonYen(Number.isFinite(entry.value)&&entry.value>0?entry.value:null))+'</strong><small>'+(direct?'<a href="'+escapeHtml(direct)+'" target="_blank" rel="noopener noreferrer">'+(entry.purchaseEligible?'確認済みの商品':entry.fresh&&entry.inventoryKnown&&entry.available===false?'在庫なしの商品（購入不可）':'履歴の商品・現在の購入可否は未確認')+'</a>':entry.url?'直商品URL未確認':'商品URL未取得')+'／'+escapeHtml(inventory)+(Number.isFinite(entry.stock)?' '+fmt.format(entry.stock)+'枚':'')+(entry.fresh?'':'（古値・日時未確認を含む）')+'<br>状態 '+escapeHtml(entry.condition||'未確認')+'／価格確認 '+escapeHtml(cardDate(entry.updatedAt))+'／在庫確認 '+escapeHtml(cardDate(entry.inventoryAt))+'<br>'+(chosen?'表示中の最安店':entry.purchaseEligible?'採用可能・現在の最安より高い':'不採用：'+escapeHtml(entry.purchaseReason))+(issue?'<br>取得経路：'+escapeHtml(issue)+'（この商品の在庫なしとは別）':'')+'</small></div>';
  }).join('')+'</div>';
}

function syncMainBuyMode() {
  const selected=document.getElementById('calculationBuyModeInput')?.value;
  state.legacyBuyComparisonMode=['store','legacy'].includes(selected)?selected:'median';
  state.calculationBuyMode='median';
}
function legacyBuyComparison(card) {
  if(!['store','legacy'].includes(state.legacyBuyComparisonMode))return null;
  const mode=state.legacyBuyComparisonMode,mainMode=state.calculationBuyMode;
  // Synchronous display-only scope, no awaits or filter/GO mutation. Existing
  // calculators keep their complete old semantics; keyed caches include the mode.
  try {state.calculationBuyMode=mode;return {mode,profit:computeSearchProfitView(card),efficiency:cardEfficiency(card)};}
  finally {state.calculationBuyMode=mainMode;}
}
function legacyBuyComparisonMarkup(card) {
  const old=legacyBuyComparison(card);if(!old)return '';
  const v=old.profit,e=old.efficiency;
  return '<small>主計算・検索・並び順は中央値。以下だけが旧買値比較です。</small><p>旧期待利益 '+comparisonYen(v.economics?.expectedProfit)+'／利益率 '+(Number.isFinite(v.economics?.expectedRoi)?v.economics.expectedRoi.toFixed(2)+'%':'算出不可')+'<br>買値 '+comparisonYen(v.purchasePrice)+'／'+escapeHtml(v.label)+'／'+escapeHtml(v.exitLabel||'出口不足')+'</p><p>旧資金効率 '+(Number.isFinite(e.annual)?e.annual.toFixed(2)+'%':'算出不可')+'／期待利益 '+comparisonYen(e.profit)+'<br>買値 '+comparisonYen(e.purchasePrice)+'／'+escapeHtml(e.basis)+' × '+escapeHtml(e.scenario)+'／'+escapeHtml(e.exitLabel||'出口不足')+'</p>';
}
function legacyBuyComparisonShell(card) {
  return ['store','legacy'].includes(state.legacyBuyComparisonMode)?'<details data-legacy-buy-comparison="'+escapeHtml(card.id)+'"><summary>旧URL・保存買値の比較（主計算とは別）</summary><div>開くと旧方式だけを比較</div></details>':'';
}

function calculationBasisCsvFields(card,view=searchProfitView(card)) {
  const a=card.buyLimits?.clean?.assumptions,comparison=medianPurchaseComparison(card);
  return [view.purchasePrice??'',calculationBuyBasis(view),Number.isFinite(a?.hitRate)?a.hitRate*100:'',a?.hitRateSource||'未取得',guideConfig().hitRate*100,guideConfig().label,state.calculationBuyMode,view.purchaseSource||'',view.purchaseAt||'',state.medianBuyPct??'',comparison?.purchasePrice??'',comparison?.profit??'',comparison?.roi??'',comparison?.annual??'',comparison?.scenario||'',comparison?.exitLabel||'',state.legacyBuyComparisonMode||'median'];
}
function recentPsa9CsvFields(id) {
  return [30,7].flatMap(d=>{const r=recentPsa9Data?.cards?.[id]?.[d];return [r?.mean??'',r?.observedSales??'',r?.latestSaleAt||'',r?r.start+'〜'+r.end:'',r?.sourceUrls?.join('／')||'',r?(r.reference?'保存成約の参考平均・期間全件未確認':'期間全件成約平均'):'直近成約平均未取得'];});
}
function calculationBuyBasis(view) {
  const kind=view.referenceBuyKind||view.purchaseKind||view.basis;
  return ({store:"状態A価格",median:"中央値・参考価格",guide:"仕入れ目安・仮定","current-target":"仕入れ目安・仮定","current-cap":"損益分岐上限・仮定",manual:"手入力価格・仮定",current:"素体相場・参考価格",limit:"安定重視上限・仮定"})[kind] || view.purchaseSource || "採用元未取得";
}

const overseasSearchRequests = new Map();
let overseasSearchObserver;

function overseasSearchLinks(name, set, number) {
  if (set === undefined) return [['PokeDATA（素体・PSA10・PSA9）', 'https://www.pokedata.io/card/' + name]];
  // eBay needs every word in the listing title, so the set name is used only when the number alone cannot identify the card.
  const title = name.replace(/\s*:\s*/g, ' ').replace(/\bMaster Ball Mirror\b/i, 'Master Ball').replace(/\bMonster Ball Mirror\b/i, 'Poke Ball')
    .replace(/\bMirror\b/i, 'Reverse').replace(/\bOld Back\b/i, '');
  const terms = ['Pokemon Japanese', title, /\d+\/\d+|-P\b/i.test(number) ? '' : set, number].join(' ').replace(/\s+/g, ' ');
  const sold = grade => 'https://www.ebay.com/sch/i.html?' + new URLSearchParams({
    _nkw: terms + ' ' + grade, _sacat: '183454', LH_Sold: '1', LH_Complete: '1'
  });
  return [
    ['eBay 落札済み・PSA 10', sold('PSA 10')],
    ['PSA 9', sold('PSA 9')],
    ['素体', sold('-psa -bgs -cgc -sgc -graded -slab')]
  ];
}

async function loadOverseasSearchLinks(row) {
  const target = row.querySelector('[data-overseas-search-links=""]');
  const card = state.cardById[row.dataset.cardId];
  if (!target || !card) return;
  target.dataset.overseasSearchLinks = 'loading';
  const shard = overseasGlanceShard(card.id);
  try {
    if (!overseasSearchRequests.has(shard)) {
      const request = fetch('./assets/overseas-search/' + shard + '.json?v=20261223').then(async response => {
        if (!response.ok) throw Error('Search names unavailable');
        const data = await response.json();
        if (data?.version !== 1 || !data.cards) throw Error('Search names format unavailable');
        return data.cards;
      }).catch(error => {
        overseasSearchRequests.delete(shard);
        throw error;
      });
      overseasSearchRequests.set(shard, request);
    }
    const names = await overseasSearchRequests.get(shard);
    if (!target.isConnected) return;
    target.dataset.overseasSearchLinks = 'loaded';
    const name = Object.hasOwn(names, card.id) && names[card.id];
    if (!Array.isArray(name) || name[0] !== card.identityKey || ![2, 4].includes(name.length)
      || name.length === 2 && !/^[^\/\s]+\/[^\/\s]+$/.test(name[1])
      || name.slice(1).some(value => typeof value !== 'string' || !value.trim())) {
      target.textContent = '海外リンクなし（英語名未登録）';
      return;
    }
    target.innerHTML = overseasSearchLinks(...name.slice(1)).map(([label, url]) =>
      '<a class="market-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' +
      escapeHtml(label) + '</a>').join('');
  } catch {
    target.dataset.overseasSearchLinks = '';
    target.textContent = '海外リンクの読み込みに失敗しました';
  }
}

function observeOverseasSearchLinks() {
  if (typeof IntersectionObserver !== 'function') return;
  overseasSearchObserver ??= new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) if (isIntersecting && target.isConnected) {
      overseasSearchObserver.unobserve(target);
      void loadOverseasSearchLinks(target);
    }
  }, {rootMargin: '200px'});
  overseasSearchObserver.disconnect();
  for (const row of els.grid.children) {
    if (row.querySelector('[data-overseas-search-links=""]')) overseasSearchObserver.observe(row);
  }
}

const psa10PeriodDetails = new Map();
const rawReferenceRequests=new Map();
const openRawReferenceDetails=new Set();
let rawReferenceRevision=null;
async function renderRawConditionReference(panel) {
  const id=panel.dataset.rawReference,revision=uiDataManifest?.revision || 'legacy',key=revision+':'+overseasGlanceShard(id);
  if(rawReferenceRevision!==revision){rawReferenceRequests.clear();rawReferenceRevision=revision;}
  try {
    if(!rawReferenceRequests.has(key))rawReferenceRequests.set(key,fetchJsonMaybe(`./data/raw-condition-reference/${overseasGlanceShard(id)}.json`,{detail:true,affectsCalculation:false}).then(data=>{if(data?.version!==1||!data.cards)throw Error('Unavailable');return data;}));
    const data=await rawReferenceRequests.get(key);if(revision!==(uiDataManifest?.revision||'legacy')||!panel.isConnected)return;
    const r=data.cards[id],target=panel.querySelector('div');if(!r){target.textContent='同一仕様の採用根拠は未取得。0件とは扱いません。';return;}
    const money=n=>Number.isFinite(n)?'¥'+fmt.format(n):'未取得';
    const stale=r.evidence.some(e=>e.adopted&&Date.now()-Date.parse(e.observedAt)>48*3600000);
    target.innerHTML=`<p>個別実成約平均 ${money(r.sales.mean)}／${r.sales.count??'未取得'}件（${r.sales.count==null?'内訳未取得':`美品${r.sales.breakdown.mint}・単品未開封${r.sales.breakdown['sealed-single']}`}）。取引IDで重複除外した確認分。</p><p>件数加重した集計成約平均 ${money(r.aggregate.mean)}／${r.aggregate.count??'未取得'}件。期間・母数・重複範囲を証明できる集計だけ採用。</p><p>店舗提示の参考平均 ${money(r.stores.mean)}／独立${r.stores.independent}店${stale?'・期限超過、保存時の参考値':''}（美品${r.stores.mint}商品・単品未開封${r.stores.sealed}商品）。成約平均・成約件数とは別、既存中央値/仕入れ計算は変更しません。</p><small>成約の集計範囲 ${escapeHtml(r.period.start)}〜${escapeHtml(r.period.end)}。<br>${escapeHtml(r.stores.method)}<br>${r.evidence.map(e=>`${escapeHtml(e.source)}／${e.condition==='sealed-single'?'単品未開封':'美品'} ${money(e.price)}／在庫${e.stock??'未取得'}／${escapeHtml(cardDate(e.observedAt))}／${escapeHtml(e.reason)}`).join('<br>')}<br>未開封はPSA10確約ではありません。実成約と店舗提示・在庫は混在させません。</small>`;
  }catch{rawReferenceRequests.delete(key);panel.querySelector('div').textContent='参考要約の読込失敗。履歴不足/成約0件とは別です。';}
}
const psa10PeriodLoading = new Map();
function psa10PeriodShard(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 16; }
function renderObservationFilterStatus() {
  const target = document.getElementById('observationFilterStatus');
  if (!target) return;
  const coverage = state.psa10PeriodSummary?.coverage?.byPeriod;
  const errors = [7,30,75,200].filter(days=>state['observation'+days+'Min'] != null && state['observation'+days+'Max'] != null && state['observation'+days+'Min'] > state['observation'+days+'Max']);
  target.classList.toggle('reference-warning',errors.length > 0);
  target.textContent = (errors.length ? errors.map(days=>days+'日：下限が上限を超えています。入力を確認してください（自動補正しません）。').join(' ') : '')
    + ' 全掲載カードの平均保有／観測充足：'+[7,30,75,200].map(days=>`${days}日 ${coverage?.[days]?.meanCards ?? '未集計'}／${coverage?.[days]?.observationSufficientCards ?? '未集計'}枚`).join('・')
    + '。完全200日観測 '+(coverage?.[200]?.completeCalendarCards ?? '未集計')+'枚。'+(coverage?.[200]?.observationSufficientCards === 0 ? '参考値を含めない200日条件は現状0枚です。' : '')+'対象数は他条件を適用する前です。';
}
const priceDynamicsCards=new Map(),priceDynamicsData=new Map(),priceDynamicsRequests=new Map();
let priceDynamicsObserver=null;
function dynamicsShard(id){let h=0;for(const c of String(id))h=(h*31+c.charCodeAt(0))>>>0;return h%16;}
function priceDynamicsMarkup(input){
  const card={...input,id:String(input.id).replace(/^scale-/,'')};
  const n=dynamicsShard(card.id),summary=state.psa10PeriodSummary?.displayDynamicsSharded?priceDynamicsData.get(n):state.psa10PeriodSummary;
  if(!summary)return '<small>価格変動・価格差：表示範囲を読込待ち（材料不足とは別）</small>';
  if(summary.error)return '<small>価格変動・価格差：読込失敗。採算・検索計算とは別です。</small>';
  const planDays = psaPlanLockDays(selectedPsaPlan());
  const planWindow = planDays == null ? null : [75, 200].find(days => days >= planDays);
  const segment=days=>{
    const v=explorationMetrics.variation(summary,card,Date.now(),days),near=planWindow===days;
    const displayLabel=v.referenceEligible?v.referenceLabel:v.label;
    const measurement=Number.isFinite(v.cv)&&Number.isFinite(v.drawdown)?(v.assessmentEligible?'':v.measurementState==='historical'?'古い実測の参考値・':'部分期間の参考値・')+'変動係数 '+v.cv.toFixed(1)+'%／最大下落 '+v.drawdown.toFixed(2)+'%':'数値の根拠不足・'+escapeHtml(v.reason);
    return '<div class="price-variation '+explorationMetrics.variationTone(displayLabel)+(near?' variation-plan-period':'')+'"><strong>価格変動・'+days+'暦日 '+escapeHtml(v.referenceEligible?'観測'+v.count+'日では'+displayLabel+'（参考）':!v.assessmentEligible&&Number.isFinite(v.cv)?'期間評価は保留':v.label)+'</strong>'+(near?'<b class="variation-plan-badge">プランに近い期間</b>':'')+'<small>確認済み'+(v.count??0)+'／'+days+'日'+((v.count??0)<days?'・'+days+'日分は不足':'')+'／実観測'+cardDays(v.span)+'間</small><small>'+measurement+'</small>'+(v.min>0?'<small>確認済み価格範囲 ¥'+fmt.format(v.min)+'〜¥'+fmt.format(v.max)+'</small>':'')+'<details><summary>'+days+'日変動の根拠・不足</summary><small>集計基準日 '+escapeHtml(summary.asOf||'未取得')+'／採用開始 '+escapeHtml(v.first||'未取得')+'／最終 '+escapeHtml(v.latest||'未取得')+'／最大連続欠測 '+(v.gap??'未取得')+'日。'+escapeHtml(v.reason)+'。重複期間は独立した根拠に数えません。小さい評価も購入安全の保証ではありません。'+(near?'表示期間は暦日。設定の返却目安'+state.lockDays+'暦日とは別の比較枠で、公式予定納期の営業日を置換しません。':'')+'</small></details></div>';
  };
  const variationLabel=[75,200].map(segment).join('');

  const gap=explorationMetrics.priceGap(summary,card),pct=v=>Number.isFinite(v)?(v>0?'+':'')+v.toFixed(1)+'%':'比較不可';
  const gapLabel='<div class="price-gap"><strong>PSA10／素体差 '+pct(gap.current)+'</strong><small>75日観測平均'+(gap.reference&&Number.isFinite(gap.mean75)?'（参考・'+gap.count75+'/75観測日）':'')+' '+pct(gap.mean75)+'／'+escapeHtml(gap.direction+(gap.reference&&gap.change!=null?'（参考）':''))+'</small><details><summary>価格差の根拠</summary><small>'+escapeHtml(gap.source||'みんトレ美品参考相場・国内PSA10集計')+'。PSA10÷素体−1。買値最安選択・仕入れ目安・店舗中央値は不使用。</small><small>75日 '+(gap.count75??'未取得')+'/75観測日・実観測'+cardDays(gap.span)+'間／最終'+escapeHtml(gap.last||'未取得')+'。7日 '+(gap.count7??'未取得')+'/7日・平均'+pct(gap.mean7)+'。'+escapeHtml(gap.reason)+'</small><small>平均は同日の両価格から求めた日次率の平均（平均価格同士の比ではない）。素体 '+(Number.isFinite(gap.raw)?'¥'+fmt.format(gap.raw):'未取得')+'／PSA10 '+(Number.isFinite(gap.psa10)?'¥'+fmt.format(gap.psa10):'未取得')+'。素体確認 '+escapeHtml(cardDate(gap.rawAt))+'／PSA10確認 '+escapeHtml(cardDate(gap.marketAt))+'。差 '+(Number.isFinite(gap.change)?gap.change.toFixed(1)+'％ポイント':'判定保留')+'。履歴不足は参考。検索・採算・GOには未反映。</small></details></div>';

  return variationLabel+gapLabel;
}
function priceDynamicsShell(card) {
  priceDynamicsCards.set(card.id, card);
  return `<div data-price-dynamics="${escapeHtml(card.id)}">${priceDynamicsMarkup(card)}</div>`;
}

function observePriceDynamics(){
  const load=async n=>{
    if(!priceDynamicsRequests.has(n))priceDynamicsRequests.set(n,fetchJsonMaybe('./data/price-dynamics/'+n+'.json',{detail:true,affectsCalculation:false}).then(data=>{
      if(data?.version!==1||data.asOf!==state.psa10PeriodSummary?.asOf)throw Error('価格変動の版不一致');priceDynamicsData.set(n,data);
    }).catch(()=>priceDynamicsData.set(n,{error:true})));
    await priceDynamicsRequests.get(n);
    for(const node of document.querySelectorAll('[data-price-dynamics]')){
      const id=node.dataset.priceDynamics,card=priceDynamicsCards.get(id);
      if(card&&dynamicsShard(id.replace(/^scale-/,''))===n&&!node.dataset.dynamicsLoaded){node.innerHTML=priceDynamicsMarkup(card);node.dataset.dynamicsLoaded='true';}
    }
  };
  if(!priceDynamicsObserver&&typeof IntersectionObserver==='function')priceDynamicsObserver=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){priceDynamicsObserver.unobserve(e.target);void load(dynamicsShard(e.target.dataset.priceDynamics.replace(/^scale-/,'')));}},{rootMargin:'200px'});
  for(const node of document.querySelectorAll('[data-price-dynamics]'))if(!node.dataset.dynamicsObserved){node.dataset.dynamicsObserved='true';if(priceDynamicsObserver)priceDynamicsObserver.observe(node);else void load(dynamicsShard(node.dataset.priceDynamics));}
}
function tradeDemandReferenceHtml(card) {
  const rows=[7,30].map(days=>{const trade=explorationMetrics.tradeDemand(state.psa10PeriodSummary,card.id,days),p=trade.pop;
    return `<span>${days}日：国内取引 は相場の表を参照 / 世界POP ${p?`${p.delta>=0?'+':''}${fmt.format(p.delta)}枚（実測${cardDays(p.span)}）`:'日時根拠付き履歴不足'}<small>${p?escapeHtml(p.status):'旧日付記録や新紐付けを供給増へ代用しない'}${p?.ratio!=null?'・国内件数/世界POP純増 '+p.ratio.toFixed(2)+'倍':''}</small></span>`;}).join('');
  const support=cardBuybackSupport(card);
  return `<details class="trade-pop-reference"><summary>POP警戒と取引・買取の支持を別確認（参考）</summary><div>${rows}</div><p>選択店舗の相場以上提示 ${support.above}/${support.count}店。取引は売りやすさ、POPは鑑定枚数増の警戒材料。国内取引と全世界POPは範囲が異なり、再売買も含み得ます。比率が1倍超でも新規供給吸収・安全・上昇・購入GOとは判定しません。</p></details>`;
}
function psa10Trade30Display(card, source, summary, identity, now = Date.now()) {
  const saved = Number(card.p10tv30);
  const unavailable = reason => ({ count: null, saved, reason });
  if (card.identityReviewRequired) return unavailable('カード仕様の照合保留');
  const observedAt = Date.parse(source?.observedAt);
  const field = Array.isArray(source?.fields) ? source.fields.indexOf('p10tv30') : -1;
  if (source?.version !== 1 || !source.payloadHash || !source.sourceUrl || !identity
    || !Number.isFinite(observedAt) || observedAt > now || field < 0) return unavailable('一括原票を確認できませんでした');

  const row = source.cards?.[card.id];
  const absent = source.coverage?.kind === 'complete-card-list' && source.coverage.unobserved?.[card.id];
  if ((row && row[0] !== identity) || (absent && absent[0] !== identity)) return unavailable('カード仕様の照合保留');
  const validCount = count => Number.isInteger(count) && count >= 0;
  const present = row && (row[source.fields.length + 1] & (1 << field));
  const count = present ? row[field + 1] : null;
  if (validCount(count)) {
    return { count, saved, at: source.observedAt, past: now - observedAt > 48 * 3600000 };
  }

  const reason = row ? (present ? '原票の30日件数が無効' : '原票に30日項目なし')
    : absent?.[1] === String(card.sourceId || card.id) ? '一括原票にカードなし' : '一括原票でカード未確認';
  // The published summary retains observations matched to the card identity at build time.
  const history = explorationMetrics.tradeDemand(summary, card.id, 30, now);
  if (validCount(history.count) && history.source === source.sourceUrl && Date.parse(history.at) < observedAt) {
    return { count: history.count, saved, at: history.at, past: true, reason };
  }
  return unavailable(reason);
}

function psa10Trade30Markup(card, trade, kind) {
  if (kind === 'listing') {
    return trade.count === 0 && !trade.past && Number(card.snkPsa10Count) === 1 && Number(card.snkPsa10Min) > 0
      ? '出品最安の参考値・30日取引0件' : '';
  }
  const count = trade.count == null ? '未取得' : `${fmt.format(trade.count)}件`;
  const time = trade.at ? cardDate(trade.at) : '';
  const audit = kind === 'audit' ? card.psa10Audit : null;
  const included = audit?.measured ? `${fmt.format(audit.includedCount)}件` : count;
  const note = [trade.at && (trade.past ? `過去の集計（${time}）` : `みんトレ集計・確認 ${time}`),
    trade.reason, trade.saved > 0 && trade.saved !== trade.count && `保存値 ${fmt.format(trade.saved)}件（確認根拠未取得）`,
    kind === 'audit' && (audit?.measured ? `外れ値・期限除外 ${fmt.format(audit.excludedCount)}件` : '個別成約明細未取得')].filter(Boolean).join('／');
  return `<strong>${count}${kind === 'audit' ? ` / ${included}` : ''}</strong>${note ? `<small>${escapeHtml(note)}</small>` : ''}`;
}

async function loadPsa10Trade30Display(details) {
  const card = state.cardById[details.dataset.cardDetail];
  if (!card) return;
  const source = await fetchJsonMaybe('./data/domestic-trade-source-audit.json', { affectsCalculation: false });
  let identity;
  if (source) {
    const key = new TextEncoder().encode(String(card.identityKey || card.id));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
    identity = [...hash.slice(0, 6)].map(value => value.toString(16).padStart(2, '0')).join('');
  }
  const trade = psa10Trade30Display(card, source, state.psa10PeriodSummary, identity);
  for (const field of details.querySelectorAll('[data-psa10-trade30]')) {
    field.innerHTML = psa10Trade30Markup(card, trade, field.dataset.psa10Trade30);
  }
}

function psa10PeriodPanel(card, profitView, now = Date.now()) {
  const summary = state.psa10PeriodSummary;
  const detail = psa10PeriodDetails.get(card.id);
  const rows = [7, 30, 75, 200].map(days => {
    const o = explorationMetrics.observation(summary, card.id, card.psa10, days, now);
    const trade = explorationMetrics.tradeDemand(summary, card.id, days, now);
    const snapshot = detail?.snapshots?.[days];
    const drawdown = snapshot?.drawdown;
    const mean = Number.isFinite(o.mean) ? o.mean : snapshot?.mean;
    const tradeCount = days === 30 && card.p10tv30 != null && card.p10tv30 !== "" && trade.count === card.psaTx30d
      ? "上の30日取引数" : trade.count == null ? "—" : `${fmt.format(trade.count)}件`;
    const sale = explorationMetrics.meanSale(mean, profitView.purchasePrice, state.fee, state.saleFeeRate, state.saleExtraCost);
    const actual = detail?.actualTrades?.[days];
    const rolling = detail?.tradeDemand?.rolling?.[days]?.[30];
    return `<tr><th scope="row">${days}日</th><td>${cardYen(mean)}<small>現相場比 ${cardPercent(o.delta)}／平均売却時利益率 ${cardPercent(sale.roi)}</small>
      ${snapshot ? `<small>中央値 ${cardYen(snapshot.median)}／高値 ${cardYen(snapshot.max)}／安値 ${cardYen(snapshot.min)}</small>` : ""}</td>
      <td>${cardPercent(o.drawdown ?? drawdown?.percent)}${(o.drawdown != null || drawdown) && (o.drawdownReference || (snapshot && (snapshot.observedDays < days || snapshot.legacyUnverifiedDays))) ? "・参考" : ""}${drawdown?.peakDate ? `<small>${escapeHtml(drawdown.peakDate)} ${cardYen(drawdown.peakPrice)} → ${escapeHtml(drawdown.troughDate)} ${cardYen(drawdown.troughPrice)}</small>` : ""}</td>
      <td><b class="observation-adopted">採用${o.count ?? snapshot?.observedDays ?? 0}/${days}日</b><small>最終 ${escapeHtml(cardDate(o.latest || snapshot?.latestDate))}${o.reference ? "・参考・観測不足" : ""}${o.stale ? "・古い観測" : ""}</small>
      ${snapshot ? `<small>${escapeHtml(snapshot.start)}〜${escapeHtml(snapshot.end)}／採用開始 ${escapeHtml(snapshot.firstDate || "—")}／必要${snapshot.requiredObservedDays ?? days}日／欠測${snapshot.missingDays ?? days - snapshot.observedDays}日／期間外${snapshot.outsideRecords ?? "—"}点${snapshot.legacyUnverifiedDays ? `／旧記録${snapshot.legacyUnverifiedDays}日` : ""}／${escapeHtml(snapshot.status || "参考")}</small>` : ""}</td>
      <td>${tradeCount}<small>${Number.isFinite(trade.daily) ? `${trade.daily.toFixed(1)}件/日／` : ""}${days <= 30 ? "みんトレ集計" : "個別成約"} ${escapeHtml(cardDate(trade.at))}${trade.stale ? "・古値" : ""}</small>
      ${actual ? `<small>個別成約 ${actual.count}件／平均 ${cardYen(actual.mean)}／中央値 ${cardYen(actual.median)}${actual.sufficient ? "" : "・件数不足"}</small>` : ""}
      ${rolling ? `<small>30日件数平均 ${Number.isFinite(rolling.mean) ? rolling.mean.toFixed(1) + "件" : "—"}／採用${rolling.observedDays ?? 0}/${days}日／最終 ${escapeHtml(cardDate(rolling.latest))}</small>` : ""}</td></tr>`;
  }).join("");
  const counts = detail?.tradeDemand?.aggregate;
  return `<div class="table-scroll"><table class="card-period-table"><thead><tr><th>期間</th><th>PSA10観測平均</th><th>最大下落</th><th>観測日数</th><th>国内取引</th></tr></thead><tbody>${rows}</tbody></table></div>
    <small>集計日 ${escapeHtml(cardDate(summary?.asOf))}${counts?.source ? `／<a href="${escapeHtml(counts.source)}" target="_blank" rel="noreferrer">取引件数の出典</a>` : ""}${counts?.periodBoundary ? `／${escapeHtml(counts.periodBoundary)}` : ""}</small>`;
}

async function loadPsa10PeriodDetail(id) {
  if (!psa10PeriodDetails.has(id)) {
    const shard = psa10PeriodShard(id);
    if (!psa10PeriodLoading.has(shard)) psa10PeriodLoading.set(shard, fetchJsonMaybe(`./data/psa10-periods/${shard}.json`));
    const data = await psa10PeriodLoading.get(shard);
    if (data?.asOf !== state.psa10PeriodSummary?.asOf) return;
    for (const [cardId, row] of Object.entries(data?.cards || {})) psa10PeriodDetails.set(cardId, row);
  }
  const target = document.querySelector(`[data-psa10-period-detail="${CSS.escape(String(id))}"]`);
  const card = state.cardById[id];
  if (target && card) target.innerHTML = psa10PeriodPanel(card, searchProfitView(card)) + pairedPriceTrendMarkup(psa10PeriodDetails.get(id)?.trend, id);
  const spark = document.querySelector(`[data-look-spark="${CSS.escape(String(id))}"]`);
  if (spark) spark.innerHTML = lookSparkline(state.cardById[id]);
}
function buybackSevenDayLabel(count, unit) {
  return count === null ? '未観測' : `${fmt.format(count || 0)}${unit}`;
}

function buybackContinuityHtml(card, shownShops = new Set()) {
  const rows = Object.entries(card.buyback?.shops || {}).filter(([id]) => !shownShops.has(id)).map(([id, row]) => {
    const observed = Number(row.observed30 || 0), listed = Number(row.c30 || 0);
    return `<span>${escapeHtml(state.buybackShops[id]?.name || id)}：7日 ${buybackSevenDayLabel(row.c7, '掲載日')}／30日 ${listed}/${observed || '未取得'}観測日${observed ? `（継続率 ${(listed / observed * 100).toFixed(1)}%）` : ''}</span>`;
  });
  if (!rows.length) return "";
  return `<div class="buyback-continuity"><strong>買取価格未確認の店舗・掲載継続</strong>${rows.join('')}</div>`;
}

function presetQualifications(card) {
  return renderValue(card, 'preset', () => computePresetQualifications(card));
}
function computePresetQualifications(card) {
  const catalogReady = state.catalogCompletion?.cards?.[card.id]?.s === "分析可能";
  const finalLimit = Number(card.buyLimits?.clean?.finalMaxPrice || 0);
  const ultraLimit = Number(card.buyLimits?.clean?.ultraLowRiskMaxPrice || 0);
  const stressEconomics = card.buyLimits?.clean?.supplyStressAtFinal;
  const stressSafe = Number.isFinite(stressEconomics?.expectedProfit) && stressEconomics.expectedProfit >= 0;
  // A horizon hold is not a manual identity review, but can never be buy-now.
  const explorationVerdict = (card.forecastPeriodMismatch || referenceSearchEnabled() && !card.currentStoreOffer) && !card.dataQuality?.manualReview
    ? card.decisionScenarios?.market?.decision?.verdict : card.purchaseDecision?.verdict;
  const eligibleVerdict = !["見送り", "要確認", "資金不足"].includes(String(explorationVerdict || ""));
  const gapToLimit = finalLimit > 0 ? Math.max(0, Number(card.price || 0) - finalLimit) / finalLimit * 100 : Infinity;
  const domesticExit = Number(card.psaTx30d || 0) > 0 || Number(card.buybackShops || 0) > 0;
  const combinedEligible = catalogReady
    && domesticExit
    && finalLimit > 0
    && stressSafe
    && eligibleVerdict
    && card.priceAggregation?.confidence !== "低"
    && !decisionModel.hasBlockingDataAnomaly(card.dataQuality);
  const trusted = !card.dataQuality?.manualReview && !decisionModel.hasBlockingDataAnomaly(card.dataQuality) && card.priceAggregation?.confidence !== "低";
  const now = catalogReady && ["A", "B"].includes(card.overallAssessment?.grade) && !card.forecastPeriodMismatch && card.purchaseAvailability?.verifiedNow === true && stressSafe && eligibleVerdict
    && card.currentStoreOffer?.fresh === true && card.currentStoreOffer?.available === true
    && card.decisionScenarios?.store?.decision?.verdict === "GO";
  const aggressive = catalogReady && card.aggressivePurchase?.eligible === true;
  const lowRisk = catalogReady && finalLimit > 0
    && Number.isFinite(card.official?.rate)
    && stressSafe
    && eligibleVerdict
    && ["A", "B"].includes(card.overallAssessment?.grade)
    && Number(card.overallAssessment?.exitLiquidity || 0) >= 55
    && Number(card.overallAssessment?.marketStability || 0) >= 65
    && Number(card.overallAssessment?.supplyRisk || 0) >= 60
    && Number(card.futurePriceForecast?.downsidePct ?? Infinity) <= 10
    && ultraLimit > 0;
  const turnover = catalogReady && finalLimit > 0
    && stressSafe
    && eligibleVerdict
    && Number(card.overallAssessment?.exitLiquidity || 0) >= 70
    && Number(card.psaTx30d || 0) >= 15
    && Number(card.saleTx30d || 0) >= 20
    && Number(card.buybackShops || 0) >= 1
    && domesticExit;
  const priceBandMaxTrades = Number(card.psa10 || 0) >= 100000 ? 8 : Number(card.psa10 || 0) >= 30000 ? 12 : 20;
  const minimumTrades = Number(card.psa10 || 0) >= 100000 ? 1 : 3;
  const highGrossThreshold = Math.max(10000, Number(card.price || 0) * 0.25);
  const bargain = catalogReady
    && trusted
    && domesticExit
    && stressSafe
    && eligibleVerdict
    && decisionModel.bargainDecisionEligible({ verdict: card.purchaseDecision?.verdict, goConfidence: card.goConfidence })
    && Number(card.futurePriceForecast?.gapRatio || 0) >= 1.8
    && Number(card.buyLimits?.clean?.centralAtFinal?.expectedProfit ?? -Infinity) >= highGrossThreshold
    && Number(card.psaTx30d || 0) >= minimumTrades
    && Number(card.psaTx30d || 0) <= priceBandMaxTrades
    && (Number(card.buybackShops || 0) > 0 || Number(card.buybackAnalysis?.ratioMedian || 0) >= 0.7)
    && !card.dataQuality?.dataShortage
    && !card.dataQuality?.outlierExcluded;
  const broadEligible = catalogReady && domesticExit && finalLimit > 0 && stressSafe && eligibleVerdict
    && !card.dataQuality?.manualReview && !decisionModel.hasBlockingDataAnomaly(card.dataQuality) && !(card.priceAggregation?.comparison || card.priceAggregation)?.conflicted;
  const priceWait = broadEligible && !now && ["GO", "価格次第"].includes(String(explorationVerdict || ""));
  const curated = combinedEligible && (now || lowRisk || turnover);
  const combined = broadEligible && (now || lowRisk || turnover || priceWait || (state.includeAggressiveInCombined && aggressive));
  const tags = [
    now ? "今すぐ" : "",
    aggressive ? "攻め仕入れ圏" : "",
    !now && card.purchaseAvailability?.marketWithinLimit ? "相場基準" : "",
    lowRisk ? "低リスク" : "",
    turnover ? "高回転" : "",
    !now && finalLimit > 0 ? (card.purchaseAvailability?.marketWithinLimit ? "購入先待ち" : "価格待ち") : "",
    card.forecastPeriodMismatch ? "期間不一致・参考探索" : "",
  ].filter(Boolean);
  return { now, aggressive, lowRisk, turnover, bargain, curated, combined, priceWait, domesticExit, trusted, stressSafe, gapToLimit, tags, catalogReady,
    // Other preset counts do not need the independent current-market scenario.
    get "current-market"() { return catalogReady && currentMarketView(card).eligible; } };
}

function buildSearchAudit(cards, {includePresets=true} = {}) {
  if (renderMemo && searchMemoCache?.cards === cards) {
    const key = includePresets ? 'all-presets' : 'selected-preset';
    if (!searchMemoCache.audits.has(key)) searchMemoCache.audits.set(key,computeSearchAudit(cards,{includePresets}));
    return searchMemoCache.audits.get(key);
  }
  return computeSearchAudit(cards,{includePresets});
}
function computeSearchAudit(cards, {includePresets=true} = {}) {
  const modes = {combined:"サイト基準で厳選",specified:"指定条件で検索"};
  const evaluations = withSettingsPass(() => cards.map(card => ({card, flags:presetQualifications(card)})), {finishedCards:true});
  const modeKey = state.purchaseMode === "low-risk" ? "lowRisk" : state.purchaseMode;
  const base = evaluations.filter(row => state.purchaseMode === 'specified' ? row.flags.catalogReady : state.purchaseMode === "normal" || (state.purchaseMode === "snkr-raw" ? row.card.snkrRawFlip?.tier && row.card.snkrRawFlip.tier !== "none" : row.flags[modeKey]));
  // Only cards inside the preset are counted by reason, so only theirs are worked out.
  withSettingsPass(() => { for (const row of base) row.reasons = cardSearchExclusions(row.card); }, {finishedCards:true});
  const overlap = {}, sequential = {};
  for (const row of base) {
    for (const reason of row.reasons) overlap[reason] = (overlap[reason] || 0) + 1;
    if (row.reasons[0]) sequential[row.reasons[0]] = (sequential[row.reasons[0]] || 0) + 1;
  }
  const final = base.filter(row => !row.reasons.length);
  const presetOverlap = {}, presetSequential = {};
  const baseRows = new Set(base);
  for (const row of evaluations.filter(row=>!baseRows.has(row))) {
    const card=row.card, flags=row.flags, failures=[];
    if (!flags.catalogReady) failures.push("分析データ不足");
    if (state.purchaseMode === 'specified') {
      for (const reason of failures) presetOverlap[reason]=(presetOverlap[reason]||0)+1;
      if (failures[0]) presetSequential[failures[0]]=(presetSequential[failures[0]]||0)+1;
      continue;
    }
    if (card.dataQuality?.manualReview || decisionModel.hasBlockingDataAnomaly(card.dataQuality) || (card.priceAggregation?.comparison || card.priceAggregation)?.conflicted) failures.push("手動確認・価格対立");
    if (card.purchaseDecision?.verdict === "資金不足") failures.push("資金不足");
    if (card.purchaseDecision?.verdict === "見送り") failures.push("品質・リスク見送り");
    if (!flags.domesticExit) failures.push("国内出口不足");
    if (!(card.buyLimits?.clean?.finalMaxPrice > 0)) failures.push("上限未算出・設定条件未達");
    if (!flags.stressSafe) failures.push(Number.isFinite(card.buyLimits?.clean?.supplyStressAtFinal?.expectedProfit) ? "供給ストレス赤字" : "供給ストレスデータ不足");
    if (state.purchaseMode === "now" && card.forecastPeriodMismatch) failures.push("期間不一致・購入保留");
    if (state.purchaseMode === "now" && !card.currentStoreOffer) failures.push("実店舗在庫価格未取得");
    if (state.purchaseMode === "now" && card.currentStoreOffer?.value > card.buyLimits?.clean?.finalMaxPrice) failures.push("店舗価格が上限超過");
    if (state.purchaseMode === "now" && card.decisionScenarios?.store?.decision?.verdict !== "GO") failures.push("実購入利益・その他条件未達");
    if (state.purchaseMode === "current-market") {
      failures.splice(0,failures.length,...currentMarketView(card).reasons);
      if (!flags.catalogReady) failures.unshift("分析データ不足");
    }
    if (!failures.length) failures.push("プリセット固有の品質・流動性条件");
    for (const reason of failures) presetOverlap[reason]=(presetOverlap[reason]||0)+1;
    presetSequential[failures[0]]=(presetSequential[failures[0]]||0)+1;
  }
  return {loadedCards:cards.length, analyzable:evaluations.filter(row=>row.flags.catalogReady).length, siteCriteria:state.purchaseMode === 'combined', mode:state.purchaseMode, presetOnly:base.length, final:final.length, presetOverlap, presetSequential,
    sequential, overlap, periodHeld:state.purchaseMode === "current-market" ? 0 : final.filter(row=>row.card.forecastPeriodMismatch).length,
    now:state.purchaseMode === "current-market" ? 0 : final.filter(row=>row.flags.now).length,
    presets:includePresets ? Object.entries(modes).map(([mode,label])=>{
      const key=mode === "low-risk" ? "lowRisk" : mode;
      const rows=evaluations.filter(row=>mode === 'specified' ? row.flags.catalogReady : row.flags[key]);
      // Other presets' totals are a qualification comparison under the active model.
      const additional=rows.filter(row=>cardSearchExclusions(row.card, {mode}).length === 0);
      return {mode,label,presetOnly:rows.length,final:mode === state.purchaseMode ? final.length : additional.length};
    }) : []};
}

let activeConditionElements = null;
let activeConditionKey = null;
function renderActiveFilters() {
  const legacy=document.getElementById('legacyBuybackPostingDays');
  if(legacy)legacy.hidden=!['buyback7','buyback30','buyback90'].some(prefix=>Number(document.getElementById(prefix+'MinInput')?.value)>0||parseOptionalNumber(document.getElementById(prefix+'MaxInput')?.value)!=null)&&parseOptionalNumber(document.getElementById('postingDaysMinInput')?.value)==null;
  const ratios=document.getElementById('buybackRatioSearch');
  // Do not force the section open (it opened on every PC load when a 75-day ratio was set); mark it instead.
  if(ratios)ratios.classList.toggle("has-active-condition",["buybackMeanMin","buyback7RatioMin","buyback30RatioMin","buyback75RatioMin","buybackRatioDaysMin"].some(k=>state[k]!=null));
  const target = document.getElementById("activeFilterSummary");
  const controls = window.SearchControls;
  if (!target || !controls) return;
  activeConditionElements ||= searchConditionElements();
  const key=JSON.stringify([activeConditionElements.map(el=>[el.id,conditionValue(el)]),state.purchaseMode,state.currentMarketSearchKind,state.profitSearchBasis,state.fee,state.lockDays,state.minExpectedProfit,state.minExpectedRoi,state.minAnnualEfficiency,state.exitPolicy,state.catalogScope]);
  if (activeConditionKey===key) return;
  activeConditionKey=key;
  const keepOpen=target.querySelector(':scope > details')?.open === true;
  const plan = els.psaPlanInput.selectedOptions?.[0]?.textContent || state.psaPlan;
  const commonConditions = [`${plan}・${state.lockDays}日`];
  const dropGuardInput = document.getElementById("dropGuardInput");
  if (state.dropGuard !== "off" && dropGuardInput && controls.applicable(dropGuardInput.id, state)) {
    const label = dropGuardInput.selectedOptions[0]?.textContent;
    const days = state.dropGuardThresholds?.horizonDays;
    commonConditions.push(days ? `下落条件 ${label}・${days}日基準` : "下落基準を取得できません");
  }
  for (const [input, label, suffix] of [
    [els.expectedRoiFilterInput, "検索の期待利益率", "%以上"],
    [els.expectedProfitFilterInput, "検索の期待利益", "円以上"],
    [document.getElementById("listingCurrentMaxInput"), "PSA10出品", "件以下"],
  ]) {
    if (controls.active(input) && controls.applicable(input.id, state)
        && specifiedFilterEnabled(state.purchaseMode, input.id)) {
      commonConditions.push(`${label} ${fmt.format(Number(input.value))}${suffix}`);
    }
  }
  const commonSummary = '<ul class="common-search-active" aria-label="よく使う条件の適用値">'
    + commonConditions.map(label => '<li>' + escapeHtml(label) + '</li>').join('') + '</ul>';
  const items=[];
  let removable=0, saved=0, inactive=0;
  for (const el of activeConditionElements) {
    if (!el.id || ['hidden','file'].includes(el.type)) continue;
    const applicable=controls.applicable(el.id,state);
    const labelNode=el.closest("label");
    if(labelNode) {
      if (!labelNode.dataset.searchLabel) labelNode.dataset.searchLabel=labelNode.querySelector('span')?.textContent || labelNode.textContent.trim();
      let notice=labelNode.querySelector('[data-applicability]');
      if(!applicable&&!notice) {
        notice=document.createElement('small');notice.dataset.applicability='true';labelNode.append(notice);
      }
      if(notice){if(notice.hidden!==applicable)notice.hidden=applicable;if(!notice.textContent)notice.textContent='このモードでは不適用・設定は保存保持';}
    }
    if (!controls.active(el) || ['calculation','context'].includes(controls.category(el.id)) || el.id==='qInput') continue;
    const label=labelNode?.dataset.searchLabel || el.id;
    const value=el.type==='checkbox'?(el.checked?'ON':'OFF'):el.tagName==='SELECT'?el.options[el.selectedIndex]?.textContent:String(el.value);
    const initial=searchConditionOrigins.get(el.id);
    const origin=initial&&initial.value===conditionValue(el)?initial.origin:'手動変更';
    const category=applicable?origin:'不適用・保存保持／'+origin;
    if(origin==='保存追加')saved++;
    if(!applicable)inactive++;
    const canClear=controls.removable(el.id);if(canClear)removable++;
    const text=escapeHtml(category+'：'+label+'：'+value);
    items.push(canClear ? '<button type="button" data-clear-condition="'+escapeHtml(el.id)+'" title="この追加検索条件だけ解除">'+text+' ×</button>' : '<span class="filter-protected">'+text+'（基本条件／安全・参考採用は個別設定で変更）</span>');
  }
  const basis = state.profitSearchBasis === 'current-target' ? '利益確保の仕入れ目安で購入 × 現在出口相場（利益額・利益率の目標のみ適用・購入GOではない）' : state.profitSearchBasis === 'current-cap' ? '現相場の期待損益分岐上限で購入 × 現在出口相場。期待利益率はほぼ0%（条件は保持）' : state.purchaseMode === 'current-market' ? state.currentMarketSearchKind === 'cap' ? '損益分岐上限探索（購入時利益条件は不適用）' : '実店舗状態A／手入力 × 現在出口相場' : searchProfitView({}).label;
  const exit={buyback:'買取店優先',marketplace:'フリマ優先',both:'両方で赤字回避'}[state.exitPolicy]||state.exitPolicy;
  const comparisonUrl=new URL(initialSearchUrl||window.location.href);comparisonUrl.searchParams.set('savedFilters','ignore');
  const sources=[...searchConditionOrigins].map(([id,row])=>{const el=document.getElementById(id);if(!el)return '';const origin=row.value===conditionValue(el)?row.origin:'手動変更';return '<li>'+escapeHtml(el.closest('label')?.querySelector('span')?.textContent||id)+'：'+escapeHtml(conditionValue(el))+'（'+escapeHtml(origin)+'）</li>';}).join('');
  const html='<strong class="search-basis-glance">買値：'+escapeHtml(state.calculationBuyMode==='median'?'素体参考相場・中央値':basis)+'／追加条件 '+items.length+'項目</strong><details'+(keepOpen?' open':'')+'><summary>条件・保存値・出所を確認（保存追加 '+saved+'／不適用 '+inactive+'）</summary><div class="active-filter-chips">'+(items.join('')||'追加条件なし')+'</div><button type="button" data-clear-extra-conditions '+(removable?'':'disabled')+'>追加検索条件だけ解除（'+removable+'項目）</button><small>開閉は条件を変更しません。基本条件・費用・安全条件・参考値採用は保持。</small><small>検索採算：'+escapeHtml(basis)+'／売却先 '+escapeHtml(exit)+'／返却 '+state.lockDays+'暦日。</small><small>購入判定・上限：鑑定費¥'+fmt.format(state.fee)+'／最低期待利益¥'+fmt.format(state.minExpectedProfit)+'／期待利益率'+state.minExpectedRoi+'%／年換算'+state.minAnnualEfficiency+'%。追加検索とは別。</small><a href="'+escapeHtml(comparisonUrl.href)+'" target="_blank" rel="noopener">このURLだけで比較（端末保存を変更しない）</a><small>評価時刻 '+escapeHtml(searchRuntime.evaluatedAt||'未計算')+'／データ版 '+escapeHtml(uiDataManifest?.revision||'未確定')+'</small><ul>'+sources+'</ul><button type="button" data-open-profit-settings>計算設定へ</button><a href="./docs/SEARCH_CONTROL_INVENTORY.md" target="_blank" rel="noreferrer">全項目の棚卸し</a></details>';

  const markup = commonSummary + html;
  if (target.dataset.conditionMarkup !== markup) { target.innerHTML=markup;target.dataset.conditionMarkup=markup; }
}

async function loadCandidateReductionAudit(target) {
  const report=await fetchJsonMaybe('./data/candidate-reduction-audit.json');
  if(!target.isConnected)return;
  if(!report){target.textContent='比較監査未取得。版照合が完了するまで値を混在させません。';return;}
  const saved=report.savedExtraConditionComparison;
  const comparison=(label,row)=>row?`<h4>${escapeHtml(label)}</h4><small>同じ${row.commonCards}枚：${row.before}→${row.after}件／離脱${row.lostCount}・復帰${row.gainedCount}／追加${row.addedCards}枚。${escapeHtml(row.from||row.at||'')} ～ ${escapeHtml(row.to||row.at||'')}</small><p>段階理由（重複なし）：${escapeHtml(Object.entries(row.sequential||{}).map(([k,v])=>`${k} ${v}枚`).join('／')||'離脱なし')}</p><details><summary>離脱カード・前後値（先頭25枚）</summary>${(row.lost||[]).slice(0,25).map(r=>`<p><strong>${escapeHtml(r.name)} (${escapeHtml(r.id)})</strong><br>新規不合格：${escapeHtml(r.newlyFailed.join('／'))}／以前から：${escapeHtml(r.preexisting.join('／')||'なし')}<br>利益 ${r.before.expectedProfit??'未取得'}→${r.after.expectedProfit??'未取得'}円／利益率 ${r.before.expectedRoi?.toFixed(1)??'未取得'}→${r.after.expectedRoi?.toFixed(1)??'未取得'}%<br>出口 ${escapeHtml(r.before.exit||'未取得')}→${escapeHtml(r.after.exit||'未取得')}／購入価格 ${r.before.store??'未取得'}→${r.after.store??'未取得'}円／上限 ${r.before.limit??'未取得'}→${r.after.limit??'未取得'}円<br>PSA9仕入比率 ${r.before.psa9Ratio?.toFixed(1)??'未取得'}→${r.after.psa9Ratio?.toFixed(1)??'未取得'}%</p>`).join('')}</details>`:'';
  target.innerHTML=`<small>直近共有URLの固定条件・保存時刻 ${escapeHtml(report.at)}。現在の画面設定とは別の検証です。旧データ基準 ${escapeHtml(report.comparisons?.dataOnly?.ref||'未保存')}。実閲覧時刻がない期間は比較不能。</small><p>URLのみ：参考探索${report.counts.referenceExploration}／購入価格待ち${report.counts.purchasePriceWaiting}（参考探索と重複）／今すぐ${report.counts.now}件。期間保留${report.counts.periodHeld}件。</p>${comparison('検証端末の保存追加条件による変化',{...saved,at:report.at})}${Object.entries(report.comparisons||{}).map(([k,v])=>comparison({timeOnly:'時間経過のみ',dataOnly:'データ更新のみ',codeOnly:'コード変更のみ'}[k]||k,v)).join('')}${report.daily?.commonCards?comparison('保存記録との比較（時刻差を含む）',report.daily):''}<small>${escapeHtml(report.definitions)} ${escapeHtml(report.incomparable.join('／'))}</small><a href='./data/candidate-reduction-audit.json' target='_blank' rel='noreferrer'>全離脱カード・重複理由JSON</a>`;
  if(report.latestSavedExtraConditionComparison)target.insertAdjacentHTML('beforeend',comparison(`最終確認タブの保存条件（${report.latestSavedExtraConditionComparison.capturedAt}）`,{...report.latestSavedExtraConditionComparison,at:report.at})+comparison('開始時から保存条件が変わった分（同じデータ・時刻）',report.latestSavedExtraConditionComparison.sinceInitialCapture));
}

function renderPresetAudit(cards, {details=false} = {}) {
  if (!els.presetAuditSummary) return;
  if (!details) {
    const audit = buildSearchAudit(cards,{includePresets:false});
    window.PRESET_SEARCH_AUDIT = audit;
    renderActiveFilters();
    const zeroNote = audit.final === 0 ? `<div class="zero-result-help"><strong>0件の主な理由</strong><span>${escapeHtml(Object.entries(audit.presetOnly ? audit.sequential : audit.presetSequential).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([reason,count])=>`${reason} ${count}枚`).join('／') || '検索対象を読込中、または名称・対象範囲に該当なし')}</span><small>段階除外件数（重複理由は詳細へ）。上の × で追加条件を個別解除、または「追加検索条件だけ解除」で再探索できます。プリセット固有の安全条件・取得不足は解除しません。</small></div>` : '';
    els.presetAuditSummary.innerHTML = `<strong>分析可能 ${fmt.format(audit.analyzable)} → サイト基準${audit.siteCriteria ? 'あり' : 'なし'} ${fmt.format(audit.presetOnly)} → 指定条件後 ${fmt.format(audit.final)}件</strong><small>モード：${escapeHtml(state.quickModeOrigin || '利用者選択')}。購入GOとは別。数値条件のURL・保存・初期値は上の適用条件で確認できます。</small>${zeroNote}<details id="presetAuditDetails"><summary>候補・除外理由と日次監査を開く</summary><div id="presetAuditContent"></div></details>`;
    document.getElementById("presetAuditDetails")?.addEventListener("toggle",event=>{
      if (event.target.open) renderPresetAudit(cards,{details:true});
    });
    return;
  }
  const analyzable = cards.filter((card) => state.catalogCompletion?.cards?.[card.id]?.s === "分析可能");
  const flags = analyzable.map((card) => ({ card, flags: presetQualifications(card) }));
  const counts = {
    total: analyzable.length,
    curated: flags.filter((row) => row.flags.curated).length,
    combined: flags.filter((row) => row.flags.combined).length,
    now: flags.filter((row) => row.flags.now).length,
    lowRisk: flags.filter((row) => row.flags.lowRisk).length,
    turnover: flags.filter((row) => row.flags.turnover).length,
    priceWait: flags.filter((row) => row.flags.priceWait).length,
  };
  const audit = buildSearchAudit(cards);
  window.PRESET_SEARCH_AUDIT = audit;
  renderActiveFilters();
  const auditHtml = `<strong>選択中：プリセットのみ ${fmt.format(audit.presetOnly)} → 追加条件後 ${fmt.format(audit.final)}件</strong><small>うち購入先確認済み ${audit.now}件／期間不一致の参考探索 ${audit.periodHeld}件。読込済み${fmt.format(audit.loadedCards)}枚を対象。診断表示は条件外の別表示です。</small><details><summary>プリセット別候補と追加条件の内訳</summary>${audit.presets.map(row=>`<span>${escapeHtml(row.label)}：条件のみ ${row.presetOnly} → 追加条件後 ${row.final}${row.mode === state.purchaseMode ? "（選択中）" : "（現上限設定での比較）"}</span>`).join("")}<h4>プリセット条件での段階除外（重複なし）</h4>${Object.entries(audit.presetSequential).map(([reason,count])=>`<span>${escapeHtml(reason)} ${count}枚</span>`).join("")}<h4>追加検索の段階除外（最初に不合格になった理由・重複なし）</h4>${Object.entries(audit.sequential).map(([reason,count])=>`<span>${escapeHtml(reason)} ${count}枚</span>`).join("")}<small>候補${audit.presetOnly} − 段階除外${Object.values(audit.sequential).reduce((a,b)=>a+b,0)} ＝ 表示${audit.final}。</small><h4>追加検索の重複理由（複数条件に不合格なら各々計上）</h4>${Object.entries(audit.overlap).map(([reason,count])=>`<span>${escapeHtml(reason)} ${count}枚</span>`).join("")}<h4>プリセットの重複理由</h4>${Object.entries(audit.presetOverlap).map(([reason,count])=>`<span>${escapeHtml(reason)} ${count}枚</span>`).join("")}</details>`;
  const daily = state.candidateDailyAudit;
  const comparison = daily?.comparison || {};
  const reasonLabels = { search: "検索条件", data: "データ不足・価格対立", capital: "資金上限", profit: "利益・ストレス条件", inventory: "実店舗在庫", other: "その他", quality: "銘柄品質60点未満" };
  const auditMoney = (value) => value == null || !Number.isFinite(Number(value)) ? "未記録" : `¥${fmt.format(Math.round(value))}`;
  const auditRoi = (value) => value == null || !Number.isFinite(Number(value)) ? "未記録" : `${Number(value).toFixed(1)}%`;
  const reasonText = (keys) => keys?.length ? keys.map((key) => reasonLabels[key] || key).join("／") : "なし";
  const lostHtml = comparison.lost?.length ? `<details><summary>離脱カードの前後値 ${fmt.format(comparison.lostCount)}件</summary>${comparison.lost.map((row) => `<div class="candidate-loss-row"><strong>${escapeHtml(cards.find((card) => card.id === row.id)?.name || row.id)}</strong><small>新たに不合格：${escapeHtml(reasonText(row.newlyFailed))} ／ 以前から：${escapeHtml(reasonText(row.preexisting))}</small><small>期待利益 ${auditMoney(row.before.expectedProfit)} → ${auditMoney(row.after.expectedProfit)} ／ 利益率 ${auditRoi(row.before.expectedRoi)} → ${auditRoi(row.after.expectedRoi)}</small><small>売却先 ${escapeHtml(row.before.exit || "未記録")} → ${escapeHtml(row.after.exit || "未記録")} ／ 店舗 ${escapeHtml(row.before.storeSource || "未確認")} ${auditMoney(row.before.store)} → ${escapeHtml(row.after.storeSource || "未確認")} ${auditMoney(row.after.store)}</small><small>仕入れ上限 ${auditMoney(row.before.limit)} → ${auditMoney(row.after.limit)} ／ 素体相場 ${auditMoney(row.before.raw)} → ${auditMoney(row.after.raw)} ／ PSA10 ${auditMoney(row.before.psa10)} → ${auditMoney(row.after.psa10)}</small><small>${escapeHtml(row.after.verdict || "判定未記録")}：${escapeHtml((row.after.verdictReasons || []).join("／") || row.before.evidence || "")}</small></div>`).join("")}</details>` : "";
  const dailyHtml = daily ? `<details><summary>固定条件の候補数を日次比較：${escapeHtml(comparison.status || "蓄積中")}</summary><small>固定条件：おまかせ総合 / 素体全状態30日 ${daily.profile.minRawTrades30}件以上 / 利益率 ${daily.profile.minRoi}%以上 / PSA10 ¥${fmt.format(daily.profile.maxPsa10)}以下。ブックマーク条件とは別です。</small><br><span>当日 ${fmt.format(daily.current.candidates)}件</span>${comparison.sameSettings ? `<span>同一カード ${fmt.format(comparison.sameCardCount)}枚：前回 ${fmt.format(comparison.previousCandidates)}→今回 ${fmt.format(comparison.currentCandidates)}件</span><span>除外へ ${fmt.format(comparison.lostCount)}件 / 復帰 ${fmt.format(comparison.gainedCount)}件</span><span>除外カード中、素体またはPSA10価格変化あり ${fmt.format(comparison.priceChangedAmongLost)}件</span>${Object.entries(reasonLabels).map(([key, label]) => `<span>新規 ${label} ${fmt.format(comparison.newlyFailed?.[key] || 0)}件（既存 ${fmt.format(comparison.preexisting?.[key] || 0)}件）</span>`).join("")}<span>今すぐ候補から在庫なしへ ${fmt.format(comparison.inventoryLostFromNow || 0)}件</span>${lostHtml}` : `<span>${escapeHtml(comparison.status || "初回基準日")}</span>`}<small>除外理由は重複計上。過去に未保存だった損益は「未記録」と表示します。価格変化だけを相場下落・除外原因とは断定しません。</small><br><a href="./data/candidate-daily-audit.json" target="_blank" rel="noreferrer">日次比較JSON</a> / <a href="./data/state-a-price-audit.json" target="_blank" rel="noreferrer">状態A価格対立の全件監査</a></details>` : "";
  const availability = state.candidateAvailabilityAudit;
  const movement = availability?.comparison;
  const availabilityHtml = availability ? `<details><summary>購入先確認済みへの移行：${fmt.format(movement?.promoted || 0)}件（直近取得間）</summary><span>保存時のおまかせ ${fmt.format(availability.current.combined)}件 ／ 今すぐ ${fmt.format(availability.current.now)}件 ／ 価格待ち ${fmt.format(availability.current.priceWait)}件</span><span>在庫あり価格未取得 ${fmt.format(availability.current.missingOffer)}件 ／ 店舗価格が上限超過 ${fmt.format(availability.current.aboveLimit)}件</span><span>次回の店舗確認優先 ${fmt.format(availability.priorityCount || 0)}枚（未確認 ${fmt.format(availability.priorityBreakdown?.missingOffer || 0)}・上限に近い ${fmt.format(availability.priorityBreakdown?.nearLimit || 0)}）</span><span>今すぐから価格待ちへ ${fmt.format(movement?.demoted || 0)}件</span><small>${escapeHtml(movement?.status || "初回基準")}。基準は緩めず、状態Aの購入可能価格が確認できた場合だけ移行します。</small><a href="./data/candidate-availability-audit.json" target="_blank" rel="noreferrer">移行監査JSON</a></details>` : "";
  document.getElementById("presetAuditContent").innerHTML = `<b>分析可能 ${fmt.format(counts.total)}枚</b>${auditHtml}<small class="preset-count-note">価格待ちと実購入GOは別です。期間不一致は参考探索だけで、返却時の利益を保証しません。<a href="./data/preset-search-impact.json" target="_blank" rel="noreferrer">同一条件の修正前後監査</a>（公開時の固定条件、現在の設定とは別）</small>${availabilityHtml}${dailyHtml}`;
  const content=document.getElementById('presetAuditContent');
  content.insertAdjacentHTML('beforeend',`<small><a href='./data/candidate-reduction-outcomes.json' target='_blank' rel='noreferrer'>今回の保存済みPSA再照合：不足補完・分析可能・鮮度の実差分</a></small>`);
  content.insertAdjacentHTML('beforeend',`<small><a href='./data/candidate-continuity-audit.json' target='_blank' rel='noreferrer'>最新共有URL：同じカード群・設定で時間/データ/コードを分けた比較</a>（保存条件は記録された端末分のみ。未記録期間は比較不能）</small>`);
  content.insertAdjacentHTML('beforeend',`<details id='sharedCandidateComparison'><summary>直近共有URL：コード・データ・期限切れを分離した監査</summary><div>開いたときに監査JSONを取得</div></details>`);
  const disclosure=document.getElementById('sharedCandidateComparison');
  disclosure.addEventListener('toggle',()=>{if(disclosure.open&&!disclosure.dataset.loaded){disclosure.dataset.loaded='1';loadCandidateReductionAudit(disclosure.querySelector('div'));}});
}

function combinedPresetSort(left, right) {
  const rank = (card) => {
    const flags = presetQualifications(card);
    if (card.dataQuality?.manualReview || card.dataQuality?.dataShortage) return 5;
    if (flags.now) return 0;
    if (flags.lowRisk && flags.gapToLimit <= 10) return 1;
    if (flags.turnover && flags.gapToLimit <= 10) return 2;
    if (flags.lowRisk || flags.turnover) return 3;
    return 4;
  };
  const rankDiff = rank(left) - rank(right);
  if (rankDiff) return rankDiff;
  return presetQualifications(left).gapToLimit - presetQualifications(right).gapToLimit
    || Number(right.psaDecision?.expectedProfit || 0) - Number(left.psaDecision?.expectedProfit || 0);
}

function renderStoreWideRatios() {
  const element=document.getElementById('storeWideRatios');if(!element)return;
  const data=state.storeWideRatios;
  if(!data){element.innerHTML='<p>店舗全体の平均：読込待ち・取得失敗（0倍ではありません）</p>';return;}
  const sameDay=data.asOf===new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
  const cell=(row,period)=>{const p=row.periods?.[period];if(!Number.isFinite(p?.mean))return '<td>比較材料なし</td>';
    return `<td><strong>${ratioLabel(p.mean)}</strong><small>${fmt.format(p.uniqueCards)}対象・${p.observedDays}／${period}日${p.reference?'・参考':''}${!sameDay?'・再集計待ちの参考':''}<br>${escapeHtml(p.firstDate)}～${escapeHtml(p.lastDate)}</small></td>`;};
  element.innerHTML=`<h3>カード全体の平均買取倍率</h3><p class="shop-rate-note">基準日 ${escapeHtml(data.asOf)}${sameDay?'':'・当日分は再集計待ち'}／検索条件に依存しない掲載カード全体・減額前</p><div class="shop-rate-table-wrap"><table class="shop-rate-table"><thead><tr><th>買取店</th><th>${sameDay?'当日':'最終集計日'}</th><th>30暦日平均</th><th>75暦日平均</th><th>200暦日平均</th></tr></thead><tbody>${Object.values(data.merchants||{}).map(row=>`<tr><th>${escapeHtml(row.name)}</th>${[1,30,75,200].map(p=>cell(row,p)).join('')}</tr>`).join('')}</tbody></table></div><details><summary>集計方法・対象範囲</summary><p>${escapeHtml(data.rule)}</p><p>日付範囲内の実観測日のみ。対象数は期間内の異なる採用カード数です。同じ提示を共有する確認済みグループは1票。短い履歴を200日実績とは扱いません。カード別の店舗間平均・75日平均・同店通常とは別の集計です。</p></details>`;
}

function renderShopRateSummary(cards) {
  renderStoreWideRatios();
  if (!els.shopRateSummary) return;
  const grouped = Object.create(null);
  for (const card of cards) {
    for (const row of card.buybackAnalysis?.rows || []) {
      if (!row.shopId) continue;
      if (!grouped[row.shopId]) grouped[row.shopId] = [];
      grouped[row.shopId].push(row);
    }
  }
  const summaries = Object.entries(grouped).map(([shopId, rows]) => ({
    shopId,
    shop: state.buybackShops[shopId] || { name: shopId, url: "" },
    stats: marketModel.summarizeShopRates(rows, { minimumCount: 10 }),
  })).sort((a, b) => (b.stats.median ?? -Infinity) - (a.stats.median ?? -Infinity));
  if (!summaries.length) {
    els.shopRateSummary.innerHTML = "<p>買取率を計算できる店舗データを蓄積中です。</p>";
    return;
  }
  const tier = (stats) => `${ratioLabel(stats.median)} <small>(${fmt.format(stats.count)}件)</small>`;
  els.shopRateSummary.innerHTML = `
    <div class="shop-rate-table-wrap">
      <table class="shop-rate-table">
        <thead><tr><th>買取店</th><th>データ信頼度</th><th>取得成功率</th><th>相場乖離率<br><small>価格は有効</small></th><th>誤紐付け疑い率</th><th>紐付け隔離</th><th>標準買取率<br><small>中央値</small></th><th>平均</th><th>相場分布外除外後</th><th>25～75%</th><th>対象数</th><th>3万円未満</th><th>3万～10万円</th><th>10万円以上</th><th>最終更新</th></tr></thead>
        <tbody>${summaries.map(({ shop, stats }) => `
          <tr>
            <th>${shop.url ? `<a href="${escapeHtml(shop.url)}" target="_blank" rel="noreferrer">${escapeHtml(shop.name)}</a>` : escapeHtml(shop.name)}${stats.reference ? "<b>参考値</b>" : ""}</th>
            <td><strong>${Number.isFinite(shop.reliability?.score) ? `${fmt.format(shop.reliability.score)}/100` : "蓄積中"}</strong></td>
            <td>${shop.reliability?.successRate == null ? "蓄積中" : `${(shop.reliability.successRate * 100).toFixed(1)}%`}</td>
            <td>${shop.reliability?.outlierRate == null ? "蓄積中" : `${(shop.reliability.outlierRate * 100).toFixed(1)}%`}</td>
            <td>${shop.reliability?.mismatchRate == null ? "蓄積中" : `${(shop.reliability.mismatchRate * 100).toFixed(1)}%`}</td>
            <td>${fmt.format(shop.quarantinedPairs || 0)}件</td>
            <td><strong>${ratioLabel(stats.median)}</strong></td>
            <td>${ratioLabel(stats.average)}</td>
            <td>${ratioLabel(stats.trimmedAverage)}</td>
            <td>${ratioLabel(stats.q25)}～${ratioLabel(stats.q75)}</td>
            <td>${fmt.format(stats.trustedCount)}件<small>相場分布外${fmt.format(stats.outlierCount)} / 古い${fmt.format(stats.staleCount)}</small></td>
            <td>${tier(stats.tiers.under30k)}</td>
            <td>${tier(stats.tiers.from30kTo100k)}</td>
            <td>${tier(stats.tiers.over100k)}</td>
            <td>${escapeHtml(stats.latestDate || "-")}</td>
          </tr>`).join("")}</tbody>
      </table>
    </div>
    <p class="shop-rate-note">相場から高い買取価格も有効な売却候補として表示します。標準買取率だけは単独高値・安値に引っ張られない中央値を使い、自動隔離はカード番号・セット・レアリティの誤紐付け疑いに限定します。</p>
  `;
}

function renderMarketBacktest() {
  renderGradeHistorySummary();
  if (!els.marketBacktestSummary) return;
  const data = state.marketBacktest;
  if (!data) {
    els.marketBacktestSummary.innerHTML = "<p>日次判定の記録を開始すると、7日後・30日後の検証結果がここに表示されます。</p>";
    return;
  }
  const rate = (top, bottom) => bottom > 0 ? `${(top / bottom * 100).toFixed(1)}%` : "蓄積中";
  const money = (value) => Number.isFinite(value) ? `¥${fmt.format(Math.round(value))}` : "蓄積中";
  const summaryCard = (label, stats, profitLabel) => `
    <div class="backtest-summary-card">
      <span>${label}</span><strong>${fmt.format(stats.evaluated || 0)}件検証</strong>
      <small>予測誤差中央値 ${Number.isFinite(stats.predictionErrorMedian) ? `${stats.predictionErrorMedian.toFixed(1)}%` : "蓄積中"} / 現在価格維持モデル ${Number.isFinite(stats.baselineErrorMedian) ? `${stats.baselineErrorMedian.toFixed(1)}%` : "蓄積中"}</small>
      <small>方向一致 ${rate(stats.directionMatches, stats.directionEvaluated)} / レンジ内 ${rate(stats.rangeHits, stats.rangeEvaluated)} / 支持帯割れ ${rate(stats.supportBreaks, stats.supportEvaluated)}</small>
      <small>買取率維持 ${rate(stats.buybackMaintained, stats.buybackEvaluated)} / GO利益プラス ${rate(stats.goProfitable, stats.goEvaluated)}</small>
      <b>${profitLabel}中央値 ${money(stats.reevaluatedProfitMedian)}</b>
    </div>`;
  const groupTable = (title, groups) => `<details class="backtest-group"><summary>${title}</summary><div class="backtest-table-wrap"><table class="backtest-table compact"><thead><tr><th>区分</th><th>件数</th><th>予測誤差</th><th>方向一致</th><th>レンジ内</th><th>GO利益+</th></tr></thead><tbody>${Object.entries(groups || {}).map(([label, stats]) => `<tr><th>${escapeHtml(label)}</th><td>${fmt.format(stats.evaluated || 0)}</td><td>${Number.isFinite(stats.predictionErrorMedian) ? `${stats.predictionErrorMedian.toFixed(1)}%` : "蓄積中"}</td><td>${rate(stats.directionMatches, stats.directionEvaluated)}</td><td>${rate(stats.rangeHits, stats.rangeEvaluated)}</td><td>${rate(stats.goProfitable, stats.goEvaluated)}</td></tr>`).join("")}</tbody></table></div></details>`;
  const rows = (data.outcomes || []).slice(0, 40);
  const floorRows = Object.entries(data.floorCalibration?.horizons || {});
  els.marketBacktestSummary.innerHTML = `
    <div class="backtest-overview">
      ${summaryCard("7日後", data.days7 || {}, "再評価期待利益")}${summaryCard("30日後", data.days30 || {}, "再評価期待利益")}${summaryCard("資金ロック後", data.exit || {}, "想定出口利益")}
      <div class="backtest-summary-card"><span>変更不可の日次記録</span><strong>${fmt.format(data.cards || 0)}枚 / ${fmt.format(data.snapshots || 0)}記録</strong><small>同日2回目以降も最初の判定値を保持 / 最大${fmt.format(data.retentionDays || 0)}日</small><small>返却時期に近い検証：${fmt.format(data.exitReadiness?.outcomeCount || 0)}件 / 最短到達 ${escapeHtml(data.exitReadiness?.nextEligibleDate || "蓄積中")}</small><b>${escapeHtml(data.updatedAt || "蓄積中")}</b></div>
    </div>
    <div class="backtest-groups">${groupTable("価格帯別", data.days30?.byPriceBand)}${groupTable("店舗需要点別", data.days30?.byDemandBand)}${groupTable("下値安定点別", data.days30?.byFloorBand)}</div>
    ${floorRows.length ? `<details class="backtest-group"><summary>底を実際に割った割合（目標25%）</summary><div class="backtest-table-wrap"><table class="backtest-table compact"><thead><tr><th>期間</th><th>長い平均からの下げ幅</th><th>底割れ</th><th>検証組数</th></tr></thead><tbody>${floorRows.map(([days, row]) => `<tr><th>${Number(days)}日</th><td>${(row.k_f * 100).toFixed(1)}%${row.provisional ? "・仮" : ""}（${fmt.format(row.pairs)}組）</td><td>${row.belowFloorPct == null ? "蓄積中" : row.belowFloorPct.toFixed(1) + "%"}</td><td>${fmt.format(row.checkedPairs)}</td></tr>`).join("")}</tbody></table></div><small>前回までの学習値で、新たに満期を迎えた組を検証。</small></details>` : ""}
    ${rows.length ? `<div class="backtest-table-wrap"><table class="backtest-table"><thead><tr><th>カード</th><th>期間</th><th>判定日→検証日</th><th>予測→実価格</th><th>支持帯</th><th>買取率</th><th>検証利益</th><th>実現利益</th><th>判定時点</th></tr></thead><tbody>${rows.map((row) => {
      const actual = state.actualResults[`${row.cardId}:${row.baseDate}`];
      const realized = actual ? backtestModel.actualProfit(actual, row.snapshot) : null;
      const profitLabel = row.horizonType === "exit" ? "想定出口" : "再評価期待";
      const snapshot = backtestModel.decodeSnapshot(row.snapshot);
      return `<tr><th>${escapeHtml(row.cardName)}</th><td>${fmt.format(row.horizonDays)}日</td><td>${escapeHtml(row.baseDate)} → ${escapeHtml(row.resultDate)}</td><td>${money(row.forecastCentral)} → ${money(row.resultPsaPrice)}<small>誤差 ${Number.isFinite(row.predictionErrorPct) ? `${row.predictionErrorPct.toFixed(1)}%` : "蓄積中"}</small></td><td>${row.supportBroken == null ? "蓄積中" : row.supportBroken ? "下値割れ" : "維持"}</td><td>${row.buybackMaintained == null ? "蓄積中" : row.buybackMaintained ? "維持" : "低下"}</td><td>${profitLabel} ${money(row.reevaluatedExpectedProfit)}</td><td>${realized ? `${escapeHtml(realized.grade)} ${money(realized.realizedProfit)}` : "未入力"}</td><td><details class="snapshot-details"><summary>固定値</summary><small>市場 ${money(snapshot.marketPrice)} / 仕入 ${money(snapshot.purchasePrice)} / PSA10率 ${Number.isFinite(snapshot.psaRate) ? `${(snapshot.psaRate * 100).toFixed(1)}%` : "未取得"}<br>鑑定 ${money(snapshot.gradingFee)} / 手数料 ${Number.isFinite(snapshot.saleFeeRate) ? `${snapshot.saleFeeRate}%` : "未取得"}<br>弱気・中央・強気 ${money(snapshot.forecastBearish)} / ${money(snapshot.forecastCentral)} / ${money(snapshot.forecastBullish)}<br>下値 ${snapshot.floorScore ?? "蓄積中"} / 需要 ${snapshot.demandScore ?? "蓄積中"} / 将来 ${snapshot.futureScore ?? "蓄積中"} / 売りやすさ ${snapshot.exitScore ?? "蓄積中"} / 品質 ${snapshot.qualityScore ?? "蓄積中"}</small></details></td></tr>`;
    }).join("")}</tbody></table></div>` : "<p>7日後の検証日を迎えるまで蓄積中です。</p>"}
    <p class="shop-rate-note">${escapeHtml(data.method || "標準条件で日次判定を検証")}。この検証は既存の仕入れ計算を変更せず、成績確認用として分離しています。</p>
  `;
}

function buildLimitModelAudit(cards) {
  const factorLabel = (factor) => ({
    operational: "過去上限からの平滑化",
    capital: "資金上限",
    "stress-break-even": "供給ストレス損益分岐",
    "ultra-low-risk": "超低リスク目標利益",
    "normal-economics": "中央予測目標利益",
    none: "有効上限なし",
  }[factor] || factor || "不明");
  const rows = cards
    .filter((card) => card.catalogCompletion?.s === "分析可能" && card.buyLimits?.clean)
    .map((card) => {
      const scenario = card.buyLimits.clean;
      const stressBuybackTarget = Number(scenario.buybackExit?.scenarios?.stress?.targetMaxPrice);
      const oldNormal = scenario.exitPolicy?.adoptedPolicy === "buyback" && Number.isFinite(stressBuybackTarget)
        ? stressBuybackTarget
        : scenario.exitPolicy?.adoptedPolicy === "both" && Number.isFinite(Number(scenario.exitPolicy?.bothSafeCap))
          ? Number(scenario.exitPolicy.bothSafeCap)
          : Number(scenario.marketplaceEconomicMaxPrice || 0);
      const stressCap = Number(scenario.stressBreakEvenMaxPrice || 0);
      const oldCaps = decisionModel.purchaseCaps({
        capital: card.buyLimits.capital,
        economicMaxPrice: oldNormal,
        stressBreakEvenMaxPrice: stressCap,
        ultraLowRiskMaxPrice: scenario.ultraLowRiskMaxPrice,
        lowRiskMode: state.purchaseMode === "low-risk",
        maxCapitalShare: state.maxCapitalShare,
      });
      const oldLimit = floorToStep(oldCaps.finalMaxPrice, decisionModel.capRoundingStep(oldCaps.finalMaxPrice));
      const newLimit = Number(scenario.theoreticalFinalMaxPrice || 0);
      const operationalLimit = Number(scenario.finalMaxPrice || 0);
      const difference = newLimit - oldLimit;
      const changeRate = oldLimit > 0 ? difference / oldLimit * 100 : newLimit > 0 ? 100 : 0;
      const riskReasons = [];
      if (Number(card.overallAssessment?.exitLiquidity || 0) < 30) riskReasons.push("売却しやすさ30点未満");
      const managedDowntrend = card.futurePriceForecast?.demandSupplyClass === "高需要／供給多"
        && Number(card.supplyStress?.price) > 0 && stressCap > 0;
      if (Number(card.overallAssessment?.marketStability || 0) < 30 && !managedDowntrend) riskReasons.push("価格安定性30点未満");
      if (Number(card.overallAssessment?.supplyRisk || 0) < 30) riskReasons.push("供給リスク耐性30点未満");
      if (Number(card.overallAssessment?.futurePrice || 0) < 30) riskReasons.push("将来価格評価30点未満");
      const buybackAdopted = scenario.exitPolicy?.adoptedPolicy === "buyback" && scenario.buybackExit?.usable;
      const purchasePrice = Number(card.currentStoreOffer?.value || card.price || 0);
      const oldEconomics = buybackAdopted
        ? decisionModel.economicsFromExpectedSale({ purchasePrice, fee: state.fee, expectedSale: scenario.buybackExit.scenarios.stress.expectedSale, lockDays: state.lockDays })
        : (card.currentStoreOffer ? scenario.economicsScenarios?.storeOffer?.centralForecast : scenario.economicsScenarios?.currentPurchase?.centralForecast);
      const newEconomics = buybackAdopted
        ? decisionModel.economicsFromExpectedSale({ purchasePrice, fee: state.fee, expectedSale: scenario.buybackExit.scenarios.central.expectedSale, lockDays: state.lockDays })
        : oldEconomics;
      const commonDecisionInput = {
        capital: card.buyLimits.capital,
        stressBreakEvenMaxPrice: stressCap,
        ultraLowRiskMaxPrice: scenario.ultraLowRiskMaxPrice,
        lowRiskMode: state.purchaseMode === "low-risk",
        qualityScore: card.overallAssessment?.score,
        requiresManualReview: card.dataQuality?.manualReview,
        manualReviewReasons: card.dataQuality?.manualReviewReasons,
        dataShortageReasons: card.dataQuality?.dataShortageReasons,
        riskEligible: riskReasons.length === 0,
        riskReasons,
        minExpectedProfit: state.minExpectedProfit,
        minExpectedRoi: state.minExpectedRoi,
        minAnnualEfficiency: state.minAnnualEfficiency,
        maxCapitalShare: state.maxCapitalShare,
      };
      const oldDecision = oldEconomics && decisionModel.purchaseDecision({ ...commonDecisionInput, economics: oldEconomics, economicMaxPrice: oldNormal, operationalMaxPrice: oldLimit });
      const newDecision = newEconomics && decisionModel.purchaseDecision({ ...commonDecisionInput, economics: newEconomics, economicMaxPrice: scenario.economicMaxPrice, operationalMaxPrice: newLimit });
      const oldVerdict = String(oldDecision?.verdict || "未判定");
      const newVerdict = String(newDecision?.verdict || "未判定");
      const adoptedBuyback = scenario.exitPolicy?.adoptedPolicy === "buyback" && scenario.buybackEconomics;
      const centralEconomics = adoptedBuyback
        ? scenario.buybackEconomics.operationalLimit?.centralForecast
        : scenario.economicsScenarios?.operationalLimit?.centralForecast;
      const stressEconomics = adoptedBuyback
        ? scenario.buybackEconomics.operationalLimit?.supplyStress
        : scenario.economicsScenarios?.operationalLimit?.supplyStress;
      const marketCentralEconomics = adoptedBuyback
        ? scenario.buybackEconomics.currentPurchase?.centralForecast
        : scenario.economicsScenarios?.currentPurchase?.centralForecast;
      const marketStressEconomics = adoptedBuyback
        ? scenario.buybackEconomics.currentPurchase?.supplyStress
        : scenario.economicsScenarios?.currentPurchase?.supplyStress;
      const lowerGradeNet = Number(decisionModel.lowerGradePriceAt(scenario.modelInput?.assumptions, card.psa10) || 0)
        * Math.max(0, 1 - Number(state.saleFeeRate || 0) / 100)
        - Number(state.saleExtraCost || 0);
      const psa9Profit = lowerGradeNet - operationalLimit - Number(state.fee || 0);
      const marketPsa9Profit = lowerGradeNet - Number(card.price || 0) - Number(state.fee || 0);
      const reasons = [];
      if (difference !== 0) reasons.push("同一データで買取店出口を中央予測と供給ストレスへ分離");
      if (operationalLimit !== newLimit) reasons.push(scenario.operationalLimit?.reason || "平滑化");
      if (oldVerdict !== newVerdict) reasons.push(`判定 ${oldVerdict}→${newVerdict}`);
      if (!reasons.length) reasons.push("上限・判定とも変更なし");
      return {
        cardId: String(card.id),
        cardName: card.name,
        oldLimit,
        newLimit,
        newOperationalLimit: operationalLimit,
        marketPurchasePrice: Number(card.price || 0),
        capitalMaxPrice: Number(scenario.capitalMaxPrice || 0),
        centralTargetMaxPrice: Number(scenario.normalMaxPrice || 0),
        stressBreakEvenMaxPrice: stressCap,
        hitRatePct: Number(scenario.hitRate || 0),
        hitRateSource: scenario.assumptions?.hitRateSource || "未取得",
        lowerGradeSource: scenario.lowerGradeSource || "未取得",
        exitPolicy: scenario.exitPolicy?.label || "未取得",
        difference,
        changeRatePct: changeRate,
        oldLimitingFactor: factorLabel(oldCaps.limitingFactor),
        newLimitingFactor: factorLabel(scenario.baseLimitingFactor || scenario.limitingFactor),
        operationalLimitingFactor: factorLabel(scenario.limitingFactor),
        centralExpectedProfit: Number.isFinite(centralEconomics?.expectedProfit) ? Math.round(centralEconomics.expectedProfit) : null,
        supplyStressExpectedProfit: Number.isFinite(stressEconomics?.expectedProfit) ? Math.round(stressEconomics.expectedProfit) : null,
        psa9Profit: Number.isFinite(psa9Profit) ? Math.round(psa9Profit) : null,
        marketCentralExpectedProfit: Number.isFinite(marketCentralEconomics?.expectedProfit) ? Math.round(marketCentralEconomics.expectedProfit) : null,
        marketStressExpectedProfit: Number.isFinite(marketStressEconomics?.expectedProfit) ? Math.round(marketStressEconomics.expectedProfit) : null,
        marketPsa9Profit: Number.isFinite(marketPsa9Profit) ? Math.round(marketPsa9Profit) : null,
        oldVerdict,
        newVerdict,
        currentDisplayedVerdict: String(card.purchaseDecision?.verdict || "未判定"),
        decisionChangeReason: reasons.join(" / "),
      };
    })
    .sort((left, right) => Math.abs(right.changeRatePct) - Math.abs(left.changeRatePct) || Math.abs(right.difference) - Math.abs(left.difference));
  const verdictChanges = rows.reduce((summary, row) => {
    const key = `${row.oldVerdict}→${row.newVerdict}`;
    if (row.oldVerdict !== row.newVerdict) summary[key] = (summary[key] || 0) + 1;
    return summary;
  }, {});
  return {
    generatedAt: new Date().toISOString(),
    modelVersion: decisionModel.MODEL_VERSION,
    scope: "分析可能カード・同一最新データで旧式と新式を再計算",
    settings: operationalSettings(),
    analyzedCards: rows.length,
    changedLimits: rows.filter((row) => row.difference !== 0).length,
    changedVerdicts: rows.filter((row) => row.oldVerdict !== row.newVerdict).length,
    verdictChanges,
    rows,
  };
}

function renderLimitModelAudit(audit) {
  if (!els.limitModelAudit || !audit) return;
  const signed = (value) => Number.isFinite(value)
    ? `${value > 0 ? "+" : value < 0 ? "-" : ""}¥${fmt.format(Math.abs(Math.round(value)))}`
    : "未算出";
  const rows = audit.rows.slice(0, 60);
  els.limitModelAudit.innerHTML = `
    <script id="limitAuditJson" type="application/json">${JSON.stringify(audit).replace(/<\/script/gi, "<\\/script")}</script>
    <div class="limit-audit-summary"><span><b>モデル</b>${escapeHtml(audit.modelVersion)}</span><span><b>監査対象</b>${fmt.format(audit.analyzedCards)}枚</span><span><b>上限変更</b>${fmt.format(audit.changedLimits)}枚</span><span><b>判定変更</b>${fmt.format(audit.changedVerdicts)}枚</span><span><b>判定内訳</b>${escapeHtml(Object.entries(audit.verdictChanges).map(([key, value]) => `${key} ${value}件`).join(" / ") || "変更なし")}</span></div>
    <div class="limit-audit-actions"><button id="downloadLimitAudit" type="button" class="secondary-button">全件監査JSONを保存</button><a class="secondary-button" href="./data/purchase-limit-model-audit.json" target="_blank" rel="noreferrer">公開監査JSONを開く</a></div>
    <div class="backtest-table-wrap"><table class="backtest-table compact"><thead><tr><th>カード</th><th>相場仕入れ・中央／ストレス／PSA9損益</th><th>採算・ストレス・資金・運用上限</th><th>旧→新理論上限</th><th>制限要因・判定</th></tr></thead><tbody>${rows.map((row) => `<tr><th>${escapeHtml(row.cardName)}</th><td>¥${fmt.format(row.marketPurchasePrice)}で仕入れ<small>${signed(row.marketCentralExpectedProfit)} / ${signed(row.marketStressExpectedProfit)} / ${signed(row.marketPsa9Profit)}</small></td><td>¥${fmt.format(row.centralTargetMaxPrice)} / ¥${fmt.format(row.stressBreakEvenMaxPrice)} / ¥${fmt.format(row.capitalMaxPrice)} / ¥${fmt.format(row.newOperationalLimit)}<small>${escapeHtml(row.hitRateSource)} ${row.hitRatePct.toFixed(1)}% / ${escapeHtml(row.lowerGradeSource)}</small></td><td>¥${fmt.format(row.oldLimit)} → ¥${fmt.format(row.newLimit)}<small>${signed(row.difference)} / ${row.changeRatePct >= 0 ? "+" : ""}${row.changeRatePct.toFixed(1)}%</small></td><td>${escapeHtml(row.oldLimitingFactor)} → ${escapeHtml(row.newLimitingFactor)}<small>${escapeHtml(row.oldVerdict)} → ${escapeHtml(row.newVerdict)} / ${escapeHtml(row.decisionChangeReason)}</small></td></tr>`).join("")}</tbody></table></div>
    <small>旧・新理論上限は同じ最新データと設定で計算式だけを比較した参考値です。運用上限はブラウザの保存履歴による平滑化を含みます。判定変更も理論上限での再評価です。損益は運用上限で購入した場合。表示は変化率上位60件、JSONは全件です。</small>`;
  document.getElementById("downloadLimitAudit")?.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `purchase-limit-model-audit-${String(audit.generatedAt).slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }, { once: true });
}

function computedSearchDiagnosticReasons(card) {
    const diagnosticReasons = [];
    if (card.forecastPeriodMismatch) diagnosticReasons.push("期間不一致・返却時試算不可（参考探索のみ）");
    if (card.catalogCompletion?.s !== "分析可能") diagnosticReasons.push("データ不足");
    if (["見送り", "要確認"].includes(card.purchaseDecision?.verdict) || card.goConfidence === "GO・高リスク") diagnosticReasons.push("見送り／高リスク");
    const searchEconomics = searchProfitView(card).economics;
    if ((state.minExpectedProfitFilter != null && (!Number.isFinite(searchEconomics?.expectedProfit) || searchEconomics.expectedProfit < state.minExpectedProfitFilter))
      || (state.minExpectedRoiFilter != null && (!Number.isFinite(searchEconomics?.expectedRoi) || searchEconomics.expectedRoi < state.minExpectedRoiFilter))) diagnosticReasons.push("利益条件未達（選択した計算基準）");
    const diagnosticPrice = referenceSearchEnabled()?referenceBuyView(card).value:Number(card.currentStoreOffer?.value || card.price || 0);
    if (Number(card.buyLimits?.clean?.finalMaxPrice) > 0 && diagnosticPrice > Number(card.buyLimits.clean.finalMaxPrice)) diagnosticReasons.push("現在価格が上限超過");
    if (!diagnosticReasons.length) diagnosticReasons.push("表示範囲外（現在の絞り込み条件）");
    return [...new Set(diagnosticReasons)];
}
function prepareCalculatedCards(cards) {
  const calculated = cards.map(calc);
  calculated.forEach((card) => { card.catalogCompletion = state.catalogCompletion?.cards?.[card.id] || null; });
  marketModel.applyStoreDemandRelativeRanking(calculated, { strongShare: 0.3 });
  const roiByPsaPriceBand = new Map();
  const psaTxByPriceBand = new Map();
  calculated.forEach((card) => {
    const key = psaPriceBand(card.psa10).key;
    if (Number.isFinite(card.psaTx30d) && card.psaTx30d > 0) {
      if (!psaTxByPriceBand.has(key)) psaTxByPriceBand.set(key, []);
      psaTxByPriceBand.get(key).push(card.psaTx30d);
    }
    const crediblePeer = Number.isFinite(card.roi)
      && card.psaTx30d >= 5
      && card.saleTx30d >= 3
      && card.price > 0
      && card.psa10 > card.price
      && card.roi >= -50
      && card.roi <= 300;
    if (!crediblePeer) return;
    if (!roiByPsaPriceBand.has(key)) roiByPsaPriceBand.set(key, []);
    roiByPsaPriceBand.get(key).push(card.roi);
  });
  const medianRoiByPsaPriceBand = new Map(
    [...roiByPsaPriceBand].map(([key, values]) => [key, median(values)])
  );
  const psaTxMedianByPriceBand = new Map(
    [...psaTxByPriceBand].map(([key, values]) => [key, median(values)])
  );
  calculated.forEach((card) => {
    card.psaTxPeerMedian = psaTxMedianByPriceBand.get(psaPriceBand(card.psa10).key) ?? null;
    const roiPeers = roiByPsaPriceBand.get(psaPriceBand(card.psa10).key) || [];
    card.roiPeerCount = roiPeers.length;
    card.roiPeerMedian = medianRoiByPsaPriceBand.get(psaPriceBand(card.psa10).key) ?? null;
    card.overallAssessment = buildOverallAssessment(card, card.official, combineShopStock(state.cardrushStock[card.id], state.hareruya2Stock[card.id], state.yuyuteiStock[card.id]));
    finalizeCardDecision(card);
    applyGoConfidence(card);
    Object.defineProperty(card,'searchDiagnosticReasons',{enumerable:true,configurable:true,get(){return computedSearchDiagnosticReasons(card);}});
  });
  return calculated;
}

function cardSearchExclusions(card, {mode = state.purchaseMode,diagnostic=true,efficiency=true} = {}) {
  return renderValue(card, `exclusions:${mode}:${diagnostic}:${efficiency}`, () => {
    const reasons=computeCardSearchExclusions(card,{mode,diagnostic,efficiency});
    if(!(diagnostic&&normalize(state.q)&&state.diagnosticSearch))reasons.push(...verifiedListingExclusions(card));
    return storeWideExclusions(card,reasons,mode);
  });
}
// Yes or no only. In サイト基準 a card outside the preset always keeps プリセット条件, which 店頭向け cannot lift,
// so its remaining reasons (most of the work, for most cards) are left until something shows them.
function passesCardSearch(card) {
  if (state.purchaseMode === 'combined' && !(state.diagnosticSearch && normalize(state.q)) && !presetQualifications(card).combined) {
    storeWideRescued.delete(card);
    return false;
  }
  return cardSearchExclusions(card).length === 0;
}
// 店頭向け (owner decision 2026-12-07): widen the search, not the purchase price. With the switch on, a card within
// operational cap +20% whose only failures are price-dependent conditions is checked again as if bought at the
// operational cap, with the same thresholds. It is listed when every such condition passes at that price. The
// buy line stays the operational cap; caps, GO and the protected calculations are not changed.
const STORE_WIDE_PRICE_REASONS = new Set(['利益条件','単体年換算資金効率条件','仕入れ余裕率条件','国内PSA9比率','現在買える状態A価格範囲','参考買値の価格範囲','購入価格比較・上限以上（同額含む）']);
const storeWideRescued = new WeakSet();
function storeWideAtCap(base, cut) {
  // Lowering the buy price by `cut` adds it to profit and removes it from the money put in.
  if (!Number.isFinite(base?.profit) || !Number.isFinite(base?.investment) || !(base.investment - cut > 0)) return null;
  const profit = base.profit + cut, investment = base.investment - cut, roi = profit / investment * 100;
  return {profit, investment, roi, annual: Number.isFinite(base.days) && base.days > 0 ? roi * 365 / base.days : null};
}
function storeWideExclusions(card, reasons, mode = state.purchaseMode, now = Date.now()) {
  storeWideRescued.delete(card);
  if (!state.storeNearCap || !reasons.length || mode === 'current-market' || mode === 'snkr-raw') return reasons;
  if (!reasons.every(reason => STORE_WIDE_PRICE_REASONS.has(reason))) return reasons;
  const near = storeNearCapView(card, now);
  if (!near.near || !(near.cap > 0)) return reasons;
  const cap = near.cap, profitView = searchProfitView(card, mode);
  const buy = Number(profitView.purchasePrice), cut = Number.isFinite(buy) ? Math.max(0, buy - cap) : null;
  if (cut == null) return reasons;
  const e = cardEfficiency(card, now, mode);
  const eBuy = Number(e.purchasePrice);
  const atCap = Number.isFinite(eBuy) ? storeWideAtCap(e, Math.max(0, eBuy - cap)) : null;
  const pe = profitView.economics;
  const profitAtCap = storeWideAtCap({profit: pe?.expectedProfit, investment: Number.isFinite(pe?.investment) ? pe.investment : buy + state.fee}, cut);
  const fails = [];
  // Profit conditions: same thresholds at the cap price. Stress conditions are already measured at the limit.
  const psa10Roi = Number.isFinite(profitView.psa10Profit) && profitAtCap ? (profitView.psa10Profit + cut) / profitAtCap.investment * 100 : null;
  if (specifiedFilterEnabled(mode,'roiInput') && state.minRoi != null && !(psa10Roi >= state.minRoi)) fails.push('利益条件');
  if (specifiedFilterEnabled(mode,'expectedRoiFilterInput') && state.minExpectedRoiFilter != null && !(profitAtCap?.roi >= state.minExpectedRoiFilter)) fails.push('利益条件');
  if (specifiedFilterEnabled(mode,'expectedProfitFilterInput') && state.minExpectedProfitFilter != null && !(profitAtCap?.profit >= state.minExpectedProfitFilter)) fails.push('利益条件');
  const stress = card.buyLimits?.clean?.supplyStressAtFinal;
  if (specifiedFilterEnabled(mode,'stressExpectedRoiFilterInput') && state.minStressExpectedRoiFilter != null && !(stress?.expectedRoi >= state.minStressExpectedRoiFilter)) fails.push('利益条件');
  if (specifiedFilterEnabled(mode,'stressExpectedProfitFilterInput') && state.minStressExpectedProfitFilter != null && !(stress?.expectedProfit >= state.minStressExpectedProfitFilter)) fails.push('利益条件');
  if (state.efficiencyMin != null && efficiencySearchValue(e) != null && !(atCap?.annual >= state.efficiencyMin)) fails.push('単体年換算資金効率条件');
  if (state.efficiencyMin != null && efficiencySearchValue(e) == null) fails.push('単体年換算資金効率条件');
  if (!explorationMetrics.inRange(cap, state.actualPurchaseMin, state.actualPurchaseMax)) fails.push('現在買える状態A価格範囲');
  const display = stockWatchFilterPrice(card, now);
  if ((state.purchaseHeadroomMin != null || state.purchaseHeadroomMax != null) && !explorationMetrics.inRange(explorationMetrics.percent(display.cap, cap), state.purchaseHeadroomMin, state.purchaseHeadroomMax)) fails.push('仕入れ余裕率条件');
  if (state.purchaseBelowCurrentCap && !(Number.isFinite(display.cap) && cap < display.cap)) fails.push('購入価格比較・上限以上（同額含む）');
  if (purchaseRatioModel && !purchaseRatioModel.matches(purchasePsa9Ratio(card, cap, profitView.purchaseKind), state.psa9RatioMin, state.psa9RatioMax, psa9RatioOptions())) fails.push('国内PSA9比率');
  if (fails.length) return reasons;
  storeWideRescued.add(card);
  return [];
}
const verifiedListingFields=['listingCurrentMin','listingCurrentMax','listingMeanMin','listingMeanMax','rawListingCurrentMin','rawListingCurrentMax','rawListingMeanMin','rawListingMeanMax','listingMean200Min','listingMean200Max','rawListingMean200Min','rawListingMean200Max','listingMean75Min','listingMean75Max','rawListingMean75Min','rawListingMean75Max'];
let verifiedListingRequest=null,verifiedListingRevision=null;
function verifiedListingViews(card,now=Date.now()) {
  return explorationMetrics.listingCounts.providerViews(state.verifiedListingReferences,card,{catalogHash:uiDataManifest?.hashes?.['data/pokemon-cards.json'] || state.verifiedListingCatalogHash,now});
}
function verifiedListingView(card,now=Date.now()){return verifiedListingViews(card,now).psa10;}
function verifiedListingSettings() {
  if(!verifiedListingFields.some(key=>Number.isFinite(state[key])&&state[key]>=0))return null;
  return {psa10:{...state,label:'みんトレ掲載PSA10出品数'},raw:{listingCurrentMin:state.rawListingCurrentMin,listingCurrentMax:state.rawListingCurrentMax,listingMeanMin:state.rawListingMeanMin,listingMeanMax:state.rawListingMeanMax,listingMean75Min:state.rawListingMean75Min,listingMean75Max:state.rawListingMean75Max,listingMean200Min:state.rawListingMean200Min,listingMean200Max:state.rawListingMean200Max,label:'みんトレ掲載美品出品数'}};
}
function verifiedListingExclusions(card) {
  const settings=oncePerPass('listing-filter',verifiedListingSettings);
  if(!settings)return [];
  if(!explorationMetrics.listingCounts?.providerViews)return ['みんトレ出品数・計算モジュール読込不成立'];
  if(state.verifiedListingStatus!=='ready')return ['みんトレ出品数・'+(state.verifiedListingStatus==='failed'?'読込失敗':'読込待ち')];
  const views=verifiedListingViews(card),model=explorationMetrics.listingCounts;
  return [...model.reasons(views.psa10,settings.psa10),...model.reasons(views.raw,settings.raw)];
}
function verifiedListingPanel(card,compact=false) {
  const views=verifiedListingViews(card),m=explorationMetrics.listingCounts,status=state.verifiedListingStatus;
  const labels={psa10:'みんトレ掲載PSA10出品数',raw:'みんトレ掲載美品出品数'};
  const rows=Object.entries(labels).map(([key,label])=>{
    const v=views[key],c=v.current;
    const unknown=status==='unrequested'?'詳細で確認':status==='loading'?'読込中':status==='failed'?'読込失敗':v.currentReason||'掲載値未取得';
    const windows=[30,75,200].map(days=>{
      const mean=v['mean'+days];
      return '<small>'+days+'日平均 '+m.text(mean)+(mean?'・'+mean.days+'/'+days+'観測日'+(mean.reference?'・参考':'')
        +(!compact?'／'+escapeHtml(mean.start+'〜'+mean.end)+'／最終確認 '+escapeHtml(formatJstTimestamp(mean.latest)):''):'')+'</small>';
    }).join('');
    const comparable = mean => mean&&{...mean,mean:mean.lower};
    const trend=status==='ready'&&!compact?windowTrendMarkup('出品供給の変化',30,75,comparable(v.mean30),comparable(v.mean75),{maxAgeDays:1}):'';
    return '<div><span>'+label+'</span><strong>'+(c?m.text(c):unknown)+'</strong>'+(c?.stale?'<small class="price-stale">古い掲載確認</small>':'')
      +(status==='unrequested'?'':windows)+trend+(!compact?'<small>掲載値確認 '+escapeHtml(cardDate(c?.at||v.lastObserved?.at))+'／元更新日時 '+escapeHtml(cardDate(c?.sourceUpdatedAt))+'</small>':'')+'</div>';
  }).join('');
  return '<div class="snkr-listing-panel mintore-listings">'+rows+'</div>'+(!compact?'<small><a href="https://toreca-souba.com/cards/'+encodeURIComponent(card.sourceId||card.id)+'" target="_blank" rel="noreferrer">トレカ相場の出品欄</a>。現在の状態別出品欄に対応する掲載件数。美品は傷なし・現在価格の根拠があるものだけ。出品件数とカード枚数・取引件数・POPは別です。上限付き表示は「以上」を保持。元値の更新日時は未提供で、確認日時や成約日時へ置換しません。需要・GOへの追加採用なし。</small>':'');
}
function verifiedListingCsvFields(card) {
  const views=verifiedListingViews(card);return [...['psa10','raw'].flatMap(key=>{const v=views[key];return [v.current?.lower??'',v.current?.exact??'',v.current?.at||'',v.current?.sourceUpdatedAt||'',v.currentReason||'',v.mean30?.lower??'',v.mean30?.exact??'',v.mean30?.days??'',v.mean30?.start||'',v.mean30?.end||''];}),...[200,75].flatMap(days=>['psa10','raw'].flatMap(key=>{const m=views[key]['mean'+days];return[m?.lower??'',m?.exact??'',m?.days??'',m?.start||'',m?.end||''];})),...verifiedListingFields.map(key=>state[key]??''),state.verifiedListingStatus];
}
function windowTrendMarkup(label, shortDays, longDays, short, long, options) {
  const value = explorationMetrics.listingCounts.compareNestedWindows(short,long,options);
  return '<small><b>'+escapeHtml(label)+' '+shortDays+'日÷'+longDays+'日</b> <span class="buyback-ratio '+value.tone+'">'
    +(value.ratio===null?'判断材料不足／'+escapeHtml(value.reason):value.ratio.toFixed(3)+'倍・'+value.label+(value.reference?'（部分期間の参考）':''))
    +'</span>／'+(short?.days??'—')+'・'+(long?.days??'—')+'観測日'
    +(short?.start&&long?.start?'／'+escapeHtml(short.start+'〜'+short.end+'・'+long.start+'〜'+long.end)+'／最終 '+escapeHtml(cardDate(long.latest)):'')+'</small>';
}
function pairedPriceTrendMarkup(trend,id) {
  const card=state.cards.find(row=>row.id===id);
  if (!trend||!card||card.identityReviewRequired||card.identityKey!==trend.identityKey) return '<small>価格傾向は同一仕様の確認済み原票を蓄積中です。</small>';
  const windowFor=(field,days)=>{
    const row=trend.windows?.[field]?.[days];
    return row&&{mean:row[0],days:row[1],start:row[2],end:row[3],latest:row[4],reference:row[1]<days};
  };
  return '<details><summary>国内PSA10・素体の価格傾向</summary>'
    +['psa10','raw'].map(field=>[[30,75],[7,30],[75,200]].map(([short,long])=>
      windowTrendMarkup(field==='psa10'?'PSA10集計価格':'みんトレ美品参考価格',short,long,windowFor(field,short),windowFor(field,long))).join('')).join('')
    +'<small>集計基準 '+escapeHtml(trend.asOf)+'</small></details>';
}
async function renderPsaVerifiedSpec(details) {
  const target = details.querySelector('[data-psa-verified-spec]');
  if (!target || target.dataset.loaded) return;
  const card = state.cards.find(row => String(row.id) === details.dataset.cardDetail);
  const payload = await fetchJsonMaybe('./data/psa-verified-spec-links.json',{affectsCalculation:false});
  if (!target.isConnected) return;
  if (payload?.version !== 1) {
    target.textContent = 'PSA個別ページ対応表を取得できません';
    return;
  }
  target.dataset.loaded = '1';
  const row = payload.cards?.[card?.id];
  if (!row || card.identityReviewRequired || card.language !== 'ja' || row.identityKey !== card.identityKey) return;
  let url;
  try { url = new URL(row.specUrl); } catch { return; }
  if (url.origin !== 'https://www.psacard.com' || !/^\/(?:ja-JP\/)?spec\/psa\/\d+$/.test(url.pathname)) return;
  const link = document.createElement('a');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'PSA公式の個別ページ（ログインが必要な場合あり）';
  target.replaceChildren(link);
}
async function ensureVerifiedListingReferences(cards,force=false) {
  if(!force&&!verifiedListingFields.some(key=>state[key]!=null)&&!document.querySelector('[data-card-detail][open] [data-verified-listings]'))return;
  const revision=uiDataManifest?.revision||'legacy';
  if(verifiedListingRevision!==revision){verifiedListingRevision=revision;verifiedListingRequest=null;state.verifiedListingReferences=null;state.verifiedListingStatus='unrequested';}
  const started = !verifiedListingRequest;
  if(started){state.verifiedListingStatus='loading';verifiedListingRequest=fetchJsonMaybe('./data/mintore-listing-summary.json',{detail:true,affectsCalculation:false}).then(data=>{
    if(![1,2,3].includes(data?.version)||data.source!=='MINTORE'||data.scope!=='provider-listed-psa10-and-clean-v1'||data.catalogHash!==uiDataManifest?.hashes?.['data/pokemon-cards.json']||!data.cards||Array.isArray(data.cards))throw Error('みんトレ出品数・カード原票の版不一致');
    if(verifiedListingRevision===revision){state.verifiedListingReferences=data;state.verifiedListingStatus='ready';}
  }).catch(error=>{if(verifiedListingRevision===revision){state.verifiedListingStatus='failed';if(verifiedListingFields.some(key=>state[key]!=null))failSearch(error);}});}
  await verifiedListingRequest;
  if(verifiedListingRevision!==revision)return;
  if(verifiedListingFields.some(key=>state[key]!=null)){
    if(started&&state.verifiedListingStatus==='ready')render();
    return;
  }
  const byId=new Map(cards.map(c=>[c.id,c]));
  for(const el of document.querySelectorAll('[data-verified-listings]')){const card=byId.get(el.dataset.verifiedListings);if(card)window.KeyedCardRenderer.replaceContent(el,verifiedListingPanel(card,el.dataset.listingCompact==='true'));}
}
function observationSearchExclusions(card) {
  return renderValue(card,'observation-exclusions',()=>explorationMetrics.observationExclusions(state.psa10PeriodSummary,card,state));
}
function specifiedDataExclusions(card) {
  const reasons=[];
  if (state.catalogCompletion?.cards?.[card.id]?.s !== '分析可能') reasons.push('分析データ不足');
  if (card.identityReviewRequired || state.psaSpecificationHeld?.[card.id]) reasons.push('仕様確認待ち');
  if ((card.priceAggregation?.comparison || card.priceAggregation)?.conflicted || card.priceIntegrity?.disputed || decisionModel.hasBlockingDataAnomaly(card.dataQuality)) reasons.push('価格対立・根拠確認待ち');
  const priceNeeded=state.minPsa10>0 || specifiedFilterEnabled('specified','psaMaxInput') && state.maxPsa10!=null
    || [['roiInput','minRoi'],['expectedRoiFilterInput','minExpectedRoiFilter'],['expectedProfitFilterInput','minExpectedProfitFilter']].some(([id,field])=>specifiedFilterEnabled('specified',id)&&state[field]!=null)
    || explorationFields.some(([param,field])=>param.startsWith('obs')&&state[field]!=null);
  if(priceNeeded) {
    const source=state.updateStatus?.sources?.toreca;
    const confirmedAt=Object.hasOwn(card,'psa10ObservedAt')?card.psa10ObservedAt:source?.date===String(state.sourceUpdates.toreca||'').slice(0,10)?source.lastSuccessAt||state.sourceUpdates.toreca:state.sourceUpdates.toreca;
    const time=Date.parse(confirmedAt||'');
    if(!(Number.isFinite(card.psa10)&&card.psa10>0))reasons.push('PSA10価格未取得');
    if(!Number.isFinite(time)||time>Date.now()||Date.now()-time>30*3600000)reasons.push('PSA10相場の期限切れ・確認日時不足');
  }
  const ranges=[['saleTx30d',state.minSaleTx,state.maxSaleTx],['saleTx7d',state.minSaleTx7,state.maxSaleTx7],['psaTx30d',state.minPsaTx,state.maxPsaTx],['psaTx7d',state.minPsaTx7,state.maxPsaTx7],['buyback7',state.minBuyback7,state.maxBuyback7],['buyback30',state.minBuyback30,state.maxBuyback30],['buyback90',state.minBuyback90,state.maxBuyback90],['buybackShops',state.minBuybackShops,null]];
  for (const [field,min,max] of ranges) if (((min>0 && (field!=='saleTx30d' || specifiedFilterEnabled('specified','saleTxMinInput'))) || max!=null) && !Number.isFinite(card[field])) reasons.push('取引・掲載件数未取得');
  return reasons;
}
function specifiedFilterEnabled(mode,id) {
  return mode !== 'specified' || !state.specifiedImplicitInputs?.includes(id);
}
function candidateStockPolicy() {
  return state.formalCandidateStockWatch ?? state.stockWatchReference;
}
function candidateMedianEvidence(card, now) {
  return candidateStockPolicy() && explorationMetrics.candidateMedian
    ? explorationMetrics.candidateMedian(card, now) : explorationMetrics.referenceMedian(card, now);
}
function stockWatchFilterPrice(card, now = Date.now()) {
  const actual = purchaseExploration(card, now);
  if (!(state.stockWatchReference || candidateStockPolicy()) || explorationMetrics.offerPrice(card.currentStoreOffer, now) !== null) return actual;
  const median = candidateMedianEvidence(card, now);
  if (median.independent < 2 || !Number.isFinite(median.value) || median.value <= 0) return actual;
  return {...actual,price:median.value,headroom:explorationMetrics.percent(actual.cap,median.value),stockWatch:true};
}
// 店頭向け (owner decision 2026-12-07): keep cards whose current price is at most 20% over the operational cap,
// the price a 10-20% shop sale can bring under the cap. Shop price when in stock, else the reference median
// (marked). Display filter only: caps, GO and calculations are unchanged.
const STORE_NEAR_CAP_PCT = 20;
function storeNearCapView(card, now = Date.now()) {
  const cap = Number(card.buyLimits?.clean?.finalMaxPrice);
  if (!(cap > 0)) return {cap: null, price: null, reason: '店頭向け・運用上限なし'};
  let price = explorationMetrics.offerPrice(card.currentStoreOffer, now), reference = false;
  if (price == null) {
    const median = candidateMedianEvidence(card, now);
    if (median.independent >= 2 && Number.isFinite(median.value) && median.value > 0) { price = median.value; reference = true; }
  }
  if (price == null) return {cap, price: null, reason: '店頭向け・比べる値段なし'};
  const near = price <= cap * (1 + STORE_NEAR_CAP_PCT / 100);
  return {cap, price, reference, needOff: Math.max(0, 1 - cap / price), near, reason: near ? null : '店頭向け・運用上限+' + STORE_NEAR_CAP_PCT + '%超'};
}
function storeNearCapBadge(card) {
  if (!state.storeNearCap) return '';
  const v = storeNearCapView(card);
  if (v.price == null) return '';
  return (v.needOff > 0 ? (v.reference ? '参考相場' : '通販') + 'から' + Math.round(v.needOff * 100) + '%引きで運用上限' : (v.reference ? '参考相場' : '通販') + 'でも運用上限以下')
    + '（¥' + fmt.format(Math.round(v.cap)) + '以下なら仕入れ可）'
    + (storeWideRescued.has(card) ? '・今の値段では条件外、運用上限で買えば条件内' : '');
}
function candidateSoldOutBasis(card, efficiency = cardEfficiency(card), now = Date.now()) {
  if (!candidateStockPolicy()) return null;
  const stockWatch = stockWatchFilterPrice(card, now);
  const median = efficiency.medianEvidence?.soldOutRows?.length ? efficiency.medianEvidence
    : stockWatch.stockWatch || state.storeNearCap && !explorationMetrics.offerPrice(card.currentStoreOffer, now)
      ? candidateMedianEvidence(card, now) : null;
  if (!median?.soldOutRows?.length) return null;
  return {value:median.value, rows:median.soldOutRows,
    onlineUnavailable:explorationMetrics.offerPrice(card.currentStoreOffer, now) === null,
    storeCap:threeLineLimits(card).store ?? null};
}
function candidateConditionMargin(card, mode = state.purchaseMode) {
  if (mode === 'snkr-raw' || state.diagnosticSearch && normalize(state.q)) return null;
  const profit = searchProfitView(card, mode), e = cardEfficiency(card, Date.now(), mode);
  const display = stockWatchFilterPrice(card);
  const rescued = storeWideRescued.has(card);
  const cap = rescued ? storeNearCapView(card).cap : null;
  const cut = rescued ? Math.max(0, profit.purchasePrice - cap) : 0;
  const atCap = rescued ? storeWideAtCap(e, Math.max(0, e.purchasePrice - cap)) : null;
  const profitAtCap = rescued ? storeWideAtCap({profit:profit.economics?.expectedProfit,
    investment:profit.economics?.investment ?? profit.purchasePrice + state.fee}, cut) : null;
  const price = rescued ? cap : display.price;
  const ratio = rescued ? purchasePsa9Ratio(card, cap, profit.purchaseKind) : candidatePsa9Ratio(card, profit, mode);
  const values = [];
  const check = (label, value, min, max, zeroScale = null) => {
    if (!Number.isFinite(value)) return;
    if (Number.isFinite(min) && (min !== 0 || zeroScale > 0)) values.push({label, pct:(value-min)/(Math.abs(min)||zeroScale)*100});
    if (Number.isFinite(max) && (max !== 0 || zeroScale > 0)) values.push({label, pct:(max-value)/(Math.abs(max)||zeroScale)*100});
  };
  const applicable = (input, min) => specifiedFilterEnabled(mode, input) ? min : null;
  const current = mode === 'current-market';
  if (!current || state.currentMarketSearchKind === 'purchase' || ['current-cap','current-target'].includes(profit.basis)) {
    check('PSA10利益率', profitAtCap && Number.isFinite(profit.psa10Profit) ? (profit.psa10Profit+cut)/profitAtCap.investment*100 : profit.psa10Roi, applicable('roiInput',state.minRoi), null, 100);
    check('期待利益率', profitAtCap?.roi ?? profit.economics?.expectedRoi, applicable('expectedRoiFilterInput',state.minExpectedRoiFilter), null, 100);
    check('期待利益', profitAtCap?.profit ?? profit.economics?.expectedProfit, applicable('expectedProfitFilterInput',state.minExpectedProfitFilter), null, e.investment);
  }
  if (!current) {
    check('下落時の期待利益率', card.buyLimits?.clean?.supplyStressAtFinal?.expectedRoi, applicable('stressExpectedRoiFilterInput',state.minStressExpectedRoiFilter), null, 100);
    check('下落時の期待利益', card.buyLimits?.clean?.supplyStressAtFinal?.expectedProfit, applicable('stressExpectedProfitFilterInput',state.minStressExpectedProfitFilter), null, e.investment);
  }
  check('年率', atCap?.annual ?? efficiencySearchValue(e), state.efficiencyMin);
  check('購入価格帯', price, state.actualPurchaseMin, state.actualPurchaseMax);
  check('仕入れ余裕率', rescued ? explorationMetrics.percent(display.cap, price) : display.headroom, state.purchaseHeadroomMin, state.purchaseHeadroomMax);
  if (!current || state.currentMarketSearchKind === 'purchase') check('国内PSA9比率', ratio.ratio, state.psa9RatioMin, state.psa9RatioMax);
  check('PSA10価格帯', card.psa10, state.minPsa10, applicable('psaMaxInput',state.maxPsa10));
  check('素体価格帯', referenceSearchEnabled() ? referenceBuyView(card).value : card.price, state.minPrice, state.maxPrice);
  if (state.storeNearCap) {
    const near = storeNearCapView(card);
    check('店頭向け価格', near.price, null, near.cap == null ? null : near.cap * (1 + STORE_NEAR_CAP_PCT/100));
  }
  if (state.purchaseBelowCurrentCap) check('購入上限', rescued ? price : explorationMetrics.offerPrice(card.currentStoreOffer), null, display.cap);
  if (!current) check('購入上限の相場比', decisionModel.purchaseLimitMarketRatio(card.buyLimits?.clean?.maxPrice, card.price),
    applicable('purchaseLimitRatioMinInput',state.minPurchaseLimitRatio));
  if (state.verifiedListingStatus === 'ready' && verifiedListingFields.some(key=>state[key]!=null)) {
    const views = verifiedListingViews(card);
    for (const [label, view, prefix] of [['PSA10出品数',views.psa10,'listing'],['美品出品数',views.raw,'rawListing']]) {
      for (const [key, param] of [['current','Current'],['mean30','Mean'],['mean75','Mean75'],['mean200','Mean200']]) {
        check(label, view[key]?.lower, state[prefix+param+'Min'], null, 1);
        check(label, view[key]?.upper, null, state[prefix+param+'Max'], 1);
      }
    }
  }
  if (state.buyback75RatioMin != null || state.buybackMeanMin != null) {
    const support=explorationMetrics.buybackSearch(cardBuybackSupport(card),state);
    check('75日平均買取倍率', support.periods[75]?.mean, state.buyback75RatioMin);
    check('平均買取倍率', support.mean, state.buybackMeanMin);
  }
  return values.filter(row => row.pct >= -1e-8).sort((a,b) => a.pct-b.pct)[0] || null;
}
function candidatePsa9Ratio(card, profit, mode) {
  if (mode === 'current-market' || state.calculationBuyMode === 'median') {
    return profit.purchasePrice == null ? {ratio:null} : purchasePsa9Ratio(card,profit.purchasePrice,profit.purchaseKind);
  }
  return referenceSearchEnabled() ? purchasePsa9Ratio(card,referenceBuyView(card).value,'reference-min') : purchasePsa9Ratio(card);
}
function stockWatchBadge(card) {
  const filtersActive = [state.actualPurchaseMin,state.actualPurchaseMax,state.purchaseHeadroomMin,state.purchaseHeadroomMax].some(n=>n != null);
  return filtersActive && stockWatchFilterPrice(card).stockWatch ? "在庫なし・今は買えない" : '';
}
function computeCardSearchExclusions(card, {mode = state.purchaseMode,diagnostic=true,efficiency=true,ignoreCap=false} = {}, searchBounds = state) {
  const reasons = [];
  const currentMode = mode === "current-market";
  const normalizedQuery = normalize(state.q);
  const compactQuery = compactSearch(state.q);
  if (diagnostic && normalizedQuery && state.diagnosticSearch) {
    const haystack = normalize(`${card.name} ${card.model} ${card.id}`);
    const compactHaystack = compactSearch(`${card.name} ${card.model} ${card.id}`);
    return haystack.includes(normalizedQuery) || compactHaystack.includes(compactQuery) || searchIndexModel?.matchesCard(card,state.q) ? [] : ['名称検索'];
  }
  if (mode === 'specified') reasons.push(...specifiedDataExclusions(card));
  const profitView = searchProfitView(card, mode);
  const capBasis = ['limit', 'current-cap', 'current-target'].includes(profitView.basis);
  if (efficiency && searchBounds.efficiencyMin != null && mode !== 'snkr-raw') {
    const efficiency = cardEfficiency(card,Date.now(),mode);
    if (!(ignoreCap && efficiency.capBasis) && !explorationMetrics.inRange(efficiencySearchValue(efficiency),searchBounds.efficiencyMin,null)) reasons.push(efficiency.observation?.reference && !state.observationIncludeReference ? '単体資金効率・観測不足の参考平均を対象外' : efficiency.calculationState === 'reference' && !state.efficiencyIncludeReference ? '単体資金効率・参考値を検索対象外' : Number.isFinite(efficiency.annual) ? '単体年換算資金効率条件' : '単体資金効率算出不可・'+(efficiency.reason || 'データ不足'));
  }
  reasons.push(...observationSearchExclusions(card));
  const psa9GuideReason = psa9GuideExclusion(card);
  if(psa9GuideReason) reasons.push(psa9GuideReason);
  const extraBuybackReason = buybackAdditionalExclusion(card);
  if(extraBuybackReason) reasons.push(extraBuybackReason);
  const buybackReason = buybackHighestExclusion(card);
  if (buybackReason) reasons.push(buybackReason);
      const haystack = normalize(`${card.name} ${card.model} ${card.id}`);
      const compactHaystack = compactSearch(`${card.name} ${card.model} ${card.id}`);
      const completion = card.catalogCompletion;
      if (!releaseYearFilter.matches(card, completion, state.year2020Only, state.includeUnknownYear)) reasons.push("発売年");
      if (normalizedQuery && !(haystack.includes(normalizedQuery) || compactHaystack.includes(compactQuery) || searchIndexModel?.matchesCard(card,state.q))) reasons.push("名称検索");
      if (state.storeNearCap) {
        // No price to compare is not a cap reason, so it also applies when the cap is ignored (diagnostic search).
        const near = storeNearCapView(card);
        if (near.cap != null && near.price == null) reasons.push(near.reason);
        else if (!ignoreCap && near.reason) reasons.push(near.reason);
      }
      if (state.purchaseBelowCurrentCap) {
        const reason = purchaseBelowCurrentCapReason(card);
        if (reason && !(ignoreCap && ['購入価格比較・上限算出不可', '購入価格比較・上限以上（同額含む）'].includes(reason))) reasons.push(reason);
      }
      if (state.actualPurchaseMin != null || state.actualPurchaseMax != null || !ignoreCap && (searchBounds.purchaseHeadroomMin != null || searchBounds.purchaseHeadroomMax != null)) {
        const p = stockWatchFilterPrice(card);
        if (p.price == null) reasons.push(`購入価格条件・${card.purchasePriceStatus?.label || card.purchasePriceStatus?.code || '未取得'}`);
        else if (!explorationMetrics.inRange(p.price,state.actualPurchaseMin,state.actualPurchaseMax)) reasons.push(referenceSearchEnabled()?'参考買値の価格範囲':'現在買える状態A価格範囲');
        if (!ignoreCap && !explorationMetrics.inRange(p.headroom,searchBounds.purchaseHeadroomMin,searchBounds.purchaseHeadroomMax)) reasons.push(p.headroom == null ? '仕入れ余裕率・上限算出不可' : '仕入れ余裕率条件');
      }
      if ([state.postingRate30Min,state.postingShops30Min,state.postingDaysMin,state.postingCoverageMin].some(n=>n != null)) {
        const c = postingCoverage(card);
        for (const [value,minimum,label] of [[c.rate30,state.postingRate30Min,'30日掲載率'],[c.averageShops30,state.postingShops30Min,'30日平均掲載店舗数'],[c.observedDays,state.postingDaysMin,'掲載観測日数'],[c.retrievalCoverage,state.postingCoverageMin,'掲載取得カバー率']]) if (!explorationMetrics.inRange(value,minimum,null)) reasons.push(label + (Number.isFinite(value) ? '条件' : '・未取得'));
      }
      const ratioView = currentMode || state.calculationBuyMode==='median' ? profitView.purchasePrice == null ? {ratio:null,measurementType:"missing"} : purchasePsa9Ratio(card,profitView.purchasePrice,profitView.purchaseKind) : referenceSearchEnabled() ? purchasePsa9Ratio(card,referenceBuyView(card).value,'reference-min') : purchasePsa9Ratio(card);
      if ((!currentMode || state.currentMarketSearchKind === "purchase") && purchaseRatioModel && !purchaseRatioModel.matches(ratioView, searchBounds.psa9RatioMin, searchBounds.psa9RatioMax, psa9RatioOptions())) reasons.push("国内PSA9比率");
      if (!normalizedQuery) {
        if (state.catalogScope === "analysis" && completion?.s !== "分析可能") reasons.push("表示範囲・データ不足");
        if (state.catalogScope === "new" && !completion?.n) reasons.push("表示範囲・データ不足");
        if (state.catalogScope === "recent" && !completion?.rr) reasons.push("表示範囲・データ不足");
        if (state.catalogScope === "relisted" && !completion?.rl) reasons.push("表示範囲・データ不足");
        if (state.catalogScope === "completing" && completion?.s !== "データ補完中") reasons.push("表示範囲・データ不足");
        if (state.catalogScope === "shortage" && completion?.s !== "データ不足") reasons.push("表示範囲・データ不足");
      }
      // 素体流しはPSA提出判断と独立させる。PSA価格・PSA判定の欠損で候補を落とさない。
      if (mode === "snkr-raw") return snkrRawMatchesFilters(card) ? reasons : [...reasons, "素体流し条件"];
      if (state.dropGuard === "a" || state.dropGuard === "b") {
        const reason = dropGuardExclusion(card, profitView);
        if (reason) reasons.push(reason);
      }
      if (!candidateVisibility.isVisible(card, { enabled: state.hideThinDemand, query: state.q, purchaseMode: mode })) reasons.push("プリセット条件");
      if (mode !== 'specified' && !currentMode && !decisionModel.shouldIncludeVerdict(referenceSearchEnabled() && !card.currentStoreOffer ? card.decisionScenarios?.market?.decision?.verdict : card.purchaseDecision?.verdict, state.showSkipped)) reasons.push("見送り非表示");
      if (currentMode) {
        const view = currentMarketView(card);
        if (!view.eligible) reasons.push(...view.reasons);
        if (!ignoreCap && !currentMarketModel?.matchesCap(view,state.currentMarketCapMin)) reasons.push(currentMarketModel.capExclusion(view));
        if (state.currentMarketCapMin != null && state.currentMarketCapMin < 0) reasons.push("現相場上限下限の入力を確認");
      }
      if (state.catalogScope !== "analysis" && mode === "normal") return reasons;
      if (specifiedFilterEnabled(mode,'saleTxMinInput') && card.saleTx30d < state.minSaleTx) reasons.push("取引・掲載件数");
      if (state.maxSaleTx != null && card.saleTx30d > state.maxSaleTx) reasons.push("取引・掲載件数");
      if (card.saleTx7d < state.minSaleTx7) reasons.push("取引・掲載件数");
      if (state.maxSaleTx7 != null && card.saleTx7d > state.maxSaleTx7) reasons.push("取引・掲載件数");
      if (card.psaTx30d < state.minPsaTx) reasons.push("取引・掲載件数");
      if (state.maxPsaTx != null && card.psaTx30d > state.maxPsaTx) reasons.push("取引・掲載件数");
      if (card.psaTx7d < state.minPsaTx7) reasons.push("取引・掲載件数");
      if (state.maxPsaTx7 != null && card.psaTx7d > state.maxPsaTx7) reasons.push("取引・掲載件数");
      if (card.buyback7 === null) {
        if (mode !== 'specified' && (state.minBuyback7 > 0 || state.maxBuyback7 != null)) reasons.push("取引・掲載件数未取得");
      } else {
        if (card.buyback7 < state.minBuyback7) reasons.push("取引・掲載件数");
        if (state.maxBuyback7 != null && card.buyback7 > state.maxBuyback7) reasons.push("取引・掲載件数");
      }
      if (card.buyback30 < state.minBuyback30) reasons.push("取引・掲載件数");
      if (state.maxBuyback30 != null && card.buyback30 > state.maxBuyback30) reasons.push("取引・掲載件数");
      if (card.buyback90 < state.minBuyback90) reasons.push("取引・掲載件数");
      if (state.maxBuyback90 != null && card.buyback90 > state.maxBuyback90) reasons.push("取引・掲載件数");
      if (card.buybackShops < state.minBuybackShops) reasons.push("取引・掲載件数");
      if (state.minBuybackPrice != null && card.buybackPrice < state.minBuybackPrice) reasons.push("価格帯・相場比");
      if (state.maxBuybackPrice != null && card.buybackPrice > state.maxBuybackPrice) reasons.push("価格帯・相場比");
      const purchaseProfitSearch = !currentMode || state.currentMarketSearchKind === "purchase" || ['current-cap','current-target'].includes(profitView.basis);
      if (currentMode && purchaseProfitSearch && profitView.purchasePrice == null) reasons.push("購入価格未取得");
      if (currentMode && purchaseProfitSearch && Number.isFinite(profitView.economics?.expectedProfit) && profitView.economics.expectedProfit < 0) reasons.push("実購入時の赤字");
      if (purchaseProfitSearch && !(ignoreCap && capBasis)) {
        const missingReason = currentMode ? "購入時利益算出不可" : "利益条件";
        if (specifiedFilterEnabled(mode,'roiInput') && searchBounds.minRoi != null && (!Number.isFinite(profitView.psa10Roi) || profitView.psa10Roi < searchBounds.minRoi)) reasons.push(Number.isFinite(profitView.psa10Roi) ? "利益条件" : missingReason);
        if (specifiedFilterEnabled(mode,'expectedRoiFilterInput') && searchBounds.minExpectedRoiFilter != null && (!Number.isFinite(profitView.economics?.expectedRoi) || profitView.economics.expectedRoi < searchBounds.minExpectedRoiFilter)) reasons.push(Number.isFinite(profitView.economics?.expectedRoi) ? "利益条件" : missingReason);
        if (specifiedFilterEnabled(mode,'expectedProfitFilterInput') && searchBounds.minExpectedProfitFilter != null && (!Number.isFinite(profitView.economics?.expectedProfit) || profitView.economics.expectedProfit < searchBounds.minExpectedProfitFilter)) reasons.push(Number.isFinite(profitView.economics?.expectedProfit) ? "利益条件" : missingReason);
      }
      const stressAtLimit = card.buyLimits?.clean?.supplyStressAtFinal;
      const forecastFilterActive = (specifiedFilterEnabled(mode,'expectedRoiFilterInput') && searchBounds.minExpectedRoiFilter!=null || specifiedFilterEnabled(mode,'expectedProfitFilterInput') && searchBounds.minExpectedProfitFilter!=null) && !['current-cap','current-target','reference-min'].includes(profitView.basis) || specifiedFilterEnabled(mode,'stressExpectedRoiFilterInput') && state.minStressExpectedRoiFilter!=null || specifiedFilterEnabled(mode,'stressExpectedProfitFilterInput') && state.minStressExpectedProfitFilter!=null;
      if ((mode !== 'specified' || forecastFilterActive) && !currentMode && !(['store','median'].includes(state.calculationBuyMode) && profitView.horizonDays===0) && card.forecastPeriodMismatch && (!state.includePeriodReference || mode === "now" || !['limit','current-cap','current-target','reference-min'].includes(profitView.basis))) reasons.push("期間不一致・返却時試算不可");
      if (!ignoreCap && specifiedFilterEnabled(mode,'stressExpectedRoiFilterInput') && !currentMode && state.minStressExpectedRoiFilter != null && (!Number.isFinite(stressAtLimit?.expectedRoi) || stressAtLimit.expectedRoi < state.minStressExpectedRoiFilter)) reasons.push("利益条件");
      if (!ignoreCap && specifiedFilterEnabled(mode,'stressExpectedProfitFilterInput') && !currentMode && state.minStressExpectedProfitFilter != null && (!Number.isFinite(stressAtLimit?.expectedProfit) || stressAtLimit.expectedProfit < state.minStressExpectedProfitFilter)) reasons.push("利益条件");
      if (card.psa10 < state.minPsa10) reasons.push("価格帯・相場比");
      if (specifiedFilterEnabled(mode,'psaMaxInput') && state.maxPsa10 != null && card.psa10 > state.maxPsa10) reasons.push("価格帯・相場比");
      if (state.minPrice != null && (referenceSearchEnabled() ? !explorationMetrics.inRange(referenceBuyView(card).value,state.minPrice,null) : card.price < state.minPrice)) reasons.push("価格帯・相場比");
      if (state.maxPrice != null && (referenceSearchEnabled() ? !explorationMetrics.inRange(referenceBuyView(card).value,null,state.maxPrice) : card.price > state.maxPrice)) reasons.push("価格帯・相場比");
      const purchaseLimitRatio = decisionModel.purchaseLimitMarketRatio(card.buyLimits?.clean?.maxPrice, card.price);
      if (!ignoreCap && specifiedFilterEnabled(mode,'purchaseLimitRatioMinInput') && !currentMode && state.minPurchaseLimitRatio != null && (!Number.isFinite(purchaseLimitRatio) || purchaseLimitRatio < state.minPurchaseLimitRatio)) reasons.push("価格帯・相場比");
      if (state.minPsaRate != null && (!Number.isFinite(card.official?.rate) || card.official.rate < state.minPsaRate)) reasons.push("PSA公式");
      if (state.officialOnly && !Number.isFinite(card.official?.rate)) reasons.push("PSA公式");
      if (card.overallAssessment && card.overallAssessment.exitLiquidity < state.minExitLiquidity) reasons.push("評価・予測条件");
      if (card.overallAssessment && card.overallAssessment.economics < state.minEconomics) reasons.push("評価・予測条件");
      if (card.overallAssessment && card.overallAssessment.marketStability < state.minMarketStability) reasons.push("評価・予測条件");
      if (card.overallAssessment && card.overallAssessment.supplyRisk < state.minSupplyRisk) reasons.push("評価・予測条件");
      if (card.overallAssessment && card.overallAssessment.futurePrice < state.minFuturePriceScore) reasons.push("価格帯・相場比");
      if (state.maxFuturePriceScore != null && (!card.futurePriceForecast || card.futurePriceForecast.score > state.maxFuturePriceScore)) reasons.push("評価・予測条件");
      if (state.minForecastPrice != null && (!card.futurePriceForecast || card.futurePriceForecast.predictedPrice < state.minForecastPrice)) reasons.push("評価・予測条件");
      if (state.maxForecastPrice != null && (!card.futurePriceForecast || card.futurePriceForecast.predictedPrice > state.maxForecastPrice)) reasons.push("評価・予測条件");
      if (state.minForecastDownside != null && (!card.futurePriceForecast || card.futurePriceForecast.downsidePct < state.minForecastDownside)) reasons.push("評価・予測条件");
      if (state.maxForecastDownside != null && (!card.futurePriceForecast || card.futurePriceForecast.downsidePct > state.maxForecastDownside)) reasons.push("評価・予測条件");
      if (state.minForecastGap != null && (!card.futurePriceForecast || card.futurePriceForecast.gapRatio < state.minForecastGap)) reasons.push("評価・予測条件");
      if (state.maxForecastGap != null && (!card.futurePriceForecast || card.futurePriceForecast.gapRatio > state.maxForecastGap)) reasons.push("評価・予測条件");
      const forecastPhaseKey = !card.futurePriceForecast ? "" : ["下落余地大", "下落継続警戒"].includes(card.futurePriceForecast.phase) ? "large" : ["調整警戒", "底値未確認"].includes(card.futurePriceForecast.phase) ? "caution" : card.futurePriceForecast.phase === "小幅調整候補" ? "small" : "stable";
      if (state.forecastPhase !== "all" && forecastPhaseKey !== state.forecastPhase) reasons.push("評価・予測条件");
      const forecastConfidence = card.futurePriceForecast?.confidence || "";
      if (state.forecastConfidence === "high" && forecastConfidence !== "高") reasons.push("評価・予測条件");
      if (state.forecastConfidence === "medium-up" && !["中", "高"].includes(forecastConfidence)) reasons.push("評価・予測条件");
      if (state.forecastConfidence === "medium" && forecastConfidence !== "中") reasons.push("評価・予測条件");
      if (state.forecastConfidence === "low" && forecastConfidence !== "低") reasons.push("評価・予測条件");
      const forecastSupply = card.futurePriceForecast?.supplyPressure || "未判定";
      if (state.forecastSupplyPressure === "low" && forecastSupply !== "低い") reasons.push("評価・予測条件");
      if (state.forecastSupplyPressure === "low-normal" && !["低い", "普通"].includes(forecastSupply)) reasons.push("評価・予測条件");
      if (state.forecastSupplyPressure === "normal" && forecastSupply !== "普通") reasons.push("評価・予測条件");
      if (state.forecastSupplyPressure === "high" && forecastSupply !== "高い") reasons.push("評価・予測条件");
      if (state.forecastSupplyPressure === "known" && forecastSupply === "未判定") reasons.push("評価・予測条件");
      const releaseAge = card.futurePriceForecast?.releaseAgeYears;
      if (state.minForecastAge != null && (!Number.isFinite(releaseAge) || releaseAge < state.minForecastAge)) reasons.push("評価・予測条件");
      const maturityKey = card.futurePriceForecast?.maturityKey || "unknown";
      if (state.forecastMaturity === "mature" && maturityKey !== "mature") reasons.push("評価・予測条件");
      if (state.forecastMaturity === "established" && !["mature", "established"].includes(maturityKey)) reasons.push("評価・予測条件");
      if (state.forecastMaturity === "recent" && maturityKey !== "recent") reasons.push("評価・予測条件");
      if (state.forecastMaturity === "known" && maturityKey === "unknown") reasons.push("評価・予測条件");
      if (state.maxForecastMonthlyIncrease != null && (!Number.isFinite(card.futurePriceForecast?.monthlyPsa10Increase) || card.futurePriceForecast.monthlyPsa10Increase > state.maxForecastMonthlyIncrease)) reasons.push("評価・予測条件");
      if (!card.overallAssessment && (state.minExitLiquidity || state.minEconomics || state.minMarketStability || state.minSupplyRisk || state.minFuturePriceScore)) reasons.push("価格帯・相場比");
      if (state.hideReview && card.purchaseDecision?.verdict === "要確認") reasons.push("データ不足・手動確認");
      if (state.dataQualityFilter === "manual" && !card.dataQuality?.manualReview) reasons.push("データ不足・手動確認");
      if (state.dataQualityFilter === "shortage" && !card.dataQuality?.dataShortage) reasons.push("データ不足・手動確認");
      if (state.dataQualityFilter === "outlier" && !card.dataQuality?.outlierExcluded) reasons.push("データ不足・手動確認");
      if (state.dataQualityFilter === "clean" && (card.dataQuality?.manualReview || card.dataQuality?.dataShortage || card.dataQuality?.outlierExcluded || card.dataQuality?.dataAnomaly)) reasons.push("データ不足・手動確認");
      if (!currentMode && state.goConfidenceFilter === "verified" && card.goConfidence !== "GO・確認済み") reasons.push("GO信頼度");
      if (!currentMode && state.goConfidenceFilter === "provisional" && card.goConfidence !== "暫定GO") reasons.push("GO信頼度");
      if (!currentMode && state.goConfidenceFilter === "high-risk" && card.goConfidence !== "GO・高リスク") reasons.push("GO信頼度");
      if (state.floorState !== "all" && floorStateKey(card.marketStability?.state) !== state.floorState) reasons.push("評価・予測条件");
      if (state.priceDirection !== "all" && directionKey(card.marketStability?.direction) !== state.priceDirection) reasons.push("評価・予測条件");
      if (state.supplyState !== "all" && supplyStateKey(card.marketStability?.supplyState) !== state.supplyState) reasons.push("評価・予測条件");
      if (state.minFloorScore != null && (!Number.isFinite(card.marketStability?.score) || card.marketStability.score < state.minFloorScore)) reasons.push("評価・予測条件");
      const demandKey = marketplaceFallbackState(card).active ? "normal" : storeDemandKey(card.buybackAnalysis?.label);
      if (state.storeDemand === "strong" && demandKey !== "strong") reasons.push("評価・予測条件");
      if (state.storeDemand === "normal-up" && !["strong", "normal"].includes(demandKey)) reasons.push("評価・予測条件");
      if (state.storeDemand === "normal" && demandKey !== "normal") reasons.push("評価・予測条件");
      if (state.storeDemand === "weak" && demandKey !== "weak") reasons.push("評価・予測条件");
      if (state.storeDemand === "collecting" && demandKey !== "collecting") reasons.push("評価・予測条件");
      if (!currentMode && state.fundingOnly && !card.psaDecision?.recommended) reasons.push("購入判断・資金・期間");
      const presetFlags = presetQualifications(card);
      if (mode === "combined" && !presetFlags.combined) reasons.push("プリセット条件");
      if (mode === "curated" && !presetFlags.curated) reasons.push("プリセット条件");
      if (mode === "bargain" && !presetFlags.bargain) reasons.push("プリセット条件");
      if (mode === "aggressive" && !presetFlags.aggressive) reasons.push("プリセット条件");
      if (mode === "now" && !presetFlags.now) reasons.push("プリセット条件");
      if (mode === "low-risk" && !presetFlags.lowRisk) reasons.push("プリセット条件");
      if (mode === "turnover" && !presetFlags.turnover) reasons.push("プリセット条件");
      if (mode === "low-risk" && state.lowRiskAvailability === "go" && !presetFlags.now) reasons.push("プリセット条件");
      if (mode === "low-risk" && state.lowRiskAvailability === "price" && !presetFlags.priceWait) reasons.push("プリセット条件");
      if (state.overallFilter === "a" && card.overallAssessment?.grade !== "A") reasons.push("評価・予測条件");
      if (state.overallFilter === "ab" && !["A", "B"].includes(card.overallAssessment?.grade)) reasons.push("評価・予測条件");
      const demand = combineShopStock(state.cardrushStock[card.id], state.hareruya2Stock[card.id], state.yuyuteiStock[card.id])?.demand || "蓄積中";
      if (state.stockDemand === "steady" && !["少ない", "普通"].includes(demand)) reasons.push("店舗在庫");
      if (state.stockDemand === "low" && demand !== "少ない") reasons.push("店舗在庫");
      if (state.stockDemand === "normal" && demand !== "普通") reasons.push("店舗在庫");
      if (state.stockDemand === "high" && demand !== "買う人が多い") reasons.push("店舗在庫");
      if (state.stockDemand === "known" && demand === "蓄積中") reasons.push("店舗在庫");
      return [...new Set(reasons)];
}

const overseasGlanceCache=new Map(),overseasGlanceRequests=new Map();
const overseasGlanceFailures=new Set();
let overseasGlanceRevision=null;
function overseasGlanceShard(id){let h=0;for(const c of String(id||''))h=(h*31+c.charCodeAt(0))>>>0;return h%16;}
function overseasPriceGlance(card,key,now=Date.now()) {
  if(state.pokedataManifest?.publicationStatus==='cancelled'||state.updateStatus?.sources?.pokedata?.status==='cancelled')return '';
  const label='海外'+(key==='raw'?'素体':'PSA10');
  if(state.pokedataManifest?.publicationStatus==='permission-wait')return label+'：公開許諾確認待ち';
  if(overseasGlanceFailures.has(overseasGlanceShard(card.id)))return label+'：要約読込失敗・履歴未確認';
  const record=overseasGlanceCache.get(card.id),row=record?.[key];
  if(!row)return label+'：実成約未取得';
  if(!card.identityKey||record.identity!==card.identityKey||row.grade!==(key==='raw'?'Raw':'PSA10'))return label+'：仕様不一致・表示保留';
  const fresh=record.at&&now-Date.parse(record.at)>=0&&now-Date.parse(record.at)<=48*3600000;
  const recent=row.lastSale&&now-Date.parse(row.lastSale)>=0&&now-Date.parse(row.lastSale)<=30*86400000;
  const fxAge=now-Date.parse(record.fx?.rateDate||'');
  const fxFresh=Number.isFinite(fxAge)&&fxAge>=0&&fxAge<=7*86400000;
  const domestic=key==='psa10'?card.psa10:null;
  const marketAt=Date.parse(card.psa10ObservedAt||'');
  const comparable=key==='psa10'&&record.identity===card.identityKey&&fresh&&recent&&fxFresh&&domestic>0&&marketAt<=now&&now-marketAt<=30*3600000;
  const gap=comparable?(row.jpy/domestic-1)*100:null;
  return `<b>${label} ¥${fmt.format(Math.round(row.jpy))}</b>（${escapeHtml(row.condition)}）${fresh&&recent?'・参考':'・古い履歴／現在相場ではない'}${gap==null?'':`／国内比 ${gap>0?'+':''}${gap.toFixed(1)}%`}<span> ${escapeHtml(row.source)}／最終成約 ${escapeHtml(cardDate(row.lastSale))}${fxFresh?'':'／為替の日時不足・古値'}</span><details><summary>海外実成約の根拠</summary>${escapeHtml(row.period||'期間不明')}／採用${row.count}件／取得 ${escapeHtml(cardDate(record.at))}／USD ${row.usd??'未取得'}・為替 ${record.fx?.rate??'未取得'}（${escapeHtml(record.fx?.rateDate||'基準日未取得')}）<br>${escapeHtml(row.note)}。国内と比較可能なときだけ価格差を表示。上限・GOへ不使用。<a href="${escapeHtml(record.url)}" target="_blank" rel="noreferrer">元ページ</a></details>`;
}
async function ensureOverseasGlance(cards) {
  if(state.pokedataManifest?.publicationStatus==='cancelled'||state.updateStatus?.sources?.pokedata?.status==='cancelled')return;
  if(state.pokedataManifest?.publicationStatus==='permission-wait')return;
  const revision=uiDataManifest?.revision||'legacy';
  if(overseasGlanceRevision!==revision){overseasGlanceCache.clear();overseasGlanceRequests.clear();overseasGlanceFailures.clear();overseasGlanceRevision=revision;}
  const linked=new Set((state.pokedataManifest?.sets||[]).flatMap(s=>s.localCardIds||[]));
  for(const n of new Set(cards.filter(c=>linked.has(c.id)).map(c=>overseasGlanceShard(c.id)))) {
    if(!overseasGlanceRequests.has(n))overseasGlanceRequests.set(n,fetchJsonMaybe(`./data/overseas-glance/${n}.json`,{detail:true,affectsCalculation:false}).then(data=>{
      if(!data||data.version!==1||!data.cards||typeof data.cards!=='object'||Array.isArray(data.cards))throw Error('Overseas summary unavailable or incompatible');
      if(overseasGlanceRevision!==revision)return;
      const rows=Object.entries(data.cards);
      for(const [id,row]of rows)if(overseasGlanceShard(id)!==n||!row?.identity||!/^https:\/\/(?:www\.)?pokedata\.io\//.test(row.url||'')
        ||!['raw','psa10'].some(k=>row[k])||['raw','psa10'].some(k=>row[k]&&(!Number.isFinite(row[k].jpy)||row[k].jpy<=0||!Number.isInteger(row[k].count)||row[k].count<3)))throw Error('Overseas summary record invalid');
      for(const [id,row]of rows)overseasGlanceCache.set(id,row);
    }).catch(()=>{if(overseasGlanceRevision===revision)overseasGlanceFailures.add(n);}));
    await overseasGlanceRequests.get(n);
    if(overseasGlanceRevision!==revision)return;
  }
  const byId=new Map(cards.map(c=>[c.id,c]));
  for(const el of document.querySelectorAll('[data-overseas-glance]')) {
    const card=byId.get(el.dataset.overseasGlance);
    if(card) {const html=overseasPriceGlance(card,el.dataset.overseasGrade);if(el.innerHTML!==html)el.innerHTML=html;}
  }
}
const psaPopGlanceCache=new Map(),psaPopGlanceRequests=new Map(),psaPopGlanceFailures=new Set();
let psaPopGlanceRevision=null;
function psaPopSourceKey(official){let h=2166136261;for(const c of `${official?.u||''}|${official?.n||''}`){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return (h>>>0).toString(16);}
function decodePsaPopRow(row){
  const codes=['comparable','single-confirmation','no-history','confirmation-time-unknown','identity-unproven','identity-or-undated-history','latest-or-provenance-mismatch'];
  const value=Array.isArray(row)?{at:row[0],ten:row[1],k:row[2],r:codes[row[3]]}:row;
  if(!value||!Number.isInteger(value.ten)||value.ten<0||!/^[0-9a-f]{1,8}$/.test(value.k||''))throw Error('POP summary record invalid');
  if(Array.isArray(row)){
    if(row.length!==4||!Number.isInteger(row[3])||row[3]<1||row[3]>=codes.length)throw Error('POP summary reason incompatible');
  }else if(!Array.isArray(row.windows)||!Array.isArray(row.p)||row.p.length!==5
    ||row.p.some(n=>n!==null&&(!Number.isInteger(n)||n<0||n>=row.windows.length))
    ||row.windows.some(w=>!Array.isArray(w)||w.length!==5||!Number.isInteger(w[0])||!Number.isInteger(w[1])||w[1]<0||!(w[2]>0)||!Number.isFinite(w[3])||![0,1,2].includes(w[4])))throw Error('POP summary windows incompatible');
  return value;
}
function psaPopGlance(card,detail=false,now=Date.now()) {
  return gemRatePopGlance(card,detail,now)||psaOfficialPopGlance(card,detail,now);
}
function psaOfficialPopGlance(card,detail=false,now=Date.now()) {
  const official=card.official,held=state.psaSpecificationHeld?.[card.id];
  if(held)return '<small class="price-stale">POP推移：仕様保留・通常版で代用しません</small>';
  const permissionPending=state.updateStatus?.sources?.psaOfficial?.acquisitionStopped===true && /許諾/.test(state.updateStatus.sources.psaOfficial.sourceState||'');
  const permissionNote=permissionPending?'／許諾待ち・新規取得停止':'';
  if(!Number.isInteger(official?.ten))return `<small class="price-stale">PSA10 POP：公式未紐付け・未取得${permissionNote}</small>`;
  const row=psaPopGlanceCache.get(card.id);
  const current=row&&(row.at===official.f||row.at===Date.parse(official.f))&&row.ten===official.ten&&row.k===psaPopSourceKey(official)?row:null;
  const reasons={'single-confirmation':'実測1点のみ・次回比較待ち','no-history':'実測履歴なし','confirmation-time-unknown':'確認日時未確定',
    'identity-unproven':'履歴の仕様未確認','identity-or-undated-history':'旧履歴の仕様・日時未確認','latest-or-provenance-mismatch':'最新POPと履歴の接続保留'};
  const unavailable=!/^\d{2}$/.test(official.sh||'')?'公式履歴の接続先未登録・保留':psaPopGlanceFailures.has(official.sh)?'要約読込失敗・履歴未確認':row&&!current?'公開要約と最新POPが不一致・再読込':current?reasons[current.r]||'比較履歴不足':'要約読込待ち・履歴未確認';
  const ttl=state.updateStatus?.sources?.psaOfficial?.updateTtlHours||36;
  const age=now-Date.parse(official.f),stale=!/T\d{2}:/.test(official.f||'')||!Number.isFinite(age)||age<0||age>ttl*3600000;
  const cell=(w,days)=>{
    const label=days==null?current?.dailyPrevious?'前回の日次保存から':'前回確認から':`${days}日枠`;
    if(!w)return `<span class="pop-unavailable">${label}<b>${unavailable}</b></span>`;
    const [delta,base,span,,flag]=w,rate=base>0?delta/base*100:null;
    const trend=stale?"比較不足・古値":flag===1?"比較不足・参考":flag===2||delta<0?"減少・訂正確認":delta>0?"増加":"横ばい";
    const elapsed=span<0.001?(span*86400<0.1?'0.1秒未満':`${(span*86400).toFixed(1)}秒`):`${cardDays(span)}間`;
    return `<span class="${flag || days!=null&&span<days?'pop-reference':'pop-change'}">${label}・${trend}・観測${elapsed}<b>${delta>0?'+':''}${fmt.format(delta)}枚${rate==null?'／率算出不可':`（${rate>0?'+':''}${rate.toFixed(2)}%）`}</b>${days!=null&&span<days?'<small>参考・対象期間未充足</small>':''}${flag===2?'<small class="price-stale">減少・公式訂正等を含む／供給減とは未確定</small>':flag===1?'<small class="price-stale">旧取得根拠・参考比較</small>':''}</span>`;
  };
  const period=i=>current?.p?.[i]==null?null:current.windows[current.p[i]];
  return `<div class="pop-glance" aria-label="PSA10 POP推移"><span>PSA10 POP（公式保存値）<b>${fmt.format(official.ten)}枚</b></span>${cell(period(0),null)}${(detail?[75,200]:[7,30]).map(d=>cell(period([7,30,75,200].indexOf(d)+1),d)).join('')}<small class="pop-glance-note ${stale||permissionPending?'price-stale':''}">公式確認 ${escapeHtml(cardDate(official.f))}${stale?'／古値・更新待ち':''}${permissionNote}。開始時POP比・月換算なし。${current?.changed?'紐付け変更前は比較外。':''}世界の鑑定枚数≠流通在庫。上限/GOへ不使用。</small></div>`;
}
async function ensurePsaPopGlance(cards) {
  const revision=uiDataManifest?.revision||'legacy';
  if(psaPopGlanceRevision!==revision){psaPopGlanceCache.clear();psaPopGlanceRequests.clear();psaPopGlanceFailures.clear();psaPopGlanceRevision=revision;}
  const active=cards.filter(c=>!gemRatePopGlance(c)&&!state.psaSpecificationHeld?.[c.id]);
  for(const sh of new Set(active.map(c=>c.official?.sh).filter(s=>/^\d{2}$/.test(s||'')))) {
    if(!psaPopGlanceRequests.has(sh))psaPopGlanceRequests.set(sh,fetchJsonMaybe(`./data/psa-pop-glance/${sh}.json`,{detail:true,affectsCalculation:false}).then(data=>{
      if(!data||data.version!==2||!data.cards||typeof data.cards!=='object'||Array.isArray(data.cards))throw new Error('POP summary unavailable or incompatible');
      if(psaPopGlanceRevision!==revision)return;
      const rows=Object.entries(data.cards).map(([id,row])=>[id,decodePsaPopRow(row)]);
      for(const [id,row]of rows)psaPopGlanceCache.set(id,row);
      if(active.some(c=>c.official?.sh===sh&&!data.cards[c.id]))throw new Error('POP summary record missing');
    }).catch(()=>{if(psaPopGlanceRevision===revision)psaPopGlanceFailures.add(sh);}));
    await psaPopGlanceRequests.get(sh);
    if(psaPopGlanceRevision!==revision)return;
    if(active.some(c=>c.official?.sh===sh&&!psaPopGlanceCache.get(c.id)))psaPopGlanceFailures.add(sh);
  }
  const byId=new Map(cards.map(c=>[c.id,c]));
  for(const el of document.querySelectorAll('[data-psa-pop-glance]')){
    const card=byId.get(el.dataset.psaPopGlance);if(!card)continue;
    const html=psaPopGlance(card,el.dataset.popDetail==='true');window.KeyedCardRenderer.replaceContent(el,html);
  }
}
function inventoryMovementMarkup(sources, now = Date.now()) {
  const view=explorationMetrics.stockTrend(sources.map(([sourceId,r])=>r?{...r,sourceId}:null),now);
  const amount=n=>Number.isFinite(n)?fmt.format(n)+'枚':'未取得';
  const periods=[7,30].map(d=>{
    const w=view.periods[d],net=w.net,word=net==null?view.label:net>0?'増加':net<0?'減少':'横ばい';
    return '<strong class="stock-'+w.tone+'">'+d+'日間の在庫純増減 '+(net==null?'算出不可':(net>0?'+':'')+fmt.format(net)+'枚')+'・'+word+'</strong>'
      +'<small class="stock-flow-totals">減少累計 '+amount(w.decrease)+'／補充累計 '+amount(w.increase)+'</small>'
      +'<small>比較 '+w.flowStores+'／対象'+sources.length+'店'+(w.observedDays==null?'・同一商品の観測待ち':'・店舗別最少 '+w.observedDays+'観測日・参考')+'</small>';
  }).join('');
  const reasons={missingQuantity:'数量欠測',missingDays:'欠測日あり',missingEvidence:'商品根拠不足',changedProduct:'商品URL変更',changedSpecification:'仕様変更',invalidEvidenceTime:'観測日時不一致'};
  const details=sources.map(([name,r])=>{
    const date=r?.stockStatistics?.asOfDate||r?.stockTrend?.[0]||'未取得';
    return '<div class="stock-flow-source"><small><b>'+escapeHtml(name)+'</b>：'+(Number.isFinite(r?.stock)?'保存数量 '+amount(r.stock):typeof r?.available==='boolean'?'在庫有無のみ／枚数未提供':'数量未取得')
      +'・集計基準日 '+escapeHtml(date)+'・実確認 '+escapeHtml(cardDate(r?.inventoryObservedAt||r?.observedAt))+'</small>'
      +[7,30].map(d=>{
        const f=r?.stockFlow?.[d];
        if(!f)return '<small>'+d+'日間：同一商品・仕様の比較根拠未取得</small>';
        const excluded=Object.entries(f.excluded||{}).filter(([,n])=>n>0).map(([k,n])=>(reasons[k]||k)+' '+n+'件').join('／');
        return '<small>'+d+'日間：対象 '+escapeHtml(f.windowStart||'未記録')+'～'+escapeHtml(f.windowEnd||date)
          +'／採用 '+escapeHtml(f.first||'なし')+'～'+escapeHtml(f.last||'なし')+'・'+(f.days??'未取得')+'観測日／'+(f.pairs??0)+'区間'
          +'・減少累計 '+amount(f.decrease)+'／補充累計 '+amount(f.increase)+(excluded?'・除外 '+escapeHtml(excluded):'')+'</small>'
          +(f.segments||[]).map(s=>'<small class="stock-flow-interval">'+escapeHtml(s.first)+'～'+escapeHtml(s.last)+'・'+s.pairs+'区間：履歴商品 '+escapeHtml(s.url)+'</small>').join('');
      }).join('')+'</div>';
  }).join('');
  return '<div class="stock-trend">'+periods+'<details><summary>店舗・商品別の比較区間</summary>'
    +(!view.sameStoreCohort?'<small>7日・30日の採用店舗が異なります。累計を同一母集団として比較できません。</small>':'')
    +(view.conflictSources.length?'<small>累計の矛盾で保留：'+escapeHtml(view.conflictSources.join('／'))+'</small>':'')+details+'</details></div>';
}
// Presentation only: neither market references nor forecasts are purchase offers.
// Owner 2026-12-03: with the median buy mode the raw median repeats the calculation buy price shown in the
// comparison box, so it is dropped (list) or shortened (details) when the two are the same. When the median
// cannot be made but the calculation buy uses the one fresh shop (oneShopBuy), say so in one line. Display only.
function rawMedianLineHtml(card, freshReference, referenceFreshness, compact, money, headlinePrice = null) {
  const e = state.calculationBuyMode === "median" ? cardEfficiency(card) : null;
  const buy = Number(e?.purchasePrice);
  if (e && freshReference.value != null && !e.singleShop && buy === freshReference.value) {
    return compact ? "" : `<small class="raw-reference-median-same">素体参考相場・中央値＝計算買値と同じ（新鮮${freshReference.count}元／独立${freshReference.independent}店）</small>`;
  }
  if (e && freshReference.value == null && e.singleShop && Number.isFinite(buy)) {
    return `<small class="raw-reference-median-single">素体参考相場・中央値は出せません（新鮮な店が1店だけ）→ 計算買値はその店の値段 ${buy === headlinePrice ? "（上の最安）" : money(buy)}</small>`;
  }
  if (compact) return `<span class="raw-reference-median">素体参考相場・中央値 <b>${freshReference.value==null?'算出不可':money(freshReference.value)}</b></span><small>新鮮${freshReference.count}元／独立${freshReference.independent}店${freshReference.value==null?'・根拠不足':''}。購入保証なし。</small>`;
  const median = freshReference.value == null ? "算出不可" : freshReference.value === headlinePrice ? "上の最安と同額" : money(freshReference.value);
  return `<span class="raw-reference-median">素体参考相場・中央値 <b class="${freshReference.value == null ? "value-unavailable" : ""}">${median}</b></span><small>新鮮な採用元${freshReference.count}件／独立店舗${freshReference.independent}（販売価格・成約相場は別）<br>${escapeHtml(freshReference.reasons.join('／') || freshReference.warnings.join('／'))}</small><details><summary>元の価格集計・鮮度</summary>履歴込み中央値 ${freshReference.historicalValue != null && freshReference.historicalValue === headlinePrice ? "上の最安と同額" : money(freshReference.historicalValue)}／${escapeHtml(referenceFreshness.label)}</details>`;
}
function cardOfferDisplay(card, now = Date.now()) {
  const offer = card.currentStoreOffer;
  const recent = value => {
    const age = now - decisionModel.observationTime(value);
    return age >= 0 && age <= 48 * 3600000;
  };
  if (offer?.available === true && offer.fresh === true && Number.isFinite(offer.value) && offer.value > 0
    && recent(offer.updatedAt) && recent(offer.inventoryAt)) {
    return {price: offer.value, source: offer.source, url: explorationMetrics.purchaseOfferUrl(offer)};
  }
  const rows = card.storePriceAudit || [];
  const status = decisionModel.stockConfirmationCoverage(rows).unavailableLabel || decisionModel.purchasePriceState(rows).label;
  return {price: null, status};
}

function cardMarketPriceNotice(card, confirmedAt, now) {
  const price = card.psa10Audit?.adoptedPrice ?? card.psa10;
  if (!Number.isFinite(price) || price <= 0) return "PSA10相場未取得";
  const at = Object.hasOwn(card, "psa10ObservedAt") ? card.psa10ObservedAt : confirmedAt;
  const checked = Date.parse(at);
  if (!Number.isFinite(checked)) return "PSA10相場の確認日不明";
  const lastTrade = Date.parse(card.psa10Audit?.lastTradeAt);
  if (now - checked > 30 * 3600000 || (card.psa10Audit?.measured && now - lastTrade > 30 * 86400000)) return "PSA10相場の鮮度不足";
  return "";
}

function isHeadlineOffer(row, offer) {
  return offer?.price != null && row.value === offer.price && row.source?.replace(/状態A$/, "") === offer.source?.replace(/状態A$/, "");
}

function cardStoreEvidence(card, offer, now) {
  const current = card.currentStoreOffer;
  const inventorySources = [["晴れる屋2", state.hareruya2Stock[card.id]], ["カードラッシュ", state.cardrushStock[card.id]],
    ["トレカキャンプ", state.torecacampStock[card.id]], ["遊々亭", state.yuyuteiStock[card.id]]];
  const freshReference = explorationMetrics.referenceMedian(card, now);
  const referenceFreshness = decisionModel.referenceFreshness(card.priceAggregation, now);
  return `${offer.price == null ? "" : `<small>最安店の確認日　価格 ${escapeHtml(cardDate(current.updatedAt))}／在庫 ${escapeHtml(cardDate(current.inventoryAt))}</small>`}
    ${rawMedianLineHtml(card, freshReference, referenceFreshness, false, cardYen, offer.price)}${inventoryMovementMarkup(inventorySources, now)}`;
}

function cardLimitGuide(card, guide, limitDisplay, limits, offer, view, now) {
  const stressLine = sheetStressLine(card), caps = shownCaps(card, limits, limitDisplay);
  const exploration = purchaseExploration(card, now);
  const fromOnline = amount => amount > 0 && caps.online && caps.cap > 0 ? signedExpectedMoney(caps.cap - amount).text : "—";
  const breakEven = limitDisplay.currentCapState === "loss-at-zero" ? "0円仕入れでも赤字"
    : limitDisplay.currentCap > 0 ? cardYen(limitDisplay.currentCap) : "算出不可";
  const rows = [
    ["利益確保の仕入れ目安・現相場基準", guide.capState === "loss-at-zero" ? "利益条件を満たす買値なし" : cardYen(guide.cap)],
    ["目安の目標", `${cardYen(guide.minProfit)}／${cardPercent(guide.minRoi)}／${escapeHtml(guide.exitLabel || "出口未取得")}`],
    ["目安購入の参考", referenceEconomicsText(guidePurchaseReference(card))],
    ["参考相場の70%", cardYen(guide.practicalPrice)],
    ["安定重視の仕入れ上限", escapeHtml(limitDisplay.stableLabel || (limits.onlineDisplayPrice == null && limitDisplay.stableCap > 0 && state.purchaseMode !== "snkr-raw" ? "価格欄の仕入れ上限" : cardYen(caps.stable)))],
    ["現相場の期待損益分岐上限", breakEven],
    ...(caps.store > 0 && caps.store !== caps.stable ? [["店頭の仕入れ上限", cardYen(caps.store)]] : []),
    ["通販上限と計算買値の差", fromOnline(view.purchasePrice)],
    ["ギリギリラインと最安の差", offer.price != null && stressLine > 0 ? `${signedExpectedMoney(stressLine - offer.price).text}／${cardPercent((stressLine - offer.price) / offer.price * 100)}` : "—"],
    ["仕入れ余裕率", cardPercent(exploration.headroom)],
  ];
  const notes = [...new Set([exploration.reason, ...(exploration.warnings || []), ...(guide.reasons || []), ...(guide.warnings || [])].filter(Boolean))];
  return `<table class="card-key-table"><tbody>${rows.map(([label, value]) => `<tr><th scope="row">${label}</th><td>${value}</td></tr>`).join("")}</tbody></table>
    <small>ギリギリラインの想定PSA10 ${cardYen(limits.stressPrice)}。通販は非10率を2割増し。損益分岐上限は推奨仕入れ値ではありません。ギリギリラインは期待利益率や下落の基準などの条件を守れる上限（日報と同じ）。</small>
    ${limitDisplay.currentCapNote ? `<small>${escapeHtml(limitDisplay.currentCapNote)}</small>` : ""}
    ${notes.length ? `<small>${notes.map(escapeHtml).join("／")}</small>` : ""}`;
}

// Display-only GemRate observations. Never connected to official history or the calculation cache.
let gemRateReferenceRevision=null,gemRateReferencePayload=null,gemRateReferenceRequest=null,gemRateReferenceFailed=false;
function gemRateReferenceValue(card,row,now=Date.now()) {
  if(!Array.isArray(row)||row.length!==5||!window.GemRatePopModel?.sameIdentity(row[0],card.identityKey)||card.identityReviewRequired)return null;
  const [,ten,total,date,url]=row,at=Date.parse(date+'T00:00:00Z');
  if(!Number.isSafeInteger(ten)||!Number.isSafeInteger(total)||total<=0||ten<0||ten>total
    ||!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||!Number.isFinite(at)||new Date(at).toISOString().slice(0,10)!==date||at>now)return null;
  let source;try{source=new URL(url);}catch{return null;}
  if(source.protocol!=='https:'||source.hostname!=='www.gemrate.com'||source.pathname!=='/item-details'
    ||source.searchParams.get('grader')!=='psa')return null;
  return {ten,total,date,url,rate:100*ten/total,stale:now-at>168*3600000};
}
function gemRateReferenceHeader(card) {
  if(gemRateReferenceRevision!==(uiDataManifest?.revision||'legacy'))return null;
  const v=gemRateReferenceValue(card,gemRateReferencePayload?.cards?.[card.id]);if(!v)return null;
  const old=card.official;
  return `<span>PSA10取得率</span><small>GemRate集計・参考</small><strong>${v.rate.toFixed(1)}%</strong><small>PSA10 ${fmt.format(v.ten)}／総数 ${fmt.format(v.total)}枚・基準日 ${escapeHtml(v.date)} <a href="${escapeHtml(v.url)}" target="_blank" rel="noreferrer">出典</a></small><small class="price-stale">${v.stale?'古値・':''}${old?.recentGrades?'累計／計算は最近の鑑定を混ぜた率':'参考／計算採用率とは別'}</small><details><summary>旧公式値・根拠</summary>${state.psaSpecificationHeld?.[card.id]?'<small>旧公式は名称・仕様照合保留を継続（GemRateの同仕様確認とは別）</small>':''}<small>旧公式 ${Number.isFinite(old?.rate)?(old.savedRate??old.rate).toFixed(1)+'%':'未取得'}／PSA10 ${Number.isFinite(old?.ten)?fmt.format(old.ten):'未取得'}／総数 ${Number.isFinite(old?.total)?fmt.format(old.total):'未取得'}／確認 ${escapeHtml(old?.f||'未取得')}。取得元間の差はPOP増減へ計上しません。</small></details>`;
}
function gemRateGrowthPanel(card, now = Date.now()) {
  const title = '<strong>PSA10枚数の増加ペース（GemRate・参考）</strong>';
  const status = message => `<div class="pop-glance"><span class="pop-glance-note">${title}<small>${message}</small></span></div>`;
  const current = gemRateReferenceRevision === (uiDataManifest?.revision || 'legacy');
  const listed = uiDataManifest?.referenceDisplayIds?.includes(card.id);
  if (listed && current && gemRateReferenceFailed) return status('GemRateの参考データを読み込めませんでした');
  if (listed && (!current || !gemRateReferencePayload)) return status('GemRateの参考データを読み込み中');
  const row = current ? gemRateReferencePayload?.cards?.[card.id] : null;
  const value = gemRateReferenceValue(card, row, now);
  const summary = gemRateReferencePayload?.population?.cards?.[card.id];
  const model = window.GemRatePopModel;
  if (!value || !model?.valid(row, summary) || summary[0] < 2) return status('観測不足（同じ仕様で異なる基準日が2点必要）');

  const signed = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  const periods = [7, 30].map(days => {
    const c = model.compare(row, summary, days, now);
    if (!c.available) return `<span class="pop-unavailable">直近${days}日枠<b>観測不足</b></span>`;
    return `<span class="${c.stale || c.partial || c.correction ? 'pop-reference' : 'pop-change'}">直近${days}日枠
      <b>${signed.format(c.delta)}枚／${signed.format(c.daily)}枚/日</b><small>PSA10率 ${signed.format(c.psa10RateChange)}ポイント</small>
      <small>${escapeHtml(c.start)}〜${escapeHtml(c.end)}（実測${c.span}日間・${c.observed}点）${c.correction ? '／集計訂正の可能性あり' : ''}</small></span>`;
  }).join('');
  return `<div class="pop-glance" aria-label="PSA10枚数の増加ペース">
    <span class="pop-glance-note">${title}</span>${periods}
    <small class="pop-glance-note${value.stale ? ' price-stale' : ''}">${value.stale ? '基準日から7日超。' : ''}最新基準日 ${escapeHtml(value.date)}</small>
  </div>`;
}
function gemRatePopGlance(card,detail=false,now=Date.now()) {
  if(gemRateReferenceRevision!==(uiDataManifest?.revision||'legacy'))return null;
  const row=gemRateReferencePayload?.cards?.[card.id],value=gemRateReferenceValue(card,row,now);if(!value)return null;
  const summary=gemRateReferencePayload?.population?.cards?.[card.id],model=window.GemRatePopModel;
  const gap=summary?.[3]?.some(Boolean)?`最大欠測間隔${summary[2]}日`:'比較間隔未観測';
  const periods=detail?[7,30,75,200]:[7,30];
  const cells=summary?.[0]===1?`<span class="pop-unavailable">${periods.join('・')}日枠<b>実測1点・比較待ち</b></span>`:periods.map(days=>{
    const c=model?.compare(row,summary,days,now)||{available:false,reason:'履歴接続待ち'};
    if(!c.available)return `<span class="pop-unavailable">${days}日枠<b>${escapeHtml(c.reason)}</b></span>`;
    return `<span class="${c.stale||c.partial||c.correction?'pop-reference':'pop-change'}">${days}日枠・${escapeHtml(c.label)}<b>${c.delta>0?'+':''}${fmt.format(c.delta)}枚${c.rate===null?'／率算出不可':`（${c.rate>0?'+':''}${c.rate.toFixed(2)}%）`}</b><small>実測${c.observed}基準日・${escapeHtml(c.start)}〜${escapeHtml(c.end)}（${c.span}日間）${c.partial?'・参考／期間未充足':''}${c.correction?'・訂正／分類変更も確認、供給減とは未確定':''}</small></span>`;
  }).join('');
  return `<div class="pop-glance" data-pop-source="gemrate" aria-label="PSA10 POP・GemRate集計"><span>PSA10 POP・GemRate集計<b>${fmt.format(value.ten)}枚</b><small>総数 ${fmt.format(value.total)}枚・基準日 ${escapeHtml(value.date)} <a href="${escapeHtml(value.url)}" target="_blank" rel="noreferrer">出典</a></small></span>${cells}<small class="pop-glance-note ${value.stale?'price-stale':''}">${value.stale?'古値・更新待ち／':''}${summary?`実測${summary[0]}日・開始 ${escapeHtml(summary[1])}／${gap}`:'参考'}</small></div>`;
}
function gemRatePopulationPanel(card) {
  const glance=gemRatePopGlance(card,true);if(!glance)return null;
  const old=card.official,v=gemRateReferenceValue(card,gemRateReferencePayload.cards[card.id]);
  const oldCount=n=>Number.isSafeInteger(n)&&n>=0?fmt.format(n):'未取得';
  const legacy=old?`<details><summary>旧PSA公式保存値・履歴</summary><small>PSA10 ${oldCount(old.ten)}／総数 ${oldCount(old.total)}枚・確認 ${escapeHtml(old.f||'日時不明')}。GemRateの増減比較には混ぜません。</small>${old.u?`<a href="${escapeHtml(old.u)}" target="_blank" rel="noreferrer">旧公式出典</a>`:''}${/^\d{2}$/.test(old.sh||'')?`<details data-psa-history="${escapeHtml(card.id)}" data-psa-shard="${escapeHtml(old.sh)}"><summary>旧公式だけの保存推移</summary><div data-psa-chart></div></details>`:''}</details>`:'<small>旧PSA公式保存値：未取得</small>';
  return `<details class="psa-official"><summary>PSA10 POP・GemRate集計／基準日 ${escapeHtml(v.date)}／${fmt.format(v.ten)}枚・総数${fmt.format(v.total)}枚</summary><div class="psa-official-body">${glance}${legacy}</div></details>`;
}
function magiPsa10ReferenceLine(card, offer, now = Date.now()) {
  const observedAt = Date.parse(offer?.observedAt);
  if (offer?.available !== true || !Number.isSafeInteger(offer.price) || offer.price <= 0
    || !Number.isFinite(observedAt) || observedAt > now
    || !/^https:\/\/www\.magicardshop\.jp\/product\/\d+$/.test(offer.url)) return '';
  const marketAt = Date.parse(marketConfirmationAt(card));
  const stopped = !(card.snkPsa10Price > 0) || !Number.isFinite(marketAt) || marketAt > now || now - marketAt > 30 * 3600000;
  const price = `${fmt.format(offer.price)}円`;
  const link = `<a href="${escapeHtml(offer.url)}" target="_blank" rel="noreferrer">${stopped ? 'magi ' : ''}${price}</a>`;
  const checked = `・確認 ${escapeHtml(cardDate(offer.observedAt))}`;
  return stopped ? `<strong class="price-stale">みんトレ停止中・参考：${link}</strong>${checked}`
    : `magi の PSA10 販売価格（参考）${link}${checked}`;
}

async function renderMagiPsa10Reference(details, card) {
  const line = details.querySelector('[data-magi-psa10-reference]');
  if (!card || !line) return;
  const data = await fetchJsonMaybe('./data/magi-psa10-reference.json', {detail: true, affectsCalculation: false});
  const html = data?.version === 1 ? magiPsa10ReferenceLine(card, data.cards?.[card.id]) : '';
  window.KeyedCardRenderer.replaceContent(line, html);
  line.hidden = !html;
  void renderShinsokuPsa9Reference(details, card);
}

// 12-16 承認：シンソクの PSA9 売値を、みんトレの PSA9 と並べる参考表示だけ。計算・条件・GO には使わない。
function shinsokuPsa9ReferenceLine(card, offer, now = Date.now()) {
  const observedAt = Date.parse(offer?.observedAt);
  if (!Number.isSafeInteger(offer?.price) || offer.price <= 0 || !Number.isFinite(observedAt) || observedAt > now
    || now - observedAt > 3 * 86400000 || !/^https:\/\/www\.cardshop-shinsoku\.jp\/product\/\d+$/.test(offer.url)) return '';
  const link = `<a href="${escapeHtml(offer.url)}" target="_blank" rel="noreferrer">${fmt.format(offer.price)}円</a>`;
  const mintore = Number(card.snkPsa9Price);
  const diff = mintore > 0 ? `／みんトレ PSA9 ${fmt.format(mintore)}円（店より ${mintore >= offer.price ? '+' : '−'}${Math.round(Math.abs(mintore / offer.price - 1) * 100)}%）` : '';
  return `シンソクの PSA9 販売価格（参考）${link}${diff}・確認 ${escapeHtml(cardDate(offer.observedAt))}`;
}

async function renderShinsokuPsa9Reference(details, card) {
  const line = details.querySelector('[data-shinsoku-psa9-reference]');
  if (!card || !line) return;
  const data = await fetchJsonMaybe('./data/shinsoku-psa9-reference.json', {detail: true, affectsCalculation: false});
  const html = data?.version === 1 ? shinsokuPsa9ReferenceLine(card, data.cards?.[card.id]) : '';
  window.KeyedCardRenderer.replaceContent(line, html);
  line.hidden = !html;
}

const boundPsaHistoryDetails=new WeakSet();
function bindPsaHistoryDetails(container) {
  for(const details of container.querySelectorAll('[data-psa-history]'))if(!boundPsaHistoryDetails.has(details)){
    boundPsaHistoryDetails.add(details);details.addEventListener('toggle',()=>{if(details.open)void renderPsaHistory(details);});
    if(details.open)void renderPsaHistory(details);
  }
}
// PSA10 rate by era and card kind (4-J AH). Saved GemRate totals only; display-only, never used by caps, GO or search.
let psa10RateRefRevision=null,psa10RateRefIndex=null,psa10RateRefAsOf='',psa10RateRefRequest=null;
function psa10RateRefPanel(card) {
  if(psa10RateRefRevision!==(uiDataManifest?.revision||'legacy')||!psa10RateRefIndex)return '';
  const r=psa10RateRefIndex.get(card.id);if(!r)return '';
  const pct=x=>(100*x).toFixed(1)+'%';
  return `<div class="pop-glance" data-psa10-rate-group="${escapeHtml(r.key)}"><span class="pop-glance-note"><strong>PSA10率の目安（年代・種類別・参考）</strong>
    <small>${escapeHtml(r.label)}：中央値 <b>${pct(r.median)}</b>（GemRate ${fmt.format(r.cards)}枚・全体の率 ${pct(r.pooled)}）${r.low?' <b class="price-stale">⚠ PSA10取得率が低い種類</b>':''}</small>
    <small>保存済みのGemRate集計（基準日 ${escapeHtml(psa10RateRefAsOf)}）から。上限・GO・正式条件への適用なし。</small></span></div>`;
}
function loadPsa10RateRef() {
  const revision=uiDataManifest?.revision||'legacy';
  if(psa10RateRefRevision!==revision){psa10RateRefRevision=revision;psa10RateRefIndex=null;psa10RateRefRequest=null;}
  if(!psa10RateRefRequest)psa10RateRefRequest=fetchJsonMaybe('./data/psa10-rate-reference.json',{affectsCalculation:false}).then(data=>{
    if(!data||data.version!==1||!data.groups||!Array.isArray(data.groupKeys)||!data.cards||!(data.lowMedian>0))return;
    const index=new Map();
    for(const [i,ids] of Object.entries(data.cards)){
      const key=data.groupKeys[Number(i)],g=data.groups[key];if(!g||typeof ids!=='string')continue;
      const [series,kind,rarity]=key.split('|'),[n,median,pooled]=g;
      if(!(n>0)||!(median>=0&&median<=1)||!(pooled>=0&&pooled<=1))continue;
      const r={key,label:[series,kind==='trainer'?'トレーナーズ':'ポケモン',rarity].filter(Boolean).join('・'),cards:n,median,pooled,low:median<data.lowMedian};
      for(const id of ids.split(','))index.set(id,r);
    }
    if(psa10RateRefRevision===revision){psa10RateRefIndex=index;psa10RateRefAsOf=String(data.asOf||'');}
  }).catch(()=>{});
  return psa10RateRefRequest;
}
async function ensurePsa10RateRef(cards) {
  if(!cards.length)return;
  const revision=uiDataManifest?.revision||'legacy';
  await loadPsa10RateRef();if(psa10RateRefRevision!==revision)return;
  let refreshCardWarnings = false;
  for (const list of document.querySelectorAll("[data-look-warnings]")) {
    const reference = psa10RateRefIndex?.get(list.dataset.lookWarnings);
    if (!reference?.low) continue;
    if (list.classList.contains("card-alert")) {
      if (!list.hasAttribute("data-card-low-rate")) refreshCardWarnings = true;
      continue;
    }
    const existing = list.querySelector('[data-buy-warning="lowRate"]');
    if (!existing) list.insertAdjacentHTML("beforeend", `<li class="caution" data-buy-warning="lowRate">${lookWarningLabels.lowRate}</li>`);
  }
  const byId=new Map(cards.map(c=>[c.id,c]));
  for(const el of document.querySelectorAll('[data-psa10-rate-ref]')){
    const card=byId.get(el.dataset.psa10RateRef);if(card)window.KeyedCardRenderer.replaceContent(el,psa10RateRefPanel(card));
  }
  if (refreshCardWarnings) render();
}
async function ensureGemRateReference(cards) {
  const revision=uiDataManifest?.revision||'legacy';
  if(gemRateReferenceRevision!==revision){gemRateReferenceRevision=revision;gemRateReferencePayload=null;gemRateReferenceRequest=null;gemRateReferenceFailed=false;}
  const ids=uiDataManifest?.referenceDisplayIds||[],known=new Set(ids);
  if(!cards.some(c=>known.has(c.id)))return;
  if(!gemRateReferenceRequest)gemRateReferenceRequest=fetchJsonMaybe('./data/gemrate-reference-summary.json').then(data=>{
    if(!data||!((data.version===1&&data.scope==='received-csv-reference-50'&&ids.length===50)||(data.version===2&&data.scope==='reviewed-csv-reference'))||data.source!=='GemRate'||data.grader!=='PSA'
      ||!data.cards||Array.isArray(data.cards)||Object.keys(data.cards).length!==ids.length
      ||Object.keys(data.cards).some(id=>!known.has(id)))throw Error('Reference summary incompatible');
    if(data.population&&(data.population.version!==1||data.population.rule!=='same-source-exact-print-dated-v1'
      ||!window.GemRatePopModel||!data.population.cards||Object.keys(data.population.cards).length!==ids.length
      ||Object.entries(data.population.cards).some(([id,p])=>!known.has(id)||!window.GemRatePopModel.valid(data.cards[id],p))))throw Error('GemRate observation summary incompatible');
    if(gemRateReferenceRevision===revision)gemRateReferencePayload=data;
  }).catch(()=>{if(gemRateReferenceRevision===revision)gemRateReferenceFailed=true;});
  await gemRateReferenceRequest;if(gemRateReferenceRevision!==revision)return;
  const byId=new Map(cards.map(c=>[c.id,c]));
  for (const el of document.querySelectorAll('[data-compact-pop]')) {
    const card=byId.get(el.dataset.compactPop);
    if(card)el.textContent=compactPsaGrowth(card);
  }
  for (const el of document.querySelectorAll('[data-gemrate-pop-growth]')) {
    const card = byId.get(el.dataset.gemratePopGrowth);
    if (card) window.KeyedCardRenderer.replaceContent(el, gemRateGrowthPanel(card));
  }
  for(const el of document.querySelectorAll('[data-grade-reference]')){
    const card=byId.get(el.dataset.gradeReference);if(!card)continue;
    const html=gemRateReferenceHeader(card);if(html)window.KeyedCardRenderer.replaceContent(el,html);
    else if(!html&&ids.includes(card.id)&&!el.querySelector('[data-gemrate-failure]')){
      const note=gemRateReferenceFailed?'GemRate参考値の読込失敗／旧公式保存値を表示':'GemRate参考値は仕様・日時確認待ち／旧公式保存値を表示';
      el.insertAdjacentHTML('beforeend',`<small class="price-stale" data-gemrate-failure>${note}</small>`);
    }
  }
  for(const el of document.querySelectorAll('[data-psa-pop-glance]')){
    const card=byId.get(el.dataset.psaPopGlance);if(card)window.KeyedCardRenderer.replaceContent(el,psaPopGlance(card,el.dataset.popDetail==='true'));
  }
  for(const el of document.querySelectorAll('[data-pop-detail-card]')){
    const card=byId.get(el.dataset.popDetailCard),html=card&&gemRatePopulationPanel(card);
    if(html){window.KeyedCardRenderer.replaceContent(el,html);bindPsaHistoryDetails(el);}
  }
}
function gradeRateSummary(card, trial = null) {
  const official = card.official;
  const rate = official?.savedRate ?? official?.rate;
  const assumptions = card.buyLimits?.clean?.assumptions;
  const assumed = trial?.assumedRate ?? assumptions?.hitRate;
  const source = trial?.rateSource || assumptions?.hitRateSource || "未取得";
  const held = state.psaSpecificationHeld[card.id];
  const missingLabel = held ? "仕様不一致で保留" : "未取得";
  return `<div class="grade-rate-summary"><div data-grade-reference="${escapeHtml(card.id)}">${gemRateReferenceHeader(card) || `<span>PSA10取得率</span><small>PSA公式・保存値</small><strong class="${Number.isFinite(rate) ? "" : "value-unavailable"}">${Number.isFinite(rate) ? `${rate.toFixed(1)}%` : missingLabel}</strong><small>${Number.isFinite(official?.total) ? `母数 TOTAL ${fmt.format(official.total)}枚／10 ${Number.isFinite(official.ten) ? fmt.format(official.ten) : "未取得"}枚` : "母数未取得"}／確認 ${escapeHtml(cardDate(official?.f || held?.f))}</small>${held ? `<small class="price-stale">通常版POPで代用しません。${escapeHtml(held.reason)} <a href="${escapeHtml(held.u)}" target="_blank" rel="noreferrer">公式候補</a></small>` : ""}`}</div><div><span>計算採用10率</span><strong class="${Number.isFinite(assumed) ? "" : "value-unavailable"}">${Number.isFinite(assumed) ? `${(assumed * 100).toFixed(1)}%` : "未取得"}</strong><small>${escapeHtml(recentGradeNote(official) || source)}。公式比率は目視選別後の成功保証ではありません。</small></div></div><div data-psa-pop-glance="${escapeHtml(card.id)}">${psaPopGlance(card)}</div>`;
}

function currentMarketProfitPanel(view, summaryShown = false) {
  const money = value => `¥${fmt.format(Math.round(value))}`;
  const profit = signedExpectedMoney(view.economics?.expectedProfit);
  const lower = signedExpectedMoney(view.psa9Profit);
  const investmentLabel = view.basis === 'current-target' ? '買値＋鑑定費＋投下諸費用' : '買値＋鑑定費';
  return `<div class="current-market-profit">${summaryShown ? "" : `<div><span>現相場の期待利益・利益率</span><strong class="${profit.className}">${profit.text}／${cardPercent(view.economics?.expectedRoi)}</strong><small>${escapeHtml(view.purchaseSource || "購入価格未取得")} × 現在相場／${escapeHtml(view.exitLabel || "出口未取得")}。分母は${investmentLabel}。</small></div>`}<div><span>PSA9時損益（${escapeHtml(view.psa9Type || "未取得")}）</span><strong class="${lower.className}">${lower.text}</strong><small>採用PSA9売価 ${Number.isFinite(view.lowerGradePrice) ? money(view.lowerGradePrice) : "未取得"}／確認 ${escapeHtml(cardDate(view.psa9UpdatedAt))}。フリマ出口・費用控除後。</small></div></div>`;
}

const CANDIDATE_BOUNDARY_WIDTH = 0.02;
const CANDIDATE_BOUNDARY_STORAGE = 'pokeka-candidate-boundary-v1';
let candidateBoundaryHistory = [];

function candidateBoundaryBounds(filters, width) {
  const minimum = ['efficiencyMin','purchaseHeadroomMin','psa9RatioMin','minRoi','minExpectedRoiFilter','minExpectedProfitFilter'];
  const maximum = ['purchaseHeadroomMax','psa9RatioMax'];
  const adjust = (value, direction) => Number.isFinite(value) ? value + direction * Math.abs(value) * width : value;
  return Object.fromEntries([...minimum.map(field => [field, adjust(filters[field], -1)]),
    ...maximum.map(field => [field, adjust(filters[field], 1)])]);
}

function candidateBoundaryEvidence(card, now) {
  const quality = card.dataQuality;
  return !quality?.dataShortage && !quality?.manualReview && !decisionModel.hasBlockingDataAnomaly(quality)
    && !card.identityReviewRequired && !state.psaSpecificationHeld?.[card.id]
    && !card.priceIntegrity?.disputed && !(card.priceAggregation?.comparison || card.priceAggregation)?.conflicted
    && !card.buybackAggregation?.conflicted && explorationMetrics.offerPrice(card.currentStoreOffer, now) != null;
}

function candidateBoundaryMatch(card, reasons, bounds) {
  // Only these numeric conditions can differ between the strict and display-only evaluations.
  if (!reasons.length || reasons.some(reason => !['利益条件','仕入れ余裕率条件','単体年換算資金効率条件','国内PSA9比率'].includes(reason))) return false;
  return computeCardSearchExclusions(card, {}, bounds).length === 0;
}

function candidateBoundaryKey() {
  const params = buildShareUrl().searchParams;
  for (const field of ['candidateBoundary','sort']) params.delete(field);
  params.sort();
  return JSON.stringify([params.toString(), state.specifiedImplicitInputs || []]);
}

function candidateSearchResults(cards) {
  const strict = withSettingsPass(() => cards.filter(passesCardSearch), {finishedCards:true});
  const boundary = new Set();
  if (!state.candidateBoundary || !['combined','specified'].includes(state.purchaseMode)
      || state.goConfidenceFilter !== 'all' || state.fundingOnly || (state.diagnosticSearch && normalize(state.q))) return {strict,boundary};
  const key = candidateBoundaryKey();
  let history = candidateBoundaryHistory;
  try {
    const saved = JSON.parse(localStorage.getItem(CANDIDATE_BOUNDARY_STORAGE));
    if (Array.isArray(saved)) history = saved;
  } catch { /* A tab can keep its own observations when browser storage is unavailable. */ }
  const previous = new Set(history.find(entry => entry?.key === key && Array.isArray(entry.ids))?.ids);
  const now = Date.now();
  const next = strict.filter(card => candidateBoundaryEvidence(card, now)).map(card => card.id);
  if (previous.size) {
    const matched = new Set(strict);
    const bounds = candidateBoundaryBounds(state, CANDIDATE_BOUNDARY_WIDTH);
    for (const card of cards) {
      if (!previous.has(card.id) || matched.has(card) || !candidateBoundaryEvidence(card, now)) continue;
      if (candidateBoundaryMatch(card, cardSearchExclusions(card), bounds)) {
        boundary.add(card);
        next.push(card.id);
      }
    }
  }
  const updated = [{key,ids:next.sort()}, ...history.filter(entry => entry?.key !== key).slice(0, 7)];
  candidateBoundaryHistory = updated;
  if (JSON.stringify(updated) !== JSON.stringify(history)) {
    try { localStorage.setItem(CANDIDATE_BOUNDARY_STORAGE, JSON.stringify(updated)); } catch { /* Keep this tab's observations. */ }
  }
  return {strict,boundary};
}

let challengeConfig = null;
const challengeRecordsKey = 'pokeka-challenge-purchases-v1';
const challengeMode = () => new URL(window.location.href).searchParams.get('challenge') === '1';

function challengeTierCandidate(card, {config = challengeConfig, listingReasons, listingCount, reasons} = {}) {
  if (!window.ChallengeTier || !config || state.purchaseMode === 'snkr-raw' || card.purchaseDecision?.verdict === 'GO') return null;
  const days = config.plans.includes(state.psaPlan) && !psaPlanProblem() ? psaPlanLockDays(selectedPsaPlan()) : null;
  if (days == null) return null;
  const buy = explorationMetrics.offerPrice(card.currentStoreOffer);
  if (!(buy > 0) || !Number.isFinite(card.official?.rate) || !(card.psa10 > 0)
    || !explorationMetrics.inRange(buy, state.actualPurchaseMin, state.actualPurchaseMax)) return null;
  const verified = listingCount == null && state.verifiedListingStatus === 'ready' ? verifiedListingView(card)?.current : null;
  const listings = listingCount ?? (verified?.stale === false ? verified.lower : 0);
  const availableListings = Math.max(Number(card.snkPsa10Count) || 0, Number(listings) || 0);
  if (!(card.psaTx30d >= 1 || availableListings >= 1)) return null;
  const extraReasons = listingReasons ?? verifiedListingExclusions(card);
  if (extraReasons.length) return null;
  const urlReasons = reasons ?? cardSearchExclusions(card, {diagnostic: false});
  if (urlReasons.length && computeCardSearchExclusions(card, {diagnostic: false, ignoreCap: true}).length) return null;
  const input = buildScenarioInput(card, 'clean', card.psa10);
  const exit = card.buyLimits?.clean?.buybackExit;
  const policy = marketplaceFallbackState(card, exit).active ? 'marketplace' : state.exitPolicy;
  const anchor = policy !== 'marketplace' && storeBuybackExitUsable(exit) ? {
    grossCurrent: decisionModel.median(exit.trustedRows.map(row => row.conservativePrice)),
    deductionRate: exit.scenarios.current.deductionRate, travelCost: exit.travelCost,
  } : null;
  const basis = { buy, psa10: card.psa10, fee: input.fee, saleFeeRate: input.saleFeeRate, saleExtraCost: input.saleExtraCost,
    hitRate: input.assumptions.hitRate, lowerGradePrice: input.assumptions.lowerGradePrice,
    ...(input.assumptions.psa9ConditionFactor != null && {psa9ConditionFactor: input.assumptions.psa9ConditionFactor}),
    days, exit: policy, buyback: anchor };
  return window.ChallengeTier.qualify(config, {eligible: true, verdict: card.purchaseDecision?.verdict,
    trades30: card.psaTx30d, listings: availableListings, raw: card.torecaPrice, basis});
}

// The funds typed in the digest stay on the device (and its private sync). Without them only the shares are shown.
function challengeBudget() {
  let funds = 0;
  try { funds = Number(localStorage.getItem('pokeka-digest-funds')); } catch {}
  return funds > 0 ? window.ChallengeTier.budget(challengeConfig, funds) : null;
}

function challengeCardPanel(row) {
  const model = window.ChallengeTier, budget = challengeBudget();
  const line = (label, pct, value) => `<span>${label} ${pct}% <b>${signedExpectedMoney(value.profit).text}／${value.roi.toFixed(1)}%</b></span>`;
  return `<section class="challenge-card" aria-label="挑戦枠の試算">
    <strong>仕入れ値 ¥${fmt.format(row.basis.buy)} · ${model.bandLabel(row.band)}</strong>
    ${line('下値', row.band.lowPct, row.low)}${line('中央', row.band.medianPct, row.median)}
    <span>PSA10率 今 ${(row.basis.hitRate * 100).toFixed(0)}% · 必要 ${row.required == null ? '100%でも不足' : (row.required * 100).toFixed(0) + '%'}</span>
    ${row.eye ? `<small>目利きしだい：目で見て状態のよいものを選べば届く範囲（+${challengeConfig.eyeUpliftPts}ポイントまで）。上の利益は今の率での計算です。</small>` : ''}
    <small>1枚の資金目安 ${budget ? `¥${fmt.format(budget.perCard)}` : `資金の${challengeConfig.challengeCardPct}%まで`}</small>
  </section>`;
}

// "目利きしだい" in the ordinary list (owner request 2026-12-01: make it stand out). Display only:
// the rate the card has now and the rate the challenge tests need, from the same ChallengeTier result.
function eyeCalloutHtml(row) {
  const now = Math.round(row.basis.hitRate * 100), need = Math.round(row.required * 100);
  return `<div class="eye-callout"><strong>目利きしだい</strong><span>PSA10率 今 ${now}% → 必要 ${need}%（あと${Math.max(0, need - now)}ポイント）</span><small>状態のよい1枚を目で選べば届く範囲（+${challengeConfig?.eyeUpliftPts ?? 10}ポイントまで）。挑戦枠の試算で、今の率のままでは届きません。</small></div>`;
}

function renderChallengeHeader(active, count, eyeCount = 0) {
  const header = document.getElementById('challengeHeader');
  if (!header) return;
  header.hidden = !active;
  if (!active) return;
  const normalUrl = buildShareUrl();
  normalUrl.searchParams.delete('challenge');
  const ready = challengeConfig && window.ChallengeTier, budget = ready && challengeBudget();
  header.innerHTML = `<h2>挑戦枠 <small>${ready ? count + '枚' + (eyeCount ? `（うち目利きしだい ${eyeCount}枚）` : '') : ''}</small></h2>
    <p>${!ready ? '挑戦枠の設定を読み込めませんでした。' : budget ? `資金の目安 合計 ¥${fmt.format(budget.total)}／1枚 ¥${fmt.format(budget.perCard)}` : `資金の${challengeConfig.challengeShare}%まで・1枚${challengeConfig.challengeCardPct}%まで`} </p>
    <a href="${escapeHtml(normalUrl.href)}">通常の候補を開く</a>`;
}

function readChallengeRecords() {
  const saved = localStorage.getItem(challengeRecordsKey);
  return saved ? window.ChallengeTier.mergeRecords([], JSON.parse(saved), window.ChallengeTier.jstDay(Date.now())) : [];
}

function writeChallengeRecords(records) {
  localStorage.setItem(challengeRecordsKey, JSON.stringify({version: 1, records}));
  globalThis.PokekaSync?.changed(challengeRecordsKey);
}

function renderChallengeRecords(cards) {
  const panel = document.getElementById('challengeRecords');
  if (!panel?.open || !window.ChallengeTier) return;
  const target = panel.querySelector('[data-challenge-record-list]');
  const today = window.ChallengeTier.jstDay(Date.now());
  const byId = new Map(cards.map(card => [card.id, card]));
  try {
    const rows = readChallengeRecords();
    target.innerHTML = rows.length ? rows.slice().reverse().map(row => {
      const due = window.ChallengeTier.addDays(row.date, row.basis.days);
      const card = byId.get(row.id);
      const matches = card && (card.identityKey || '') === row.identity;
      const lowerGradePrice = matches ? buildScenarioInput(card, 'clean', card.psa10).assumptions.lowerGradePrice : null;
      const economics = matches ? window.ChallengeTier.economics({...row.basis, lowerGradePrice}, card.psa10, row.result) : null;
      const result = row.result === null ? '' : row.result ? 'PSA10 だった' : 'PSA10 にならなかった';
      const status = result || (today < due ? '返却待ち' : `<button type="button" data-challenge-grade="${row.key}" data-psa10="1">PSA10 だった</button>
        <button type="button" data-challenge-grade="${row.key}" data-psa10="0">PSA10 にならなかった</button>`);
      return `<li><strong>${escapeHtml(row.name)}</strong><span>${row.date} · ${escapeHtml(availablePsaPlans().find(p => p.id === row.plan)?.name || row.plan)} · ¥${fmt.format(row.basis.buy)}</span>
        <span>返却目安 ${due} · ${status}</span><span>現在相場での${row.result === null ? '期待' : ''}損益 ${economics?.profit == null ? '相場未取得' : signedExpectedMoney(economics.profit).text}${row.result === false ? '（PSA9相当）' : ''}</span></li>`;
    }).join('') : '<li>このブラウザに購入記録はありません。</li>';
  } catch {
    target.textContent = 'このブラウザの購入記録を読み込めません。';
  }
}

let commitCardRows;
let candidateEntryPublished = null;
const candidateEntryFallback = '入り確認の情報が未取得または48時間を超えたため、通常の検索結果を表示しています。';
function candidateEntryUrlKey(value) {
  if (!value) return null;
  const url = new URL(value);
  url.searchParams.delete('card');
  url.searchParams.sort();
  return url.searchParams.toString();
}
function candidateEntryView(profile, published, now = Date.now()) {
  if (!profile) return null;
  const file = published?.snapshot;
  const age = now - Date.parse(file?.at);
  const pending = file?.profiles?.[profile.entry?.urlHash];
  const confirmed = published?.digest?.current?.ids?.[profile.id];
  if (!(age >= 0 && age <= 48 * 3600000) || file.at !== published.digest?.auditAt
    || !pending || Array.isArray(pending) || typeof pending !== 'object' || !Array.isArray(confirmed)) return {notice:candidateEntryFallback};
  return {pending, confirmed:new Set(confirmed), retained:new Set(profile.entry.baselineRetained),
    boundary:new Set((profile.entry.boundaryIds || []).filter(id => !profile.entry.boundaryUntil || Date.parse(profile.entry.boundaryUntil[id]) >= now)),
    recent:(profile.entry.recentDepartures || [])
      .filter(row => now-Date.parse(row.at) >= 0 && now-Date.parse(row.at) <= 72 * 3600000)};
}
async function loadCandidateEntry(url) {
  const params = new URL(url).searchParams, plain = plainSearchUrl(new URL(url));
  if (!plain && (params.get('calcBuy') !== 'median' || !params.has('lock'))) return;
  const read = async file => {
    try {
      const res = await fetch('./data/'+file, {cache:'no-store', signal:AbortSignal.timeout(4000)});
      return res.ok ? await res.json() : null;
    } catch { return null; }
  };
  if (plain) {
    publishedSheetLines = readPublishedSheet(await read('daily-digest.json'));
    return;
  }
  const [snapshot,digest] = await Promise.all([read('candidate-entry.json'),read('daily-digest.json')]);
  const key = candidateEntryUrlKey(url);
  const profiles = (digest?.profiles || []).filter(profile => profile.entry || /^[VB]-median-main-/.test(profile.id));
  const profile = profiles.find(p => [p.url, p.entry?.effectiveUrl].some(value => candidateEntryUrlKey(value) === key));
  candidateEntryPublished = {snapshot,digest,profile};
}
function currentCandidateEntry() {
  const loaded = candidateEntryPublished;
  if (!loaded?.profile || challengeMode()) return null;
  const key = candidateEntryUrlKey(buildShareUrl());
  const profileKey = candidateEntryUrlKey(loaded.profile.entry?.effectiveUrl);
  // Older digests have only the saved URL and just need the fallback notice.
  loaded.effectiveKey ??= key;
  return key === (profileKey || loaded.effectiveKey) ? candidateEntryView(loaded.profile, loaded) : null;
}
function confirmedCandidateRows(cards, entryView) {
  return cards.filter(card => entryView.confirmed.has(card.id) && !Object.hasOwn(entryView.pending, card.id)
    && (entryView.retained.has(card.id) || cardSearchExclusions(card).length === 0));
}
function renderCandidateEntryNotes(view, cards, shareUrl, individual) {
  const notes = document.getElementById('candidateEntryNotes');
  if (!notes) return;
  notes.hidden = !view || individual;
  if (notes.hidden) {notes.innerHTML = '';return;}
  if (view.notice) {notes.innerHTML = '<p role="status">'+escapeHtml(view.notice)+'</p>';return;}
  const byId = new Map(cards.map(card => [card.id, card]));
  const list = (title, rows) => rows.length ? '<section><h3>'+title+'</h3><ul>'+rows.map(row => {
    const url = new URL(shareUrl);
    url.searchParams.set('card', row.id);
    return '<li><a href="'+escapeHtml(url.href)+'">'+escapeHtml(byId.get(row.id)?.name || row.name || row.id)+'</a><small>'+escapeHtml(row.details)+'</small></li>';
  }).join('')+'</ul></section>' : '';
  const pending = Object.entries(view.pending).filter(([id]) => byId.has(id))
    .map(([id, at])=>({id,details:'初回確認 '+formatJstTimestamp(at)}));
  const recent = view.recent.filter(row=>!view.confirmed.has(row.id) && !Object.hasOwn(view.pending,row.id))
    .map(row=>({...row,details:'外れた理由 '+(row.reasons?.join('／') || '条件に不適合')}));
  notes.innerHTML = list('入り確認中（次の更新で確定）',pending)+list('直近まで候補',recent);
  notes.hidden = !notes.innerHTML;
}
function candidateSoldOutHtml(basis, offer = null) {
  if (!basis) return '';
  const cap = basis.storeCap;
  const buy = basis.onlineUnavailable ? '<b>通販在庫なし・店頭で'+(Number.isFinite(cap) ? '上限'+fmt.format(cap)+'円まで' : '上限算出不可')+'</b>' : '';
  const evidence = basis.rows.map(row => '<li>'+escapeHtml(row.source)+' '+(isHeadlineOffer({source:row.source,value:row.price},offer)?'上の最安':fmt.format(row.price)+'円')+'（'+escapeHtml(cardDate(row.observedAt))+'）</li>').join('');
  return '<div class="candidate-sold">'+buy+'<details><summary>売り切れの値段を含む相場</summary><ul>'+evidence+'</ul></details></div>';
}

const lookMajorSources = ["toreca", "hareruya2", "shopBuyback", "marketAnalysis", "psaOfficial", "psaJapan"];
const lookWarningLabels = {
  skip: "サイト判定は見送り",
  boundary: "境目・条件を再確認",
  challenge: "挑戦枠のみ",
  lowRate: "PSA10取得率が低い",
  formal: "正式条件のみ",
  period: "期間不一致・購入GO保留",
  single: "1店のみ・他店と未比較",
  onlineOver: "通販上限超え",
  stressOver: "ギリギリ超え・見送り",
  outside: "条件外・購入保留",
};

function lookPreference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem("pokeka-look-" + key);
    localStorage.setItem("pokeka-look-" + key, value);
    if (key === "view") globalThis.PokekaSync?.changed("pokeka-look-view");
  } catch { /* View preferences are optional. */ }
}

function initializeLook() {
  const theme = document.getElementById("lookTheme");
  if (!theme) return;
  document.addEventListener("error", event => {
    const photo = event.target.closest?.("[data-look-zoom]");
    if (photo) photo.remove();
    else if (event.target.matches?.("[data-look-image]")) event.target.hidden = true;
  }, true);
  const applyTheme = value => {
    document.body.dataset.lookTheme = value;
    theme.textContent = value === "dark" ? "明るい画面" : "暗い画面";
  };
  applyTheme(lookPreference("theme") === "light" ? "light" : "dark");
  theme.addEventListener("click", () => {
    const value = document.body.dataset.lookTheme === "dark" ? "light" : "dark";
    applyTheme(value);
    lookPreference("theme", value);
  });
  const buttons = [...document.querySelectorAll("[data-look-view]")];
  const applyView = view => {
    els.grid.dataset.lookView = view;
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.lookView === view));
  };
  const individual = new URL(window.location.href).searchParams.has("card");
  const applySavedView = () => applyView(!siteLookupMode && !individual && lookPreference("view") === "gallery" ? "gallery" : "list");
  applySavedView();
  for (const button of buttons) button.addEventListener("click", () => {
    applyView(button.dataset.lookView);
    lookPreference("view", button.dataset.lookView);
  });
  els.grid.addEventListener("click", event => {
    const photo = event.target.closest("[data-look-zoom]");
    if (photo) { openCardPhoto(photo.querySelector("img")); return; }
    const more = event.target.closest("[data-card-warning-more]");
    if (more) {
      applyView("list");
      openCardWarningEvidence(more.closest("[data-card-id]"));
      return;
    }
    const button = event.target.closest("[data-look-open]");
    if (!button) return;
    applyView("list");
    lookPreference("view", "list");
    const row = button.closest("[data-card-id]");
    const details = row.querySelector("[data-card-detail]");
    if (details) details.open = true;
    row.scrollIntoView({block: "start"});
    (details?.querySelector("summary") || row.querySelector(".thumb"))?.focus({preventScroll: true});
  });
  return applySavedView;
}

// The same enlarged picture as the 早見表: a tap anywhere or Esc closes it, and the browser returns the focus.
function openCardPhoto(image) {
  let zoom = document.getElementById("lookZoom");
  if (!zoom) {
    zoom = document.createElement("dialog");
    zoom.id = "lookZoom";
    zoom.append(document.createElement("img"));
    zoom.addEventListener("click", () => zoom.close());
    document.body.append(zoom);
  }
  zoom.firstChild.src = image.currentSrc || image.src;
  zoom.firstChild.alt = image.closest("[data-look-zoom]").dataset.lookZoom;
  zoom.setAttribute("aria-label", "カードの画像。押すと閉じます");
  zoom.showModal();
}

// Only the site's own picture host, as in the 早見表; a card without one keeps the plain heading.
function lookupPhoto(card, title) {
  if (!/^https:\/\/[a-z0-9.-]+\.r2\.dev\//i.test(card.img || "")) return "";
  return `<button type="button" class="look-photo" data-look-zoom="${escapeHtml(title)}" aria-label="${escapeHtml(title)}の画像を大きくする"><img src="${escapeHtml(card.img)}" alt="" width="60" height="84" loading="lazy" decoding="async" /></button>`;
}

function openCardWarningEvidence(row) {
  const id = row.dataset.cardId;
  let evidence = row.querySelector("[data-card-evidence]");
  if (!evidence) {
    state.openCardDetails.add(id);
    render();
    evidence = els.grid.querySelector(`[data-card-id="${CSS.escape(id)}"] [data-card-evidence]`);
  }
  if (evidence) {
    evidence.closest("[data-card-detail]").open = true;
    evidence.open = true;
    const summary = evidence.querySelector("summary");
    summary.focus({preventScroll: true});
    summary.scrollIntoView({block: "nearest"});
  }
}

function lookMoney(value, missing = "—") {
  return Number.isFinite(value) ? `${fmt.format(Math.round(value))}円` : missing;
}

function lookConditions() {
  const applies = id => window.SearchControls.applicable(id, state) && specifiedFilterEnabled(state.purchaseMode, id);
  const parts = [];
  if (applies("expectedProfitFilterInput") && state.minExpectedProfitFilter != null) parts.push(`期待利益 ${lookMoney(state.minExpectedProfitFilter)}以上`);
  if (applies("expectedRoiFilterInput") && state.minExpectedRoiFilter != null) parts.push(`期待利益率 ${fmt.format(state.minExpectedRoiFilter)}%以上`);
  if (applies("psaMaxInput") && state.maxPsa10 > 0) {
    parts.push(`PSA10 ${state.minPsa10 > 0 ? lookMoney(state.minPsa10) + "〜" : ""}${lookMoney(state.maxPsa10)}${state.minPsa10 > 0 ? "" : "以下"}`);
  } else if (applies("psaMinInput") && state.minPsa10 > 0) parts.push(`PSA10 ${lookMoney(state.minPsa10)}以上`);
  for (const [id, label, min, max] of [
    ["saleTx7MinInput", "素体7日", state.minSaleTx7, state.maxSaleTx7],
    ["psaTx7MinInput", "PSA10 7日", state.minPsaTx7, state.maxPsaTx7],
    ["saleTxMinInput", "素体30日", state.minSaleTx, state.maxSaleTx],
    ["psaTxMinInput", "PSA10 30日", state.minPsaTx, state.maxPsaTx],
  ]) {
    if (applies(id) && (min > 0 || max != null)) parts.push(`${label}取引 ${min > 0 ? fmt.format(min) + (max == null ? "件以上" : "〜") : ""}${max == null ? "" : fmt.format(max) + "件" + (min > 0 ? "" : "以下")}`);
  }
  const plan = els.psaPlanInput.selectedOptions[0]?.textContent || state.psaPlan;
  const summary = document.getElementById("lookConditions");
  summary.textContent = "載せている条件　" + [plan, ...parts].join("・");
  summary.title = summary.textContent;
}

function lookLowRate(card, published) {
  const reference = psa10RateRefRevision === (uiDataManifest?.revision || "legacy") && psa10RateRefIndex?.get(card.id);
  return Boolean(reference?.low || published?.low);
}

function lookCardWarnings(card, {onBoundary, historyBoundary, margin, challengeOnly, published, diagnostic}) {
  const offer = card.currentStoreOffer?.value;
  const {online, stress: breakEven} = threeLineLimits(card);
  const stress = sheetStressLine(card) ?? breakEven;
  const risks = published?.risks || [];
  return Object.entries({
    skip: card.purchaseDecision?.verdict === "見送り" || risks.includes("サイト判定は見送り"),
    stressOver: offer > 0 && Number.isFinite(stress) && offer > stress,
    boundary: onBoundary || historyBoundary || margin?.pct <= CANDIDATE_BOUNDARY_WIDTH * 100 || risks.includes("条件から外れかけ（境目）"),
    challenge: challengeOnly || risks.some(risk => risk.startsWith("挑戦枠のみ")),
    lowRate: lookLowRate(card, published),
    formal: published?.from?.includes("正式条件") && !published.from.includes("マイ条件"),
    period: card.forecastPeriodMismatch,
    single: state.singleShopBuy && cardEfficiency(card)?.singleShop,
    onlineOver: offer > 0 && Number.isFinite(online) && offer > online,
    outside: diagnostic,
  }).filter(([, active]) => active).map(([key]) => key);
}

function lookWarningMarkup(warnings, id) {
  return `<ul class="look-warnings" aria-label="購入前の注意" data-look-warnings="${escapeHtml(id)}">${warnings.map(key => {
    const label = lookWarningLabels[key];
    return `<li data-buy-warning="${key}">${label}</li>`;
  }).join("")}</ul>`;
}

function cardCautionsMarkup(id, {buyWarnings, warnings, shortageReasons = [], marketWarnings, psa9Loss, stockNote, verdict, verdictWarning, periodWarning}) {
  const notices = new Map();
  const labels = {skip: "サイト判定は見送り", stressOver: "ギリギリ超え", boundary: "条件の境目",
    period: "期間不一致", single: "1店のみ", onlineOver: "通販上限超え", outside: "条件外"};
  const add = (label, note, {key = "", tone = "caution", priority = 2, shown = false} = {}) => {
    const entry = notices.get(label) || {label, key, tone, priority, shown, notes: new Set()};
    entry.notes.add(note || label);
    notices.set(label, entry);
  };
  for (const key of buyWarnings) {
    const shown = key === verdictWarning || (key === "outside" && verdict === "条件外") || (key === "skip" && verdict === "見送り");
    const priority = ["stressOver", "onlineOver", "skip"].includes(key) ? 0 : ["period", "single"].includes(key) ? 1 : 2;
    add(labels[key] || lookWarningLabels[key], key === "period" ? periodWarning || lookWarningLabels[key] : lookWarningLabels[key],
      {key, tone: key === "formal" ? "info" : "caution", priority, shown});
  }
  for (const warning of new Set(warnings.filter(Boolean))) {
    const short = compactWarningText([warning]);
    const label = /^非10はPSA9/.test(short) ? "PSA9で仮試算" : /^PSA9は集計値/.test(short) ? "PSA9は集計値" : short;
    add(label, warning, {tone: shortageReasons.includes(warning) ? "info" : "caution", priority: /赤字|損失|利益余裕なし/.test(warning) ? 0 : 2});
  }
  for (const warning of marketWarnings) add(warning.label, warning.evidence);
  if (stockNote) add(stockNote);
  const lossLine = psa9Loss?.line;
  const losses = [];
  if (lossLine?.includes("約−")) losses.push(lossLine.split("（")[0].trim());
  const psa10Loss = lossLine?.match(/PSA10でも[^。]*は赤字/)?.[0];
  if (psa10Loss) losses.push(psa10Loss);
  const entries = [...notices.values()].sort((a, b) => a.priority - b.priority || Number(a.tone === "info") - Number(b.tone === "info"));
  const list = entries.filter(entry => !entry.shown);
  // At most three coloured marks per card, losses first. The rest stays readable as one grey line.
  const room = Math.max(0, 3 - losses.length), rest = list.slice(room);
  const chips = list.slice(0, room).map(({label, key, tone, notes}) =>
    `<li class="${tone}" title="${escapeHtml([...notes].join("／"))}"><span${key ? ` data-buy-warning="${key}"` : ""}>${escapeHtml(label)}</span></li>`).join("");
  const extra = rest.length ? `<li class="card-caution-more"><button type="button" data-card-warning-more aria-label="ほか ${rest.length}件、データの確かさを開く">ほか ${rest.length}件：${escapeHtml(rest.map(entry => entry.label).join("・"))}</button></li>` : "";
  const lossChips = losses.map(label => `<li class="loss" title="${escapeHtml(lossLine)}"><span>${escapeHtml(label)}</span></li>`).join("");
  const lossEvidence = losses.length ? lossLine.match(/（([^）]+)）/)?.[1] : null;
  const evidence = [...new Set(entries.flatMap(entry => [...entry.notes]))].map(note => `<li>${escapeHtml(note)}</li>`).join("")
    + (lossEvidence ? `<li>PSA9の損益根拠 ${escapeHtml(lossEvidence)}</li>` : "");
  return {header: `<ul class="look-warnings card-alert" aria-label="購入前の注意" data-look-warnings="${escapeHtml(id)}"${buyWarnings.includes("lowRate") ? ' data-card-low-rate' : ''}>${lossChips}${chips}${extra}</ul>`,
    evidence: evidence ? `<ul class="card-evidence-notes" aria-label="注意の一覧">${evidence}</ul>` : ""};
}

function lookVerdict(card, {go, held, diagnostic, outside, challengeOnly}) {
  if (held) return {label: "確認中", tone: "pending", explanation: "候補の入りを再確認してから判断します。"};
  if (outside || diagnostic) return {label: "条件外", tone: "stop", explanation: "掲載条件を外れているため、購入は保留です。"};
  if (go) return {label: "GO", tone: "go", explanation: "相場と見込みは妥当な範囲で、上限内の在庫が確認できています。"};
  if (challengeOnly) return {label: "挑戦枠", tone: "stop", explanation: "挑戦枠の基準に当てはまります。通常の仕入れは保留です。"};
  if (card.forecastPeriodMismatch) return {label: "購入保留", tone: "pending", explanation: "返却時期と予測期間が合わないため、購入GOは保留です。"};
  if (card.purchaseDecision?.verdict === "見送り") return {label: "見送り", tone: "stop", explanation: "サイトの仕入れ判定は見送りです。"};
  if (card.purchaseDecision?.verdict === "資金不足") return {label: "資金不足", tone: "stop", explanation: "利用できる資金の条件を満たしていません。"};
  if (card.purchaseDecision?.verdict === "要確認") return {label: "要確認", tone: "pending", explanation: "価格や仕様の根拠に確認が必要です。"};
  return {label: "候補", tone: "neutral", explanation: "購入先と、状態に応じた上限を確認してください。"};
}

function renderBuyingOverview(cards, context) {
  const section = document.getElementById("todayBuying");
  if (!section) return;
  const {calculated, entryView, shareUrl, individual, published, activeChallenge, boundary} = context;
  section.hidden = individual;
  const pending = Object.keys(entryView?.pending || {});
  const pendingSet = new Set(pending);
  const retained = entryView?.retained;
  const ranked = cards.map(card => ({
    card, held: retained?.has(card.id) === true,
    go: !activeChallenge && !["current-market", "snkr-raw"].includes(state.purchaseMode)
      && !boundary.has(card) && !retained?.has(card.id)
      && !(state.diagnosticSearch && state.q && cardSearchExclusions(card, {diagnostic: false}).length)
      && presetQualifications(card).now,
    profit: state.purchaseMode === "snkr-raw" ? card.snkrRawFlip?.profit : searchProfitView(card).economics?.expectedProfit,
  }));
  const goCount = ranked.filter(row => row.go).length;
  const retainedCount = ranked.filter(row => row.held).length;
  const picks = individual ? [] : ranked.sort((a, b) => Number(b.go) - Number(a.go) || compareSearchNumbers(a.profit, b.profit)).slice(0, 3);
  if (!individual && picks.length < 3 && pendingSet.size) {
    const waiting = calculated.filter(card => pendingSet.has(card.id)).map(card => ({
      card, held: true, go: false, profit: searchProfitView(card).economics?.expectedProfit, pendingOnly: true,
    }));
    waiting.sort((a, b) => compareSearchNumbers(a.profit, b.profit));
    picks.push(...waiting.slice(0, 3 - picks.length));
  }
  document.getElementById("todayBuyingPlan").textContent = els.psaPlanInput.selectedOptions[0]?.textContent || state.psaPlan;
  document.getElementById("todayBuyingStatus").textContent = goCount ? `購入GO ${fmt.format(goCount)}枚` : `今日は GO なし${picks.length ? "" : "・条件に合う候補なし"}`;
  document.getElementById("todayBuyingStatus").setAttribute("role", "status");
  const target = document.getElementById("todayBuyingPicks");
  const html = picks.map(({card, go, held, profit, pendingOnly}) => {
    const url = new URL(shareUrl);
    url.searchParams.set("card", card.id);
    const title = escapeHtml(compactCardName(card).title);
    const warnings = lookCardWarnings(card, {onBoundary: boundary.has(card), historyBoundary: entryView?.boundary?.has(card.id),
      margin: !held && !activeChallenge && !boundary.has(card) && candidateConditionMargin(card),
      challengeOnly: activeChallenge && cardSearchExclusions(card, {diagnostic: false}).length > 0, published: published.get(card.id)});
    const image = card.img && !pendingOnly ? `<img src="${escapeHtml(card.img)}" alt="" width="93" height="130" loading="lazy" data-look-image /><span class="look-image-fallback">画像未表示</span>` : '<span>画像未表示</span>';
    const checking = held || boundary.has(card);
    return `<article class="look-pick" data-today-card="${escapeHtml(card.id)}">
      <span class="look-pick-image">${image}</span>
      <div class="look-pick-content">
        <span class="look-pick-status" data-tone="${go ? "go" : checking ? "pending" : "neutral"}">${go ? "GO" : checking ? "確認中" : "候補"}</span>
        <h3><a href="${escapeHtml(url.href)}">${title}</a></h3>
        <dl><div><dt>今の最安</dt><dd>${lookMoney(card.currentStoreOffer?.value, "未確認")}</dd></div>
        <div><dt>ギリギリ</dt><dd>${lookMoney(sheetStressLine(card), "買値なし")}</dd></div>
        <div><dt>期待利益</dt><dd class="${numericTone(profit)}">${signedExpectedMoney(profit).text}</dd></div></dl>
      </div>${lookWarningMarkup(warnings, card.id)}
    </article>`;
  }).join("");
  if (target.innerHTML !== html) target.innerHTML = html;
  target.hidden = false;
  const temperature = state.floorCalibration?.temperature;
  document.getElementById("lookTemperature").textContent = floorLearningModel?.TEMPERATURE_LABELS[temperature?.key] || "集計中";
  const confirmedCount = cards.length - boundary.size - retainedCount;
  document.getElementById("lookCandidateCounts").textContent = `確定 ${fmt.format(confirmedCount)} / 確認中 ${fmt.format(pending.length + retainedCount + boundary.size)}`;
  document.getElementById("lookGoCount").textContent = fmt.format(goCount);
  const freshness = document.getElementById("lookFreshness");
  const sources = lookMajorSources.map(key => state.updateStatus?.sources?.[key])
    .filter(source => !source?.acquisitionStopped);
  const oldest = sources.length && sources.every(source => Number.isFinite(Date.parse(source?.lastSuccessAt)))
    ? sources.reduce((a, b) => Date.parse(a.lastSuccessAt) <= Date.parse(b.lastSuccessAt) ? a : b) : null;
  const stale = !oldest || sources.some(source => source.stale);
  freshness.classList.toggle("look-stale", stale);
  freshness.querySelector("dd").textContent = oldest ? `${formatJstTimestamp(oldest.lastSuccessAt)}${stale ? "・古い" : ""}` : "時刻未確認";
  freshness.title = oldest?.label || "";
}

function lookSortMetric(card, view, sort = state.sort) {
  const key = sort.replace(/-(?:asc|desc)$/, "");
  const clean = card.buyLimits?.clean;
  const values = {
    currentBreakEven: ["現相場の損益分岐", key === "currentBreakEven" ? currentMarketView(card).cap : null, "円"],
    overall: ["銘柄品質", card.overallAssessment?.score, "点"],
    buyLimitClean: ["美品の仕入れ上限", clean?.maxPrice, "円"],
    buyLimitScratch: ["傷ありの仕入れ上限", card.buyLimits?.scratch?.maxPrice, "円"],
    roi: ["PSA10時利益率", view.psa10Roi, "%"],
    profit: ["PSA10時利益", view.psa10Profit, "円"],
    expectedRoi: ["期待利益率", view.economics?.expectedRoi, "%"],
    psaRecommend: ["判定用の年率", card.psaDecision?.annualEfficiency, "%"],
    exit: ["売りやすさ", card.overallAssessment?.exitLiquidity, "点"],
    futureScore: ["将来価格評価", card.futurePriceForecast?.score, "点"],
    floorScore: ["下値安定", card.marketStability?.score, "点"],
    storeDemand: ["店舗需要", card.buybackAnalysis?.score, "点"],
    buybackRatio: ["店舗買取率", card.buybackAnalysis?.ratioMedian, "倍"],
    downside: ["予測下落余地", card.futurePriceForecast ? -card.futurePriceForecast.downsidePct : null, "%"],
    forecastPrice: ["予測PSA10価格", card.futurePriceForecast?.predictedPrice, "円"],
    expectedProfit: ["期待利益", view.economics?.expectedProfit, "円"],
    stressExpectedProfit: ["安全側の期待利益", clean?.supplyStressAtFinal?.expectedProfit, "円"],
    stressExpectedRoi: ["安全側の期待利益率", clean?.supplyStressAtFinal?.expectedRoi, "%"],
    cardEfficiency: ["単体・年換算", key === "cardEfficiency" ? efficiencySearchValue(cardEfficiency(card)) : null, "%"],
    annualEfficiency: ["判定用の年率", card.psaDecision?.annualEfficiency, "%"],
    capitalShare: ["資金占有率", card.psaDecision?.capitalShare, "%"],
    combined30: ["総合30日の動き", card.combined30, "件"],
    combined7: ["総合7日の動き", card.combined7, "件"],
    tx: ["素体取引30日", card.saleTx30d, "件"],
    tx7: ["素体取引7日", card.saleTx7d, "件"],
    cardrushDrop30: ["ショップ在庫減30日", card.shopDrop30, "件"],
    cardrushDrop7: ["ショップ在庫減7日", card.shopDrop7, "件"],
    buyback90: ["買取掲載90日", card.buyback90, "日"],
    buyback30: ["買取掲載30日", card.buyback30, "日"],
    buyback7: ["買取掲載7日", card.buyback7, "日"],
    buybackPrice: ["店舗PSA10買取価格", card.buybackPrice, "円"],
    buybackAvg30: ["30日平均買取価格", card.buybackAvg30, "円"],
    buybackShops: ["買取掲載ショップ", card.buybackShops, "店"],
    psaTx: ["PSA10取引30日", card.psaTx30d, "件"],
    psaTx7: ["PSA10取引7日", card.psaTx7d, "件"],
    chg30: ["素体30日変動", card.chg30, "%"],
    chg7: ["素体7日変動", card.chg7, "%"],
    psa: ["PSA10相場", card.psa10, "円"],
    psaMin: ["PSA10下限", card.snkPsa10Min, "円"],
    price: ["平均美品価格", card.price, "円"],
    listings: ["掲載件数", card.snkListings, "件"],
    days: ["掲載日数", card.days, "日"],
    updated: ["更新日", card.tLastAt],
    tvel: ["サイト年利", card.tvel, "%"],
    snkrRawProfit: ["素体流し利益", card.snkrRawFlip?.profit, "円"],
    snkrRawRoi: ["素体流し利益率", card.snkrRawFlip?.roi, "%"],
    snkrRawTx30: ["素体流し取引30日", card.snkrRawFlip?.sold30Count, "件"],
  };
  const [label, value, unit] = values[key] || values.overall;
  const formatted = key === "updated" && value ? formatJstTimestamp(value).slice(0, 10)
    : Number.isFinite(value) ? `${fmt.format(unit === "%" || unit === "倍" ? Math.round(value * 10) / 10 : Math.round(value))}${unit}` : "—";
  const change = ["chg7", "chg30"].includes(key);
  return {label, formatted, tone: value < 0 ? "stop" : change && value > 0 ? "go" : "neutral"};
}

function lookSparkline(card) {
  const summary = state.psa10PeriodSummary;
  const end = Date.parse(summary?.asOf);
  if (!card || card.identityReviewRequired || !Number.isFinite(end)) return "";
  const dayMs = 86400000;
  const observations = new Map();
  const rise = summary.weeklyPsa10Rises?.[card.id];
  if (rise?.[3] === card.identityKey && rise?.[0] > 0 && rise[1] === card.snkPsa10Price) {
    observations.set(end - 7 * dayMs, rise[0]);
    observations.set(end, rise[1]);
  }
  const detail = psa10PeriodDetails.get(card.id);
  if (detail?.trend?.identityKey === card.identityKey && detail?.trend?.asOf === summary.asOf) {
    const drawdown = detail.snapshots?.[7]?.drawdown;
    if (drawdown?.peakPrice > 0 && drawdown.troughPrice > 0 && drawdown.peakDate < drawdown.troughDate) {
      observations.set(Date.parse(drawdown.peakDate), drawdown.peakPrice);
      observations.set(Date.parse(drawdown.troughDate), drawdown.troughPrice);
    }
  }
  const points = [...observations].filter(([date]) => date >= end - 7 * dayMs && date <= end).sort((a, b) => a[0] - b[0]);
  if (points.length < 2) return "";
  const prices = points.map(([, price]) => price);
  const low = Math.min(...prices), high = Math.max(...prices);
  const coords = points.map(([day, price]) => `${(70 - (end - day) / dayMs * 68 / 7).toFixed(1)},${high === low ? 10 : (17 - 14 * (price - low) / (high - low)).toFixed(1)}`).join(" ");
  const description = points.map(([day, price]) => `${new Date(day).toISOString().slice(5, 10)} ${lookMoney(price)}`).join(" ／ ");
  const label = escapeHtml("PSA10相場・直近7日の確認点 " + description);
  const tone = prices.at(-1) >= prices[0] ? "go" : "stop";
  return `<svg class="look-spark" data-tone="${tone}" viewBox="0 0 72 20" role="img" aria-label="${label}"><title>${label}</title><polyline points="${coords}" fill="none" stroke="currentColor" stroke-width="2" /></svg>`;
}

// Owner 12-29 (ナンジャモ 350/190): the sale to a shop is counted at the lowest of today's price and its 7- and 30-day averages,
// so after a sharp rise it is far below what the shops pay today. Both figures are named, or the row looks like stale data.
// Owner 12-30 (ミュウex 208/165): smaller gaps too, from 1%; below that the two figures are the same for a purchase.
function buybackBasisNote(card, exitLabel) {
  const exit = card.buyLimits?.clean?.buybackExit;
  if (!/^買取店/.test(exitLabel || "") || !(exit?.grossCurrent > 0)) return "";
  const mode = state.buybackStoreMode || "mail"; // the same shops as conservativeBuybackExit
  const prices = (card.buybackAnalysis?.rows || []).filter(row => row.valid && !row.stale && !row.quarantined && !row.campaign && !row.temporaryCampaign
    && Number(row.buybackPrice) > 0 && (mode === "selected" ? (state.selectedBuybackStores || []).includes(row.shopId) : mode === "all" || row.fulfilment !== "store")).map(row => Number(row.buybackPrice)).sort((a, b) => a - b);
  if (prices.length < 2) return "";
  const half = prices.length / 2, today = Number.isInteger(half) ? (prices[half - 1] + prices[half]) / 2 : prices[Math.floor(half)];
  if (today < exit.grossCurrent * 1.01) return "";
  return `今の買取 ¥${fmt.format(Math.round(today))}・${today >= exit.grossCurrent * 1.1 ? "上がったばかりなので" : ""}控えめに ¥${fmt.format(exit.grossCurrent)} で計算`;
}

function lookBreakdown(view, efficiency, assumedRate, offer, saleNote = "", trial = null) {
  const rate = view.assumptions?.hitRate ?? view.assumedRate;
  const psa9Net = view.economics?.lowerGradeNet ?? explorationMetrics.meanSale(view.lowerGradePrice ?? view.assumptions?.lowerGradePrice,
    view.purchasePrice ?? 0, state.fee, state.saleFeeRate, state.saleExtraCost).net;
  const basis = view.referenceBuyKind || view.purchaseKind || view.basis;
  const guideBuy = view.purchasePrice != null && ["guide", "current-target"].includes(basis);
  const rows = [
    ["素体買値", trial ? cardYen(trial.price) : guideBuy ? "上限の内訳の仕入れ目安" : view.purchasePrice != null && view.purchasePrice === offer?.price ? "上の最安と同額" : cardYen(view.purchasePrice), trial ? "素体の相場" : guideBuy ? "" : calculationBuyBasis(view)],
    ["鑑定費", cardYen(state.fee)],
    ["PSA10率", cardPercent(Number.isFinite(rate) ? rate * 100 : assumedRate)],
    ["PSA10手取り", cardYen((trial || view).psa10Net), [(trial || view).exitLabel, trial ? trial.saleNote : saleNote].filter(Boolean).join("・")],
    ["PSA9手取り", cardYen(psa9Net), "フリマ仮定"],
    ["拘束日数", cardDays(efficiency.days)],
  ];
  return `<section class="look-breakdown" aria-label="根拠"><h4>根拠</h4><table><tbody>${rows.map(([label, value, note]) =>
    `<tr><th scope="row">${label}</th><td>${value}${note ? ` <small>${escapeHtml(note)}</small>` : ""}</td></tr>`).join("")}</tbody></table></section>`;
}

function cardSection(label, markup, attributes = "") {
  return `<details class="card-section"${attributes ? ` ${attributes}` : ""}><summary>${label}</summary><div>${markup}</div></details>`;
}

function cardSupplyMaturity(card) {
  const row = state.supplyMaturityHypothesis?.cards?.[card.id];
  if (!row) return "";
  return `<p>供給成熟・需要の仮説（検証中）<br>発売後${fmt.format(row.ageMonths)}か月／素体30日${fmt.format(row.rawTrades30)}件／PSA10 30日${fmt.format(row.psaTrades30)}件／買取掲載${fmt.format(row.buybackShops30)}店${row.supplyWarning ? "／供給警戒あり" : ""}</p>`;
}

let openedIndividualCard = false;
// calc and prepareCalculatedCards are pinned by the financial-model fingerprints.
// Project only their cross-card inputs here. The lookup never publishes a projected row.
const lookupShopPrices = [
  ['cardrushStock','cardrushPrice'], ['hareruya2Stock','hareruya2Price'],
  ['yuyuteiStock','yuyuteiPrice'], ['torecacampStock','torecacampPrice'],
];
function lookupPeerRoi(card, psa10, magi) {
  const held = rawReferenceSameAsPsa10Min(card);
  const evidence = state.priceEvidence?.cards?.[card.id]?.status;
  const reference = held ? 0 : Number(card.price);
  const entries = [{
    value: card.rawReferenceHeldPrice ?? reference, kind: evidence === 'backed' ? '成約相場' : '参考価格',
    valid: !held && !card.rawReferenceHoldReason && evidence !== 'unbacked',
    updatedAt: Object.hasOwn(card,'priceObservedAt') ? card.priceObservedAt : state.sourceUpdates.toreca || meta.updatedAt,
  }];
  for (const [source,field] of lookupShopPrices) {
    const row = state[source][card.id];
    if (Number(row?.[field]) > 0) entries.push({value:Number(row[field]), kind:'販売価格',
      conditionAccepted:row.conditionAccepted !== false, updatedAt:decisionModel.shopObservation(row).priceAt,
      valid:!decisionModel.isSuspectedCardMismatch(row) && !(source === 'torecacampStock' && row.priceQuarantined === true)});
  }
  if (magi) entries.push({value:magi.magiPrice,kind:'販売価格',updatedAt:decisionModel.shopObservation(magi).priceAt});
  const asOfDate = meta.updatedAt || meta.generatedAt;
  if (priceIntegrityModel?.audit(reference,entries,{asOfDate,now:Date.now()}).disputed) return null;
  const price = Math.round(decisionModel.aggregatePrices(entries,{asOfDate,staleAfterDays:14,excludeAfterDays:45,
    minRatio:0.55,maxRatio:1.8,clusterRatio:1.35,divergencePct:35}).value);
  if (!(price > 0 && psa10 > price && price + state.fee > 0)) return null;
  const net = psa10 * Math.max(0,1-state.saleFeeRate/100) - state.saleExtraCost;
  const roi = (net - price - state.fee) / (price + state.fee) * 100;
  return Number.isFinite(roi) && roi >= -50 && roi <= 300 ? roi : null;
}

function buildLookupPeers(cards, now) {
  const peers = [];
  const peerByCard = new Map();
  const bands = new Map();
  let expires = freshnessDeadline([],now);
  // Eligibility for an expiring store offer depends on its detailed price audit.
  // If it could set the next deadline, let the full path resolve it exactly.
  let possibleShopExpiry = Infinity;
  const checkShopDate = date => {
    const end = decisionModel.observationTime(date) + 48*3600000 + 1;
    if (end > now) possibleShopExpiry = Math.min(possibleShopExpiry,end);
  };
  for (const card of cards) {
    const psa10Audit = buildPsa10Audit(card,Number(card.snkPsa10Price));
    const psa10 = Number(psa10Audit.adoptedPrice);
    const shops = Object.entries(state.shopBuybacks[card.id]?.shops || {})
      .filter(([id,shop]) => state.buybackStoreMode === 'selected' ? state.selectedBuybackStores.includes(id)
        : state.buybackStoreMode === 'all' || (shop.fulfilment || state.buybackShops[id]?.fulfilment) !== 'store')
      .map(([shopId,shop]) => ({...shop,shopId,sourceName:state.buybackShops[shopId]?.name || shopId}));
    const demand = shops.length ? buildBuybackAnalysis(card,shops,psa10) : {trustedCount:0};
    const magiRow = state.magiStock[card.id];
    const magi = magiRow && [magiRow,...(magiRow.alternates || [])].find(row =>
      row.state === 'A' && row.identityVerified === true && row.conditionAccepted === true
      && explorationMetrics.offerPrice({value:row.magiPrice,updatedAt:row.priceObservedAt,
        inventoryAt:row.inventoryObservedAt,available:row.available,fresh:true}) != null);
    for (const [source] of lookupShopPrices) {
      const row = state[source][card.id];
      if (!row) continue;
      const observed = decisionModel.shopObservation(row);
      checkShopDate(observed.priceAt);
      checkShopDate(observed.inventoryAt);
    }
    for (const id of Object.keys(purchaseOnlyShops)) {
      const row = state[id + 'Stock'][card.id];
      if (row) checkShopDate(row.observedAt);
    }
    if (magi) checkShopDate(decisionModel.shopObservation(magi).priceAt);
    expires = Math.min(expires,freshnessDeadline([{id:card.id,psa10ObservedAt:card.psa10ObservedAt,
      official:state.psaPopulation[card.id],psa10Audit,psa9Audit:buildPsa9Audit(card,0,psa10),
      magiStock:magi || card.magiStock,buybackAnalysis:demand}],now));
    const bandKey = psaPriceBand(psa10).key;
    if (!bands.has(bandKey)) bands.set(bandKey,{transactions:[],rois:[]});
    const band = bands.get(bandKey);
    const tx = Number(card.p10tv30 || 0);
    if (Number.isFinite(tx) && tx > 0) band.transactions.push(tx);
    const roi = tx >= 5 && Number(card.tv30 || 0) >= 3 && psa10 > 0 ? lookupPeerRoi(card,psa10,magi) : null;
    if (roi !== null) band.rois.push(roi);
    const {trustedCount,score,absoluteStrongEligible} = demand;
    const peer = {id:card.id,psa10,roi,band,buybackAnalysis:{trustedCount,score,absoluteStrongEligible}};
    peers.push(peer);
    peerByCard.set(card,peer);
  }
  if (possibleShopExpiry < expires || Date.now() >= expires) return null;
  marketModel.applyStoreDemandRelativeRanking(peers,{strongShare:0.3});
  for (const band of bands.values()) {
    band.txMedian = band.transactions.length ? median(band.transactions) : null;
    band.roiMedian = band.rois.length ? median(band.rois) : null;
  }
  return {peerByCard,expires};
}

function calculateLookupMatches(matches, lookup) {
  const value = [];
  for (const raw of matches) {
    const peer = lookup.peerByCard.get(raw);
    if (!peer) return null;
    if (peer.calculated) {
      value.push(peer.calculated);
      continue;
    }
    const card = calc(raw);
    const {psa10,roi,band,buybackAnalysis} = peer;
    const eligible = card.psaTx30d >= 5 && card.saleTx30d >= 3 && card.price > 0 && card.psa10 > card.price
      && Number.isFinite(card.roi) && card.roi >= -50 && card.roi <= 300;
    if (!Object.is(psa10,card.psa10) || roi !== (eligible ? card.roi : null)
      || buybackAnalysis.trustedCount !== card.buybackAnalysis.trustedCount) return null;
    if (buybackAnalysis.trustedCount > 0) {
      if (buybackAnalysis.score !== card.buybackAnalysis.score
        || buybackAnalysis.absoluteStrongEligible !== card.buybackAnalysis.absoluteStrongEligible) return null;
      card.buybackAnalysis.label = buybackAnalysis.label;
      card.buybackAnalysis.relativePercentile = buybackAnalysis.relativePercentile;
    }
    card.catalogCompletion = state.catalogCompletion?.cards?.[card.id] || null;
    card.psaTxPeerMedian = band.txMedian;
    card.roiPeerCount = band.rois.length;
    card.roiPeerMedian = band.roiMedian;
    card.overallAssessment = buildOverallAssessment(card,card.official,
      combineShopStock(state.cardrushStock[card.id],state.hareruya2Stock[card.id],state.yuyuteiStock[card.id]));
    finalizeCardDecision(card);
    applyGoConfidence(card);
    Object.defineProperty(card,'searchDiagnosticReasons',{enumerable:true,configurable:true,get(){return computedSearchDiagnosticReasons(card);}});
    peer.calculated = card;
    value.push(card);
  }
  return value;
}

function siteLookupMatches(cards) {
  const query = compactSearch(state.q);
  if (!query) return [];
  if (state.catalogIndex.length) return cards.filter(card => state.searchRankById.has(String(card.id)));
  return cards.filter(card => !isForeignEdition(card) && compactSearch([card.name, card.model, card.setCode, card.cardNumber, card.setName].filter(Boolean).join(" ")).includes(query));
}

function visibleSearchCards(enriched, calculated, individualId) {
  const individualCard = individualId ? calculated.find(card => card.id === individualId) : null;
  const limit = siteLookupMode ? siteSearchLimit : state.visibleLimit;
  const visibleCards = individualId === null ? enriched.slice(0, limit) : individualCard ? [individualCard] : [];
  return {individualCard, visibleCards};
}

function render() {
  if (uiDataInvalid) { failSearch(uiDataError || new Error('公開データの版不一致。再読込してください。')); return; }
  if (searchRuntime.bootError) { failSearch(searchRuntime.bootError); return; }
  if (searchRuntime.booted && ((state.dropGuard !== "off" && state.dropGuardThresholds === undefined)
    || (state.dropGuard === "b" && state.dropGuardRecoveryRecent === undefined))) {
    searchResultStatus('loading');
    loadDropGuardData(state.dropGuard);
    return;
  }
  if (!searchRuntime.booted || searchRuntime.pending || searchRuntime.queryPending) { searchResultStatus('loading'); return; }
  const loadError = searchRuntime.catalogError || searchRuntime.queryError;
  if (loadError) { failSearch(loadError); return; }
  if (siteLookupMode && !state.q) {
    commitCardRows?.(els.grid, []);
    state.cardById = Object.create(null);
    searchRuntime.count = null;
    lastSearchTiming = null;
    clearTimeout(freshnessRenderTimer);
    searchResultStatus('idle');
    return;
  }
  // Scope search reuse to this synchronous render, including failure cleanup.
  const previous = renderMemo;
  const previousEfficiency=efficiencyRenderPass;
  efficiencyRenderPass=new WeakMap();
  renderMemo = new WeakMap();
  try { const value=renderContent(); if(value!==false)searchResultStatus('ready'); return value; }
  catch(error) { failSearch(error); throw error; }
  finally { renderMemo = previous; efficiencyRenderPass=previousEfficiency; }
}
function candidateListView(calculated, entryView, normalizedQuery) {
  if (calculated.some(isForeignEdition)) calculated = calculated.filter(card => !isForeignEdition(card));
  const compareResults = resultSorter();
  const activeChallenge = challengeMode();
  const challengeRows = new Map();
  if (activeChallenge) {
    for (const card of calculated) {
      const row = challengeTierCandidate(card);
      if (row) challengeRows.set(card, row);
    }
  }
  const {strict, boundary} = activeChallenge ? {strict: [...challengeRows.keys()], boundary: new Set()}
    : entryView?.confirmed ? {strict:confirmedCandidateRows(calculated, entryView), boundary:new Set()}
    : candidateSearchResults(calculated);
  const enriched = (boundary.size ? strict.concat([...boundary]) : strict).sort((left, right) => {
      if (normalizedQuery) {
        const leftRank = state.searchRankById.get(String(left.id)) ?? Number.MAX_SAFE_INTEGER;
        const rightRank = state.searchRankById.get(String(right.id)) ?? Number.MAX_SAFE_INTEGER;
        if (leftRank !== rightRank) return leftRank - rightRank;
      }
      return compareResults(left, right);
    });

  renderChallengeHeader(activeChallenge, strict.length, [...challengeRows.values()].filter(row => row.eye).length);
  return {strict, boundary, enriched, activeChallenge, challengeRows};
}

function siteLookupView(calculated) {
  const strict = siteLookupMatches(calculated);
  const ranks = state.searchRankById;
  if (ranks.size) strict.sort((left, right) => ranks.get(String(left.id)) - ranks.get(String(right.id)));
  return {strict, enriched: strict, boundary: new Set(), activeChallenge: false, challengeRows: null};
}

function canCalculateLookupOnly(entryView) {
  if (!siteLookupMode || !state.q || entryView || new URL(window.location.href).searchParams.has('card')) return false;
  if ([els.limitModelAudit,els.shopRateSummary,els.operationalConcentrationStat].some(auditIsOpen)
    || document.getElementById('challengeRecords')?.open) return false;
  return !(state.buybackObservationSummary?.support?.compact
    && [state.buyback7RatioMin,state.buyback30RatioMin,state.buyback75RatioMin].some(value => value != null));
}

function renderContent() {
  commitCardRows ||= window.KeyedCardRenderer.create();
  const renderStarted = performance.now();
  const normalizedQuery = normalize(state.q);
  const compactQuery = compactSearch(state.q);
  const entryView = currentCandidateEntry();
  state.formalCandidateStockWatch = entryView ? Boolean(entryView.confirmed) : undefined;
  const lookupOnly = canCalculateLookupOnly(entryView);
  const calculated = calculatedCardsForSearch(state.cards,{force:forceNextSearchCalculation,lookupOnly});
  const partialLookup = Boolean(calculatedCardCache.matches);
  forceNextSearchCalculation = false;
  const calculationMs = performance.now() - renderStarted;
  renderMemo = searchMemoFor(calculated);
  ensureSelectedBuybackPeriods(calculated);
  void ensureVerifiedListingReferences(calculated);
  if(selectedPeriodError&&[state.buyback7RatioMin,state.buyback30RatioMin,state.buyback75RatioMin].some(v=>v!=null))throw selectedPeriodError;
  if (selectedPeriodLoad || verifiedListingFields.some(key=>state[key]!=null) && !['ready','failed'].includes(state.verifiedListingStatus)) { searchResultStatus('loading'); return false; }
  if (verifiedListingFields.some(key=>state[key]!=null) && state.verifiedListingStatus==='failed') throw new Error('みんトレ出品数の検索データ取得・版照合に失敗。条件一致0件とは別です。');
  const filteringStarted = performance.now();
  if (auditIsOpen(els.limitModelAudit)) {
    state.limitModelAudit = buildLimitModelAudit(calculated);
    window.PURCHASE_LIMIT_MODEL_AUDIT = state.limitModelAudit;
    renderLimitModelAudit(state.limitModelAudit);
  }
  if (auditIsOpen(els.shopRateSummary)) renderShopRateSummary(calculated);
  if (auditIsOpen(els.marketBacktestSummary)) renderMarketBacktest();
  if (!siteLookupMode) {
    renderPresetAudit(calculated);
    renderPsa9RatioCoverage(calculated);
  }
  const {strict, boundary, enriched: matchedRows, activeChallenge, challengeRows} = siteLookupMode
    ? siteLookupView(calculated) : candidateListView(calculated, entryView, normalizedQuery);
  const order = sorters[explicitResultSort];
  const enriched = order ? [...matchedRows].sort(order) : matchedRows;
  renderChallengeRecords(calculated);
  efficiencyAuditCards = partialLookup ? null : calculated;
  efficiencyAuditFiltered = strict;
  const lookupTotal = Math.max(enriched.length, state.searchRankById.size);
  searchRuntime.count = siteLookupMode ? lookupTotal : enriched.length;
  searchRuntime.evaluatedAt = new Date().toISOString();
  renderEfficiencySummary(document.getElementById('efficiencySummary'));


  if (!siteLookupMode && els.searchDiagnostic) {
    const matchingCatalog = normalizedQuery ? calculated.filter((card) => {
      const haystack = normalize(`${card.name} ${card.model} ${card.id}`);
      const compactHaystack = compactSearch(`${card.name} ${card.model} ${card.id}`);
      return haystack.includes(normalizedQuery) || compactHaystack.includes(compactQuery) || searchIndexModel?.matchesCard(card,state.q);
    }) : [];
    const matchingCatalogCount = matchingCatalog.length;
    const incomplete = matchingCatalog.filter((card) => card.catalogCompletion?.s !== "分析可能").slice(0, 8);
    const incompleteLinks = !state.diagnosticSearch && incomplete.length
      ? `<div class="search-incomplete-list"><strong>掲載済み・分析データ不足のカード</strong>${incomplete.map((card) => {
        const url = new URL(window.location.href);
        url.searchParams.set("q", card.name);
        url.searchParams.set("diagnostic", "1");
        return `<a href="${escapeHtml(url.toString())}">${escapeHtml(card.name)} <small>不足理由を見る</small></a>`;
      }).join("")}</div>` : "";
    els.searchDiagnostic.hidden = !normalizedQuery;
    els.searchDiagnostic.innerHTML = normalizedQuery
      ? state.diagnosticSearch
        ? `<strong>診断表示中</strong><span>掲載カード ${fmt.format(matchingCatalogCount)}件を絞り込み条件外でも表示しています。各カード上部の非表示理由を確認してください。</span>`
        : enriched.length === 0 && matchingCatalogCount > 0
          ? `<strong>カードは掲載済みですが現在の条件では0件です</strong><span>「診断表示」をONにすると、見送り／高リスク・データ不足・利益条件未達・現在価格が上限超過・表示範囲外の理由を確認できます。</span>`
          : `<span>名称一致 ${fmt.format(matchingCatalogCount)}件 / 現在条件で表示 ${fmt.format(enriched.length)}件</span>`
      : "";
    if (incompleteLinks) els.searchDiagnostic.innerHTML += incompleteLinks;
  }

  els.totalStat.textContent = fmt.format(state.catalogCompletion?.summary?.siteTotal || state.cards.length);
  const yearRows = state.catalogIndex.length ? state.catalogIndex : state.cards;
  const excludedOld = state.year2020Only ? yearRows.filter((c) => { const y = releaseYearFilter.year(c, state.catalogCompletion?.cards?.[c.id]); return y != null && y < 2020; }).length : 0;
  const excludedUnknown = state.year2020Only && !state.includeUnknownYear ? yearRows.filter((c) => releaseYearFilter.year(c, state.catalogCompletion?.cards?.[c.id]) == null).length : 0;
  document.getElementById("releaseYearFilterSummary").textContent = `固定発売年条件（2020年含む）。除外：2019年以前${fmt.format(excludedOld)}枚／年不明${fmt.format(excludedUnknown)}枚。最近発売365日とは別`;
  const periodWarning = document.getElementById("forecastPeriodWarning");
  const floorPeriod = floorCalibrationForPlan();
  periodWarning.hidden = floorPeriod ? !floorPeriod.periodShortage : Number(state.lockDays) === FORECAST_HORIZON_DAYS;
  periodWarning.textContent = forecastPeriodWarning(floorPeriod && { horizonDays: floorPeriod.horizonDays, floorLearning: floorPeriod });
  const marketTemperature = document.getElementById("marketTemperature");
  if (marketTemperature) {
    const temperature = state.floorCalibration?.temperature;
    marketTemperature.textContent = temperature ? `今の相場：${floorLearningModel.TEMPERATURE_LABELS[temperature.key]}（30日 ${temperature.medianPct > 0 ? "+" : ""}${temperature.medianPct.toFixed(1)}%・上げたカード ${temperature.risingPct.toFixed(1)}%）`
      + (floorPeriod?.temperatureLearning ? "／温度別は学習中" : "") : "今の相場：温度を集計中";
  }
  if (els.catalogCoverageSummary && state.catalogCompletion?.summary) {
    const summary = state.catalogCompletion.summary;
    els.catalogCoverageSummary.textContent = `みんトレ掲載 ${fmt.format(summary.sourceMatched ?? Math.max(0, summary.sourceTotal - summary.unlisted))} / ${fmt.format(summary.sourceTotal)}枚（${Number(summary.listingRatePct || 0).toFixed(1)}%）・サイト保持総数 ${fmt.format(summary.siteTotal)}枚・分析可能 ${fmt.format(summary.analyzable)}枚・補完優先キュー ${fmt.format(summary.priorityQueueRemaining)}枚`;
  }
  if (auditIsOpen(els.catalogCompletionDetails) && state.catalogCompletion?.summary) {
    const summary = state.catalogCompletion.summary;
    const labels = {
      domesticPrice: "国内美品参考価格", domesticTrades: "国内素体・全状態取引", psa10Price: "PSA10価格", psa10Trades: "PSA10取引",
      rawActualSales: "海外Raw個別実成約", psa10ActualSales: "海外PSA10個別実成約", psa9Sales: "海外PSA9個別実成約", psa9Aggregate: "国内PSA9集計値（実成約とは別）",
      psa9Evidence:"国内PSA9集計の確認日時",buybackExitEvidence:"複数店の新鮮な買取掲載（出口は別判定）",
      psaOfficial: "PSA公式", shopStateA: "ショップ状態A", buyback: "買取表", pokedata: "PokeDATA", release: "発売日", identity: "カード識別",
    };
    const rates = Object.entries(state.catalogCompletion.itemTotals || {}).map(([key, row]) => `<span><b>${escapeHtml(labels[key] || key)}</b><strong>${Number(row.acquiredPct || 0).toFixed(1)}%</strong><small>取得済み ${fmt.format(row.acquired)} / 待ち ${fmt.format(row.pending)} / 元データなし・不能 ${fmt.format(row.noData)} / 失敗 ${fmt.format(row.failed)}</small></span>`).join("");
    const types = state.catalogCompletion.dataTypeTotals || {};
    const p9 = types.psa9 || {};
    const pokedata = types.pokedata || {};
    els.catalogCompletionDetails.innerHTML = `<div class="catalog-summary-grid"><span><b>みんトレ取得総数</b><strong>${fmt.format(summary.sourceTotal)}</strong></span><span><b>サイト掲載総数</b><strong>${fmt.format(summary.siteTotal)}</strong></span><span><b>未掲載</b><strong>${fmt.format(summary.unlisted)}</strong></span><span><b>今回追加 / サイト新着</b><strong>${fmt.format(summary.addedThisRun)} / ${fmt.format(summary.siteNewCards ?? summary.newCards)}</strong><small>新着保持 ${fmt.format(summary.siteNewRetentionDays || 30)}日</small></span><span><b>最近発売 / 再掲載</b><strong>${fmt.format(summary.recentReleaseCards || 0)} / ${fmt.format(summary.relistedCards || 0)}</strong><small>最近発売は発売日から${fmt.format(summary.recentReleaseDays || 365)}日</small></span><span><b>発売日 / 年のみ / 不明</b><strong>${fmt.format(summary.releaseDateKnown || 0)} / ${fmt.format(summary.releaseYearOnly || 0)} / ${fmt.format(summary.releaseUnknown || 0)}</strong><small>日付充足 ${Number(summary.releaseDateCompletenessPct || 0).toFixed(1)}%・年含む ${Number(summary.releaseKnownCompletenessPct || 0).toFixed(1)}%</small></span><span><b>完全識別 / 要確認</b><strong>${fmt.format(summary.completeIdentityMatches)} / ${fmt.format(summary.reviewRequired)}</strong></span><span><b>分析可能</b><strong>${fmt.format(summary.analyzable)}</strong><small>完全 ${fmt.format(summary.analyzableComplete || 0)} / 一部参考データ不足 ${fmt.format(summary.analyzablePartial || 0)}</small></span><span><b>データ補完中</b><strong>${fmt.format(summary.completionInProgress)}</strong><small>分析可能カードの参考項目不足も含むため、優先キューより多くなります</small></span><span><b>補完優先キュー</b><strong>${fmt.format(summary.priorityQueueRemaining)}</strong><small>次の1項目で分析可能見込み ${fmt.format(summary.completableAfterNext || 0)}枚</small></span><span><b>PSA9データ区分</b><strong>実成約 ${fmt.format(p9.actual || 0)}</strong><small>集計値 ${fmt.format(p9.aggregate || 0)} / 推定 ${fmt.format(p9.estimate || 0)} / 未取得 ${fmt.format(p9.missing || 0)}</small></span><span><b>PokeDATA対象区分</b><strong>紐付済 ${fmt.format(pokedata.linked || 0)}</strong><small>対応セット未一致 ${fmt.format(pokedata.compatibleUnmatched || 0)} / 未展開 ${fmt.format(pokedata.unexpandedSet || 0)} / 非対応・存在未確認 ${fmt.format(pokedata.unsupportedOrUnconfirmed || 0)}</small></span></div><div class="catalog-item-rates">${rates}</div>`;
  }
  const rawMode = state.purchaseMode === "snkr-raw";
  if (auditIsOpen(els.catalogCompletionDetails)) els.catalogCompletionDetails.insertAdjacentHTML('beforeend', '<p><a href="./data/one-item-completion-audit.json" target="_blank" rel="noreferrer">あと1項目：実取得担当・現在掲載なし・価格確認・PSA未登録の内訳</a>（URL発見だけは補完完了に含めません）／<a href="./data/expansion-freshness-audit.json" target="_blank" rel="noreferrer">今回の純増・PSA名称保留・固定群鮮度・画面検証の制約</a></p>');
  if (auditIsOpen(els.catalogCompletionDetails) && state.catalogCompletion?.summary) {
    const summary = state.catalogCompletion.summary;
    els.catalogCompletionDetails.insertAdjacentHTML("afterbegin", `<p class="catalog-source-note">掲載率は、みんトレ取得一覧（${escapeHtml(summary.sourceInventoryAt || "取得日不明")}）とのID一致 ${fmt.format(summary.sourceMatched ?? Math.max(0, summary.sourceTotal - summary.unlisted))} / ${fmt.format(summary.sourceTotal)}枚で計算。サイト保持総数にはこの一覧にない保持済み ${fmt.format(summary.retainedOnly || 0)}枚も含みます。取得日が異なる場合、差分は現在の掲載漏れとは限りません。</p>`);
  }
  document.body.classList.toggle("snkr-raw-active", rawMode);
  els.countStat.textContent = fmt.format(enriched.length);
  const topRoi = enriched.reduce((highest, card) => {
    const value = rawMode ? card.snkrRawFlip?.roi : state.purchaseMode === "current-market" ? searchProfitView(card).economics?.expectedRoi : searchProfitView(card).psa10Roi;
    return Number.isFinite(value) ? Math.max(highest, value) : highest;
  }, -Infinity);
  const topProfit = enriched.reduce((highest, card) => {
    const value = rawMode ? card.snkrRawFlip?.profit : searchProfitView(card).economics?.expectedProfit;
    return Number.isFinite(value) ? Math.max(highest, value) : highest;
  }, -Infinity);
  if (els.topRoiLabel) els.topRoiLabel.textContent = rawMode ? "素体流し 最大利益率" : "PSA10時 最大利益率";
  if (els.topProfitLabel) els.topProfitLabel.textContent = rawMode ? "素体流し 最大利益" : "最大期待利益";
  if (els.topProfitNote) els.topProfitNote.textContent = rawMode ? "手数料・送料・その他費用控除後" : `${searchProfitView(enriched[0] || {}).label}／期間不一致は参考値`;
  if (els.goCountLabel) els.goCountLabel.textContent = rawMode ? "即売向き" : "GO";
  if (els.conditionalCountLabel) els.conditionalCountLabel.textContent = rawMode ? "売買あり" : "価格次第";
  if (els.reviewCountLabel) els.reviewCountLabel.textContent = rawMode ? "参考候補" : "手動確認";
  els.topRoiStat.textContent = Number.isFinite(topRoi) ? `${Math.round(topRoi)}%` : "-";
  els.topProfitStat.textContent = Number.isFinite(topProfit) ? `¥${fmt.format(Math.round(topProfit))}` : "-";
  if (els.goCountStat) els.goCountStat.textContent = fmt.format(strict.filter((card) => !entryView?.retained?.has(card.id) && (rawMode ? card.snkrRawFlip?.tier === "instant" : card.purchaseDecision?.verdict === "GO")).length);
  if (els.conditionalCountStat) els.conditionalCountStat.textContent = fmt.format(strict.filter((card) => rawMode ? card.snkrRawFlip?.tier === "trading" : card.purchaseDecision?.verdict === "価格次第").length);
  if (els.reviewCountStat) els.reviewCountStat.textContent = fmt.format(strict.filter((card) => rawMode ? card.snkrRawFlip?.tier === "reference" : card.purchaseDecision?.verdict === "要確認").length);
  if (state.purchaseMode === "current-market") {
    if (els.topRoiLabel) els.topRoiLabel.textContent = "現相場 最大期待利益率";
    if (els.topProfitNote) els.topProfitNote.textContent = "実店舗／手入力買値 × 現在出口相場。返却時の利益保証ではありません";
    if (els.goCountLabel) els.goCountLabel.textContent = "現相場採算あり・仮定";
    if (els.conditionalCountLabel) els.conditionalCountLabel.textContent = "購入価格未取得";
    if (els.reviewCountLabel) els.reviewCountLabel.textContent = "試算不可";
    if (els.goCountStat) els.goCountStat.textContent = fmt.format(enriched.filter(card => currentMarketView(card).economics?.expectedProfit >= 0).length);
    if (els.conditionalCountStat) els.conditionalCountStat.textContent = fmt.format(enriched.filter(card => currentMarketView(card).purchasePrice == null).length);
    if (els.reviewCountStat) els.reviewCountStat.textContent = fmt.format(enriched.filter(card => !currentMarketView(card).eligible).length);
  }
  if (els.dataShortageCountStat) els.dataShortageCountStat.textContent = fmt.format(enriched.filter((card) => card.dataQuality?.dataShortage).length);
  if (els.outlierExcludedCountStat) els.outlierExcludedCountStat.textContent = fmt.format(enriched.filter((card) => card.dataQuality?.outlierExcluded).length);
  if (els.operationalConcentrationStat && !partialLookup) {
    const concentration = decisionModel.operationalCapConcentration(calculated.map((card) => card.buyLimits?.clean?.finalMaxPrice));
    const factorLabels = {
      capital: "資金上限",
      operational: "過去上限との平滑化",
      "ultra-low-risk": "超低リスク上限",
      "stress-break-even": "供給ストレス時赤字回避上限",
      "normal-economics": "通常の採算上限",
      none: "有効上限なし",
    };
    const samePriceCards = concentration.price
      ? calculated.filter((card) => Number(card.buyLimits?.clean?.finalMaxPrice) === concentration.price)
      : [];
    const factorCounts = samePriceCards.reduce((counts, card) => {
      const factor = String(card.buyLimits?.clean?.limitingFactor || "none");
      counts[factor] = (counts[factor] || 0) + 1;
      return counts;
    }, {});
    const [dominantFactor = "none", dominantFactorCount = 0] = Object.entries(factorCounts)
      .sort((left, right) => right[1] - left[1])[0] || [];
    const dominantFactorLabel = factorLabels[dominantFactor] || dominantFactor;
    const initialCount = samePriceCards.filter((card) => card.buyLimits?.clean?.operationalLimit?.initial).length;
    els.operationalConcentrationStat.textContent = concentration.price
      ? `¥${fmt.format(concentration.price)} / ${fmt.format(concentration.count)}件`
      : "-";
    els.operationalConcentrationStat.title = Number.isFinite(concentration.sharePct)
      ? `運用上限がある全${fmt.format(concentration.total)}件中 ${concentration.sharePct.toFixed(1)}%。主因: ${dominantFactorLabel} ${fmt.format(dominantFactorCount)}件、初回算出 ${fmt.format(initialCount)}件`
      : "運用上限を集計中";
    const auditNote = els.operationalConcentrationStat.nextElementSibling;
    if (auditNote) {
      auditNote.textContent = concentration.price
        ? `主因 ${dominantFactorLabel} ${fmt.format(dominantFactorCount)}件 / 初回 ${fmt.format(initialCount)}件`
        : "全カードの同額集中を監査";
    }
  }
  if (els.majorDataUpdatedAt) {
    els.majorDataUpdatedAt.textContent = state.updateStatus?.majorDataCompleteDate || "自動更新 未完了";
  }
  if (els.allDataUpdatedAt) {
    els.allDataUpdatedAt.textContent = state.updateStatus?.allDataCompleteDate || state.updateStatus?.completeDate || "全取得元 未完了";
  }
  renderSourceObservability();
  if (auditIsOpen(els.guidePanels)) renderGuide();
  const shareUrl = buildShareUrl();
  const currentUrl = new URL(window.location.href);
  const individualId = currentUrl.searchParams.get('card');
  const {individualCard, visibleCards} = visibleSearchCards(enriched, calculated, individualId);
  if (individualCard && !openedIndividualCard) {
    state.openCardDetails.add(individualCard.id);
    openedIndividualCard = true;
  }
  const individualNotice = document.getElementById('individualCardNotice');
  if (individualNotice) {
    individualNotice.hidden = individualId === null;
    if (individualId !== null) {
      currentUrl.searchParams.delete('card');
      individualNotice.innerHTML = `${individualCard ? 'この1枚だけ表示中' : 'カードが見つかりません'} ・ <a href="${escapeHtml(currentUrl.href)}">全部の候補に戻る</a>`;
    }
  }
  renderUsualConditions(enriched.length, shareUrl);
  renderCandidateEntryNotes(entryView, calculated, shareUrl, individualId !== null);
  const publishedSheet = new Map((candidateEntryPublished?.digest?.storeSheet?.rows || []).map(row => [row.id, row]));
  if (!siteLookupMode && document.getElementById("lookConditions")) {
    lookConditions();
    renderBuyingOverview(enriched, {calculated, entryView, shareUrl, individual: individualId !== null,
      published: publishedSheet, activeChallenge, boundary});
  }
  const filteringMs = performance.now() - filteringStarted;
  if (els.resultProgress) {
    const loadedNote = state.catalogManifest ? ` / 読込済み ${fmt.format(state.cards.length)}枚` : "";
    const total = individualId === null ? enriched.length : visibleCards.length;
    if (siteLookupMode) {
      const remaining = Math.max(0, lookupTotal - visibleCards.length);
      els.resultProgress.textContent = remaining ? `${fmt.format(visibleCards.length)}枚を表示・ほか ${fmt.format(remaining)}枚・もっと絞ってください`
        : visibleCards.length ? `${fmt.format(visibleCards.length)}枚` : "一致するカードはありません";
    } else {
      els.resultProgress.textContent = `${fmt.format(total)}枚中 ${fmt.format(visibleCards.length)}枚を表示${loadedNote}`;
    }
  }
  if (els.loadMoreBtn) {
    els.loadMoreBtn.hidden = siteLookupMode || individualId !== null || visibleCards.length >= enriched.length;
  }

  earlyNameIndex = null;
  if (window.QuickLook) window.QuickLook.taken = true; // from here on the calculated result stands
  state.cardById = Object.create(null);
  const markupCache = markupCacheFor(calculated);
  const markupStarted = performance.now();
  let reusedMarkup = 0;
  const cardRows = visibleCards.map((card) => {
    const showDiagnostic = siteLookupMode || state.diagnosticSearch || Boolean(individualCard);
    // card.searchDiagnosticReasons is read-only and never empty, so it cannot tell a candidate from an excluded card.
    const excludedBy = showDiagnostic ? cardSearchExclusions(card,{diagnostic:false}) : [];
    state.cardById[card.id] = card;
    const onBoundary = boundary.has(card);
    const entryHeld = Boolean(entryView?.retained?.has(card.id) || entryView?.confirmed && !entryView.confirmed.has(card.id));
    const historyBoundary = entryView?.boundary?.has(card.id) === true;
    const margin = !entryHeld && !activeChallenge && !onBoundary ? candidateConditionMargin(card) : null;
    const soldBasis = !entryHeld && !activeChallenge ? candidateSoldOutBasis(card) : null;
    const challenge = activeChallenge ? challengeRows.get(card) : challengeTierCandidate(card);
    const published = publishedSheet.get(card.id);
    const challengeOnly = Boolean(activeChallenge && challenge && cardSearchExclusions(card, {diagnostic: false}).length);
    const variant = JSON.stringify([state.openCardDetails.has(card.id),state.favorites.has(card.id),
      state.snkrUrlCache[card.id],state.actualResults[card.id],state.gradeObservations[card.id],onBoundary,entryHeld,historyBoundary,margin,soldBasis,activeChallenge,challenge,
      lookLowRate(card, published), published?.from, challengeOnly, siteLookupMode, publishedSheetPlans(card)?.[0].stress ?? null]);
    const cached = markupCache.get(card);
    if (cached?.variant === variant) { reusedMarkup++; return cached.row; }
    const detailsOpen = state.openCardDetails.has(String(card.id));
    const now = Date.now();
    const offer = cardOfferDisplay(card, now);
    const cardPriceText = Number.isFinite(card.price) ? `¥${fmt.format(card.price)}` : "未算出・価格確認待ち";
    const priceBand = psaPriceBand(card.psa10);
    const peerCount = card.roiPeerCount || 0;
    const peerMedianRoi = card.roiPeerMedian;
    const hasReliablePeers = Number.isFinite(peerMedianRoi) && peerCount >= 8;
    const comparisonMedian = hasReliablePeers ? peerMedianRoi : card.roi;
    const roiDifference = card.roi - comparisonMedian;
    const roiAssessment = !hasReliablePeers ? "比較できる取引データが不足" : roiDifference >= 30 ? "同価格帯よりかなり高い" : roiDifference >= 5 ? "同価格帯より高い" : roiDifference <= -30 ? "同価格帯よりかなり低い" : roiDifference <= -5 ? "同価格帯より低い" : "同価格帯の中央値に近い";
    const roiAssessmentClass = roiDifference >= 5 ? "high" : roiDifference <= -5 ? "low" : "average";
    const roiBandLabel = `PSA10 ¥${fmt.format(priceBand.min)}～¥${fmt.format(priceBand.max - 1)}・取引条件を満たす${fmt.format(peerCount)}枚`;
    const name = card.name.replace(/\s+/g, " ");
    const presetFlags = presetQualifications(card);
    const presetTagsHtml = onBoundary || entryHeld ? "" : state.purchaseMode === "current-market" ? `<div class="preset-tags"><span>現相場維持の仮定・購入GOとは別</span></div>` : presetFlags.tags.length
      ? `<div class="preset-tags">${presetFlags.tags.map((tag) => `<b class="${tag === "今すぐ" ? "now" : tag === "攻め仕入れ圏" ? "aggressive" : tag === "相場基準" ? "market-range" : tag === "低リスク" ? "low-risk" : tag === "高回転" ? "turnover" : "waiting"}">${tag}</b>`).join("")}</div>`
      : "";
    const catalogStatus = card.catalogCompletion;
    const catalogStatusHtml = catalogStatus ? `<div class="catalog-card-status ${catalogStatus.s === "分析可能" ? "ready" : catalogStatus.s === "データ不足" ? "shortage" : "pending"}"><b>${catalogStatus.n ? "サイト新着・" : ""}${catalogStatus.rr ? "最近発売・" : ""}${catalogStatus.rl ? "再掲載・" : ""}${escapeHtml(catalogStatus.s)}</b><span>充足 ${Number(catalogStatus.c || 0).toFixed(0)}% / 補完優先度 ${fmt.format(catalogStatus.p || 0)}</span><details class="catalog-card-explanation"><summary>発売日・補完の根拠</summary><small>${catalogStatus.rd ? `発売日 ${escapeHtml(catalogStatus.rd)}（${escapeHtml(catalogStatus.rs || "取得済み")}） / ` : catalogStatus.ry ? `発売年 ${escapeHtml(String(catalogStatus.ry))}（${escapeHtml(catalogStatus.rs || "年のみ")}） / ` : "発売日不明 / "}${catalogStatus.m?.length ? `必須不足 ${escapeHtml(catalogStatus.m.join("・"))} / 次: ${escapeHtml(catalogStatus.x || "確認待ち")} / ` : ""}${escapeHtml((catalogStatus.r || []).join(" / "))}${catalogStatus.l ? ` / 最終試行 ${escapeHtml(String(catalogStatus.l).replace("T", " ").slice(0, 16))}` : ""}</small></details></div>` : "";
    const gradeStats = gradeAssessment(card);
    const gradeHistoryHtml = gradeStats.card.count ? `<details class="grade-card-history"><summary>自己鑑定 ${fmt.format(gradeStats.card.count)}枚 / PSA10 ${fmt.format(gradeStats.card.psa10)}枚</summary><small>カード別 ${gradeStats.card.rate.toFixed(1)}%（95%区間 ${gradeStats.card.interval95.low.toFixed(1)}～${gradeStats.card.interval95.high.toFixed(1)}%） / ${catalogStatus?.ry ? `${catalogStatus.ry}年 ${fmt.format(gradeStats.year.count)}枚・PSA10率 ${gradeStats.year.rate == null ? "蓄積中" : `${gradeStats.year.rate.toFixed(1)}%`}・95%区間 ${gradeStats.year.interval95 ? `${gradeStats.year.interval95.low.toFixed(1)}～${gradeStats.year.interval95.high.toFixed(1)}%` : "未算出"}` : "年代不明"} / 公式 ${gradeStats.officialRate == null ? "未取得" : `${gradeStats.officialRate.toFixed(1)}%`} / ${escapeHtml(gradeStats.reason)}。${gradeStats.suggestedRate == null ? "補正候補なし" : `参考補正候補 ${gradeStats.suggestedRate.toFixed(1)}%`}。本番上限には不反映。</small></details>` : "";
    const rawFlip = card.snkrRawFlip;
    const rawMoney = (value) => Number.isFinite(value) ? `¥${fmt.format(Math.round(value))}` : "取得不能";
    const rawCount = (value) => Number.isFinite(value) ? `${fmt.format(value)}件` : "取得不能";
    const snkrRawPanel = rawFlip ? `
      <section class="snkr-raw-flip tier-${escapeHtml(rawFlip.tier || "none")}" aria-label="スニダン素体流し">
        <div class="snkr-raw-flip-head"><div><span>スニダン素体流し</span><strong>${escapeHtml(rawFlip.label || "対象外")}</strong></div><b>${rawFlip.soldConfirmed ? "状態A成約中央値" : "出品価格差・成約未確認"}</b></div>
        <div class="snkr-raw-flip-grid">
          <div><span>国内美品相場</span><strong>${rawMoney(rawFlip.domesticAveragePrice)}</strong><small>${rawFlip.domesticAveragePrice == null ? "実売未確認・価格対立" : "みんトレ基準"}</small></div>
          <div><span>国内で買える状態A</span><strong>${rawMoney(rawFlip.purchasePrice)}</strong><small>${escapeHtml(rawFlip.purchaseStore || "在庫価格未取得")}</small></div>
          <div><span>スニダン状態A</span><strong>${rawMoney(rawFlip.salePrice)}</strong><small>${rawFlip.soldConfirmed ? `30日成約中央値（出品最安 ${rawMoney(Number(rawFlip.currentListingPrice))}）` : "現在出品最安"}</small></div>
          <div><span>手取り見込</span><strong>${rawMoney(rawFlip.takeHome)}</strong><small>手数料 ${Number(rawFlip.feeRate || 0).toFixed(1)}%・送料等 ${rawMoney(Number(rawFlip.shipping || 0) + Number(rawFlip.otherCost || 0))}</small></div>
          <div class="profit"><span>手数料後の利益</span><strong>${rawMoney(rawFlip.profit)} / ${Number.isFinite(rawFlip.roi) ? `${rawFlip.roi.toFixed(1)}%` : "-"}</strong><small>${rawFlip.soldConfirmed ? "成約中央値基準" : "売却未確認の参考差額"}</small></div>
          <div><span>素体取引 7日 / 30日</span><strong>${rawCount(rawFlip.sold7Count)} / ${rawCount(rawFlip.sold30Count)}</strong><small>PSA取引・みんトレ件数とは別集計</small></div>
        </div>
        <div class="snkr-raw-flip-meta"><span>取得 ${escapeHtml(cardDate(rawFlip.fetchedAt))}</span><span>紐付け ${escapeHtml(rawFlip.linkageConfidence === "exact" ? "完全一致" : rawFlip.linkageConfidence || "未確認")}</span><a href="${escapeHtml(rawFlip.productUrl || card.snkUrl || "#")}" target="_blank" rel="noreferrer">スニダン商品ページ</a></div>
      </section>` : "";
    const cardrushStock = state.cardrushStock[card.id] || null;
    const hareruya2Stock = state.hareruya2Stock[card.id] || null;
    const yuyuteiStock = state.yuyuteiStock[card.id] || null;
    const torecacampStock = state.torecacampStock[card.id] || null;
    const stock = combineShopStock(cardrushStock, hareruya2Stock, yuyuteiStock);
    const snkUrl = card.snkUrl || state.snkrUrlCache[card.id] || buildSnkrUrl(card);
    const snkrDirect = /snkrdunk\.com\/(apparels|trading-cards|products)\/\d+/i.test(snkUrl);
    const sourceUrl = buildTorecaCardUrl(card);
    const sourceLabel = cardSourceLabel(card);
    const marketLinks = detailsOpen || rawMode ? `<nav class="card-source-links" aria-label="外部サイト">
      <a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noreferrer">${sourceLabel}</a>
      <a href="${escapeHtml(snkUrl)}" data-snk-link target="_blank" rel="noreferrer"><strong>${snkrDirect ? "スニダン" : "スニダン検索"}</strong></a>
      ${[["カードラッシュ", card.cardrushUrl], ["晴れる屋2", card.hareruya2Url], ["遊々亭", card.yuyuteiUrl], ["トレカキャンプ", card.torecacampUrl],
        ...(card.storePriceAudit || []).filter(row => row.purchaseOnly && row.purchaseEligible).map(row => [row.source, row.url])]
        .filter(([, url]) => url).map(([label, url]) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`).join("")}
    </nav>` : "";
    const demandClass = stock?.demand === "買う人が多い" ? "risk-high" : stock?.demand === "普通" ? "risk-medium" : stock?.demand === "少ない" ? "risk-low" : "pending";
    const demandBadge = stock?.demand && stock.demand !== "蓄積中" ? `<b>在庫減少ペース：${stock.demand}</b>` : "";
    const avgStock = (value) => Number.isFinite(value) ? `${Number(value).toFixed(2)}枚/日` : "-";
    const dropStock = (value) => Number.isFinite(value) ? `${fmt.format(Number(value))}枚` : "-";
    const combinedMovement = (tx, drop) => Number.isFinite(drop) ? `${fmt.format(tx + Number(drop))}件相当` : "-";
    const shopStockRows = [
      card.cardrushUrl ? `<span>カードラッシュ <b>${Number.isFinite(cardrushStock?.stock) ? `${fmt.format(cardrushStock.stock)}枚` : "-"}</b></span>` : "",
      card.hareruya2Url ? `<span>晴れる屋2 <b>${Number.isFinite(hareruya2Stock?.stock) ? `${fmt.format(hareruya2Stock.stock)}枚` : "-"}</b></span>` : "",
      card.yuyuteiUrl ? `<span>遊々亭 <b>${Number.isFinite(yuyuteiStock?.stock) ? `${fmt.format(yuyuteiStock.stock)}点` : "-"}</b></span>` : "",
      card.torecacampUrl ? `<span>トレカキャンプ <b>${torecacampStock?.available === true ? "在庫あり" : torecacampStock?.available === false ? "在庫なし" : "-"}</b></span>` : "",
    ].filter(Boolean).join("");
    const stockPanel = detailsOpen && (card.cardrushUrl || card.hareruya2Url || card.yuyuteiUrl || card.torecacampUrl)
      ? `
          <div class="stock-panel ${demandClass}">
            <div class="stock-title">
              <div><span>ショップ状態A 合算在庫</span><strong>${Number.isFinite(stock?.stock) ? `${fmt.format(stock.stock)}枚` : "-"}</strong></div>
              ${demandBadge}
            </div>
            <div class="stock-shop-sources">${shopStockRows}</div>
            <div class="stock-averages">
              <div><span>7日平均減少</span><strong>${avgStock(stock?.avg7)}</strong></div>
              <div><span>30日平均減少</span><strong>${avgStock(stock?.avg30)}</strong></div>
              <div><span>90日平均減少</span><strong>${avgStock(stock?.avg90)}</strong></div>
            </div>
          </div>
        `
      : "";
    const buybackShops = detailsOpen ? card.buybackAnalysis?.referenceRows || card.buybackAnalysis?.rows || [] : [];
    const buybackShopRows = buybackShops
      .slice()
      .sort((a, b) => String(b.priceDate || "").localeCompare(String(a.priceDate || "")) || Number(b.buybackPrice || 0) - Number(a.buybackPrice || 0))
      .map((shop, index) => {
      const shopMeta = state.buybackShops[shop.shopId] || { name: shop.shopId, url: "" };
      const shopUrl = shop.url || shopMeta.url;
      const shopName = shopUrl
        ? `<a href="${escapeHtml(shopUrl)}" target="_blank" rel="noreferrer">${escapeHtml(shopMeta.name)} ${shop.url ? "商品・検索" : "買取表"}</a>`
        : escapeHtml(shopMeta.name);
      const leadLabel = index === 0 ? '<em class="buyback-lead-label">最新日優先</em>' : "";
      const warning = shop.listingActive === false ? "現在の買取表に掲載なし・買取停止（履歴のみ）" : !shop.valid ? shop.reason : shop.stale ? "価格更新が古い" : shop.outlier ? "単独高値・安値（価格は有効／標準需要率のみ分離）" : "";
      const differencePct = Number.isFinite(shop.marketDifference) ? shop.marketDifference * 100 : null;
      const differenceText = differencePct == null ? "-" : `${differencePct >= 0 ? "+" : ""}${differencePct.toFixed(1)}%`;
      const coverage = card.buyback?.shops?.[shop.shopId];
      const listed = coverage || shop;
      const observed = Number(listed.observed30 || 0);
      const days30 = Number(listed.c30 || 0);
      const rowClass = !shop.valid ? "invalid" : shop.stale ? "stale" : shop.outlier ? "outlier" : "trusted";
      return `<tr class="${rowClass}">
        <th scope="row">${leadLabel}<strong>${shopName}</strong><small>${fulfilmentLabel(shop.fulfilment)}／ID ${escapeHtml(shop.shopId)}${shop.withdrawn ? "／出口対象外" : card.buybackAnalysis?.rows?.some((r) => r.shopId === shop.shopId) ? "／出口対象" : "／設定により出口対象外"}</small>${warning ? `<small class="buyback-warning">${escapeHtml(warning)}</small>` : ""}</th>
        <td><b>${cardYen(shop.buybackPrice)}</b><small>${escapeHtml(cardDate(shop.observedAt || shop.priceDate))}</small>${shopMeta.conditions ? `<small>${escapeHtml(shopMeta.conditions)}</small>` : ''}</td>
        <td><b>${ratioLabel(shop.marketRatio)}（差 ${differenceText}）</b><small>相場 ${cardYen(shop.marketPrice)}</small></td>
        <td><b>${ratioLabel(shop.takeHomeRatio)}</b><small>手取り ${cardYen(shop.netMarket)}</small></td>
        <td><b class="${numericTone(shop.exitProfit?.afterDeductionProfit)}">${cardYen(shop.exitProfit?.afterDeductionProfit)}</b><small>減額前 ${cardYen(shop.exitProfit?.beforeDeductionProfit)}／減額 ${cardYen(shop.exitProfit?.deductionAmount)}（${cardPercent(shop.exitProfit?.deductionRate)}）</small></td>
        <td><b>7日 ${buybackSevenDayLabel(listed.c7, '日')}／30日 ${days30}/${observed || '未取得'}日</b><small>${observed ? `継続率 ${(days30 / observed * 100).toFixed(1)}%／` : ''}90日 ${fmt.format(shop.c90 || 0)}日</small></td>
      </tr>`;
    });
    const buybackShopTable = buybackShopRows.length ? `<details class="buyback-other-shops"><summary>店舗別の買取価格（${buybackShopRows.length}件）</summary><div class="shop-rate-table-wrap"><table><thead><tr><th>店舗</th><th>提示額・確認日</th><th>相場比</th><th>フリマ手取り比</th><th>減額後の利益</th><th>掲載日数</th></tr></thead><tbody>${buybackShopRows.join("")}</tbody></table></div></details>` : "";
    const buybackDemand = card.buybackAnalysis?.label || "蓄積中";
    const buybackDemandClass = buybackDemand === "強い" ? "demand-high" : buybackDemand === "普通" ? "demand-normal" : buybackDemand === "弱い" ? "demand-low" : "demand-pending";
    const buybackDemandScoreText = buybackDemand === "蓄積中" ? "蓄積中" : `${fmt.format(card.buybackAnalysis?.score || 0)}/100`;
    const buybackBest = card.buybackAnalysis?.best;
    const bestPriceShown = buybackBest && buybackShops.some(shop => shop.shopId === buybackBest.shopId && shop.buybackPrice === buybackBest.buybackPrice);
    const buybackBestText = buybackBest ? `${escapeHtml(buybackBest.shopName)}${bestPriceShown ? "" : ` ${cardYen(buybackBest.buybackPrice)}`}` : "有効な最新価格を蓄積中";
    const demandComponents = card.buybackAnalysis?.components || {};
    const continuityRateText = Number.isFinite(card.buybackAnalysis?.continuityRate30)
      ? `${(card.buybackAnalysis.continuityRate30 * 100).toFixed(1)}%`
      : "蓄積中";
    const relativeRankText = Number.isFinite(card.buybackAnalysis?.relativePercentile)
      ? `同価格帯 上位${Math.max(1, Math.round((1 - card.buybackAnalysis.relativePercentile) * 100))}%`
      : "相対順位 蓄積中";
    const buybackPanel = card.buyback ? `
      <div class="buyback-panel ${buybackDemandClass}">
        <div class="buyback-head">
          <div><span>PSA10買取率・店舗需要</span><strong>店舗需要：${escapeHtml(buybackDemand)} ${buybackDemandScoreText}</strong><small>最も有利な売却先：${buybackBestText}</small></div>
          <small>相場比中央値 ${ratioLabel(card.buybackAnalysis?.ratioMedian)} / 掲載継続率 ${continuityRateText} / ${relativeRankText}<br>観測 ${fmt.format(card.buybackAnalysis?.observationDays || 0)}日・信頼度上限 ${fmt.format(card.buybackAnalysis?.confidenceCap || 0)}点</small>
        </div>
        <div class="demand-components">
          <span>買取率 <b>${fmt.format(demandComponents.buybackRatio || 0)}<small>/30</small></b></span>
          <span>店舗数 <b>${fmt.format(demandComponents.storeCount || 0)}<small>/20</small></b></span>
          <span>掲載継続率 <b>${fmt.format(demandComponents.continuity || 0)}<small>/20</small></b></span>
          <span>買取価格推移 <b>${fmt.format(demandComponents.priceTrend || 0)}<small>/15</small></b></span>
          <span>売買流動性 <b>${fmt.format(demandComponents.liquidity || 0)}<small>/15</small></b></span>
        </div>
        ${buybackShopTable}
        <div class="buyback-total"><span>全店舗合計</span><b>7日 ${card.buyback7 === null ? '未観測' : `${fmt.format(card.buyback7)}回 / ${fmt.format(card.buyback.shop7 || 0)}店`}</b><b>30日 ${fmt.format(card.buyback30)}回 / ${fmt.format(card.buyback.shop30 || 0)}店</b><b>90日 ${fmt.format(card.buyback90)}回 / ${fmt.format(card.buyback.shop90 || 0)}店</b></div>
        <div class="buyback-price-averages"><span>全店舗平均買取（参考）</span><b>7日 ${card.buyback7 === null ? '未観測' : card.buyback.avg7 ? `¥${fmt.format(card.buyback.avg7)}` : "-"}</b><b>30日 ${card.buyback.avg30 ? `¥${fmt.format(card.buyback.avg30)}` : "-"}</b><b>90日 ${card.buyback.avg90 ? `¥${fmt.format(card.buyback.avg90)}` : "-"}</b></div>
        <small class="buyback-deduction-note">買取店出口は減額リスク ${Number(state.buybackDeductionRate).toFixed(1)}%を適用。フリマ販売手数料は重複適用していません。店舗・カード別の減額実績が保存された場合は実績値を優先できます。</small>
      </div>
    ` : "";
    const activityPanel = `
      <div class="activity-panel">
        <div class="activity-head"><strong>売れ行き</strong><span>みんトレ取引件数 / ショップ状態A在庫減</span></div>
        <div class="activity-grid">
          <div><span>PSA10・直近7日</span><strong>${fmt.format(card.psaTx7d)}件</strong><small>みんトレPSA10</small></div>
          <div class="activity-emphasis"><span>PSA10・直近30日</span><div data-psa10-trade30="activity"><strong>確認中</strong></div><small>同価格帯中央値 ${Number.isFinite(card.psaTxPeerMedian) ? `${fmt.format(Math.round(card.psaTxPeerMedian))}件` : "-"}</small></div>
          <div><span>素体・全状態 直近7日</span><strong>みんトレ ${fmt.format(card.saleTx7d)}件</strong><small>状態A ${card.stateATx7d == null ? "未取得" : `${fmt.format(card.stateATx7d)}件`} / カードラッシュ在庫減 ${dropStock(card.cardrushDrop7)} / 晴れる屋2在庫減 ${dropStock(card.hareruya2Drop7)}</small></div>
          <div><span>素体・全状態 直近30日</span><strong>みんトレ ${fmt.format(card.saleTx30d)}件</strong><small>状態A ${card.stateATx30d == null ? "未取得" : `${fmt.format(card.stateATx30d)}件`} / カードラッシュ在庫減 ${dropStock(card.cardrushDrop30)} / 晴れる屋2在庫減 ${dropStock(card.hareruya2Drop30)}</small></div>
        </div>
      </div>
    `;
    const refFresh = decisionModel.referenceFreshness(card.priceAggregation);
    const comparisonEvidence = decisionModel.priceReview(card.priceAggregation);
    const priceAuditRows = [
      ...(card.priceAggregation?.included || []).map((entry) => ({ ...entry, auditStatus: entry.stale ? "採用・古め" : "採用", auditReason: entry.stale ? "重みを半減" : card.priceAggregation.strategy })),
      ...(card.priceAggregation?.outliers || []).map((entry) => ({ ...entry, auditStatus: "参考中央値では不採用", auditReason: refFresh.freshVsOldSources.includes(entry.source) ? "古い価格帯との乖離・最新価格の誤りとは未確定。独立した購入先採否を参照" : "多数価格帯から外れる・商品誤りと同義ではない" })),
      ...(card.priceAggregation?.excluded || []).map((entry) => ({ ...entry, auditStatus: entry.quarantined ? "隔離" : "除外", auditReason: entry.excludedReasons?.join(" / ") || "利用条件外" })),
    ].map(entry => {
      const rejected = comparisonEvidence.excluded?.find(r => r.source === entry.source);
      return { ...entry, comparisonStatus: comparisonEvidence.included?.some(r => r.source === entry.source)
        ? '新鮮な比較・中央値の採用根拠' : rejected?.comparisonReasons?.join('／') || '比較根拠不足・履歴保持' };
    });
    const priceAuditPanel = `
      <div class="price-audit-panel">
        <div class="price-audit-head"><div><span>美品価格の採用監査</span><strong>外れ値除外中央値 ${Number.isFinite(card.price) ? `¥${fmt.format(card.price)}` : "未算出"}</strong></div><b class="confidence-${card.priceAggregation?.confidence === "高" ? "high" : card.priceAggregation?.confidence === "中" ? "medium" : "low"}">信頼度 ${escapeHtml(card.priceAggregation?.confidence || "低")}</b></div>
        ${card.priceIntegrity?.disputed ? `<div class="data-quality-notice manual"><strong>参考価格の実売根拠確認待ち・GO保留</strong><span>みんトレ参考価格 ¥${fmt.format(card.torecaPrice)} / 近接する${fmt.format(card.priceIntegrity.corroboratingShopCount)}店舗の中央値 ¥${fmt.format(card.priceIntegrity.shopMedian)}。安値・高値のどちらも自動確定せず、カード仕様と実売を確認してください。</span></div>` : ""}
        ${card.referenceEvidence === "unbacked" ? '<div class="data-quality-notice manual"><strong>みんトレ参考価格は実売の裏付けなし</strong><span>この価格は計算対象外です。素体取引数は全状態を含み、状態Aの成約数ではありません。</span></div>' : ""}
        <div class="price-audit-summary">
          <span>採用 ${fmt.format(card.priceAggregation?.included?.length || 0)}件</span>
          <span>採用範囲 ${Number.isFinite(card.priceAggregation?.min) ? `¥${fmt.format(card.priceAggregation.min)}～¥${fmt.format(card.priceAggregation.max)}` : "-"}</span>
          <span>${decisionModel.priceReview(card.priceAggregation).conflicted ? `新鮮な価格の対立 ${Math.round(decisionModel.priceReview(card.priceAggregation).spreadPct || 0)}%・要確認` : (comparisonEvidence.included?.length || 0) < 2 ? "新鮮な比較根拠が不足・再確認待ち" : `新鮮な比較${decisionModel.priceReview(card.priceAggregation).included?.length || 0}元／乖離 ${Math.round(decisionModel.priceReview(card.priceAggregation).spreadPct || 0)}%・対立根拠なし`}（履歴込みの乖離${Math.round(card.priceAggregation?.spreadPct || 0)}%とは別）</span>
        </div>
        <div class="price-audit-rows">${priceAuditRows.map((entry) => `<div class="${entry.auditStatus.startsWith("採用") ? "included" : "excluded"}"><span>${entry.url ? `<a href="${escapeHtml(entry.url)}" target="_blank" rel="noreferrer">${escapeHtml(entry.source || "不明")}</a>` : escapeHtml(entry.source || "不明")}</span><strong>${isHeadlineOffer(entry, offer) ? "上の最安" : entry.value > 0 ? cardYen(entry.value) : "未取得"}</strong><small>${escapeHtml(entry.kind || "価格種別未記録")} / ${escapeHtml(entry.condition || "状態未記録")} / ${escapeHtml(entry.kind === "販売価格" ? entry.availabilityLabel || "在庫未確認" : "成約相場・購入先ではない")} / 更新 ${escapeHtml(String(entry.updatedAt || "未取得").slice(0, 10))}<br>履歴込み集計：${escapeHtml(entry.auditStatus)}／${escapeHtml(entry.auditReason)}<br>最新比較・中央値：${escapeHtml(entry.comparisonStatus)}</small></div>`).join("")}</div>
        <small>${escapeHtml(refFresh.label)}。${escapeHtml(refFresh.warning || '')}みんトレの参考価格は実売確認の有無を別記します。ショップ販売価格は成約価格・成約件数に加算しません。相場外れ値でも同一仕様・状態A・在庫を確認した正常な安値は独立して購入先を評価します。日時不明・期限超過は購入先に不採用。<a href="./data/purchase-price-freshness-audit.json" target="_blank" rel="noreferrer">全カード鮮度・古値対立監査</a>／<a href="./data/purchase-price-recovery.json" target="_blank" rel="noreferrer">購入価格の回復実績</a></small>
      </div>`;
    const psa10Audit = card.psa10Audit || {};
    const psa9Audit = card.psa9Audit || {};
    const gradingPriceAuditPanel = `
      <div class="grading-price-audit">
        <div><span>PSA10採用相場</span><strong>¥${fmt.format(Math.round(psa10Audit.adoptedPrice || 0))}</strong><small>${escapeHtml(psa10Audit.source || "未取得")} / ${psa10Audit.measured ? "個別実成約" : "取得元集約値"} / 信頼度 ${escapeHtml(psa10Audit.confidence || "低")}</small></div>
        <div><span>期間内成約 / 採用</span><div data-psa10-trade30="audit"><strong>確認中</strong></div></div>
        <div><span>中央値 / 加重中央値</span><strong>¥${fmt.format(Math.round(psa10Audit.median || 0))} / ¥${fmt.format(Math.round(psa10Audit.weightedMedian || 0))}</strong><small>除外前 ${escapeHtml(psa10Audit.rawPriceRange || "範囲未取得")} / 除外後 ${escapeHtml(psa10Audit.priceRange || "範囲未取得")}</small></div>
        <div><span>PSA10出品最安値</span><strong>${Number.isFinite(psa10Audit.listingFloor) ? `¥${fmt.format(psa10Audit.listingFloor)}` : "未取得"}</strong><small data-psa10-trade30="listing"></small><small>${escapeHtml([psa10Audit.aggregation, ...(psa10Audit.warnings || []).filter(warning => psa10Audit.measured || warning !== '最終取引が30日超前'), psa10Audit.limitations].filter(Boolean).join(" / "))}</small></div>
        <div><span>PSA9以下の採用価格</span><strong>¥${fmt.format(Math.round(psa9Audit.value || 0))}</strong><small>${escapeHtml(psa9Audit.source || "未取得")} / 採用 ${fmt.format(psa9Audit.count || 0)}件 / 信頼度 ${escapeHtml(psa9Audit.confidence || "低")} / ${psa9Audit.measurementType === "actual" ? "実成約" : psa9Audit.measurementType === "aggregate" ? "集計値" : "推定値"}</small></div>
      </div>`;
    const rawPsa9Gap = card.rawPsa9Gap || {};
    const rawPsa9Panel = `
      <section class="raw-psa9-gap-panel" aria-label="素体状態Aと国内PSA9の価格差試験">
        <div class="raw-psa9-gap-head"><strong>状態A素体と国内PSA9の価格差</strong><b>${escapeHtml(rawPsa9Gap.status || "検証不能")}</b></div>
        <div class="raw-psa9-gap-grid">
          <div><span>状態A・30日実成約中央値</span><strong>${Number.isFinite(rawPsa9Gap.raw?.median) ? `¥${fmt.format(rawPsa9Gap.raw.median)}` : "未確認"}</strong><small>${rawPsa9Gap.raw?.count == null ? "件数未取得" : `${fmt.format(rawPsa9Gap.raw.count)}件`} / 最終成約 ${escapeHtml(rawPsa9Gap.raw?.newestSaleAt?.slice(0, 10) || "未取得")} / 取得 ${escapeHtml(rawPsa9Gap.raw?.fetchedAt?.slice(0, 10) || "未取得")}</small></div>
          <div><span>国内PSA9・30日個別実成約</span><strong>${Number.isFinite(rawPsa9Gap.psa9?.median) && rawPsa9Gap.psa9.count >= 3 ? `¥${fmt.format(rawPsa9Gap.psa9.median)}` : "未取得・件数不足"}</strong><small>採用 ${fmt.format(rawPsa9Gap.psa9?.count || 0)}件 / 最終成約 ${escapeHtml(rawPsa9Gap.psa9?.latestSaleAt?.slice(0, 10) || "未取得")} / PSA9集計価格 ${Number.isFinite(rawPsa9Gap.psa9?.aggregateReference) ? `¥${fmt.format(rawPsa9Gap.psa9.aggregateReference)}` : "なし"}（比較に不採用）</small></div>
          <div><span>同期間・同一仕様の価格差</span><strong>${Number.isFinite(rawPsa9Gap.gapJpy) ? `${rawPsa9Gap.gapJpy >= 0 ? "+" : ""}¥${fmt.format(rawPsa9Gap.gapJpy)} / ${rawPsa9Gap.gapPct >= 0 ? "+" : ""}${rawPsa9Gap.gapPct}%` : "検証不能"}</strong><small>売却手数料 ${rawPsa9Gap.saleFeeRate == null ? "未設定" : `${rawPsa9Gap.saleFeeRate}%`} / 手数料後の差 ${Number.isFinite(rawPsa9Gap.netGapJpy) ? `${rawPsa9Gap.netGapJpy >= 0 ? "+" : ""}¥${fmt.format(rawPsa9Gap.netGapJpy)}` : "未算出"}</small></div>
          <div><span>PSA10との関係・別指標</span><strong>${Number.isFinite(rawPsa9Gap.psa10?.price) ? `PSA10 ¥${fmt.format(rawPsa9Gap.psa10.price)}` : "PSA10未取得"}</strong><small>状態Aとの差 ${Number.isFinite(rawPsa9Gap.psa10?.premiumToRawJpy) ? `${rawPsa9Gap.psa10.premiumToRawJpy >= 0 ? "+" : ""}¥${fmt.format(rawPsa9Gap.psa10.premiumToRawJpy)}` : "比較不能"} / 想定PSA10率 ${rawPsa9Gap.grading?.psa10Rate == null ? "公式未取得" : `${rawPsa9Gap.grading.psa10Rate.toFixed(1)}%`} / 鑑定費 ${Number.isFinite(rawPsa9Gap.grading?.fee) ? `¥${fmt.format(rawPsa9Gap.grading.fee)}` : "未設定"} / 返却まで ${rawPsa9Gap.grading?.lockDays || "未設定"}日</small></div>
        </div>
        <small class="raw-psa9-gap-reasons">${escapeHtml(rawPsa9Gap.reasons?.join(" / ") || "比較条件を満たす実成約のみ採用。将来期間の検証は未完了")}</small>
      </section>`;
    const pokedata = state.pokedataSummary?.[card.id] || null;
    const pokedataMarket = (market, label, gradeKey) => {
      const comparison = state.marketResearch?.comparisons?.[card.id]?.[gradeKey] || null;
      const periodLine = comparison ? [
        ["30日", comparison.days30], ["90日", comparison.days90], ["全期間", comparison.all],
      ].map(([periodLabel, item]) => `${periodLabel} ${fmt.format(item.count || 0)}件・${Number.isFinite(item.overseasMedianJpy) ? `¥${fmt.format(item.overseasMedianJpy)}` : "未取得"}${item.comparable ? ` / 国内比 ${item.differenceRatePct >= 0 ? "+" : ""}${item.differenceRatePct}%・${item.level}` : " / 参考値・件数不足"}`).join("<br>") : "期間別比較を生成中";
      return market ? `
      <div>
        <span>${escapeHtml(label)}</span>
        <strong>${Number.isFinite(market.medianJpy) ? `¥${fmt.format(Math.round(market.medianJpy))}` : Number.isFinite(market.apiAverageJpy) ? `¥${fmt.format(Math.round(market.apiAverageJpy))}` : "未取得"}</strong>
        <small>PokeDATA集計表示 ${Number.isFinite(market.pageDisplayJpy) ? `¥${fmt.format(Math.round(market.pageDisplayJpy))}` : "未取得"}<br>取得行 ${fmt.format(market.originalCount || 0)}件 / 採用 ${fmt.format(market.adoptedCount || 0)}件 / 除外 ${fmt.format(market.excludedCount || 0)}件<br>有効中央値 ${Number.isFinite(market.medianJpy) ? `¥${fmt.format(Math.round(market.medianJpy))}` : "未取得"} / 加重中央値 ${Number.isFinite(market.weightedMedianJpy) ? `¥${fmt.format(Math.round(market.weightedMedianJpy))}` : "未取得"}<br>価格範囲 ${Number.isFinite(market.minJpy) ? `¥${fmt.format(Math.round(market.minJpy))}～¥${fmt.format(Math.round(market.maxJpy))}` : "未取得"} / 対象期間 ${escapeHtml(market.targetPeriod || "未取得")}<br>${periodLine}<br>最終 ${escapeHtml(market.lastSaleDate || "未取得")} / 信頼度 ${escapeHtml(market.confidence || "参考値")}<br>${market.usableIndividualMedian ? "参考中央値あり（海外相場表示のみ）" : "件数不足・参考値（仕入れ判断へ不使用）"}</small>
      </div>` : "";
    };
    const pokedataExcludedReasons = pokedata ? [pokedata.markets?.ebayRaw, pokedata.markets?.ebayPsa10, pokedata.markets?.ebayPsa9]
      .filter(Boolean)
      .reduce((totals, market) => {
        Object.entries(market.excludedReasons || {}).forEach(([reason, count]) => { totals[reason] = (totals[reason] || 0) + Number(count || 0); });
        return totals;
      }, {}) : {};
    const pokedataAcquisition = pokedata?.acquisitionAudit || null;
    const pokedataMissingCauses = pokedataAcquisition
      ? Object.entries(pokedataAcquisition.missingCauseCounts || {})
        .filter(([, count]) => count != null)
        .map(([reason, count]) => `${reason} ${fmt.format(count)}件`).join(" / ")
      : "取得経路未監査";
    const pokedataClassifications = pokedataAcquisition
      ? Object.entries(pokedataAcquisition.classificationCounts || {})
        .map(([status, count]) => `${({ "auto-matched": "自動一致", ambiguous: "曖昧", "out-of-scope": "対象外", unverifiable: "確認不能" })[status] || status} ${fmt.format(count)}件`).join(" / ")
      : "分類未取得";
    const pokedataPanel = pokedata ? `
      <details class="pokedata-panel">
        <summary><span>PokeDATA海外相場</span><small>${escapeHtml(pokedata.sourceMode || "公開API取得・一部認証済みChrome検証")} / 国内仕入れ上限へ未反映</small></summary>
        <div class="pokedata-body">
          <div class="pokedata-note"><strong>${escapeHtml(pokedata.pokedata?.setName || "-")} / ${escapeHtml(pokedata.pokedata?.name || "-")} / ${escapeHtml(pokedata.pokedata?.printedNumber || pokedata.pokedata?.number || "-")}</strong><span>eBayとTCGPlayerは別市場として保存。個別成約タイトルで日本版・カード番号・鑑定会社・グレード・複数枚出品を再判定しています。</span></div>
          <div class="pokedata-markets">
            ${pokedataMarket(pokedata.markets?.ebayRaw, "eBay 素体・クリーニング後中央値", "raw")}
            ${pokedataMarket(pokedata.markets?.ebayPsa10, "eBay PSA10・クリーニング後中央値", "psa10")}
            ${pokedataMarket(pokedata.markets?.ebayPsa9, "eBay PSA9・クリーニング後中央値", "psa9")}
            <div><span>TCGPlayer 素体</span><strong>${Number.isFinite(pokedata.markets?.tcgplayerRaw?.pageDisplayJpy) ? `¥${fmt.format(Math.round(pokedata.markets.tcgplayerRaw.pageDisplayJpy))}` : Number.isFinite(pokedata.markets?.tcgplayerRaw?.apiAverageJpy) ? `¥${fmt.format(Math.round(pokedata.markets.tcgplayerRaw.apiAverageJpy))}` : "未取得"}</strong><small>PokeDATA集計表示 / 取引数 ${escapeHtml(pokedata.markets?.tcgplayerRaw?.transactionCountStatus || "未取得")} / eBayとは合算しない</small></div>
          </div>
          <div class="pokedata-audit">
            <span>実価格取得：認証画面 ${fmt.format(pokedataAcquisition?.browserPricedRows || 0)}件 / 画面成約総数 ${Number.isFinite(pokedataAcquisition?.pageReportedTransactions) ? fmt.format(pokedataAcquisition.pageReportedTransactions) : "未取得"} / 取得範囲 ${Number.isFinite(pokedataAcquisition?.captureCoveragePct) ? `${pokedataAcquisition.captureCoveragePct.toFixed(1)}%` : "検証待ち"}</span>
            <span>公開API：価格あり ${fmt.format(pokedataAcquisition?.publicApiPricePresent || 0)}件 / 価格欠損 ${fmt.format(pokedataAcquisition?.publicApiPriceMissing || 0)}件</span>
            <span>欠損原因：${escapeHtml(pokedataMissingCauses)}</span>
            <span>商品照合分類：${escapeHtml(pokedataClassifications)}</span>
            <span>取得判定：${escapeHtml(pokedataAcquisition?.conclusion || "未監査")}</span>
            <span>除外理由：${escapeHtml(Object.entries(pokedataExcludedReasons).map(([reason, count]) => `${reason} ${count}件`).join(" / ") || "除外なし")}</span>
            <span>PSA POP：10 ${fmt.format(pokedata.population?.psa10 || 0)} / 9 ${fmt.format(pokedata.population?.psa9 || 0)} / 8 ${fmt.format(pokedata.population?.psa8 || 0)}</span>
            <span>海外PSA10方向：${escapeHtml(pokedata.trend?.overseas || "蓄積中")} / 国内方向：${escapeHtml(pokedata.trend?.domestic || "蓄積中")}</span>
            <span>為替：1 USD = ¥${Number(pokedata.fx?.rate || 0).toFixed(3)}（${escapeHtml(pokedata.fx?.rateDate || "未取得")} / ${escapeHtml(pokedata.fx?.source || "未取得")} / ${escapeHtml(state.marketResearch?.fx?.latestOrPrevious || "取得状態未確認")}）</span>
          </div>
          <small class="pokedata-reference-note">海外相場は先行指標候補として参考表示のみです。十分なバックテストが完了するまで仕入れ上限・GO判定へ直接反映しません。</small>
        </div>
      </details>` : "";
    const snkrListing = card.snkrListing || null;
    const snkrListingPanel = '<div data-psa-verified-spec></div><section data-verified-listings="'+escapeHtml(card.id)+'">'+verifiedListingPanel(card)+'</section>'+
      (snkrListing?'<details><summary>旧出品集計・PSA10販売中限定は未確認</summary><small>提供元集計 '+(Number.isFinite(snkrListing.current)?fmt.format(snkrListing.current)+'件':'未取得')+'。今回の出品数表示・範囲検索へ代用しません。既存の分析採用は変更していません。</small></details>':'');
    const dataQuality = card.dataQuality || {};
    const dataQualityPanels = [
      dataQuality.manualReview ? `<div class="data-quality-notice manual"><strong>要確認（手動確認）</strong><span>${escapeHtml(dataQuality.manualReviewReasons.join(" / "))}</span></div>` : "",
      dataQuality.dataShortage ? `<div class="data-quality-notice shortage"><strong>データ不足</strong><span>${escapeHtml(dataQuality.dataShortageReasons.join(" / "))} / 判定信頼度 ${escapeHtml(dataQuality.confidence)} / 不足リスクは弱気予測へ反映</span></div>` : "",
      dataQuality.outlierExcluded && !dataQuality.priceQuarantined ? `<div class="data-quality-notice outlier"><strong>外れ値除外済み</strong><span>${escapeHtml(dataQuality.outlierExcludedReasons.join(" / "))} / 複数の一致価格を採用して判定継続</span></div>` : "",
      dataQuality.priceQuarantined ? `<div class="data-quality-notice outlier"><strong>異常値として計算対象外</strong><span>${escapeHtml(dataQuality.priceQuarantineReasons.join(" / "))} / 参照URLと理由は価格監査に保持</span></div>` : "",
      dataQuality.dataAnomaly ? `<div class="data-quality-notice manual"><strong>カード紐付け要確認</strong><span>${escapeHtml(dataQuality.dataAnomalyReasons.join(" / "))} / 誤紐付け疑いの店舗データだけを計算から隔離しています</span></div>` : "",
    ].filter(Boolean).join("");
    const dataQualityPanel = dataQualityPanels ? `<div class="data-quality-notices">${dataQualityPanels}</div>` : "";
    const searchDiagnosticPanel = (state.diagnosticSearch && state.q) || (individualCard && excludedBy.length)
      ? `<div class="search-diagnostic-card"><strong>通常検索での非表示理由</strong><span>${escapeHtml((excludedBy.length ? excludedBy : card.searchDiagnosticReasons || ["表示範囲外"]).join(" / "))}</span></div>`
      : "";
    const buyLimits = card.buyLimits;
    const supply = card.supplyPipeline || {};
    const supplyClass = supply.strongDeclineWarning ? "severe" : supply.pressureKey || "collecting";
    const supplyBadges = [
      supply.status === "蓄積中" ? "蓄積中" : "供給リスク反映済み",
      card.futurePriceForecast?.demandSupplyClass || "",
      card.futurePriceForecast?.downtrendActive ? card.futurePriceForecast.phase : "",
      supply.strongDeclineWarning ? "強い下落警戒" : "",
      state.purchaseMode === "low-risk" ? "超低リスク上限" : "",
      buyLimits?.clean?.provisional ? "暫定上限" : "",
    ].filter((label, index, labels) => Boolean(label) && labels.indexOf(label) === index);
    const supplyBadgesHtml = supplyBadges.map((label) => `<b class="supply-badge ${supplyClass}">${escapeHtml(label)}</b>`).join("");
    const limitReasonLabel = (scenario) => ({
      "stress-break-even": "供給ストレス損益分岐で制限",
      "ultra-low-risk": "目標利益で制限（低リスク設定）",
      operational: "過去上限からの平滑化で制限",
      capital: "資金上限で制限",
      "normal-economics": scenario?.supplyRiskReflected ? "目標利益で制限・供給リスク反映済み" : "目標利益で制限",
      none: "設定条件では仕入れ見送り",
    }[scenario?.limitingFactor] || "判定中");
    const currentExploration = state.purchaseMode === "current-market";
    const chosenProfit = searchProfitView(card);
    const currentTrial = currentExploration ? chosenProfit : null;
    const lossBuy = activeChallenge ? challenge?.basis.buy : currentExploration ? currentTrial.purchasePrice
      : state.psaPlan !== 'express' && !stockWatchBadge(card) && card.currentStoreOffer?.available !== false
        && card.currentStoreOffer?.value > 0 ? card.currentStoreOffer.value
        : cardEfficiency(card).purchasePrice;
    const psa9Loss = state.purchaseMode === 'snkr-raw' ? null : psa9LossReference(card,lossBuy);
    const baseLimitDisplay = limitDisplayModel.summarize({
      limit: buyLimits?.clean,
      psa10Price: card.psa10,
      psa9Audit: card.psa9Audit,
      domesticPsa10UpdatedAt: state.sourceUpdates.toreca,
      reason: limitReasonLabel(buyLimits?.clean),
    });
    const limitDisplay = selectedLimitDisplay(card,baseLimitDisplay,currentTrial);
    const marketConfirmedAt = marketConfirmationAt(card);
    const keyLimits = threeLineLimits(card);
    const limitComparison = `<p class="limit-context">${escapeHtml(limitDisplay.exitLabel)}／価格確認 ${escapeHtml(cardDate(limitDisplay.priceDate))}
      ${Number.isFinite(limitDisplay.hitRate) && limitDisplay.hitRate !== (chosenProfit.assumptions?.hitRate ?? chosenProfit.assumedRate) * 100 ? `／上限の想定率 ${cardPercent(limitDisplay.hitRate)}` : ""}
      ／上限差 ${cardYen(limitDisplay.gap)}／${escapeHtml(limitDisplay.reason)}</p>`;
    const resilience = buyLimits?.clean?.resilience;
    const signedMoney = signedExpectedMoney;
    const scenarioMatrix = card.buyLimits?.clean?.economicsScenarios || {};
    const currentScenarios = scenarioMatrix.currentPurchase || {};
    const storeScenarios = scenarioMatrix.storeOffer || {};
    const limitScenarios = scenarioMatrix.operationalLimit || {};
    const scenarioResult = (economics) => {
      const profit = signedMoney(economics?.expectedProfit);
      const roi = Number(economics?.expectedRoi);
      return `<strong class="${profit.className}">${profit.text}</strong><small>期待利益率 ${Number.isFinite(roi) ? `${roi.toFixed(1)}%` : "算出不可"}</small>`;
    };
    const psa9ProfitAtCurrent = signedMoney(resilience?.psa9Profit);
    const currentProfitAtFinal = signedMoney(limitScenarios.currentMarket?.expectedProfit);
    const stressProfitAtFinal = signedMoney(limitScenarios.supplyStress?.expectedProfit);
    const stressRoiAtFinal = Number(limitScenarios.supplyStress?.expectedRoi);
    const stressProfitAtUltra = signedMoney(card.buyLimits?.clean?.supplyStressAtUltra?.expectedProfit);
    const limitGap = Number(card.price) - Number(card.buyLimits?.clean?.finalMaxPrice || 0);
    const currentWithinLimit = Number(card.buyLimits?.clean?.finalMaxPrice || 0) > 0 && limitGap <= 0;
    const purchaseAvailability = onBoundary || entryHeld ? {label:"購入保留",reason:"検索条件を満たすまで経過を確認"} : card.purchaseAvailability || {};
    const aggressive = card.aggressivePurchase || {};
    const aggressiveCentralProfit = signedMoney(aggressive.centralExpectedProfit);
    const aggressiveStressProfit = signedMoney(aggressive.stressExpectedProfit);
    const aggressivePsa9Profit = signedMoney(aggressive.psa9Profit);
    const exitPolicy = buyLimits?.clean?.exitPolicy || null;
    const buybackExit = buyLimits?.clean?.buybackExit || null;
    const inspectionScenarios = inspectionRateWhatIf(card);
    const inspectionScenarioHtml = inspectionScenarios?.length ? `<details class="inspection-scenarios"><summary>目視選別でPSA10率が高い場合の仮定試算（本番判定には不反映）</summary><div class="inspection-scenario-grid">${inspectionScenarios.map((row) => `<div><strong>公式比率＋${row.bonus}ポイント（仮定 ${(row.assumedRate).toFixed(1)}%）</strong><span>現在価格 ¥${fmt.format(row.currentPrice)}で購入</span><span>中央予測利益 ${signedMoney(row.centralProfit).text}</span><span>供給ストレス利益 ${signedMoney(row.stressProfit).text}</span><span>理論上限 ¥${fmt.format(row.theoreticalLimit)}（資金上限 ¥${fmt.format(row.capitalLimit)}）</span></div>`).join("")}</div></details>` : "";
    const buybackScenario = (key) => buybackExit?.scenarios?.[key] || null;
    const buybackScenarioHtml = buybackExit?.usable ? [
      ["current", "現在PSA10相場"],
      ["central", "中央予測PSA10価格"],
      ["stress", "供給ストレスPSA10価格"],
    ].map(([key, label]) => {
      const row = buybackScenario(key);
      if (!row) return `<div><span>${label}</span><strong>算出不可</strong></div>`;
      return `<div><span>${label}・買取出口</span><strong>¥${fmt.format(row.grossPrice)} → 減額後 ¥${fmt.format(row.netPsa10)}</strong><small>買取率 ${(row.grossPrice / Math.max(1, row.psa10Price)).toFixed(3)} / ${row.deductionRate.toFixed(1)}%減額 ¥${fmt.format(row.deductionAmount)} / PSA10率 ${(row.hitRate * 100).toFixed(1)}% / PSA9以下手取り ¥${fmt.format(row.lowerGradeNet)} / 鑑定費 ¥${fmt.format(state.fee)} / 資金ロック ${fmt.format(row.lockDays)}日 / 期待売却額 ¥${fmt.format(row.expectedSale)} / 損益分岐 ¥${fmt.format(row.breakEvenMaxPrice)} / 目標利益上限 ¥${fmt.format(row.targetMaxPrice)}</small></div>`;
    }).join("") : "";
    const finalLimit = Number(buyLimits?.clean?.finalMaxPrice || 0);
    const observedPurchasePrice = Number(card.currentStoreOffer?.value || card.price || 0);
    const priceOnlyExclusion = finalLimit > 0
      && observedPurchasePrice > finalLimit
      && !["見送り", "要確認"].includes(card.purchaseDecision?.verdict);
    const exclusionExplanation = priceOnlyExclusion
      ? "カード自体が見送りなのではなく、現在価格が資金上限・安全上限を超えているため対象外"
      : card.purchaseDecision?.verdict === "見送り"
        ? "価格だけでなく、銘柄品質・下落リスク条件も満たしていないため見送り"
        : "現在の価格・利益・資金・リスク条件を合わせた判定";
    const cleanMarketStatus = buyLimits?.clean?.maxPrice > 0
      ? card.price <= buyLimits.clean.maxPrice
        ? "相場基準では仕入れ圏"
        : `平均美品より¥${fmt.format(Math.max(0, card.price - buyLimits.clean.maxPrice))}安ければ候補`
      : "設定条件では見送り";
    const buyLimitPanel = buyLimits ? `
      <section class="buy-limit-panel" aria-label="状態別の仕入れ上限価格">
        <small>${escapeHtml(buyLimits.rateSource)}・PSA鑑定費・売却手数料を反映</small>
        <div class="buy-limit-grid">
          <div class="buy-limit-card clean ${buyLimits.clean.maxPrice > 0 ? "available" : "blocked"}">
            <span>美品</span>
            <small>${escapeHtml(cleanMarketStatus)} / ${escapeHtml(limitReasonLabel(buyLimits.clean))}</small>
          </div>
          <div class="buy-limit-card scratch ${buyLimits.scratch.maxPrice > 0 ? "available" : "blocked"}">
            <span>${buyLimits.scratch.provisional ? "暫定運用上限" : "実際に使える運用上限"}・多少の傷あり</span>
            <strong>${buyLimitText(buyLimits.scratch)}</strong>
            <b>PSA10想定 ${buyLimits.scratch.hitRate.toFixed(1)}%</b>
            <small>美品の10率を45%減 / ${escapeHtml(limitReasonLabel(buyLimits.scratch))}</small>
          </div>
        </div>
        <div class="supply-badges">${supplyBadgesHtml}</div>
        ${state.purchaseMode === "low-risk" ? `<div class="buy-limit-foot"><span>低リスク設定では、供給ストレス時でも目標利益を残す超低リスク上限を使用します。</span></div>` : ""}
      </section>
    ` : "";
    const favoriteActive = state.favorites.has(String(card.id));
    const psaDecision = card.psaDecision;
    const purchaseDecision = card.purchaseDecision;
    const displayVerdict = onBoundary || entryHeld ? "購入保留" : card.goConfidence || purchaseDecision?.verdict || "未判定";
    const decisionClass = displayVerdict === "GO・確認済み"
      ? "recommended"
      : displayVerdict === "暫定GO"
        ? "provisional-go"
        : displayVerdict === "GO・高リスク"
          ? "high-risk-go"
      : purchaseDecision?.verdict === "見送り"
        ? "not-recommended"
        : purchaseDecision?.verdict === "資金不足"
          ? "funding-short"
          : purchaseDecision?.verdict === "要確認"
            ? "needs-review"
            : "conditional";
    const decisionReasons = onBoundary || entryHeld ? cardSearchExclusions(card).join("／") : purchaseDecision?.reasons?.length ? purchaseDecision.reasons.join(" / ") : "利益・資金・銘柄品質の基準を満たしています";
    const psaDecisionPanel = `
      <div class="psa-decision ${decisionClass}">
        <details class="legacy-economics-comparison"><summary>安全判定の比較・旧基準買値 × ${card.futurePriceForecast?.horizonDays ?? FORECAST_HORIZON_DAYS}日中央予測／仕入れ上限 × 供給ストレス</summary>
          
          <div class="psa-decision-metrics">
            <div><span>旧基準買値の中央予測期待利益</span><strong>${signedExpectedMoney(psaDecision?.expectedProfit).text}</strong><small>${escapeHtml(psaDecision?.calculationBasis || '旧基準買値 × 中央予測')}</small></div>
            <div><span>旧基準買値の中央予測期待利益率</span><strong>${Number.isFinite(psaDecision?.expectedRoi)?psaDecision.expectedRoi.toFixed(1)+'%':'算出不可'}</strong></div>
          </div><p>${escapeHtml(decisionReasons)}</p>
        </details>
      </div>
    `;
    const purchaseSummaryPanel = psaDecision && purchaseDecision ? `
      <section class="purchase-summary ${decisionClass}">
        <div class="purchase-exclusion ${priceOnlyExclusion ? "price-only" : ""}"><strong>${escapeHtml(exclusionExplanation)}</strong></div>
        ${inspectionScenarioHtml}
        <div class="purchase-action ${purchaseAvailability.aggressive ? "aggressive" : purchaseAvailability.verifiedNow ? "verified" : purchaseAvailability.marketWithinLimit ? "market-range" : "waiting"}"><span>実店舗での仕入れ可否</span><strong>${escapeHtml(purchaseAvailability.label || "購入先未確認")}</strong><small>${escapeHtml(purchaseAvailability.reason || "新しい在庫情報を確認してください")}</small></div>
        ${aggressive.eligible ? `<div class="aggressive-economics"><div><span>中央予測利益</span><strong class="${aggressiveCentralProfit.className}">${aggressiveCentralProfit.text}</strong></div><div><span>供給ストレス期待利益</span><strong class="${aggressiveStressProfit.className}">${aggressiveStressProfit.text}</strong></div><div><span>PSA9時損益</span><strong class="${aggressivePsa9Profit.className}">${aggressivePsa9Profit.text}</strong></div><div><span>安定重視上限との差</span><strong>+¥${fmt.format(Math.max(0, aggressive.operationalGap || 0))}</strong></div><div><span>損益分岐上限まで</span><strong>¥${fmt.format(Math.max(0, aggressive.breakEvenRoom || 0))}</strong></div></div>` : ""}
        <div><span>現在の基準購入価格</span><strong>${cardPriceText}</strong><small>外れ値除外中央値</small></div>
        <div><span>運用上限との差額</span><strong class="${currentWithinLimit ? "positive" : "negative"}">${currentWithinLimit ? "上限より" : "上限超過"} ¥${fmt.format(Math.abs(Math.round(limitGap)))}</strong></div>
        <div><span>基準相場は上限以下か</span><strong class="${currentWithinLimit ? "positive" : "negative"}">${currentWithinLimit ? "相場基準では仕入れ圏" : "上限価格待ち"}</strong><small>${currentWithinLimit ? "成約中央値だけでは今すぐ仕入れにしません" : "現在の基準相場は運用上限超過"}</small></div>
        <div class="purchase-basis-note"><span>採用した売却出口</span><strong>${escapeHtml(exitPolicy?.label || "フリマ基準")}</strong></div>
        <div><span>フリマ基準上限</span><strong>¥${fmt.format(exitPolicy?.marketplaceTargetCap || 0)}</strong><small>販売手数料を反映</small></div>
        <div><span>両方で赤字を避ける上限</span><strong>${Number.isFinite(exitPolicy?.bothSafeCap) ? `¥${fmt.format(exitPolicy.bothSafeCap)}` : "買取データ不足"}</strong><small>買取・フリマの損益分岐上限の小さい方</small></div>
        <details class="legacy-economics-comparison"><summary>別基準の比較：旧基準買値・実店舗価格・運用上限 × 現相場／${card.futurePriceForecast?.horizonDays ?? FORECAST_HORIZON_DAYS}日予測</summary>
        <div class="purchase-basis-note"><span>旧基準買値 ${cardPriceText}で購入</span><strong>売却価格シナリオ別</strong></div>
        <div><span>現在PSA10相場 ¥${fmt.format(card.psa10)}</span>${scenarioResult(currentScenarios.currentMarket)}</div>
        <div><span>中央予測 ¥${fmt.format(card.futurePriceForecast?.centralPrice || 0)}</span>${scenarioResult(currentScenarios.centralForecast)}</div>
        <div><span>供給ストレス ¥${fmt.format(card.supplyStress?.price || 0)}</span>${scenarioResult(currentScenarios.supplyStress)}</div>
        ${card.currentStoreOffer ? `<div class="purchase-basis-note"><strong>実店舗価格で購入</strong></div>
        <div><span>現在PSA10相場 ¥${fmt.format(card.psa10)}</span>${scenarioResult(storeScenarios.currentMarket)}</div>
        <div><span>中央予測 ¥${fmt.format(card.futurePriceForecast?.centralPrice || 0)}</span>${scenarioResult(storeScenarios.centralForecast)}</div>
        <div><span>供給ストレス ¥${fmt.format(card.supplyStress?.price || 0)}</span>${scenarioResult(storeScenarios.supplyStress)}</div>` : ""}
        <div class="purchase-basis-note"><strong>運用上限で購入</strong></div>
        <div><span>現在PSA10相場 ¥${fmt.format(card.psa10)}</span>${scenarioResult(limitScenarios.currentMarket)}</div>
        <div><span>中央予測 ¥${fmt.format(card.futurePriceForecast?.centralPrice || 0)}</span>${scenarioResult(limitScenarios.centralForecast)}</div>
        <div><span>供給ストレス ¥${fmt.format(card.supplyStress?.price || 0)}</span>${scenarioResult(limitScenarios.supplyStress)}</div>
        <div><span>PSA9時の損益</span><strong class="${psa9ProfitAtCurrent.className}">${psa9ProfitAtCurrent.text}</strong><small>現在価格で購入 / ${escapeHtml(psa9Audit.source || "推定")}</small></div>
        <div><span>通常の弱気予測価格</span><strong>¥${fmt.format(card.futurePriceForecast?.bearishPrice || 0)}</strong><small>供給過多の追加反映前</small></div></details>
      </section>
    ` : "";
    const forecast = card.futurePriceForecast;
    const forecastRiskClass = !forecast ? "pending" : forecast.downsidePct >= 25 ? "risk-high" : forecast.downsidePct >= 12 ? "risk-medium" : "risk-low";
    const forecastReasons = forecast?.reasons?.join(" / ") || "判定材料を蓄積中";
    const forecastPanel = forecast ? `
      ${renderReturnReference(card)}
      <div class="future-price-forecast ${forecastRiskClass}">
        <div class="future-forecast-head">
          <div><span>${fmt.format(forecast.horizonDays)}日後のPSA10推計</span><strong>${escapeHtml(forecast.phase)}</strong><small>データ充足度 ${escapeHtml(forecast.dataCompleteness)}</small></div>
          <b>${forecast.score}<small>/100</small></b>
        </div>
        <div class="future-forecast-metrics">
          <div><span>弱気 / 中央 / 強気</span><strong>¥${fmt.format(forecast.bearishPrice)} / ¥${fmt.format(forecast.centralPrice)} / ¥${fmt.format(forecast.bullishPrice)}</strong></div>
          <div><span>予測下落余地</span><strong>${forecast.downsidePct > 0 ? `-${forecast.downsidePct.toFixed(1)}%` : "ほぼなし"}</strong></div>
          <div><span>PSA10 ÷ 平均美品</span><strong>${forecast.gapRatio.toFixed(2)}倍</strong></div>
          <div><span>PSA10 30日換算増加</span><strong>${Number.isFinite(forecast.monthlyPsa10Increase) ? `+${fmt.format(Math.round(forecast.monthlyPsa10Increase))}枚` : "未判定"}</strong></div>
          <div><span>PSA10供給圧力</span><strong>${escapeHtml(forecast.supplyPressure)}</strong>${forecast.supplySource ? `<small>${escapeHtml(forecast.supplySource)}</small>` : ""}</div>
          <div><span>需要／供給の分類</span><strong>${escapeHtml(forecast.demandSupplyClass || "蓄積中")}</strong></div>
          <div><span>公式セット年</span><strong>${Number.isFinite(forecast.releaseYear) ? `${forecast.releaseYear}年` : "未取得"}</strong></div>
          <div><span>供給成熟度</span><strong>${escapeHtml(forecast.maturityLabel)}</strong></div>
        </div>
        <p>${escapeHtml(forecastReasons)}</p>
        ${forecast.downtrendActive ? `<small>底値候補へ戻す条件：${escapeHtml((forecast.bottomRecoveryConditions || []).join("／"))}</small>` : ""}
      </div>
    ` : "";
    const floor = card.marketStability;
    const floorClass = floor?.state === "安定" ? "stable" : floor?.state === "形成中" ? "forming" : floor?.state === "下値割れ" ? "broken" : floor?.state === "未形成" ? "unformed" : "collecting";
    const floorScoreText = Number.isFinite(floor?.score) ? `${fmt.format(floor.score)}/100` : "蓄積中";
    const supportText = Number.isFinite(floor?.supportClose?.low) && Number.isFinite(floor?.supportClose?.high)
      ? `¥${fmt.format(floor.supportClose.low)}～¥${fmt.format(floor.supportClose.high)}`
      : "蓄積中";
    const instantSupportText = Number.isFinite(floor?.supportInstant?.low) && Number.isFinite(floor?.supportInstant?.high)
      ? `¥${fmt.format(floor.supportInstant.low)}～¥${fmt.format(floor.supportInstant.high)}`
      : "蓄積中";
    const supportLabel = floor?.supportConfirmed ? "確定支持帯・日次終値" : "暫定観測帯・日次終値";
    const inventoryText = Number.isFinite(floor?.inventoryDays) ? `${Number(floor.inventoryDays).toFixed(1)}日` : "算出不可";
    const inventorySourcesText = (floor?.inventorySources || []).map((source) => `${source.source} ${Number(source.days).toFixed(1)}日`).join(" / ");
    const floorEvidence = floor?.evidence?.join(" / ") || "価格・取引・出品履歴を蓄積中";
    const floorCautions = floor?.cautions?.join(" / ") || "なし";
    const historyWindowText = [14, 30, 90].map((days) => {
      const values = floor?.windowStatus?.[[14, 30, 90].indexOf(days)];
      const requirement = state.marketStabilityMeta?.historyRequirements?.[days];
      if (!values || !requirement) return `${days}日 蓄積中`;
      return `${days}日 ${values[2] ? "判定可" : `蓄積中 ${values[0]}/${requirement.minSamples}件`}`;
    }).join(" / ");
    const floorPanel = `
      <div class="price-floor-panel ${floorClass}">
        <div class="price-floor-head"><div><span>相場の下値安定</span><strong>${escapeHtml(floor?.state || "蓄積中")} <small>${floorScoreText}</small></strong></div><b>履歴 ${fmt.format(floor?.historyDays || 0)}日 / ${fmt.format(floor?.samples || 0)}記録</b></div>
        <div class="price-floor-grid">
          <div><span>価格方向</span><strong>${escapeHtml(floor?.direction || "蓄積中")}</strong></div>
          <div><span>下値状態</span><strong>${escapeHtml(floor?.state || "蓄積中")}</strong></div>
          <div><span>需給状態</span><strong>${escapeHtml(floor?.supplyState || "蓄積中")}</strong></div>
          <div><span>${supportLabel}</span><strong>${supportText}</strong><small>${floor?.supportConfirmed ? `異なる${fmt.format(floor.supportClose?.contacts || 0)}日で接触確認` : "3日接触と維持・反発を確認中"}</small></div>
          <div><span>${floor?.supportInstant?.confirmed ? "確定支持帯・瞬間安値" : "暫定観測帯・瞬間安値"}</span><strong>${instantSupportText}</strong></div>
          <div><span>在庫消化日数</span><strong>${inventoryText}</strong><small>${escapeHtml(inventorySourcesText || "同一店舗内の在庫と減少数が揃った場合だけ算出")}</small></div>
          <div><span>PSA10供給増</span><strong>7日 ${Number.isFinite(floor?.psaIncrease7) ? `+${fmt.format(floor.psaIncrease7)}枚` : "蓄積中"} / 30日 ${Number.isFinite(floor?.psaIncrease30) ? `+${fmt.format(floor.psaIncrease30)}枚` : "蓄積中"}</strong></div>
          <div><span>市場指数比の強さ</span><strong>${Number.isFinite(floor?.marketRelativeStrength) ? `${floor.marketRelativeStrength >= 0 ? "+" : ""}${Number(floor.marketRelativeStrength).toFixed(1)}pt` : "蓄積中"}</strong></div>
        </div>
        <p><b>根拠：</b>${escapeHtml(floorEvidence)}</p>
        <p class="floor-caution"><b>注意：</b>${escapeHtml(floorCautions)}</p>
        <small>${escapeHtml(historyWindowText)}</small>
      </div>
    `;
    const pressureRatioText = Number.isFinite(supply.pressureRatio) ? `${Number(supply.pressureRatio).toFixed(2)}倍` : "蓄積中";
    const absorptionRateText = Number.isFinite(supply.absorptionRate) ? Number(supply.absorptionRate).toFixed(3) : "蓄積中";
    const stressPriceText = Number(card.supplyStress?.price) > 0 ? `¥${fmt.format(card.supplyStress.price)}` : "蓄積中";
    const lifecycle = card.supplyLifecycle || {};
    const supplyEvidence = [...(supply.evidence || []), ...(supply.cautions || [])].join(" / ") || "PSA公式推移と取引履歴を蓄積中";
    const learnedStress = Boolean(card.futurePriceForecast?.floorLearning?.average);
    const riskReflectionText = learnedStress ? floorDescription(card.futurePriceForecast) : card.buyLimits?.clean?.supplyRiskReflected
      ? "供給ストレスは価格側へ反映済み。通常上限がさらに低いため追加控除なし"
      : "供給リスクを供給ストレス価格へ一度だけ反映済み";
    const supplyPipelinePanel = `
      <div class="supply-pipeline-panel ${supplyClass}">
        <div class="supply-pipeline-head"><div><span>供給パイプライン評価</span><strong>${escapeHtml(supply.classification || "蓄積中")}</strong></div><b>${escapeHtml(supply.pressureLabel || "蓄積中")}</b></div>
        <div class="supply-pipeline-grid">
          <div><span>流動性需要</span><strong>${escapeHtml(supply.liquidityDemand || "蓄積中")}</strong><small>売買件数・買取掲載・店舗数による売りやすさ</small></div>
          <div><span>供給</span><strong>${escapeHtml(supply.supplyLevel || "蓄積中")}</strong><small>POP・出品・ショップ在庫の増減</small></div>
          <div><span>供給圧力比</span><strong>${pressureRatioText}</strong><small>PSA10増加数 ÷ PSA10取引数${supply.psaSource === "GemRate" ? "（増加は GemRate・世界全体、取引は国内）" : ""}</small></div>
          <div><span>供給吸収率</span><strong>${absorptionRateText}</strong><small>PSA10取引数 ÷ PSA10増加数</small></div>
          <div><span>価格吸収力</span><strong>${escapeHtml(supply.absorptionLabel || "蓄積中")}</strong><small>${escapeHtml(supply.priceConclusion || "供給履歴を蓄積中")}</small></div>
          <div><span>採用期間</span><strong>${supply.sourceWindowDays ? `${fmt.format(supply.sourceWindowDays)}日${supply.status === "暫定" ? "・暫定" : ""}` : "蓄積中"}</strong></div>
          <div><span>将来供給の予備軍</span><strong>${supply.reservePipeline ? "多い" : supply.status === "蓄積中" ? "蓄積中" : "通常"}</strong></div>
          ${learnedStress ? `<div><span>弱気予測価格</span><strong>${stressPriceText}</strong></div>` : `
          <div><span>通常の弱気予測価格</span><strong>¥${fmt.format(card.futurePriceForecast?.bearishPrice || 0)}</strong><small>供給過多の追加反映前</small></div>
          <div><span>供給ストレス価格</span><strong>${stressPriceText}</strong><small>下落補正 ${Number.isFinite(card.supplyStress?.haircutPct) ? `${card.supplyStress.haircutPct}%` : "蓄積中"}</small></div>`}
          <div><span>レギュレーション</span><strong>${escapeHtml(lifecycle.regulationMark || (lifecycle.estimatedRegulationMark ? `推定${lifecycle.estimatedRegulationMark}・未確認` : "未確認"))}</strong><small>スタンダード ${lifecycle.standardLegal == null ? "未確認" : lifecycle.standardLegal ? "使用可" : "使用不可"}</small></div>
          <div><span>販売・再販状況</span><strong>${lifecycle.onSale == null ? "販売継続 未確認" : lifecycle.onSale ? "販売継続中" : "販売終了"} / 再販${escapeHtml(lifecycle.reprintRisk || "未確認")}</strong><small>公式再販 ${lifecycle.officialReprint ? "確認済み" : "未確認"}・再入荷 ${Number.isFinite(lifecycle.restockCount) ? `${fmt.format(lifecycle.restockCount)}回` : "未集計"}</small></div>
          <div><span>需要タイプ</span><strong>${escapeHtml(lifecycle.demandType || "未判定")}</strong><small>${escapeHtml(lifecycle.reason || "供給履歴を蓄積中")}</small></div>
          <div><span>価格への判断</span><strong>${escapeHtml(supply.priceConclusion || "蓄積中")}</strong><small>${supply.highDemand && supply.highSupply ? "需要が強くても供給過多のため上昇根拠にはしない" : "価格上昇への加点は供給吸収確認時のみ"}</small></div>
        </div>
        <div class="supply-limit-breakdown">
          <div><span>利益を狙う仕入れ上限</span><strong>¥${fmt.format(card.buyLimits?.clean?.normalMaxPrice || 0)}</strong><small>中央予測で目標利益・利益率・資金ロック条件を確保</small></div>
          <div><span>安全側損益分岐上限</span><strong>${cardYen(card.buyLimits?.clean?.stressBreakEvenMaxPrice)}</strong><small>供給ストレス時の期待損益0円</small></div>
          <div><span>超低リスク上限</span><strong>¥${fmt.format(card.buyLimits?.clean?.ultraLowRiskMaxPrice || 0)}</strong><small>供給ストレス価格でも目標利益を確保</small></div>
          <div><span>PSA9でも赤字にならない上限</span><strong>${escapeHtml(psa9NonLossDisplay(resilience))}</strong><small>${escapeHtml(psa9Audit.source || "未取得")}・${psa9Audit.measurementType === "actual" ? "実成約" : "参考値"}・費用控除後</small></div>
          <div><span>資金上限</span><strong>¥${fmt.format(card.buyLimits?.clean?.capitalMaxPrice || 0)}</strong></div>
          <div><span>理論上の最終上限</span><strong>¥${fmt.format(card.buyLimits?.clean?.theoreticalFinalMaxPrice || 0)}</strong><small>当日の全条件から算出</small></div>
          <div class="final"><span>運用上限の更新</span><small>急落は即反映・上昇は確認後</small></div>
        </div>
        <div class="operational-limit-note">
          <div><span>算出区分</span><strong>${card.buyLimits?.clean?.operationalLimit?.initial ? "初回算出" : "履歴更新"}</strong></div>
          <div><span>前回の運用上限</span><strong>${Number.isFinite(card.buyLimits?.clean?.previousOperationalMaxPrice) ? `¥${fmt.format(card.buyLimits.clean.previousOperationalMaxPrice)}` : "履歴なし"}</strong><small>${escapeHtml(card.buyLimits?.clean?.operationalLimit?.previousDate || "算出日なし")}</small></div>
          <div><span>当日上限</span><strong>¥${fmt.format(card.buyLimits?.clean?.operationalLimit?.todayLimit || 0)}</strong><small>平滑化前・価格帯単位で切り下げ</small></div>
          <div><span>7日中央値</span><strong>${Number.isFinite(card.buyLimits?.clean?.operationalLimit?.median7) ? `¥${fmt.format(Math.round(card.buyLimits.clean.operationalLimit.median7))}` : "蓄積中"}</strong></div>
          <div><span>30日中央値</span><strong>${Number.isFinite(card.buyLimits?.clean?.operationalLimit?.median30) ? `¥${fmt.format(Math.round(card.buyLimits.clean.operationalLimit.median30))}` : "蓄積中"}</strong></div>
          <div><span>平滑化／初回安全係数</span><strong>${card.buyLimits?.clean?.operationalLimit?.initial ? `${Math.round(Number(card.buyLimits.clean.operationalLimit.initialSafetyFactor || 1) * 100)}%` : escapeHtml(card.buyLimits?.clean?.operationalLimit?.smoothing || "なし")}</strong></div>
          <div><span>上限を制限した理由</span><strong>${escapeHtml(card.buyLimits?.clean?.operationalLimit?.reason || "算出中")}</strong></div>
          <div><span>急変判定</span><strong>${card.buyLimits?.clean?.operationalLimit?.abrupt ? `急変 ${Number(card.buyLimits.clean.operationalLimit.abruptPct || 0).toFixed(1)}%` : "通常範囲"}</strong></div>
          <div><span>急変隔離</span><strong>${card.buyLimits?.clean?.operationalLimit?.quarantinedAbruptChange ? "要確認・前回正常値を保持" : "なし"}</strong><small>${card.buyLimits?.clean?.operationalLimit?.quarantinedAbruptChange ? `提案上限 ¥${fmt.format(card.buyLimits.clean.operationalLimit.proposedOperational || 0)}` : "25%以上の根拠不明変化を監視"}</small></div>
          <div><span>上限算出バージョン</span><strong>${escapeHtml(card.buyLimits?.clean?.operationalLimit?.calculationVersion || "旧方式")}</strong></div>
          <div><span>上限信頼度</span><strong>${escapeHtml(card.buyLimits?.clean?.operationalLimit?.confidence || "低")}</strong></div>
          <p>${escapeHtml((card.buyLimits?.clean?.limitChangeDrivers || []).join(" / ") || "初回のため、次回以降の同日重複を除いた履歴から安定性を確認します")}</p>
        </div>
        <div class="calculation-basis-note"><span>現在価格を前提にした損益</span><strong>現在の平均美品価格 ${cardPriceText}で仕入れた場合</strong></div>
        <div class="break-even-detail">
          <div><span>PSA10になった場合の損益分岐</span><strong>¥${fmt.format(Math.round(resilience?.psa10BreakEvenPrice || 0))}</strong></div>
          <div><span>期待値損益分岐PSA10価格</span><strong>¥${fmt.format(Math.round(resilience?.expectedBreakEvenPrice || 0))}</strong></div>
          <div><span>目標利益維持PSA10価格</span><strong>¥${fmt.format(Math.round(resilience?.targetProfitBreakEvenPrice || 0))}</strong></div>
          <div><span>PSA9だった場合の損益</span><strong class="${psa9ProfitAtCurrent.className}">${psa9ProfitAtCurrent.text}</strong></div>
        </div>
        <div class="limit-profit-examples">
          ${!psaDecision || !purchaseDecision ? `<div><span>運用上限で購入・現在相場</span><strong class="${currentProfitAtFinal.className}">${currentProfitAtFinal.text}</strong></div>
          <div><span>運用上限で購入・供給ストレス</span><strong class="${stressProfitAtFinal.className}">${stressProfitAtFinal.text}／${cardPercent(stressRoiAtFinal)}</strong></div>` : ""}
          <div><span>超低リスク上限で購入・供給ストレス</span><strong class="${stressProfitAtUltra.className}">${stressProfitAtUltra.text}</strong><small>設定した目標利益を維持</small></div>
        </div>
        <p><b>最終上限の決定理由：</b>${escapeHtml(limitReasonLabel(card.buyLimits?.clean))}</p>
        <p><b>供給リスク反映状況：</b>${escapeHtml(riskReflectionText)}</p>
        <small>${escapeHtml(supplyEvidence)}。期待利益＝PSA10率×PSA10手取り＋（1－PSA10率）×PSA9以下手取り－仕入れ値－鑑定料。追加費用と売却手数料も手取りへ反映します。</small>
      </div>
    `;
    const marketSignalsPanel = `
      <section class="market-signal-strip" aria-label="独立した仕入れ評価指標">
        <div class="${floorClass}"><span>下値安定</span><strong>${escapeHtml(floor?.state || "蓄積中")}</strong><small>${floorScoreText}</small></div>
        <div class="demand-${storeDemandKey(card.buybackAnalysis?.label)}"><span>店舗需要</span><strong>${escapeHtml(card.buybackAnalysis?.label || "蓄積中")}</strong><small>${buybackDemandScoreText}</small></div>
        <div><span>将来価格</span><strong>${fmt.format(forecast?.score || 0)}/100</strong><small>${escapeHtml(forecast?.phase || "蓄積中")}</small></div>
        <div><span>売りやすさ</span><strong>${fmt.format(card.overallAssessment?.exitLiquidity || 0)}/100</strong><small>PSA10取引・出口</small></div>
        <div class="supply-${supplyClass}"><span>供給パイプライン</span><strong>${escapeHtml(supply.classification || "蓄積中")}</strong><small>${pressureRatioText}</small></div>
      </section>
    `;
    const overall = card.overallAssessment;
    const overallReasons = overall
      ? [...overall.strengths.map((reason) => `○ ${reason}`), ...overall.cautions.map((reason) => `△ ${reason}`)].join(" / ")
      : "";
    const overallPanel = overall ? `
      <div class="overall-assessment grade-${overall.grade.toLowerCase()}">
        <div><span>銘柄品質</span><strong>${overall.grade}・${overall.label}</strong><b class="score-value">${overall.score}<small>/100</small></b></div>
        <div class="overall-components"><span><b>${overall.exitLiquidity}<small>/100</small></b>売りやすさ</span><span><b>${overall.supplyRisk}<small>/100</small></b>供給リスク耐性</span><span><b>${overall.futurePrice}<small>/100</small></b>将来価格</span></div>
        <p>${escapeHtml(overallReasons || "判定材料を蓄積中")}</p>
      </div>
    ` : "";
    const official = card.official;
    const psaGrowth = official ? psaGrowthSummary(official) : null;
    const officialFetchedDate = String(official?.f || "").slice(0, 10) || "未取得";
    const officialStale = sourceAgeDays(official?.f) > 2;
    const officialPsaPanel = official?.bundle ? `
      <div class="psa-official psa-bundle">
        <div class="psa-bundle-head"><span>PSA公式・4枚セット換算 / 取得 ${escapeHtml(officialFetchedDate)}</span><strong>4枚すべてPSA10 推定 ${Number(official.rate).toFixed(1)}%</strong></div>
        <div class="psa-bundle-parts">${official.parts.map((part) => `<span>${escapeHtml(part.label)}：${Number(part.rate).toFixed(1)}%</span>`).join("")}</div>
        <small>各パーツの公式10取得率を掛け合わせた独立近似です。美品価格・PSA10価格は4枚セット合計のまま計算します。</small>
      </div>
    ` : official ? `
      <details class="psa-official" data-psa-history="${escapeHtml(card.id)}" data-psa-shard="${escapeHtml(official.sh)}">
        <summary>
          <div><span>PSA公式Population / 取得 ${escapeHtml(officialFetchedDate)}</span><strong>PSA10取得率 ${Number(official.savedRate ?? official.rate ?? 0).toFixed(1)}%</strong></div>
          <div class="psa-summary-actions"><b class="psa-growth ${officialStale ? "pending" : psaGrowth.className}">${officialStale ? `最終取得 ${escapeHtml(officialFetchedDate)}・再取得待ち` : `PSA10増加 ${escapeHtml(psaGrowth.label)}`}</b><b>数値を見る</b></div>
        </summary>
        <div class="psa-official-body">
          <div class="psa-official-metrics">
            <div><span>PSA10枚数</span><strong>${fmt.format(official.ten)}枚</strong></div>
            <div><span>TOTAL枚数</span><strong>${fmt.format(official.total)}枚</strong></div>
            <div><span>10取得率</span><strong>${Number(official.savedRate ?? official.rate ?? 0).toFixed(1)}%</strong></div>
          </div>
          <div class="psa-changes">${psaChangeBadge(official.w7, 7)}${psaChangeBadge(official.w30, 30)}${psaChangeBadge(official.w90, 90)}</div>
          <div class="psa-chart" data-psa-chart></div>
          ${official.u ? `<a class="psa-source-link" href="${escapeHtml(official.u)}" target="_blank" rel="noreferrer">PSA公式セットページ</a>` : ""}
        </div>
      </details>
    ` : "";
    const selectedPeriodTrial = detailsOpen ? buildReturnPeriodTrial(card, state.lockDays, state.fee, card.currentStoreOffer?.value ?? card.price) : {};
    const glanceProfit = signedMoney(selectedPeriodTrial.centralProfit);
    const glanceWarning = dataQuality.manualReviewReasons?.[0]
      || dataQuality.dataAnomalyReasons?.[0]
      || limitDisplay.warnings?.[0]
      || dataQuality.dataShortageReasons?.[0]
      || (purchaseDecision?.verdict === "見送り" ? purchaseDecision.reasons?.[0] : "");
    const criticalWarnings = [...new Set([...(dataQuality.manualReviewReasons || []), ...(dataQuality.dataAnomalyReasons || []), ...(limitDisplay.warnings || []), glanceWarning].filter(Boolean))];
    const readyToBuy = !entryHeld && presetFlags.now === true;
    // Show the GO limit next to the verdict so "価格次第" says how far the price has to fall.
    // Display only: the same buyLimits.clean.finalMaxPrice the GO check compares with the store price.
    const candidateProfileDetails = `<p>${escapeHtml(purchaseAvailability.reason || purchaseAvailability.label || "購入先未確認")}</p>
      ${margin ? `<p>条件まで ${cardPercent(margin.pct)}余裕（${escapeHtml(margin.label)}）</p>` : ""}`;
    const priceGuide = rawMode ? null : currentProfitGuide(card);
    const marketWarnings = rawMode ? [] : cardMarketWarnings(card, chosenProfit, marketConfirmedAt);
    const comparisonStore = detailsOpen ? searchProfitView(card, "normal", "store") : null;
    const comparisonLimit = detailsOpen ? searchProfitView(card, "normal", "limit") : null;
    const comparisonMatrix = detailsOpen ? {storeOffer:{centralForecast:comparisonStore.economics,supplyStress:comparisonStore.stress},operationalLimit:{centralForecast:comparisonLimit.economics,supplyStress:comparisonLimit.stress}} : null;
    const comparisonProfit = row => `${signedMoney(row?.expectedProfit).text}／${Number.isFinite(row?.expectedRoi) ? row.expectedRoi.toFixed(1) + "%" : "算出不可"}`;
    const forecastDays = card.futurePriceForecast?.horizonDays ?? FORECAST_HORIZON_DAYS;
    const stressLabel = card.futurePriceForecast?.floorLearning?.average ? "相場下落想定" : "供給ストレス";
    const profitComparison = `<div class="candidate-profit-comparison"><strong>利益比較・${forecastDays}日モデル${card.forecastPeriodMismatch ? "（期間不一致・参考値）" : ""}</strong><div><span>実店舗価格で購入 × 中央予測<br><b>${comparisonProfit(comparisonMatrix?.storeOffer?.centralForecast)}</b></span><span>安定重視上限で購入 × 中央予測<br><b>${comparisonProfit(comparisonMatrix?.operationalLimit?.centralForecast)}</b></span><span>実店舗価格で購入 × ${stressLabel}<br><b>${comparisonProfit(comparisonMatrix?.storeOffer?.supplyStress)}</b></span><span>安定重視上限で購入 × ${stressLabel}<br><b>${comparisonProfit(comparisonMatrix?.operationalLimit?.supplyStress)}</b></span></div><small>検索・期待利益の並び順：${escapeHtml(chosenProfit.label)}。期待黒字は全鑑定結果の損失保証ではありません。</small></div>`;
    const periodProfitSummary = `<div class="period-profit-detail"><span>返却${state.lockDays}日・期待利益（参考）</span><strong class="${glanceProfit.className}">${glanceProfit.text}</strong><small>${card.currentStoreOffer ? "店舗価格" : "基準相場"}で購入 × 同期間の中央比較／期待利益率 ${Number.isFinite(selectedPeriodTrial.rows?.central?.expectedRoi) ? `${selectedPeriodTrial.rows.central.expectedRoi.toFixed(1)}%` : "算出不可"}／${escapeHtml(selectedPeriodTrial.status || '期間履歴不足')}</small></div>`;
    const efficiency = cardEfficiency(card);
    const cardStats = compactStatsHtml(card, chosenProfit, efficiency);
    const compact = !rawMode;
    const heading = compactCardName(card);
    const favoriteLabel = favoriteActive ? "お気に入り登録済み" : psaDecision?.expectedProfit < 0 ? "お気に入りに追加" : "仕入れ候補に追加";
    const nearCap = storeNearCapBadge(card);
    const singleShop = state.singleShopBuy ? cardEfficiency(card)?.singleShop : null;
    const shopTags = (nearCap ? `<span class="single-shop-badge">${escapeHtml(nearCap)}</span>` : "") +
      (singleShop ? `<span class="single-shop-badge" title="${escapeHtml(singleShopLabel(singleShop))}">${escapeHtml(singleShopLabel(singleShop).replace(/（他店と未比較・/,'（'))}</span>` : "");
    const challengeBadge = challenge ? `<span class="challenge-badge${challenge.eye ? ' challenge-eye' : ''}">${challenge.eye ? '目利きしだい' : activeChallenge ? '挑戦枠' : '挑戦枠OK'}</span>` : '';
    const eyeDetails = challenge?.eye && !activeChallenge ? eyeCalloutHtml(challenge) : '';
    const guideWarnings = priceGuide ? [cardMarketPriceNotice(card, marketConfirmedAt, now), priceGuide.noProfitMargin ? "利益余裕なし" : "",
      ...(priceGuide.reasons || []), ...(priceGuide.warnings || []),
      priceGuide.belowPractical ? "採算上、実務価格帯で仕入れ困難" : ""] : [];
    const diagnostic = excludedBy.some(reason => !siteLookupMode || reason !== "名称検索");
    const viewVerdict = lookVerdict(card, {go: readyToBuy && !rawMode && !currentExploration && !activeChallenge,
      held: entryHeld, diagnostic, outside: onBoundary, challengeOnly});
    const metric = lookSortMetric(card, chosenProfit, explicitResultSort ?? state.sort);
    const metricTone = metric.tone === "stop" && !/利益|年率|年換算|年利/.test(metric.label) ? "caution" : metric.tone;
    const repeatedMetric = /^(期待利益(?:率)?|単体・年換算|PSA10取引30日)$/.test(metric.label)
      || compact && /^(PSA10時利益(?:率)?|PSA10相場)$/.test(metric.label);
    const buyWarnings = lookCardWarnings(card, {onBoundary, historyBoundary, margin, challengeOnly, published, diagnostic});
    const stockNote = soldBasis?.onlineUnavailable ? "通販在庫なし・店頭で確認" : stockWatchBadge(card);
    const verdict = rawMode ? rawFlip?.label || "対象外" : currentExploration ? "現相場の探索"
      : viewVerdict.label === "候補" ? (/GO/.test(displayVerdict) ? "価格次第" : displayVerdict) : viewVerdict.label;
    const verdictWarning = !rawMode && !currentExploration && verdict !== "GO"
      ? ["stressOver", "period", "onlineOver"].find(key => buyWarnings.includes(key)) : null;
    const reason = rawMode ? "" : verdict === "GO" ? "上限内の在庫を確認済み"
      : currentExploration ? "現相場維持の仮定"
      : ({stressOver:"ギリギリ超え", period:"期間不一致", onlineOver:"通販上限超え"})[verdictWarning]
        || (offer.price == null ? "購入先未確認" : "");
    const periodWarning = card.forecastPeriodMismatch ? forecastPeriodWarning(card.futurePriceForecast) : "";
    const reasonTitle = verdictWarning === "period" ? periodWarning || lookWarningLabels.period : lookWarningLabels[verdictWarning];
    const cautions = cardCautionsMarkup(card.id, {buyWarnings, warnings: [...criticalWarnings, ...guideWarnings],
      shortageReasons: dataQuality.dataShortageReasons, marketWarnings, psa9Loss, stockNote, verdict, verdictWarning, periodWarning});
    const overseasLinks = card.language === "ja" && card.identityKey && !card.identityReviewRequired ? `
      <section class="market-links overseas-links" aria-label="海外で探す（リンクだけ・自分で確認）">
        <div class="market-links-title">海外で探す</div>
        <div data-overseas-search-links="" aria-live="polite">海外リンクを確認中…</div>
      </section>` : "";
    const overseasPrices = !detailsOpen ? "" : ["raw", "psa10"].map(grade => `<small class="overseas-glance" data-overseas-glance="${escapeHtml(card.id)}" data-overseas-grade="${grade}">${overseasPriceGlance(card, grade, now)}</small>`).join("");
    const row = { id: card.id, html: `
      <article class="row card ${state.purchaseMode === "snkr-raw" ? "snkr-raw-mode" : ""}" data-card-id="${card.id}">
        ${siteLookupMode ? "" : `<a class="thumb" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noreferrer" aria-label="${sourceLabel}で${escapeHtml(name)}を開く">
          ${card.img ? `<img src="${escapeHtml(card.img)}" alt="" loading="lazy" data-look-image /><span class="look-image-fallback">${heading ? escapeHtml(heading.title) : escapeHtml(name)}</span>` : `<span class="helper">画像未登録<br>${heading ? escapeHtml(heading.title) : escapeHtml(name)}</span>`}
          ${compact ? "" : `<div class="series">${card.rarity ? card.rarity : card.model}</div>`}
        </a>`}
        <div class="content">${siteLookupMode ? lookupPhoto(card, heading?.title || name) : ""}
          <div class="headline">
            <div>
              <h3>${heading ? escapeHtml(heading.title) : escapeHtml(name)}${heading?.rarity ? ` <span class="card-fact">${escapeHtml(heading.rarity)}</span>` : ""}</h3>
              ${heading?.set ? `<div class="card-set">${escapeHtml(heading.set)}</div>` : ""}
            </div>
            <div class="headline-side">
            <button class="favorite-toggle ${favoriteActive ? "active" : ""}" type="button" data-toggle-favorite="${card.id}" aria-pressed="${favoriteActive}" aria-label="${favoriteLabel}" title="${favoriteLabel}">${favoriteActive ? "★" : "☆"}${compact ? "" : " " + favoriteLabel}</button>
            </div>
          </div>
          <div class="look-conclusion" data-tone="${viewVerdict.tone}"><strong class="look-verdict">${escapeHtml(verdict)}</strong>${reason ? `<span${verdictWarning ? ` class="reference-warning" data-buy-warning="${verdictWarning}" title="${escapeHtml(reasonTitle)}"` : ""}>${escapeHtml(reason)}</span>` : ""}</div>
          ${cautions.header}
          ${cardStats}
          ${compact ? cardPriceRow(card, offer, keyLimits, psa9GuideView(card), limitDisplay) : ""}
          ${!individualCard || !repeatedMetric ? `<div class="look-card-links">
            ${!individualCard ? `<a class="card-individual-link" data-card-individual="${escapeHtml(card.id)}" target="_blank" rel="noopener">個別ページ</a>` : ""}
            ${repeatedMetric ? "" : `<div class="look-metric" data-tone="${metricTone}"><span>${metric.label}</span><strong>${metric.formatted}</strong></div>`}
          </div>` : ""}
          ${compact ? lookBreakdown(chosenProfit, efficiency, card.buyLimits?.clean?.hitRate, offer, buybackBasisNote(card, chosenProfit.exitLabel), Number.isFinite(chosenProfit.economics?.expectedProfit) ? null : marketTrials.get(card)) : ""}
          <button type="button" class="look-gallery-open" data-look-open aria-label="${escapeHtml(heading?.title || name)}を詳しく見る">詳しく見る</button>
          ${compact ? "" : presetTagsHtml}
          ${state.purchaseMode === "snkr-raw" ? snkrRawPanel : ""}
          ${rawMode ? marketLinks : ""}

          <details class="card-details" data-card-detail="${escapeHtml(card.id)}" ${detailsOpen ? "open" : ""}>
            <summary>詳しい分析</summary>
            <div class="card-details-body">
              ${detailsOpen ? `
              ${rawMode ? "" : marketLinks}${overseasLinks}
              ${cardSection("相場の推移（7・30・75・200日）", `
                <div class="card-period-spark" data-look-spark="${escapeHtml(card.id)}">${lookSparkline(card)}</div>
                <div data-psa10-period-detail="${escapeHtml(card.id)}">${psa10PeriodPanel(card, chosenProfit)}${pairedPriceTrendMarkup(psa10PeriodDetails.get(card.id)?.trend, card.id)}</div>
                ${priceDynamicsShell(card)}${periodProfitSummary}${floorPanel}${forecastPanel}${activityPanel}
              `)}
              ${cardSection("店の価格と在庫", `
                ${cardStoreEvidence(card, offer, now)}${storeOffersShell(card)}${stockPanel}${candidateSoldOutHtml(soldBasis, offer)}
                ${overseasPrices}
              `)}
              ${cardSection("買取店", buybackPanel + buybackContinuityHtml(card, new Set(buybackPanel ? buybackShops.map(shop => shop.shopId) : []))
                + postingCoverageHtml(card) + cardSection("買取倍率と照合根拠", buybackSupportHtml(card, true)))}
              ${cardSection("PSA10の枚数・取得率", `
                ${gradeRateSummary(card, currentTrial)}${gradeHistoryHtml}
                <small>PSA10の増え方 <b data-compact-pop="${escapeHtml(card.id)}">${escapeHtml(compactPsaGrowth(card, now))}</b></small>
                <div data-gemrate-pop-growth="${escapeHtml(card.id)}">${gemRateGrowthPanel(card)}</div>
                <div data-psa10-rate-ref="${escapeHtml(card.id)}">${psa10RateRefPanel(card)}</div>
                <div data-pop-detail-card="${escapeHtml(card.id)}">${gemRatePopulationPanel(card) || officialPsaPanel}</div>
                ${tradeDemandReferenceHtml(card)}
              `)}
              ${cardSection("上限の内訳", `
                ${cardLimitGuide(card, priceGuide || currentProfitGuide(card), limitDisplay, keyLimits, offer, chosenProfit, now)}
                ${limitComparison}${dropGuardNoteHtml(card, chosenProfit)}${buyLimitPanel}${supplyPipelinePanel}${purchaseSummaryPanel}
              `)}
              ${cardSection("資金効率の内訳", `
                ${cardEfficiencyDetails(card, chosenProfit, efficiency, offer)}${saleReferenceShell(card)}${medianPurchaseComparisonHtml(card)}${legacyBuyComparisonShell(card)}
                ${buybackScenarioHtml ? cardSection("買取出口の試算", buybackScenarioHtml) : `<small>買取出口 ${escapeHtml(buybackExit?.reason || "新しく信頼できる価格が2店舗未満")}</small>`}
                ${psaDecisionPanel}${profitComparison}
                ${["current-cap", "current-target"].includes(chosenProfit.basis) ? currentMarketProfitPanel(currentGuideSource(card)) : ""}
                ${currentExploration ? currentMarketProfitPanel(currentTrial, true) : ""}
                ${psa9Loss?.line && !/約−|は赤字/.test(psa9Loss.line) ? `<p>${escapeHtml(psa9Loss.line)}</p>` : ""}${psa9Loss?.detail ? `<small>${escapeHtml(lossBuy === offer.price ? psa9Loss.detail.replace(/^買値 [^・]+/, "上の最安で購入") : psa9Loss.detail)}</small>` : ""}${psa9Loss?.retry ? `<p>${escapeHtml(psa9Loss.retry)}</p>` : ""}
                ${purchasePsa9RatioHtml(card, currentExploration ? currentTrial.purchasePrice : undefined, currentExploration ? {purchaseKind:currentTrial.purchaseKind} : {})}
              `)}
              ${cardSection("PSA9・出品価格", `
                ${psa9GuidePanel(card, compact)}<p data-magi-psa10-reference hidden></p><p data-shinsoku-psa9-reference hidden></p>
                ${rawPsa9Panel}${pokedataPanel}${snkrListingPanel}${!rawMode ? snkrRawPanel : ""}
                <div data-verified-listings="${escapeHtml(card.id)}">${verifiedListingPanel(card)}</div>
              `)}
              ${cardSection("データの確かさ", `
                ${cautions.evidence}
                <ul class="card-evidence-notes">
                  <li>非10はPSA9で試算。PSA8以下・鑑定失敗は未評価。</li>
                  <li>単純年換算。返却時の売価・利益は未保証。</li>
                  <li>PSA10観測平均は同日1記録。欠測補完なし。個別成約と別集計。</li>
                  <li>参考試算・推移は購入GOに不使用。</li>
                  ${decisionReasons ? `<li>${escapeHtml(decisionReasons)}</li>` : ""}
                  ${dataQuality.confidence ? `<li>判定信頼度 ${escapeHtml(dataQuality.confidence)}</li>` : ""}
                </ul>
                ${catalogStatusHtml}${searchDiagnosticPanel}${dataQualityPanel}${priceAuditPanel}${gradingPriceAuditPanel}
                <details data-raw-reference="${escapeHtml(card.id)}" ${openRawReferenceDetails.has(card.id) ? "open" : ""}><summary>美品・単品未開封の参考集計</summary><div></div></details>
                <p class="catalog-source-note"><a href="./data/card-catalog-completion.json" target="_blank" rel="noreferrer">項目別補完状態</a> ／ <a href="./data/operational-limit-history.json" target="_blank" rel="noreferrer">上限履歴・過去の計算根拠</a></p>
              `, "data-card-evidence")}
              ${cardSection("評価と候補条件", `
                ${challenge ? `<button type="button" data-challenge-buy="${escapeHtml(card.id)}">挑戦枠で買った</button>` : ""}
                ${candidateProfileDetails}${presetTagsHtml}${shopTags}${challengeBadge}${eyeDetails}
                ${(activeChallenge || individualCard) && challenge ? challengeCardPanel(challenge) : ""}
                ${marketSignalsPanel}${overallPanel}${cardSupplyMaturity(card)}
                <div class="profit-assessment ${roiAssessmentClass}">${roiAssessment} <span>${hasReliablePeers ? `${roiDifference >= 0 ? "+" : ""}${Math.round(roiDifference)}pt` : "—"}</span><small>素体参考買値・フリマ基準／${roiBandLabel}${hasReliablePeers ? `・中央値 ${Math.round(peerMedianRoi)}%` : ""}</small></div>
              `)}
              ` : ""}
            </div>
          </details>
        </div>
      </article>
    ` };
    markupCache.set(card,{variant,row});
    return row;
  });
  const markupMs = performance.now() - markupStarted;
  const commitStarted = performance.now();
  const committed = commitCardRows(els.grid, cardRows);
  observeOverseasSearchLinks();
  for (const link of els.grid.querySelectorAll('[data-card-individual]')) {
    const target = new URL(shareUrl);
    target.searchParams.set('card', link.dataset.cardIndividual);
    if (link.href !== target.href) link.href = target.href;
  }
  observePriceDynamics();
  observePendingBuybackMeans();
  if(recentPsa9Data||recentPsa9Failure)updateRecentPsa9Markup();
  const domCommitMs = performance.now() - commitStarted;

  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-store-offer-details]')]).forEach(panel=>{const update=()=>{if(panel.open){const card=calculated.find(c=>c.id===panel.dataset.storeOfferDetails);if(card)panel.querySelector('div').innerHTML=storeOffersMarkup(card, cardOfferDisplay(card));}};panel.addEventListener('toggle',update);update();});
  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-sale-reference]')]).forEach(panel=>{const update=()=>{if(panel.open){const card=calculated.find(c=>c.id===panel.dataset.saleReference);if(card)panel.querySelector('div').innerHTML=saleReferenceMarkup(card);}};panel.addEventListener('toggle',update);update();});
  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-legacy-buy-comparison]')]).forEach(panel=>{const update=()=>{if(panel.open){const card=calculated.find(c=>c.id===panel.dataset.legacyBuyComparison);if(card)panel.querySelector('div').innerHTML=legacyBuyComparisonMarkup(card);}};panel.addEventListener('toggle',update);update();});
  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-psa9-detail]')]).forEach(panel=>panel.addEventListener('toggle',()=>{if(panel.open)void loadRecentPsa9(panel.dataset.psa9Detail);}));
  const observer = siteLookupMode ? null : ensureSnkrObserver();
  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-efficiency-comparison]')]).forEach(panel=>{
    panel.addEventListener('toggle',()=>{if(panel.open){const card=calculated.find(c=>c.id===panel.dataset.efficiencyComparison);if(card)renderEfficiencyComparison(panel,card);}});
  });
  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-median-evidence]')]).forEach(panel=>{
    panel.addEventListener('toggle',()=>{if(panel.open){const card=calculated.find(c=>c.id===panel.dataset.medianEvidence);if(card)renderMedianEfficiencyEvidence(panel,card);}});
  });
  committed.changed.flatMap(el=>[...el.querySelectorAll('[data-raw-reference]')]).forEach(panel=>{
    panel.addEventListener('toggle',()=>{
      if(panel.open){openRawReferenceDetails.add(panel.dataset.rawReference);void renderRawConditionReference(panel);}
      else openRawReferenceDetails.delete(panel.dataset.rawReference);
    });
    if(panel.open)void renderRawConditionReference(panel);
  });
  if (observer) committed.changed.forEach((el) => observer.observe(el));
  void ensureOverseasGlance(visibleCards);
  void ensureGemRateReference(visibleCards).then(()=>ensurePsaPopGlance(visibleCards));
  void ensurePsa10RateRef(visibleCards);
  void ensureVerifiedListingReferences(visibleCards);
  committed.changed.forEach(bindPsaHistoryDetails);
  committed.changed.flatMap(el => [...el.querySelectorAll('[data-card-detail]')]).forEach(details => {
    details.addEventListener('toggle', async () => {
      const id = details.dataset.cardDetail;
      if (!details.open) { state.openCardDetails.delete(id); return; }
      state.openCardDetails.add(id);
      if (!details.querySelector('.card-details-body')?.childElementCount) { render(); return; }
      if (!overseasSearchObserver) void loadOverseasSearchLinks(details.closest('.card'));
      void renderPsaVerifiedSpec(details);
      void ensureVerifiedListingReferences(visibleCards);
      void loadPsa10Trade30Display(details);
      void renderMagiPsa10Reference(details, state.cardById[id]);
      await loadPsa10PeriodDetail(id);
      if (await ensurePokedataForCardIds([id])) render();
    });
  });
  committed.changed.flatMap(el => [...el.querySelectorAll('[data-card-detail][open]')]).forEach(details => {
    if (!overseasSearchObserver) void loadOverseasSearchLinks(details.closest('.card'));
    void renderPsaVerifiedSpec(details);
    void loadPsa10PeriodDetail(details.dataset.cardDetail);
    void loadBuybackSupportDetail(details.dataset.cardDetail);
    void loadPsa10Trade30Display(details);
  });
  if (state.openCardDetails.size) {
    for (const details of document.querySelectorAll('[data-card-detail][open]')) {
      void renderMagiPsa10Reference(details, state.cardById[details.dataset.cardDetail]);
    }
  }
  renderFavorites();
  const timing = document.getElementById("searchPerformance");
  lastSearchTiming = {calculationMs,domMs:performance.now()-renderStarted-calculationMs,cacheHit:calculationCacheHit,
    filteringMs,markupMs,domCommitMs,reusedMarkup,changedCards:committed.changed.length,reusedCards:committed.reused};
  if (timing) timing.textContent = `条件処理：計算 ${calculationMs.toFixed(1)}ms${calculationCacheHit ? "（再利用・全件再計算なし）" : "（更新）"}／検索・DOM生成 ${lastSearchTiming.domMs.toFixed(1)}ms（カードHTML ${markupMs.toFixed(1)}ms／DOM差分 ${domCommitMs.toFixed(1)}ms、更新${committed.changed.length}・再利用${committed.reused}枚）。画面描画・通信時間は含みません。`;
  clearTimeout(freshnessRenderTimer);
  if (calculatedCardCache) freshnessRenderTimer = setTimeout(render, Math.max(1,calculatedCardCache.expires-Date.now()));
}

let pendingUIUpdate = null;
function syncFromUI(event, { savePreferences = true, share = true } = {}) {
  if (event?.target?.id === "sortInput") {
    const sort = els.sortInput.value;
    explicitResultSort = siteLookupMode || buyingComparisonSorts.test(sort) ? sort : null;
    cardMarkupCache = null;
    if (explicitResultSort) {
      render();
      return;
    }
  }
  recordBuyBasisPreferenceChange(event);
  if(event?.target?.id && state.specifiedImplicitInputs) state.specifiedImplicitInputs=state.specifiedImplicitInputs.filter(id=>id!==event.target.id);
  clearTimeout(pendingUIUpdate);
  pendingUIUpdate = null;
  if (event?.type === "input") {
    pendingUIUpdate = setTimeout(()=>syncFromUI(),200);
    return;
  }
  state.dropGuard = dropGuardMode(document.getElementById("dropGuardInput")?.value);
  state.currentMarketSearchKind = document.getElementById("currentMarketSearchKindInput")?.value === "purchase" ? "purchase" : "cap";
  state.currentMarketCapMin = parseOptionalNumber(document.getElementById("currentMarketCapMinInput")?.value);
  state.currentMarketManualPrice = parseOptionalNumber(document.getElementById("currentMarketManualPriceInput")?.value);
  const currentControls = document.getElementById("currentMarketControls");
  if (currentControls) currentControls.hidden = state.purchaseMode !== "current-market";
  const currentOnly = state.purchaseMode === "current-market";
  for (const id of ["includePeriodReferenceInput","stressExpectedProfitFilterInput","stressExpectedRoiFilterInput"]) {
    const el = document.getElementById(id);
    if (el) el.disabled = currentOnly;
  }
  syncMainBuyMode();
  state.profitSearchBasis = document.getElementById("profitSearchBasisInput")?.value || "auto";
  for (const [,field,initial] of efficiencyFields) state[field] = document.getElementById(field+'Input') ? parseOptionalNumber(document.getElementById(field+'Input').value) : initial;
  state.efficiencyBuy = document.getElementById('efficiencyBuyInput')?.value || 'reference-min';
  for(const [id,edge] of [['actualPurchaseMinInput','下限'],['actualPurchaseMaxInput','上限']]) {
    const label=document.getElementById(id)?.closest?.('label')?.querySelector?.('span');
    if(label)label.textContent=(referenceSearchEnabled()?'参考買値':'現在買える状態A価格')+' '+edge+'（円）';
  }
  if(event?.target?.id==='efficiencyBuyInput') {
    try {
      const migration=JSON.parse(localStorage.getItem(EFFICIENCY_BASIS_MIGRATION_KEY)||'{}');
      localStorage.setItem(EFFICIENCY_BASIS_MIGRATION_KEY,JSON.stringify({...migration,status:'explicit-choice-retained',chosen:state.efficiencyBuy}));
    } catch { /* A storage restriction must not alter the selected buying basis. */ }
  }
  state.efficiencyScenario = document.getElementById('efficiencyScenarioInput')?.value || 'current';
  state.efficiencyIncludeReference = document.getElementById('efficiencyIncludeReferenceInput')?.checked === true;
  for (const [,field] of explorationFields) state[field] = parseOptionalNumber(document.getElementById(field+'Input')?.value);
  state.observationIncludeReference = document.getElementById('observationIncludeReferenceInput')?.checked !== false;
  renderObservationFilterStatus();
  state.purchaseBelowCurrentCap = document.getElementById("purchaseBelowCurrentCapInput")?.checked === true;
  state.storeNearCap = document.getElementById("storeNearCapInput")?.checked === true;
  state.psa9AboveGuide = document.getElementById("psa9AboveGuideInput").checked;
  state.psa9CostWithin5 = document.getElementById("psa9CostWithin5Input").checked;
  state.buybackRatioReference = document.getElementById("buybackRatioReferenceInput").checked;
  state.marketplaceFallback = document.getElementById("marketplaceFallbackInput")?.checked === true;
  state.singleShopBuy = document.getElementById("singleShopBuyInput")?.checked === true;
  state.stockWatchReference = document.getElementById("stockWatchReferenceInput")?.checked === true;
  state.candidateBoundary = document.getElementById("candidateBoundaryInput")?.checked === true;
  state.includePeriodReference = document.getElementById("includePeriodReferenceInput")?.checked !== false;
  state.psa9RatioMin = parseOptionalNumber(els.psa9RatioMinInput.value);
  state.psa9RatioMax = parseOptionalNumber(els.psa9RatioMaxInput.value);
  state.psa9RatioAggregate = els.psa9RatioAggregateInput.checked;
  state.psa9RatioEstimate = els.psa9RatioEstimateInput.checked;
  state.psa9RatioMarket = els.psa9RatioMarketInput.checked;
  state.visibleLimit = 60;
  state.psaPlan = els.psaPlanInput.value || state.psaPlan;
  state.minSaleTx = Number(els.saleTxMinInput.value || 0);
  state.maxSaleTx = parseOptionalNumber(els.saleTxMaxInput.value);
  state.minSaleTx7 = Number(els.saleTx7MinInput.value || 0);
  state.maxSaleTx7 = parseOptionalNumber(els.saleTx7MaxInput.value);
  state.minPsaTx = Number(els.psaTxMinInput.value || 0);
  state.maxPsaTx = parseOptionalNumber(els.psaTxMaxInput.value);
  state.minPsaTx7 = Number(els.psaTx7MinInput.value || 0);
  state.maxPsaTx7 = parseOptionalNumber(els.psaTx7MaxInput.value);
  state.minBuyback7 = Number(els.buyback7MinInput.value || 0);
  state.maxBuyback7 = parseOptionalNumber(els.buyback7MaxInput.value);
  state.minBuyback30 = Number(els.buyback30MinInput.value || 0);
  state.maxBuyback30 = parseOptionalNumber(els.buyback30MaxInput.value);
  state.minBuyback90 = Number(els.buyback90MinInput.value || 0);
  state.maxBuyback90 = parseOptionalNumber(els.buyback90MaxInput.value);
  state.minBuybackShops = Number(els.buybackShopsMinInput.value || 0);
  state.minBuybackPrice = parseOptionalNumber(els.buybackPriceMinInput.value);
  state.maxBuybackPrice = parseOptionalNumber(els.buybackPriceMaxInput.value);
  state.minRoi = parseOptionalNumber(els.roiInput.value);
  state.minExpectedRoiFilter = parseOptionalNumber(els.expectedRoiFilterInput.value);
  state.minExpectedProfitFilter = parseOptionalNumber(els.expectedProfitFilterInput.value);
  state.minStressExpectedRoiFilter = parseOptionalNumber(els.stressExpectedRoiFilterInput.value);
  state.minStressExpectedProfitFilter = parseOptionalNumber(els.stressExpectedProfitFilterInput.value);
  state.minPsa10 = Number(els.psaMinInput.value || 0);
  state.maxPsa10 = parseOptionalNumber(els.psaMaxInput.value);
  state.minPrice = parseOptionalNumber(els.priceMinInput.value);
  state.maxPrice = parseOptionalNumber(els.priceMaxInput.value);
  state.minPurchaseLimitRatio = parseOptionalNumber(els.purchaseLimitRatioMinInput.value);
  state.minPsaRate = parseOptionalNumber(els.psaRateMinInput.value);
  state.overallFilter = els.overallFilterInput.value || "all";
  state.minExitLiquidity = Number(els.minExitLiquidityInput.value || 0);
  state.minEconomics = Number(els.minEconomicsInput.value || 0);
  state.minMarketStability = Number(els.minMarketStabilityInput.value || 0);
  state.minSupplyRisk = Number(els.minSupplyRiskInput.value || 0);
  state.minFuturePriceScore = Number(els.minFuturePriceScoreInput.value || 0);
  state.maxFuturePriceScore = parseOptionalNumber(els.maxFuturePriceScoreInput.value);
  state.minForecastPrice = parseOptionalNumber(els.minForecastPriceInput.value);
  state.maxForecastPrice = parseOptionalNumber(els.maxForecastPriceInput.value);
  state.minForecastDownside = parseOptionalNumber(els.minForecastDownsideInput.value);
  state.maxForecastDownside = parseOptionalNumber(els.maxForecastDownsideInput.value);
  state.minForecastGap = parseOptionalNumber(els.minForecastGapInput.value);
  state.maxForecastGap = parseOptionalNumber(els.maxForecastGapInput.value);
  state.forecastPhase = els.forecastPhaseInput.value || "all";
  state.forecastConfidence = els.forecastConfidenceInput.value || "all";
  state.forecastSupplyPressure = els.forecastSupplyPressureInput.value || "all";
  state.minForecastAge = parseOptionalNumber(els.minForecastAgeInput.value);
  state.forecastMaturity = els.forecastMaturityInput.value || "all";
  state.maxForecastMonthlyIncrease = parseOptionalNumber(els.maxForecastMonthlyIncreaseInput.value);
  state.stockDemand = els.stockDemandInput.value || "all";
  state.dataQualityFilter = els.dataQualityFilterInput.value || "all";
  state.goConfidenceFilter = els.goConfidenceFilterInput.value || "all";
  state.floorState = els.floorStateInput.value || "all";
  state.priceDirection = els.priceDirectionInput.value || "all";
  state.supplyState = els.supplyStateInput.value || "all";
  state.minFloorScore = parseOptionalNumber(els.minFloorScoreInput.value);
  state.storeDemand = els.storeDemandInput.value || "all";
  state.showSkipped = els.showSkippedInput.checked;
  state.hideThinDemand = els.hideThinDemandInput.checked;
  state.hideReview = els.hideReviewInput.checked;
  state.fundingOnly = els.fundingOnlyInput.checked;
  state.officialOnly = els.officialOnlyInput.checked;
  state.lowRiskAvailability = ["all", "go", "price"].includes(els.lowRiskAvailabilityInput?.value)
    ? els.lowRiskAvailabilityInput.value
    : "all";
  if (els.sortInput.value !== explicitResultSort) {
    explicitResultSort = null;
    state.sort = els.sortInput.value;
  }
  state.q = els.qInput.value.trim();
  state.year2020Only = els.year2020Input.checked;
  state.includeUnknownYear = els.includeUnknownYearInput.checked;
  state.diagnosticSearch = Boolean(els.diagnosticSearchInput?.checked && state.q);
  // The capital, fee and exit settings are read below; render() at the end draws once with all of them.
  scheduleCatalogQueryLoad({ redraw: false });
  state.psaCapital = Number(els.psaCapitalInput.value || 0);
  state.lockedCapital = Number(els.lockedCapitalInput.value || 0);
  state.lockDays = parseOptionalNumber(els.lockDaysInput.value) ?? psaPlanLockDays(selectedPsaPlan());
  if (state.lockDays != null) state.lockDays = Math.max(1, state.lockDays);
  state.minExpectedProfit = Number(els.minExpectedProfitInput.value || 0);
  state.minExpectedRoi = Number(els.minExpectedRoiInput.value || 0);
  state.minAnnualEfficiency = Number(els.minAnnualEfficiencyInput.value || 0);
  if (els.profitHurdleStatus) els.profitHurdleStatus.textContent = `残る採算条件：最低期待利益 ${fmt.format(state.minExpectedProfit)}円／期待利益率 ${state.minExpectedRoi}%／年換算効率 ${state.minAnnualEfficiency}%（返却${state.lockDays}日）。資金・品質60点・供給リスク・期間根拠も別途必要。検索側の中央利益額${optionalConditionText(state.minExpectedProfitFilter, '円')}／中央利益率${optionalConditionText(state.minExpectedRoiFilter, '%')}／PSA10時利益率${optionalConditionText(state.minRoi, '%')}も別条件。0円は計算利益を0にする設定ではありません。`;
  state.maxCapitalShare = Number(els.maxCapitalShareInput.value || 0);
  state.submissionCount = Math.max(1, Number(els.submissionCountInput.value || 1));
  state.ccMember = Boolean(els.ccMemberInput?.checked);
  state.ccCards = Math.max(1, Math.floor(parseOptionalNumber(els.ccCardsInput?.value) ?? DEFAULT_CC_CARDS));
  if (els.ccCardsInput) els.ccCardsInput.value = String(state.ccCards);
  applyPsaPlan();
  const batchFee = state.fee == null ? 0 : state.fee * state.submissionCount;
  els.gradingReserveInput.placeholder = String(batchFee);
  state.gradingReserve = parseOptionalNumber(els.gradingReserveInput.value) ?? batchFee;
  state.saleFeeRate = Number(els.saleFeeRateInput.value || 0);
  state.saleExtraCost = Number(els.saleExtraCostInput.value || 0);
  state.buybackDeductionRate = clamp(Number(els.buybackDeductionRateInput.value || 0), 0, 5);
  state.exitPolicy = ["buyback", "marketplace", "both"].includes(els.exitPolicyInput.value) ? els.exitPolicyInput.value : "buyback";
  state.buybackStoreMode = ["mail", "all", "selected"].includes(els.buybackStoreModeInput?.value) ? els.buybackStoreModeInput.value : "mail";
  state.selectedBuybackStores = String(els.selectedBuybackStoresInput?.value || "").split(",").map((id) => id.trim()).filter(Boolean);
  state.storeTravelCost = Math.max(0, Number(els.storeTravelCostInput?.value) || 0);
  state.snkrRawFeeRate = clamp(Number(els.snkrRawFeeRateInput.value || 0), 0, 100);
  state.snkrRawShipping = Math.max(0, Number(els.snkrRawShippingInput.value || 0));
  state.snkrRawOtherCost = Math.max(0, Number(els.snkrRawOtherCostInput.value || 0));
  state.snkrRawMinTx7 = Math.max(0, Number(els.snkrRawTx7MinInput.value || 0));
  state.snkrRawMinTx30 = Math.max(0, Number(els.snkrRawTx30MinInput.value || 0));
  state.snkrRawMinProfit = Number(els.snkrRawProfitMinInput.value || 0);
  state.snkrRawMinRoi = Number(els.snkrRawRoiMinInput.value || 0);
  state.snkrRawMaxPurchase = parseOptionalNumber(els.snkrRawPurchaseMaxInput.value);
  state.snkrRawMaxReleaseMonths = parseOptionalNumber(els.snkrRawReleaseMonthsInput.value);
  state.snkrRawMaxAgeHours = Math.max(1, Number(els.snkrRawMaxAgeInput.value || 48));
  state.snkrRawCurrentOnly = Boolean(els.snkrRawCurrentOnlyInput.checked);
  state.snkrRawRecentOnly = Boolean(els.snkrRawRecentOnlyInput.checked);
  state.snkrRawIncludeReference = Boolean(els.snkrRawIncludeReferenceInput.checked);
  if (els.capitalAvailabilityStatus) {
    const capital = decisionModel.capitalPlan({ totalCapital: state.psaCapital, lockedCapital: state.lockedCapital, gradingReserve: state.gradingReserve, submissionCount: state.submissionCount, fee: state.fee });
    els.capitalAvailabilityStatus.className = capital.availableCapital > 0 ? "enough" : "short";
    els.capitalAvailabilityStatus.textContent = `使用可能資金 ¥${fmt.format(capital.availableCapital)}（総資金 ¥${fmt.format(state.psaCapital)} − ロック中 ¥${fmt.format(state.lockedCapital)} − 鑑定費予備 ¥${fmt.format(state.gradingReserve)}）。個別カードは1枚で判定し、選択カードの合計はお気に入りで確認します。`;
  }
  if (els.gradingReserveStatus) {
    const required = state.fee * state.submissionCount;
    const enough = state.gradingReserve >= required;
    els.gradingReserveStatus.className = enough ? "enough" : "short";
    els.gradingReserveStatus.textContent = `同時${fmt.format(state.submissionCount)}枚の返却時必要額 ¥${fmt.format(required)} / ${enough ? "予備資金内" : `あと¥${fmt.format(required - state.gradingReserve)}不足`}（個別判定は1枚分で確認）`;
  }
  render();
  if (!siteLookupMode) updateUrl();
  if (savePreferences) saveQuickFilters(share);
}

function assertCalculationDependencies() {
  const required={'PurchaseDecisionModel.expectedEconomics':decisionModel?.expectedEconomics,
    'PurchaseDecisionModel.stockConfirmationCoverage':decisionModel?.stockConfirmationCoverage,
    'PurchaseDecisionModel.capPsa9SalePrice':decisionModel?.capPsa9SalePrice,
    'PurchaseDecisionModel.lowerGradePriceAt':decisionModel?.lowerGradePriceAt,
    'PurchaseDecisionModel.hasBlockingDataAnomaly':decisionModel?.hasBlockingDataAnomaly,
    'LimitDisplayModel.classifyCap':limitDisplayModel?.classifyCap,
    'ExplorationMetrics.purchaseOfferUrl':explorationMetrics?.purchaseOfferUrl,
    'ExplorationMetrics.purchaseProductUrl':explorationMetrics?.purchaseProductUrl,
    'ExplorationMetrics.singleGradeSale':explorationMetrics?.singleGradeSale,
    'CurrentMarketModel.assertDependencies':currentMarketModel?.assertDependencies,
    'PsaPlanModel.costs':window.PsaPlanModel?.costs,
    'PsaPlanModel.lockDays':window.PsaPlanModel?.lockDays,
    'PsaPlanModel.problem':window.PsaPlanModel?.problem,
    'PsaPlanModel.submissionProblem':window.PsaPlanModel?.submissionProblem,
    'PurchaseRatioModel.marketplaceAtGuide':purchaseRatioModel?.marketplaceAtGuide,
    'PurchaseRatioModel.guideSearchReasons':purchaseRatioModel?.guideSearchReasons,
    'FloorLearningModel.resolve':floorLearningModel?.resolve,
    'GemRatePopModel.day':window.GemRatePopModel?.day,
    'GemRatePopModel.valid':window.GemRatePopModel?.valid,
    'GemRatePopModel.compare':window.GemRatePopModel?.compare,
    'Psa10ListingCounts.summarize':explorationMetrics?.listingCounts?.summarize,
    'Psa10ListingCounts.reasons':explorationMetrics?.listingCounts?.reasons,
    'Psa10ListingCounts.text':explorationMetrics?.listingCounts?.text,
    'Psa10ListingCounts.providerViews':explorationMetrics?.listingCounts?.providerViews};
  const missing=Object.keys(required).filter(name=>typeof required[name]!=='function');
  if(missing.length){const error=new Error('計算モジュールの読込失敗・版不一致：'+missing.join('／')+'。再読み込みしてください。');error.code='CALCULATION_DEPENDENCY_UNAVAILABLE';throw error;}
  currentMarketModel.assertDependencies();
}
const STARTUP_PARALLEL_READS = 12;
async function init() {
  if (document.body) document.body.dataset.siteSearch = siteLookupMode ? "lookup" : "candidates";
  const applySavedView = initializeLook();
  searchResultStatus('loading');
  assertCalculationDependencies();
  const conditionElements = searchConditionElements();
  const conditionDefaults=new Map(conditionElements.map(el=>[el.id,conditionValue(el)]));
  for (const el of conditionElements) el.dataset.searchInitialValue = el.value;
  const sourceUrl = new URL(window.location.href);
  restoreQuickFilters(sourceUrl);
  const restoredConditions=new Map(conditionElements.map(el=>[el.id,conditionValue(el)]));
  readUrl();
  captureConditionOrigins(conditionDefaults,restoredConditions);
  initUsualConditions();
  persistExplicitSearchSettings();
  loadFavorites();
  loadActualResults();
  loadGradeObservations();
  globalThis.PokekaSync?.start(keys => {
    const favoritesChanged = favoriteStorageKeys.some(key => keys.has(key));
    const gradesChanged = keys.has(GRADE_OBSERVATIONS_STORAGE_KEY);
    const resultsChanged = keys.has(ACTUAL_RESULTS_STORAGE_KEY);
    const filtersChanged = keys.has(QUICK_FILTER_STORAGE_KEY) && !urlOnlySearch() && pendingUIUpdate === null;
    if (favoritesChanged) loadFavorites();
    if (gradesChanged) loadGradeObservations();
    if (resultsChanged) loadActualResults();
    if (keys.has('pokeka-look-view')) applySavedView?.();
    if (keys.has(challengeRecordsKey)) refreshChallengeRecords();
    if (filtersChanged) {
      restoreQuickFilters(sourceUrl, false);
      state.purchaseMode = migrateQuickSearchMode(sourceUrl);
      syncGuideButtons();
    }
    if (!searchRuntime.booted) return;
    if (filtersChanged) syncFromUI(undefined, { savePreferences: false });
    else if (favoritesChanged || gradesChanged || resultsChanged) render();
    if (favoritesChanged && siteLookupMode && !state.q) renderFavorites();
  });
  const candidateEntryTask = loadCandidateEntry(window.location.href);
  try {
    const manifestRes = await fetch("./data/ui/manifest.json", { cache: "no-store" });
    if (!manifestRes.ok) throw new Error("公開版の照合情報を取得できません。再読み込みしてください。");
    uiDataManifest = await manifestRes.json();
    if (uiDataManifest.version !== 1 || !uiDataManifest.revision || !uiDataManifest.hashes) {
      throw new Error("公開版の照合情報が不正です。異なる版を混在させず停止します。");
    }
    // Optional search settings are independent of the financial data revision.
    const challengeConfigTask = fetchJsonMaybe('./data/challenge-tier-config.json', {affectsCalculation: false});
    loadDropGuardData(dropGuardMode(document.getElementById("dropGuardInput")?.value));
    const magiFile = "data/magi-stock-summary.json";
    const hasMagi = Boolean(uiDataManifest.hashes[uiDataManifest.aliases?.[magiFile] || magiFile]);
    const purchaseFiles = Object.keys(purchaseOnlyShops).filter(id => {
      const file = 'data/' + id + '-stock-summary.json';
      return uiDataManifest.hashes[uiDataManifest.aliases?.[file] || file];
    });
    const initialFiles = ["update-status", "psa-japan-services", "evaluation-model", "evaluation-governance",
      "pokemon-cards-meta", "card-catalog-completion", "state-a-price-evidence", "operational-limit-history",
      "card-catalog/manifest", "card-catalog/search-index", "card-catalog/analysis",
      "cardrush-stock-summary", "hareruya2-stock-summary", "yuyutei-stock-summary", "torecacamp-stock-summary",
      ...(hasMagi ? ["magi-stock-summary"] : []), ...purchaseFiles.map(id => id + '-stock-summary'),
      "shop-buyback-summary", "market-stability-summary", "return-horizon-calibration", "floor-calibration", "fixed-price-reference-index",
      "snkr-listing-summary", "snkr-raw-flip-summary", "pokedata/manifest", "market-research-summary",
      "pokedata-set-discovery", "supply-maturity-hypothesis", "regulation-policy", "psa-population-summary", "psa10-period-summary", "buyback-posting-coverage", "buyback-observation-summary"];
    // Bound parallel reads; each financial input must still pass the pinned hash.
    const startupReads = initialFiles.map(name => () => fetchJsonMaybe(`./data/${name}.json`));
    const readPsa10StandIn = () => fetchJsonMaybe("./data/psa10-stand-in.json", { affectsCalculation: false });
    startupReads.push(() => fetchJsonMaybe("./data/gemrate-reference-summary.json"), loadPsa10RateRef, readPsa10StandIn);
    // The names come first, beside the other files: quick-look.js already shows them, so nothing waits for this. The cards
    // found by name need their own files as well, each read once, because loadCatalogChunk then finds them already fetched.
    if (siteLookupMode && window.QuickLook) startupReads.unshift(async () => {
      const names = await fetchJsonMaybe("./data/card-catalog/search-index.json");
      if (!Array.isArray(names?.cards) || uiDataInvalid) return;
      earlyNameIndex = window.QuickLook.hydrate(names.cards);
      renderEarlyNames();
      const chunks = new Set(window.QuickLook.matches(earlyNameIndex, els.qInput.value.trim()).slice(0, 250).map(entry => Number(entry.chunk)).filter(Number.isInteger));
      startupReads.unshift(...[...chunks].map(chunk => () => fetchJsonMaybe(`./data/card-catalog/chunks/${String(chunk).padStart(3, '0')}.json`, { catalogChunk: true })));
    });
    // A listing-count filter needs this file before any result can be shown.
    if (verifiedListingFields.some(key => parseOptionalNumber(document.getElementById(key + 'Input')?.value) != null)) {
      startupReads.push(() => ensureVerifiedListingReferences([], true));
    }
    await Promise.all(Array.from({ length: STARTUP_PARALLEL_READS }, async () => {
      while (startupReads.length && !uiDataInvalid) await startupReads.shift()();
    }));
    if (uiDataInvalid) throw uiDataError || new Error("公開データの版が一致しません。再読み込みしてください。");
    state.updateStatus = await fetchJsonMaybe("./data/update-status.json");
    state.psa10PeriodSummary = await fetchJsonMaybe("./data/psa10-period-summary.json");
    state.buybackPostingCoverage = await fetchJsonMaybe('./data/buyback-posting-coverage.json');
    state.buybackObservationSummary = await fetchJsonMaybe('./data/buyback-observation-summary.json');
    state.psa10StandIn = (await readPsa10StandIn())?.cards || null;
    const averageCoverage = document.getElementById('psa10AverageCoverage');
    if (averageCoverage) {
      const coverage = state.psa10PeriodSummary?.coverage;
      averageCoverage.textContent = coverage ? `国内PSA10日次相場：履歴保有 ${fmt.format(coverage.historyCards ?? coverage.snapshotCards)}枚。`
        + [7,30,75,200].map(days => `${days}暦日平均算出 ${fmt.format(coverage.byPeriod?.[days]?.meanCards || 0)}枚／観測条件充足 ${fmt.format(coverage.byPeriod?.[days]?.observationSufficientCards || 0)}枚${days === 200 ? `／完全200日 ${fmt.format(coverage.byPeriod?.[days]?.completeCalendarCards || 0)}枚` : ''}`).join('。')
        + `。国内個別実成約 ${fmt.format(coverage.actualTradeCards)}枚とは別集計。欠測補完なし・すべて参考表示。` : '国内PSA10日次履歴：未取得';
    }
    state.psaServices = await fetchJsonMaybe("./data/psa-japan-services.json");
    state.psaServicesReadAttempted = true;
    state.evaluationModel = await fetchJsonMaybe("./data/evaluation-model.json");
    state.evaluationGovernance = await fetchJsonMaybe("./data/evaluation-governance.json");
    populatePsaPlans({ updateLockDays: !new URL(window.location.href).searchParams.has("lock") });
    if (!window.POKEMON_CARDS_META) {
      const loadedMeta = await fetchJsonMaybe("./data/pokemon-cards-meta.json");
      if (loadedMeta) meta = loadedMeta;
    }
    state.catalogCompletion = await fetchJsonMaybe("./data/card-catalog-completion.json");
    state.priceEvidence = await fetchJsonMaybe("./data/state-a-price-evidence.json");
    state.operationalLimitHistory = await fetchJsonMaybe("./data/operational-limit-history.json") || Object.create(null);
    state.catalogManifest = await fetchJsonMaybe("./data/card-catalog/manifest.json");
    const searchIndexPayload = await fetchJsonMaybe("./data/card-catalog/search-index.json");
    state.searchIndex = earlyNameIndex || (Array.isArray(searchIndexPayload?.cards) ? searchIndexModel.hydrate(searchIndexPayload.cards) : []);
    if (state.searchIndex.length && state.catalogCompletion?.cards && catalogIndexAdapter) {
      state.catalogIndex = catalogIndexAdapter.fromSearchAndCompletion(state.searchIndex, state.catalogCompletion.cards);
    } else {
      const catalogIndexPayload = await fetchJsonMaybe("./data/card-catalog/index.json");
      state.catalogIndex = Array.isArray(catalogIndexPayload?.cards) ? catalogIndexPayload.cards : [];
    }
    migrateLegacyGradeResults();
    const analysisCards = state.catalogManifest ? await fetchJsonMaybe("./data/card-catalog/analysis.json") : null;
    if (Array.isArray(analysisCards)) {
      state.cards = analysisCards;
    } else if (Array.isArray(window.POKEMON_CARDS)) {
      state.cards = window.POKEMON_CARDS;
    } else {
      const res = await fetch("./data/pokemon-cards.json", { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      state.cards = await res.json();
    }
    const stockData = await fetchJsonMaybe("./data/cardrush-stock-summary.json");
    state.cardrushStock = stockData?.cards || Object.create(null);
    state.sourceUpdates.cardrush = stockData?.updatedAt || null;
    const hareruya2Data = await fetchJsonMaybe("./data/hareruya2-stock-summary.json");
    state.hareruya2Stock = hareruya2Data?.cards || Object.create(null);
    state.sourceUpdates.hareruya2 = hareruya2Data?.updatedAt || null;
    const yuyuteiData = await fetchJsonMaybe("./data/yuyutei-stock-summary.json");
    state.yuyuteiStock = yuyuteiData?.cards || Object.create(null);
    state.sourceUpdates.yuyutei = yuyuteiData?.updatedAt || null;
    const torecacampData = await fetchJsonMaybe("./data/torecacamp-stock-summary.json");
    state.torecacampStock = torecacampData?.cards || Object.create(null);
    state.sourceUpdates.torecacamp = torecacampData?.updatedAt || null;
    for (const id of purchaseFiles) {
      const summary = await fetchJsonMaybe('./data/' + id + '-stock-summary.json');
      state[id + 'Stock'] = summary?.cards || Object.create(null);
    }
    const magiData = hasMagi ? await fetchJsonMaybe("./data/magi-stock-summary.json") : null;
    state.magiStock = magiData?.held ? Object.create(null) : magiData?.cards || Object.create(null);
    state.sourceUpdates.toreca = meta.updatedAt || meta.generatedAt || null;
    const buybackData = await fetchJsonMaybe("./data/shop-buyback-summary.json");
    state.shopBuybacks = buybackData?.cards || Object.create(null);
    state.buybackShops = buybackData?.shops || Object.create(null);
    state.buybackDates = buybackData?.dates || [];
    state.buybackUpdatedAt = buybackData?.updatedAt || null;
    const marketStabilityData = await fetchJsonMaybe("./data/market-stability-summary.json");
    state.marketStability = marketStabilityData?.cards || Object.create(null);
    state.marketStabilityMeta = marketStabilityData || null;
    state.returnCalibration = await fetchJsonMaybe('./data/return-horizon-calibration.json');
    state.floorCalibration = await fetchJsonMaybe('./data/floor-calibration.json');
    state.fixedPriceReference = await fetchJsonMaybe('./data/fixed-price-reference-index.json');
    const snkrListingData = await fetchJsonMaybe("./data/snkr-listing-summary.json");
    state.snkrListingSummary = snkrListingData?.cards || Object.create(null);
    const snkrRawData = await fetchJsonMaybe("./data/snkr-raw-flip-summary.json");
    state.snkrRawFlipSummary = snkrRawData?.cards || Object.create(null);
    state.snkrRawFlipMeta = snkrRawData || null;
    if (snkrRawData?.defaults) {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("snkrFee")) els.snkrRawFeeRateInput.value = String(snkrRawData.defaults.feeRate ?? 7);
      if (!url.searchParams.has("snkrShip")) els.snkrRawShippingInput.value = String(snkrRawData.defaults.shipping ?? 210);
      if (!url.searchParams.has("snkrOther")) els.snkrRawOtherCostInput.value = String(snkrRawData.defaults.otherCost ?? 0);
    }
    if (els.snkrRawCoverageSummary) {
      const coverage = snkrRawData?.coverage || {};
      els.snkrRawCoverageSummary.innerHTML = `<b>全カード ${fmt.format(coverage.totalCards || 0)}枚</b><span>直リンク ${fmt.format(coverage.directProductLinks || 0)}枚</span><span>完全一致 ${fmt.format(coverage.exactMatchedCards || 0)}枚（${Number(coverage.linkageRatePct || 0).toFixed(2)}%）</span><span>状態A現在価格 ${fmt.format(coverage.currentPriceCards || 0)}枚</span><span>30日成約 ${fmt.format(coverage.sold30Cards || 0)}枚（${Number(coverage.soldDataRatePct || 0).toFixed(2)}%）</span><span>未取得 ${fmt.format(coverage.unattemptedCards || 0)}枚</span><small>段階取得中。PSA取引件数は混ぜていません。</small>`;
    }
    if (state.purchaseMode === "snkr-raw") {
      state.catalogScope = "all";
      if (els.catalogScopeInput) els.catalogScopeInput.value = "all";
      const rawIds = new Set(Object.keys(state.snkrRawFlipSummary));
      await loadCatalogEntries(state.catalogIndex.filter((entry) => rawIds.has(String(entry.id))));
    }
    state.pokedataManifest = await fetchJsonMaybe("./data/pokedata/manifest.json");
    state.marketResearch = await fetchJsonMaybe("./data/market-research-summary.json");
    state.pokedataSetDiscovery = await fetchJsonMaybe("./data/pokedata-set-discovery.json");
    state.supplyMaturityHypothesis = await fetchJsonMaybe("./data/supply-maturity-hypothesis.json");
    state.regulationPolicy = await fetchJsonMaybe("./data/regulation-policy.json");
    if (!state.pokedataManifest) {
      const legacyPokedataData = await fetchJsonMaybe("./data/pokedata-summary.json");
      state.pokedataSummary = legacyPokedataData?.cards || Object.create(null);
    }
    if (els.shopReferenceLinks) {
      const links = Object.values(state.buybackShops).map((shop) => `<a href="${escapeHtml(shop.url)}" target="_blank" rel="noreferrer">${escapeHtml(shop.name)} 買取表</a>`).join("");
      els.shopReferenceLinks.innerHTML = links ? `<span>参照ショップ</span>${links}` : "";
    }
    // Load the pinned supply input before the initial search and forecast calculation.
    const [psaData, gemrateData] = await Promise.all([
      fetchJsonMaybe("./data/psa-population-summary.json"),
      fetchJsonMaybe("./data/gemrate-reference-summary.json"),
    ]);
    state.psaPopulation = psaData?.cards || Object.create(null);
    state.psaSpecificationHeld = psaData?.specificationHeld || Object.create(null);
    attachBundlePopulations(state.psaPopulation);
    state.gemrateSupply = gemRateSupplyWindows(gemrateData);
    applyRecentGradeRates(state.psaPopulation, gemrateData);
    if (uiDataInvalid) throw uiDataError || new Error("公開データの版が一致しません。再読み込みしてください。");
    // Apply the scope selected while initial data was loading. Query chunks are
    // scheduled by syncFromUI once the initial card snapshot is installed.
    let initialScope;
    do {
      initialScope = state.catalogScope;
      if (initialScope === 'analysis') break;
      try { await loadCatalogEntries(catalogIndexMatches(initialScope)); }
      catch (error) { if (state.catalogScope === initialScope) searchRuntime.catalogError = error; }
    } while (initialScope !== state.catalogScope);
    const loadedChallengeConfig = await challengeConfigTask;
    challengeConfig = window.ChallengeTier?.validConfig(loadedChallengeConfig) ? loadedChallengeConfig : null;
    const requestedCard = new URL(window.location.href).searchParams.get('card');
    if (requestedCard && !state.cards.some(card => card.id === requestedCard)) {
      await loadCatalogEntries(state.catalogIndex.filter(entry => entry.id === requestedCard));
    }
    await loadDropGuardData(dropGuardMode(document.getElementById("dropGuardInput")?.value));
    await candidateEntryTask;
    searchRuntime.booted = true;
    syncFromUI(undefined, { savePreferences: !globalThis.PokekaSync?.connected(), share: false });
    const metrics = document.createElement("details");
    metrics.className = "ui-load-metrics";
    const bytes = uiLoadMetrics.reduce((n, r) => n + r.bytes, 0);
    const transfer = uiLoadMetrics.reduce((n,r)=>n+(r.transferBytes||0),0);
    const compressed = uiLoadMetrics.reduce((n,r)=>n+(r.compressedBodyBytes||0),0);
    metrics.innerHTML = `<summary>初期JSON本文（解凍後） ${(bytes / 1048576).toFixed(2)} MiB / ${uiLoadMetrics.length} JSON（監査は必要時）</summary><small>通信 ${transfer ? (transfer/1048576).toFixed(2)+' MiB' : 'キャッシュまたは計測不可'}／圧縮本文 ${compressed ? (compressed/1048576).toFixed(2)+' MiB' : '計測不可'}。JSON解析 ${uiLoadMetrics.reduce((n,r)=>n+r.jsonParseMs,0).toFixed(1)}ms / 展開 ${uiLoadMetrics.reduce((n,r)=>n+r.decodeMs,0).toFixed(1)}ms。通信時間は並列のため合算しません。計算・描画は固定条件で別測定。詳細と元データは保持。<a href="./data/refresh-improvement-audit.json">今回の同入力比較・実補完監査</a> / <a href="./data/recovery-completion-audit.json" target="_blank" rel="noreferrer">公開失敗の回収・今回の実補完監査</a></small>`;
    metrics.dataset.measurements = JSON.stringify(uiLoadMetrics);
    els.catalogCoverageSummary?.after(metrics);
  } catch (err) {
    console.error(err);
    searchRuntime.bootError = err;
    failSearch(err);
    if(err.code==='CALCULATION_DEPENDENCY_UNAVAILABLE')throw err;
    showStatus(
      "カード一覧の読み込みに失敗しました。\n\nこのサイトは `data/pokemon-cards.json` と `data/pokemon-cards-meta.json` を読み込んでいます。`index.html` をファイル直開きすると、ブラウザの制限で JSON の読み込みが止まることがあります。\n\nおすすめ:\n1. GitHub Pages 上で開く\n2. ローカルなら簡易サーバー経由で開く\n   例: `python -m http.server 8000` のように同じフォルダを配信してから `http://localhost:8000/` を開く\n\nもし GitHub Pages に置いたのに出ない場合は、更新後の URL とコンソールエラーを見ます。",
      "error"
    );
  }
}

// Browser event bindings start here; the audit runner evaluates the same model above this line.
const challengeRecordsPanel = document.getElementById('challengeRecords');
const challengeRecordStatus = document.getElementById('challengeRecordStatus');
const refreshChallengeRecords = () => {
  if (challengeRecordsPanel.open) renderChallengeRecords(calculatedCardCache?.matches
    ? calculatedCardsForSearch(state.cards) : calculatedCardCache?.value || []);
};
challengeRecordsPanel.addEventListener('toggle', refreshChallengeRecords);
challengeRecordsPanel.addEventListener('click', event => {
  const button = event.target.closest('[data-challenge-grade]');
  if (!button) return;
  try {
    const rows = readChallengeRecords();
    const row = rows.find(row => row.key === button.dataset.challengeGrade);
    if (!row || row.result !== null || window.ChallengeTier.jstDay(Date.now()) < window.ChallengeTier.addDays(row.date, row.basis.days)) return;
    row.result = button.dataset.psa10 === '1';
    writeChallengeRecords(rows);
    refreshChallengeRecords();
    challengeRecordStatus.textContent = '鑑定結果を保存しました。';
  } catch {
    challengeRecordStatus.textContent = '鑑定結果を保存できませんでした。';
  }
});
document.getElementById('challengeExport').addEventListener('click', () => {
  try {
    const blob = new Blob([JSON.stringify({version: 1, records: readChallengeRecords()}, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pokeka-challenge-purchases.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    challengeRecordStatus.textContent = '購入記録を書き出しました。';
  } catch {
    challengeRecordStatus.textContent = '購入記録を書き出せませんでした。';
  }
});
challengeRecordsPanel.querySelector('[data-challenge-import]').addEventListener('change', async event => {
  const input = event.currentTarget, file = input.files[0];
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw Error('記録のJSONが2 MBを超えています');
    const payload = JSON.parse(await file.text());
    const rows = window.ChallengeTier.mergeRecords(readChallengeRecords(), payload, window.ChallengeTier.jstDay(Date.now()));
    writeChallengeRecords(rows);
    refreshChallengeRecords();
    challengeRecordStatus.textContent = `購入記録を読み込みました（保存済み ${rows.length}件）。`;
  } catch (error) {
    challengeRecordStatus.textContent = `購入記録を読み込めませんでした。${error instanceof SyntaxError ? 'JSONの形式を確認してください。' : error.message}`;
  } finally { input.value = ''; }
});
window.addEventListener('storage', event => {
  if (event.key === challengeRecordsKey) refreshChallengeRecords();
});
document.querySelectorAll(".source-monitor-panel").forEach(panel=>panel.addEventListener("toggle",()=>{
  if (panel.open) renderSourceObservability();
}));
document.getElementById("benchmarkSearchButton")?.addEventListener("click",async event=>{
  event.target.disabled = true;
  const rows=[];
  const detailRows=[];
  const originalDetails=new Set(state.openCardDetails);
  let expected=null;
  const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  try {
    for (const kind of ["全件再計算","計算結果再利用"]) {
      for (let i=0;i<3;i++) {
        forceNextSearchCalculation = kind === "全件再計算";
        const start=performance.now();
        render();
        const snapshot=JSON.stringify(calculatedCardCache.value.map(card=>[card.id,card.buyLimits?.clean,card.purchaseDecision]));
        const ids=JSON.stringify([...els.grid.querySelectorAll("[data-card-id]")].map(el=>el.dataset.cardId));
        const signature=snapshot+ids;
        if (expected == null) expected=signature;
        if (signature !== expected) throw new Error("同条件の計算値・候補IDが一致しません");
        const timing={...lastSearchTiming};
        await frame();
        rows.push({kind,...timing,frameCompletionMs:performance.now()-start});
      }
    }
    const firstId=els.grid.querySelector('[data-card-id]')?.dataset.cardId;
    if(firstId)for(let i=0;i<3;i++){
      state.openCardDetails.delete(firstId);render();
      const start=performance.now();state.openCardDetails.add(firstId);render();
      const generatedMs=performance.now()-start;
      await frame();
      detailRows.push({generatedMs,frameCompletionMs:performance.now()-start,
        elements:els.grid.querySelector(`[data-card-id="${CSS.escape(firstId)}"] .card-details-body`)?.querySelectorAll('*').length||0});
    }
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(expected));
    const conditionHash=[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
    const median=values=>values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
    const measured={fullCalculationMs:median(rows.filter(r=>r.kind==='全件再計算').map(r=>r.calculationMs)),
      renderMs:median(rows.filter(r=>r.kind==='計算結果再利用').map(r=>r.domMs)),
      detailGenerationMs:detailRows.length?median(detailRows.map(r=>r.generatedMs)):null};
    const key=`performance-browser-v2/${navigator.userAgent}/${window.innerWidth}/${conditionHash}`;
    let previous=null;
    try{previous=JSON.parse(localStorage.getItem('pokeka-performance-browser-v2')||'null');}catch{}
    const comparison=previous?.key===key?Object.entries(measured).map(([metric,value])=>({metric,
      before:previous.measured[metric],after:value,warning:Number.isFinite(value)&&Number.isFinite(previous.measured[metric])&&value>previous.measured[metric]*1.3&&value-previous.measured[metric]>20})):[];
    const result={width:window.innerWidth,loadedCards:state.cards.length,valuesAndIdsUnchanged:true,
      dataRevision:uiDataManifest?.revision,conditionHash,rows,detailRows,measured,comparison,
      comparisonState:comparison.length?'同じ環境・計算値・候補IDでの前回比較':'同条件の前回実測なし',
      scope:'実DOM生成と2フレーム到達。通信・端末実機・描画完了保証とは別。設定/安全条件を変更しない'};
    try{localStorage.setItem('pokeka-performance-browser-v2',JSON.stringify({key,measured,at:new Date().toISOString()}));}catch{}
    document.getElementById("searchBenchmarkResult").textContent = JSON.stringify(result);
  } catch(error) {
    document.getElementById("searchBenchmarkResult").textContent=error.message;
  } finally { state.openCardDetails=originalDetails;render();event.target.disabled=false; }
});
document.getElementById("currentMarketSearchKindInput")?.addEventListener("change",syncFromUI);
document.getElementById("dropGuardInput")?.addEventListener("change",syncFromUI);
bindPsa9RatioCoverage();
// Recompute the whole-set statistic if either enclosing disclosure is opened after a lookup.
document.addEventListener('toggle',event => {
  if (siteLookupMode && state.q && event.target.open && event.target.contains(els.operationalConcentrationStat)
    && auditIsOpen(els.operationalConcentrationStat)) render();
},true);
document.getElementById('shopRateSummaryPanel')?.addEventListener('toggle',async event=>{
  if(!event.target.open)return;
  await loadDeferredAudits(els.shopRateSummary);
  renderStoreWideRatios();
});
for (const element of [els.limitModelAudit,els.shopRateSummary,els.marketBacktestSummary,els.catalogCompletionDetails,els.linkCoverageDetails,els.dataFreshness,els.guidePanels]) {
  element?.closest("details")?.addEventListener("toggle",async event=>{
    if (!event.target.open || !auditIsOpen(element)) return;
    await loadDeferredAudits(element);
    const cards = calculatedCardsForSearch(state.cards);
    if (element === els.limitModelAudit) {
      state.limitModelAudit = buildLimitModelAudit(cards);
      window.PURCHASE_LIMIT_MODEL_AUDIT = state.limitModelAudit;
      renderLimitModelAudit(state.limitModelAudit);
    } else if (element === els.shopRateSummary) renderShopRateSummary(cards);
    else if (element === els.marketBacktestSummary) renderMarketBacktest();
    else if (element === els.dataFreshness || element === els.linkCoverageDetails) renderSourceObservability();
    else if (element === els.guidePanels) renderGuide();
    else render();
  });
}
els.roiFocusButton?.addEventListener("click", () => {
  els.minExpectedProfitInput.value = String(purchaseRatioModel.roiOnly(state).minExpectedProfit);
  syncFromUI();
});
[els.psa9RatioMinInput, els.psa9RatioMaxInput, els.psa9RatioAggregateInput, els.psa9RatioEstimateInput, els.psa9RatioMarketInput].forEach(el => el?.addEventListener("input", syncFromUI));
bindReferenceHistory();
[els.buybackStoreModeInput, els.selectedBuybackStoresInput, els.storeTravelCostInput].forEach((el) => el?.addEventListener("input", syncFromUI));
[els.saleTxMinInput, els.saleTxMaxInput, els.saleTx7MinInput, els.saleTx7MaxInput, els.psaTxMinInput, els.psaTxMaxInput, els.psaTx7MinInput, els.psaTx7MaxInput, els.buyback7MinInput, els.buyback7MaxInput, els.buyback30MinInput, els.buyback30MaxInput, els.buyback90MinInput, els.buyback90MaxInput, els.buybackShopsMinInput, els.buybackPriceMinInput, els.buybackPriceMaxInput, els.roiInput, els.expectedRoiFilterInput, els.expectedProfitFilterInput, els.stressExpectedRoiFilterInput, els.stressExpectedProfitFilterInput, els.psaMinInput, els.psaMaxInput, els.priceMinInput, els.priceMaxInput, els.purchaseLimitRatioMinInput, els.psaRateMinInput, els.overallFilterInput, els.minExitLiquidityInput, els.minEconomicsInput, els.minMarketStabilityInput, els.minSupplyRiskInput, els.minFuturePriceScoreInput, els.maxFuturePriceScoreInput, els.minForecastPriceInput, els.maxForecastPriceInput, els.minForecastDownsideInput, els.maxForecastDownsideInput, els.minForecastGapInput, els.maxForecastGapInput, els.minForecastAgeInput, els.forecastMaturityInput, els.maxForecastMonthlyIncreaseInput, els.stockDemandInput, els.dataQualityFilterInput, els.goConfidenceFilterInput, els.floorStateInput, els.priceDirectionInput, els.supplyStateInput, els.minFloorScoreInput, els.storeDemandInput, els.showSkippedInput, els.hideThinDemandInput, els.hideReviewInput, els.fundingOnlyInput, els.officialOnlyInput, els.sortInput, els.psaCapitalInput, els.lockedCapitalInput, els.lockDaysInput, els.minExpectedProfitInput, els.minExpectedRoiInput, els.minAnnualEfficiencyInput, els.maxCapitalShareInput, els.submissionCountInput, els.gradingReserveInput, els.saleFeeRateInput, els.saleExtraCostInput, els.buybackDeductionRateInput, els.exitPolicyInput, els.snkrRawFeeRateInput, els.snkrRawShippingInput, els.snkrRawOtherCostInput, els.snkrRawTx7MinInput, els.snkrRawTx30MinInput, els.snkrRawProfitMinInput, els.snkrRawRoiMinInput, els.snkrRawPurchaseMaxInput, els.snkrRawReleaseMonthsInput, els.snkrRawMaxAgeInput, els.snkrRawCurrentOnlyInput, els.snkrRawRecentOnlyInput, els.snkrRawIncludeReferenceInput, els.diagnosticSearchInput].forEach((el) =>
  el.addEventListener("input", syncFromUI)
);

[els.forecastPhaseInput, els.forecastConfidenceInput, els.forecastSupplyPressureInput].forEach((el) =>
  el.addEventListener("input", syncFromUI)
);

document.getElementById("showAllCardsBtn")?.addEventListener("click", () => {
  siteLookupMode = false;
  if (window.QuickLook) window.QuickLook.taken = true;
  document.body.dataset.siteSearch = "candidates";
  els.qInput.value = "";
  if (lookPreference("view") === "gallery") document.querySelector('[data-look-view="gallery"]')?.click();
  syncFromUI();
});

let composingCardQuery = false;
els.qInput.addEventListener("compositionstart", () => { composingCardQuery = true; });
els.qInput.addEventListener("compositionend", () => {
  composingCardQuery = false;
  applyCardQuery();
});
els.qInput.addEventListener("input", applyCardQuery);

function applyCardQuery() {
  if (composingCardQuery) return;
  state.visibleLimit = 60;
  state.q = els.qInput.value.trim();
  state.diagnosticSearch = Boolean(els.diagnosticSearchInput?.checked && state.q);
  scheduleCatalogQueryLoad();
  if (siteLookupMode) {
    const url = new URL(window.location.href);
    if (state.q) url.searchParams.set('q', state.q); else url.searchParams.delete('q');
    window.history.replaceState({}, "", url);
    return;
  }
  updateUrl();
}

for (const input of [els.year2020Input, els.includeUnknownYearInput]) input.addEventListener("change", () => { readInputs(); render(); });

// A condition changed by hand moves ギリギリライン with it, so the digest's line steps aside (reset brings it back).
const sheetLineInputs = new Set([...computationFields, "dropGuard", "marketplaceFallback", "singleShopBuy"].map(field => field + "Input"));
for (const type of ["change", "input"]) document.addEventListener(type, event => {
  if (sheetLineInputs.has(event.target?.id)) publishedSheetOn = false;
}, true);

els.resetFiltersBtn.addEventListener("click", () => {
  publishedSheetOn = true;
  document.getElementById("dropGuardInput").value = "off";
  for (const [,field] of explorationFields) document.getElementById(field+'Input').value = '';
  document.getElementById("currentMarketCapMinInput").value = "";
  document.getElementById("currentMarketManualPriceInput").value = "";
  document.getElementById("buybackRatioReferenceInput").checked = false;
  if (document.getElementById("marketplaceFallbackInput")) document.getElementById("marketplaceFallbackInput").checked = fleaFallbackChoice = true;
  if (document.getElementById("singleShopBuyInput")) document.getElementById("singleShopBuyInput").checked = singleShopChoice = true;
  if (document.getElementById("stockWatchReferenceInput")) document.getElementById("stockWatchReferenceInput").checked = false;
  if (document.getElementById("candidateBoundaryInput")) document.getElementById("candidateBoundaryInput").checked = false;
  els.psa9RatioMinInput.value = "";
  els.psa9RatioMaxInput.value = "";
  els.psa9RatioAggregateInput.checked = false;
  els.psa9RatioEstimateInput.checked = false;
  els.psa9RatioMarketInput.checked = false;
  els.year2020Input.checked = false;
  els.includeUnknownYearInput.checked = false;
  els.qInput.value = "";
  if (els.diagnosticSearchInput) els.diagnosticSearchInput.checked = false;
  els.saleTxMinInput.value = "30";
  [els.saleTxMaxInput, els.saleTx7MaxInput, els.psaTxMaxInput, els.psaTx7MaxInput, els.buyback7MaxInput, els.buyback30MaxInput, els.buyback90MaxInput, els.buybackPriceMinInput, els.buybackPriceMaxInput, els.priceMinInput, els.priceMaxInput, els.purchaseLimitRatioMinInput, els.psaRateMinInput, els.maxFuturePriceScoreInput, els.minForecastPriceInput, els.maxForecastPriceInput, els.minForecastDownsideInput, els.maxForecastDownsideInput, els.minForecastGapInput, els.maxForecastGapInput, els.minForecastAgeInput, els.maxForecastMonthlyIncreaseInput].forEach((el) => { el.value = ""; });
  [els.saleTx7MinInput, els.psaTxMinInput, els.psaTx7MinInput, els.buyback7MinInput, els.buyback30MinInput, els.buyback90MinInput, els.buybackShopsMinInput, els.psaMinInput].forEach((el) => { el.value = "0"; });
  els.roiInput.value = "40";
  els.expectedRoiFilterInput.value = "0";
  els.expectedProfitFilterInput.value = "0";
  document.getElementById("profitSearchBasisInput").value = "auto";
  document.getElementById('efficiencyMinInput').value = '';
  document.getElementById("purchaseBelowCurrentCapInput").checked = false;
  if (document.getElementById("storeNearCapInput")) document.getElementById("storeNearCapInput").checked = false;
  document.getElementById("includePeriodReferenceInput").checked = true;
  els.stressExpectedRoiFilterInput.value = "0";
  els.stressExpectedProfitFilterInput.value = "0";
  els.psaMaxInput.value = "200000";
  els.overallFilterInput.value = "all";
  [els.minExitLiquidityInput, els.minEconomicsInput, els.minMarketStabilityInput, els.minSupplyRiskInput, els.minFuturePriceScoreInput].forEach((el) => { el.value = "0"; });
  els.forecastPhaseInput.value = "all";
  els.forecastConfidenceInput.value = "all";
  els.forecastSupplyPressureInput.value = "all";
  els.forecastMaturityInput.value = "all";
  els.stockDemandInput.value = "all";
  els.dataQualityFilterInput.value = "all";
  els.goConfidenceFilterInput.value = "all";
  els.floorStateInput.value = "all";
  els.priceDirectionInput.value = "all";
  els.supplyStateInput.value = "all";
  els.minFloorScoreInput.value = "";
  els.storeDemandInput.value = "all";
  els.showSkippedInput.checked = false;
  els.hideThinDemandInput.checked = false;
  els.hideReviewInput.checked = false;
  els.fundingOnlyInput.checked = false;
  els.officialOnlyInput.checked = false;
  els.sortInput.value = "overall-desc";
  els.snkrRawFeeRateInput.value = "7";
  els.snkrRawShippingInput.value = "210";
  els.snkrRawOtherCostInput.value = "0";
  els.snkrRawTx7MinInput.value = "0";
  els.snkrRawTx30MinInput.value = "3";
  els.snkrRawProfitMinInput.value = "0";
  els.snkrRawRoiMinInput.value = "0";
  els.snkrRawPurchaseMaxInput.value = "";
  els.snkrRawReleaseMonthsInput.value = "";
  els.snkrRawMaxAgeInput.value = "48";
  els.snkrRawCurrentOnlyInput.checked = false;
  els.snkrRawRecentOnlyInput.checked = false;
  els.snkrRawIncludeReferenceInput.checked = false;
  if (els.snkrRawReferenceControl) els.snkrRawReferenceControl.hidden = true;
  state.purchaseMode = "combined";
  state.includeAggressiveInCombined = false;
  if (els.includeAggressiveInput) els.includeAggressiveInput.checked = false;
  state.catalogScope = "analysis";
  if (els.catalogScopeInput) els.catalogScopeInput.value = "analysis";
  state.lowRiskAvailability = "all";
  syncLowRiskAvailabilityControl();
  document.querySelectorAll("[data-preset]").forEach((item) => item.classList.toggle('active',item.dataset.preset === 'combined'));
  syncFromUI();
});

els.catalogScopeInput?.addEventListener("change", () => {
  state.purchaseMode = "specified";
  document.querySelectorAll("[data-preset]").forEach((item) => item.classList.toggle('active', item.dataset.preset === 'specified'));
  void setCatalogScope(els.catalogScopeInput.value);
});

document.querySelectorAll("[data-preset]").forEach((button) => {
  button.addEventListener("click", async () => {
    const preset = button.dataset.preset;
    if (preset === "snkr-raw") {
      state.purchaseMode = "snkr-raw";
      state.catalogScope = "all";
      if (els.catalogScopeInput) els.catalogScopeInput.value = "all";
      if (els.snkrRawReferenceControl) els.snkrRawReferenceControl.hidden = false;
      const rawIds = new Set(Object.keys(state.snkrRawFlipSummary));
      searchRuntime.catalogError = null;
      try { await loadCatalogEntries(state.catalogIndex.filter((entry) => rawIds.has(String(entry.id)))); }
      catch (error) {
        if (state.purchaseMode === 'snkr-raw') searchRuntime.catalogError = error;
        render();
        return;
      }
      if (state.purchaseMode !== 'snkr-raw') { render(); return; }
      els.showSkippedInput.checked = false;
      els.sortInput.value = "snkrRawProfit-desc";
      document.querySelectorAll("[data-preset]").forEach((item) => item.classList.toggle("active", item === button));
      syncFromUI();
      return;
    }
    state.purchaseMode = quickSearchMode(preset);
    searchRuntime.catalogError = null;
    state.quickModeOrigin = '利用者選択';
    if (els.snkrRawReferenceControl) els.snkrRawReferenceControl.hidden = true;
    state.lowRiskAvailability = "all";
    syncLowRiskAvailabilityControl();
    // Preset safety belongs to presetQualifications; additional filters remain unchanged.
    // A mode switch changes screening, never the user's numeric filters or sort.
    document.querySelectorAll("[data-preset]").forEach((item) => item.classList.toggle("active", item === button));
    syncFromUI();
  });
});

els.lowRiskAvailabilityInput?.addEventListener("change", syncFromUI);
let previousQualifiedRequest=null;
document.getElementById('previousQualifiedReference')?.addEventListener('toggle',async event=>{
  if(!event.target.open)return;
  const body=document.getElementById('previousQualifiedBody');
  if(!previousQualifiedRequest)previousQualifiedRequest=fetchJsonMaybe('./data/previous-qualified-reference.json',{detail:true,affectsCalculation:false});
  try{const data=await previousQualifiedRequest;if(data?.version!==1||!Array.isArray(data.rows))throw Error('保存参考の読込失敗');
    const focus=new Set(data.focusProfileIds||[]),current=data.rows.filter(r=>focus.has(r.profile)),legacy=data.rows.filter(r=>!focus.has(r.profile));
    const render=r=>'<p><b>'+escapeHtml(r.name||r.id)+'・'+escapeHtml(r.category)+'</b><br><small>'+escapeHtml(r.waitingStatus||'更新状態は詳細監査')+(r.freshness?.length?'／鮮度不足 '+escapeHtml(r.freshness.join('・')):'')+'／当時の価格確認 '+escapeHtml(r.lastPriceAt?formatJstTimestamp(r.lastPriceAt):'不明')+'／状態監査 '+escapeHtml(r.lastCheckedAt?formatJstTimestamp(r.lastCheckedAt):'不明')+'／最終適合 '+escapeHtml(r.lastQualifiedAt?formatJstTimestamp(r.lastQualifiedAt):'記録不足')+'</small><br><small>'+escapeHtml(r.profile)+'／理由 '+escapeHtml((r.reasons||[]).join('・')||r.category)+'／最後の買値 '+(Number.isFinite(r.lastPrice)?'¥'+fmt.format(r.lastPrice):'未取得')+'（当時の参考）／優先補完 '+escapeHtml((r.missing||[]).join('・')||'対象なし・条件/経路は詳細監査')+'</small></p>';
    body.innerHTML='<small>'+escapeHtml(data.note)+'</small><p><b>正式2条件の前回適合 '+current.length+'件</b></p>'+(current.map(render).join('')||'<small>現在の正式条件で保存された離脱カードはありません。</small>')+(legacy.length?'<details><summary>旧条件・比較モードの履歴 '+legacy.length+'件</summary>'+legacy.map(render).join('')+'</details>':'');
  }catch(error){body.textContent=error.message+'。現在候補0件とは別です。';previousQualifiedRequest=null;}
});
document.getElementById('calculationBuyModeInput')?.addEventListener('change',syncFromUI);
document.getElementById("profitSearchBasisInput")?.addEventListener("change", syncFromUI);
for (const field of ['efficiencyBuy','efficiencyScenario','efficiencyIncludeReference',...efficiencyFields.map(([,f])=>f)]) {
  const input = document.getElementById(field+'Input');
  input?.addEventListener('change',syncFromUI);
  if (input?.tagName !== 'SELECT' && input?.type !== 'checkbox') {
    let timer;
    input?.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(syncFromUI,200);});
  }
}
document.getElementById("purchaseBelowCurrentCapInput")?.addEventListener("change", syncFromUI);
document.getElementById("storeNearCapInput")?.addEventListener("change", syncFromUI);
document.getElementById("psa9AboveGuideInput")?.addEventListener("change",syncFromUI);
document.getElementById("psa9CostWithin5Input")?.addEventListener("change",syncFromUI);
document.getElementById("buybackRatioReferenceInput")?.addEventListener("change",syncFromUI);
document.getElementById("marketplaceFallbackInput")?.addEventListener("change",event=>{fleaFallbackChoice=event.target.checked;syncFromUI(event);});
document.getElementById("singleShopBuyInput")?.addEventListener("change",event=>{singleShopChoice=event.target.checked;syncFromUI(event);});
document.getElementById("stockWatchReferenceInput")?.addEventListener("change",syncFromUI);
document.getElementById("candidateBoundaryInput")?.addEventListener("change",syncFromUI);
for (const [,field] of explorationFields) document.getElementById(field+'Input')?.addEventListener('input',syncFromUI);
document.getElementById('observationIncludeReferenceInput')?.addEventListener('change',syncFromUI);
document.getElementById("includePeriodReferenceInput")?.addEventListener("change", syncFromUI);
let currentMarketInputTimer;
for (const id of ["currentMarketCapMinInput","currentMarketManualPriceInput"]) {
  const input = document.getElementById(id);
  input?.addEventListener("change",syncFromUI);
  input?.addEventListener("input", () => {
    clearTimeout(currentMarketInputTimer);
    currentMarketInputTimer = setTimeout(syncFromUI, 200);
  });
}
document.getElementById("activeFilterSummary")?.addEventListener("click", (event) => {
  if (event.target.closest('[data-clear-extra-conditions]')) {
    for (const el of searchConditionElements()) {
      if (window.SearchControls?.active(el)) window.SearchControls.clear(el);
    }
    syncFromUI();
    return;
  }
  const clear = event.target.closest("[data-clear-condition]");
  if (clear) {
    const el = document.getElementById(clear.dataset.clearCondition);
    if (!el) return;
    if (!window.SearchControls?.clear(el)) return;
    syncFromUI();
  }
  if (event.target.closest("[data-open-profit-settings]")) {
    let parent = els.psaCapitalInput.parentElement;
    while (parent) {
      if (parent.tagName === "DETAILS") parent.open = true;
      parent = parent.parentElement;
    }
    els.psaCapitalInput.focus();
  }
});
els.includeAggressiveInput?.addEventListener("change", () => {
  state.includeAggressiveInCombined = Boolean(els.includeAggressiveInput.checked);
  syncFromUI();
});

els.ccMemberInput?.addEventListener("change", syncFromUI);
els.ccCardsInput?.addEventListener("change", syncFromUI);
els.psaPlanInput.addEventListener("change", () => {
  const untouched = Number(els.submissionCountInput.value) === USUAL_SUBMISSION[state.psaPlan];
  state.psaPlan = els.psaPlanInput.value;
  if (untouched && USUAL_SUBMISSION[state.psaPlan]) els.submissionCountInput.value = String(USUAL_SUBMISSION[state.psaPlan]);
  state.psaFeeFromUrl = null;
  applyPsaPlan({ updateLockDays: true });
  syncFromUI();
});

els.copyLinkBtn.addEventListener("click", async () => {
  const url = buildShareUrl();
  await copyText(url.toString());
  els.copyLinkBtn.textContent = "条件URLをコピーしました";
  setTimeout(() => (els.copyLinkBtn.textContent = "この条件をURLに反映"), 1400);
});

els.loadMoreBtn.addEventListener("click", () => {
  state.visibleLimit += 60;
  render();
});

els.grid.addEventListener("click", (event) => {
  const challengeButton = event.target.closest('[data-challenge-buy]');
  if (challengeButton) {
    const card = state.cardById[challengeButton.dataset.challengeBuy];
    const trial = card && challengeTierCandidate(card);
    try {
      if (!trial) throw Error('現在の条件と在庫を確認してください。');
      const rows = readChallengeRecords(), date = window.ChallengeTier.jstDay(Date.now());
      if (!rows.some(row => row.id === card.id && row.plan === state.psaPlan && row.date === date)) {
        rows.push({key: crypto.randomUUID(), id: card.id, identity: card.identityKey || '', name: card.name,
          date, plan: state.psaPlan, basis: trial.basis, result: null});
        writeChallengeRecords(rows);
      }
      challengeRecordsPanel.open = true;
      refreshChallengeRecords();
      challengeRecordStatus.textContent = '購入記録を保存しました。';
      challengeRecordsPanel.scrollIntoView({block: 'nearest'});
    } catch (error) {
      challengeButton.insertAdjacentText('afterend', ` 購入記録を保存できませんでした。${error.message}`);
    }
    return;
  }
  const button = event.target.closest("[data-toggle-favorite]");
  if (button) {
    const id = button.dataset.toggleFavorite;
    toggleFavorite(id, { confirmRemoval: state.favorites.has(String(id)) });
  }
});

els.favoritesList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-favorite]");
  if (button) toggleFavorite(button.dataset.removeFavorite, { confirmRemoval: true });
});

els.actualResultForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const cardId = els.actualCardIdInput.value.trim();
  const baseDate = els.actualBaseDateInput.value;
  const specimenId = els.actualSpecimenInput.value.trim();
  const catalogRow = state.catalogIndex.find((row) => String(row.id) === cardId);
  if (!catalogRow || !specimenId) {
    els.actualResultStatus.textContent = "掲載カードIDと個体メモを確認してください。";
    return;
  }
  const observationKey = `${cardId}:${baseDate}:${specimenId}`;
  const salePrice = parseOptionalNumber(els.actualSalePriceInput.value);
  state.gradeObservations[observationKey] = {
    cardId, cardName: catalogRow.name, baseDate, specimenId,
    releaseYear: catalogRow.releaseYear || null,
    inspection: els.actualInspectionInput.value,
    grade: els.actualGradeInput.value,
    salePrice,
    recordedAt: new Date().toISOString(),
  };
  saveGradeObservations();
  const key = `${cardId}:${baseDate}`;
  const matchingOutcome = state.marketBacktest?.outcomes?.find((row) => String(row.cardId) === cardId && row.baseDate === baseDate);
  const latestSnapshot = state.marketBacktest?.latestSnapshots?.[cardId];
  const snapshot = matchingOutcome?.snapshot
    || (backtestModel.decodeSnapshot(latestSnapshot).date === baseDate ? latestSnapshot : null);
  let result = null;
  if (snapshot && salePrice > 0) {
    state.actualResults[key] = {
      grade: els.actualGradeInput.value,
      salePrice,
      gradingFee: parseOptionalNumber(els.actualGradingFeeInput.value),
      saleFeeRate: parseOptionalNumber(els.actualSaleFeeInput.value),
      recordedAt: new Date().toISOString(),
    };
    result = backtestModel.actualProfit(state.actualResults[key], snapshot);
    if (result) saveActualResults();
  }
  els.actualResultStatus.textContent = `${catalogRow.name}・${specimenId}の${els.actualGradeInput.value}を保存しました。${result ? `実現利益 ¥${fmt.format(result.realizedProfit)}。` : "実売価格または判定時点スナップショットがないため、実現利益は未計算です。"}`;
  renderMarketBacktest();
  render();
});

els.exportGradeHistoryBtn?.addEventListener("click", () => {
  const payload = { schema: 1, exportedAt: new Date().toISOString(), observations: state.gradeObservations };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "pokeka-grading-observations.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

els.importGradeHistoryInput?.addEventListener("change", async () => {
  const file = els.importGradeHistoryInput.files?.[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    if (payload.schema !== 1 || !payload.observations || typeof payload.observations !== "object") throw new Error("形式が異なります");
    let imported = 0;
    for (const [key, row] of Object.entries(payload.observations)) {
      if (!row || !state.catalogIndex.some((card) => String(card.id) === String(row.cardId))
        || !row.specimenId || !["PSA10", "PSA9", "PSA8以下"].includes(row.grade)) continue;
      state.gradeObservations[key] = row;
      imported += 1;
    }
    saveGradeObservations();
    render();
    els.actualResultStatus.textContent = `${fmt.format(imported)}件の鑑定記録を読み込みました。重複キーは新しいファイル側で更新しました。`;
  } catch (error) {
    els.actualResultStatus.textContent = `読み込みできません: ${error.message}`;
  }
  els.importGradeHistoryInput.value = "";
});

function updateFavoriteQuantity(event, immediate = false) {
  const input = event.target.closest("[data-favorite-quantity]");
  if (!input) return;
  const id = String(input.dataset.favoriteQuantity || "");
  if (!state.favorites.has(id)) return;
  state.favoriteQuantities[id] = Math.max(1, Math.floor(Number(input.value || 1)));
  saveFavorites();
  clearTimeout(favoriteQuantityRenderTimer);
  favoriteQuantityRenderTimer = setTimeout(renderFavorites, immediate ? 0 : 250);
}

function updateFavoriteCost(event, immediate = false) {
  const input = event.target.closest("[data-favorite-cost]");
  if (!input) return;
  const id = String(input.dataset.favoriteCost || "");
  if (!state.favorites.has(id)) return;
  const cost = Math.max(0, Number(input.value || 0));
  if (cost !== state.favoriteCosts[id] && globalThis.PokekaSync?.received(FAVORITE_ANCHORS_STORAGE_KEY, id)) delete state.favoriteBreakEvenAnchors[id];
  state.favoriteCosts[id] = cost;
  saveFavorites();
  clearTimeout(favoriteQuantityRenderTimer);
  favoriteQuantityRenderTimer = setTimeout(renderFavorites, immediate ? 0 : 250);
}

els.favoritesList.addEventListener("input", (event) => {
  updateFavoriteQuantity(event);
  updateFavoriteCost(event);
});
els.favoritesList.addEventListener("change", (event) => {
  const plan = event.target.closest("[data-favorite-plan]");
  if (plan && state.favorites.has(plan.dataset.favoritePlan)) {
    const id = plan.dataset.favoritePlan;
    if (plan.value !== state.favoritePlans[id] && globalThis.PokekaSync?.received(FAVORITE_ANCHORS_STORAGE_KEY, id)) delete state.favoriteBreakEvenAnchors[id];
    state.favoritePlans[id] = plan.value;
    saveFavorites();
    renderFavorites();
  }
  updateFavoriteQuantity(event, true);
  updateFavoriteCost(event, true);
});

els.openFavoritesBtn.addEventListener("click", () => {
  els.favoritesPanel.open = true;
  els.favoritesPanel.scrollIntoView({ behavior: "smooth", block: "start" });
});

els.copyFavoritesBtn.addEventListener("click", async () => {
  await copyText(favoritesMemo());
  els.copyFavoritesBtn.textContent = "コピーしました";
  setTimeout(() => (els.copyFavoritesBtn.textContent = "メモ用にコピー"), 1400);
});

els.exportFavoritesBtn.addEventListener("click", exportFavoritesCsv);
document.getElementById("exportFavoritePriorityBtn").addEventListener("click", () => {
  const config = { version: 2, importantHours: 6, normalHours: 720, favoriteIds: [...state.favorites], intervalMs: 1200, timeBudgetMs: 360000, retryLimit: 3, normalShare: 0.25 };
  const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: "application/json" }));
  const link = document.createElement("a"); link.href = url; link.download = "priority-price-config.json"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});

els.exportSearchBtn.addEventListener("click", exportSearchCsv);

els.importSearchInput.addEventListener("change", async () => {
  const file = els.importSearchInput.files?.[0];
  if (!file) return;
  try {
    await importSearchCsv(file);
  } catch (err) {
    window.alert(err?.message || "検索条件CSVを読み込めませんでした。");
    els.importSearchInput.value = "";
  }
});

els.favoriteSearchInput.addEventListener("input", () => {
  state.favoriteQuery = els.favoriteSearchInput.value || "";
  renderFavorites();
});

els.importFavoritesInput.addEventListener("change", async () => {
  const file = els.importFavoritesInput.files?.[0];
  if (!file) return;
  const lines = (await file.text()).replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  const rows = lines.map(parseCsvLine);
  const idIndex = Math.max(0, rows[0]?.findIndex((cell) => cell.trim().toLowerCase() === "id"));
  const quantityIndex = rows[0]?.findIndex((cell) => cell.trim() === "数量") ?? -1;
  const costIndex = rows[0]?.findIndex((cell) => cell.trim() === "仕入れ単価") ?? -1;
  const planIndex = rows[0]?.findIndex((cell) => cell.trim() === "試算PSAプランID") ?? -1;
  const anchorIndex = rows[0]?.findIndex((cell) => cell.trim() === '購入時固定損益分岐JSON') ?? -1;
  const validIds = new Set(state.cards.map((card) => String(card.id)));
  const importedRows = rows.slice(1).filter((row) => validIds.has(String(row[idIndex] || "")));
  const imported = importedRows.map((row) => String(row[idIndex] || ""));
  state.favorites = new Set(imported);
  state.favoriteQuantities = Object.create(null);
  state.favoriteCosts = Object.create(null);
  state.favoritePlans = Object.create(null);
  state.favoriteBreakEvenAnchors = Object.create(null);
  importedRows.forEach((row) => {
    const id = String(row[idIndex] || "");
    state.favoriteQuantities[id] = quantityIndex >= 0 ? Math.max(1, Math.floor(Number(row[quantityIndex] || 1))) : 1;
    if (costIndex >= 0 && Number(row[costIndex]) >= 0) state.favoriteCosts[id] = Number(row[costIndex]);
    if (planIndex >= 0) state.favoritePlans[id] = String(row[planIndex] || "");
    if (anchorIndex >= 0) { try { const anchor = JSON.parse(row[anchorIndex]); if (anchor?.signature && Number.isFinite(anchor.price)) state.favoriteBreakEvenAnchors[id] = anchor; } catch { /* Older CSVs need no anchor. */ } }
  });
  saveFavorites();
  render();
  els.favoritesPanel.open = true;
  els.importFavoritesInput.value = "";
});

els.clearFavoritesBtn.addEventListener("click", () => {
  state.favorites.clear();
  state.favoriteQuantities = Object.create(null);
  state.favoriteCosts = Object.create(null);
  state.favoritePlans = Object.create(null);
  state.favoriteBreakEvenAnchors = Object.create(null);
  saveFavorites();
  render();
});

init().catch((err) => {
  console.error(err);
  failSearch(err);
  if(err.code==='CALCULATION_DEPENDENCY_UNAVAILABLE')els.grid?.replaceChildren();
  showStatus(err.code==='CALCULATION_DEPENDENCY_UNAVAILABLE'?err.message:"予期しないエラーが発生しました。ブラウザの開発者ツールでコンソールを確認してください。", "error");
});

els.guideButtons.forEach((btn) => {
  btn.addEventListener("click", () => setGuideMode(btn.dataset.guideMode));
});
