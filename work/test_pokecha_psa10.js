const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const pokecha = require('./update_pokecha_psa10');
const {pages, readPage} = require('./daily_shop_access');
const {evaluate, issues} = require('./progress_watch');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecha-'));
for (const dir of ['data', 'work']) fs.mkdirSync(path.join(root, dir));
const put = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
const get = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const card = (n, extra = {}) => ({id: 'x-' + n, language: 'ja', snkUrl: 'https://snkrdunk.com/apparels/' + n, snkPsa10Price: 10000, ...extra});
const catalog = [...Array(1100)].map((_, i) => card(1000 + i));
catalog.push(card(5, {language: 'en'}), card(6, {identityReviewRequired: true}), card(7), card(7, {id: 'x-7b'}));
put('data/pokemon-cards.json', catalog);
put('data/daily-digest.json', {storeSheet: {rows: [{id: 'x-1000'}, {id: 'x-9'}]}});
const row = (n, latestPrice = 10500, latestDate = '2026-12-24', extra = {}) =>
  ({name: 'カード' + n, url: 'https://snkrdunk.com/apparels/' + n, latestPrice, latestDate, prevPrice: 9000, prevDate: '2026-12-20', ...extra});
const html = (rows, asOf = '2026-12-24') => '<script>\n      "use strict";\n      var DATA = ' + JSON.stringify({asOf, cards: {1: rows, 2: rows.slice(0, 3)}}) +
  ';\n      var DATA_A = {"cards":{"1":[{"url":"https://snkrdunk.com/apparels/1000","latestPrice":1}]}};\n</script>';
const good = [...Array(1100)].map((_, i) => row(1000 + i));
const at = Date.parse('2026-12-24T12:00:00Z'), next = at + 86400000;
const claim = async () => true, reading = body => async id => { assert.equal(id, 'pokecha'); return body; };

