const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {FILE, parsePage, matchCards, outlierReasons, snapshot, run} = require('./update_psa10_cross_source');
const {blend, mintoreFrozen} = require('./psa10_cross_source_blend');
const {projectObservations, projectBuybackSupport, compare} = require('./build_psa10_cross_source_shadow');
const {buybackSupport, buybackSearch} = require('../exploration-metrics');
const evidence = require('./psa10_observation_evidence');

const html = fs.readFileSync(path.join(__dirname, 'fixtures/psa10-cross-source.html'), 'utf8');
const at = '2026-12-20T15:01:00.000Z';
const yesterday = '2026-12-20T14:58:00.000Z';
const makeCard = (id, name, extra) => ({id, name, language: 'ja', identityKey: 'ja-' + id,
  snkPsa10Price: 10000, priceObservedAt: yesterday, ...extra});
const mao = makeCard('mao', 'マオ SR [SM2L 055/050](拡張パック「アローラの月光」)');
const catalog = [
  mao,
  makeCard('mao-en', mao.name, {language: 'en'}),
  makeCard('bianca', 'ビアンカ SR [BW6 063/059](拡張パック「コールドフレア」)'),
  makeCard('bianca-other', 'ビアンカ SR [BW6 063/059](拡張パック「フリーズボルト」)'),
  makeCard('pika', 'ピカチュウ: プロモ[123/SV-P]'),
];
const temp = t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa10-cross-source-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const dir of ['data', 'work']) fs.mkdirSync(path.join(root, dir));
  return root;
};
const write = (root, name, value) => fs.writeFileSync(path.join(root, name), JSON.stringify(value));
const read = (root, name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));

test('reads split RSC chunks and keeps a constituent with a missing PSA10 quote', () => {
  const rows = parsePage(html);
  assert.equal(rows.length, 3);
  assert.match(rows[0].name, /^マオ SR/);
  assert.deepEqual(rows.map(({price, date}) => [price, date]), [[10000, '2026-12-20'], [12000, '2026-12-20'], [null, null]]);
  assert.throws(() => parsePage('<html>unrelated</html>'), /RSC payload/);
});

test('matches Japanese prints by code, name, rarity, set and explicit finish', () => {
  const rows = parsePage(html);
  const results = matchCards(rows, catalog);
  assert.deepEqual(results.matches.map(({card}) => card.id), ['mao', 'bianca', 'pika']);
  assert.deepEqual(matchCards([{...rows[1], name: 'ビアンカ SR [BW6 063/059]'}], catalog).ambiguous[0].candidateIds,
    ['bianca', 'bianca-other']);
  const normal = makeCard('normal', 'リザードン R [SV1 002/100]');
  const mirror = makeCard('mirror', 'リザードン R :ミラー [SV1 002/100]');
  const differentRarity = makeCard('ar', 'リザードン AR [SV1 002/100]');
  const finish = matchCards([{sourceId: 'mirror', name: 'Charizard R: Mirror [SV1 002/100]'}], [normal, mirror, differentRarity]);
  assert.equal(finish.matches[0].card.id, 'mirror');
  const wrong = matchCards([{...rows[0], name: 'メイ SR [SM2L 055/050]'}], catalog);
  assert.equal(wrong.unmatched[0].reason, 'name-or-rarity');
  const overseas = matchCards([{...rows[0], name: mao.name + ' 【中国語版】'}], catalog);
  assert.equal(overseas.unmatched[0].reason, 'non-japanese-or-sealed');
  const duplicate = matchCards([rows[0], {...rows[0], sourceId: 'duplicate'}], catalog);
  assert.equal(duplicate.matches.length, 0);
  assert.equal(duplicate.ambiguous.length, 2);
});

test('strict outlier bounds, yesterday comparison and retained Mintore evidence', () => {
  assert.deepEqual(outlierReasons(30000, 10000, 10000), []);
  assert.deepEqual(outlierReasons(10000, 30000, 30000), []);
  assert.deepEqual(outlierReasons(9999, 30000, 10000), ['mintore-ratio']);
  assert.deepEqual(outlierReasons(30001, 10000, 10000), ['mintore-ratio', 'previous-day-jump']);
  const receipt = {version: 1, observedAt: at, payloadHash: 'fixture', cards: {mao: [evidence.identity(mao), 10000]}};
  const previous = {date: '2026-12-20', cards: [{id: 'mao', psaIndexPrice: 3000}], dropped: []};
  const inputs = {cards: catalog, attemptedAt: at, fetchedAt: at, receipt, previous, input: 'sample'};
  const result = snapshot(html, inputs);
  assert.deepEqual(result.counts, {matched: 3, ambiguous: 0, unmatched: 0, dropped: 1, missingPrice: 1});
  assert.equal(result.dropped[0].mintoreObservedFor, at);
  assert.deepEqual(result.dropped[0].reasons, ['previous-day-jump']);
  assert.equal(result.cards.find(row => row.id === 'bianca').mintoreObservedFor, null);
  assert.equal(snapshot(html, {...inputs, previous: {...previous, date: '2026-12-19'}}).dropped.length, 0);
});

