const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { correction } = require('../settings-disclosure');
assert.equal(correction(600, 600, 300, 9000), 300);
assert.equal(correction(600, 800, 300, 9000), 500);
assert.equal(correction(600, 400, 300, 9000), 100);
assert.equal(correction(600, 200, 300, 9000), 0);
assert.equal(correction(600, 900, 300, 500), 500);
assert.equal(correction(NaN, 900, 300, 500), null);
const root = path.join(__dirname, '..');
const js = fs.readFileSync(path.join(root, 'settings-disclosure.js'), 'utf8');
assert(js.includes("details.closest('.search-settings')"));
assert(js.includes("pending !== current"));
assert(js.includes("'wheel', cancel") && js.includes("'touchmove', cancel"));
assert(!/appendChild|prepend|\.open\s*=|fetch\(/.test(js));
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
assert(css.includes('.advanced-filters[open]>summary::after'));
assert(!/\.advanced-filters\[open\][^{]*\{[^}]*order\s*:/.test(css));
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert(html.includes('settings-disclosure.js'));
assert.match(html, /<details id="searchSettingsDisclosure" class="search-settings-disclosure">/);
assert.match(html, /href="#searchSettingsDisclosure">検索条件へ/);
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const source = app.slice(app.indexOf('function usualConditionMatch('), app.indexOf('function renderUsualConditions('));
const match = require('node:vm').runInNewContext(source + 'usualConditionMatch');
const profiles = require('./digest-user-profiles.json').map(p => ({id:p.id,params:new URL(p.url).searchParams}));
// Owner 2026-12-29: each plan is its own submission, and the fixed 3,950 yen is shared by the cards in it. Since バリュー
// reopened on 2026-10-30 it held 5.9 cards on average and プライオリティ 2.8.
assert.deepEqual(Object.fromEntries(profiles.map(p => [p.id, p.params.get('batch')])), {'user-priority': '3', 'user-value': '6'});
for (const plan of profiles) {
  const urlParams = new URLSearchParams(plan.params);
  urlParams.set('card','pk-2704');
  assert.equal(match(urlParams,profiles).profile.id,plan.id);
  assert.equal(match(urlParams,profiles).different.length,0);
  urlParams.set('purchaseMin','999999');
  assert.equal(match(urlParams,profiles).different.join(','),'purchaseMin');
}
console.log('PASS 条件の折りたたみ、スクロール位置、保存した条件との照合');
