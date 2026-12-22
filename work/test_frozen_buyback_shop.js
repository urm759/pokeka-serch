'use strict';
// Owner 12-22: Homura stays frozen until the owner confirms that it buys PSA cards again: no requests, no warnings.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hold = require('./buyback_hold_review');
const monitor = require('./source_monitor');

const id = 'kaitori-homura-mail', other = 'bank';
const sources = JSON.parse(fs.readFileSync(path.join(__dirname, 'buyback-source-permissions.json'), 'utf8')).sources;
assert.match(sources[id].frozenSince, /^\d{4}-\d{2}-\d{2}$/);
for (const [shop, policy] of Object.entries(sources)) {
  if (policy.frozenSince) assert.ok(policy.acquisitionPausedFrom <= policy.frozenSince, shop + ': a frozen shop is never requested');
}

const now = Date.parse('2026-12-22T09:00:00Z'), old = '2026-11-21T00:25:13.543Z';
const held = {name:'店', reviewStatus:'count-drop-review', lastSuccess:old, lastAttempt:old, error:'形式変更: 取得0件。正常値保持'};
const summary = {shops:{[id]:held, [other]:held}, cards:{}};
assert.deepEqual([...new Set(hold.warnings(summary, {}, now, sources).map(row => row.shopId))], [other], 'only the frozen shop is silent');
assert.ok(hold.warnings(summary, {}, now).some(row => row.shopId === id), 'without the freeze it warns as before');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-shop-'));
try {
  for (const [file, value] of [['data/shop-buyback-summary.json', summary], ['work/buyback-source-permissions.json', {sources}],
    ['data/completion-outcomes.json', {}]]) {
    fs.mkdirSync(path.join(root, path.dirname(file)), {recursive:true});
    fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  }
  const {rows} = monitor.build(root, {}, {}, now, {savedOutcomes:true});
  assert.equal(rows['buyback:' + id].status, 'frozen');
  // watch_update_health.js turns these words into an alert.
  assert.doesNotMatch(rows['buyback:' + id].stopReason, /403|認証|形式|曖昧|failed|失敗|競合|sign.?in|log.?in|cloudflare/i);
  assert.equal(rows['buyback:' + other].status, 'failed');
  assert.equal(rows['buyback:' + other].stopReason, held.error);
} finally { fs.rmSync(root, {recursive:true, force:true}); }
console.log('frozen buyback shop: ok');
