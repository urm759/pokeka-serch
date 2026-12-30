(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FloorLearningModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const VERSION = 1;
  const REFERENCE_DAYS = 91;
  const AVERAGE_DAYS = 200;
  const MIN_AVERAGE_DAYS = 30;
  // Owner 2026-12-31: a card is judged from its own fair price (30-day average), not from the price of the day.
  const FAIR_DAYS = 30;
  const MIN_FAIR_DAYS = 15;
  const MIN_PAIRS = 300;
  const DEFAULT_SALE_DAYS = 7;
  const RATIO_BANDS = [0, 2, 3, 5, 10];
  const TEMPERATURE_LIMIT_PCT = 5;
  const TEMPERATURE_LABELS = { down: "下げ相場", normal: "普通", up: "上げ相場・過熱" };
  const PRIOR = { k_c: 0.12, k_f: 0.23, k_now: 0, pairs: 0, nowPairs: 0, provisional: true, nowProvisional: true };

  function ratioBand(ratio) {
    return Number.isFinite(ratio) && ratio > 0 ? RATIO_BANDS.findLastIndex(min => ratio >= min) : -1;
  }

  function classifyTemperature(medianPct) {
    if (!Number.isFinite(medianPct)) return null;
    // Ratios derived from integer yen can land a few ulps on either side of ±5%.
    const rounded = Math.round(medianPct * 1e10) / 1e10;
    return rounded <= -TEMPERATURE_LIMIT_PCT ? "down" : rounded >= TEMPERATURE_LIMIT_PCT ? "up" : "normal";
  }

  function resolve(calibration, requestedDays, ratio, temperature = calibration?.temperature?.key) {
    const horizons = calibration?.horizons || {};
    const exact = horizons[requestedDays];
    const learned = period => period?.all && !period.all.provisional && period.all.pairs >= MIN_PAIRS;
    let horizonDays = requestedDays;
    if (!learned(exact)) {
      const shorter = Object.keys(horizons).map(Number).filter(days => days < requestedDays && learned(horizons[days]));
      // Keep the approved 91-day prior as the bridge for longer plans until the 91-day sample matures.
      if (requestedDays >= REFERENCE_DAYS) shorter.push(REFERENCE_DAYS);
      horizonDays = shorter.length ? Math.max(...shorter) : requestedDays;
    }
    const period = horizons[horizonDays];
    const byTemperature = temperature && period?.temperatures?.[temperature];
    const temperatureLearning = !learned(byTemperature);
    const group = temperatureLearning ? period : byTemperature;
    const band = group?.bands?.[ratioBand(ratio)];
    const rates = band?.pairs >= MIN_PAIRS && !band.provisional ? band : group?.all || PRIOR;
    const nowGroup = byTemperature?.all?.nowPairs >= MIN_PAIRS ? byTemperature : period;
    const nowBand = nowGroup?.bands?.[ratioBand(ratio)];
    const nowRates = nowBand?.nowPairs >= MIN_PAIRS ? nowBand : nowGroup?.all || PRIOR;
    return { ...rates, k_now: nowRates.k_now, nowPairs: nowRates.nowPairs, nowProvisional: nowRates.nowProvisional,
      requestedDays, horizonDays, periodShortage: !learned(exact),
      requestedPairs: exact?.all?.pairs ?? 0, provisional: rates.provisional || !learned(exact),
      temperatureLearning };
  }

  function observationAverage(calibration, id) {
    const row = calibration?.averages?.[id];
    return row?.[0] > 0 && row[1] >= MIN_AVERAGE_DAYS
      ? { price: row[0], observations: row[1] } : null;
  }

  function fairPrice(calibration, id) {
    const price = calibration?.averages?.[id]?.[2];
    return Number.isFinite(price) && price > 0 ? price : null;
  }

  function predict(currentPrice, average, { k_c, k_f, k_now }) {
    const centralPrice = Math.min(currentPrice, average * (1 - k_c));
    const averageFloor = average * (1 - k_f);
    const currentFloor = currentPrice * (1 - k_now);
    const bearishPrice = Math.min(centralPrice, averageFloor, currentFloor);
    return { centralPrice, bearishPrice, floorBasis: bearishPrice === currentFloor && currentFloor < averageFloor
      ? "current" : bearishPrice === averageFloor ? "average" : "central" };
  }

  return { VERSION, REFERENCE_DAYS, AVERAGE_DAYS, MIN_AVERAGE_DAYS, MIN_PAIRS, DEFAULT_SALE_DAYS,
    RATIO_BANDS, TEMPERATURE_LIMIT_PCT, TEMPERATURE_LABELS, PRIOR, ratioBand, classifyTemperature, resolve,
    observationAverage, fairPrice, FAIR_DAYS, MIN_FAIR_DAYS, predict };
});
