const positivePrice = value => Number.isFinite(value) && value > 0;
const DAY = 24 * 60 * 60 * 1000;

function mintoreFrozen(freshness) {
  if (freshness?.version !== 1 || freshness.source !== 'toreca-souba' || !freshness.payloadHash) return false;
  return Date.parse(freshness.lastCheckedAt) - Date.parse(freshness.firstSeenAt) >= DAY;
}

function blend(mintorePrice, psaIndexPrice, frozen = false) {
  if (!positivePrice(mintorePrice) || !positivePrice(psaIndexPrice)) {
    return {price: mintorePrice, mismatch: false};
  }
  // Compare in yen, including the two exact 10% boundaries.
  const mismatch = 10 * Math.abs(psaIndexPrice - mintorePrice) > mintorePrice;
  if (mismatch) return {price: Math.min(mintorePrice, psaIndexPrice), mismatch};
  const indexWeight = frozen ? 0.75 : 0.5;
  return {price: indexWeight * psaIndexPrice + (1 - indexWeight) * mintorePrice, mismatch};
}

module.exports = {blend, mintoreFrozen, positivePrice};
