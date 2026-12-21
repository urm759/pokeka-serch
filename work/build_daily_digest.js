// Daily buying digest: a few KB summary of the formal search URLs for a phone page and later
// notifications. Reads the profile audit that finalize just wrote; no source requests, no AI.
const fs = require('node:fs'), path = require('node:path');
const decisionModel = require('../decision-model');
const challengeConfig = require('../data/challenge-tier-config.json');
const { buildChallengeHistory } = require('./digest_challenge_history');
const marketTrend = require('./build_market_trend');
const userRefresh = require('./user_refresh_targets');
const {blend} = require('./psa10_cross_source_blend');
const DAY = 86400000;
const DEPARTURE_REASON_LABELS = [
  [/^利益条件$/, '利益が足りない'],
  [/^国内PSA9比率$/, 'PSA9の比率'],
  [/^(見送り非表示|プリセット条件)$/, '条件から外れた'],
  [/在庫/, '在庫切れ'],
  [/上限算出不可/, '上限が出せない'],
];
const {history:entryHistory} = require('./candidate_entry');
// Display only (4-J AU, 12-15): how far the saved PSA9 / PSA10 inputs moved when a card left.
// Kept here, not in candidate_entry.js, because that file is part of the departure code hash.
const priceMove = (before, after) => Number.isFinite(before) && Number.isFinite(after) && before > 0 && before !== after
  ? {before, after, pct: Math.round((after - before) / before * 1000) / 10} : null;
const medianPrice = values => {
  const sorted = values.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length ? Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : null;
};
const shopName = source => String(source || '').replace(/状態[A-Z]$/, '') || null;
const DECISION_CAUSES = [[/価格安定性/, '値動きが不安定'], [/価格の?対立/, '店ごとの値段が割れている'], [/銘柄品質/, '銘柄の点数が下がった']];
// Display only (owner 12-16): which saved input moved when a card left, so the owner can judge
// whether it may come back and whether a card already bought is still worth submitting.
function departureCauses(detail) {
  const before = detail?.before, after = detail?.after;
  if (!before || !after) return [];
  const causes = [];
  const buy = priceMove(before.purchase?.price, after.purchase?.price);
  if (buy && buy.pct >= 3) {
    const from = shopName(before.purchase?.source), to = shopName(after.purchase?.source);
    causes.push({kind: 'buy', ...buy, ...(from && to && from !== to && {from, to})});
  }
  const exitPrice = side => medianPrice((side.buyback || []).filter(row => row?.adoptable).map(row => row.price));
  const exit = priceMove(exitPrice(before), exitPrice(after));
  if (exit && exit.pct <= -3) causes.push({kind: 'exit', ...exit});
  const psa10 = priceMove(before.psa10, after.psa10);
  if (psa10 && psa10.pct <= -5) causes.push({kind: 'psa10', ...psa10});
  const old = new Set(before.decision?.reasons || []);
  for (const reason of after.decision?.reasons || []) {
    const label = !old.has(reason) && DECISION_CAUSES.find(([pattern]) => pattern.test(reason))?.[1];
    if (label && !causes.some(c => c.label === label)) causes.push({kind: 'decision', label, detail: String(reason)});
  }
  return causes;
}
// "Narrow" for the profit line: it was the only reason and every moved price stayed within 5%.
const profitNarrow = (reasons, causes) => reasons?.length === 1 && reasons[0] === '利益条件' && causes.length > 0
  && causes.every(c => Number.isFinite(c.pct) && Math.abs(c.pct) <= 5);
