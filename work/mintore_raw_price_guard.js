const { calendarDay, identity } = require('./psa10_observation_evidence');
const { SOURCE } = require('./price_gap_observations');
const rawReference = require('./raw_condition_reference');

const DAY = 86400000;
const INCIDENT_DAY = '2026-12-04';
const positive = value => Number.isFinite(value) && value > 0;

function dropReason(prior, price) {
  if (!positive(prior) || !positive(price)) return null;
  if (price * 10 <= prior) return '90%以上の下落';
  if (price * 5 <= prior * 4 && price <= 225 && price % 15 === 0) {
    return '20%以上の下落・225円以下の15円刻み';
  }
  return null;
}

function nearPrice(reference, price) {
  return Math.abs(price - reference) <= reference / 10;
}

function indexSales(input) {
  const byCard = new Map();
  if (input?.permission !== 'confirmed' || typeof input.permissionEvidence !== 'string' || !input.permissionEvidence.trim()
      || input.marketScope !== 'domestic' || !Array.isArray(input.individual)) return byCard;
  for (const sale of input.individual) {
    if (!sale?.cardId) continue;
    if (!byCard.has(sale.cardId)) byCard.set(sale.cardId, []);
    byCard.get(sale.cardId).push(sale);
  }
  return byCard;
}

function matchingSale(card, sales, price, observedAt, baselineAt) {
  if (!sales?.length) return null;
  const start = new Date(Math.max(Date.parse(observedAt) - 7 * DAY, Date.parse(baselineAt) || 0)).toISOString();
  const verified = sales.filter(sale => rawReference.sameIssue(card, sale.title))
    .map(sale => ({ ...sale, identityVerified: true }));
  return rawReference.sales(verified, { start, end: observedAt }).rows
    .find(sale => sale.condition === 'mint' && nearPrice(price, sale.price));
}

// The deployed 12/04 catalog can already contain the rejected observation.
// Use the prior day's raw receipt for this one migration, bound to the same card.
function incidentBaseline(previous, history) {
  if (calendarDay(previous.priceObservedAt) !== INCIDENT_DAY) return null;
  const rows = history?.[previous.id];
  const rejected = rows?.find(row => row[0] === INCIDENT_DAY);
  const prior = rows?.find(row => row[0] === '2026-12-03');
  const proof = prior?.[11];
  if (rejected?.[1] !== previous.price || !dropReason(prior?.[1], previous.price)
      || proof?.[1] !== identity(previous) || proof?.[2] !== SOURCE
      || calendarDay(proof[0]) !== prior[0] || (proof[3] != null && proof[3] !== prior[1])) return null;
  return { price: prior[1], observedAt: proof[0],
    legacyRejected: { price: previous.price, day: INCIDENT_DAY } };
}

function inspect(card, previous, price, { observedAt, payloadHash, sales, history, previousBatchAt }) {
  if (!card.identityKey || previous.identityKey !== card.identityKey || card.identityReviewRequired
      || previous.identityReviewRequired || String(previous.sourceId || previous.id) !== String(card.sourceId)) return null;

  const saved = previous.rawPriceGuard;
  const pending = saved?.status === 'pending' ? saved : null;
  const baseline = pending?.baseline || (!saved && incidentBaseline(previous, history)) || {
    price: previous.price,
    observedAt: Object.hasOwn(previous, 'priceObservedAt') ? previous.priceObservedAt : previousBatchAt || null,
  };
  // With no raw price in this payload, a pending observation still needs review.
  if (!positive(price)) {
    if (!baseline.legacyRejected || saved) return saved || null;
    return pendingDecision(baseline, dropReason(baseline.price, previous.price), previous.price, previous.priceObservedAt, null);
  }
  const sameLevel = pending && nearPrice(pending.firstPrice, price);
  const reason = dropReason(baseline.price, price)
    || (sameLevel && price * 5 <= baseline.price * 4 ? pending.reason : null);
  if (!reason) return pending || baseline.legacyRejected ? { status: 'cleared', baseline, observedAt } : null;

  const sale = matchingSale(card, sales, price, observedAt, baseline.observedAt);
  if (sale) return { status: 'accepted', baseline, observedAt, reason: '同一仕様・美品の個別成約',
    sale: { price: sale.price, soldAt: sale.soldAt, transactionId: sale.transactionId, marketplace: sale.marketplace } };

  if (pending && (Date.parse(observedAt) <= Date.parse(pending.lastSeenAt)
      || pending.payloadHashes.includes(payloadHash))) return pending;
  const confirmedLevel = sameLevel && pending.payloadHashes.length > 0;
  if (confirmedLevel && calendarDay(observedAt) > calendarDay(pending.firstSeenAt)) {
    return { status: 'accepted', baseline, observedAt, reason: '別日の原票で同じ水準を再確認' };
  }
  return pendingDecision(baseline, reason, price, observedAt, payloadHash, confirmedLevel ? pending : null);
}

function pendingDecision(baseline, reason, price, observedAt, payloadHash, prior) {
  return {
    status: 'pending', baseline, reason, observedPrice: price,
    firstPrice: prior?.firstPrice ?? price,
    firstSeenAt: prior?.firstSeenAt ?? observedAt,
    lastSeenAt: observedAt,
    payloadHashes: payloadHash ? [...(prior?.payloadHashes || []), payloadHash] : [],
  };
}

function health(cards, lastPayloadAt) {
  const pending = cards.filter(card => card.rawPriceGuard?.status === 'pending').map(card => {
    const guard = card.rawPriceGuard;
    return { id: card.id, name: card.name, reason: guard.reason, previousPrice: guard.baseline.price,
      previousObservedAt: guard.baseline.observedAt, observedPrice: guard.observedPrice,
      firstSeenAt: guard.firstSeenAt, lastSeenAt: guard.lastSeenAt };
  });
  return { lastPayloadAt: lastPayloadAt || null, pendingCount: pending.length, pending };
}

module.exports = { INCIDENT_DAY, indexSales, inspect, health };
