const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { build } = require('./build_daily_digest');
const { privateLeaks, priceLeaks } = require('./enforce_overseas_publication');

{ // Owner 12-29: best shop offer against the same day's PSA10 price, only cards that really trade (1万円以上・30日5件以上).
  const { buybackRatio, recentQuotes } = require('./build_market_trend');
  const quotes = new Map(), prices = new Map();
  for (let i = 0; i < 101; i++) {
    quotes.set('low|c' + i + '|k', 5000);
    quotes.set('high|c' + i + '|k', 8000 + i * 20);
    prices.set('c' + i, { price: 10000, trades30: 5 });
  }
  assert.deepEqual(buybackRatio(quotes, prices), { pct: 90, cards: 101 }, 'the best shop, middle card');
  quotes.set('high|cheap|k', 9999); prices.set('cheap', { price: 9999, trades30: 50 });
  quotes.set('high|quiet|k', 99999); prices.set('quiet', { price: 10000, trades30: 4 });
  quotes.set('high|unpriced|k', 99999);
  assert.deepEqual(buybackRatio(quotes, prices), { pct: 90, cards: 101 });
  prices.delete('c0'); prices.delete('c1');
  assert.equal(buybackRatio(quotes, prices), null, 'fewer than 100 cards say nothing about the market');
  assert.equal(buybackRatio(undefined, prices), null);
  // A shop that has not been read today keeps its newest list of the last three days; one that was read does not.
  const byDay = new Map([['2026-12-26', new Map([['d|x|k', 1]])], ['2026-12-27', new Map([['a|x|k', 2], ['b|x|k', 3]])],
    ['2026-12-28', new Map([['b|x|k', 4]])], ['2026-12-29', new Map([['c|x|k', 5], ['c|y|k', 6]])]]);
  byDay.get('2026-12-28').set('c|gone|k', 7);
  assert.deepEqual([...recentQuotes(byDay, '2026-12-29')], [['c|x|k', 5], ['c|y|k', 6], ['b|x|k', 4], ['a|x|k', 2]]);
}

{ // A day counted with another number of cards per submission is not compared: the candidates moved with the fee, not with the market.
  const { candidateTrend } = require('./build_market_trend');
  const states = new Map([['2026-12-22', { ids: { 'user-value': ['a', 'b'] } }], ['2026-12-29', { ids: { 'user-value': ['b', 'c', 'd'] } }]]);
  const value = batches => candidateTrend('2026-12-29', new Map(), states, undefined, batches).profiles['user-value'];
  assert.deepEqual(value(day => ({ 'user-value': day < '2026-12-29' ? 10 : 6 })), { label: 'バリュー', count: 3, delta: null, gained: null, lost: null, recounted: true, batch: 6 });
  assert.deepEqual(value(() => ({ 'user-value': 6 })), { label: 'バリュー', count: 3, delta: 1, gained: 2, lost: 1, batch: 6 });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'market-trend-'));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const write = (file, value) => {
  const to = path.join(root, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, JSON.stringify(value));
};
const dates = ['2026-08-16', '2026-08-31', '2026-10-31', '2026-11-02', '2026-11-09', '2026-11-16',
  '2026-11-23', '2026-11-25', '2026-11-30', '2026-12-01'];
const end = '2026-11-30', start = '2026-11-23';
const time = (date, hour = '08:00') => date + 'T' + hour + ':00Z';

const { overview } = require('./market_overview_fixture');
async function render(digest) {
  const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
  const elements = { meta: {}, list: {} };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: id => elements[id] },
    fetch: async url => {
      assert.match(url, /^\.\/data\/daily-digest\.json\?ts=/);
      return { ok: true, json: async () => digest };
    },
    URL,
  });
  await new Promise(setImmediate);
  assert.ok(elements.list.innerHTML, elements.meta.textContent);
  // The overview itself is drawn by market.html since 12-25; the headline line stays in the daily report.
  return elements.list.innerHTML + '<section id="market">' + overview(digest.market, digest.marketOutlook) + '</section>';
}

// Owner 12-22: idle cards must not hold the headline at 0%. 120 trading cards rise 3%; 300 idle or cheap cards stay put.
function testTradedMove() {
  const trend = require('./build_market_trend');
  const days = ['2026-12-01', '2026-12-07', '2026-12-08'], cards = {};
  const add = (id, price, trades, rise) => {
    cards[id] = days.map((date, i) => {
      const row = [date, 500, i === 2 ? price * rise : price];
      row[7] = trades;
      row[10] = [time(date), 'proof-' + id];
      return row;
    });
  };
  for (let i = 0; i < 120; i++) add('trade' + i, 20000, 5, 1.03);
  for (let i = 0; i < 150; i++) add('idle' + i, 20000, 4, 1);
  for (let i = 0; i < 150; i++) add('cheap' + i, 9999, 50, 1);
  write('traded/work/market_stability_history.json', { dates: days, cards });
  write('traded/data/card-catalog-completion.json', { cards: {} });
  const digest = trend.build(path.join(root, 'traded'), Date.parse(time(days[2])));
  const week = digest.periods[0];
  assert.deepEqual(week.traded, { compared: 120, medianPct: 3, upPct: 100, downPct: 0 });
  assert.equal(week.groups.all.medianPct, 0);
}