function departureMoves(row, detail) {
  if (!detail) return row;
  const psa9 = (row.reasons || []).includes('国内PSA9比率') && priceMove(detail.before?.psa9?.price, detail.after?.psa9?.price);
  const aggregate = [detail.before?.psa9?.measurementType, detail.after?.psa9?.measurementType].includes('aggregate');
  const psa10 = priceMove(detail.before?.psa10, detail.after?.psa10);
  const psa10Move = psa10 && Math.abs(psa10.pct) >= 10 ? psa10 : null;
  // "Narrow" only when the PSA9 ratio was the sole reason; another failing condition would have removed it anyway.
  const narrow = psa9 && Math.abs(psa9.pct) <= 5 && row.reasons.length === 1;
  const allCauses = departureCauses(detail), causes = allCauses.filter(c => !(psa10Move && c.kind === 'psa10'));
  return {...row,
    ...(psa9 && {psa9Move: {...psa9, ...(aggregate && {aggregate: true}), ...(narrow && {narrow: true})}}),
    ...(psa10Move && {psa10Move}),
    ...(causes.length && {causes}),
    ...(profitNarrow(row.reasons, allCauses) && {narrow: true})};
}
const jstDate = (t = Date.now()) => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function psa10CrossSourceCautions(root, digest) {
  const snapshot = readJson(path.join(root, 'data/psa10-cross-source.json'), null);
  if (snapshot?.input !== 'live' || snapshot.fetch?.status !== 'success' || snapshot.date !== digest.date
      || !Array.isArray(snapshot.cards)) return;
  const candidateIds = new Set(digest.profiles.flatMap(profile =>
    [...profile.candidates, ...profile.gained, ...(profile.challenge?.candidates || [])].map(row => row.id)));
  const cautions = Object.fromEntries(snapshot.cards
    .filter(row => row && candidateIds.has(row.id) && blend(row.mintorePrice, row.psaIndexPrice).mismatch)
    .map(row => [row.id, [row.mintorePrice, row.psaIndexPrice]]));
  if (Object.keys(cautions).length) digest.psa10CrossSourceCautions = cautions;
}
function digestPurchase(row) {
  const p = row.metrics?.purchase || {};
  const shopPrice = row.stockWatch !== true && !row.baselineRetained && p.available !== false && Number.isFinite(p.price);
  return {shopPrice, buy: shopPrice ? p.price : (Number.isFinite(row.buy) ? row.buy : null)};
}
// One evaluator per card and owner plan. The current-market search and the adopted
// central purchase decision use different exits, funded costs and holding periods.
function minimumAtPrice(api, card) {
  const s = api.state, scenarios = card.decisionScenarios;
  const sale = scenarios?.[scenarios.adopted]?.economics?.expectedSale;
  const cache = new Map();
  return buy => {
    if (cache.has(buy)) return cache.get(buy);
    const reasons = [];
    const check = (value, min, label) => {
      if (!Number.isFinite(value) || !Number.isFinite(min)) reasons.push(label + '算出不可');
      else if (value < min) reasons.push(label + '未達');
    };
    let search, decision, headroom;
    if (!Number.isFinite(buy) || buy <= 0) reasons.push('買値不明');
    else {
      if (buy < s.actualPurchaseMin || (s.actualPurchaseMax != null && buy > s.actualPurchaseMax)) reasons.push('購入価格範囲外');
      if (s.psa9RatioMin != null || s.psa9RatioMax != null) {
        const ratio = api.purchasePsa9Ratio(card, buy)?.ratio;
        if (!Number.isFinite(ratio) || (s.psa9RatioMin != null && ratio < s.psa9RatioMin)
          || (s.psa9RatioMax != null && ratio > s.psa9RatioMax)) reasons.push('国内PSA9比率');
      }
      const previous = s.efficiencyManualPrice;
      try {
        s.efficiencyManualPrice = buy;
        search = api.cardEfficiency(card, undefined, undefined, undefined, 'manual');
      } finally { s.efficiencyManualPrice = previous; }
      if (Number.isFinite(sale) && Number.isFinite(s.fee) && s.lockDays > 0)
        decision = decisionModel.economicsFromExpectedSale({expectedSale: sale, purchasePrice: buy, fee: s.fee, lockDays: s.lockDays});
      check(search?.profit, s.minExpectedProfitFilter, '検索期待利益');
      check(search?.roi, s.minExpectedRoiFilter, '検索ROI');
      check(search?.annual, s.efficiencyMin, '単体年換算資金効率');
      check(decision?.expectedProfit, s.minExpectedProfit, '購入判定の期待利益');
      check(decision?.expectedRoi, s.minExpectedRoi, '購入判定のROI');
      check(decision?.annualEfficiency, s.minAnnualEfficiency, '購入判定の年換算');
      if (s.purchaseHeadroomMin != null || s.purchaseHeadroomMax != null) {
        const cap = api.purchaseExploration(card).cap;
        headroom = Number.isFinite(cap) ? (cap / buy - 1) * 100 : null;
      }
    }
    const headroomFailed = (s.purchaseHeadroomMin != null && !(Number.isFinite(headroom) && headroom >= s.purchaseHeadroomMin))
      || (s.purchaseHeadroomMax != null && !(Number.isFinite(headroom) && headroom <= s.purchaseHeadroomMax));
    const result = {reasons, regularReasons: headroomFailed ? [...reasons, '仕入れ余裕率条件'] : reasons, search, decision};
    cache.set(buy, result);
    return result;
  };
}

