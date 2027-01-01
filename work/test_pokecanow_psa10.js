const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const now_ = require('./update_pokecanow_psa10');
const access = require('./daily_shop_access');
const {evaluate, issues} = require('./progress_watch');

const DAY = 86400000, SITE = 'https://pokecanow.com/';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecanow-'));
for (const dir of ['data', 'work']) fs.mkdirSync(path.join(root, dir));
const put = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
const get = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const card = (n, extra = {}) => ({id: 'pk-' + n, language: 'ja', setCode: 'M2A', model: `${n}/193`, name: `カード${n}ex SAR [M2a ${n}/193](ハイクラスパック)`,
  snkPsa10Price: 20000, p10tv30: 30, ...extra});

// --- a pack list ---
const line = (slug, name, number, rarity) => `<tr class="x"><td><a href="/cards/${slug}/"><img alt=""/></a></td><td>${number}</td><td>${name}<!-- --> <span>${number}</span> ${rarity}</td><td>¥1,000</td><td>—</td></tr>`;
const pack = rows => '<h1>収録カードのフリマ相場</h1><table>' + rows.join('') + '</table>';
assert.deepEqual(now_.parsePack(pack([line('M2a-1', 'カード101ex', '101/193', 'SAR')]), 'm2a').map(r => [r.slug, r.key]), [['M2a-1', 'M2A|101/193']]);
assert.deepEqual(now_.parsePack('<h1>収録カードのフリマ相場</h1>', 'mee'), [], 'a set listed without cards');
assert.throws(() => now_.parsePack('<h1>収録カードのフリマ相場</h1><div><a href="/cards/M2a-1/">x</a></div>', 'm2a'), /形が違う/);
assert.throws(() => now_.parsePack('<html></html>', 'm2a'), /形が違う/);

const link = (rows, cards, linked = {}, set = 'm2a') => now_.link(now_.parsePack(pack(rows), set), cards, linked);
assert.deepEqual(link([line('a', 'カード101ex', '101/193', 'SAR'), line('b', '別のカード', '102/193', 'AR')], [card(101), card(102)]), {'pk-101': 'a'}, 'the name must agree, not only the number');
assert.deepEqual(link([line('a', 'カード101ex', '101/193', 'SAR'), line('b', 'カード101ex', '101/193', 'SAR')], [card(101)]), {}, 'two rows for one card are left alone');
assert.deepEqual(link([line('a', 'カード101ex', '101/193', 'SAR')], [card(101), card(101, {id: 'pk-x'})]), {}, 'two of our cards for one row are left alone');
assert.deepEqual(link([line('a', 'ゲンガー', '094/165', 'R')], [card(94, {setCode: 'M2A', model: '094/165', name: 'ゲンガー R: マスターボールミラー[M2a 094/165](x)'})]), {}, 'a mirror never gets the ordinary price');
assert.deepEqual(link([line('a', 'ルチア', '086/076', 'UR')], [card(86, {model: '086/076', name: 'ルチア UR :1ED [M2a 086/076](x)'})]), {}, 'nor does a first edition');
assert.deepEqual(link([line('a', 'ドーミラー', '074/071', 'AR')], [card(74, {model: '074/071', name: 'ドータクン AR [M2a 074/071](x)'})]), {});
assert.deepEqual(link([line('a', 'ニンフィアGX', '057/051', 'SR')], [card(57, {setCode: 'SM1', model: '057/051', name: 'ニンフィアGX SR[SM1+ 057/051](x)'})], {}, 'sm1p'), {'pk-57': 'a'});
assert.deepEqual(link([line('a', 'ピカチュウ', '020/M-P', 'PROMO')], [card(20, {setCode: 'MP', model: 'M-P 020', name: 'ピカチュウ P [M-P 020](x)'})], {}, 'm-p'), {'pk-20': 'a'});
assert.deepEqual(link([line('a', 'カード101ex', '101/193', 'SAR')], [card(101, {identityReviewRequired: true})]), {});
assert.deepEqual(link([line('a', 'カード101ex', '101/193', 'SAR')], [card(101)], {'pk-101': 'kept', 'pk-9': 'a'}), {'pk-101': 'kept', 'pk-9': 'a'}, 'a made link never moves');

