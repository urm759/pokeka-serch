// One pass over all cards works out what depends only on the settings once. These checks keep that from ever
// handing out an answer that belongs to other settings or to a card that was still being put together.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, start);
  return app.slice(from, to);
};
const fnText = name => cut(`function ${name}(`, '\n}\n') + '\n}\n';

const state = {fee: 9000, lockDays: 70, calculationBuyMode: 'median', saleFeeRate: 0.1, selectedBuybackStores: ['a']};
const api = new Function('state', 'efficiencyDataKey',
  `${cut('let settingsPass = null;', 'function searchMemoFor(')}${fnText('efficiencyDataText')}
  return {withSettingsPass, oncePerPass, settingsId, efficiencyDataText};`)(state, card => [card.psa10, card.limit]);

// Outside a pass every call is worked out again, so a changed setting is always seen.
let made = 0;
const read = () => api.oncePerPass('x', () => { made++; return state.saleFeeRate; });
assert.equal(read(), 0.1);
state.saleFeeRate = 0.12;
assert.equal(read(), 0.12);
assert.equal(made, 2);

// Inside a pass it is worked out once; the next pass starts over.
made = 0;
api.withSettingsPass(() => { read(); read(); read(); });
assert.equal(made, 1);
state.saleFeeRate = 0.1;
assert.equal(api.withSettingsPass(read), 0.1);

// A trial that puts in another fee, period or buying mode during a pass gets its own answer, and so does what follows.
for (const [field, trial] of [['fee', 12000], ['lockDays', 112], ['calculationBuyMode', 'store']]) {
  api.withSettingsPass(() => {
    const own = () => api.oncePerPass('trial', () => state[field]);
    const id = () => api.settingsId('trial-id', () => [state[field]]);
    const usual = state[field], usualId = id();
    assert.equal(own(), usual);
    state[field] = trial;
    try { assert.equal(own(), trial, field); assert.notEqual(id(), usualId, field); } finally { state[field] = usual; }
    assert.equal(own(), usual); assert.equal(id(), usualId);
  });
}

// The pass ends even when the work fails, and an inner pass gives the outer one back.
assert.throws(() => api.withSettingsPass(() => { throw new Error('stop'); }), /stop/);
made = 0; read(); read(); assert.equal(made, 2);
made = 0;
api.withSettingsPass(() => { read(); api.withSettingsPass(read); read(); });
assert.equal(made, 2);

// The short number stands for exactly one list of settings: equal lists share it, any difference changes it.
const id = () => api.settingsId('list', () => [state.saleFeeRate, state.selectedBuybackStores]);
const first = id();
assert.equal(id(), first);
state.selectedBuybackStores.push('b');
const second = id();
assert.notEqual(second, first);
state.selectedBuybackStores.pop();
assert.equal(id(), first);
assert.notEqual(api.settingsId('other', () => [state.saleFeeRate, state.selectedBuybackStores]), first);

// While the cards are still being calculated their part of the key is read each time.
const card = {psa10: 30000, limit: null};
api.withSettingsPass(() => {
  const early = api.efficiencyDataText(card);
  card.limit = 12000;
  assert.notEqual(api.efficiencyDataText(card), early);
});
api.withSettingsPass(() => assert.equal(api.efficiencyDataText(card), '[30000,12000]'), {finishedCards: true});
assert.match(fnText('calculatedCardsForSearch'), /withSettingsPass\(\(\) => prepareCalculatedCards\(cards\)\)/, 'cards are not finished during the calculation');
assert.match(fnText('computeSearchAudit'), /withSettingsPass\([^\n]*\{finishedCards:true\}\)/);

// Every setting that was part of the cache keys is still part of them.
const view = fnText('currentMarketView'), efficiency = fnText('cardEfficiency');
for (const part of ['state.currentMarketManualPrice', 'state.marketplaceFallback', 'computationFields.map(name=>state[name])', 'state.sourceUpdates',
  'state.updateStatus?.sources?.toreca', '${reference}', 'efficiencyDataText(card)']) assert(view.split('const cache =')[0].includes(part), `market view key: ${part}`);
const efficiencyKeys = efficiency.split('const variantKey=')[0];
for (const part of ['state.marketplaceFallback', 'state.singleShopBuy', 'candidateStockPolicy()', 'state.calculationBuyMode', 'state.guideMode', 'state.profitSearchBasis',
  'state.currentMarketManualPrice', 'state.efficiencyScenario', 'efficiencyFields.map(', 'state.fee', 'state.saleExtraCost', 'state.storeTravelCost', 'state.lockDays',
  'state.exitPolicy', 'state.saleFeeRate', 'state.buybackDeductionRate', 'state.buybackStoreMode', 'state.selectedBuybackStores', 'state.sourceUpdates',
  'state.minExpectedProfit', 'state.minExpectedRoi', 'state.psaPlan', '${passKey}', 'efficiencyDataText(card)']) assert(efficiencyKeys.includes(part), `efficiency key: ${part}`);

// The listing filter copies the settings only once a pass and still follows a change between passes.
const listing = {listingCurrentMax: 50}, seen = [];
const exclusions = new Function('state', 'verifiedListingFields', 'oncePerPass', 'verifiedListingViews', 'globalThis', 'Psa10ListingCounts',
  `${fnText('verifiedListingSettings')} return verifiedListingSettings;`)(listing, ['listingCurrentMax'], (n, make) => make());
seen.push(exclusions().psa10.listingCurrentMax);
listing.listingCurrentMax = 20; seen.push(exclusions().psa10.listingCurrentMax);
listing.listingCurrentMax = null; seen.push(exclusions());
assert.deepEqual(seen, [50, 20, null]);

// Shop addresses and days are remembered by their text, with the same answers as before.
const {shopHost} = require('../decision-model.js');
assert.equal(shopHost('https://www.example.com/a?b=1'), 'example.com');
assert.equal(shopHost('https://www.example.com/a?b=1'), 'example.com');
assert.equal(shopHost('https://shop.example.com/'), 'shop.example.com');
for (const bad of ['', null, undefined, 'not an address']) assert.equal(shopHost(bad), null);

console.log('settings pass: ok');
