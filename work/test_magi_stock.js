const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {catalogIndex, parseListing, adoptable} = require('./magi_listing');
const {initialState, collect, summary, publicStatus, issues} = require('./update_magi_stock');
const {DAILY_LIMIT, INTERVAL, ROTATING, pageUrl} = require('./magi_daily_plan');
const {openCheckpoint} = require('./magi_actions_checkpoint');
const {publishMagiCheckpoint} = require('./publish_magi_checkpoint');

const base = Date.parse('2026-12-04T08:00:00Z');
const day = 86400000;
const stamp = now => new Date(now).toISOString();
const cards = [
  {id: 'a', name: 'ピカチュウ AR [SV2a 025/165]', language: 'ja'},
  {id: 'mirror', name: 'ピカチュウ: マスターボールミラー [SV2a 025/165]', language: 'ja'},
  {id: 'promo', name: 'ピカチュウGX [SM-P 393]', model: '393/SM-P', language: 'ja'},
];
const index = catalogIndex(cards);
const productUrl = id => 'https://www.magicardshop.jp/product/' + id;
function tile(id, {title = 'ピカチュウ {025/165} [SV2a/AR]', rank = 'A', price = '1,000',
  inStock = true, sold = false, disabled = false} = {}) {
  return '<li class="list_item_cell' + (sold ? ' list_item_soldout' : '') + '"><a href="' + productUrl(id) + '">' +
    '<p class="item_name">' + (rank ? '【状態ランク' + rank + '】' : '') + title + '</p></a>' +
    '<p class="selling_price">' + price + '円</p>' +
    (inStock ? '<form name="productadd' + id + '"><button class="cartinput"' +
      (disabled ? ' disabled' : '') + '>カートに入れる</button></form>' : '') + '</li>';
}
function listing(...tiles) {
  const empty = tiles.length ? '' : '<div class="item_count empty_number_box"><div><span class="number">0</span></div></div>';
  return '<input name="available" value="1" checked="checked"><input name="order" value="price-desc">' +
    '<select name="num"><option value="120" selected="selected">120件</option></select>' + empty +
    '<div class="itemlist_box"><ul>' + tiles.join('') + '</ul></div>';
}
const ok = {status: 200, html: listing(tile(1))};
const empty = {status: 200, html: listing()};
const challenge = {status: 200, html: '<title>Just a moment</title>'};

function checkListing() {
  const rows = parseListing(listing(tile(1), tile(2, {price:'9,999,999'}), tile(3, {title:'PSA10 ピカチュウ {025/165} [SV2a/AR]'}),
    tile(4, {title:'ピカチュウ(未開封) {025/165} [SV2a/AR]'}), tile(5, {rank:'B'}), tile(6, {rank:'A-'}),
    tile(7, {rank:null}), tile(8, {inStock:false}), tile(9, {sold:true}), tile(10, {disabled:true}),
    tile(11, {title:'ピカチュウ(マスターボールミラー) {025/165} [SV2a/AR]'}),
    tile(12, {title:'ピカチュウGX《BEAMS》 {0393/SM-P} [PROMO]'}),
    tile(13, {title:'ピカチュウ(モンスターボールミラー) {025/165} [SV2a/AR]'}),
    tile(14, {title:'ピカチュウ {025/166} [SV2a/AR]'})), index);
  assert.deepEqual(rows.filter(adoptable).map(r => r.id), ['a', 'mirror', 'promo']);
  assert.equal(rows[1].placeholder, true);
  assert.equal(rows[8].available, false);
  const ambiguous = parseListing(ok.html, catalogIndex([...cards, {...cards[0], id: 'duplicate'}]))[0];
  assert.equal(ambiguous.id, null);
  assert.equal(ambiguous.ambiguous, true);
  assert(!adoptable(ambiguous));
  assert.deepEqual(parseListing(empty.html, index), []);
  assert.throws(() => parseListing(ok.html.replace('checked="checked"', ''), index), /在庫あり/);
  assert.throws(() => parseListing(ok.html.replace('price-desc', 'price-asc'), index), /価格順/);
  assert.throws(() => parseListing(challenge.html, index), /一覧形式/);
}

