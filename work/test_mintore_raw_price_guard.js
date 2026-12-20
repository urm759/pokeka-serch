const assert = require('node:assert/strict');
const guard = require('./mintore_raw_price_guard');
const { identity } = require('./psa10_observation_evidence');
const { SOURCE, rawProof } = require('./price_gap_observations');
const { appendCurrent } = require('./build_market_analysis');
const { campPriceQuarantine, recheckCampCatalog } = require('./update_yuyutei_torecacamp');

const card = {
  id: 'card', sourceId: 'card', identityKey: 'fixture', language: 'ja',
  name: 'ピカチュウ:プロモ [S-P 208]', price: 10000,
  priceObservedAt: '2026-12-03T09:00:00Z', snkPsa10Price: 24000,
};
const at = '2026-12-04T09:00:00Z';
const nextDay = '2026-12-05T01:00:00Z';
const check = (previous, price, observedAt = at, payloadHash = 'a', sales = [], history) =>
  guard.inspect(card, previous, price, { observedAt, payloadHash, sales, history });

assert.equal(check(card, 7000), null, 'ordinary decrease follows the existing path');
assert.equal(check(card, 12000), null);
assert.equal(check(card, null), null);
assert.equal(check({ ...card, identityKey: 'another issue' }, 15), null);
assert.equal(check({ ...card, sourceId: 'another listing' }, 15), null);
assert.equal(check({ ...card, price: 200 }, 160), null);
assert.equal(check({ ...card, price: 200 }, 150).status, 'pending');

const pending = check(card, 1000);
assert.equal(pending.status, 'pending');
assert.deepEqual(pending.baseline, { price: 10000, observedAt: card.priceObservedAt });
const held = { ...card, rawPriceGuard: pending };
assert.equal(check(held, null, nextDay, 'b'), pending);
assert.equal(check(held, 1000, nextDay, 'a'), pending, 'same payload cannot confirm');
const sameDay = check(held, 950, '2026-12-04T10:00:00Z', 'b');
assert.equal(sameDay.status, 'pending');
assert.equal(check(held, 1001, '2026-12-04T10:00:00Z', 'b').status, 'pending', 'small drift past the threshold is still the same hold');
assert.equal(check({ ...held, rawPriceGuard: sameDay }, 950, nextDay, 'b'), sameDay);
const third = check({ ...held, rawPriceGuard: sameDay }, 920, '2026-12-04T11:00:00Z', 'c');
assert.equal(check({ ...held, rawPriceGuard: third }, 950, nextDay, 'b'), third);
assert.equal(check(held, 950, nextDay, 'b').status, 'accepted');
assert.equal(check(held, 500, nextDay, 'b').firstSeenAt, nextDay, 'different price level restarts confirmation');
assert.equal(check(held, 9500, nextDay, 'b').status, 'cleared');

const sale = {
  cardId: card.id, kind: 'completed-sale', marketScope: 'domestic', marketplace: 'fixture',
  transactionId: 'sale', price: 1000, currency: 'JPY', grade: 'raw', unitCount: 1,
  language: 'ja', condition: 'mint', title: 'ピカチュウ PROMO 208/S-P',
  soldAt: '2026-12-04T07:00:00Z', evidenceUrl: 'https://example.test/sale',
};
const input = { permission: 'confirmed', permissionEvidence: 'fixture', marketScope: 'domestic', individual: [sale] };
assert.deepEqual(guard.indexSales({ ...input, permission: 'pending' }).get(card.id), undefined);
assert.equal(check(card, 1000, at, 'a', guard.indexSales(input).get(card.id)).sale.transactionId, 'sale');
for (const change of [
  { kind: 'listing' }, { title: sale.title.replace('208', '209') }, { title: '【未開封】 ' + sale.title },
  { unitCount: 2 }, { grade: 'PSA10' }, { currency: 'USD' }, { soldAt: nextDay }, { price: 5000 },
]) assert.equal(check(card, 1000, at, 'a', [{ ...sale, ...change }]).status, 'pending');

const history = { cards: { card: [
  ['2026-12-03', card.price, 24000, null, null, null, null, null, card.price, 24000, null, [card.priceObservedAt, identity(card), SOURCE]],
  ['2026-12-04', 15, 24000, null, null, null, null, null, 15, 24000, [at, identity(card)], [at, identity(card), SOURCE]],
] } };
const legacy = check({ ...card, price: 15, priceObservedAt: at }, 15, at, 'a', [], history.cards);
assert.equal(legacy.baseline.price, 10000);
assert.equal(legacy.baseline.legacyRejected.price, 15);
assert.equal(check({ ...card, price: 15, priceObservedAt: at }, 10000, at, 'a', [], history.cards).status, 'cleared');
const missingLegacy = check({ ...card, price: 15, priceObservedAt: at }, null, nextDay, 'b', [], history.cards);
assert.equal(missingLegacy.baseline.price, 10000);
assert.equal(check({ ...card, rawPriceGuard: missingLegacy }, 15, nextDay, 'b').status, 'pending');
const evidence = { receipt: { version: 1, observedAt: at, payloadHash: 'a',
  cards: { card: [identity(card), 24000] }, rawCards: { card: [identity(card), card.price] } } };
assert.equal(rawProof(held, '2026-12-04', evidence, Date.parse(at)), null);
appendCurrent(history, [{ ...card, rawPriceGuard: legacy }], '2026-12-04', evidence);
const today = history.cards.card.at(-1);
assert.deepEqual([today[1], today[2], today[8], today[9], today[11]], [null, 24000, null, 24000, undefined]);

