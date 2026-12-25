'use strict';
// New GemRate references change PSA10 rates. The job that publishes them must publish the purchase limits recomputed with
// those rates in the same commit; otherwise main fails its own audit check, and with it every pull request and skipped refresh.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..'), read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const workflow = read('.github/workflows/gemrate-reference-publication.yml'), builder = read('work/build_purchase_limit_audit.js');
const at = text => { const i = workflow.indexOf(text); assert(i >= 0, 'missing: ' + text); return i; };
const order = ['gemrate_reference_checkpoint.js --apply', 'build_purchase_limit_audit.js --replay', 'node work/build_ui_data.js',
  'node work/test_purchase_limit_audit.js', 'git add ', 'publish_data_checkpoint.js "Publish received'].map(at);
assert.deepEqual(order, [...order].sort((a, b) => a - b), 'apply, recompute, check, then publish');
const add = workflow.slice(at('git add '), at('node work/publish_data_checkpoint.js')), written = [...builder.matchAll(/\bwrite\(\s*["'](work\/[^"']+)["']/g)].map(m => m[1]);
assert(written.length >= 5);
for (const file of written) assert(add.includes(file), 'the recomputed ' + file + ' must be published with the references');
assert.match(add, /git add data /);
// Replaying keeps the recorded instant, so prices do not look newer than they are.
assert.match(builder, /replayRecorded = Boolean\(process\.argv\?\.includes\('--verify'\) \|\| process\.argv\?\.includes\('--replay'\)\)/);
assert.match(builder, /recordedAudit = replayRecorded \? read\('data\/purchase-limit-model-audit\.json'/);
assert.match(builder, /if \(replayRecorded \|\| process\.env\.PURCHASE_AUDIT_AT\) globalThis\.Date = AuditEvaluationDate/);
// The digest shows those limits too: rebuild it after them, at its own recorded instant, and publish it in the same commit.
const digestSteps = ['build_purchase_limit_audit.js --replay', 'node work/build_daily_digest.js --replay', 'node work/test_digest_minimums.js',
  'git checkout -- data/daily-digest.json', 'git add '].map(at);
assert.deepEqual(digestSteps, [...digestSteps].sort((a, b) => a - b), 'limits, digest, digest check, then publish');
for (const file of ['work/challenge-tier-history.jsonl', 'work/user-profile-refresh-targets.json'])
  assert(add.includes(file), 'the digest also writes ' + file);
const step = workflow.slice(at('id: digest'), at('- name: Keep the published digest'));
assert.match(step, /continue-on-error: true/, 'a digest problem must not hold back the references');
assert.match(workflow, /if: steps\.digest\.outcome == 'failure'\n\s+run: \|\n\s+git checkout -- data\/daily-digest\.json/);
assert.match(workflow, /digest: \$\{\{ steps\.digest\.outcome \}\}/);
assert.match(workflow, /needs\.publish\.outputs\.digest == 'failure'[\s\S]*exit 1/, 'and it must not stay silent');
const digestBuilder = read('work/build_daily_digest.js');
assert.match(digestBuilder, /replay \? Date\.parse\(readJson\(path\.join\(root, 'data\/daily-digest\.json'\), \{\}\)\.generatedAt\) : Date\.now\(\)/);
console.log('PASS GemRate publication: limits and digest recomputed at the recorded instant and published together');