test('blends agreements, flags mismatches, handles a frozen source and preserves missing prices', () => {
  const freshness = {version: 1, source: 'toreca-souba', payloadHash: 'fixture',
    firstSeenAt: '2026-12-19T15:01:00.000Z', lastCheckedAt: at};
  assert.equal(mintoreFrozen(null), false);
  assert.equal(mintoreFrozen({...freshness, lastCheckedAt: yesterday}), false);
  assert.equal(mintoreFrozen(freshness), true);
  assert.deepEqual(blend(10000, 11000), {price: 10500, mismatch: false});
  assert.deepEqual(blend(10000, 9000), {price: 9500, mismatch: false});
  assert.deepEqual(blend(10000, 11001), {price: 10000, mismatch: true});
  assert.deepEqual(blend(10000, 8999, true), {price: 8999, mismatch: true});
  assert.deepEqual(blend(10000, 11000, mintoreFrozen(freshness)), {price: 10750, mismatch: false});
  assert.deepEqual(blend(10000, null), {price: 10000, mismatch: false});
  assert.deepEqual(blend(null, 10000), {price: null, mismatch: false});
});

test('one fetch with the approved agent and timeout per JST day', async t => {
  const root = temp(t);
  write(root, 'data/pokemon-cards.json', catalog);
  let now = Date.parse(yesterday), requests = 0, claims = 0;
  const options = {root, now: () => now, claim: async id => {assert.equal(id, 'psa-index'); claims++; return true;},
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://psa-index.com/');
      assert.equal(request.headers['user-agent'], 'PokekaDataCollector/1.0');
      assert.equal(request.redirect, 'manual');
      assert(request.signal instanceof AbortSignal);
      requests++;
      return new Response(html);
    }};
  assert.equal((await run(options)).status, 'success');
  assert.equal((await run(options)).status, 'not-due');
  assert.equal(read(root, FILE).date, '2026-12-20');
  now = Date.parse(at);
  assert.equal((await run(options)).status, 'success');
  assert.equal(read(root, FILE).date, '2026-12-21');
  assert.equal(requests, 2);
  assert.equal(claims, 2);
});

test('403, 429, 503 and CAPTCHA stop for the day and retain the last success', async t => {
  for (const [http, body, reason] of [
    [403, '', 'HTTP 403'], [429, '', 'HTTP 429'], [503, '', 'HTTP 503'],
    [200, '<title>Just a moment</title><div>captcha</div>', 'Captcha or bot protection'],
  ]) {
    const root = temp(t);
    const previous = {date: '2026-12-20', input: 'live', fetch: {status: 'success', attemptedAt: yesterday}, cards: [{id: 'mao'}]};
    write(root, FILE, previous);
    let requests = 0;
    const options = {root, now: () => Date.parse(at), claim: async () => true,
      fetchImpl: async () => {requests++; return new Response(body, {status: http});}};
    assert.deepEqual(await run(options), {status: 'blocked', reason});
    assert.deepEqual(read(root, FILE), {...previous, version: 1, fetch: {status: 'blocked', attemptedAt: at, reason}});
    assert.equal((await run(options)).status, 'not-due');
    assert.equal(requests, 1);
  }
});