function testPriceIndex() {
  const trend = require('./build_market_trend');
  const dates = [1, 2, 3, 4, 5, 7, 8, 9].map(n => '2026-12-0' + n);
  const cards = {};
  for (let i = 0; i < 200; i++) {
    const price = i < 100 ? 4000 : 2000;
    cards['price' + i] = [2000, price, price / 2, price, price / 2, price * 2, price, price].map((p, j) => {
      const row = [dates[j], 500, p];
      row[10] = [time(dates[j]), i === 0 && j >= 3 ? 'different' : 'proof' + i];
      return row;
    });
  }
  write('index/work/market_stability_history.json', { dates, cards });
  write('index/data/card-catalog-completion.json', { cards: Object.fromEntries(
    Object.keys(cards).map(id => [id, { rd: '2026-01-01' }])) });
  const run = date => {
    const digest = trend.build(path.join(root, 'index'), Date.parse(time(date)));
    assert.equal(Object.hasOwn(digest, 'index'), false);
    return read('index/data/market-trend.json').days;
  };
  const prefix = run(dates[2]);
  const recovered = run(dates[5]);
  assert.equal(recovered.at(-1).asOf, dates[5], 'the recovered snapshot is a real observation');
  assert.equal(recovered.at(-1).day.compareDate, dates[4]);
  assert.equal(recovered.at(-1).day.groups.all.compared, 200);
  assert.equal(recovered.at(-1).index.all, null, 'a multiday return would change the daily index');
  const days = run(dates.at(-1));
  assert.equal(days[7].day.compareDate, dates[5]);
  assert.equal(days[7].index.all, 17.67767, 'the first new consecutive pair resumes the prior level');
  // Half double, half stay flat. One changed fingerprint leaves 199 pairs on 12/4.
  assert.equal(days[3].day.groups.all.compared, 199);
  assert.equal(days[5].stale, true);
  assert.equal(days[8].stale, true, 'a repeated snapshot is not a new observation');
  const expected = [100, 141.421356, 70.710678, null, 35.355339, null, null, 17.67767, null];
  for (const key of ['all', 'under10k', 'under18']) assert.deepEqual(days.map(d => d.index[key]), expected);
  assert(days.every(d => d.index.under30k === null));
  assert.deepEqual(days.slice(0, prefix.length), prefix);
  write('index/data/market-trend.json', { days: days.map(({ index, ...day }) => day) });
  assert.deepEqual(run(dates.at(-1)), days, 'rebuild all levels from local history without archived indices');
  assert.deepEqual(run(dates.at(-1)), days, 'rebuilding does not compound a second time');
}

