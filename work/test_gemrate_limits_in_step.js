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
console.log('PASS GemRate publication: limits recomputed at the recorded instant and published together');