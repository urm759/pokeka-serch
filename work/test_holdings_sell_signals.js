const assert = require('node:assert/strict');
const { signs, shopOffer } = require('./holdings_sell_signals');
const { shift } = require('./ceiling_watch');

const asOf = '2026-12-20';
// Daily rows for the last 45 days; price(age in days) gives the PSA10 market price.
const rows = price => Array.from({ length: 46 }, (_, i) => [shift(asOf, i - 45), 1000, price(45 - i)]);
const flat = rows(() => 20000);

assert.deepEqual(signs(flat, null, 20000, asOf), { price: 20000, rise: null, high: 0, ask: null, listing: null });
assert.equal(signs(rows(age => age < 20 ? 25000 : 20000), null, null, asOf).rise, 25);
assert.equal(signs(rows(age => age < 20 ? 23900 : 20000), null, null, asOf).rise, null, 'under 20% is not a rise');
assert.equal(signs(rows(age => age === 10 ? 25000 : 20000), null, null, asOf).high, null, '20% under the high');
assert.equal(signs(flat, null, 19000, asOf).ask, 5);
assert.equal(signs(flat, null, 19100, asOf).ask, null);
assert.equal(signs(flat, { now: 10, then: 8, thenExact: true }, null, asOf).listing, 25);
assert.equal(signs(flat, { now: 10, then: 4, thenExact: true }, null, asOf).listing, null, 'too few listings to compare');
assert.equal(signs(flat, { now: 10, then: 8, thenExact: false }, null, asOf).listing, null, 'a censored count proves nothing');
// One odd day must not make a sign, and a short history cannot tell a rise or a high.
assert.equal(signs(rows(age => age === 0 ? 30000 : 20000), null, null, asOf).rise, null);
const short = signs(flat.slice(-10), null, null, asOf);
assert.deepEqual([short.rise, short.high], [null, null]);
assert.equal(signs(flat.slice(0, -5), null, null, asOf), null, 'no price in the last three days');
assert.equal(signs(flat, null, null, asOf, date => date >= shift(asOf, -2)), null, 'frozen days are not observations');

const now = Date.parse('2026-12-20T12:00:00Z'), costs = { saleFeeRate: 10, saleExtraCost: 450, buybackDeduction: 5 };
const quote = (price, extra) => ({ price, listingActive: true, quarantined: false, observedAt: '2026-12-20T00:00:00Z', ...extra });
assert.deepEqual(shopOffer({ a: quote(19500), b: quote(20000) }, 20000, costs, now), { id: 'b', price: 20000, more: 1000 });
assert.equal(shopOffer({ a: quote(18900) }, 20000, costs, now), null, 'a flea-market sale nets more');
for (const extra of [{ listingActive: false }, { quarantined: true }, { observedAt: '2026-12-17T00:00:00Z' }, { observedAt: null }, { price: 27000 }]) {
  assert.equal(shopOffer({ a: quote(20000, extra) }, 20000, costs, now), null, JSON.stringify(extra));
}
assert.equal(shopOffer(undefined, 20000, costs, now), null);
console.log('PASS 売り時の印と、手取りの多い買取');