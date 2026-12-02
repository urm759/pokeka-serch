const { inRange } = require('../exploration-metrics');

const QUOTE_PENDING = /^(?:(?:価格|在庫)確認(?:期限超過|日時不明)|在庫なし|在庫未確認)$/;
const STALE_MEDIAN = new Set([
  '中央値の採用価格に古値・日時不明あり',
  '新鮮な採用根拠が1元以下・過去の複数元を単一店舗で代用しない'
]);
const FRESHNESS = new Set([
  '購入価格条件・期限超過・再確認待ち',
  '購入価格比較・期限超過',
  '購入価格比較・期限超過または日時不明',
  'PSA10相場の期限切れ・確認日時不足',
  'PSA10相場が古い・確認日時不明',
  'PSA9価格が古い・日時不正',
  '現在みんトレ掲載PSA10出品数・期限切れ',
  ...['全体平均', '7日', '30日', '75日'].map(label => label + '買取倍率・日次再集計待ち'),
  ...STALE_MEDIAN
]);
const MISSING = /(?:未取得|データ不足|件数なし|出口なし|PSA10率なし|観測日数不足|上限算出不可|中央値根拠不足|中央値未取得|採用価格・出典・状態の根拠不足)/;
const BUYBACK_FILTER = /^(?:(?:全体平均|7日|30日|75日)買取倍率|フリマ代替の手取り倍率)・/;
const EFFICIENCY = '単体資金効率算出不可・';

function savedShopQuote(card) {
  if (card.currentStoreOffer) return card.currentStoreOffer;
  // Keep known prices for the range check when only timestamps or inventory prevent adoption.
  return (card.storePriceAudit || []).filter(row => row.url && !row.sourceBlocked
    && row.valid !== false && row.conditionAccepted !== false
    && Number.isFinite(row.value) && row.value > 0 && Array.isArray(row.purchaseReasons)
    && row.purchaseReasons.every(reason => QUOTE_PENDING.test(reason)))
    .reduce((best, row) => !best || row.value < best.value ? row : best, null);
}

function remainingReasons(reasons) {
  const checks = reasons.flatMap(reason => BUYBACK_FILTER.test(reason)
    ? reason.split(/／(?=(?:全体平均|7日|30日|75日)買取倍率・|フリマ代替の手取り倍率・)/)
    : [reason]);
  const remaining = [];
  let freshness = false;
  for (const reason of new Set(checks)) {
    if (FRESHNESS.has(reason)) {
      freshness = true;
    } else if (reason.startsWith(EFFICIENCY)) {
      const details = reason.slice(EFFICIENCY.length).split('／');
      const staleMedian = details.some(detail => STALE_MEDIAN.has(detail));
      const pending = details.filter(detail => !FRESHNESS.has(detail)
        && !(staleMedian && detail === '新鮮な独立2店舗の中央値根拠不足'));
      if (pending.length < details.length) freshness = true;
      if (pending.length) remaining.push(EFFICIENCY + pending.join('／'));
    } else remaining.push(reason);
  }
  return { remaining, freshness };
}

function dataMissing(reason, card, api) {
  if (reason === 'PSA公式') return !Number.isFinite(card.official?.rate);
  if (reason === '国内PSA9比率') {
    const { purchasePrice, purchaseKind } = api.searchProfitView(card);
    return purchasePrice == null || !Number.isFinite(api.purchasePsa9Ratio(card, purchasePrice, purchaseKind).ratio);
  }
  if (reason === '利益条件') {
    const { state } = api;
    const { economics, psa10Roi } = api.searchProfitView(card);
    const stress = card.buyLimits?.clean?.supplyStressAtFinal;
    return ![[psa10Roi, state.minRoi], [economics?.expectedProfit, state.minExpectedProfitFilter],
      [economics?.expectedRoi, state.minExpectedRoiFilter], [stress?.expectedProfit, state.minStressExpectedProfitFilter],
      [stress?.expectedRoi, state.minStressExpectedRoiFilter]]
      .some(([value, min]) => min != null && Number.isFinite(value) && value < min);
  }
  const details = reason.startsWith(EFFICIENCY) ? reason.slice(EFFICIENCY.length).split('／') : [reason];
  return details.every(detail => MISSING.test(detail));
}

function nearMiss(card, api, reasons, listingReasons) {
  const state = api.state;
  if (!([card.psa10, card.price].every(price => Number.isFinite(price) && price > 0) && !card.identityReviewRequired
    && inRange(card.psa10, state.minPsa10, state.maxPsa10)
    && inRange(card.price, state.minPrice, state.maxPrice))) return null;
  const price = savedShopQuote(card)?.value;
  if (!(Number.isFinite(price) && price > 0 && inRange(price, state.actualPurchaseMin, state.actualPurchaseMax))) return null;
  const { remaining, freshness } = remainingReasons([...reasons, ...listingReasons]);
  if (remaining.length < 1 || remaining.length > 2 || remaining.every(reason => dataMissing(reason, card, api))) return null;
  return { id: card.id, psa10: card.psa10, reasons: remaining, freshness };
}

module.exports = { nearMiss };
