(function attachChallengeTier(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./decision-model'), require('./exploration-metrics'));
  } else {
    root.ChallengeTier = factory(root.PurchaseDecisionModel, root.ExplorationMetrics);
  }
})(globalThis, function createChallengeTier(decision, exploration) {
  const DAY = 86400000;
  const jstDay = now => new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const addDays = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

  function validConfig(config) {
    return config?.version === 1 && Array.isArray(config.plans) && Array.isArray(config.bands) && config.bands.length > 0
      && [config.challengeShare, config.challengeCardPct, config.minMedianRoi].every(n => Number.isFinite(n) && n >= 0)
      && (config.eyeUpliftPts === undefined || Number.isFinite(config.eyeUpliftPts) && config.eyeUpliftPts >= 0 && config.eyeUpliftPts <= 30)
      && config.bands.every(band => band && [band.min, band.lowPct, band.medianPct].every(Number.isFinite)
        && (band.maxExclusive === null || Number.isFinite(band.maxExclusive)));
  }

  function ratioBand(config, psa10, raw) {
    if (!(psa10 > 0 && raw > 0)) return null;
    const ratio = psa10 / raw;
    return config.bands.find(band => ratio >= band.min && (band.maxExclusive === null || ratio < band.maxExclusive)) || null;
  }

  function bandLabel(band) {
    return band.min === 0 ? '2倍未満' : band.maxExclusive === null ? `${band.min}倍以上` : `${band.min}〜${band.maxExclusive}倍`;
  }

  function proceeds(basis, psa10, result = null) {
    if (!(psa10 > 0)) return null;
    const market = decision.expectedEconomics({
      forecastPrice: psa10, ...basis,
      assumptions: { hitRate: basis.hitRate, lowerGradePrice: basis.lowerGradePrice, psa9ConditionFactor: basis.psa9ConditionFactor },
    });
    const marketSale = result === true ? market.psa10Net : market.expectedSale;
    if (result === false) return { expectedSale: market.lowerGradeNet, travel: 0 };
    if (basis.exit === 'marketplace') return { expectedSale: marketSale, travel: 0 };
    if (!basis.buyback) return null;
    const { grossCurrent, deductionRate, travelCost } = basis.buyback;
    const { netPsa10 } = decision.buybackScenarioProceeds({
      grossCurrent, deductionRate, travelCost, currentPsa10Price: basis.psa10, psa10Price: psa10, saleExtraCost: basis.saleExtraCost,
    });
    const storeSale = Math.round(result === true ? netPsa10 : basis.hitRate * netPsa10 + (1 - basis.hitRate) * market.lowerGradeNet);
    return basis.exit === 'buyback' || storeSale <= marketSale
      ? { expectedSale: storeSale, travel: travelCost }
      : { expectedSale: marketSale, travel: 0 };
  }

  function economics(basis, psa10, result = null) {
    const sale = proceeds(basis, psa10, result);
    if (!sale) return null;
    // The current store-price efficiency uses these funded costs in the ROI denominator.
    return exploration.efficiency(sale, basis.buy, basis.fee, basis.saleExtraCost + sale.travel, basis.days, 0, 0);
  }

  function scenarios(config, basis, band) {
    const low = economics(basis, basis.psa10 * (1 + band.lowPct / 100));
    const median = economics(basis, basis.psa10 * (1 + band.medianPct / 100));
    const passes = low?.profit != null && low.profit >= 0 && median?.roi != null && median.roi >= config.minMedianRoi;
    return { low, median, passes };
  }

  // The lowest PSA10 rate (0.1% steps) at which both challenge tests pass; null when even 100% is not enough.
  // A higher rate only moves expected proceeds toward the PSA10 sale, so the tests are monotonic in the rate.
  function requiredHitRate(config, basis, band) {
    if (!scenarios(config, {...basis, hitRate: 1}, band).passes) return null;
    let low = 0, high = 1000;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (scenarios(config, {...basis, hitRate: mid / 1000}, band).passes) high = mid; else low = mid;
    }
    return high / 1000;
  }

  function qualify(config, { eligible, verdict, trades30, listings, raw, basis }) {
    if (!eligible || verdict === 'GO' || !(trades30 >= 1 || listings >= 1) || !basis || !(basis.buy > 0)) return null;
    const band = ratioBand(config, basis.psa10, raw);
    if (!band) return null;
    const { low, median, passes } = scenarios(config, basis, band);
    if (passes) return { band, low, median, basis, eye: false, required: requiredHitRate(config, basis, band) };
    // Eye-selected tier (12-01 approval): the owner screens the card by eye, so a PSA10 rate up to
    // eyeUpliftPts above the card's own rate may be assumed. The figures shown stay at the card's rate.
    const uplift = Number(config.eyeUpliftPts) || 0;
    if (!(uplift > 0)) return null;
    const required = requiredHitRate(config, basis, band);
    return required != null && required <= Math.min(1, basis.hitRate + uplift / 100) + 1e-9
      ? { band, low, median, basis, eye: true, required }
      : null;
  }

  function budget(config, capital) {
    return { total: Math.floor(capital * config.challengeShare / 100), perCard: Math.floor(capital * config.challengeCardPct / 100) };
  }

  function validBasis(basis) {
    return basis && [basis.buy, basis.psa10, basis.fee, basis.saleFeeRate, basis.saleExtraCost, basis.lowerGradePrice, basis.hitRate, basis.days]
      .every(n => Number.isFinite(n) && n >= 0)
      && basis.buy > 0 && basis.psa10 > 0 && Number.isInteger(basis.days) && basis.days > 0 && basis.days <= 3650
      && basis.hitRate > 0 && basis.hitRate <= 1 && basis.saleFeeRate <= 100
      && (basis.exit === 'marketplace' || ['buyback', 'both'].includes(basis.exit) && basis.buyback
        && basis.buyback.grossCurrent > 0 && [basis.buyback.grossCurrent, basis.buyback.deductionRate, basis.buyback.travelCost]
          .every(n => Number.isFinite(n) && n >= 0) && basis.buyback.deductionRate <= 5);
  }

  function validRecord(row, today) {
    return row && typeof row.key === 'string' && /^[a-z0-9-]{1,80}$/i.test(row.key)
      && typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 100
      && typeof row.name === 'string' && row.name.length > 0 && row.name.length <= 200
      && typeof row.plan === 'string' && /^[a-z0-9-]{1,30}$/i.test(row.plan)
      && typeof row.identity === 'string' && row.identity.length <= 300
      && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && Number.isFinite(Date.parse(row.date))
      && addDays(row.date, 0) === row.date && row.date <= today && validBasis(row.basis)
      && (row.result === null || typeof row.result === 'boolean' && today >= addDays(row.date, row.basis.days));
  }

  function mergeRecords(current, imported, today) {
    if (imported?.version !== 1 || !Array.isArray(imported.records) || imported.records.some(row => !validRecord(row, today))) {
      throw Error('記録のJSON形式が正しくありません');
    }
    const merged = new Map(current.map(row => [row.key, row]));
    for (const row of imported.records) {
      const previous = merged.get(row.key);
      if (!previous) merged.set(row.key, row);
      else if (previous.result === null && row.result !== null && today >= addDays(previous.date, previous.basis.days)) {
        merged.set(row.key, {...previous, result: row.result});
      }
    }
    return [...merged.values()];
  }

  return { jstDay, addDays, validConfig, ratioBand, bandLabel, economics, qualify, requiredHitRate, budget, mergeRecords };
});