function fixture(initial = initialState()) {
  let now = base, saved = structuredClone(initial);
  const calls = [], completions = [];
  async function run(respond = () => ok, extra = {}) {
    const state = structuredClone(saved);
    await collect(state, {cards, planning: {deadlines: {}, digest: {}, refreshTargets: {}, shops: {}},
      clock: () => now, wait: async ms => { now += ms; }, runId: 'fixture',
      save: async value => {saved = structuredClone(value);},
      request: async url => {
        assert.equal(saved.day.attempts.at(-1).outcome, null, 'reserve outside the runner before GET');
        assert.equal(saved.day.attempts.at(-1).url, url);
        calls.push({url, at: now});
        const result = await respond(calls.length, url);
        now += 800;
        completions.push(now);
        return result;
      }, ...extra});
    return saved;
  }
  return {run, calls, completions, at: value => {now = value;}, state: () => saved};
}

function checkWorkflow() {
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github/workflows/daily-fast-update.yml'), 'utf8');
  const eligible = "github.ref_name == 'main' && (github.event_name == 'workflow_dispatch' || github.event_name == 'schedule')";
  const magiDaily = workflow.split(/\r?\n/).find(line => line.trim().startsWith('MAGI_DAILY:'));
  assert.equal(magiDaily?.trim(), "MAGI_DAILY: ${{ " + eligible + " && '1' || '0' }}");
  const fallback = workflow.match(/- name: Publish magi PSA10 reference after a failed delta\r?\n\s+if: ([^\r\n]+)/)?.[1];
  assert.equal(fallback, "failure() && steps.delta.outcome == 'failure' && " + eligible);
  const immediate = workflow.match(/node work\/run_daily_sources\.js\r?\n\s+- name: Publish magi checkpoint immediately after acquisition\r?\n\s+if: ([^\r\n]+)[\s\S]*?run: node work\/publish_magi_checkpoint\.js/);
  assert.equal(immediate?.[1], "always() && steps.independent_sources.outcome != 'skipped' && " + eligible);
}

async function checkRotation() {
  assert.deepEqual(require('./magi-collection-checkpoint.json'), initialState());
  const first = fixture();
  let state = await first.run();
  assert.equal(state.ready, true);
  assert.equal(state.firstProbe.httpStatus, 200);
  assert.equal(first.calls.length, 1);
  await first.run();
  assert.equal(first.calls.length, 1);
  first.at(base + day);
  state = await first.run();
  assert.equal(state.day.attempts.length, DAILY_LIMIT);
  assert.deepEqual(state.day.categories, ['251', '171', ...ROTATING.slice(0, 10)]);
  assert.equal(state.day.complete, true);
  for (let run = 2; run <= 3; run++) {
    await first.run();
    assert.equal(first.calls.length, 1 + DAILY_LIMIT, 'reruns keep the shared day budget');
  }
  first.at(base + 2 * day);
  state = await first.run();
  assert.deepEqual(state.day.categories, ['251', '171', ...ROTATING.slice(10)]);
  assert.equal(state.remaining.length, 0);
  assert.equal(new Set(first.calls.map(c => c.url)).size, 21);
  assert(first.calls.slice(1).every((c, i) => c.at - first.completions[i] >= INTERVAL));
  assert(first.calls.every(c => /^https:\/\/www\.magicardshop\.jp\/product-list\/\d+\?num=120&available=1&order=desc$/.test(c.url)));
}