(async () => {
  // PSA10 only: the ungraded prices on the same page are never read, and one card in two groups counts once.
  const rows = [row(1000), row(1001, 20000), row(1002, 10000, '2026-10-01'), row(1003, 0), row(1004, 9000, '2026-12-25'), row(1005, 9000, '2026-12-24', {prevPrice: null}), row(5), row(6), row(7), ...good.slice(6)];
  const parsed = pokecha.parsePage(html(rows));
  assert.equal(parsed.asOf, '2026-12-24');
  assert.deepEqual(parsed.rows.get('1000'), [10500, '2026-12-24', 9000, '2026-12-20']);
  assert.deepEqual(parsed.rows.get('1005'), [9000, '2026-12-24']);
  assert.ok(!parsed.rows.has('1003') && !parsed.rows.has('1004'), 'no price, or a sale in the future');
  const found = pokecha.match(parsed.rows, catalog);
  assert.ok(found['x-1000'] && !found['x-5'] && !found['x-6'] && !found['x-7'] && !found['x-7b'], 'foreign, doubtful and doubled cards are left out');

  // One good read, then nothing more the same day.
  const first = await pokecha.run({root, now: () => at, claim, readPage: reading(html(rows))});
  assert.deepEqual(first, {status: 'success', asOf: '2026-12-24', cards: 1098, recent: 1097, near: 1096, median: 1.05, changed: null, sheet: [1, 2]});
  assert.deepEqual(await pokecha.run({root, now: () => at + 3600000, claim, readPage: () => assert.fail('second read in a day')}), {status: 'not-due'});
  assert.equal(get(pokecha.FILE).cards['x-1001'][0], 20000);
  assert.ok(fs.readFileSync(path.join(root, pokecha.FILE), 'utf8').split('\n').length > 1098, 'one card a line');
  assert.deepEqual(await pokecha.run({root, now: () => next, claim: async () => false, readPage: () => assert.fail('claimed elsewhere')}), {status: 'not-due'});

  // Only the cards みんトレ has no PSA10 price for are passed on, each with the lower of its two latest sale days.
  const open = [card(1, {snkPsa10Price: null}), card(2, {snkPsa10Price: null}), card(3, {snkPsa10Price: null}), card(4), card(5, {snkPsa10Price: null, identityReviewRequired: true})];
  const sales = {'x-1': [22600, '2026-12-24', 19700, '2026-12-23'], 'x-2': [9000, '2026-12-20', 5000, '2026-11-01'], 'x-3': [9000, '2026-12-01'], 'x-4': [9000, '2026-12-24'], 'x-5': [9000, '2026-12-24']};
  assert.deepEqual(pokecha.standIn(sales, '2026-12-24', open), {'x-1': [19700, '2026-12-23'], 'x-2': [9000, '2026-12-20']});
  assert.deepEqual(get(pokecha.STAND_IN), {version: 1, asOf: '2026-12-24', cards: {}}, 'every fixture card has its own price');

  // The next day counts what moved; the days line up in one small file.
  const second = await pokecha.run({root, now: () => next, claim, readPage: reading(html(rows.map((r, i) => i ? r : {...r, latestPrice: 11000}), '2026-12-25'))});
  assert.equal(second.changed, 2, 'one new price, and x-1004 whose sale day has now come');
  assert.deepEqual(Object.keys(get(pokecha.HISTORY)), ['2026-12-24', '2026-12-25']);

  // A changed page or too few cards keeps yesterday's record and says why.
  let day = next;
  for (const [body, reason] of [['<html></html>', /見つからない/], [html(good.slice(0, 20)), /20枚しかない/], [html(good, '2027-06-01'), /先の日/], [html(good, 'today'), /形が違う/]]) {
    day += 86400000;
    const result = await pokecha.run({root, now: () => day, claim, readPage: reading(body)});
    assert.equal(result.status, 'error');
    assert.match(result.reason, reason);
    assert.equal(Object.keys(get(pokecha.FILE).cards).length, 1099);
    assert.equal(get(pokecha.FILE).date, '2026-12-25');
  }
  // The watch raises it once three days have gone by, and recovers by itself.
  const alerts = now => issues(evaluate({pokecha: get(pokecha.FILE)}, now)).filter(row => row.key.startsWith('progress-watch:pokecha:'));
  assert.equal(alerts(next + 3 * 86400000).length, 0);
  assert.match(alerts(day)[0].reason, /^ポケチャ（PSA10 の値段の控え・計算には使っていない）：記録が止まっている（理由 .*形が違う/);
  assert.equal((await pokecha.run({root, now: () => day + 86400000, claim, readPage: reading(html(good, '2026-12-30'))})).status, 'success');
  assert.equal(alerts(day + 86400000).length, 0);
  assert.match(pokecha.watch({...get(pokecha.FILE), asOf: '2026-12-24'}, day + 86400000).reason, /向こうの更新/);
  assert.equal(pokecha.watch(null, day).status, 'unknown');

  // Refused once: held from then on, without another request.
  day += 2 * 86400000;
  const refused = await pokecha.run({root, now: () => day, claim, readPage: (id, options) => readPage(id, {...options, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://pokechafarm.com/'); assert.equal(init.redirect, 'manual'); return {status: 403};
  }})});
  assert.deepEqual(refused, {status: 'blocked', reason: 'HTTP 403'});
  assert.deepEqual(await pokecha.run({root, now: () => day + 5 * 86400000, claim, readPage: () => assert.fail('asked again after a refusal')}), {status: 'held', reason: 'HTTP 403'});
  assert.match(alerts(day)[0].reason, /アクセスを断られた/);
  assert.deepEqual(pages('pokecha'), ['https://pokechafarm.com/']);

  // No page, price, limit or candidate code reads the record itself; the stand-in prices reach the card search alone.
  const repo = path.join(__dirname, '..'), allowed = new Set(['update_pokecha_psa10.js', 'test_pokecha_psa10.js', 'progress_watch.js']);
  const files = [...fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && !allowed.has(f)).map(f => path.join(__dirname, f)),
    ...fs.readdirSync(repo).filter(f => /\.(js|html)$/.test(f)).map(f => path.join(repo, f))];
  assert.deepEqual(files.filter(f => /pokecha[-_]psa10/.test(fs.readFileSync(f, 'utf8'))).map(f => path.basename(f)), []);
  assert.deepEqual(files.filter(f => /data\/psa10-stand-in|psa10StandIn/.test(fs.readFileSync(f, 'utf8')) && !/^test_/.test(path.basename(f))).map(f => path.basename(f)).sort(), ['app.js', 'digest_user_profiles.js']);
// The digest reads it for its separate new-pack section alone, after every candidate has been chosen.
const profiles = fs.readFileSync(path.join(__dirname, 'digest_user_profiles.js'), 'utf8');
assert.ok(profiles.indexOf('psa10StandIn') > profiles.indexOf('for (const id of remaining)'));
  fs.rmSync(root, {recursive: true, force: true});
  console.log('PASS pokecha: one page a day, PSA10 only, refusal is final, watched, passed on only where みんトレ has no price');
})().catch(error => { console.error(error); process.exit(1); });
