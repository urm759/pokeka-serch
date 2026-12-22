const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { capture } = require('./domestic_trade_evidence');
const { identity } = require('./psa10_observation_evidence');
const explorationMetrics = require('../exploration-metrics');

const app = fs.readFileSync('app.js', 'utf8');
const section = (start, end) => app.slice(app.indexOf(start), app.indexOf(end));
const getFetch = section('async function fetchJsonMaybe(', '\nasync function loadDeferredAudits(');
const getDisplay = section('function psa10Trade30Display(', '\nfunction psa10PeriodPanel(');
const day = 24 * 3600000;
const now = Date.parse('2026-11-30T00:00:00Z');
const observedAt = new Date(now - 3600000).toISOString();
const previousAt = new Date(now - 3 * day).toISOString();
const sourceUrl = 'https://source.example/cards';
const card = { id: 'card', identityKey: 'same-print', language: 'ja', snkPsa10Count: 1, snkPsa10Min: 1000 };
const source = fields => capture([card], new Map(fields ? [[card.id, fields]] : []), {
  observedAt, sourceUrl, payloadHash: 'test-receipt', completeCardList: true,
});

const context = vm.createContext({
  explorationMetrics, fmt: new Intl.NumberFormat('ja-JP'), escapeHtml: String, TextEncoder, crypto: crypto.webcrypto,
  Date: class extends Date { static now() { return now; } },
  state: { cardById: { [card.id]: card } },
});
vm.runInContext(section('function formatJstTimestamp(', 'function formatDuration(') + getDisplay, context);
const read = (receipt, summary, selected = card, at = now) => context.psa10Trade30Display(selected, receipt, summary, identity(selected), at);
function both(selected, trade, label, note) {
  for (const kind of ['activity', 'audit']) {
    const html = context.psa10Trade30Markup(selected, trade, kind);
    assert(html.includes(`<strong>${kind === 'audit' ? `${label} / ${label}` : label}</strong>`), html);
    assert(html.includes(note), html);
    assert(!html.includes('最終成約'), html);
  }
}

const zero = read(source({ p10tv30: 0 }));
both(card, zero, '0件', 'みんトレ集計・確認 2026-11-30');
assert.match(context.psa10Trade30Markup(card, zero, 'listing'), /出品最安の参考値・30日取引0件/);
assert.equal(context.psa10Trade30Markup({ ...card, snkPsa10Count: 2 }, zero, 'listing'), '');
const old = { tradeDemand: { sourceUrl, times: [previousAt], cards: { [card.id]: [null, 7, 0] } } };
both(card, read(source({ p10tv7: 0 })), '未取得', '原票に30日項目なし');
both(card, read(source(null)), '未取得', '一括原票にカードなし');
both(card, read(source({ p10tv30: 0 }), old, { ...card, identityReviewRequired: true }), '未取得', 'カード仕様の照合保留');
both(card, read(source({ p10tv30: 0 }), old, { ...card, identityKey: 'different' }), '未取得', 'カード仕様の照合保留');
both(card, read(source({ p10tv7: 0 }), old), '7件', '過去の集計（2026-11-27）');
both(card, read(source({ p10tv30: 0 }), old, card, now + 3 * day), '0件', '過去の集計（2026-11-30）');
both(card, read(source({ p10tv30: 12 }), old), '12件', 'みんトレ集計・確認 2026-11-30');
both(card, read(source({ p10tv30: null })), '未取得', '原票の30日件数が無効');
both(card, read(source({ p10tv30: 0 }), old, card, now - day), '未取得', '一括原票を確認できませんでした');
both(card, read(source({}), null, { ...card, p10tv30: 8 }), '未取得', '保存値 8件（確認根拠未取得）');
both(card, read(source({}), old, { ...card, p10tv30: 8 }), '7件', '保存値 8件（確認根拠未取得）');

async function testLoading() {
  const file = 'data/domestic-trade-source-audit.json';
  const text = JSON.stringify(source({ p10tv30: 0 }));
  const hash = crypto.createHash('sha256').update(text).digest('hex');
  const fields = ['activity', 'audit', 'listing'].map(psa10Trade30 => ({ dataset: { psa10Trade30 } }));
  const details = { dataset: { cardDetail: card.id }, querySelectorAll: () => fields };
  let requests = 0;
  vm.runInContext(getFetch, context);
  Object.assign(context, {
    uiDataManifest: { revision: 'test', hashes: { [file]: hash } }, uiFetchCache: new Map(), uiLoadMetrics: [],
    uiDataInvalid: false, loadedDataRevision: 0, window: {},
    performance: { now: () => 0, getEntriesByName: () => [] },
    failSearch: () => assert.fail('display-only loading must not stop search'),
    fetch: async url => {
      requests++;
      assert.equal(url, `./${file}?v=${hash}`);
      return { ok: true, text: async () => text };
    },
  });
  await Promise.all([context.loadPsa10Trade30Display(details), context.loadPsa10Trade30Display(details)]);
  assert.equal(requests, 1);
  assert.match(fields[0].innerHTML, /<strong>0件<\/strong>/);
  assert.match(fields[1].innerHTML, /<strong>0件 \/ 0件<\/strong>/);

  context.uiFetchCache.clear();
  context.fetch = async () => ({ ok: true, text: async () => text + ' ' });
  await context.loadPsa10Trade30Display(details);
  assert.match(fields[0].innerHTML, /<strong>未取得<\/strong>/);
  assert.match(fields[1].innerHTML, /原票を確認できませんでした/);
  assert.equal(context.loadedDataRevision, 0);
  assert.equal(context.uiDataInvalid, false);
  console.log('PASS PSA10 30-day detail labels, provenance, positive saved counts and isolated lazy loading');
}

testLoading().catch(error => { console.error(error); process.exitCode = 1; });
