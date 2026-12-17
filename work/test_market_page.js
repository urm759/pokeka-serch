'use strict';
// 12-17 利用者「全体相場を出たページで作ってグラフで推移を」→ market.html。
// 相場と鑑定の日別集計が日報からたどれ、公開ページがこの2ファイルだけを読むことを確かめる。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { build } = require('./build_market_grading_history');
const root = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'market.html'), 'utf8');
const digest = fs.readFileSync(path.join(root, 'digest.html'), 'utf8');

assert.match(digest, /<a href="\.\/market\.html">推移のグラフを見る →<\/a>/);
assert.match(page, /<meta name="robots" content="noindex, nofollow" \/>/);
assert.match(page, /<a href="\.\/digest\.html">← 日報に戻る<\/a>/);
const fetches = [...page.matchAll(/fetch\(\s*'([^']+)'/g)].map(m => m[1]);
assert.deepEqual(fetches, ['./data/market-trend.json?ts=', './data/market-grading-history.json?ts=']);
assert.doesNotMatch(page, /https?:\/\//, 'no external requests');
assert.doesNotMatch(page, /--loss|#b3261e/, 'red is for loss warnings only');

const files = require('./build_pages_site.js').collectFiles(root);
const list = files instanceof Set ? [...files] : Array.isArray(files) ? files : Object.keys(files);
assert(list.includes('market.html'), 'market.html is published through the digest link');
assert(list.includes('data/market-trend.json'), 'its data file is published');
assert(list.includes('data/market-grading-history.json'), 'daily grading aggregates are published');

// 描き方が頼る記録の形（days[].periods[].groups.all.updatedMedianPct など）が今のデータにある。
const trend = JSON.parse(fs.readFileSync(path.join(root, 'data/market-trend.json'), 'utf8').replace(/^﻿/, ''));
const last = trend.days.at(-1);
assert(Number.isFinite(last.periods[0].groups.all.updatedMedianPct));
assert(Number.isFinite(last.periods[0].groups.all.upPct));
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

async function render(rows) {
  const elements = { list: {}, meta: {} };
  const document = { getElementById: id => elements[id], querySelectorAll: () => [] };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document,
    fetch: async url => {
      if (url.startsWith(fetches[0])) return { ok: true, json: () => ({ days: [{ ...last, grading }] }) };
      assert(url.startsWith(fetches[1]));
      return { ok: rows !== null, json: () => ({ days: rows }) };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(elements.meta.textContent, /更新/);
  return elements.list.innerHTML.split('<h2>鑑定の推移（世界・GemRate）</h2>')[1];
}

(async () => {
  const html = await render([history.days[0], expected]);
  assert.match(html, /2日分/);
  assert.match(html, /aria-label="提出の週比"[\s\S]*?<circle [^>]*fill="var\(--up\)"/);
  assert.match(html, /aria-label="PSA10の週比"[\s\S]*?<circle [^>]*fill="var\(--down\)"/);
  assert.match(html, /aria-label="PSA10率"[\s\S]*?<circle [^>]*fill="var\(--down\)"/);
  assert.match(await render(null), /1日分[\s\S]*aria-label="PSA10率"/, 'fall back to the daily report');
  console.log('PASS market history page: daily grading archive, publication, charts and fallback');
})().catch(error => { console.error(error); process.exitCode = 1; });
