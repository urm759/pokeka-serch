// アヴィリール郵送買取: one public page carries the whole list. Read only; the application form is never sent.
const {resolve} = require('./cardshop151');

const URL = 'https://script.google.com/macros/s/AKfycbzxJ8Cr4pFk2wCVvhCZ31iAVi3NSu_ZBq6m1oqCh_D6DpZSZ8-X8-WomyuLE7Tg-n1T/exec';
// Owner 2026-12-23: the day's list is up from a little after noon (announced after 13:00) and may disappear once
// reception ends at 19:00 JST. Read it early, while more cards are still accepted.
// From 2026-12-24 the amounts on this page (the form) are the official ones, not the price-list image. They can move
// during the day; the amount at the time of application holds if the parcel is sent and registered that day.
const HOURS_JST = [13.5, 18.5], RETRY_MS = 3 * 3600000, ODD_SHARE = 0.02;
// Raise this when parse() changes: a list stopped by 形式変更 is read again only by a newer version.
const VERSION = 'avereel-2';
const jst = at => new Date(at + 9 * 3600000);
// One good reading a day. Only a day whose reading failed gets a second try, three hours later.
function due(review, now) {
  const hour = jst(now).getUTCHours() + jst(now).getUTCMinutes() / 60;
  const success = Date.parse(review?.lastSuccess), attempt = Date.parse(review?.lastAttempt);
  return hour >= HOURS_JST[0] && hour < HOURS_JST[1]
    && !(jst(success || 0).toISOString().slice(0, 10) >= jst(now).toISOString().slice(0, 10))
    && !(now - attempt < RETRY_MS);
}
const broken = reason => Error('形式変更: アヴィリール ' + reason + '。過去データを保持');

// Apps Script delivers the page as a JavaScript string holding JSON, whose userHtml is the real page.
function pageHtml(body) {
  const literal = String(body).match(/goog\.script\.init\(\s*"((?:[^"\\]|\\[\s\S])*)"/)?.[1];
  if (literal == null) throw broken('本文を確認できません');
  try {
    const text = JSON.parse('"' + literal.replace(/\\(x[0-9a-f]{2}|[\s\S])/gi, (all, code) =>
      /^x[0-9a-f]{2}$/i.test(code) ? '\\u00' + code.slice(1) : code === "'" ? "'" : all) + '"');
    const html = JSON.parse(text).userHtml;
    if (typeof html === 'string') return html;
  } catch {}
  throw broken('本文を読めません');
}

function variable(html, name) {
  const line = html.match(new RegExp('^\\s*var ' + name + ' = (.+?);?\\s*$', 'm'))?.[1];
  try { return JSON.parse(line); } catch { throw broken(name + ' を読めません'); }
}

function parse(body, cards, observedAt = new Date().toISOString()) {
  const html = pageHtml(body), conf = variable(html, 'CONF');
  if (conf?.closed !== false) throw Error('アヴィリール: 本日の受付は終了。過去データを保持');
  const list = variable(html, 'CARDS');
  if (!Array.isArray(list) || !list.length) throw broken('一覧がありません');
  // 2026-12-29: the list stopped here for one day and was in its usual shape again the next (which row is unknown).
  // A few odd rows are read as "no price"; more than that is a changed page.
  const odd = {名前:0, 値段:0, 受付:0};
  const isOdd = row => {
    const kinds = [typeof row?.name !== 'string' && '名前', !Number.isFinite(row?.price) && '値段', typeof row?.out !== 'boolean' && '受付'].filter(Boolean);
    for (const kind of kinds) odd[kind]++;
    return kinds.length > 0;
  };
  const oddRows = new Set(list.filter(isOdd));
  if (oddRows.size > list.length * ODD_SHARE) throw broken('一覧の項目が違います（' + list.length + '行中 '
    + Object.entries(odd).filter(([, n]) => n).map(([kind, n]) => kind + n).join('・') + '）');
  // The page itself shows an empty kind as PSA; BOX and loose cards carry their own kind.
  const psa = list.filter(row => typeof row?.name === 'string' && row.genre === 'ポケカ' && (row.kind === '' || row.kind === 'PSA') && !/BOX|PSA\s*[1-9](?!\d)/i.test(row.name));
  const items = [], byKey = new Map();
  for (const row of psa) {
    const price = !oddRows.has(row) && row.price > 0 ? row.price : null;
    const name = row.name.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const number = (row.code + ' ' + name).normalize('NFKC').match(/\d{1,3}\s*\/\s*(?:\d{1,3}|(?:XY|SM|SV|BW|S|M)-P)(?![A-Z0-9])/i)?.[0].replace(/\s/g, '') || null;
    const match = resolve({type:'PSA10', genre:'ポケモンカード', name:name.replace(/[\s([【]*\d{1,3}\s*\/.*$/, ''), listNo:number}, cards);
    const item = {shopItemId:[name, row.label, row.code].filter(Boolean).join('|'), name, number,
      price, active:!row.out && price > 0, grade:'PSA10', fulfilment:'mail',
      itemUrl:URL, observedAt, sourceUpdatedAt:null, verifiedCardId:match.cardId || null, identityStatus:match.status,
      mismatchReason:match.reason || null, candidateIds:match.candidates || [], matchMethod:match.method || null,
      identityEvidence:match.evidence || null, strictIdentity:true};
    // Two rows for one card cannot both be its price.
    const key = item.verifiedCardId || item.shopItemId, same = byKey.get(key);
    if (same && same.price !== item.price) {
      for (const twin of [same, item]) Object.assign(twin, {verifiedCardId:null, mismatchReason:'同じカードに複数の提示・照合保留'});
    } else if (same) continue;
    else byKey.set(key, item);
    items.push(item);
  }
  if (!items.length) throw Object.assign(Error('アヴィリール: ポケモンPSA取得0件'), {emptyListing:true});
  return {pages:1, fullListing:true, items, sourceTotal:list.length, oddRows:oddRows.size, psa10Total:psa.length,
    pagination:'公開ページ1枚に全件。ページ送りなし'};
}

module.exports = {URL, VERSION, HOURS_JST, due, pageHtml, parse};
