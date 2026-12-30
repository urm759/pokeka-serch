// Owner-approved 2026-12-30: a PSA9 aggregate above the PSA10 price of the same card is not usable
// (16,300 -> 58,149 yen overnight pushed a sound card out of every list). Use the card's own last
// value that was not above PSA10, for at most the 30 days PSA9 evidence is valid anyway.
// The rejected value stays in psa9Held; the observation time stays that of the value really used.
const VALID_MS = 30 * 86400000;
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

function usable(row, psa10, now) {
  const at = Date.parse(row?.observedAt);
  return positive(row?.price) && row.price <= psa10 && Number.isFinite(at) && at <= now && now - at <= VALID_MS;
}

function resolve({ price, psa10, previous = {}, identityKey, observedAt, seed = null }) {
  // No PSA9 in this response: the previous value is retained elsewhere, so its note stays with it.
  if (!positive(price)) return previous.psa9Held ? { psa9Held: previous.psa9Held } : {};
  const now = Date.parse(observedAt);
  if (!positive(psa10) || price <= psa10 || !Number.isFinite(now) || !identityKey) return {};
  const rows = [
    previous.identityKey === identityKey && { price: previous.snkPsa9Price, observedAt: previous.psa9ObservedAt },
    seed?.identityKey === identityKey && seed,
  ];
  const good = rows.find(row => row && usable(row, psa10, now));
  return good ? { snkPsa9Price: good.price, psa9ObservedAt: good.observedAt, psa9Held: { price, at: observedAt } } : {};
}

module.exports = { resolve, VALID_MS };
