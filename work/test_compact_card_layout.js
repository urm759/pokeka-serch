const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");

// Summary first: verdict on the right of the name, four key numbers, then the long block folded.
assert.match(app, /<div class="headline-side">\s*\$\{compactVerdict\}/);
assert.match(app, /\$\{compactKeys\}\s*\$\{presetTagsHtml\}/);
for (const label of ["今の最安", "店舗基準の上限", "通販基準の上限", "ギリギリライン"]) {
  assert.ok(app.includes(`<span>${label}</span><strong>`) || app.includes(`<span>${label}</span><strong class=`), label);
}
// The key numbers reuse the same three lines as the GO block (display only).
assert.match(app, /const keyLimits = threeLineLimits\(card\);/);
// The long block sits inside the fold, and the fold closes after the overseas links.
assert.match(app, /<details class="card-more" data-card-more="[^`]*state\.openCardMore\.has/);
assert.match(app, /<details class="card-more"[\s\S]*?<div class="psa-decision-content">\s*\$\{candidateAction\}[\s\S]*?overseas-links[\s\S]*?"<\/details>"/);
// Open state survives re-render and is part of the markup cache key.
assert.match(app, /openCardMore: new Set\(\),/);
assert.match(app, /onBoundary,activeChallenge,challenge,state\.openCardMore\.has\(String\(card\.id\)\)\]\);/);
assert.match(app, /querySelectorAll\('\[data-card-more\]'\)/);
assert.ok(app.includes("'openCardMore'"), "openCardMore is not saved to URL/storage");
// Small image on the left, kept on the left on phones.
assert.match(css, /\.row\.card \{ grid-template-columns:96px minmax\(0,1fr\); \}/);
assert.match(css, /\.row\.card \{ grid-template-columns:70px minmax\(0,1fr\); \}/);
assert.match(css, /\.card-keys \{ display:grid; grid-template-columns:repeat\(4,minmax\(0,1fr\)\);/);

// Quick-analysis numbers stay visible (12-08 request): market, change, PSA growth, rate, profit, ROI,
// PSA9 loss, drop tolerance, efficiency, 4-period efficiency and buyback ratios.
assert.match(app, /\$\{compactStatsHtml\(card, chosenProfit, psa9Loss\)\}/);
for (const label of ["PSA10現在相場", "価格変動（75日）", "PSA10の増え方", "PSA10取得率", "期待利益", "利益率", "PSA9になったら", "耐えられる下落", "資金効率（年換算）", "4期間の資金効率", "最高買取倍率", "平均買取倍率"]) {
  assert.ok(app.includes(`\${cell("${label}"`), label);
}
assert.match(css, /\.card-stats \{ display:grid; grid-template-columns:repeat\(4,minmax\(0,1fr\)\);/);
assert.match(css, /\.card-stats \{ grid-template-columns:repeat\(2,minmax\(0,1fr\)\); \}/);

console.log("compact card layout tests passed");