// Profit, ROI and annual efficiency all decrease as the purchase price rises.
// Stay inside the plan window and the site's original line, to the nearest yen.
function checkedSheetLimits(api, card, atPrice, challengeOnly) {
  const original = api.threeLineLimits(card);
  const s = api.state;
  const ratioFloor = s.psa9RatioMin > 0 ? api.purchasePsa9Ratio(card).psa9Price * s.psa9RatioMin / 100 : 0;
  const headroomFloor = !challengeOnly && s.purchaseHeadroomMax != null
    ? api.purchaseExploration(card).cap / (1 + s.purchaseHeadroomMax / 100) : 0;
  const first = Math.ceil(Math.max(1, s.actualPurchaseMin || 0, ratioFloor, headroomFloor));
  const passes = buy => !(challengeOnly ? atPrice(buy).reasons : atPrice(buy).regularReasons).length;
  function ceiling(line) {
    if (!Number.isFinite(line) || !Number.isFinite(first)) return null;
    let high = Math.floor(Math.min(line, api.state.actualPurchaseMax ?? Infinity)), low = first;
    if (high < low || !passes(low)) return null;
    if (passes(high)) return high;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (!passes(mid)) high = mid - 1;
      else low = mid;
    }
    return low;
  }
  const store = ceiling(original.store), online = ceiling(original.online), stress = ceiling(original.stress);
  const search = stress && atPrice(stress).search, assumed = card.buyLimits?.clean?.assumptions;
  return {store, online, stress, minimumBuy:first, cap: ceiling(card.purchaseDecision?.operationalMaxPrice),
    stressProfit: search?.profit, stressRoi: search?.roi, hitRate: assumed?.hitRate, hitRateSource: assumed?.hitRateSource};
}
// Use the site's existing efficiency model for the actual offer when the profile
// uses a reference price. Keep the candidate's configured economics as-is.
function onlineEconomics(api, card, efficiency) {
  const offer = card.currentStoreOffer;
  if (!offer?.fresh || !offer.available || !(offer.value > 0) || offer.value === efficiency.purchasePrice) return null;
  const { purchasePrice, profit, roi } = api.cardEfficiency(card, undefined, undefined, undefined, 'store');
  return { buy: purchasePrice, profit, roi };
}
// Personal P/V use current-market efficiency. Keep each exit's exact proceeds so
// the calculator can apply the same conservative exit choice at a different rate.
function ownRateEconomics(api, card, efficiency) {
  const { efficiencyScenario, exitPolicy, fee, saleFeeRate, saleExtraCost } = api.state;
  if (efficiencyScenario !== 'current' || !Number.isFinite(efficiency.profit)) return;
  const { assumedRate: hitRate, lowerGradePrice, marketplaceFallback } = api.currentMarketView(card, true);
  if (![hitRate, lowerGradePrice].every(Number.isFinite)) return;
  // The current-market model already caps the lower-grade price and uses no second risk discount.
  const riskBufferPct = 0;
  const { psa10Net, lowerGradeNet } = decisionModel.expectedEconomics({
    assumptions: { hitRate, lowerGradePrice }, forecastPrice: card.psa10,
    saleFeeRate, saleExtraCost, riskBufferPct,
  });
  const data = { hitRate, lowerGradeNet, riskMultiplier: 1 - riskBufferPct / 100, buy: efficiency.purchasePrice, fee };
  if (exitPolicy !== 'buyback' || marketplaceFallback) data.marketplacePsa10Net = psa10Net;
  if (exitPolicy !== 'marketplace' && !marketplaceFallback) {
    const exit = card.buyLimits?.clean?.buybackExit;
    if (!exit?.usable) return;
    const grossCurrent = decisionModel.median(exit.trustedRows.map(row => row.conservativePrice));
    // The published scenario's net is rounded. Derive the unrounded net before weighting by grade.
    data.buybackPsa10Net = decisionModel.buybackScenarioProceeds({
      grossCurrent, currentPsa10Price: card.psa10, psa10Price: card.psa10,
      deductionRate: exit.scenarios.current.deductionRate, saleExtraCost, travelCost: exit.travelCost,
    }).netPsa10;
  }
  return Object.values(data).every(Number.isFinite) ? data : undefined;
}
function card(row) {
  const m = row.metrics || {}, p = m.purchase || {};
  const stockWatch = row.stockWatch === true;
  const {shopPrice, buy} = digestPurchase(row);
  const roi = row.roi ?? m.efficiency?.roi;
  return { id: row.id, name: String(row.name || '').replace(/\s*\(.*$/, '').slice(0, 60),
    buy,
    store: shopPrice ? p.source || null : null, url: shopPrice ? p.url || null : null,
    fresh: shopPrice && p.fresh === true, priceAt: shopPrice ? p.priceObservedAt || null : null,
    ...(stockWatch && {stockWatch}), ...(!shopPrice && {referenceBuy: true}),
    cap: Number.isFinite(m.decision?.operationalLimit) ? m.decision.operationalLimit : null,
    roi: Number.isFinite(roi) ? roi : null,
    ...(row.onlineEconomics?.buy === buy && buy != null ? {onlineEconomics: row.onlineEconomics} : {}),
    ...(row.buy !== buy && {profitBuy: row.buy ?? null}),
    profit: Number.isFinite(row.profit) ? Math.round(row.profit) : null, annual: Number.isFinite(row.annual) ? Math.round(row.annual * 10) / 10 : null,
    ...(row.ownRateEconomics && {ownRateEconomics: row.ownRateEconomics}),
    verdict: row.baselineRetained ? null : row.go || m.decision?.verdict || null,
    ...(row.conditionMargin && {conditionMargin:row.conditionMargin}),
    ...(row.soldOutBasis && {soldOutBasis:row.soldOutBasis}),
    ...(row.singleShop && {singleShop: row.singleShop}),
    ...(row.psa9Loss && {psa9Loss: row.psa9Loss}) };
}
// シンソクの PSA9 売値で割ると国内PSA9比率の上限（今はどの条件も 120%）を超える候補に、確認の印を付ける（12-17）。
// 表示だけ。計算・条件・判定は変えない。シンソクの値は3日より古ければ使わない。
const SHINSOKU_RATIO_MAX = 120, SHINSOKU_MAX_AGE = 3 * DAY;
function markShinsokuPsa9(root, digest, now) {
  const ref = readJson(path.join(root, 'data/shinsoku-psa9-reference.json'), null);
  const at = Date.parse(ref?.observedAt);
  if (!ref?.cards || !Number.isFinite(at) || now - at > SHINSOKU_MAX_AGE) return;
  const mark = row => {
    const price = ref.cards[row?.id]?.price, buy = row?.buy;
    if (!(price > 0) || !(buy > 0)) return;
    const pct = Math.round(buy / price * 1000) / 10;
    if (pct > SHINSOKU_RATIO_MAX) row.shinsokuPsa9 = {price, pct};
  };
  for (const profile of digest.profiles || []) {
    (profile.candidates || []).forEach(mark);
    (profile.challenge?.candidates || []).forEach(mark);
  }
}
// Display only, after selection. Each shop contributes its seven-day PSA10 mean once.
function buybackStrength(card, shops, now) {
  const ratios = [];
  for (const shop of Object.values(shops || {})) {
    const [mean, days, last] = shop.periods?.[7] || [];
    const age = now - Date.parse(last);
    if (shop.identity !== card.identityKey || !(days > 0 && age >= 0 && age <= 7 * DAY)) continue;
    if (Number.isFinite(mean) && mean > 0) ratios.push(mean / card.snkPsa10Price);
  }
  return {shops: ratios.length, bestRatio: ratios.length ? Math.max(...ratios) : null,
    strongShops: ratios.filter(ratio => ratio >= 0.90).length};
}
function sellCautions(root, digest, now) {
  const ids = new Set((digest.storeSheet?.rows || []).map(c => c.id));
  for (const p of digest.profiles || []) {
    if (!/^user-/.test(p.id)) continue;
    for (const c of [...(p.candidates || []), ...(p.challenge?.candidates || [])]) ids.add(c.id);
  }
  for (const c of [...(digest.aiPicks?.picks || []), ...(digest.aiPicks?.waits || [])]) ids.add(c.id);
  if (!ids.size) return;
  const listings = readJson(path.join(root, 'data/mintore-listing-summary.json'), null);
  if (!listings?.cards) return;
  const buyback = readJson(path.join(root, 'data/buyback-observation-summary.json'), null);
  if (!buyback?.cards) return;
  const catalog = fs.readFileSync(path.join(root, 'data/pokemon-cards.json'));
  const catalogHash = require('node:crypto').createHash('sha256').update(catalog).digest('hex');
  const {providerViews} = require('../psa10-listing-counts');
  const result = {};
  for (const card of JSON.parse(catalog)) {
    const {id, p10tv7, p10tv30, snkPsa10Price} = card;
    if (!ids.has(id) || !Number.isFinite(snkPsa10Price) || snkPsa10Price <= 0) continue;
    const current = providerViews(listings, card, {catalogHash, now}).psa10.current;
    if (!current?.exact || current.stale || !Number.isInteger(p10tv7) || p10tv7 < 0) continue;
    if (!p10tv7 && (!Number.isInteger(p10tv30) || p10tv30 < 0)) continue;
    // 7日が0件なら30日分で換算。両方0件は「売れていない」。未取得とは区別する。
    const days = p10tv7 ? current.lower * 7 / p10tv7 : p10tv30 ? current.lower * 30 / p10tv30 : null;
    const {shops, strongShops} = buybackStrength(card, buyback.cards[id], now);
    // Only the warning carries a tooltip. No shop identities, prices or ratios in the digest.
    // Answer check 12-18 (analysis/sell-through-20261218): among slow cards, one shop buying at 90% of
    // the PSA10 market or more was enough (21.7% vs 35.1% fell 10%+ in 14 days); unconfirmed buyback was
    // not weaker, so the caution needs confirmed shops that all stay under 90%.
    const warning = (days === null || days >= 30) && shops > 0 && strongShops === 0
      ? `出品${current.lower}件・7日の取引${p10tv7}件・相場の9割以上で買う店 0店（確かめた店${shops}店）` : null;
    result[id] = {stockDays: days === null ? null : Math.round(days), strongShops, warning};
  }
  return result;
}
// The owner's two conditions also steer shop price refresh order (owner approval 2026-12-01).
// Only the order changes: the per-run time budget, and so the request count, stays the same.
function writeUserRefreshTargets(root, personal, now, formalIds) {
  if (!personal.some(p => Array.isArray(p.refreshIds))) return;
  const file = path.join(root, userRefresh.FILE);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify({version: 1, at: new Date(now).toISOString(), ...userRefresh.select(personal, formalIds)}));
}

