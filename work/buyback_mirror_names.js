// Some shops shorten the mirror names: 「マスボ ブラッキー」「ピカチュウ(マスボミラー)」. Read as they stand, those rows
// went to the ordinary card with the same number, together with the mirror's far higher price (found 2026-12-24).
const SHORT = /マスボ|モンボ/;
function fullName(value) {
  return String(value || '').replace(/マスボ(?:ミラー)?/g, ' (マスターボールミラー) ').replace(/モンボ(?:ミラー)?/g, ' (モンスターボールミラー) ');
}

// Rows already saved on the wrong card move, with their price history, to the card the full name points to.
// Uses saved data only, and does nothing once every row is right.
function repairSaved({ catalog, history, itemMatches = {}, matchCard }) {
  const moved = [];
  for (const [shopId, rows] of Object.entries(catalog || {})) {
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!SHORT.test(row.name || '') || !row.cardId) continue;
      const from = String(row.cardId), match = matchCard(row), to = match && String(match.card.id);
      if (!to || to === from) continue;
      // Another row of the same shop may rightly own the old card; then its history stays where it is.
      const prices = history.shops?.[shopId], shared = rows.some((other) => other !== row && String(other.cardId) === from);
      if (prices?.[from] && !shared) {
        const kept = prices[to] || [];
        prices[to] = Array.from({ length: Math.max(prices[from].length, kept.length) }, (_, i) => kept[i] ?? prices[from][i] ?? null);
        delete prices[from];
      }
      row.cardId = match.card.id;
      row.score = match.score;
      row.matchMethod = 'text';
      delete itemMatches[shopId + ':' + row.shopItemId];
      moved.push({ shopId, name: row.name, from, to });
    }
  }
  return moved;
}

// The same mistake under another spelling shows up as an ordinary card bought at its mirror's price.
const DAY_MS = 86400000, MIN_CARDS = 2;
const mirror = (name) => /ミラー/.test(name || '');
function issues(cards, summary, now = Date.now()) {
  const byNumber = new Map(), found = new Map();
  for (const card of cards || []) {
    const number = (card.language || 'ja') === 'ja' && String(card.name || '').match(/\[([^\]]+\d\/\d+)\]/)?.[1];
    if (number) byNumber.set(number, [...(byNumber.get(number) || []), card]);
  }
  for (const group of byNumber.values()) {
    const mirrors = group.filter((card) => mirror(card.name) && card.snkPsa10Price > 0);
    for (const card of mirrors.length ? group.filter((one) => !mirror(one.name) && one.snkPsa10Price > 0) : []) {
      const high = Math.max(...mirrors.map((one) => one.snkPsa10Price));
      if (high < card.snkPsa10Price * 1.8) continue;
      for (const [shopId, row] of Object.entries(summary?.cards?.[card.id]?.shops || {})) {
        if (row.listingActive === false || row.quarantined || !(now - Date.parse(row.observedAt) <= 4 * DAY_MS)) continue;
        if (row.price > card.snkPsa10Price * 1.8) found.set(shopId, [...(found.get(shopId) || []), card.name.split('[')[0].trim()]);
      }
    }
  }
  return [...found].filter(([, names]) => names.length >= MIN_CARDS).map(([shopId, names]) => ({ key: 'buyback-mirror:' + shopId, url: null,
    reason: `${shopId}の買取で、普通のカード${names.length}枚が同じ番号のミラー並みの値段（${names.slice(0, 3).join('・')}）。店のミラーの書き方を読めていない疑い` }));
}
module.exports = { SHORT, fullName, repairSaved, issues };
