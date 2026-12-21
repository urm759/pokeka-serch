const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const stats = app.slice(app.indexOf('function compactStatsHtml('), app.indexOf('function compactCardName('));
const grid = stats.match(/<div class="card-stats"[\s\S]*?<\/div>/)[0];
const labels = ['PSA10現在相場', 'PSA10時利益／利益率', '75日最大下落', '平均買取倍率'];
assert.deepEqual([...grid.matchAll(/cell\("([^"]+)"/g)].map(match => match[1]), labels);
assert.match(grid, /PSA9推定価格.*PSA9価格/);
assert.doesNotMatch(grid, /<small>/);
assert.doesNotMatch(stats.match(/const cell = [^\n]+/)[0], /<small>|\bsub\b/);
assert.match(stats, /const keyLimits = threeLineLimits\(card\);/);
const cardTemplate = app.slice(app.indexOf('const row = { id: card.id, html:'), app.indexOf('<details class="card-more"'));
assert.match(cardTemplate, /class="content">\s*\$\{cardStats\.comparison\}\s*<div class="headline">/);
assert.match(cardTemplate, /look-conclusion[^\n]+conclusion[^\n]*\n[^\n]*look-price-lines[^\n]+compact.difference[\s\S]*\$\{compact\?\.stats[\s\S]*条件まで/);
assert.match(stats, /extraStats: [\s\S]*card-missing-stats">未取得：\$\{missing.join/);
assert.match(cardTemplate, /lookWarningMarkup\(buyWarnings, card.id, compact\?\.periodWarning\)/);
assert.match(stats, /aria-label="仕入れの比較"/);
assert.match(stats, /class="card-extra-band"[^\n]+最高買取.*PSA10の増え方/);
assert.match(cardTemplate, /look-stock-note\$\{[^\n]+escapeHtml\(psa9Loss.line\)/);

assert.match(app, /<details class="card-more"[\s\S]*?\$\{candidateAction\}[\s\S]*?\$\{compact\?\.notes[\s\S]*?presetTagsHtml[\s\S]*?overseas-links[\s\S]*?"<\/details>"/);
const notes = stats.match(/notes: `<ul[\s\S]+?<\/ul>`/)[0];
for (const label of ['30日平均比', '計算買値', '拘束', '基準', '75日平均', '4期間の資金効率', 'psa9Loss.detail', 'psa9Loss.retry']) {
  assert.ok(notes.includes(label), label);
}
assert.equal([...app.matchAll(/escapeHtml\(periodWarning\)/g)].length, 1);
// The period-mismatch note must use a variable that compactStatsHtml actually declares (12-11 live ReferenceError).
assert.ok(!/\$\{mismatch\}/.test(stats), 'notes must not reference the removed mismatch constant');
assert.match(stats, /const periodWarning = card\.forecastPeriodMismatch \?/);
assert.match(app, /const variant = JSON\.stringify\(\[state\.openCardDetails\.has\(card\.id\),state\.favorites\.has\(card\.id\),\s*state\.snkrUrlCache\[card\.id\],state\.actualResults\[card\.id\],state\.gradeObservations\[card\.id\],onBoundary,entryHeld,historyBoundary,margin,soldBasis,activeChallenge,challenge,state\.openCardMore\.has\(String\(card\.id\)\)/);
assert.match(css, /\.card-stats \{ display:grid; grid-template-columns:repeat\(4,minmax\(0,1fr\)\);/);
assert.match(css, /\.card-stats \{ grid-template-columns:repeat\(8,minmax\(0,1fr\)\); \}/);
assert.match(css, /\.card-stats \{ grid-template-columns:repeat\(2,minmax\(0,1fr\)\); \}/);

const drawStats = vm.runInNewContext(stats + 'compactStatsHtml', {
  fmt: new Intl.NumberFormat('ja-JP'), state: { dropGuard: 'off' },
  explorationMetrics: { observation: () => ({}), periodEfficiencyAverage: () => ({}), observationPeriods: [] },
  signedExpectedMoney: value => Number.isFinite(value) ? { className: 'neutral', text: '¥0' } : { className: 'value-unavailable', text: '算出不可' },
  numericTone: () => 'neutral', cardEfficiency: card => ({ annual: card.annual }),
  cardBuybackSupport: () => ({}), threeLineLimits: () => ({}),
  psa9GuideView: () => ({ measurementType: 'estimate' }), compactPsaGrowth: () => '記録なし', escapeHtml: String,
});
const missingStats = drawStats({ id: 'missing', psaTx30d: 0 }, {}, null);
assert.deepEqual([...missingStats.stats.matchAll(/<span>(.*?)<\/span>/g)].map(match => match[1]), ['PSA10現在相場']);
assert.match(missingStats.extraStats, /PSA9推定価格.*PSA10時採算.*平均買取倍率/);
assert.equal([...missingStats.comparison.matchAll(/<dd class="value-unavailable">—<\/dd>/g)].length, 7);
assert.doesNotMatch(missingStats.extraStats, /期待利益|資金効率|年換算|耐えられる下落|30日取引数/);
const zeroStats = drawStats({ id: 'zero', annual: 0, p10tv30: 0, psaTx30d: 0 }, {
  psa10Profit: 0, psa10Roi: 0, assumedRate: 0.8, economics: { expectedProfit: 0, expectedRoi: 0 },
}, null);
assert.deepEqual([...zeroStats.comparison.matchAll(/<dt>(.*?)<\/dt>/g)].map(match => match[1]), [
  '期待利益', '期待利益率', '期待資金効率（年換算）', 'PSA10率（計算に使う率）', 'ギリギリライン', '耐えられる下落', 'PSA10の30日取引数',
]);
assert.deepEqual([...zeroStats.comparison.matchAll(/<dd[^>]*>(.*?)<\/dd>/g)].map(match => match[1]), ['¥0', '0.0%', '0.0%', '80.0%', '—', '—', '0件']);
assert.match(zeroStats.stats, /PSA10時利益／利益率[\s\S]*¥0[\s\S]*0.0%/);
assert.doesNotMatch(zeroStats.extraStats, /PSA10時採算|年換算/);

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