test('shadow reports gains and losses through the real buyback gate without invalidating a 500-yen adjustment', () => {
  const cards = ['gain', 'keep', 'lose', 'unchanged', 'stale'].map(id => makeCard(id, id));
  const quotes = [{id: 'gain', psaIndexPrice: 9000}, {id: 'keep', psaIndexPrice: 11000},
    {id: 'lose', psaIndexPrice: 11000}, {id: 'stale', psaIndexPrice: 11000}]
    .map(row => ({...row, mintorePrice: 10000}));
  const observation = {fetchedAt: at, cards: quotes};
  const date = '2026-12-21';
  const atShop = '2026-12-20T15:00:00.000Z';
  const pair = (offer, market = 10000) => ({current: [offer / market, offer, market, atShop, at, date, true, date],
    meanDays: [[date, offer / market]]});
  const summary = {cards: Object.fromEntries(cards.map(card => [card.id, {s: {identity: card.identityKey}}])),
    support: {asOf: date, timingPolicy: {maxSkewHours: 6}, shops: {s: {name: 'Test', fulfilment: 'mail'}}, cards: {
      gain: {s: pair(8800)}, keep: {s: pair(9700)}, lose: {s: pair(9000)}, unchanged: {s: pair(9000)},
      stale: {s: pair(9000, 9900)},
    }}};
  const evaluate = (list, data) => ({rows: list.map(card => {
    const support = buybackSupport(data, card.id, 'all', [], Date.parse(at), card.snkPsa10Price, card.identityKey);
    const reasons = buybackSearch(support, {buybackMeanMin: 0.9, buybackRatioReference: true}).reasons;
    return {id: card.id, name: card.name, psa10: card.snkPsa10Price, qualified: !reasons.length, reasons};
  })});
  const blended = projectObservations(cards, observation, false, at);
  const simulated = projectBuybackSupport(summary, cards, blended);
  assert.equal(blended[1].snkPsa10Price, 10500);
  assert.equal(blended[1].psa10ObservedAt, at);
  assert.equal(blended[1].priceObservedAt, yesterday);
  assert.strictEqual(blended[3], cards[3]);
  assert.equal(cards[1].snkPsa10Price, 10000);
  assert.equal(summary.support.cards.keep.s.current[2], 10000);
  assert.equal(simulated.support.cards.keep.s.current[2], 10500);
  assert.deepEqual(simulated.support.cards.keep.s.meanDays, summary.support.cards.keep.s.meanDays);
  assert.deepEqual(simulated.support.cards.stale, summary.support.cards.stale);
  assert.match(evaluate(blended, summary).rows[1].reasons[0], /比較根拠不足/);
  const result = compare({id: 'user-priority'}, evaluate(cards, summary), evaluate(blended, simulated),
    new Map(quotes.map(quote => [quote.id, quote])), false);
  assert.deepEqual([result.before, result.after], [3, 3]);
  assert.deepEqual(result.gained.map(row => [row.id, row.beforePsa10, row.afterPsa10]), [['gain', 10000, 9500]]);
  assert.deepEqual(result.lost.map(row => [row.id, row.beforePsa10, row.afterPsa10]), [['lose', 10000, 10500]]);
  assert.match(result.lost[0].reasons[0], /下限未達/);
});

test('digest publishes only current mismatches for visible candidates and renders the yellow caution', t => {
  const root = temp(t);
  const row = id => ({id, name: id, qualified: true, buy: 5000});
  write(root, 'data/priority-search-profile-audit.json', {at, profiles: [{urlOnly: {
    id: 'formal', originalUrl: 'https://example.com/?psaPlan=value', rows: [row('warn'), row('agree')],
  }}]});
  const {build} = require('./build_daily_digest');
  const evaluateOwner = () => [{id: 'user-value', originalUrl: 'https://example.com/?psaPlan=value',
    rows: [], prices: {warn: {5000: []}, agree: {5000: []}}}];
  const before = build(root, Date.parse(at), evaluateOwner);
  const quote = (id, psaIndexPrice) => ({id, mintorePrice: 10000, psaIndexPrice});
  const source = {input: 'live', date: '2026-12-21', fetch: {status: 'success'},
    cards: [quote('warn', 12000), quote('agree', 11000), quote('not-candidate', 12000)]};
  write(root, FILE, source);
  const after = build(root, Date.parse(at), evaluateOwner);
  assert.deepEqual(after.current, before.current);
  assert.deepEqual(after.profiles, before.profiles);
  assert.deepEqual(after.psa10CrossSourceCautions, {warn: [10000, 12000]});
  assert.deepEqual(after.cardWarnings, {warn: {crossSource: [10000, 12000]}});
  write(root, FILE, {...source, date: '2026-12-20'});
  assert.equal(build(root, Date.parse(at), evaluateOwner).psa10CrossSourceCautions, undefined);

  const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
  const script = Array.from(page.matchAll(/<script>([\s\S]*?)<\/script>/g)).at(-1)[1];
  const render = require('node:vm').runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) +
    'CARD_WARNINGS=d.cardWarnings; return cardWarningsHtml;})()', {d:after});
  assert.match(render({id:'warn'}), /class="chip check" data-card-warning="crossSource">PSA10 の値段が元どうしで食い違い（みんトレ ¥10,000／psa-index ¥12,000）/);
  assert.equal(render({id:'agree'}), '');
});