async function test() {
  testTradedMove();
  testPriceIndex();
  const cards = {};
  for (let i = 0; i < 20; i++) {
    const endPrice = [9000, 10000, 30000, 100000][i] || 20000;
    const p = [1.14, 1.12, 1.04, 1.03, 0.93, i % 2 ? 0.94 : 0.92, 0.93, 0.93, 1, 1];
    cards['c' + i] = dates.map((d, j) => [d, 5000, Math.round(endPrice * p[j])]);
  }
  cards.flat = dates.map(d => [d, 4000, 15000]);
  // Starts and ends at the same price, but the value was different during the week.
  cards.cycle = dates.map(d => [d, 5000, d === '2026-11-25' ? 18000 : 20000]);
  write('work/market_stability_history.json', { dates, cards });
  write('data/card-catalog-completion.json', { cards: {
    c0: { rd: '2026-06-01' }, c1: { rd: '2026-05-30' },
    c2: { rd: '2025-05-30' }, c3: { rd: '2020-11-30' },
  }});
  write('work/release-evidence.json', { sets: { TEST: { date: '2026-12-05', checkedAt: '2026-11-29' } } });
  const receiptDates = ['2026-11-16', start, end];
  const listing = (id, observations) => ({identityKey: id, days: Object.fromEntries(
    receiptDates.map((date, i) => [date, observations(i)]))});
  const listings = {
    c0: listing('c0', i => [i, 2, 1, null, null, null]), // below ¥10,000
    c1: listing('c1', i => [i, 1, 0, i, 0, 1]),        // censored positive counts still qualify for stage 2
    c2: listing('c2', i => [null, null, null, i, 5, 1]), // raw listing alone qualifies
    c3: listing('c3', i => [i, 0, 1, null, null, null]),
  };
  const writeListings = () => write('work/mintore-listing-history/2026-11.json', {
    version: 1, source: 'MINTORE', receipts: receiptDates.map(d => [time(d)]), cards: listings,
  });
  writeListings();
  const quote = (date, price, extra = {}) => ({ price, identity: 'domestic', grade: 'PSA10', currency: 'JPY', observedAt: time(date), ...extra });
  write('work/buyback-price-observations.json', {shops: {
    a: {c0: {[start]: quote(start, 5000), [end]: quote(end, 5500)}},
    b: {c0: {[start]: quote(start, 1, {currency: 'USD'}), [end]: quote(end, 100000, {currency: 'USD'})}},
    c: {c0: {[start]: quote(start, 1), [end]: quote(end, 100000, {quarantined: true})}},
  }});
  write('work/candidate-daily-history.json', {days: [
    {date: start, settings: {v: 1}, rows: {a: [1], b: [1]}}, {date: end, settings: {v: 1}, rows: {b: [1], c: [1]}},
  ]});
  write('data/priority-search-profile-audit.json', {profiles: [{urlOnly: {id: 'formal'}}]});
  const run = (date, ids) => build(root, Date.parse(time(date)), () => [
    {id: 'user-priority', rows: ids.map(id => ({id, qualified: true}))},
    {id: 'user-value', rows: []},
  ]);
  run(start, ['a', 'b']);
  let digest = run(end, ['b', 'c', 'd']);
  digest = run(end, ['b', 'c']);
  const m = digest.market, history = read('data/market-trend.json');
  assert.equal(Object.hasOwn(m, 'index'), false);
  const at = date => history.days.find(row => row.date === date);
  assert.equal(history.days[0].date, '2026-08-16');
  assert.equal(history.days[0].day, undefined);
  assert.equal(history.days.at(-1).date, end);
  assert.equal(at('2026-08-19').asOf, '2026-08-16');
  assert.equal(at('2026-08-19').stale, true);
  assert.equal(at('2026-11-09').phase.key, 'decline');
  assert.equal(at('2026-11-16').phase.key, 'slowing');
  assert.equal(at(start).phase.key, 'bottom');
  assert.equal(m.phase.key, 'rebound');
  assert.deepEqual(m.weekly.changes.map(phase => phase.key), ['slowing', 'rebound']);
  assert.equal(m.weekly.startingPhase.key, 'bottom');
  assert.deepEqual(m.periods.map(o => o.days), [7, 30, 91]);
  assert.deepEqual(m.periods.map(o => o.compareDate), [start, '2026-10-31', '2026-08-31']);
  assert.deepEqual([m.day.days, m.day.targetDate, m.day.compareDate], [1, '2026-11-29', '2026-11-25']);
  assert.equal(m.day.groups.all.compared, 22);
  assert.equal(m.day.groups.stage2.compared, 2);
  for (const key of ['under6', 'under18', 'under72', 'atLeast72']) assert.equal(m.day.groups[key].compared, 1);
  assert.deepEqual(['under10k', 'under30k', 'under100k', 'atLeast100k'].map(key => m.day.groups[key].compared), [1, 19, 1, 1]);
  assert.deepEqual(read('data/daily-digest.json').market.day, m.day);
  const g = m.periods[0].groups;
  assert.equal(g.all.compared, 22);
  assert.equal(g.all.unchanged, 1);
  assert.equal(g.all.up, 20);
  assert.equal(g.stage2.compared, 2);
  for (const key of ['under6', 'under18', 'under72', 'atLeast72']) assert.equal(g[key].compared, 1);
  assert.deepEqual(['under10k', 'under30k', 'under100k', 'atLeast100k'].map(key => g[key].compared), [1, 19, 1, 1]);
  assert.deepEqual(m.candidates.profiles['user-priority'], { label: 'プライオリティ', count: 2, delta: 0, gained: 1, lost: 1 });
  assert.deepEqual(m.candidates.general, {count: 2, delta: 0, gained: 1, lost: 1});
  assert.deepEqual([m.buyback.medianPct, m.buyback.compared], [10, 1]);
  assert.equal(m.periods[0].raw.medianPct, 0);
  assert.ok(m.periods[0].raw.premiumDeltaPp > 0);
  assert.equal(at('2026-11-28').nextRelease, undefined);
  assert.deepEqual(m.nextRelease, {date: '2026-12-05', daysAway: 5});
  for (const data of [history, digest]) {
    assert.deepEqual(priceLeaks(data), []);
    assert.deepEqual(privateLeaks(data), []);
  }
  const html = await render(digest);
  // Owner 12-15: the 1日 line is no longer shown; the data keeps market.day, and with or without it the page is the same.
  assert.doesNotMatch(html, /<strong>1日（/);
  const old = { ...digest, market: { ...m } };
  delete old.market.day;
  assert.equal(await render(old), html);
  assert.match(html, /1週間のまとめ（11\/23 → 11\/30）/);
  assert.match(html, /プライオリティ 追加1件・外れ1件/);
  assert.match(html, /次の新弾 12\/5・あと5日/);
  assert.match(html, /段2/);
  // Owner 12-12: quick lines and the headline use the median of cards that moved, with the fall/rise shares.
  const all = m.periods[0].groups.all;
  const moved = Math.round(all.updatedMedianPct * 10) / 10;
  // Owner 12-13: shorter words (値動き／下がった／上がった) with a one-line note on what they mean.
  assert.match(html, new RegExp('<p class="market-quick"><strong>7日 値動き <span class="' + (moved < 0 ? 'down' : moved > 0 ? 'up' : '') + '">' + (moved > 0 ? '\\+' : '') + moved + '%</span></strong>( <span class="chip phase phase-[a-z]+">[^<]+</span>)?</p><div class="spread"'));
  // Owner 12-15: the phase name is a coloured chip on the 7日 line, in the headline and in the details.
  assert.equal(m.phase.key, 'rebound');
  const chip = '<span class="chip phase phase-rebound">反発</span>';
  assert.ok(html.includes('<p class="market-quick"><strong>7日') && html.match(/<p class="market-quick"><strong>7日[\s\S]*?<\/p>/)[0].includes(chip));
  assert.ok(html.match(/<li class="key"><b>相場<\/b>[\s\S]*?<\/li>/)[0].includes(chip));
  assert.ok(html.includes('<p>' + chip + '<strong>（11/30〜）</strong> '));
  const phaseChipFor = async (key, label) => {
    const copy = JSON.parse(JSON.stringify(digest));
    copy.market.phase = { ...copy.market.phase, key, label };
    return (await render(copy)).match(/<li class="key"><b>相場<\/b>[\s\S]*?(<span class="chip phase[^"]*">[^<]*<\/span>)/)[1];
  };
  assert.equal(await phaseChipFor('bottom', '下げ止まりの印'), '<span class="chip phase phase-bottom">下げ止まりの印</span>');
  assert.equal(await phaseChipFor('slowing', '下げが鈍化'), '<span class="chip phase phase-slowing">下げが鈍化</span>');
  assert.equal(await phaseChipFor('decline', '下げ続き'), '<span class="chip phase phase-decline">下げ続き</span>');
  assert.equal(await phaseChipFor('later', '<新しい局面>'), '<span class="chip phase">&lt;新しい局面&gt;</span>');
  // Owner 12-15: the fall/flat/rise shares are one coloured bar with whole-number words under it (colour is never the only signal).
  const down = Math.round(all.downPct), up = Math.round(all.upPct), flat = 100 - down - up;
  assert.ok(html.includes('<i class="fall" style="width:' + all.downPct + '%"></i><i class="flat" style="width:' + Math.max(0, 100 - all.downPct - all.upPct) + '%"></i><i class="rise" style="width:' + all.upPct + '%"></i>'));
  assert.ok(html.includes('<div class="spread-words"><span class="down">下がった ' + down + '%</span><span>横ばい ' + flat + '%</span><span class="up">上がった ' + up + '%</span></div>'));
  assert.equal(html.match(/<div class="spread"/g).length, m.periods.length);
  // The quick line itself no longer repeats the shares in words; they sit under the bar.
  assert.doesNotMatch(html.match(/<p class="market-quick"><strong>7日[\s\S]*?<\/p>/)[0], /下がった|上がった/);
  // Words round to whole numbers and add up to 100 (here 18.3 / 12.6 → 18 / 69 / 13).
  const spreadFor = async (downPct, upPct) => {
    const copy = JSON.parse(JSON.stringify(digest));
    Object.assign(copy.market.periods[0].groups.all, { downPct, upPct });
    return (await render(copy)).match(/<div class="spread-words">([\s\S]*?)<\/div>/)[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  };
  assert.equal(await spreadFor(18.3, 12.6), '下がった 18% 横ばい 69% 上がった 13%');
  assert.equal(await spreadFor(53.9, 27.9), '下がった 54% 横ばい 18% 上がった 28%');
  // Owner 12-14: each period also shows the same figure from the previous observation (here 11/25, not the day before).
  assert.equal(m.previous.asOf, '2026-11-25');
  assert.deepEqual(m.previous.periods.map(row => row.days), [7, 30, 91]);
  assert.equal(history.days.at(-1).previous, undefined);
  assert.deepEqual(read('data/daily-digest.json').market.previous, m.previous);
  // Owner 12-15: the change since then in points, from the rounded figures as shown (not the earlier figure itself).
  const tenth = n => Math.round(n * 10) / 10;
  const shift = tenth(tenth(all.updatedMedianPct) - tenth(m.previous.periods[0].updatedMedianPct));
  const shiftText = shift === 0 ? '変わらず' : '<span class="' + (shift < 0 ? 'down' : 'up') + '">' + (shift > 0 ? '+' : '') + shift + 'pt</span>';
  const market=html.match(/<section id="market".*?<\/section>/)[0];
  const [visible, explanation]=market.split('<summary>内訳</summary>');
  assert.doesNotMatch(visible, /11\/23比|から [^・]*pt|値動き＝/);
  assert.ok(explanation.includes('<p>7日（11/23比）（11/25から ' + shiftText + '）</p>'), shiftText);
  assert.doesNotMatch(html, /時点 <span/);
  const noPrevious = { ...digest, market: { ...m } };
  delete noPrevious.market.previous;
  assert.doesNotMatch(await render(noPrevious), /から <span|から 変わらず/);
  // Rounded as shown: -0.6% now and -0.74% before read as +0.1pt (−0.6 − −0.7), and equal figures read 変わらず.
  const moveFor = async (now, then) => {
    const copy = JSON.parse(JSON.stringify(digest));
    copy.market.periods[0].groups.all.updatedMedianPct = now;
    copy.market.previous.periods[0].updatedMedianPct = then;
    return (await render(copy)).match(/<p>7日（[^）]*）(（[^）]*）)<\/p>/)[1].replace(/<[^>]+>/g, '');
  };
  assert.equal(await moveFor(-0.6, -0.74), '（11/25から +0.1pt）');
  assert.equal(await moveFor(-2.5, -2.5), '（11/25から 変わらず）');
  assert.equal(await moveFor(-1.04, 0.3), '（11/25から -1.3pt）');
  assert.doesNotMatch(html, /値動き＝|棒＝/, 'explained in guide.html');
  assert.doesNotMatch(html, /動いたカード|下げ \d|上げ \d/);
  assert.match(html, new RegExp('<b>相場</b> <span class="flat">横ばい傾向</span>・7日の値動き <span class="(up|down|)">' + (moved > 0 ? '\\+' : '') + moved + '%</span>・'));
  // Owner 12-13: overall word. Here 7 days rose and 30 days fell, so the leans disagree: 横ばい.
  assert.match(html, /<p class="market-verdict"><strong>総合 <span class="flat">横ばい傾向<\/span><\/strong>（7日 上昇・30日 下落）<\/p>/);
  const verdictFor = async (week, month) => {
    const copy = JSON.parse(JSON.stringify(digest));
    Object.assign(copy.market.periods.find(p => p.days === 7).groups.all, week);
    Object.assign(copy.market.periods.find(p => p.days === 30).groups.all, month);
    return (await render(copy)).match(/<p class="market-verdict">(.*?)<\/p>/)[1].replace(/<[^>]+>/g, '');
  };
  const fall = {updatedMedianPct: -0.85, downPct: 18.9, upPct: 12.6}, rise = {updatedMedianPct: 1.2, downPct: 10, upPct: 20};
  const still = {updatedMedianPct: -0.3, downPct: 15, upPct: 12}, narrow = {updatedMedianPct: -2, downPct: 14, upPct: 12};
  assert.equal(await verdictFor(fall, {updatedMedianPct: -2.45, downPct: 36, upPct: 21.6}), '総合 下落傾向（7日 下落・30日 下落）');
  assert.equal(await verdictFor(still, fall), '総合 下落傾向（7日 横ばい・30日 下落）');
  assert.equal(await verdictFor(rise, still), '総合 上昇傾向（7日 上昇・30日 横ばい）');
  assert.equal(await verdictFor(narrow, still), '総合 横ばい傾向（7日 横ばい・30日 横ばい）');
  assert.doesNotMatch(html, /7日の中央値/);
  // Owner 12-22: with enough trading cards, every market line uses them; the change compares traded with traded.
  const trading = JSON.parse(JSON.stringify(digest));
  Object.assign(trading.market.periods[0], { traded: { compared: 100, medianPct: 0.9, upPct: 45, downPct: 15.5 } });
  Object.assign(trading.market.periods[1], { traded: { compared: 100, medianPct: -6.3, upPct: 23.9, downPct: 62.8 } });
  trading.market.previous.periods[0].traded = { compared: 100, medianPct: 1.2 };
  const tradingHtml = await render(trading);
  assert.match(tradingHtml, /<b>相場<\/b> <span class="flat">横ばい傾向<\/span>・7日の値動き（取引のあるカード） <span class="up">\+0\.9%<\/span>/);
  assert.match(tradingHtml, /<strong>7日 値動き <span class="up">\+0\.9%<\/span><\/strong>/);
  assert.match(tradingHtml, /下がった 16%<\/span><span>横ばい 39%<\/span><span class="up">上がった 45%/);
  assert.match(tradingHtml, /（11\/25から <span class="down">-0\.3pt<\/span>）/);
  assert.match(tradingHtml, /対象＝PSA10 1万円以上で30日に5件以上売れたカード（100枚）/);
  delete trading.market.previous.periods[0].traded;
  assert.doesNotMatch(await render(trading), /<p>7日（[^）]*）（11\/25から/, 'no change is shown against a different set of cards');
  trading.market.periods[0].traded.compared = 99;
  assert.match(await render(trading), /・7日の値動き <span/, 'too few trading cards: fall back');
  // Owner 12-12: links to the main site open in a new tab.
  for (const a of html.match(/<a [^>]*href="https?:[^>]*>/g) || []) assert.match(a, /target="_blank" rel="noopener"/, a);
  // More matched listings veto the provisional signal, even with the same prices.
  listings.c2.days[start][4] = 6;
  writeListings();
  const stale = run('2026-12-01', []);
  assert.equal(read('data/market-trend.json').days.find(row => row.date === start).phase.key, 'slowing');
  assert.equal(stale.market.stale, true);
  assert.match(await render(stale), /（11\/30 のデータ・更新遅れ）/);
  assert.deepEqual(stale.market.day, m.day);

  cards.c1.at(-1)[2] = 8000;
  cards.c2.at(-1)[2] = 33000;
  write('work/market_stability_history.json', { dates, cards });
  const next = run('2026-12-01', []);
  assert.equal(next.market.day.compareDate, end);
  assert.equal(next.market.day.compareDate, next.market.day.targetDate);
  const nextHtml = await render(next);
  assert.doesNotMatch(nextHtml, /<strong>1日（/);
  // The observation just before is the day before, so it reads 前日から.
  assert.equal(next.market.previous.asOf, end);
  assert.match(nextHtml, /<p>7日（[^）]+）（前日から (変わらず|<span class="(up|down)">[-+][0-9.]+pt<\/span>)）<\/p>/);
  // 12-17: the grading lines read like the price lines (one bold figure per line, change from the previous GemRate date, a bar).
  const grading = { asOf: '2026-12-14', cards: 922, week: 13498, monthWeek: 14837, pacePct: -9,
    submitted: { week: 16686, monthWeek: 18280, pacePct: -8.7 }, gemRate: { week: 80.9, month: 81.2 }, read: 'いつもの鑑定ペース' };
  const gradingHtml = await render({ ...next, market: { ...next.market, grading: { ...grading,
    trend: { short: { submitted: '横ばい', psa10: '横ばい', gemRate: '横ばい' } },
    mid: { cards: 675, since: '2026-10-31', days: 44, submitted: { recentWeek: 10802, longWeek: 12178, pacePct: -11.3 },
      psa10: { recentWeek: 8656, longWeek: 9722, pacePct: -11 }, gemRate: { recent: 80.1, long: 79.8 },
      labels: { submitted: '減少', psa10: '減少', gemRate: '横ばい' } }, long: { cards: 526, since: '2026-10-31', until: '2026-11-14', days: 14, provisional: true,
      submitted: { recentWeek: 8806, longWeek: 12448, pacePct: -29.3 }, psa10: { recentWeek: 7336, longWeek: 10232, pacePct: -28.3 },
      gemRate: { recent: 83.3, long: 82.2 }, labels: { submitted: '減少', psa10: '減少', gemRate: '横ばい' } },
    longReadyFrom: '2027-02-27', midRead: '中期・長期で PSA10 の伸びが鈍化（底の印の材料）' },
    previousGrading: { asOf: '2026-12-13', cards: 900, pacePct: -10.2, submittedPacePct: -8.7, gemRateWeek: 80.5 } } });
  // 12-17 利用者「シンプルに」：小さな表1つ（行＝提出・PSA10・PSA10率、列＝7日・短期・中期・長期）。
  assert.match(gradingHtml, /<strong>鑑定<\/strong> <small>世界・GemRate 922枚（対象増）・GemRateの更新 12\/14<\/small>/);
  assert.match(gradingHtml, /<tr><th scope="row">提出<small class="now">7日 \+16,686<\/small><\/th><td class="flat" title="[^"]*"><span class="t">→<\/span> -8\.7%<\/td><td class="up" title="[^"]*"><span class="t">↓<\/span> -11\.3%<\/td><td class="up" title="[^"]*"><span class="t">↓<\/span> -29\.3%<small class="prov">仮<\/small><\/td><td class="flow" title="10\/31〜11\/14 141\.4 → 30日 100 → 7日 91\.3（30日＝100）"><span><i style="height:24px"><\/i><i style="height:17px"><\/i><i class="now" style="height:15px"><\/i><\/span><\/td><\/tr>/);
  assert.match(gradingHtml, /<tr><th scope="row">PSA10<small class="now">7日 \+13,498<\/small><\/th><td class="flat" title="[^"]*"><span class="t">→<\/span> -9%<\/td><td class="up" title="[^"]*"><span class="t">↓<\/span> -11%<\/td>/);
  assert.match(gradingHtml, /<tr><th scope="row">PSA10率<small class="now">7日 80\.9%<\/small><\/th><td class="flat" title="[^"]*"><span class="t">→<\/span> -0\.3pt<\/td><td class="flat" title="[^"]*"><span class="t">→<\/span> \+0\.3pt<\/td>.*title="10\/31〜11\/14 82\.2% → 30日 81\.2% → 7日 80\.9%"/);
  const gradingFront=gradingHtml.match(/<section id="market"(.*?)<details/)[1];
  assert.match(gradingFront, /<span class="chip info">PSA10の伸び鈍化（底の印の材料）<\/span>/);
  assert.doesNotMatch(gradingFront, /色＝|値動き＝|参考：/);
  assert.match(gradingHtml, /参考：中期・長期で PSA10 の伸びが鈍化（底の印の材料）<\/p>/);
  assert.doesNotMatch(gradingHtml, /いつもの鑑定ペース/);
  assert.match(gradingHtml, /長期は仮＝30日÷10\/31〜11\/14/);
  assert.doesNotMatch(gradingHtml, /流れ＝左が古い|色＝/, 'explained in guide.html');
  assert.equal((gradingHtml.match(/class="flow"/g) || []).length, 3);
// Owner 12-23: this table was wider than a phone, so the page moved sideways while scrolling.
assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '../market.html'), 'utf8'),
  /@media \(max-width:480px\)\{[\s\S]*?\.grade-table td \.t\{display:block;/);
  assert.doesNotMatch(gradingHtml, /pace-bar|bar-row/);
  assert.match(gradingHtml, /title="7,336枚 と 10,232枚（1週あたり）・直近30日 と 10\/31〜11\/14・526枚"/);
  assert.doesNotMatch(gradingHtml, /trend-chips/);
  // Owner 12-22: one card's "+0.8%" needs a yardstick, so the middle and the quarter lines sit under the grading table.
  assert.doesNotMatch(gradingHtml, /growth-yardstick/, 'no yardstick without the comparison');
  const yardHtml = await render({ ...next, market: { ...next.market, grading, growthBaseline: { cards: 142, low: 1, median: 1.7, high: 2.5 } } });
  assert.match(yardHtml, /PSA10の増え方の目安（1か月）<\/strong>真ん中 .*?\+1\.7%.*?・.*?\+1%.*? 以下は少なめ・.*?\+2\.5%.*? 以上は多め<\/p>/);
  const sameDate = await render({ ...next, market: { ...next.market, grading, previousGrading: { asOf: '2026-12-14', cards: 922 } } });
  assert.doesNotMatch(sameDate, /対象増/, 'no note while the card set is unchanged');
  console.log('PASS market trend: historical dates, paired domestic metrics, phases, weekly digest and publication');
}

// 12-17: 全体の鑑定ペース（GemRate の同じ印刷の実測を合計・参考表示のみ）
(function gradingPaceTest() {
  const trend = require('./build_market_trend');
  const model = require('../gemrate-pop-model.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grading-pace-'));
  try {
    const cards = {}, population = {};
    // 120 cards: +70 PSA10 over the last 7 days, +210 over 30 days (weekly average 49) → pace about +43%.
    for (let i = 0; i < 120; i++) {
      const id = 'c' + i, row = ['k' + i, 1280, 1500, '2026-12-14', 'u'];
      cards[id] = row;
      population[id] = model.summarize(row, [['2026-11-14', 1070, 1280], ['2026-12-07', 1210, 1420], ['2026-12-14', 1280, 1500]]);
    }
    // A corrected (decreasing) card and a stale-only window are not counted.
    cards.fix = ['kf', 90, 120, '2026-12-14', 'u'];
    population.fix = model.summarize(cards.fix, [['2026-11-14', 100, 130], ['2026-12-07', 95, 125], ['2026-12-14', 90, 120]]);
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data/gemrate-reference-summary.json'), JSON.stringify({ source: 'GemRate', cards, population: { cards: population } }));
    const pace = trend.gradingPace(dir, Date.parse('2026-12-17T00:00:00Z'));
    assert.equal(pace.cards, 120);
    assert.equal(pace.week, 120 * 70);
    assert.equal(pace.monthWeek, 120 * 49);
    assert.equal(pace.pacePct, 42.9);
    assert.equal(pace.asOf, '2026-12-14');
    // All grades: +80 over 7 days, +220 over 30 days (weekly 51.3). PSA10 share of new grades 87.5% vs 95.5%.
    assert.deepEqual(pace.submitted, { week: 120 * 80, monthWeek: 6160, pacePct: 55.8 });
    assert.deepEqual(pace.gemRate, { week: 87.5, month: 95.5 });
    // 12-17 短期・中期の増加・減少・横ばい（枚数 ±10%・PSA10率 ±2pt）。記録が40日に満たないカードは中期に入れない。
    assert.deepEqual(pace.trend.short, { submitted: '増加', psa10: '増加', gemRate: '低下' });
    assert.equal(pace.mid, undefined, 'no mid-term line until 40 days of records');
    assert.deepEqual(trend.trendLabels(9.9, -10, 1.9), { submitted: '横ばい', psa10: '減少', gemRate: '横ばい' });
    const midDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grading-mid-'));
    try {
      const midCards = {}, midPopulation = {};
      for (let i = 0; i < 120; i++) {
        const id = 'm' + i, row = ['k' + i, 1280, 1500, '2026-12-14', 'u'];
        midCards[id] = row;
        midPopulation[id] = model.summarize(row, [['2026-10-20', 900, 1080], ['2026-11-14', 1070, 1280], ['2026-12-07', 1210, 1420], ['2026-12-14', 1280, 1500]]);
      }
      fs.mkdirSync(path.join(midDir, 'data'));
      fs.writeFileSync(path.join(midDir, 'data/gemrate-reference-summary.json'), JSON.stringify({ source: 'GemRate', cards: midCards, population: { cards: midPopulation } }));
      const withMid = trend.gradingPace(midDir, Date.parse('2026-12-17T00:00:00Z'));
      // 30日の1週 PSA10 5,880枚 vs 10/20〜55日の1週 5,804枚（+1.3%）。全等級 6,160 vs 6,415（−4%）。PSA10率 95.5% vs 90.5%。
      assert.deepEqual(withMid.mid, { cards: 120, since: '2026-10-20', days: 55,
        submitted: { recentWeek: 6160, longWeek: 6415, pacePct: -4 }, psa10: { recentWeek: 5880, longWeek: 5804, pacePct: 1.3 },
        gemRate: { recent: 95.5, long: 90.5 }, labels: { submitted: '横ばい', psa10: '横ばい', gemRate: '上昇' } });
      // 12-17 利用者「長期はデータ足りないなら今の時点でわかる量で」：200日窓が120日たまるまでは仮の長期
      // ＝直近30日の1週 と それより前（10/20〜11/14・25日）の1週。PSA10 170枚×7/25×120枚＝5,712。
      assert.deepEqual(withMid.long, { cards: 120, since: '2026-10-20', days: 25,
        submitted: { recentWeek: 6160, longWeek: 6720, pacePct: -8.3 }, psa10: { recentWeek: 5880, longWeek: 5712, pacePct: 2.9 },
        gemRate: { recent: 95.5, long: 85 }, labels: { submitted: '横ばい', psa10: '横ばい', gemRate: '上昇' }, provisional: true, until: '2026-11-14' });
      assert.equal(withMid.longReadyFrom, '2027-02-17');
      assert.equal(trend.midRead(withMid), null, '横ばいは表の → で足りるので文を出さない');
      for (const [id, row] of Object.entries(midCards)) midPopulation[id] = model.summarize(row, [['2026-07-01', 500, 600], ['2026-10-01', 800, 960],
        ['2026-11-14', 1070, 1280], ['2026-12-07', 1210, 1420], ['2026-12-14', 1280, 1500]]);
      fs.writeFileSync(path.join(midDir, 'data/gemrate-reference-summary.json'), JSON.stringify({ source: 'GemRate', cards: midCards, population: { cards: midPopulation } }));
      const withLong = trend.gradingPace(midDir, Date.parse('2026-12-17T00:00:00Z'));
      // 75日窓（10/1〜74日）の1週 PSA10 5,449枚 vs 200日窓（7/1〜166日）3,947枚＝+38%。
      assert.deepEqual(withLong.long, { cards: 120, since: '2026-07-01', days: 166,
        submitted: { recentWeek: 6130, longWeek: 4554, pacePct: 34.6 }, psa10: { recentWeek: 5449, longWeek: 3947, pacePct: 38 },
        gemRate: { recent: 88.9, long: 86.7 }, labels: { submitted: '増加', psa10: '増加', gemRate: '上昇' } });
      assert.equal(withLong.longReadyFrom, undefined);
      assert.equal(trend.midRead(withLong), '長期で PSA10 の伸びが加速（先の供給増に注意）');
      assert.equal(trend.midRead({ mid: { labels: { psa10: '減少' } } }), '中期で PSA10 の伸びが鈍化（底の印の材料）');
    } finally { fs.rmSync(midDir, { recursive: true, force: true }); }
    assert.equal(trend.gemRateRead(pace), 'PSA10 が取りにくくなっている：PSA10 の供給は増えにくい');
    assert.equal(trend.gemRateRead({ gemRate: { week: 81, month: 80 } }), null);
    assert.equal(trend.gemRateRead({ gemRate: { week: 83, month: 80 } }), 'PSA10 が取りやすくなっている：PSA10 の供給が増えやすい');
    assert.equal(trend.gradingPace(dir, Date.parse('2026-12-30T00:00:00Z')), null, 'stale GemRate observations are not summed');
    assert.equal(trend.gradingRead(pace, 'decline'), '鑑定が増えて相場は下げ：供給に押されている');
    assert.equal(trend.gradingRead(pace, 'rebound'), '鑑定が増えても相場は保っている：需要が強い');
    assert.equal(trend.gradingRead({ pacePct: -12 }, 'bottom'), '鑑定が減って下げが落ち着いている：底の印を後押し');
    assert.equal(trend.gradingRead({ pacePct: -12 }, 'decline'), '鑑定も値段も弱い：需要が弱っている');
    assert.equal(trend.gradingRead({ pacePct: -9 }, 'bottom'), 'いつもの鑑定ペース');
    assert.equal(trend.gradingPace(fs.mkdtempSync(path.join(os.tmpdir(), 'grading-none-')), Date.now()), null, 'no GemRate file, no line');
    assert.match(fs.readFileSync(path.join(__dirname, '../market.html'), 'utf8'), /var grading=gradingBlock\(m\.grading,m\.previousGrading\);/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();

test().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
