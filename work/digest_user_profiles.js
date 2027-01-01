const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { load } = require('./audit_search_profit_consistency');
const { cardFacts } = require('./profile_candidate_evidence');
const listings = require('../psa10-listing-counts');
const evidence = require('./psa10_observation_evidence');
const { nearMiss } = require('./user_near_miss');
const challengeConfig = require('../data/challenge-tier-config.json');
const psa = require('../psa-plan-model');
const {readInputs} = require('./psa_plan_publication');
const { digestPurchase, onlineEconomics, ownRateEconomics, minimumAtPrice, checkedSheetLimits } = require('./build_daily_digest');
const holdingsModel = require('./digest_holdings');
const fairWatch = require('./fair_price_watch');
const newPackWatch = require('./new_pack_watch');

// What a copy that misses PSA10 brings in, from the same model: guide.html shows the profit at lower PSA10 rates (display only).
// The efficiency model counts the sale's shipping as money spent, so it is added back here to stay on the same basis.
function missNetAt(api, card, search) {
  return ownRateEconomics(api, card, search)?.lowerGradeNet + search.investment - search.purchasePrice - api.state.fee;
}
// The capital efficiency at the shown line, from the same evaluation that approved it. Display order only (owner 12-24).
function sheetLimits(api, card, atPrice, challengeOnly) {
  const limits = checkedSheetLimits(api, card, atPrice, challengeOnly), search = limits.stress > 0 ? atPrice(limits.stress).search : null;
  const missNet = search ? missNetAt(api, card, search) : null;
  return {...limits, ...(Number.isFinite(search?.annual) && {stressAnnual: search.annual}), ...(Number.isFinite(missNet) && {missNet: Math.round(missNet)})};
}