// --- a card page ---
const sale = (date, median, n = 1) => ({date, median, n, ma7: median});
const page = (slug, latest, psa10, updated = '2027年1月2日') => '<script>self.__next_f.push([1,"' + JSON.stringify({card: {card_id: slug, name: 'x', raw_price: 1000, psa10_price: latest},
  raw: [sale('2026-12-30', 1000, 9)], psa10}).replace(/"card":\{/, '"card":{').replace(/"/g, '\\"') + '"])</script><p>価格は毎日更新（最終更新: <!-- -->' + updated + '<!-- -->）</p>';
assert.deepEqual(now_.parseCard(page('s', 21000, [sale('2026-12-01', 1, 50), sale('2026-12-04', 20000, 4), sale('2026-12-30', 21000, 8)]), 's'),
  {asOf: '2027-01-02', row: [21000, '2026-12-30', 10]}, 'only a step of the last 30 days is kept, never the count itself');
assert.equal(now_.parseCard(page('s', 21000, [sale('2025-01-01', 21000)]), 's').row[2], 0);
assert.equal(now_.parseCard(page('s', null, []), 's').row, null, 'no PSA10 sale yet');
assert.throws(() => now_.parseCard(page('other', 21000, [sale('2026-12-30', 21000)]), 's'), /形が違う/, 'the page must be about the card that was asked for');
assert.throws(() => now_.parseCard('<html></html>', 's'), /形が違う/);

// --- what to read ---
const many = [...Array(400)].map((_, i) => card(1000 + i));
const slugs = Object.fromEntries(many.map(c => [c.id, 'S-' + c.id]));
const digest = {storeSheet: {rows: [{id: 'pk-1000'}, {id: 'none'}]}, profiles: [{candidates: [{id: 'pk-1001'}]}]};
const packs = Object.fromEntries([...Array(9)].map((_, i) => ['m' + i, i ? '2026-12-3' + (i % 2) : '']));
const start = Date.parse('2027-01-02T03:00:00Z');
const plan = now_.plan([...many, card(5000), card(1, {snkPsa10Price: 9000}), card(2, {p10tv30: 4})], digest, {cards: {...slugs, 'pk-1': 'x', 'pk-2': 'y'}, packs, sitemapAt: '2026-12-31'}, null, '2027-01-02');
assert.equal(plan.sitemap, false);
assert.deepEqual(plan.packs.length, 5);
assert.equal(plan.packs[0], 'm0', 'a pack never read comes first');
assert.equal(plan.ids.length, now_.PAGE_LIMIT - 5);
assert.deepEqual(plan.ids.slice(0, 2), ['pk-1000', 'pk-1001']);
assert.ok(!plan.ids.includes('pk-1') && !plan.ids.includes('pk-2') && plan.rest === 398);
// A pack みんトレ has hardly priced yet takes its turn with the rest; an old pack with a gap, or cheap cards, do not.
const of = (n, setCode, extra = {}) => card(n, {setCode, price: 3000, language: 'ja', snkPsa10Price: null, p10tv30: null, ...extra});
const mixed = [of(1, 'NEW'), of(2, 'NEW'), of(3, 'NEW'), of(4, 'NEW', {snkPsa10Price: 20000, p10tv30: 9}), of(5, 'NEW', {price: 300}),
  ...[6, 7, 8].map(n => of(n, 'OLD')), ...[9, 10, 11, 12].map(n => of(n, 'OLD', {snkPsa10Price: 20000, p10tv30: 0}))];
const turn = now_.plan(mixed, {}, {cards: Object.fromEntries(mixed.map(c => [c.id, 's' + c.id])), packs: {}, sitemapAt: '2026-12-31'}, null, '2027-01-02');
assert.deepEqual([...turn.ids].sort(), ['pk-1', 'pk-2', 'pk-3', 'pk-4']);
const full = now_.plan([...many, ...mixed], digest, {cards: {...slugs, ...Object.fromEntries(mixed.map(c => [c.id, 's' + c.id]))}, packs, sitemapAt: '2026-12-31'}, null, '2027-01-02');
assert.equal(full.ids.length, now_.PAGE_LIMIT - 5, 'the daily page limit stays');

(async () => {
  put('data/pokemon-cards.json', [...many, card(101)]);
  put('data/daily-digest.json', digest);
  put(now_.LINKS, {version: 1, sitemapAt: '2026-12-20', packs: {m2a: ''}, cards: slugs});
  const claim = async id => { assert.equal(id, 'pokecanow'); return true; };
  const good = (url, updated = '2027年1月2日') => url.endsWith('sitemap.xml') ? '<loc>https://pokecanow.com/packs/m2a/</loc><loc>https://pokecanow.com/packs/m99/</loc>'
    : url.includes('/packs/') ? pack([line('M2a-new', 'カード101ex', '101/193', 'SAR')]) : page(url.split('/')[4], 20000, [sale('2026-12-30', 20000, 30)], updated);
  const reading = (body, asked = []) => async (id, urls, consume, options) => access.readListed(id, urls, consume, {...options, wait: async () => {}, fetchImpl: async (url, init) => {
    asked.push(url); assert.equal(init.redirect, 'manual');
    const value = body(url);
    return typeof value === 'number' ? {status: value} : {status: 200, text: async () => value};
  }});
  const run = (at, body, asked) => now_.run({root, now: () => at, claim, readListed: reading(body, asked)});

  // One good day: within the limit, new cards linked from the pack list, nothing more the same day.
  const asked = [], first = await run(start, url => url.endsWith('S-pk-1005/') ? 404 : good(url), asked);
  assert.equal(first.status, 'success');
  assert.equal(asked.length, now_.PAGE_LIMIT);
  assert.equal(new Set(asked).size, asked.length);
  assert.deepEqual([first.near, first.recent, first.median, first.sheet], [first.read, first.read, 1, [1, 2]]);
  assert.equal(get(now_.LINKS).cards['pk-101'], 'M2a-new');
  assert.equal(get(now_.LINKS).packs.m99, '', 'a new pack waits for its first read');
  assert.deepEqual(get(now_.FILE).cards['pk-1000'], [20000, '2026-12-30', 20, '2027-01-02']);
  assert.equal(get(now_.FILE).missing['pk-1005'], '2027-01-02');
  assert.deepEqual(await run(start + 3600000, () => assert.fail('second read in a day')), {status: 'not-due'});

  // The sheet is read again the next day; the others take turns until all have been read.
  const second = [];
  assert.equal((await run(start + DAY, url => good(url, '2027年1月3日'), second)).status, 'success');
  assert.ok(second.includes(SITE + 'cards/S-pk-1000/') && !second.includes(SITE + 'cards/S-pk-1002/'));
  await run(start + 2 * DAY, url => good(url, '2027年1月4日'));
  assert.equal(Object.keys(get(now_.FILE).cards).length, 401, 'three days cover every card');
  assert.deepEqual(Object.keys(get(now_.HISTORY)), ['2027-01-02', '2027-01-03', '2027-01-04']);

  // A page whose shape changed is never recorded, and ten of them end the day.
  const changed = [], broken = await run(start + 3 * DAY, () => '<html>new design</html>', changed);
  assert.equal(broken.status, 'error');
  assert.equal(changed.length, 10);
  assert.equal(Object.keys(get(now_.FILE).cards).length, 401);
  assert.equal(get(now_.FILE).date, '2027-01-04');
  // A lost connection keeps what had been read.
  let left = 30;
  const cut = await run(start + 4 * DAY, url => { if (!left--) throw Error('fetch failed'); return good(url, '2027年1月6日'); });
  assert.equal(cut.status, 'error');
  assert.ok(cut.read > 15 && get(now_.FILE).date === '2027-01-06');

  // The watch speaks after three days without a good read, and when the site itself stands still.
  const alerts = now => issues(evaluate({pokecanow: get(now_.FILE)}, now)).filter(row => row.key.startsWith('progress-watch:pokecanow:'));
  assert.equal(alerts(start + 7 * DAY).length, 0);
  assert.match(alerts(start + 8 * DAY)[0].reason, /^ポケカナウ（.*計算には使っていない）：記録が止まっている/);
  assert.match(now_.watch({...get(now_.FILE), date: '2027-01-10'}, start + 8 * DAY).reason, /向こうの更新/);
  assert.equal(now_.watch(null, start).status, 'unknown');

  // Refused once: held from then on, without another request.
  for (const status of [403, 429, 503]) {
    const file = path.join(root, now_.FILE), saved = fs.readFileSync(file), refused = [];
    assert.deepEqual([(await run(start + 9 * DAY, () => status, refused)).status, refused.length], ['blocked', 1]);
    assert.deepEqual(await run(start + 20 * DAY, () => assert.fail('asked again after a refusal')), {status: 'held', reason: 'HTTP ' + status});
    assert.match(alerts(start + 9 * DAY)[0].reason, /アクセスを断られた/);
    fs.writeFileSync(file, saved);
  }
  assert.equal((await run(start + 10 * DAY, () => 'Just a moment...')).status, 'blocked');

  // Only this site's own pages, never its search, and never more than the limit.
  for (const url of [SITE + 'search/?q=a', SITE + 'packs/../search/', 'https://pokecanow.com.example/cards/a/', SITE])
    await assert.rejects(access.readListed('pokecanow', [url], () => {}, {fetchImpl: () => assert.fail('asked')}), /未承認/);
  await assert.rejects(access.readListed('pokecanow', Array(151).fill(SITE + 'cards/a/'), () => {}, {fetchImpl: () => assert.fail('asked')}), /上限/);

  // The committed links: one card on each side, and every address allowed.
  const repo = path.join(__dirname, '..'), links = JSON.parse(fs.readFileSync(path.join(repo, now_.LINKS), 'utf8'));
  const values = Object.values(links.cards);
  assert.ok(values.length > 2000 && new Set(values).size === values.length && values.every(slug => /^[A-Za-z0-9_-]+$/.test(slug)));

  // Behind the scenes: no price, limit or candidate code reads the record.
  const allowed = new Set(['update_pokecanow_psa10.js', 'test_pokecanow_psa10.js', 'progress_watch.js']);
  const files = [...fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && !allowed.has(f)).map(f => path.join(__dirname, f)),
    ...fs.readdirSync(repo).filter(f => /\.(js|html)$/.test(f)).map(f => path.join(repo, f))];
  assert.deepEqual(files.filter(f => /pokecanow[-_](?:psa10|links)/.test(fs.readFileSync(f, 'utf8'))).map(f => path.basename(f)), ['new_pack_watch.js']);
  // The separate new-pack section shows the coarse step of sales alone (owner 2027-01-01): never the price, and it chooses no card by it.
  assert.deepEqual([...new Set(fs.readFileSync(path.join(__dirname, 'new_pack_watch.js'), 'utf8').match(/\bsale\[\d\]/g))].sort(), ['sale[2]', 'sale[3]']);
  fs.rmSync(root, {recursive: true, force: true});
  console.log('PASS pokecanow: 150 pages a day at most, exact links only, counts kept as steps, refusal is final, watched, used by no calculation');
})().catch(error => { console.error(error); process.exit(1); });
