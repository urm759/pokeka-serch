// The buy lines shown to the owner (digest sheet and card search): the site's original line, lowered to the highest
// price that still meets the plan conditions. One file so the two screens cannot show different numbers.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./decision-model'));
  else root.SheetLimitsModel = factory(root.PurchaseDecisionModel);
})(typeof window !== 'undefined' ? window : this, function (decisionModel) {
'use strict';
// One evaluator per card and owner plan. The current-market search and the adopted
// central purchase decision use different exits, funded costs and holding periods.
// skipUnset: the card search may run without some minimums; an unset one is no condition there. The digest always sets all.
function minimumAtPrice(api, card, {skipUnset = false} = {}) {
  const s = api.state, scenarios = card.decisionScenarios;
  const sale = scenarios?.[scenarios.adopted]?.economics?.expectedSale;
  const cache = new Map();
  return buy => {
    if (cache.has(buy)) return cache.get(buy);
    const reasons = [];
    const check = (value, min, label) => {
      if (skipUnset && min == null) return;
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

// Profit, ROI, annual efficiency and the tolerable market drop all decrease as the purchase price rises.
// Stay inside the plan window and the site's original line, to the nearest yen.
function checkedSheetLimits(api, card, atPrice, challengeOnly) {
  const original = api.threeLineLimits(card);
  const s = api.state;
  const ratioFloor = s.psa9RatioMin > 0 ? api.purchasePsa9Ratio(card).psa9Price * s.psa9RatioMin / 100 : 0;
  const headroomFloor = !challengeOnly && s.purchaseHeadroomMax != null
    ? api.purchaseExploration(card).cap / (1 + s.purchaseHeadroomMax / 100) : 0;
  const first = Math.ceil(Math.max(1, s.actualPurchaseMin || 0, ratioFloor, headroomFloor));
  // Owner 12-23: buying at a shown line must also keep the plan's 下落ガード (the search's 下落に弱い). Only the lines
  // check it here: a candidate is already judged by the search at its own buy price, so candidates do not change.
  const guarded = new Map();
  const keepsDropGuard = buy => {
    if (!guarded.has(buy)) guarded.set(buy, !api.dropGuardHolds || api.dropGuardHolds(card, buy));
    return guarded.get(buy);
  };
  const passes = buy => !(challengeOnly ? atPrice(buy).reasons : atPrice(buy).regularReasons).length && keepsDropGuard(buy);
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
  const apart = card.official?.recentGrades?.apart;
  return {store, online, stress, minimumBuy:first, cap: ceiling(card.purchaseDecision?.operationalMaxPrice),
    stressProfit: search?.profit, stressRoi: search?.roi, hitRate: assumed?.hitRate, hitRateSource: assumed?.hitRateSource,
    ...(Number.isFinite(apart) && {hitRateAll: apart / 100})};
}
return {minimumAtPrice, checkedSheetLimits};
});
