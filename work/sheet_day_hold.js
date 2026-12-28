// Owner 2026-12-28「仕入れ中にカードが変わって画像保存しててもよくわからなくなる」: the quick table is worked out again every two
// hours, so while the owner walked the shops about half of its cards changed places. From 9:00 to 20:00 Japan time every
// digest carries the table's morning order, and the page keeps the cards in those places.
// Display only: lines, candidates and conditions stay the current ones, and no request is made.
const OPEN = 9, CLOSE = 20, HOUR = 3600000, DAY = 24 * HOUR;
const japan = at => new Date(at + 9 * HOUR).toISOString();
const highest = values => Math.max(...values.filter(Number.isFinite));
const best = row => highest([-1e9, ...(row.plans || []).map(plan => plan.stressAnnual)]);

// The next three follow sheetGroup, uncertain and the fold in digest.html; test_sheet_day_hold.js compares them with the page.
function group(row) {
  if (row.buyNow) return 'now';
  const asked = row.storeOnly && !row.storeOnly.soldOut ? row.storeOnly.price : null, price = row.shopNow?.price ?? asked ?? row.buy;
  const line = highest([0, ...(row.plans?.length ? row.plans : [row]).map(plan => plan.limits?.stress || 0)]);
  return !(price > 0) ? 'none' : line > 0 && price > line ? 'shop' : 'check';
}
const check = row => (row.risks || []).some(risk => risk === 'サイト判定は見送り' || risk === '条件から外れかけ（境目）');
const far = (row, warnings) => row.reach === false && !(row.cap > 0 && row.buy == null)
  && !(Number.isFinite(row.buy) && Number.isFinite(row.caution) && row.buy < row.caution) && !warnings?.[row.id]?.sell?.warning;

// previous: the digest before this one. The last one before 9:00 becomes the order of the day and is then handed on.
function build(previous, now = Date.now()) {
  const day = japan(now).slice(0, 10), open = Date.parse(day + 'T00:00:00+09:00') + OPEN * HOUR;
  if (now < open || now >= open + (CLOSE - OPEN) * HOUR) return null;
  if (previous?.storeSheet?.hold?.date === day) return previous.storeSheet.hold;
  const at = Date.parse(previous?.generatedAt), rows = previous?.storeSheet?.rows;
  if (!rows?.length || !(at < open) || !(open - at < DAY)) return null;
  return {date: day, at: previous.generatedAt, until: CLOSE, cards: rows.slice()
    .sort((a, b) => check(a) - check(b) || best(b) - best(a))
    .map(row => ({id: row.id, group: far(row, previous.cardWarnings) ? 'far' : group(row), ...(check(row) && {check: true}),
      ...(best(row) > -1e9 && {annual: Math.round(best(row) * 10) / 10}),
      lines: Object.fromEntries((row.plans || []).filter(plan => plan.limits?.stress > 0).map(plan => [plan.plan, plan.limits.stress]))}))};
}
module.exports = {build, OPEN, CLOSE};