const camp = {
  cardId: card.id, price: 15000, priceUnit: 'JPY', available: false,
  detailUrl: 'https://torecacamp-pokemon.com/products/card', observedAt: card.priceObservedAt,
  priceQuarantined: true, marketPriceRatio: 1000, quarantineReason: 'みんトレ状態A相場の1000.0倍。桁違い',
};
const savedRow = { ...camp, torecacampPrice: camp.price, identityVerified: true };
const catalog = [{ ...camp }];
const summary = { cards: { card: { ...savedRow } } };
assert.equal(campPriceQuarantine({ price: 1000 }, camp.price).quarantined, true);
assert.deepEqual(campPriceQuarantine({ ...held, price: 15 }, camp.price),
  { quarantined: false, ratio: null, reason: null, pendingAnchor: true });
assert.equal(recheckCampCatalog(catalog, summary, [held]).restored, 1);
assert.equal(summary.cards.card.marketPriceRatio, null);
assert.equal(summary.cards.card.available, false);
assert.equal(summary.cards.card.observedAt, savedRow.observedAt);
assert.equal(catalog[0].price, camp.price);
assert.deepEqual(recheckCampCatalog(catalog, summary, [held]), { catalogChanged: false, summaryChanged: false, restored: 0 });
assert.equal(recheckCampCatalog(catalog, summary, [{ ...card, price: 1000 }]).summaryChanged, true);
assert.equal(summary.cards.card.priceQuarantined, true, 'compare again once Mintore has a confirmed price');
assert.equal(summary.cards.card.marketPriceCheckPending, undefined);
for (const change of [{ cardMismatchSuspected: true }, { referenceOnly: true }, { quarantineReason: 'manual' }]) {
  assert.equal(recheckCampCatalog([{ ...camp, ...change }], { cards: { card: { ...savedRow } } }, [held]).restored, 0);
}
assert.equal(guard.health([card], at).pendingCount, 0);
assert.equal(guard.health([held], at).pending[0].observedPrice, 1000);

async function importFixture() {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
  const { createRequire } = require('node:module');
  const script = path.join(__dirname, 'update_pokemon_site.js');
  const localRequire = createRequire(script);
  const { canonicalIdentity } = localRequire('./card_identity');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mintore-intake-'));
  try {
    const savedAt = new Date(Date.now() - 86400000).toISOString();
    const rows = [
      { id: 'pk-fixture-1', title: 'ポケモン', name: 'カビゴン R [SM10 076/095]', model: '076/095', price: 15, tv30: 12, snkPsa10Price: 24000 },
      { id: 'pk-fixture-2', title: 'ポケモン', name: 'ガルーラ [SML 036/051]', model: '036/051', price: 7000, snkPsa10Price: 22000 },
    ];
    fs.mkdirSync(path.join(root, 'work'));
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'index.html'), '');
    const put = (file, data) => fs.writeFileSync(path.join(root, 'data', file), JSON.stringify(data));
    const get = file => JSON.parse(fs.readFileSync(path.join(root, 'data', file)));
    put('pokemon-cards.json', rows.map(row => ({
      ...row, sourceId: row.id, price: 10000, priceObservedAt: savedAt, identityKey: canonicalIdentity(row).key,
    })));
    put('pokemon-cards-meta.json', { updatedAt: savedAt.slice(0, 10) });

    const host = 'https://toreca-souba.com';
    const responses = new Map([
      [host + '/cards', '<script src="/_next/static/chunks/webpack-abcd.js"></script>'],
      [host + '/_next/static/chunks/webpack-abcd.js', 'static/chunks/"+e+".abcd.js"'],
      [host + '/_next/static/chunks/280.abcd.js', 'self.webpackChunk_N_E.push([[],{93280:module=>module.exports=' + JSON.stringify(rows) + '}]);'],
    ]);
    let requests = 0;
    await vm.runInNewContext(fs.readFileSync(script, 'utf8'), {
      __dirname: path.join(root, 'work'), require: localRequire, AbortController, setTimeout, clearTimeout,
      console: { log() {}, error(error) { throw error; } },
      process: { env: { FAST_UPDATE: '1', SNKR_BATCH: '0' } },
      fetch: async url => { ++requests; assert(responses.has(url), url); return new Response(responses.get(url)); },
    });
    assert.equal(requests, 3, 'only the ordinary three bulk requests, all stubbed');
    const [held, ordinary] = get('pokemon-cards.json').sort((a, b) => a.id.localeCompare(b.id));
    assert.equal(held.price, 10000);
    assert.equal(held.priceObservedAt, savedAt);
    assert.equal(held.tv30, 12);
    assert.equal(held.rawPriceGuard.status, 'pending');
    assert.equal(ordinary.price, 7000);
    assert.equal(ordinary.rawPriceGuard, undefined);
    assert.notEqual(ordinary.priceObservedAt, savedAt);
    const receipt = get('psa10-observation-receipt.json');
    assert.deepEqual(get('market-source-freshness.json'), {
      version: 1, source: 'toreca-souba', payloadHash: receipt.payloadHash,
      firstSeenAt: receipt.observedAt, lastCheckedAt: receipt.observedAt,
    });
    assert.equal(receipt.rawCards[held.id], undefined);
    assert.equal(receipt.rawCards[ordinary.id][1], 7000);
    assert.equal(receipt.cards[held.id][1], 24000);
  } finally {
    assert.equal(path.dirname(root), os.tmpdir());
    assert(path.basename(root).startsWith('mintore-intake-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

importFixture().then(() => {
  console.log('PASS Mintore raw price intake, independent confirmation, receipt, history and saved Camp recheck');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
