const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { resolve } = require('./psa9_price_hold');

const at = '2026-12-30T08:00:00.000Z', good = '2026-12-28T20:11:15.101Z';
const previous = { identityKey: 'k', snkPsa9Price: 16300, psa9ObservedAt: good };
const input = { price: 58149, psa10: 41900, previous, identityKey: 'k', observedAt: at };
const held = { snkPsa9Price: 16300, psa9ObservedAt: good, psa9Held: { price: 58149, at } };

assert.deepEqual(resolve(input), held, 'above PSA10: the last value and its own time are used');
// A held card carries the good value forward, so the next receipt still finds it.
const next = { ...previous, ...held };
assert.deepEqual(resolve({ ...input, previous: next, observedAt: '2026-12-31T08:00:00.000Z' }),
  { ...held, psa9Held: { price: 58149, at: '2026-12-31T08:00:00.000Z' } });
assert.deepEqual(resolve({ ...input, previous: next, observedAt: '2027-01-28T20:11:15.102Z' }), {}, 'over 30 days: today\'s behaviour');
assert.deepEqual(resolve({ ...input, previous: next, price: 17000 }), {}, 'a usable value releases the hold');
assert.deepEqual(resolve({ ...input, price: 41900 }), {}, 'equal to PSA10 is not an anomaly');
assert.deepEqual(resolve({ ...input, previous: { ...previous, snkPsa9Price: 42000 } }), {}, 'the previous value must be usable too');
assert.deepEqual(resolve({ ...input, previous: { ...previous, psa9ObservedAt: null } }), {}, 'no observation time');
assert.deepEqual(resolve({ ...input, previous: { ...previous, psa9ObservedAt: '2027-01-01T00:00:00Z' } }), {}, 'future time');
assert.deepEqual(resolve({ ...input, identityKey: 'other' }), {}, 'never another card');
assert.deepEqual(resolve({ ...input, psa10: null }), {});
assert.deepEqual(resolve({ ...input, previous: undefined }), {});
assert.deepEqual(resolve({ ...input, price: null, previous: next }), { psa9Held: held.psa9Held }, 'missing PSA9 keeps the note of the retained value');
assert.deepEqual(resolve({ ...input, price: null }), {});
// Cards that were already wrong when this started.
const bad = { identityKey: 'k', snkPsa9Price: 58149, psa9ObservedAt: at };
const seed = { price: 16300, observedAt: good, identityKey: 'k' };
assert.deepEqual(resolve({ ...input, previous: bad, seed }), held);
assert.deepEqual(resolve({ ...input, previous: bad, seed: { ...seed, identityKey: 'other' } }), {});

const file = path.join(__dirname, 'psa9-price-seed.json');
if (fs.existsSync(file)) for (const [id, row] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).cards)) {
  assert.ok(id && row.price > 0 && row.identityKey && Number.isFinite(Date.parse(row.observedAt)), `seed ${id}`);
}
// The receipt must publish both the used value and the rejected one, and the card page must say so.
const site = fs.readFileSync(path.join(__dirname, 'update_pokemon_site.js'), 'utf8');
assert.ok(site.indexOf('...psa9PriceHold.resolve(') > site.indexOf('...retainedPriceObservations(c, previous'), 'the hold must win over the plain receipt');
assert.match(site, /\.\.\.\(card\.psa9Held \? \{ psa9Held: card\.psa9Held \} : \{\}\)/);
assert.match(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), /card\.psa9Held\?\.price > 0/);
console.log('PASS PSA9 above PSA10: last usable value, 30 days, same card only, release and start-up values');