function build(root = path.join(__dirname, '..'), now = Date.now(), userProfiles = require('./digest_user_profiles').build) {
  const audit = readJson(path.join(root, 'data/priority-search-profile-audit.json'), null);
  if (!audit?.profiles?.length) throw new Error('daily digest: formal profile audit missing');
  const file = path.join(root, 'data/daily-digest.json'), previous = readJson(file, null), today = jstDate(now);
  const prior = previous?.current?.date !== today ? previous?.current : previous?.baselineState;
  const baseline = prior?.date === jstDate(now - DAY) ? prior : null;
  const planOf = url => url && new URL(url, 'https://example.invalid').searchParams.get('psaPlan');
  const reportPrices = new Map();
  for (const {urlOnly: u} of audit.profiles) {
    if (!u) continue;
    const plan = planOf(u.originalUrl), prices = reportPrices.get(plan) || {};
    for (const row of u.rows || []) if (row.qualified) (prices[row.id] ||= []).push(digestPurchase(row).buy);
    reportPrices.set(plan, prices);
  }
  const personal = userProfiles(root, audit.at, baseline, reportPrices);
  const ownerByPlan = new Map(personal.map(p => [planOf(p.originalUrl), p]));
  function reportFailures(url, id, buy) {
    return ownerByPlan.get(planOf(url))?.prices?.[id]?.[buy] ?? ['マイ条件の買値を確認できない'];
  }
  const checkedRow = (u, row) => {
    if (!row.qualified) return row;
    const reasons = reportFailures(u.originalUrl, row.id, digestPurchase(row).buy);
    return reasons.length ? {...row, qualified: false, reasons} : row;
  };
  const formalIds = audit.profiles.filter(p=>!p.entryOnly).flatMap(p => p.urlOnly?.ids || []);
  writeUserRefreshTargets(root, personal, now, formalIds);
  const entryTargets = readJson(path.join(root, 'work/search-profile-targets.json'), {});
  const trackedFor = u => entryTargets.at === audit.at
    && entryTargets.profiles?.find(p => p.id === u.id && p.urlHash === u.urlHash && p.entryPending);
  for (const p of personal) {
    const tracked = audit.profiles.find(row => row.entryOnly && row.urlOnly?.id === p.id && row.urlOnly.originalUrl === p.originalUrl);
    const pending = tracked && trackedFor(tracked.urlOnly)?.entryPending;
    if (pending && p.challengeRows) p.challengeRows = p.challengeRows.filter(row => !Object.hasOwn(pending, row.id));
  }
  const challenge = buildChallengeHistory(root, personal, previous, today);
  for (const profile of personal) {
    for (const candidate of challenge.get(profile.id)?.candidates || []) {
      const loss = profile.challengePsa9Loss?.[candidate.id];
      if (loss) candidate.psa9Loss = loss;
    }
  }
  const transitionLog = Array.isArray(entryTargets.transitionLog) ? entryTargets.transitionLog : [];
  const savedDepartures = (entryTargets.pendingDepartures || []).filter(d => d?.before && d?.after);
  const entryDetails = new Map(savedDepartures.map(d => [`${d.profile}|${d.id}`, d]));
  // Newest record per card within 3 days, for conditions that keep no departure record of their own.
  const cardDepartures = new Map();
  for (const d of savedDepartures) {
    const at = Date.parse(d.firstObservedAt);
    if (!(now - at <= 3 * 86400000) || Date.parse(cardDepartures.get(d.id)?.firstObservedAt) >= at) continue;
    cardDepartures.set(d.id, d);
  }
  const audited = audit.profiles.filter(p => !p.entryOnly).map(p => p.urlOnly).filter(Boolean)
    .map(u => ({...u, rows: (u.rows || []).map(row => checkedRow(u, row))}));
  const personalWithEntries = personal.map(p => {
    const tracked = audit.profiles.find(row => row.entryOnly && row.urlOnly.id === p.id && row.urlOnly.originalUrl === p.originalUrl)?.urlOnly;
    if (!tracked) return p;
    const rows = new Map(p.rows.map(row => [row.id, row]));
    const trackedIds = new Set(tracked.ids);
    for (const row of tracked.rows.filter(r => r.qualified)) rows.set(row.id, checkedRow(tracked, {...rows.get(row.id), ...row}));
    return {...p, ...tracked, reportName:p.reportName, rows:[...rows.values()].map(row => ({...row,qualified:row.qualified && trackedIds.has(row.id)}))};
  });
  const profiles = [...audited, ...personalWithEntries].map(u => {
    const rows = Array.isArray(u.rows) ? u.rows : [], byId = new Map(rows.map(r => [r.id, r]));
    const qualified = rows.filter(r => r.qualified).sort((a, b) => (b.priority || 0) - (a.priority || 0));
    // The specified-condition URLs share the report name; say which one it is.
    const name = (u.reportName || u.id) + (/-specified$/.test(u.id) ? '（指定条件）' : '');
    const tracked = trackedFor(u);
    const history = tracked ? entryHistory(transitionLog, u.id, audit.at, entryTargets.pendingDepartures || []) : {};
    const ids = qualified.map(r => r.id), idSet = new Set(ids);
    const boundary = new Set(history.boundaryIds || []);
    const details = new Map((entryTargets.pendingDepartures || []).filter(d => d.profile === u.id).map(d => [d.id, d]));
    const boundaryCard = row => ({...card(row), ...(boundary.has(row.id) && {boundary:true})});
    const entry = tracked && {urlHash:u.urlHash, effectiveUrl:u.effectiveUrl, pendingCount:Object.keys(tracked.entryPending).length,
      boundaryIds:history.boundaryIds, boundaryUntil:history.boundaryUntil, baselineRetained:u.baselineRetained || [],
      recentDepartures:history.recentDepartures.filter(row => !idSet.has(row.id) && !Object.hasOwn(tracked.entryPending,row.id))
        .map(row => departureMoves(row, details.get(row.id)))};
    return { id: u.id, name, url: u.originalUrl || null, count: qualified.length, ids, entry,
      candidates: qualified.map(boundaryCard), byId, plan: u.plan };
  });
  // Changes are measured against the last state of the previous Japan calendar day.
  const current = { date: today, at: new Date(now).toISOString(), ids: Object.fromEntries(profiles.map(p => [p.id, p.ids])) };
  const departures = new Map((audit.pendingDepartures || []).map(d => [`${d.profile}|${d.id}`, d]));
  function savedDepartureName(profile, id, at) {
    if (!at) return null;
    return transitionLog.find(e => e?.profile === profile && e.id === id && e.e === 'out' && e.at === at && e.name)?.name;
  }
  const digest = { version: 1, generatedAt: new Date(now).toISOString(), auditAt: audit.at || null, date: today,
    rule: '正式条件とマイ条件の候補。前日比は日本時間の前日の最後の状態と比べる', llmCalls: 0, sourceRequests: 0,
    baseline: baseline ? { date: baseline.date, at: baseline.at } : null,
    profiles: profiles.map(p => {
      const before = baseline?.ids?.[p.id] || null, beforeSet = new Set(before || []), nowSet = new Set(p.ids);
      const gained = before ? p.ids.filter(id => !beforeSet.has(id)) : [], lost = before ? before.filter(id => !nowSet.has(id)) : [];
      const recentById = new Map((p.entry?.recentDepartures || []).map(row => [row.id, row]));
      return { id: p.id, name: p.name, url: p.url, count: p.count, previousCount: before ? before.length : null,
        gained: gained.map(id => p.candidates.find(row => row.id === id)),
        ...(p.entry && {entry:p.entry}),
        lost: lost.map(id => {
          const r = p.byId.get(id), d = departures.get(`${p.id}|${id}`);
          const name = r?.name || d?.before?.name || savedDepartureName(p.id, id, d?.firstObservedAt) || id;
          const reasons = [r?.reasons, d?.reasons, d?.rootCauses, d?.after?.exclusions, d?.departureAudit?.directFailures]
            .find(values => Array.isArray(values) && values.length) || [];
          const recentReasons = (recentById.get(id)?.reasons || []).filter(Boolean).map(String);
          const shortReasons = [...new Set(recentReasons.map(reason =>
            DEPARTURE_REASON_LABELS.find(([pattern]) => pattern.test(reason))?.[1] || reason))];
          // Shop and market prices are per card, so another condition's record of the same departure can explain it.
          const recent = recentById.get(id);
          const causes = recent?.causes || departureCauses(entryDetails.get(`${p.id}|${id}`) || cardDepartures.get(id));
          const narrow = recent ? recent.narrow === true : profitNarrow(reasons.map(String), causes);
          return { ...(shortReasons.length && {shortReasons}), id, name: String(name).replace(/\s*\(.*$/, '').slice(0, 60), reasons: reasons.slice(0, 3).map(String),
            ...(causes.length && {causes}), ...(narrow && {narrow: true}) };
        }),
        candidates: personal.some(u => u.id === p.id) ? p.candidates : p.candidates.slice(0, 30),
        ...(p.plan && {plan: p.plan}),
        ...(challenge.has(p.id) && {challenge: challenge.get(p.id)}) };
    }),
    current: { date: current.date, at: current.at, ids: current.ids } };
  const magiStatus = readJson(path.join(root, 'data/magi-collection-status.json'), null);
  if (magiStatus) {
    const {fresh} = require('./magi_daily_plan');
    const summary = readJson(path.join(root, 'data/magi-stock-summary.json'), {cards:{}});
    const shops = Object.assign({}, ...personal.map(profile => profile.magiShops));
    const counts = Object.values(shops);
    const expired = Object.values(summary.cards).filter(row => ![row, ...(row.alternates || [])]
      .some(offer => fresh(offer.priceObservedAt, now) && fresh(offer.inventoryObservedAt, now))).length;
    digest.magi = {firstShop: counts.filter(count => count === 1).length, secondShop: counts.filter(count => count === 2).length,
      expired, held: magiStatus.held, lastStop: magiStatus.lastStop};
  }
  const magiPsa10 = require('./magi_psa10_reference').digestNotice(root, now);
  if (magiPsa10) digest.magiPsa10 = magiPsa10;
  try {
    const sizeNotice = require('./publication_file_size').notice(root);
    if (sizeNotice) digest.repositorySizeNotice = sizeNotice;
  } catch (error) {
    console.warn('Tracked file size notice unavailable: ' + error.message);
  }
  // Keep only the previous day's last state (ids per profile) for later runs today; no growing history.
  digest.baselineState = baseline ? { date: baseline.date, at: baseline.at, ids: baseline.ids } : null;
  const marketCandidateHistory = marketTrend.candidateStates(previous, current);
  if (marketCandidateHistory.length) digest.marketCandidateHistory = marketCandidateHistory;
  // A reference-data failure should not stop the existing candidate digest.
  try {
    const market = marketTrend.build(root, now, marketCandidateHistory);
    if (market) digest.market = market;
  } catch (error) {
    console.warn('::warning::market trend not built: ' + error.message);
  }
  // Outside market outlook (owner 12-13): provisional reference beside the measured market lines.
  try {
    const outlook = require('./market_outlook_reference').build(root, now);
    if (outlook) digest.marketOutlook = outlook;
  } catch (error) {
    console.warn('::warning::market outlook reference not built: ' + error.message);
  }
  // Bottom watch (4-J AE): reference only; a failure must not stop the candidate digest.
  try {
    for (const profile of personal) {
      const ids = new Set(current.ids[profile.id]);
      for (const row of profile.watch || []) row.candidate = ids.has(row.id);
    }
    const bottomWatch = require('./bottom_watch').build(root, now, personal);
    if (bottomWatch) digest.bottomWatch = bottomWatch;
  } catch (error) {
    console.warn('::warning::bottom watch not built: ' + error.message);
  }
  // PSA10 rate by era and card kind (4-J AH): reference only. Cards in a group whose median is low get a caution mark.
  try {
    const rateRef = require('./psa10_rate_reference');
    const ref = rateRef.write(root);
    if (ref) {
      const ids = new Set();
      const walk = x => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (typeof x.id === 'string' && typeof x.name === 'string') ids.add(x.id); Object.values(x).forEach(walk); } };
      walk(digest.profiles); walk(digest.current); walk(digest.bottomWatch);
      const cards = {};
      for (const id of [...ids].sort()) { const r = rateRef.lookup(ref, id); if (r?.low) cards[id] = [r.label, r.median, r.cards]; }
      digest.psa10RateRef = { asOf: ref.asOf, lowMedian: ref.lowMedian, fields: ['label', 'median', 'cards'], cards };
    }
  } catch (error) {
    console.warn('::warning::PSA10 rate reference not built: ' + error.message);
  }
  // AIおすすめ: automatic picks from the formal candidates with a checked price outlook (display only, no AI call).
  try {
    const aiPicks = require('./build_ai_picks').build(root, digest, now,
      (p, c) => !reportFailures(p.url, c.id, c.buy).length);
    if (aiPicks) digest.aiPicks = aiPicks;
  } catch (error) {
    console.warn('::warning::AI picks not built: ' + error.message);
  }
  // Store sheet: one line per candidate card with the cap, for buying at a real shop (display only).
  markShinsokuPsa9(root, digest, now);
  try {
    const storeSheet = require('./build_store_sheet').build(root, digest, ownerByPlan, previous?.storeSheet, previous?.date);
    if (storeSheet) digest.storeSheet = storeSheet;
    // One-shop rows have no candidate buy: check the shop PSA9 ratio at the highest store line (display only).
    for (const row of storeSheet?.rows || []) {
      if (!row.singleSource) continue;
      const probe = {id: row.id, buy: Math.max(0, ...row.plans.filter(p => p.singleSource).map(p => p.limits?.stress || 0))};
      markShinsokuPsa9(root, {profiles: [{candidates: [probe]}]}, now);
      if (probe.shinsokuPsa9) row.shinsokuPsa9 = probe.shinsokuPsa9;
    }
  } catch (error) {
    console.warn('::warning::store sheet not built: ' + error.message);
  }
  digest.challengeRules = {
    share: challengeConfig.challengeShare,
    cardShare: challengeConfig.challengeCardPct,
    plans: Object.keys(challengeConfig.returnDays),
  };
  if (challenge.size) {
    const challengeBaseline = previous?.date === jstDate(now - DAY) ? previous.profiles : previous?.date === today ? previous.challengeBaseline : null;
    digest.challengeBaseline = challengeBaseline?.filter(p => p.challenge).map(p => ({id: p.id, challenge: {candidates: p.challenge.candidates.map(({id, name}) => ({id, name}))}})) || null;
  }
  try {
    const cautions = sellCautions(root, digest, now);
    if (cautions) digest.sellCautions = cautions;
  } catch (error) {
    console.warn('::warning::sell cautions not built: ' + error.message);
  }
  psa10CrossSourceCautions(root, digest);
  require('./digest_holdings').write(root, personal, digest.auditAt);
  fs.writeFileSync(file, JSON.stringify(digest));
  return digest;
}
if (require.main === module) { const d = build(); console.log(JSON.stringify(d.profiles.map(p => ({ id: p.id, count: p.count, previous: p.previousCount, gained: p.gained.length, lost: p.lost.length })))); }
function storeSheetPlanLimits(api, card) {
  // The PSA10 rate the limits were calculated with, so the store sheet shows the same rate (owner 12-13).
  const assumed = card.buyLimits?.clean?.assumptions;
  const rate = Number.isFinite(assumed?.hitRate) ? { hitRate: assumed.hitRate, hitRateSource: assumed.hitRateSource || null } : {};
  const limits = { ...api.threeLineLimits(card), ...rate };
  if (!(limits.stress > 0)) return limits;
  // Use the same scenario and efficiency model as the online offer, with a manual buy price.
  const previous = api.state.efficiencyManualPrice;
  try {
    api.state.efficiencyManualPrice = limits.stress;
    const { profit, roi } = api.cardEfficiency(card, undefined, undefined, undefined, 'manual');
    return { ...limits, stressProfit: profit, stressRoi: roi };
  } finally {
    api.state.efficiencyManualPrice = previous;
  }
}

module.exports = { build, jstDate, markShinsokuPsa9, sellCautions, digestPurchase, onlineEconomics, ownRateEconomics, storeSheetPlanLimits, minimumAtPrice, checkedSheetLimits };
