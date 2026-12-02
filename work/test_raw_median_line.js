const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const start = app.indexOf('function rawMedianLineHtml(');
assert(start > 0, 'rawMedianLineHtml exists');
const source = app.slice(start, app.indexOf('\nfunction ', start + 1));
let efficiency = null;
const context = vm.createContext({
  state: { calculationBuyMode: 'median' },
  cardEfficiency: () => efficiency,
  escapeHtml: value => String(value),
});
const money = value => Number.isFinite(value) && value >= 0 ? `¥${Number(value).toLocaleString('en-US')}` : '算出不可';
vm.runInContext(source + '\nglobalThis.rawLine=rawMedianLineHtml;', context);
context.line = (card, reference, freshnessLabel, compact) => context.rawLine(card, reference, freshnessLabel, compact, money);
const fresh = (value, extra = {}) => ({ value, count: 2, independent: 2, reasons: [], warnings: [], historicalValue: value, ...extra });
const freshness = { label: '新鮮' };

// Same as the calculation buy: dropped in the list, one short line in the details.
efficiency = { purchasePrice: 15900, singleShop: null };
assert.equal(context.line({}, fresh(15900), freshness, true), '');
assert.match(context.line({}, fresh(15900), freshness, false), /中央値＝計算買値と同じ（新鮮2元／独立2店）/);
assert.doesNotMatch(context.line({}, fresh(15900), freshness, false), /<b/);

// Median unavailable but the calculation uses the one fresh shop (oneShopBuy).
efficiency = { purchasePrice: 9800, singleShop: { source: '晴れる屋2', price: 9800 } };
const single = fresh(null, { count: 1, independent: 1 });
for (const compact of [true, false]) {
  const html = context.line({}, single, freshness, compact);
  assert.match(html, /中央値は出せません（新鮮な店が1店だけ）→ 計算買値はその店の値段 ¥9,800/);
  assert.doesNotMatch(html, /算出不可/);
}

// Different numbers, no single-shop price, or another buy mode: the full median line stays.
efficiency = { purchasePrice: 14000, singleShop: null };
assert.match(context.line({}, fresh(15900), freshness, true), /素体参考相場・中央値 <b>¥15,900<\/b>/);
efficiency = { purchasePrice: null, singleShop: null };
assert.match(context.line({}, fresh(null), freshness, false), /算出不可/);
context.state.calculationBuyMode = 'store';
efficiency = { purchasePrice: 15900, singleShop: null };
assert.match(context.line({}, fresh(15900), freshness, true), /素体参考相場・中央値 <b>¥15,900<\/b>/);
assert.match(context.line({}, fresh(15900), freshness, false), /元の価格集計・鮮度/);
console.log('PASS raw median line is hidden or shortened only when it repeats the calculation buy price');
