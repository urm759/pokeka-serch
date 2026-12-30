// Owner 2026-12-24: "it left the list, but neither the reason nor the card is in 外れた". 外れた compares the candidates with
// the end of the previous day, so a card that was only on the quick table, or that came and went within a day, vanished
// without a word. Every digest now compares the table with the one before it and tells each departure with the reason.
// Owner, same day: real shops reprice every few months, not with the online stock. So a card whose line still meets
// every condition stays listed for the shops, with the line worked out again each time.
// Display only: no request, no AI, and neither candidates nor lines change.
const fs = require('node:fs'), path = require('node:path');
const DAY = 24 * 3600000;
// Provisional: how fast shops follow a crash or a surge is still to be learned from the next large move.
const KEEP_DAYS = 90;
// A line can be lost for a day by one missing price; remember the card this long in case it comes back.
const GRACE_DAYS = 7;
const PLANS = {priority: 'プライオリティ', value: 'バリュー'};
// Same list as the store-only rows: reasons that depend only on today's online price, not on the card.
const PRICE_ONLY = /^(利益条件|単体年換算資金効率条件|仕入れ余裕率条件|国内PSA9比率|現在買える状態A価格範囲|参考買値の価格範囲|下落に弱い)/;
const LABELS = [
  [/買取倍率/, '買取倍率が条件より低い'],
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
  const found = [...new Set((reasons || []).map(reason => LABELS.find(([pattern]) => pattern.test(reason))?.[1]).filter(Boolean))];
  return found.length || !reasons?.length ? found.slice(0, 2).join('・') : '条件から外れた';
};
// 資金効率 at the line, as last published: a card that no longer meets the conditions has none of its own (headline order).
const lastAnnual = row => Math.max(...(row.plans || []).map(plan => plan.stressAnnual).filter(Number.isFinite));
const lineOf = plan => plan?.limits?.stress > 0 ? plan.limits.stress : null;
const cardReasons = status => (status.reasons || []).filter(reason => !PRICE_ONLY.test(reason));
// The card itself meets every condition at its line; only the price of the day keeps it off the table.
const open = status => Boolean(status && status.line > 0 && !cardReasons(status).length);

// The price that kept the card on the table, from the row as it was published.
function lastPrice(row, plan) {
  for (const from of [plan?.storeOnly, plan?.singleSource, row.shopNow && {price: row.shopNow.price, source: row.shopNow.store},
    {price: row.buy, source: row.store}]) if (from?.price > 0) return {price: from.price, source: from.source || null};
  return null;
}

// status: what the owner's condition says about the card now (digest_user_profiles.js sheetStatus).
function explain(row, plan, status) {
  if (!status) return 'カードの一覧か、このプランの判定にない';
  const before = lastPrice(row, plan), oldLine = lineOf(plan);
  const psa10 = row.psa10 > 0 && status.psa10 > 0 && status.psa10 / row.psa10 <= .97
    ? `PSA10 ${yen(row.psa10)}→${yen(status.psa10)}`
    : status.fairPrice > 0 ? `PSA10の今の値段（${yen(status.psa10)}）が適正価格（30日平均 ${yen(status.fairPrice)}）より高い` : null;
  if (!(status.line > 0)) {
    // 2026-12-29: one PSA9 price above PSA10 raised the lowest buying price and took a card out.
    if (status.psa9High > 0) return `PSA9の値段（${yen(status.psa9High)}）がPSA10（${yen(status.psa10)}）より高く、正しく判定できない`;
    return ['条件に届く買値がなくなった', plain(status.blocked?.length ? status.blocked : status.reasons), psa10].filter(Boolean).join('・');
  }
  if (!open(status)) return [plain(cardReasons(status)), psa10].filter(Boolean).join('・');
  if (!(status.price > 0)) return '在庫のある店がなくなった';
  const now = `${status.soldOut ? '参考の値段' : shop(status.store)} ${yen(status.price)}`;
  if (status.minimumBuy > status.price) return `今の値段が対象買値の下限より安い（${now}・下限 ${yen(status.minimumBuy)}）`;
  if (before && status.price > before.price) return `安い店がなくなった（${shop(before.source)} ${yen(before.price)} → 今は ${now}）`;
  if (oldLine && status.line < oldLine) return [`ギリギリラインが下がった（${yen(oldLine)} → ${yen(status.line)}）`, psa10].filter(Boolean).join('・');
  return `今の値段がギリギリラインから離れている（${now}）`;
}

