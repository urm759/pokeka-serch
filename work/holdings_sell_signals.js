// Sell-timing hints for cards the owner already holds: which PSA10s to sell first, and when a shop pays more than
// a flea-market sale. Display only; no price, condition or acquisition depends on it.
// Answer check 2026-12-23 (four months of saved prices): cards with two or more of these signs did 5-16 points worse
// than the market 30 days later in all four periods. Rerun: analysis/sell-timing-20261223 on the owner's PC.
const fs = require('node:fs');
const path = require('node:path');
const { load, listingSignal, shift } = require('./ceiling_watch');

const HOUR = 3600000;
const RULE = { minPrice: 10000, minTrades30: 5, risePct: 20, nearHighPct: 3, askBelowPct: 5, listingUpPct: 25,
  minListings: 5, highDays: 60, minHistoryDays: 30, quoteHours: 48, maxQuoteRatio: 1.3 };
const positive = value => Number.isFinite(value) && value > 0;
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Each sign as a rounded percentage, or null when it does not apply or cannot be judged.
function signs(rows, listing, ask, asOf, frozenPoint = () => false) {
  const live = rows.filter(row => row[0] <= asOf && positive(row[2]) && !frozenPoint(row[0], row[10]?.[0]));
  const between = (from, to) => live.filter(row => row[0] >= shift(asOf, -from) && row[0] <= shift(asOf, -to)).map(row => row[2]);
  const recent = between(2, 0);
  if (!recent.length) return null;
  const price = median(recent), out = { price, rise: null, high: null, ask: null, listing: null };
  if (live[0][0] <= shift(asOf, -RULE.minHistoryDays)) {
    const month = between(31, 29).length ? between(31, 29) : between(33, 27);
    const rise = month.length ? (price / median(month) - 1) * 100 : null;
    if (rise >= RULE.risePct) out.rise = Math.round(rise);
    const below = (1 - price / Math.max(price, ...between(RULE.highDays, 0))) * 100;
    if (below < RULE.nearHighPct) out.high = Math.round(below);
  }
  const under = positive(ask) ? (1 - ask / price) * 100 : null;
  if (under >= RULE.askBelowPct) out.ask = Math.round(under);
  if (listing?.thenExact && listing.then >= RULE.minListings) {
    const up = (listing.now / listing.then - 1) * 100;
    if (up >= RULE.listingUpPct) out.listing = Math.round(up);
  }
  return out;
}

// The best current shop quote, only when it nets more than a flea-market sale at the market price.
function shopOffer(shops, price, costs, now) {
  let best = null;
  for (const [id, quote] of Object.entries(shops || {})) {
    const age = now - Date.parse(quote.observedAt);
    if (!quote.listingActive || quote.quarantined || !positive(quote.price) || !(age >= 0 && age <= RULE.quoteHours * HOUR) ||
        quote.price > price * RULE.maxQuoteRatio) continue;
    if (!best || quote.price > best.price) best = { id, price: quote.price };
  }
  if (!best) return null;
  const net = best.price * (1 - costs.buybackDeduction / 100) - costs.saleExtraCost;
  const flea = price * (1 - costs.saleFeeRate / 100) - costs.saleExtraCost;
  return net > flea ? { ...best, more: Math.floor(net - flea) } : null;
}

function build(root, now, costs) {
  const input = load(root, now), { asOf, market } = input;
  const summary = JSON.parse(fs.readFileSync(path.join(root, 'data/shop-buyback-summary.json'), 'utf8'));
  const shops = [], cards = {};
  // A frozen source repeats old prices, so nothing can be said about the last days.
  const frozen = Boolean(market.frozenAt(now));
  for (const [id, rows] of input.cards) {
    const card = input.catalog.get(id);
    if (!card || !(card.snkPsa10Price >= RULE.minPrice) || !(Number(card.p10tv30) >= RULE.minTrades30)) continue;
    const sign = frozen ? null : signs(rows, listingSignal(id, input.listings, asOf, market), Number(card.snkPsa10Min), asOf, market.frozenPoint);
    const offer = shopOffer(summary.cards[id]?.shops, sign?.price ?? card.snkPsa10Price, costs, now);
    const values = sign ? [sign.rise, sign.high, sign.ask, sign.listing] : [null, null, null, null];
    if (!offer && values.every(value => value === null)) continue;
    let shop = -1;
    if (offer) {
      const name = summary.shops[offer.id]?.name || offer.id;
      shop = shops.indexOf(name);
      if (shop < 0) shop = shops.push(name) - 1;
    }
    cards[id] = offer ? [...values, shop, offer.price, offer.more] : values;
  }
  return { asOf, shops, cards };
}

module.exports = { RULE, signs, shopOffer, build };