async function checkStops() {
  const first = fixture();
  let state = await first.run(() => ({status: 403}));
  assert.equal(state.ready, false);
  assert.equal(state.firstProbe.httpStatus, 403);
  assert.equal(state.held, true);
  assert.equal(issues(state).length, 1);
  first.at(base + day);
  await first.run();
  assert.equal(first.calls.length, 1, 'first 403 keeps scheduled collection off');
  state = await first.run(() => ok, {release: true, runId:'manual'});
  assert.equal(state.ready, true);
  assert.equal(state.firstProbe.httpStatus, 403, 'first cloud record stays intact');

  const firstRateLimit = fixture();
  state = await firstRateLimit.run(() => ({status:429, retryAfter:'60'}));
  assert.equal(state.ready, false);
  assert.equal(state.held, false);
  firstRateLimit.at(base + day);
  state = await firstRateLimit.run();
  assert.equal(state.ready, true);
  assert.equal(state.day.attempts.length, 1, 'a retry of the cloud check still uses one GET');

  const active = fixture({...initialState(), ready: true});
  state = await active.run(n => n === 1 ? ok : {status:429, retryAfter:'100000'});
  assert.equal(state.day.stop.kind, 'rate-limit');
  assert.equal(state.day.stop.successes, 1);
  assert.equal(state.held, false);
  assert.equal(issues(state).length, 0);
  await active.run();
  active.at(base + day);
  await active.run();
  assert.equal(active.calls.length, 2, 'same-day restart and Retry-After window make no GET');
  active.at(base + 2 * day);
  state = await active.run(n => n === 3 ? ok : challenge);
  assert.equal(state.day.stop.kind, 'verification');
  assert.equal(state.restrictedDays, 2, 'one normal page does not reset consecutive restrictions');
  assert.equal(state.held, true);
  assert.equal(issues(state)[0].key, 'magi:acquisition-held');
  active.at(base + 3 * day);
  await active.run();
  assert.equal(active.calls.length, 4);
  state = await active.run(() => ok, {release:true});
  assert.equal(state.day.complete, true);
  assert.equal(state.restrictedDays, 0);
  assert.equal(issues(state).length, 0);

  for (const [respond, kind] of [
    [() => ({status: 200, html:'unexpected'}), 'format'],
    [() => ({status: 302}), 'http'],
    [() => {throw Error('connection reset');}, 'transport'],
  ]) {
    const run = fixture({...initialState(), ready: true});
    state = await run.run(respond);
    assert.equal(state.day.stop.kind, kind);
    assert.equal(state.restrictedDays, 0);
    assert.equal(run.calls.length, 1);
  }
  const crash = fixture({...initialState(), ready: true, day: {date:'2026-12-04', attempts:[
    {category:'251', url:pageUrl('251'), sentAt:stamp(base), outcome:null}
  ]}});
  state = await crash.run();
  assert.equal(state.day.stop.kind, 'missing-response');
  assert.equal(crash.calls.length, 0);

  const midnight = Date.parse('2026-12-04T15:00:00Z');
  const boundary = fixture({...initialState(), ready:true});
  boundary.at(midnight - 100);
  state = await boundary.run();
  assert.equal(state.day.date, '2026-12-04');
  assert.equal(state.day.attempts.length, 1);
  assert.equal(state.day.complete, false);
  boundary.at(midnight + 900);
  state = await boundary.run();
  assert.equal(state.day.date, '2026-12-05');
  assert.equal(state.day.attempts.length, DAILY_LIMIT);
  assert.equal(state.day.complete, true);
  assert.equal(boundary.calls.length, 1 + DAILY_LIMIT);
  assert(boundary.calls[1].at - boundary.completions[0] >= INTERVAL);
}

async function checkObservations() {
  const f = fixture({...initialState(), ready:true});
  let state = await f.run(n => n === 1 ? ok : n === 2 ? {status:200,html:listing(tile(2, {price:'1,100'}))} : empty);
  const stored = summary(state, base + 500000).cards.a;
  assert.equal(stored.magiPrice, 1000);
  assert.equal(stored.alternates[0].magiPrice, 1100);
  assert.equal(stored.inventoryObservedAt, stamp(f.completions[0]));
  f.at(base + day);
  state = await f.run(() => empty);
  assert.equal(summary(state, base + day + 500000).cards.a.priceObservedAt, stored.priceObservedAt,
    'absence from a capped list does not refresh inventory or price');
  f.at(base + day + day);
  state = await f.run(() => ({status:200, html:listing(tile(1, {sold:true}))}));
  assert.equal(state.products[productUrl(1)].available, false);
  assert.equal(summary(state, base + day + day).cards.a.detailUrl, productUrl(2));
  return stored;
}

