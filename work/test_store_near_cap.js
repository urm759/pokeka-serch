'use strict';
// Site switch "店頭向け：運用上限+20%以内": off by default, URL param only when on, compares the shop price
// (or the reference median when out of stock) with the operational cap. Display filter only.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

assert.match(html, /id="storeNearCapInput" type="checkbox"/, 'the switch is on the page');
assert.doesNotMatch(html, /id="storeNearCapInput"[^>]*checked/, 'off by default');
assert.match(app, /storeNearCap: false,/);
assert.match(app, /if \(state\.storeNearCap\) url\.searchParams\.set\("nearCap", "1"\); else url\.searchParams\.delete\("nearCap"\);/,
  'the URL gets nearCap only when on, so existing condition URLs and fingerprints stay the same');
assert.match(app, /storeNearCapInput:'nearCap'/);
assert.doesNotMatch(app, /saved\.storeNearCap/, 'not restored from saved settings: a bookmark without nearCap=1 opens with the switch off');

// Run the comparison itself with stub price helpers.
const start = app.indexOf('function candidateStockPolicy'), end = app.indexOf('function storeNearCapBadge');
assert(start > 0 && end > start);
const stub = {
  offerPrice: offer => offer?.ok ? offer.value : null,
  referenceMedian: card => card.median || { independent: 0, value: null },
};
const ctx = vm.createContext({ explorationMetrics: stub, state:{} });
vm.runInContext(app.slice(start, end) + ';this.view=storeNearCapView;this.pct=STORE_NEAR_CAP_PCT;', ctx);
const card = (cap, offer, median) => ({ buyLimits: { clean: { finalMaxPrice: cap } }, currentStoreOffer: offer, median });
assert.equal(ctx.pct, 20);
assert.equal(ctx.view(card(10000, { ok: true, value: 12000 })).near, true, '20% over the cap is kept');
const over = ctx.view(card(10000, { ok: true, value: 12100 }));
assert.equal(over.near, false); assert.match(over.reason, /運用上限\+20%超/);
const ref = ctx.view(card(10000, null, { independent: 2, value: 11000 }));
assert.equal(ref.reference, true, 'out of stock: the reference median is used and marked');
assert.equal(ref.near, true);
assert.equal(ctx.view(card(10000, null, { independent: 1, value: 9000 })).reason, '店頭向け・比べる値段なし', 'one source is not enough');
assert.equal(ctx.view(card(0, { ok: true, value: 5000 })).reason, '店頭向け・運用上限なし');
assert.equal(ctx.view(card(10000, { ok: true, value: 8000 })).needOff, 0, 'already under the cap');
console.log('PASS store near-cap switch: off by default, URL only when on, shop or reference price vs operational cap +20%');