// The digest is public data. gapPct is reserved for overseas gaps and blocks publication
// (enforce_overseas_publication.js), so the Mintore difference is published as mintoreDiffPct.
function publicSingleShop(x) {
  return {source: x.source, price: x.price, mintore: x.mintore, mintoreDiffPct: x.gapPct};
}
const excludedSheetReasons = new Set(['プリセット条件', '見送り非表示', '価格帯・相場比']);
function storeSheetSingleSource(api, card, reasons, listingReasons, atPrice, now) {
  if (listingReasons.length || reasons.some(reason => excludedSheetReasons.has(reason) || holdingsModel.reasonKind(reason) !== 'b')) return null;
  const evidence = api.candidateMedianEvidence(card, now);
  const shops = new Map();
  for (const row of [...evidence.rows, ...(evidence.soldOutRows || [])]) {
    if (!row.origin || !row.fresh || row.kind !== '販売価格' || !Number.isFinite(row.price) || row.price <= 0) continue;
    if (!shops.has(row.origin) || Date.parse(row.observedAt) > Date.parse(shops.get(row.origin).observedAt)) shops.set(row.origin, row);
  }
  if (shops.size !== 1) return null;
  const {source, price, observedAt, soldOut} = shops.values().next().value;
  const limits = sheetLimits(api, card, atPrice, false);
  if (!(limits.stress > 0) || price > limits.stress * (1 + api.storeNearCapPct / 100)) return null;
  return {id: card.id, name: card.name, verdict: card.purchaseDecision?.verdict, limits,
    // The same PSA9 reference line as candidates, at the store line (display only: shows the red PSA9 chip).
    singleSource: {source, price, observedAt, soldOut: soldOut === true, psa9Loss: api.psa9LossReference?.(card, limits.stress)?.line || null}};
}
// Owner 12-23: a card that fails only because its online price is over the buy line can still be bought in a shop sale.
// The line itself keeps every condition; it is listed on the sheet with its own mark and never counted as a candidate.
const PRICE_ONLY = /^(利益条件|単体年換算資金効率条件|仕入れ余裕率条件|国内PSA9比率|現在買える状態A価格範囲|参考買値の価格範囲|下落に弱い)/;
function storeSheetStoreOnly(api, card, reasons, listingReasons, atPrice) {
  // No search reason at all means the median price passes and only the shop's own price is over the line (12-24:
  // such cards dropped off the sheet at 1% over the line while others stayed up to storeNearCapPct).
  if (listingReasons.length || !reasons.every(reason => PRICE_ONLY.test(reason))) return null;
  // Today's cheapest offer decides the distance; a card sold out online uses the price the search judged it at.
  const offer = card.currentStoreOffer, inStock = offer && offer.available !== false && offer.value > 0;
  const price = inStock ? offer.value : api.cardEfficiency(card).purchasePrice;
  if (!(price > 0) || !reasons.length && !atPrice(price).regularReasons.length) return null;
  const limits = sheetLimits(api, card, atPrice, false);
  if (!(limits.stress > 0) || price < limits.minimumBuy || price > limits.stress * (1 + api.storeNearCapPct / 100)) return null;
  return {id: card.id, name: card.name, verdict: card.purchaseDecision?.verdict, limits,
    storeOnly: {price, source: inStock && offer.source || null, ...(!inStock && {soldOut: true}),
      offPct: Math.max(0, Math.ceil((1 - limits.stress / price) * 100)),
      psa9Loss: api.psa9LossReference?.(card, limits.stress)?.line || null}};
}
function departureStatus(api, card, reasons, atPrice) {
  const fair = ['a', 'b'].includes(api.state.dropGuard) ? api.dropGuardFairPrice?.(card) : null;
  const offer = card.currentStoreOffer, inStock = offer && offer.available !== false && offer.value > 0;
  const price = inStock ? offer.value : api.cardEfficiency(card).purchasePrice;
  const limits = sheetLimits(api, card, atPrice, false), line = limits.stress > 0 ? limits.stress : null;
  const blocked = line || !Number.isFinite(limits.minimumBuy) ? [] : atPrice(limits.minimumBuy).regularReasons;
  return {line, minimumBuy: limits.minimumBuy, price: price > 0 ? price : null, store: inStock && offer.source || null,
    ...(!inStock && {soldOut: true}), psa10: Number.isFinite(card.psa10) ? card.psa10 : null, reasons: reasons.map(String),
    ...(!line && card.snkPsa9Price > card.psa10 && {psa9High: card.snkPsa9Price}),
    // A price of the day well above the fair price lowers the line: said when the card leaves the table.
    ...(fair && card.psa10 >= fair * 1.05 && {fairPrice: fair}),
    ...(line && {psa9Loss: api.psa9LossReference?.(card, line)?.line || null}),
    ...(line && Number.isFinite(limits.stressProfit) && {profit: Math.round(limits.stressProfit)}),
    ...(line && Number.isFinite(limits.stressAnnual) && {annual: Math.round(limits.stressAnnual * 10) / 10}),
    ...(blocked.length && {blocked: blocked.map(String)})};
}
function evaluate(root, profile, at, before, reportPrices = {}, shadow, includeHoldings = false, sheetBefore = []) {
  const url = new URL(profile.url);
  url.searchParams.set('challenge', '1');
  const challengeUrl = url.href;
  const max = Number(url.searchParams.get('listingCurrentMax'));
  if (!url.searchParams.has('listingCurrentMax') || !Number.isInteger(max) || max < 0) {
    throw Error('マイ条件のPSA10出品数上限を確認してください');
  }
  url.searchParams.delete('listingCurrentMax');
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const api = load(shadow?.prepareSource?.(source) ?? source, at, {url: url.href});
  shadow?.projectState?.(api.state);
  // The digest runs before the new UI manifest is built. Read the same saved history as that build.
  if (api.state.dropGuard === 'b') api.state.dropGuardRecoveryRecent = require('./build_drop_guard_recovery').buildRecent(root);
  const payload = JSON.parse(fs.readFileSync(path.join(root, 'data/mintore-listing-summary.json'), 'utf8'));
  const catalog = fs.readFileSync(path.join(root, 'data/pokemon-cards.json'), 'utf8');
  const catalogHash = crypto.createHash('sha256').update(catalog.replace(/\r\n/g, '\n')).digest('hex');
  if (payload.catalogHash !== catalogHash) throw Error('みんトレ出品数とカード原票の版不一致');
  const options = { catalogHash, now: Date.parse(at) };
  const remaining = new Set(before);
  const priceRefresh = !shadow;
  const selected = [], rows = [], challenge = new Map(), refreshIds = [], nearMisses = [], magiShops = {}, watch = [];
  const prices = {}, storeSheetLimits = {}, storeSheetSingleSources = [], storeSheetStoreOnlys = [];
  const fairWaits = !shadow && /^user-/.test(profile.id) && api.state.dropGuard !== 'off' ? [] : null;
  const unpriced = !shadow && /^user-/.test(profile.id) ? [] : null;
  const warningPsa9Net = {}, supplyByCard = {}, sheetStatus = {}, onSheet = new Set(sheetBefore);
  const holdings = includeHoldings && !shadow && holdingsModel.profiles.includes(profile.id)
    ? {fee: api.state.fee, costs: {saleFeeRate: api.state.saleFeeRate, saleExtraCost: api.state.saleExtraCost,
        buybackDeduction: api.state.buybackDeductionRate}, cards: {}, search: []} : null;
  for (const c of api.prepareCalculatedCards(api.state.cards)) {
    if (!shadow && c.magiStock) {
      const stores = c.priceAggregation.comparison.included.filter(row => row.kind === '販売価格');
      if (stores.some(row => row.source === 'magi状態A')) magiShops[c.id] = stores.length;
    }
    const previouslySelected = remaining.delete(c.id);
    if (unpriced && !(c.psa10 > 0)) unpriced.push(c);
    const searchReasons = Array.from(api.cardSearchExclusions(c));
    const existingRefresh = priceRefresh && refreshTarget(searchReasons);
    if (existingRefresh) refreshIds.push(c.id);
    const views = listings.providerViews(payload, c, options);
    const listingReasons = listings.reasons(views.psa10, {listingCurrentMax: max, label: 'みんトレ掲載PSA10出品数'});
    if (priceRefresh && !existingRefresh) {
      const target = nearMiss(c, api, searchReasons, listingReasons);
      if (target) nearMisses.push(target);
    }
    const atPrice = minimumAtPrice(api, c);
    const trial = !shadow && api.challengeTierCandidate(c, {config: challengeConfig, reasons: searchReasons, listingReasons,
      listingCount: views.psa10.current?.stale === false ? views.psa10.current.lower : 0});
    if (trial && !atPrice(trial.basis.buy).reasons.length) challenge.set(c, trial);
    const reasons = searchReasons.concat(listingReasons);
    let checkedReportPrice = false;
    for (const buy of reportPrices[c.id] || []) {
      const failures = reasons.length ? reasons : atPrice(buy).regularReasons;
      (prices[c.id] ||= {})[buy] = [...failures];
      if (!failures.length) checkedReportPrice = true;
    }
    if (!reasons.length) {
      const offer = c.currentStoreOffer;
      const buy = digestPurchase({metrics: {purchase: {price: offer?.value, available: offer?.available}},
        stockWatch: Boolean(api.stockWatchBadge(c)), buy: api.cardEfficiency(c).purchasePrice}).buy;
      reasons.push(...atPrice(buy).regularReasons);
    }
    if (shadow) {
      rows.push({id: c.id, name: c.name, qualified: !reasons.length, psa10: Number.isFinite(c.psa10) ? c.psa10 : null, reasons});
      continue;
    }
    if (holdings && c.language === 'ja' && c.psa10 > 0) {
      holdings.cards[c.id] = holdingsModel.cardEconomics(api, c, reasons);
      if (c.psa10 >= 10000) holdings.search.push(c.id);
    }
    if (!reasons.length || challenge.has(c) || checkedReportPrice) {
      const lines = storeSheetLimits[c.id] = sheetLimits(api, c, atPrice, reasons.length > 0 && !checkedReportPrice);
      // Without a buy line the card leaves the sheet; keep the unchecked line so the digest can say why.
      if (!(lines.stress > 0)) lines.uncheckedStress = api.threeLineLimits(c).stress ?? null;
    }
    // For a card that was on the last quick table: what this condition says now, so a departure can be explained.
    if (onSheet.has(c.id)) sheetStatus[c.id] = departureStatus(api, c, searchReasons.concat(listingReasons), atPrice);
    if (reasons.length && /^user-/.test(profile.id)) {
      const entry = storeSheetSingleSource(api, c, searchReasons, listingReasons, atPrice, options.now);
      if (entry) storeSheetSingleSources.push(entry);
      const storeOnly = !entry && !challenge.has(c) && storeSheetStoreOnly(api, c, searchReasons, listingReasons, atPrice);
      if (storeOnly) storeSheetStoreOnlys.push(storeOnly);
    }
    // Behind the scenes only: what measuring the fall from the fair price holds back (fair_price_watch.js).
    if (fairWaits && !listingReasons.length && searchReasons.every(reason => PRICE_ONLY.test(reason))) {
      const wait = fairWatch.entry(api, c, {candidate: !reasons.length, atPrice, buy: api.cardEfficiency(c).purchasePrice,
        reasons: searchReasons.filter(reason => !/^下落に弱い/.test(reason)), limitsOf: () => sheetLimits(api, c, atPrice, false)});
      if (wait) fairWaits.push(wait);
    }
    // Bottom watch (4-J AE, reference only): cards inside this URL's price window with PSA10 of 10,000 yen
    // or more, with why they are out of the candidates and today's cap. Candidates are not changed.
    if (Number(c.psa10) >= 10000 && !reasons.some(r => PRICE_WINDOW.test(r))) {
      const why = reasons, offer = c.currentStoreOffer;
      watch.push({id: c.id, name: c.name, candidate: why.length === 0, reasons: why.slice(0, 2).map(String),
        cap: Number.isFinite(c.purchaseDecision?.operationalMaxPrice) ? c.purchaseDecision.operationalMaxPrice : null,
        buy: offer && offer.available !== false && Number.isFinite(offer.value) ? offer.value : null});
    }
    // The digest chooses the display prices after the profile evaluation, including the watch's reference buy.
    if (!reasons.length || checkedReportPrice || challenge.has(c) || watch.at(-1)?.id === c.id || storeSheetSingleSources.at(-1)?.id === c.id || storeSheetStoreOnlys.at(-1)?.id === c.id) {
      const net = holdings?.cards[c.id] ? holdings.cards[c.id][1] : holdingsModel.psa9Net(api, c);
      if (Number.isFinite(net)) warningPsa9Net[c.id] = net;
    }
    const forecast = c.futurePriceForecast, evidence = forecast?.supplyEvidence;
    if (evidence) {
      const window = evidence.source === 'GemRate'
        ? api.state.gemrateSupply?.[c.id]?.['w' + evidence.days]
        : c.official?.['w' + evidence.days];
      supplyByCard[c.id] = {
        level: forecast.supplyPressure, ...evidence,
        span: Math.max(1, Number(window?.days || evidence.days)),
        monthlyIncrease: forecast.monthlyPsa10Increase,
        monthlyGrowthRate: forecast.monthlyGrowthRate,
      };
    }
    if (!reasons.length) selected.push(c);
    else if (previouslySelected) rows.push({id: c.id, name: c.name, qualified: false, reasons});
  }
  if (shadow) return {rows};
  for (const c of selected.sort(api.sorters[api.state.sort])) {
    const efficiency = api.cardEfficiency(c);
    const row = {id: c.id, name: c.name, qualified: true, metrics: cardFacts(api, c),
      buy: efficiency.purchasePrice, profit: efficiency.profit, roi: efficiency.roi, onlineEconomics: onlineEconomics(api, c, efficiency), annual: efficiency.annual, go: c.purchaseDecision?.verdict,
      ...(api.stockWatchBadge(c) && {stockWatch: true}),
      conditionMargin:api.candidateConditionMargin(c),soldOutBasis:api.candidateSoldOutBasis(c,efficiency),
      ...(efficiency.singleShop && {singleShop: publicSingleShop(efficiency.singleShop)})};
    if (profile.id === 'user-priority' || profile.id === 'user-value') row.ownRateEconomics = ownRateEconomics(api, c, efficiency);
    row.psa9Loss = api.psa9LossReference(c, digestPurchase(row).buy).line;
    rows.push(row);
  }
  for (const id of remaining) rows.push({id, qualified: false, reasons: ['現在のカード一覧に掲載なし']});
  const challengePsa9Loss = {};
  const challengeRows = [...challenge.keys()].sort(api.resultSorter()).map(c => {
    const {band, low, median, basis, eye, required} = challenge.get(c);
    challengePsa9Loss[c.id] = api.psa9LossReference(c, basis.buy).line;
    return {id: c.id, identity: evidence.identity(c), name: c.name, plan: api.state.psaPlan, buy: basis.buy,
      psa10: basis.psa10, band: band.min, lowProfit: Math.round(low.profit), medianProfit: Math.round(median.profit),
      lowRoi: low.roi, medianRoi: median.roi, eye: Boolean(eye), required, basis};
  });
  // Weekly capacity (4-J AG, reference only): the same grading fee, extra cost and return period this URL
  // calculates with, and its purchase window for days without candidates.
  const param = key => url.searchParams.has(key) && Number.isFinite(Number(url.searchParams.get(key))) ? Number(url.searchParams.get(key)) : null;
  const planId = api.state.psaPlan;
  const servicePlan = psa.planById(api.state.psaServices, planId);
  const available = !psa.problem(servicePlan) && !psa.submissionProblem(servicePlan, options.now);
  const plan = {id: planId, available, businessDays: servicePlan?.businessDays ?? null, calendarDays: servicePlan?.calendarDays ?? null,
    lockDays: api.state.lockDays, fee: api.state.fee, extraCost: api.state.saleExtraCost,
    purchaseMin: param('purchaseMin'), purchaseMax: param('purchaseMax')};
  // 新しいパックの注目 (owner 2027-01-01): cards without a PSA10 price, apart from every candidate above (new_pack_watch.js).
  let newPacks;
  if (unpriced) try {
    api.state.psa10StandIn = JSON.parse(fs.readFileSync(path.join(root, 'data/psa10-stand-in.json'), 'utf8')).cards;
    newPacks = unpriced.map(card => newPackWatch.entry(api, card, {plan, now: options.now,
      minimums: {profit: param('expProfit') || 0, annual: param('effMin') || 0}})).filter(Boolean);
  } catch (error) { console.warn('::warning::new pack watch not built: ' + error.message); }
  return {...profile, originalUrl: profile.url, rows, challengeUrl, challengeRows, challengePsa9Loss, refreshIds, nearMisses, watch, plan, storeSheetLimits, storeSheetSingleSources, storeSheetStoreOnlys, prices, warningPsa9Net, supplyByCard, sheetStatus,
    ...(fairWaits && {fairWaits}), ...(newPacks && {newPacks}), ...(Object.keys(magiShops).length && {magiShops}), ...(holdings && {holdings})};
}