// Owner 2026-12-30「外れたになってるけど理由がない」: a card kept for the shops can fail the conditions days later, for another
// reason than the one it left the table with. That second reason is told too, as of the latest digest.
function ending({id, plan}, statuses) {
  const own = statuses?.get(plan)?.[id] || [...(statuses?.values() || [])].map(cards => cards?.[id]).find(Boolean);
  return explain({}, null, own);
}

// The plans in which the card can still be bought at a shop, highest line first, and today's online price.
function stillOpen(id, statuses) {
  const found = [...(statuses || [])].map(([plan, cards]) => ({plan, status: cards?.[id]})).filter(entry => open(entry.status))
    .sort((a, b) => b.status.line - a.status.line);
  if (!found.length) return {};
  const {price, store, soldOut} = found[0].status;
  return {plans: found.map(({plan, status}) => ({plan, label: PLANS[plan] || plan, line: status.line, minimumBuy: status.minimumBuy,
    ...(Number.isFinite(status.profit) && {profit: status.profit}), ...(Number.isFinite(status.annual) && {annual: status.annual}),
    ...(status.psa9Loss && {psa9Loss: status.psa9Loss})})), ...(price > 0 && {price, ...(soldOut ? {soldOut: true} : store && {store})})};
}

// Departures known so far. The first digest with this list starts from the ones found in the saved digests.
function earlier(root, previous) {
  if (previous?.storeSheet?.left) return previous.storeSheet.left;
  try { return JSON.parse(fs.readFileSync(path.join(root, 'work/sheet-departures-seed.json'), 'utf8')); } catch { return []; }
}
// The cards whose state is needed to tell why they left and whether their line still holds.
const watched = (previous, before) => [...new Set([...(previous?.storeSheet?.rows || []), ...before].map(row => row?.id).filter(Boolean))];

// previous: the digest before this one; sheet: the new table; statuses: Map(plan id -> {card id: status}); before: earlier().
function build(previous, sheet, statuses, now = Date.now(), before = []) {
  const here = new Set((sheet?.rows || []).map(row => row.id)), at = new Date(now).toISOString();
  const left = (previous?.storeSheet?.rows || []).filter(row => row?.id && !here.has(row.id)).map(row => {
    // The plan with the highest line comes first, as on the table; prefer one whose line is still good.
    const plans = [...(row.plans || [])].sort((a, b) => (lineOf(b) || 0) - (lineOf(a) || 0));
    const plan = plans.find(entry => open(statuses?.get(entry.plan)?.[row.id])) || plans[0];
    return {id: row.id, name: row.name, at, plan: plan?.plan || null, label: plan?.label || null,
      why: explain(row, plan, statuses?.get(plan?.plan)?.[row.id]), was: lastAnnual(row)};
  });
  const known = new Set(left.map(row => row.id));
  const kept = before.filter(row => row?.id && !here.has(row.id) && !known.has(row.id)
    && now - Date.parse(row.at) < KEEP_DAYS * DAY && now >= Date.parse(row.at));
  return left.concat(kept).map(({id, name, at: since, plan, label, why, was, closed, end}) => {
    const row = {id, name, at: since, plan, label, why, ...(Number.isFinite(was) && {was})};
    // Closed for good: only the last reason is kept, for the owner's ✓ list.
    if (now - Date.parse(closed) >= GRACE_DAYS * DAY) return {...row, closed, ...(end && {end})};
    const state = stillOpen(id, statuses), gone = closed || at;
    return {...row, ...state, ...(!state.plans && {closed: gone, ...((gone !== since || why === '条件から外れた') && {end: ending(row, statuses)})})};
  });
}
// Owner 2026-12-25「外れたカードが多いけどなんで？」: the headline counted every departure from the table but only the new
// candidates, so a growing table looked like a shrinking one. Cards that came onto the table are kept for the same one day.
// A card that left and came back within the day did not come in: its departure is dropped as well (build above).
function joined(previous, sheet, now = Date.now(), before = []) {
  const rows = previous?.storeSheet?.rows;
  if (!rows?.length) return [];
  const known = new Set(rows.map(row => row?.id)), away = new Map(before.map(row => [row.id, Date.parse(row.at)]));
  const kept = (previous.storeSheet.joined || []).filter(row => now - Date.parse(row.at) < DAY && now >= Date.parse(row.at));
  const noted = new Set(kept.map(row => row.id));
  return (sheet?.rows || []).filter(row => row?.id && !known.has(row.id) && !noted.has(row.id) && !(now - away.get(row.id) < DAY))
    .map(({id}) => ({id, at: new Date(now).toISOString(),
      ...(away.has(id) && {last: new Date(away.get(id) + 9 * 3600000).toISOString().slice(0, 10)})})).concat(kept);
}
module.exports = {build, joined, earlier, watched, KEEP_DAYS, GRACE_DAYS};
