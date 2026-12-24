// Owner 2026-12-24: "it left the list, but neither the reason nor the card is in 外れた". 外れた compares the candidates with
// the end of the previous day, so a card that was only on the quick table, or that came and went within a day, vanished
// without a word. Every digest now compares the table with the one before it and keeps each departure for a day with the
// reason. Display only: no request, no AI, and neither candidates nor lines change.
const KEEP_MS = 24 * 3600000;
// Same list as the store-only rows: reasons that depend only on today's online price, not on the card.
const PRICE_ONLY = /^(利益条件|単体年換算資金効率条件|仕入れ余裕率条件|国内PSA9比率|現在買える状態A価格範囲|参考買値の価格範囲|下落に弱い)/;
const LABELS = [
  [/出品数/, 'PSA10の出品が多すぎる'],
  [/見送り|プリセット/, 'サイトの判定が見送りになった'],
  [/取引|流動|売れ/, 'PSA10の取引が条件より少ない'],
  [/PSA9/, 'PSA9の値段が条件に合わない'],
  [/下落に弱い/, '値下がりに弱い'],
  [/価格範囲|価格帯|購入価格/, '値段が条件の範囲から外れた'],
  [/根拠|中央値|鮮度|新鮮|代用|対立|照合|古値/, '値段の根拠が足りない'],
  [/上限|資金効率算出|算出不可/, '上限が出せない'],
  [/利益|ROI|資金効率|年換算/, '利益が条件に届かない'],
];
const yen = value => '¥' + Math.round(value).toLocaleString('ja-JP');
const shop = source => String(source || '').replace(/状態[A-Z]$/, '') || '店';
const plain = reasons => {
  const found = [...new Set((reasons || []).map(reason => LABELS.find(([pattern]) => pattern.test(reason))?.[1] || '条件から外れた'))];
  return found.slice(0, 2).join('・');
};
const lineOf = plan => plan?.limits?.stress > 0 ? plan.limits.stress : null;

// The price that kept the card on the table, from the row as it was published.
function lastPrice(row, plan) {
  for (const from of [plan?.storeOnly, plan?.singleSource, row.shopNow && {price: row.shopNow.price, source: row.shopNow.store},
    {price: row.buy, source: row.store}]) if (from?.price > 0) return {price: from.price, source: from.source || null};
  return null;
}

// status: what the owner's condition says about the card now (digest_user_profiles.js sheetStatus).
function explain(row, plan, status) {
  if (!status) return {why: 'カードの一覧か、このプランの判定にない'};
  const before = lastPrice(row, plan), oldLine = lineOf(plan);
  const psa10 = row.psa10 > 0 && status.psa10 > 0 && status.psa10 / row.psa10 <= .97
    ? `PSA10 ${yen(row.psa10)}→${yen(status.psa10)}` : null;
  const cardReasons = (status.reasons || []).filter(reason => !PRICE_ONLY.test(reason));
  if (!(status.line > 0)) {
    return {why: ['条件に届く買値がなくなった', plain(status.blocked?.length ? status.blocked : status.reasons), psa10].filter(Boolean).join('・')};
  }
  if (cardReasons.length) return {why: [plain(cardReasons), psa10].filter(Boolean).join('・')};
  // From here on the card still meets every condition at its line; only today's shops are too expensive.
  const open = {line: status.line, minimumBuy: status.minimumBuy};
  if (!(status.price > 0)) return {why: '在庫のある店がなくなった', ...open};
  const now = `${status.soldOut ? '参考の値段' : shop(status.store)} ${yen(status.price)}`;
  if (before && status.price > before.price) return {why: `安い店がなくなった（${shop(before.source)} ${yen(before.price)} → 今は ${now}）`, ...open};
  if (oldLine && status.line < oldLine) return {why: [`ギリギリラインが下がった（${yen(oldLine)} → ${yen(status.line)}）`, psa10].filter(Boolean).join('・'), ...open};
  return {why: `今の値段がギリギリラインから離れている（${now}）`, ...open};
}

// previous: the digest before this one; sheet: the new table; statuses: Map(plan id -> {card id: status}).
function build(previous, sheet, statuses, now = Date.now()) {
  const here = new Set((sheet?.rows || []).map(row => row.id)), at = new Date(now).toISOString();
  const left = (previous?.storeSheet?.rows || []).filter(row => row?.id && !here.has(row.id)).map(row => {
    // The plan with the highest line comes first, as on the table; prefer one whose line is still good.
    const plans = [...(row.plans || [])].sort((a, b) => (lineOf(b) || 0) - (lineOf(a) || 0));
    const told = plans.map(plan => ({plan, ...explain(row, plan, statuses?.get(plan.plan)?.[row.id])}));
    const {plan, ...best} = told.find(entry => entry.line > 0) || told[0] || {why: '理由を確かめられない'};
    return {id: row.id, name: row.name, at, plan: plan?.plan || null, label: plan?.label || null, ...best};
  });
  const known = new Set(left.map(row => row.id));
  const kept = (previous?.storeSheet?.left || []).filter(row => row?.id && !here.has(row.id) && !known.has(row.id)
    && now - Date.parse(row.at) < KEEP_MS && now >= Date.parse(row.at));
  return left.concat(kept);
}
module.exports = {build, explain, KEEP_MS};
