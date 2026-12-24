// 晴れる屋2の商品ページが消えたカード（HTTP 404 で待っているもの）を、毎晩読んでいる一覧から元へ戻す。
// 同じページがまた載っていれば待ちを外し（店の作り替え中だけ消えていた）、別のページになっていればつなぎ直す。
// 一覧を読む回数・時間は今までの枠のまま。価格・在庫・確認日時は書き換えず、新しいページの確認は価格更新の順番が行う。
const shop = require('./update_hareruya2_stock.js');
const DAY = 86400000;
const RETRY_DAYS = 14; // 新しい一覧にも無かったカードの一覧を読み直すまで
const ORIGIN = 'https://www.hareruya2.com/products/';
const handleOf = url => decodeURIComponent(String(url || '').split('/').pop());
const identity = card => String(card?.identityKey || '').split('|').slice(0, 6).join('|');
const value = card => Number(card.psa10Price ?? card.snkPsa10Price) || 0;

function deadLinks(cards, waits = {}) {
  const dead = new Map();
  for (const card of cards) {
    const wait = waits[card.id];
    if (card.hareruya2Url && wait?.url === card.hareruya2Url && /\b404\b/.test(wait.reason || '') && Number.isFinite(Date.parse(wait.checkedAt)))
      dead.set(card.id, { card, url: wait.url, at: Date.parse(wait.checkedAt) });
  }
  return dead;
}

// 404 になった後に読んだ一覧だけを使う。古い一覧は、消えたページをまだ載せていることがある。
function findReplacements(cards, dead, cache = {}, strictMatch) {
  const products = new Map(), owners = new Map(), found = new Map();
  for (const saved of Object.values(cache)) {
    const at = Date.parse(saved.fetchedAt);
    for (const product of saved.rows || []) {
      const set = shop.extractProductSignature(product).setCode;
      if (!products.has(set)) products.set(set, []);
      products.get(set).push({ product, at });
    }
  }
  for (const card of cards) if (card.hareruya2Url) {
    if (!owners.has(card.hareruya2Url)) owners.set(card.hareruya2Url, []);
    owners.get(card.hareruya2Url).push(card);
  }
  for (const [id, { card, url, at }] of dead) {
    const matches = new Map();
    let returned = null;
    for (const row of products.get(shop.extractCardSignature(card).setCode) || []) {
      const handle = String(row.product.handle || '');
      if (!handle || !(row.at > at)) continue;
      // 同じページなら、同じカードかどうかは次の確認で商品ページを読んで確かめる（今までと同じ照合）。
      if (handle === handleOf(url)) { returned = row; continue; }
      if (!strictMatch(card, row.product)) continue;
      if (!(matches.get(handle)?.at >= row.at)) matches.set(handle, row);
    }
    if (returned) { found.set(id, { status: 'returned', observedAt: new Date(returned.at).toISOString() }); continue; }
    if (!matches.size) continue;
    const [handle, row] = [...matches][0], next = ORIGIN + encodeURIComponent(handle);
    const shared = (owners.get(next) || []).some(other => other.id !== id && (!identity(other) || identity(other) !== identity(card)));
    found.set(id, matches.size > 1 || shared ? { status: 'ambiguous' } : { status: 'linked', url: next, handle, name: row.product.title, observedAt: new Date(row.at).toISOString() });
  }
  return found;
}

function apply(dead, found, catalog, waits = {}, now = Date.now()) {
  const byId = new Map(catalog.map(row => [row.cardId, row])), records = [];
  for (const [id, next] of found) if (next.status === 'returned') delete waits[id];
  else if (next.status === 'linked') {
    delete waits[id];
    const { card, url } = dead.get(id), row = byId.get(id);
    card.hareruya2Url = next.url;
    if (row) Object.assign(row, { detailUrl: next.url, handle: next.handle, name: next.name, relinkedFrom: url, relinkedAt: new Date(now).toISOString() });
    records.push({ id, status: 'linked', relinkedFrom: url, url: next.url, checkedAt: new Date(now).toISOString(), observedAt: next.observedAt });
  }
  return records;
}

// まだ 404 の後の一覧を見ていないカードの一覧を、PSA10 の値段が高い順に並べる。
function wantedLists(dead, collections, cache = {}, now = Date.now()) {
  const lists = new Map(), summary = { waiting: 0, notListed: 0, noList: 0, oldestWaitingAt: null };
  for (const { card, at } of dead.values()) {
    const handle = shop.findCollectionForPack(shop.extractCardSignature(card).pack, collections || [])?.handle;
    if (!handle) { summary.noList++; continue; }
    const read = Date.parse(cache[handle]?.fetchedAt);
    if (read > at) summary.notListed++;
    else {
      summary.waiting++;
      if (!(Date.parse(summary.oldestWaitingAt) <= at)) summary.oldestWaitingAt = new Date(at).toISOString();
    }
    if (read > at && now - read < RETRY_DAYS * DAY) continue;
    const list = lists.get(handle) || { handle, value: 0, newerThan: 0 };
    list.value = Math.max(list.value, value(card)); list.newerThan = Math.max(list.newerThan, at);
    lists.set(handle, list);
  }
  return { summary, lists: [...lists.values()].sort((a, b) => b.value - a.value || a.handle.localeCompare(b.handle)) };
}

// 今までの探索とつなぎ直しを1つずつ交互に読む。どちらも止まらず、1晩に読む量は時間の枠のまま。
function interleave(groups, lists) {
  const usual = [...groups], relink = new Map(lists.map(list => [list.handle, list])), order = [], seen = new Set();
  const push = (handle, targets) => { if (!seen.has(handle)) { seen.add(handle); order.push({ handle, targets, newerThan: relink.get(handle)?.newerThan || 0 }); } };
  for (let i = 0; i < Math.max(usual.length, lists.length); i++) {
    if (usual[i]) push(...usual[i]);
    if (lists[i]) push(lists[i].handle, groups.get(lists[i].handle) || []);
  }
  return order;
}

module.exports = { deadLinks, findReplacements, apply, wantedLists, interleave };