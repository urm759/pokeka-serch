const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const stats = app.slice(app.indexOf('function compactStatsHtml('), app.indexOf('function compactCardName('));
const grid = stats.match(/<div class="card-stats"[\s\S]*?<\/div>/)[0];
const labels = ['PSA10現在相場', '価格変動（75日の最大下落）', '資金効率（年換算）', '平均買取倍率'];
assert.deepEqual([...grid.matchAll(/cell\("([^"]+)"/g)].map(match => match[1]), labels);
assert.doesNotMatch(grid, /<small>/);
assert.doesNotMatch(stats.match(/const cell = [^\n]+/)[0], /<small>|\bsub\b/);
assert.match(stats, /const keyLimits = threeLineLimits\(card\);/);
const cardTemplate = app.slice(app.indexOf('const row = { id: card.id, html:'), app.indexOf('<details class="card-more"'));
assert.match(cardTemplate, /\$\{compact\?\.profit/);
assert.match(cardTemplate, /look-price-lines[\s\S]*look-conclusion[\s\S]*\$\{compact\?\.stats[\s\S]*条件まで/);
assert.match(stats, /stats: [\s\S]*look-period-note/);
assert.match(app, /<h3>[^\n]+PSA10取得率 \$\{compact.rate\}/);
assert.match(stats, /aria-label="期待利益 .*利益率 /);
assert.match(stats, /class="card-extra-band"[^\n]+PSA9なら.*耐えられる下落.*最高買取.*PSA10の増え方/);

assert.match(app, /<details class="card-more"[\s\S]*?\$\{candidateAction\}[\s\S]*?\$\{compact\?\.notes[\s\S]*?presetTagsHtml[\s\S]*?overseas-links[\s\S]*?"<\/details>"/);
const notes = stats.match(/notes: `<ul[\s\S]+?<\/ul>`/)[0];
for (const label of ['30日平均比', '計算に使う値', '計算買値', '拘束', '基準', '75日平均', '4期間の資金効率', 'escapeHtml(periodWarning)']) {
  assert.ok(notes.includes(label), label);
}
// The period-mismatch note must use a variable that compactStatsHtml actually declares (12-11 live ReferenceError).
assert.ok(!/\$\{mismatch\}/.test(stats), 'notes must not reference the removed mismatch constant');
assert.match(stats, /const periodWarning = card\.forecastPeriodMismatch \?/);
assert.match(app, /const variant = JSON\.stringify\(\[state\.openCardDetails\.has\(card\.id\),state\.favorites\.has\(card\.id\),\s*state\.snkrUrlCache\[card\.id\],state\.actualResults\[card\.id\],state\.gradeObservations\[card\.id\],onBoundary,entryHeld,historyBoundary,margin,soldBasis,activeChallenge,challenge,state\.openCardMore\.has\(String\(card\.id\)\)/);
assert.match(css, /\.card-stats \{ display:grid; grid-template-columns:repeat\(4,minmax\(0,1fr\)\);/);
assert.match(css, /\.card-stats \{ grid-template-columns:repeat\(2,minmax\(0,1fr\)\); \}/);

const growth = app.slice(app.indexOf('function compactPsaGrowth('), app.indexOf('function compactStatsHtml('));
const model = require('../gemrate-pop-model');
const official = {f:'2026-10-30',w30:{s:'増加'}};
const row = ['ident',92,110,'2026-12-05','https://www.gemrate.com/item-details?grader=psa'];
const sample = model.summarize(row,[['2026-11-29',90,108],['2026-12-05',92,110]]);
const context = {
  window:{GemRatePopModel:model},uiDataManifest:{revision:'current'},
  gemRateReferenceRevision:'current',gemRateReferencePayload:{cards:{id:row},population:{cards:{id:sample}}},
  gemRateReferenceValue:(card, value)=>value?.[0]===card.identityKey ? value : null,
  psaGrowthSummary:()=>({label:'30日 増加'}),sourceAgeDays:()=>40,
};
const display = vm.runInNewContext(growth+'compactPsaGrowth',context);
const asOf = Date.parse('2026-12-08T05:30:00Z');
assert.equal(display({id:'id',identityKey:'ident',official},asOf),'GemRate 6日 +2枚（+2.2%）・12-05時点');
assert.equal(display({id:'other',official},asOf),'公式 10-30まで 30日 増加');
assert.equal(display({id:'other'},asOf),'記録なし');
context.sourceAgeDays=()=>2;
assert.equal(display({id:'id',identityKey:'ident',official},asOf),'公式 10-30まで 30日 増加');
assert.doesNotMatch(growth,/再取得待ち/);
assert.equal((app.match(/compactPsaGrowth\(/g)||[]).length,3,'POPの参考表示は計算経路で呼ばない');

console.log('PASS カードの数字、詳細、描画キャッシュ、PSA10の増え方');
