// Two shops rarely differ much on the same card, so many large gaps mean one of them is being misread, not cheap:
// 2026-12-07 to 12-24 晴れる屋2 recorded 状態D prices as 状態A and nothing said so. The market price is no
// yardstick here (it runs high on cards that hardly trade). Warning only; prices are not changed.
const SHOPS = [['晴れる屋2', 'hareruya2'], ['トレカキャンプ', 'torecacamp']];
const GAP = 2.5, EXTREME = 20, MIN_PRICE = 1000, MIN_CARDS = 50, SHARE = 0.1, MIN_EXTREME = 5, DAY_MS = 86400000;
function inspect(summaries, now = Date.now()) {
  const [[, a], [, b]] = SHOPS;
  const price = (row, id) => row?.[id + 'Price'] > 0
    && now - Date.parse(row.priceObservedAt || row.observedAt || row.updatedAt) <= 7 * DAY_MS ? row[id + 'Price'] : null;
  const out = { compared: 0, low: 0, high: 0, extreme: 0 };
  for (const [cardId, row] of Object.entries(summaries[a]?.cards || {})) {
    const first = price(row, a), second = price(summaries[b]?.cards?.[cardId], b);
    if (!first || !second || Math.max(first, second) < MIN_PRICE) continue;
    out.compared += 1;
    if (first * GAP < second) out.low += 1;
    if (first > second * GAP) out.high += 1;
    if (Math.max(first / second, second / first) >= EXTREME) out.extreme += 1;
  }
  return out;
}
function issues(summaries, now = Date.now()) {
  const row = inspect(summaries, now), names = SHOPS.map(([name]) => name), out = [];
  for (const [count, low, high] of [[row.low, names[0], names[1]], [row.high, names[1], names[0]]]) {
    if (row.compared < MIN_CARDS || count / row.compared < SHARE) continue;
    out.push({ key: 'shop-price:gap:' + (low === names[0] ? SHOPS[0][1] : SHOPS[1][1]), url: null,
      reason: `${low}が${high}の4割未満の値段になっているカードが${row.compared}枚中${count}枚。店のページの作りが変わり、別の状態の値段などを読んでいる疑い` });
  }
  if (row.extreme >= MIN_EXTREME) out.push({ key: 'shop-price:extreme', url: null,
    reason: `${names.join('と')}の値段が20倍以上ちがうカードが${row.extreme}枚。値段の単位の読み違いの疑い` });
  return out;
}
module.exports = { inspect, issues };