async function checkCheckpoint() {
  const env = {GITHUB_ACTIONS:'true', GITHUB_REF:'refs/heads/main', GH_TOKEN:'fixture',
    GITHUB_REPOSITORY:'owner/repo', GITHUB_SHA:'a'.repeat(40)};
  const writes = [];
  let record = initialState(), sha = env.GITHUB_SHA;
  const request = async (url, options) => {
    assert.equal(new URL(url).hostname, 'api.github.com');
    if (url.includes('/git/ref/')) return {status:404};
    if (url.endsWith('/git/refs')) {
      assert.equal(JSON.parse(options.body).ref, 'refs/heads/automation/magi-checkpoint');
      return {ok:true, json:async () => ({})};
    }
    if (options.method === 'PUT') {
      const write = JSON.parse(options.body);
      writes.push(write);
      if (write.sha !== sha) return {status:409};
      record = JSON.parse(Buffer.from(write.content, 'base64'));
      sha = String(writes.length).repeat(40);
      return {ok:true, json:async () => ({content:{sha}})};
    }
    return {ok:true, json:async () => ({sha, encoding:'base64', content:Buffer.from(JSON.stringify(record)).toString('base64')})};
  };
  const first = await openCheckpoint(env, request), concurrent = await openCheckpoint(env, request);
  const args = {cards, planning:{}, clock:() => base, runId:'fixture', request:async () => ok};
  await assert.rejects(collect(first.state, {...args, save:async state => {
    await first.save(state);
    throw Error('runner cancelled after reservation');
  }, request:() => assert.fail('must wait for the reservation') }), /runner cancelled/);
  await assert.rejects(collect(concurrent.state, {...args, save:concurrent.save,
    request:() => assert.fail('a stale process cannot send') }), /409/);
  const resumed = await openCheckpoint(env, request);
  await collect(resumed.state, {...args, save:resumed.save, request:() => assert.fail('unconfirmed response stops the day')});
  assert.equal(resumed.state.day.stop.kind, 'missing-response');
}