// Cards inside the owner's price window that are current candidates or cannot be calculated only
// because the fresh two-shop median is missing. The price queue refreshes them first (same budget).
const PRICE_WINDOW = /状態A価格範囲|購入価格条件|価格帯|表示範囲/;
const NOT_CALCULABLE = /単体資金効率算出不可|上限算出不可/;
function refreshTarget(reasons) {
  return !reasons.some(r => PRICE_WINDOW.test(r)) && (!reasons.length || reasons.some(r => NOT_CALCULABLE.test(r)));
}

function build(root, at, baseline, reportPrices, sheetBefore = []) {
  // Release each search's card graph before loading the next plan.
  const {profiles: definitions} = readInputs(root);
  const results = require('./parallel_workers').runAll(definitions.map(profile => ({args: [__filename], cwd: root,
    input: JSON.stringify({profile, at, before: baseline?.ids?.[profile.id] || [],
      reportPrices: reportPrices?.get(new URL(profile.url).searchParams.get('psaPlan')), includeHoldings: true, sheetBefore}),
    maxBuffer: 16 * 1024 * 1024, timeout: 180000})), {cwd: root});
  return results.map((result, index) => {
    if (result.error || result.status !== 0) throw Error(`Digest profile ${definitions[index].id} failed: ${String(result.error?.message || result.stderr || result.status).slice(-1200)}`);
    return JSON.parse(result.stdout);
  });
}

if (require.main === module) {
  const {profile, at, before, reportPrices, includeHoldings, sheetBefore} = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(evaluate(process.cwd(), profile, at, before, reportPrices, undefined, includeHoldings, sheetBefore)));
}
module.exports = {build, evaluate, refreshTarget, publicSingleShop, storeSheetSingleSource, storeSheetStoreOnly, missNetAt};
