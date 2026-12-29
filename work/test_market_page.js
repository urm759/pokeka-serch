'use strict';
// 12-17 利用者「全体相場を出たページで作ってグラフで推移を」→ market.html。
// 公開対象と画面の動作を、保存済みの記録だけで確かめる。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { build } = require('./build_market_grading_history');
const root = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'market.html'), 'utf8');
const digest = fs.readFileSync(path.join(root, 'digest.html'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const guide = fs.readFileSync(path.join(root, 'guide.html'), 'utf8');
for (const [file, html] of [['digest', digest], ['market', page], ['index', index], ['guide', guide]]) {
  const menu = html.match(/<main[^>]*>\s*<nav class="page-switch"[^>]*>(.*?)<\/nav>/)[1];
  const links = [...menu.matchAll(/<a href="\.\/(\w+)\.html"( aria-current="page")?>([^<]+)<\/a>/g)];
  assert.deepEqual(links.map(m => [m[1], m[3]]), [['digest', '日報'], ['market', '相場の推移'], ['index', 'カード検索'], ['store', '店で入力'], ['guide', '見方']]);
  assert.deepEqual(links.filter(m => m[2]).map(m => m[1]), [file]);
}

assert.match(digest, /<a href="\.\/market\.html">相場の推移 →<\/a><\/li>/, 'the headline line leads here');
{ // Owner 12-25: the overview moved here; the few parts the daily headline still needs must stay the same text in both pages.
  const lf = text => text.replace(/\r\n/g, '\n'), shared = lf(page).split('// market-shared:')[1].split('// market-shared-end')[0];
  for (const name of ['phaseChip', 'tradedMove', 'marketMove', 'marketLean', 'marketVerdict']) {
    const body = shared.match(new RegExp('^  function ' + name + '\\([\\s\\S]*?(?:^  \\}|\\}$)', 'm'))[0];
    assert(lf(digest).includes(body), name + ' differs between digest.html and market.html');
  }
  assert.doesNotMatch(digest, /function (marketHtml|outlookParts)\(/, 'one copy of the overview');
}
assert.match(page, /<meta name="robots" content="noindex, nofollow" \/>/);
assert.match(page, /<a href="\.\/digest\.html">← 日報に戻る<\/a>/);
const fetches = [...page.matchAll(/fetch\(\s*'([^']+)'/g)].map(m => m[1]);
assert.deepEqual(fetches, ['./data/market-trend.json?ts=', './data/market-grading-history.json?ts=', './data/bottom-watch-history.json?ts=', './data/market-sales-history.json?ts=', './data/daily-digest.json?ts=']);
assert.doesNotMatch(page, /https?:\/\//, 'no external requests');
assert.doesNotMatch(page, /--loss|#b3261e/, 'red is for loss warnings only');

const files = require('./build_pages_site.js').collectFiles(root);
const list = files instanceof Set ? [...files] : Array.isArray(files) ? files : Object.keys(files);
assert(list.includes('market.html'), 'market.html is published through the digest link');
assert(list.includes('data/market-trend.json'), 'its data file is published');
assert(list.includes('data/market-grading-history.json'), 'daily grading aggregates are published');
assert(list.includes('data/bottom-watch-history.json'), 'bottom-watch archive is published');
assert(list.includes('data/market-sales-history.json'), 'daily sales totals are published');
assert(!list.includes('work/psa10-trade-observations.json') && !list.some(f => f.startsWith('work/mintore-listing-history/')));

// 描き方が頼る記録の形（days[].periods[].groups.all.updatedMedianPct など）が今のデータにある。
const trend = JSON.parse(fs.readFileSync(path.join(root, 'data/market-trend.json'), 'utf8').replace(/^﻿/, ''));
const last = trend.days.at(-1);
assert(Number.isFinite(last.periods[0].groups.all.updatedMedianPct));
assert(Number.isFinite(last.periods[0].groups.all.upPct));
assert.equal(trend.days[0].index.all, 100);
for (const row of trend.days) {
  assert.deepEqual(Object.keys(row.index), Object.keys(trend.groups));
  for (const [key, value] of Object.entries(row.index)) {
    assert(value === null || (Number.isFinite(value) && value > 0));
    if (row.stale || (row.day && (row.day.compareDate !== row.day.targetDate || row.day.groups[key].compared < 200))) {
      assert.equal(value, null);
    }
  }
}
const history = JSON.parse(fs.readFileSync(path.join(root, 'data/market-grading-history.json'), 'utf8'));
assert(history.days.some(r => r.date < '2026-12-17'), 'includes eligible dates before the daily archive');
const dates = history.days.map(r => r.date);
assert.deepEqual(dates, [...new Set(dates)].sort());
for (const row of history.days) {
  assert.deepEqual(Object.keys(row).sort(), ['cards', 'date', 'gemRate', 'psa10', 'submitted']);
  assert.deepEqual(Object.keys(row.gemRate).sort(), ['long', 'recent']);
  assert(Number.isInteger(row.cards) && row.cards >= 100);
  for (const metric of [row.submitted, row.psa10]) {
    assert.deepEqual(Object.keys(metric), ['pacePct']);
    assert(Number.isFinite(metric.pacePct));
  }
  assert(Object.values(row.gemRate).every(Number.isFinite));
}

const grading = { cards: 150, submitted: { pacePct: -10 }, pacePct: 10, gemRate: { week: 82, month: 80 } };
const expected = { date: '2026-12-17', cards: 150, submitted: { pacePct: -10 }, psa10: { pacePct: 10 },
  gemRate: { recent: 82, long: 80 } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grading-daily-test-'));
try {
  fs.mkdirSync(path.join(dir, 'data'));
  const previous = history.days[0];
  fs.writeFileSync(path.join(dir, 'data/market-grading-history.json'), JSON.stringify({ days: [previous] }));
  const update = (date, value) => {
    fs.writeFileSync(path.join(dir, 'data/market-trend.json'), JSON.stringify({ days: [{ date, grading: value }] }));
    return build(dir).days;
  };
  assert.deepEqual(update(expected.date, grading), [previous, expected]);
  assert.deepEqual(update(expected.date, { ...grading, cards: 151 }), [previous, { ...expected, cards: 151 }]);
  assert.deepEqual(update('2026-12-18', null), [previous, { ...expected, cards: 151 }]);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

const bottom = JSON.parse(fs.readFileSync(path.join(root, 'data/bottom-watch-history.json'), 'utf8'));
const sales = require('../data/market-sales-history.json');
async function render(rows, market = { groups: trend.groups, days: [{ ...last, grading }] }, watch = bottom, salesHistory = sales, daily = null) {
  const elements = { list: { querySelector: () => ({ focus() {} }) }, meta: {} };
  const document = {
    getElementById: id => elements[id] ||= {},
    querySelector: () => ({ setAttribute() {} }),
    querySelectorAll: () => [...elements.list.innerHTML.matchAll(/data-chart="(c\d+)"/g)].map(m => ({
      getAttribute: () => m[1],
      addEventListener(type, fn) { if (type === 'pointerdown') elements[m[1] + '-touch'] = fn; },
      querySelector: () => ({ getBoundingClientRect: () => ({ left: 0, width: 340 }) }),
    })),
  };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document,
    fetch: async url => {
      const i = fetches.findIndex(prefix => url.startsWith(prefix));
      assert(i >= 0);
      const payload = [market, rows && { days: rows }, watch, salesHistory, daily][i];
      return { ok: !!payload, json: () => payload };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(elements.meta.textContent, /更新/);
  return elements;
}

function section(elements, id) {
  return elements.list.innerHTML.split('<section id="' + id + '">')[1].split('</section>')[0];
}
function latest(elements, id) {
  const chartId = section(elements, id).match(/data-chart="(c\d+)"/)[1];
  return elements[chartId + '-read'].innerHTML.replace(/<[^>]+>/g, '');
}

(async () => {
  const html = section(await render([history.days[0], expected]), 'grading');
  assert.match(html, /2日分/);
  assert.match(html, /aria-label="提出の週比"[\s\S]*?<circle [^>]*fill="var\(--up\)"/);
  assert.match(html, /aria-label="PSA10の週比"[\s\S]*?<circle [^>]*fill="var\(--down\)"/);
  assert.match(html, /aria-label="PSA10率"[\s\S]*?<circle [^>]*fill="var\(--down\)"/);
  // Owner 12-25: the overview from the daily report is the first section here; without that file the charts still show.
  const daily = JSON.parse(fs.readFileSync(path.join(root, 'data/daily-digest.json'), 'utf8'));
  const moved = await render([expected], undefined, bottom, sales, daily);
  assert(moved.list.innerHTML.indexOf('<section id="market">') < moved.list.innerHTML.indexOf('<section id="phase">'));
  assert.match(section(moved, 'market'), /いまの全体相場（\d+\/\d+）[\s\S]*<strong>7日 /);
  assert.doesNotMatch((await render([expected])).list.innerHTML, /<section id="market">/);
  const fallback = await render(null, undefined, null);
  assert.match(section(fallback, 'grading'), /1日分[\s\S]*aria-label="PSA10率"/, 'fall back to the daily report');
  assert.match(section(fallback, 'bottom-watch'), /まだ記録がありません/);

  const view = await render(history.days, trend);
  const contents = view.list.innerHTML;
  const prices = section(view, 'price-trend');
  const levels = trend.days.filter(d => Number.isFinite(d.index.all));
  assert(prices.includes('・' + levels.length + '日分'));
  assert.match(prices, /aria-label="相場の水準（最初の日＝100）".*aria-label="値動きの推移"/);
  assert.doesNotMatch(prices, /水準＝|<details/, 'explained in guide.html');
  assert(latest(view, 'price-trend').endsWith('水準 ' + levels.at(-1).index.all.toFixed(1)));
  const sample = { groups: trend.groups, days: [100, 100.8, null, 96.3].map((all, i) => ({
    ...last, date: '2026-08-' + (19 + i), index: { all, stage2: [100, 90, 95, 101][i] },
  })) };
  const chart = await render([], sample);
  const price = section(chart, 'price-trend');
  assert.match(price, /今 96\.3（最高 100\.8・8\/20 から −4\.5%）/);
  assert.equal((price.split('</svg>')[0].match(/<path /g) || []).length, 1);
  assert.equal(price.match(/<path d="([^"]+)"/)[1].replace(/[^ML]/g, ''), 'MLM');
  chart[price.match(/data-chart="(c\d+)"/)[1] + '-touch']({ clientX: 133 });
  assert.match(latest(chart, 'price-trend'), /8\/20.*水準 100\.8$/);
  chart.list.onclick({ target: { closest: selector => selector.includes('[data-group]') ? {
    hasAttribute: () => true, getAttribute: name => name === 'data-group' ? 'stage2' : 'false',
  } : null } });
  assert.match(section(chart, 'price-trend'), /今 101\.0（最高 101\.0・8\/22 から 0\.0%）/);
  assert.match(latest(chart, 'price-trend'), /水準 101\.0$/);
  const stale = await render([], { ...sample, days: sample.days.slice(0, 3) });
  assert.match(section(stale, 'price-trend'), /8\/20時点 100\.8/);
  const noIndex = await render([], { groups: trend.groups, days: [{ ...last, index: undefined }] });
  assert.match(section(noIndex, 'price-trend'), /まだ記録がありません。.*aria-label="値動きの推移"/);
  const expectedRoles = {
    phase: '仕入れどきの目安',
    'price-trend': '高騰・下落の向き',
    'weekly-movement': '値動きの広がり',
    'group-comparison': '強い価格帯・弱い価格帯',
    'daily-movement': '急な上げ下げの合図',
    'bottom-watch': '価格帯ごとの底打ち',
    sales: '品薄か売れ残りか',
    buyback: '店の強気・弱気',
    candidates: '買える候補の多さ',
    grading: '新しい PSA10 の量',
    direction: '7日・30日・91日前との比べ',
    raw: '仕入れ値の流れ',
  };
  for (const [id, role] of Object.entries(expectedRoles)) {
    const badges = [...section(view, id).matchAll(/<span class="chart-role">([^<]*)<\/span>/g)];
    assert.deepEqual(badges.map(badge => badge[1]), [role], id);
  }
  const targets = [...contents.matchAll(/<(?:section|div) id="([^"]+)"(?: class="chart-heading")?><(?:div class="chart-heading"><)?h[23]>/g)].map(m => m[1]);
  const toc = contents.match(/<nav id="market-toc"[^>]*>(.*?)<\/nav>/)[1];
  assert.deepEqual([...toc.matchAll(/href="#([^"]+)"/g)].map(m => m[1]), targets);
  assert.equal(new Set(targets).size, targets.length);
  assert.equal((contents.match(/href="#market-toc">↑目次/g) || []).length, targets.length);
  assert.equal(targets.length, (contents.match(/<h[23]>/g) || []).length);
  // 利用者 12-29：全体相場・PSA10・素体の3つに分ける。目次も同じ順。
  assert.deepEqual([...contents.matchAll(/<p class="part"[^>]*>([^<]*)<\/p>|<section id="([^"]+)"/g)].map(m => m[1] || m[2]).filter(v => v !== 'market'),
    ['direction', '全体相場', 'phase', 'sales', 'candidates', 'PSA10', 'price-trend', 'weekly-movement', 'buyback', 'grading', '素体', 'raw', 'group-comparison', 'daily-movement', 'bottom-watch']);
  assert.deepEqual([...toc.matchAll(/<b class="toc-part">([^<]*)</g)].map(m => m[1]), ['全体相場', 'PSA10', '素体']);
  assert.deepEqual(targets.slice(targets.indexOf('sales'), targets.indexOf('candidates')),
    ['sales', 'sales-counts', 'sales-stock', ...(sales.days.some(d => d.flow) ? ['sales-flow'] : [])]);
  assert.deepEqual(targets.slice(targets.indexOf('raw'), targets.indexOf('group-comparison')), ['raw', 'raw-price', 'raw-listings']);
  // よく見るグラフは開いたまま、ときどき見るものは「ほかのグラフ」に畳む。
  const folded = contents.slice(contents.indexOf('id="more-charts"'));
  assert(contents.includes('id="more-charts"><summary>ほかのグラフ（' + (folded.match(/<section /g) || []).length + '）</summary>'));
  for (const id of ['group-comparison', 'daily-movement', 'bottom-watch']) assert(folded.includes('id="' + id + '"'), id);
  for (const id of ['phase', 'price-trend', 'weekly-movement', 'sales', 'buyback', 'candidates', 'grading']) assert(!folded.includes('<section id="' + id + '"'), id);
  assert.match(contents, /<details class="fold" id="toc-fold"><summary>目次<\/summary><nav id="market-toc"/);
  // 目盛りは 1・2・5 の倍数。
  for (const chart of contents.match(/<svg [\s\S]*?<\/svg>/g)) {
    const ticks = [...chart.matchAll(/text-anchor="end">([^<]*)<\/text>/g)].map(m => m[1]).filter(v => !v.includes('/'))
      .map(v => Number(v.replace(/[+,%]|pt|日|件|枚/g, '').replace('千', 'e3')));
    assert(ticks.length >= 1 && ticks.length <= 6 && ticks.every(Number.isFinite), JSON.stringify(ticks));
    if (ticks.length > 1) assert.match(Math.abs(ticks[1] - ticks[0]).toExponential(6), /^[125]\.0*e/, JSON.stringify(ticks));
  }
  assert.doesNotMatch(section(view, 'sales'), /再売買を含む|<details/);
  const salesNow = sales.days.at(-1);
  function checkSales(row) {
    const text = latest(view, 'sales');
    assert.doesNotMatch(section(view, 'sales'), /指数|100とした/, 'the lines are plain counts');
    assert(text.includes('出品 ' + row.listings.toLocaleString('ja-JP') + '件'));
    assert(text.includes('売れた数（7日） ' + row.sold7.toLocaleString('ja-JP') + '件'));
    assert(text.includes('対象 ' + row.cards.toLocaleString('ja-JP') + '種'));
  }
  checkSales(salesNow);
  view.list.onclick({ target: { closest: selector => selector.includes('[data-sales-group]') ? {
    hasAttribute: name => name === 'data-sales-group', getAttribute: name => name === 'data-sales-group' ? 'under30k' : 'false',
  } : null } });
  checkSales(salesNow.groups.under30k);
  assert.match(section(view, 'sales'), /data-sales-group="under30k" aria-pressed="true"/);
  const stockDays = [['01', 10], ['02', 10], ['04', 10], ['08', 9], ['09', 11], ['10', 12], ['11', 10.1]];
  const salesPage = await render([], undefined, null, { days: stockDays.map(([date, stock]) => ({
    date: '2026-12-' + date, listings: stock * 10, sold7: 70, cards: 5, daysOfStock: stock,
  })) });
  const stockHtml = section(salesPage, 'sales');
  assert.match(stockHtml, /→ 横ばい<\/span><small>7日前 10\.0日分 → 今 10\.1日分</);
  assert.deepEqual([...stockHtml.matchAll(/<circle [^>]*fill="var\(--(flat|up|down)\)"/g)].map(m => m[1]),
    ['flat', 'flat', 'flat', 'up', 'down', 'down', 'flat'], '12-10 has no record seven days before and is read against 12-02, as in the table above');
  assert.match(section(await render([], undefined, null, null), 'sales'), /まだ記録がありません/);

  // 利用者 12-28「グラフごとに上昇傾向？下落傾向？横ばい？みたいな評価がほしい」：どのグラフのすぐ上にも評価が1つある（局面と全体相場はそれ自体が判定）。
  for (const [name, html] of Object.entries({ contents })) {
    const parts = html.split('<div class="chart" ').slice(0, -1);
    parts.forEach((part, i) => assert.match(i ? part.split('</svg>').at(-1) : part, /<p class="trend">/, name + ' chart ' + (i + 1) + ' has a verdict'));
  }
  assert.doesNotMatch(contents, /undefined|NaN/);
  assert.doesNotMatch(section(view, 'sales'), /text-anchor="end">\+/, 'days and counts carry no plus sign');
  const chips = html => [...html.matchAll(/<p class="trend">(?:<b>([^<]*)<\/b>)?<span class="chip trend-(\w+)">([^<]*)<\/span>(?:<small>([^<]*)<\/small>)?/g)].map(m => m.slice(1).filter(v => v !== undefined).join('|'));
  { // 件数は「今日と同じカードにそろえた数」。合計は増えていても、同じカードで減っていれば減少傾向。色は値段への向き。
    const row = (day, listings, sold7, same) => ({ date: '2026-12-' + day, cards: 5, listings, sold7, daysOfStock: null, same });
    const page = await render([], undefined, null, { days: [row('21', 900, 100, { cards: 4, listings: 1100, sold7: 100 }), row('28', 1000, 110, { cards: 5, listings: 1000, sold7: 110 })] });
    const html = section(page, 'sales');
    assert.deepEqual(chips(html), ['総合|up|↑ 値上がりしやすい|7日で 出品 -9.1%・売れた数 +10%', 'up|↓ 品薄に向かう|7日前 77.0日分 → 今 63.6日分']);
    assert.match(html, /text-anchor="end">0<\/text>/, 'counts start at zero, so heights compare');
    const sales2 = async (listings, sold7) => chips(section(await render([], undefined, null, { days: [row('21', 1000, 100, null), row('28', listings, sold7, null)] }), 'sales')).map(c => c.split('|').slice(-2)[0]);
    assert.deepEqual(await sales2(1100, 90), ['↓ 値下がりしやすい', '↑ 売れ残りが増える']);
    assert.deepEqual(await sales2(1200, 120), ['→ 横ばい', '→ 横ばい'], 'both grew alike');
    const alone = await render([], undefined, null, { days: [row('28', 1000, 110, null)] });
    assert.match(section(alone, 'sales'), /まだ比べられません/);
  }
  { // 利用者 12-29「新規出品と成約が逆転したら合図」：成約1件あたりの新規出品。1より上は出品が多い＝値下がり側の色。
    const flow = (day, sold, fresh) => ({ date: '2026-12-' + day, cards: 40, listings: 1000, sold7: sold, daysOfStock: null, same: null, flow: fresh === null ? null : { cards: 40, sold, fresh } });
    const read = async (...days) => section(await render([], undefined, null, { days }), 'sales').split('id="sales-flow"')[1];
    const html = await read(flow('21', 700, 595), flow('28', 700, 840));
    assert.deepEqual(chips(html), ['down|出品のほうが多い|7日前 0.85 → 今 1.20（1日 新規120・成約100）']);
    assert.match(html, /stroke-dasharray="3 3"/, 'the turning point 1.0 is drawn');
    assert.deepEqual([...html.matchAll(/<circle [^>]*fill="var\(--(flat|up|down)\)"/g)].map(m => m[1]), ['up', 'down']);
    assert.deepEqual(chips(await read(flow('28', 700, 630))), ['up|成約のほうが多い|今 0.90（1日 新規90・成約100）']);
    assert.deepEqual(chips(await read(flow('28', 700, 700))).map(c => c.split('|')[1]), ['つり合い']);
    assert.match((await read(flow('21', 700, 700), flow('28', 10, null))), /まだ比べられません/, 'an unknown newest day is not judged from an old one');
    assert.equal(await read(flow('28', 700, null)), undefined, 'no figure, no empty chart');
  }
  { // これまでの向き：3つの分類 × 7日・30日・91日。下のグラフと同じ数字・同じ基準で決める。
    const shift = n => new Date(Date.parse('2026-12-28') - n * 864e5).toISOString().slice(0, 10);
    const stock = (n, listings) => ({ date: shift(n), cards: 5, listings, sold7: 700, same: null, daysOfStock: listings / 100 });
    const rawDay = (n, raw, listings) => ({ date: shift(n), cards: 300, raw, psa10: 100, ...(listings && { listings, psaListings: listings === 960 ? 2100 : 2000, listed: 900 }) });
    const period = (days, pct, up, down) => ({ days, compareDate: '2026-11-01', targetDate: '2026-11-01', groups: {}, traded: { compared: 500, medianPct: pct, upPct: up, downPct: down } });
    const market = { groups: { all: '全体' }, days: [{ ...last, date: shift(0), periods: [period(7, 2.4, 52, 14), period(30, 0, 46, 45), period(91, -6, 20, 60)] }] };
    const page = await render([], market, null, { days: [stock(30, 1000), stock(7, 1200), stock(0, 1050)],
      raw: [rawDay(91, 100), rawDay(30, 95.1, 1000), rawDay(7, 95.4, 1000), rawDay(0, 95, 960)] });
    const cells = [...section(page, 'direction').matchAll(/<td(?: class="wait")?>(?:<span class="chip trend-(\w+)">([^<]*)<\/span><small class="now">)?([^<]*)/g)].map(m => m.slice(1).filter(Boolean).join('|'));
    assert.deepEqual(cells, ['up|↑ 上昇|+14.3%', 'flat|→ 横ばい|-4.8%', '記録待ち',
      'up|↑ 上昇|+2.4%', 'flat|→ 横ばい|0%', 'down|↓ 下落|-6%',
      'flat|→ 横ばい|-0.4%', 'flat|→ 横ばい|-0.1%', 'up|↓ 下落|-5%'], 'raw cards are the cost: cheaper is green');
    assert.deepEqual(chips(section(page, 'raw')), ['総合|flat|→ 横ばい|下の線の PSA10÷素体 7日 +0.4%・30日 +0.1%', '総合|down|↑ 増加傾向|PSA10÷素体 7日 +9.4%（素体 -4%・PSA10 +5%）'], 'the figure is that of the two lines drawn, not of the table above (+2.4%)');
    const falling = await render([], market, null, { days: [], raw: [rawDay(30, 100), rawDay(7, 99), rawDay(0, 97)] });
    assert.deepEqual(chips(section(falling, 'raw')), ['総合|up|↑ 上昇傾向|下の線の PSA10÷素体 7日 +2.1%・30日 +3.1%']);
    const calm = structuredClone(market);
    for (const p of calm.days[0].periods) Object.assign(p.traded, { medianPct: 0, upPct: 40, downPct: 40 });
    const slide = await render([], calm, null, { days: [], raw: [rawDay(30, 100, 1000), rawDay(7, 99, 1000), rawDay(0, 97, 900)] });
    assert.deepEqual(chips(section(slide, 'raw')), ['総合|up|↑ 上昇傾向|下の線の PSA10÷素体 7日 +2.1%・30日 +3.1%', '総合|down|↑ 増加傾向|PSA10÷素体 7日 +11.1%（素体 -10%・PSA10 0%）']);
    const dearer = await render([], calm, null, { days: [], raw: [rawDay(30, 100, 1000), rawDay(7, 100, 1000), rawDay(0, 105, 1100)] });
    assert.deepEqual(chips(section(dearer, 'raw')), ['総合|down|↓ 下落傾向|下の線の PSA10÷素体 7日 -4.8%・30日 -4.8%', '総合|up|↓ 減少傾向|PSA10÷素体 7日 -9.1%（素体 +10%・PSA10 0%）']);
    assert.match(section(dearer, 'direction'), /素体[\s\S]*trend-down">↑ 上昇/);
    const none = await render([], market, null, { days: [] });
    assert.doesNotMatch(none.list.innerHTML, /id="raw"|toc-part">素体/, 'no empty part');
    assert.match(section(none, 'direction'), /素体[\s\S]*記録待ち/);
  }
  { // 買取倍率：7日で1.5ポイント以上動いたら向きを出す。記録のない間は値動きだけ。
    const at = (date, pct) => ({ ...last, date, buyback: { asOf: date, compareDate: '2026-12-01', compared: 9, medianPct: 1.8 }, buybackRatio: pct ? { pct, cards: 450 } : undefined });
    const read = async (...days) => section(await render([], { groups: trend.groups, days }), 'buyback');
    const verdict = async (a, b) => chips(await read(at('2026-12-21', a), at('2026-12-28', b)))[0];
    assert.equal(await verdict(98.7, 96.6), 'down|↓ 下落傾向|7日前 98.7% → 今 96.6%');
    assert.equal(await verdict(96, 97.5), 'up|↑ 上昇傾向|7日前 96.0% → 今 97.5%');
    assert.equal(await verdict(98.7, 97.6), 'flat|→ 横ばい|7日前 98.7% → 今 97.6%');
    const without = await read(at('2026-12-21'), at('2026-12-28'));
    assert.doesNotMatch(without, /買取倍率/);
    assert.deepEqual(chips(without), ['up|↑ 上昇傾向|7日前から +1.8%']);
  }
  { // 値段の評価は、上のまとめ・日報の見出しと同じ判定（マーケット全体は売れているカード）。
    const day = (d, t7, t30, all) => ({ ...last, date: d, index: { all: 100 }, periods: [[7, t7], [30, t30]].map(([days, m]) => ({ days, targetDate: d, compareDate: '2026-12-01',
      groups: { all: { compared: 500, updatedMedianPct: all, upPct: 5, downPct: 5 } }, traded: { compared: 500, medianPct: m, upPct: m > 0 ? 50 : 10, downPct: m > 0 ? 10 : 50 } })) });
    const verdicts = async (...a) => chips(section(await render([], { groups: { all: '全体' }, days: [day('2026-12-28', ...a)] }), 'price-trend')).at(-1);
    assert.equal(await verdicts(2.8, 0.6, 0), 'up|↑ 上昇傾向|7日 +2.8%・30日 +0.6%');
    assert.equal(await verdicts(-3, -8, 0), 'down|↓ 下落傾向|7日 -3%・30日 -8%');
    assert.equal(await verdicts(3, -8, 0), 'flat|→ 横ばい|7日 +3%・30日 -8%');
  }
  { // 鑑定は、減るほど値段の上げ要因。
    const rows = [[-12, 12], [3, 3]].map(([submitted, psa10], i) => ({ date: '2026-12-1' + i, cards: 100, submitted: { pacePct: submitted }, psa10: { pacePct: psa10 }, gemRate: { recent: 80, long: 83 } }));
    assert.deepEqual(chips(section(await render(rows.slice(0, 1)), 'grading')).map(c => c.split('|').slice(0, 2).join('|')), ['up|↓ 減少傾向', 'down|↑ 増加傾向', 'up|↓ 下がっている']);
    assert.deepEqual(chips(section(await render(rows), 'grading')).map(c => c.split('|')[1]), ['→ 横ばい', '→ 横ばい', '↓ 下がっている']);
  }
  { // 枚数の少ない候補は、1枚の出入りだけでは動いたことにしない。
    const at = (d, a, b) => ({ ...last, date: d, candidates: { profiles: { 'user-priority': { count: a }, 'user-value': { count: b } } } });
    const html = section(await render([], { groups: trend.groups, days: [at('2026-12-21', 7, 10), at('2026-12-28', 8, 21)] }), 'candidates');
    assert.deepEqual(chips(html), ['プライオリティ|flat|→ 横ばい|7日で +1枚（今 8枚）', 'バリュー|flat|↑ 増加傾向|7日で +11枚（今 21枚）']);
    // 鑑定費を割る枚数を変えた日より前とは比べない。7日たてばまた比べる。
    const on = (d, count, batch) => ({ ...last, date: d, candidates: { profiles: { 'user-priority': { count, batch }, 'user-value': { count, batch } } } });
    const counts = async (...days) => section(await render([], { groups: trend.groups, days }), 'candidates');
    const fresh = await counts(on('2026-12-22', 20, 10), on('2026-12-28', 20, 10), on('2026-12-29', 9, 3));
    assert.deepEqual(chips(fresh), ['プライオリティ|flat|まだ比べられません', 'バリュー|flat|まだ比べられません']);
    assert.match(fresh, /12\/29 に鑑定費の計算を変えたので、7日たつまで比べません/);
    const week = await counts(on('2026-12-28', 20, 10), on('2026-12-29', 9, 3), on('2027-01-05', 12, 3));
    assert.equal(chips(week)[0], 'プライオリティ|flat|↑ 増加傾向|7日で +3枚（今 12枚）'); assert.doesNotMatch(week, /計算を変えた/);
  }

  const pct = v => (v > 0 ? '+' : '') + Math.round(v * 10) / 10 + '%';
  function compare(keys) {
    const rows = trend.days.filter(d => keys.some(k => Number.isFinite(d.periods?.[1]?.groups?.[k]?.updatedMedianPct)));
    const chart = section(view, 'group-comparison');
    assert(chart.includes('・' + rows.length + '日分'));
    assert.equal((chart.match(/<path /g) || []).length, keys.length);
    for (const k of keys) {
      const v = rows.at(-1).periods[1].groups[k].updatedMedianPct;
      assert(latest(view, 'group-comparison').includes(trend.groups[k] + ' ' + pct(v)));
    }
  }
  compare(['under10k', 'under30k', 'under100k', 'atLeast100k']);
  view.list.onclick({ target: { closest: selector => selector.includes('[data-comparison]') ? {
    hasAttribute: () => false, getAttribute: name => name === 'data-comparison' ? 'age' : 'false',
  } : null } });
  compare(['under18', 'under72', 'atLeast72']);
  assert.match(section(view, 'group-comparison'), /data-comparison="age" aria-pressed="true"/);

  const moves = section(view, 'daily-movement');
  const zero = Number(moves.match(/y1="([\d.]+)" y2="[\d.]+" stroke="var\(--muted\)" stroke-width="1" stroke-dasharray/)[1]);
  for (const [key, color] of [['upPct', 'up'], ['downPct', 'down']]) {
    const bars = [...moves.matchAll(/<rect [^>]*y="([\d.]+)" width="[\d.]+" height="([\d.]+)" fill="var\(--(up|down)\)"/g)].filter(m => m[3] === color);
    const days = trend.days.filter(d => Number.isFinite(d.day?.groups?.all?.[key]));
    assert.equal(bars.length, days.length);
    assert(bars.some(m => +m[2] > 0));
    assert(bars.every(m => Math.abs(+m[1] + (color === 'up' ? +m[2] : 0) - zero) < 0.1));
    assert(latest(view, 'daily-movement').includes((color === 'up' ? '上がった ' : '下がった ') + days.at(-1).day.groups.all[key] + '%'));
  }
  // 1日だけ飛び出た日は目盛りの外として三角を付け、値は触ると出る。
  const spike = structuredClone(trend), spikeDays = spike.days.filter(d => Number.isFinite(d.day?.groups?.all?.upPct));
  for (const d of spikeDays) { d.day.groups.all.upPct = 5; d.day.groups.all.downPct = 5; }
  assert.doesNotMatch(section(await render([], spike), 'daily-movement'), /<polygon/);
  spikeDays.at(-1).day.groups.all.upPct = 60;
  const spiked = await render([], spike);
  assert.equal((section(spiked, 'daily-movement').match(/<polygon/g) || []).length, 1);
  assert(latest(spiked, 'daily-movement').includes('上がった 60%'));

  // 移動した列、0枚の日、以前の履歴（プラン列なし）も表示できる。
  const plans = { columns: ['plan', 'cap'], days: [
    { date: '2026-12-15', cards: {} },
    { date: '2026-12-17', cards: { a: ['user-priority', 10], b: ['user-priority', 8], c: ['user-value', 15] } },
  ] };
  const split = await render([], undefined, plans);
  assert.match(section(split, 'bottom-watch'), /2日分/);
  assert.match(latest(split, 'bottom-watch'), /合計 3枚.*プライオリティ 2枚.*バリュー 1枚$/);
  const withRetired = structuredClone(plans);
  withRetired.days.at(-1).cards.retired = ['user-xp', 20];
  const active = await render([], undefined, withRetired);
  assert.match(latest(active, 'bottom-watch'), /合計 3枚.*プライオリティ 2枚.*バリュー 1枚$/);
  assert.doesNotMatch(section(active, 'bottom-watch'), /\bXP\b/);
  const totalOnly = await render([], undefined, { days: plans.days });
  assert.match(latest(totalOnly, 'bottom-watch'), /合計 3枚$/);
  const empty = await render([], undefined, { ...plans, days: plans.days.slice(0, 1) });
  assert.match(latest(empty, 'bottom-watch'), /合計 0枚/);
  console.log('PASS market charts, group switch, signed bars, plan counts, navigation, publication and fallbacks');
})().catch(error => { console.error(error); process.exitCode = 1; });
