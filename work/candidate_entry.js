const path = require('node:path');

const HOUR = 3600000;
const FILE = 'data/candidate-entry.json';
const fresh = (at, now, hours) => {
  const age = now - Date.parse(at);
  return Number.isFinite(age) && age >= 0 && age <= hours * HOUR;
};

function confirm(previous, evaluation, at, codeHash) {
  const sameUrl = previous?.urlHash === evaluation.urlHash;
  const comparable = sameUrl && previous.evidenceMeta?.codeHash === codeHash;
  const old = new Set(previous?.urlsMatched || []);
  const passed = new Map(evaluation.rows.filter(row => row.qualified).map(row => [row.id, row]));
  const pending = comparable ? previous.entryPending || {} : {};
  const ids = [...old].filter(id => !comparable || passed.has(id));
  const retained = ids.filter(id => !passed.has(id));
  const entryPending = {}, firstPasses = {};
  for (const [id, row] of passed) {
    if (old.has(id)) continue;
    const age = Date.parse(at) - Date.parse(pending[id]?.firstPassAt);
    const first = age >= 0 ? pending[id] : null;
    if (age >= 3 * HOUR) {
      ids.push(id);
      firstPasses[id] = first.firstPassAt;
    } else {
      entryPending[id] = first || {firstPassAt:at, buy:row.buy ?? null, profit:row.profit ?? null, annual:row.annual ?? null};
    }
  }
  return {ids, retained, entryPending, firstPasses,
    cancelled:Object.keys(previous?.entryPending || {}).filter(id => !passed.has(id) || !comparable).length};
}

function publish(root, targets) {
  const profiles = Object.fromEntries(targets.profiles.filter(p => p.entryPending).map(p => [p.urlHash,
    Object.fromEntries(Object.entries(p.entryPending).map(([id, first]) => [id, first.firstPassAt]))]));
  require('./acquisition_retry').atomicWrite(path.join(root, FILE), {at:targets.at, profiles}, 0);
}

function history(log, profile, at, departures = []) {
  const now = Date.parse(at), counts = new Map(), latest = new Map();
  for (const row of log || []) {
    if (row.profile !== profile || Date.parse(row.at) > now) continue;
    if (row.e === 'settings') { counts.clear(); latest.clear(); continue; }
    if (row.e !== 'in' && row.e !== 'out') continue;
    if (fresh(row.at, now, 14 * 24) && row.origin !== 'merge') counts.set(row.id, [...(counts.get(row.id) || []).slice(-1), row.at]);
    if (fresh(row.at, now, 72)) latest.set(row.id, row);
  }
  const saved = new Map(departures.filter(row => row.profile === profile).map(row => [row.id, row]));
  const boundaryUntil = Object.fromEntries([...counts].filter(([, times]) => times.length >= 2)
    .map(([id, times]) => [id, new Date(Date.parse(times[0]) + 14 * 24 * HOUR).toISOString()]));
  return {
    boundaryIds:Object.keys(boundaryUntil), boundaryUntil,
    recentDepartures:[...latest.values()].filter(row => row.e === 'out').sort((a,b) => b.at.localeCompare(a.at)).map(row => {
      const detail = saved.get(row.id);
      const reasons = [...(detail?.after?.exclusions?.length ? detail.after.exclusions : row.reasons || [])];
      const labels = {'out-of-stock':'在庫なし','expired-price':'価格の確認期限切れ','missing-data':'判定材料不足',
        'profitability-or-assessment-condition':'利益・評価条件','preset-or-verdict-condition':'プリセット条件',
        'psa9-provided-price-changed':'国内PSA9価格の変化','psa10-market-input-changed':'国内PSA10相場の変化',
        'acquisition-failure':'価格の再確認待ち'};
      if (!reasons.length) reasons.push(...(row.roots || []).map(code=>labels[code]).filter(Boolean));
      return {id:row.id, name:row.name || detail?.before?.name || row.id, at:row.at, reasons:reasons.slice(0, 3)};
    }),
  };
}

// Match the first subsequent verified in-stock offer against the first fallback used
// for that card. Keep a rolling month and bound the number of compact comparisons.
function restockAudit(previous, at, selected, offers) {
  const outstanding = Object.fromEntries(Object.entries(previous?.outstanding || {})
    .filter(([, row]) => fresh(row.at, Date.parse(at), 30 * 24)));
  const comparisons = (previous?.comparisons || []).filter(row => fresh(row[0], Date.parse(at), 30 * 24));
  for (const [id, row] of Object.entries(outstanding)) {
    const offer = offers[id];
    if (!offer || Date.parse(offer.at) <= Date.parse(row.at)) continue;
    comparisons.push([at, id, row.at, row.value, offer.at, offer.price, offer.price - row.value, offer.source]);
    delete outstanding[id];
  }
  for (const [id, fallback] of Object.entries(selected)) {
    outstanding[id] ||= {at, value:fallback.value};
  }
  return {outstanding:Object.fromEntries(Object.entries(outstanding).slice(-120)), comparisons:comparisons.slice(-120)};
}

function mergeRestockAudit(left, right, at) {
  const comparisons = new Map();
  const restockedAt = new Map();
  for (const row of [...(left?.comparisons || []), ...(right?.comparisons || [])].sort((a,b)=>a[4].localeCompare(b[4]))) {
    const key = JSON.stringify([row[1],row[2]]);
    if (!comparisons.has(key)) comparisons.set(key,row);
    restockedAt.set(row[1],row[4]);
  }
  const outstanding = {};
  for (const [id, row] of [...Object.entries(left?.outstanding || {}), ...Object.entries(right?.outstanding || {})]) {
    if (row.at <= (restockedAt.get(id) || '')) continue;
    if (!outstanding[id] || row.at < outstanding[id].at) outstanding[id]=row;
  }
  const ordered = [...comparisons.values()].sort((a,b)=>a[0].localeCompare(b[0]));
  return restockAudit({outstanding,comparisons:ordered},at,{},{});
}

function priorityIds(targets) {
  return new Set((targets.profiles || []).flatMap(p => [...(p.urlsMatched || []), ...Object.keys(p.entryPending || {})]));
}

module.exports = {FILE, confirm, publish, history, restockAudit, mergeRestockAudit, priorityIds};
