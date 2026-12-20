const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { FILE, SOURCE, frozenNote, payloadUnchangedIssues } = require('../market-source-freshness.mjs');
const { readFreshness, recordFreshness } = require('./record_market_source_freshness');
const model = require('../update-health-model');

const hour = 60 * 60 * 1000;
const firstSeenAt = '2026-12-18T12:55:35.577Z';
const atHour = hours => new Date(Date.parse(firstSeenAt) + hours * hour).toISOString();
const payloadHash = 'a'.repeat(64);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'market-source-freshness-'));
let [short, frozen] = [null, null];
try {
  fs.mkdirSync(path.join(root, 'data'));
  assert.equal(readFreshness(root), null);
  const initial = { version: 1, source: SOURCE, payloadHash, firstSeenAt, lastCheckedAt: firstSeenAt };
  recordFreshness(root, { payloadHash, observedAt: firstSeenAt });
  assert.deepEqual(readFreshness(root), initial);
  short = recordFreshness(root, { payloadHash, observedAt: atHour(23) });
  assert.deepEqual(readFreshness(root), { ...initial, lastCheckedAt: atHour(23) });
  frozen = recordFreshness(root, { payloadHash, observedAt: atHour(25) });
  assert.deepEqual(readFreshness(root), { ...initial, lastCheckedAt: atHour(25) });
  const newHash = 'b'.repeat(64);
  recordFreshness(root, { payloadHash: newHash, observedAt: atHour(26) });
  assert.deepEqual(readFreshness(root), { ...initial, payloadHash: newHash, firstSeenAt: atHour(26), lastCheckedAt: atHour(26) });
  assert.deepEqual(fs.readdirSync(path.join(root, 'data')), [path.basename(FILE)]);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

const now = hours => Date.parse(atHour(hours));
assert.deepEqual(payloadUnchangedIssues(null, now(26)), []);
assert.deepEqual(payloadUnchangedIssues(short, now(26)), []);
assert.equal(payloadUnchangedIssues({ ...frozen, lastCheckedAt: atHour(24) }, now(24)).length, 1);
assert.deepEqual(payloadUnchangedIssues(frozen, now(49)), []);
assert.deepEqual(payloadUnchangedIssues(frozen, now(24)), []);
const [issue] = payloadUnchangedIssues(frozen, now(26));
assert.equal(issue.key, 'source:toreca-souba:payload-unchanged');
assert.equal(issue.reason, 'みんなのトレカ相場：元データが12/18 21:55から更新なし（取得は正常・相場は古いまま）');
assert.equal(model.issueCategory(issue), '確認が必要');
assert.equal(frozenNote(short), '');
assert.equal(frozenNote(frozen), '相場は12/18時点（元サイトの更新停止中）');

async function bannerStatus(issues) {
  const banner = { hidden: true, dataset: {}, replaceChildren() {} };
  const current = new Date().toISOString();
  const snapshot = { sourceLastSuccessAt: current, monitoring: { lastSuccessAt: current }, issues };
  const document = { getElementById: () => banner, createElement: () => ({ style: {}, append() {} }) };
  const script = fs.readFileSync(path.join(__dirname, '../update-health-banner.js'), 'utf8');
  await vm.runInNewContext(script, { document, window: { UpdateHealthModel: model }, AbortSignal,
    fetch: async url => ({ ok: true, json: async () => url.startsWith('./data/') ? snapshot : { workflow_runs: [] } }),
  });
  return banner.dataset.status;
}

async function main() {
  assert.equal(await bannerStatus([issue]), 'unknown', 'the existing unknown style is yellow');
  assert.equal(await bannerStatus([issue, { key: 'monitor:workflow-failure', reason: '監視取得失敗' }]), 'alert');
  console.log('PASS market source receipt, confirmed 24h freeze, recent checks, JST note and caution banner');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