async function checkEarlyPublication() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-publication-test-'));
  const checkout = path.join(temp, 'checkout');
  const remote = path.join(temp, 'remote.git');
  const status = 'data/magi-collection-status.json';
  const stockSummary = 'data/magi-stock-summary.json';
  const stockCheckpoint = 'work/magi-stock-checkpoint.json';
  const magiFiles = [status, 'data/magi-psa10-reference.json', 'work/magi-psa10-history.json'];
  const git = (...args) => execFileSync('git', args, {cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const write = (file, value) => fs.writeFileSync(path.join(checkout, file), JSON.stringify(value));
  const publishedDay = () => JSON.parse(git('--git-dir=' + remote, 'show', 'main:' + status)).day;
  try {
    fs.mkdirSync(checkout);
    git('init', '--initial-branch=main');
    git('config', 'user.name', 'Magi test');
    git('config', 'user.email', 'fixture@example.test');
    git('init', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    fs.mkdirSync(path.join(checkout, 'data'));
    fs.mkdirSync(path.join(checkout, 'work'));
    for (const file of [...magiFiles, stockSummary]) write(file, {day: null});
    write('data/other-source.json', {saved: false});
    git('add', 'data', 'work');
    git('commit', '-m', 'Seed');
    git('push', 'origin', 'main');
    const seed = git('rev-parse', 'HEAD');

    const collected = fixture({...initialState(), ready: true});
    const day1 = await collected.run(() => ok, {publishedDay: publishedDay()});
    write(status, publicStatus(day1));
    const stock = summary(day1, base + day - 1);
    write(stockSummary, stock);
    write('data/magi-psa10-reference.json', {reference: 'fixture'});
    write('work/magi-psa10-history.json', {history: 'fixture'});
    write('data/other-source.json', {saved: true});
    publishMagiCheckpoint(checkout, temp);
    // A later Daily step abandons its unpublished output. Only the early
    // magi commit is visible to the next runner.
    assert.equal(git('--git-dir=' + remote, 'rev-parse', 'main'), git('rev-parse', 'HEAD'));
    assert.deepEqual(git('diff', '--name-only', seed, 'HEAD').split(/\r?\n/).sort(), [...magiFiles, stockCheckpoint].sort());
    assert.deepEqual(JSON.parse(git('show', 'HEAD:' + stockCheckpoint)), stock);
    assert.deepEqual(git('diff', '--name-only').split(/\r?\n/), [stockSummary, 'data/other-source.json']);
    publishMagiCheckpoint(checkout);
    await collected.run(() => ok, {publishedDay: publishedDay()});
    assert.equal(collected.calls.length, DAILY_LIMIT);
    assert.equal(collected.state().day.complete, true);

    const interrupted = fixture({...initialState(), ready: true});
    const initialPublishedDay = publishedDay();
    interrupted.at(base + day);
    await assert.rejects(interrupted.run(() => ok, {publishedDay: initialPublishedDay,
      wait: async () => {throw Error('runner interrupted after a saved response');},
    }), /runner interrupted/);
    assert.equal(interrupted.state().day.complete, false);
    assert.equal(interrupted.calls.length, 1);
    write(status, publicStatus(interrupted.state()));
    const competing = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'Advance main independently');
    git('push', 'origin', competing + ':main');
    assert.throws(() => publishMagiCheckpoint(checkout, temp), /write-conflict-deferred/);
    assert.deepEqual(publishedDay(), initialPublishedDay);
    assert(fs.existsSync(path.join(checkout, 'work/publish-recovery.bundle')));
    await interrupted.run(() => ok, {publishedDay: publishedDay()});
    assert.equal(interrupted.calls.length, 1);
    assert.equal(interrupted.state().day.publicationBlocked, true);
    await interrupted.run(() => ok, {publishedDay: publicStatus(interrupted.state()).day});
    assert.equal(interrupted.calls.length, 1, 'the block lasts until JST midnight even after publication is repaired');
    interrupted.at(base + 2 * day);
    await interrupted.run(() => ok, {publishedDay: publishedDay()});
    assert.equal(interrupted.state().day.date, '2026-12-06');
    assert.equal(interrupted.state().day.publicationBlocked, undefined);
    assert.equal(interrupted.calls.length, 1 + DAILY_LIMIT);
  } finally {
    fs.rmSync(temp, {recursive: true, force: true});
  }
}

function checkCalculation(stored) {
  const root = path.join(__dirname, '..');
  const code = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const {load} = require('./audit_search_profit_consistency');
  const {referenceMedian, purchaseOfferUrl} = require('../exploration-metrics');
  const id = 'x-93069', other = 'pk-17457', at = base + 3600000;
  const api = load(code, stamp(at));
  const sample = api.state.cards.filter(card => [id, other].includes(card.id));
  assert.equal(sample.length, 2);
  const get = rows => Object.fromEntries(rows.map(card => [card.id, card]));
  api.state.cardrushStock = {};
  api.state.yuyuteiStock = {};
  const shop = {available:true, identityVerified:true, observedAt:stamp(at)};
  api.state.hareruya2Stock = {[other]: {...shop, hareruya2Price: 17000}};
  api.state.torecacampStock = {[id]: {...shop, torecacampPrice: 60000}, [other]: {...shop, torecacampPrice: 18000}};
  api.state.magiStock = {};
  const before = get(api.prepareCalculatedCards(sample));
  const oldStores = JSON.stringify([api.state.hareruya2Stock, api.state.torecacampStock]);
  assert.equal(referenceMedian(before[id], at).independent, 1);
  assert.equal(referenceMedian(before[other], at).independent, 2);
  api.state.magiStock = {[id]: {...stored, magiPrice: 50000,
    alternates: stored.alternates.map(row => ({...row, magiPrice: 55000}))}};
  const after = get(api.prepareCalculatedCards(sample));
  const median = referenceMedian(after[id], at);
  assert.equal(median.independent, 2);
  assert.equal(median.value, 55000, median.reasons.join('／'));
  assert.equal(purchaseOfferUrl(after[id].currentStoreOffer), productUrl(1));
  assert.equal(JSON.stringify(after[other]), JSON.stringify(before[other]));
  assert.equal(JSON.stringify([api.state.hareruya2Stock, api.state.torecacampStock]), oldStores);
  const expiry = Date.parse(stored.observedAt) + 2 * day;
  const deadlines = require('./formal_freshness_queue').evidenceDeadlines({medianEvidence:median}, at);
  assert.equal(deadlines[0].source, 'magi');
  assert.equal(deadlines[0].at, expiry);
  assert.equal(referenceMedian(after[id], expiry).independent, 2);
  assert.equal(referenceMedian(after[id], expiry + 1).independent, 1);
  const later = load(code, stamp(expiry + 1));
  Object.assign(later.state, {cardrushStock:{}, yuyuteiStock:{}, hareruya2Stock:api.state.hareruya2Stock,
    torecacampStock:api.state.torecacampStock, magiStock:api.state.magiStock});
  const [refreshed] = later.prepareCalculatedCards(sample.filter(card => card.id === id));
  assert.equal(referenceMedian(refreshed, expiry + 1).value, 57500);
  assert.equal(purchaseOfferUrl(refreshed.currentStoreOffer), productUrl(2));
}

async function main() {
  checkListing();
  checkWorkflow();
  await checkRotation();
  await checkStops();
  const stored = await checkObservations();
  await checkCheckpoint();
  await checkEarlyPublication();
  checkCalculation(stored);
  console.log('magi listing, durable JST budget, stops, observations and existing price calculation passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
