// Shop buyback rows of new sets. Two gaps hid the whole 30th CELEBRATION pack until 2027-01-01:
// cards without a PSA10 sale price were never offered to the matcher (the price source takes months to list a new set),
// and the shops' new wording (30th/復刻版, LV.76, FUR, 131/M-P) was not readable. Saved data only, no requests.
const DAY_MS = 86400000;
const wide = value => String(value || '').normalize('NFKC');
const THIRTIETH = /30th/i;
const SPEC = /\bSA\b|\bSRC\b|ミラー|仕様|初版|エラー|未開封|英語|韓国|中国|サイン|メタル|metal|mirror|1st|1ed/i;

// 「リザードン LV.76(30th/復刻版) [137/103]」 → 「リザードン (30th) [137/103]」. Only rows that say 30th; words that set the print stay.
function reprintRow(item) {
  const name = wide(item?.name);
  if (!THIRTIETH.test(name)) return null;
  const text = name.replace(/[{【]/g, ' (').replace(/[}】]/g, ') ')
    .replace(/\(([^()]*)\)/g, (whole, note) => {
      if (/^\s*\d{1,3}\s*\/|^\s*[RGB]\s*\/\s*RGB/i.test(note)) return ' ' + note.trim() + ' ';
      const kept = note.split('/').map(part => part.trim()).filter(part => SPEC.test(part));
      return THIRTIETH.test(note) ? ' (30th) ' + kept.map(part => '(' + part + ')').join(' ') + ' ' : whole;
    })
    .replace(/\s*LV\.?\s*\d+/i, ' ').replace(/['’]-/g, ' ').replace(/\s-(?=\s|$)|\(\s*-\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
  return { ...item, name: text };
}
// PSA10 copies of a promo sold sealed are the opened ones, so 「:開封済」 is no extra condition.
const reprintCards = cards => cards.filter(card => THIRTIETH.test(wide(card.name)))
  .map(card => ({ ...card, name: card.name.replace(/\s*[:：]\s*開封済/, '') }));

const printed = value => require('./cardshop151').number(value);
function byNumber(cards) {
  const map = new Map();
  for (const card of cards) { const key = printed(card.model || card.name); if (key) map.has(key) ? map.get(key).push(card) : map.set(key, [card]); }
  return map;
}
// One strict try: number, name, set, rarity and finish must leave exactly one Japanese card of the whole catalogue.
function identify(cards) {
  let index = null;
  const byId = new Map(cards.map(card => [card.id, card]));
  return item => {
    if (!printed(wide(item?.name))) return null;
    index ||= byNumber(cards);
    const found = require('./build_buyback_observation_summary').resolveSavedItem(item, cards, index);
    const card = found.cardId && byId.get(found.cardId);
    return card && !/未開封/.test(card.name) ? { card, evidence: found.evidence } : null;
  };
}
// A card that already has a price was open to the ordinary matcher; its doubt about that row stands.
const withoutPrice = hit => hit && !(Number(hit.card.snkPsa10Price) > 0) ? hit : null;
function matcher(cards) {
  const find = identify(cards);
  return item => { const hit = withoutPrice(find(item)); return hit && { card: hit.card, score: 100 }; };
}
// Shops that check the identity themselves hold a row they cannot read. Try those rows once more, and never give one card two rows.
function recoverStrict(items, cards) {
  const find = identify(cards), match = item => withoutPrice(find(item)), taken = new Set(items.map(item => item.verifiedCardId).filter(Boolean)), found = new Map();
  for (const item of items) {
    if (!item.strictIdentity || item.verifiedCardId || item.priceConflict || /複数の?提示/.test(item.mismatchReason || '')) continue;
    const hit = match(item);
    if (hit && !taken.has(hit.card.id)) found.set(hit.card.id, [...(found.get(hit.card.id) || []), { item, evidence: hit.evidence }]);
  }
  const single = [...found].filter(([, rows]) => rows.length === 1).map(([id, rows]) => [id, rows[0].item, rows[0].evidence]);
  // The reason for the link is kept with the row, as for every other row, so the saved link can be checked again later.
  for (const [id, item, evidence] of single) Object.assign(item, { verifiedCardId: id, mismatchReason: null, matchMethod: 'unique-number-name-spec-ja',
    ...('identityEvidence' in item && { identityEvidence: { ...evidence, name: item.name } }),
    ...('identityStatus' in item && { identityStatus: '一致' }), ...('candidateIds' in item && { candidateIds: [] }) });
  return single.length;
}

// Leak watch: several shops buy several cards of one set, number and name leave one card, and still nothing is linked.
// It reads the rows loosely on purpose, so a wording nobody has seen yet shows up here instead of staying silent.
const MIN_SHOPS = 2, MIN_CARDS = 2;
const root = value => wide(value).split(/[\s:：\[(（]/)[0].replace(/(?:ex|GX|VMAX|VSTAR|V)$/i, '');
const plain = value => wide(value).replace(/[\s・&＆]/g, '').toUpperCase();
function leaks(cards, unmatched, now = Date.now()) {
  const index = byNumber((cards || []).filter(card => (card.language || 'ja') === 'ja' && !/未開封/.test(card.name || ''))), found = new Map();
  for (const [shop, rows] of Object.entries(unmatched?.shops || {})) for (const row of Array.isArray(rows) ? rows : []) {
    if (row.active === false || !(row.price > 0) || row.identityHeld || !(now - Date.parse(row.observedAt) <= 4 * DAY_MS) || /中国|英語|韓国/.test(row.name)) continue;
    const text = plain(row.name), same = (index.get(printed(wide(row.name))) || []).filter(card => root(card.name) && text.includes(plain(root(card.name))));
    if (same.length !== 1 || Number(same[0].snkPsa10Price) > 0) continue;
    const entry = found.get(same[0].id) || { card: same[0], shops: new Set() };
    entry.shops.add(shop); found.set(same[0].id, entry);
  }
  const sets = new Map();
  for (const entry of found.values()) if (entry.shops.size >= MIN_SHOPS) {
    const set = (entry.card.name.match(/\[([A-Za-z0-9+-]+)[\s\]]/) || [])[1] || entry.card.setCode || '不明';
    sets.set(set, [...(sets.get(set) || []), entry]);
  }
  return [...sets].filter(([, list]) => list.length >= MIN_CARDS).map(([set, list]) => ({ set, cards: list.map(entry => ({ id: entry.card.id, name: entry.card.name, shops: [...entry.shops] })) }));
}
function issues(cards, unmatched, now) {
  return leaks(cards, unmatched, now).map(({ set, cards: list }) => ({ key: 'buyback-new-set:' + set, url: null,
    reason: `${set}のカード${list.length}枚を複数の店が買い取っているのに、どのカードにもつながっていない（${list.slice(0, 3).map(card => card.name.split('[')[0].trim()).join('・')}）。店の新しい書き方を読めていない疑い` }));
}
module.exports = { reprintRow, reprintCards, identify, matcher, recoverStrict, leaks, issues };
