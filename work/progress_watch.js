const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./acquisition_retry');
const { INDEX_MIN_PAIRS } = require('./build_market_trend');
const { slotAt, slotsJst } = require('./torecabank_slots');
const { SHOPS } = require('./update_shop_buybacks');
const { unpack } = require('./audit_completion_outcomes');
const { withExpansion } = require('./gemrate-collector-extension/core');
const { classify } = require('./gemrate_candidate_coverage');
const pokecha = require('./update_pokecha_psa10');
const pokecanow = require('./update_pokecanow_psa10');
const profitDisplay = require('./profit_display_watch');

const FILE = 'data/progress-watch.json';
const HOUR = 3600000;
const DAY = 24 * HOUR;
const jstDay = at => new Date(at + 9 * HOUR).toISOString().slice(0, 10);
const valid = (at, now) => Date.parse(at) <= now ? at : null;
const age = (at, now) => now - Date.parse(at);

function gemrate(config, previous, now, initialAt) {
  if (!Array.isArray(config?.targets)) return { status: 'unknown' };
  const staged = config.advancedExpansion?.targets || config.weeklyExpansion?.targets || [];
  const targets = withExpansion(config.targets, staged);
  const published = targets.filter(row => row.cards > 0).map(row => row.setCode);
  const known = new Set(previous?.publishedSets || []);
  const added = previous?.publishedSets && published.some(code => !known.has(code));
  const lastNewSetAt = added ? new Date(now).toISOString() : valid(previous?.lastNewSetAt || initialAt, now);
  // The first Watch run starts an evidence window if no dated expansion receipt is available.
  const since = lastNewSetAt || valid(previous?.since, now) || new Date(now).toISOString();
  const remaining = targets.length - published.length;
  const elapsed = age(since, now);
  const status = !remaining ? 'ok' : elapsed >= 7 * DAY ? 'stopped' : elapsed >= 3 * DAY ? 'warn' : lastNewSetAt ? 'ok' : 'unknown';
  return { status, remaining, lastNewSetAt, since, publishedSets: [...new Set([...known, ...published])].sort() };
}

// "One set was added" hid 31 failed first visits in a row (12-05 to 12-21). Look at the tries themselves.
const NEW_SET_FAILURES = 3, DELIVERY_DAYS = 2;
function gemrateNewSetTries(progress) {
  const tries = Object.entries(progress?.sets || {}).filter(([, row]) => ['matched', 'failed'].includes(row.status) && Date.parse(row.at))
    .sort(([a, x], [b, y]) => y.at.localeCompare(x.at) || a.localeCompare(b));
  if (!tries.length) return { status: 'unknown' };
  const streak = tries.findIndex(([, row]) => row.status === 'matched');
  const failed = tries.slice(0, streak < 0 ? tries.length : streak);
  const reasons = {};
  for (const [, row] of failed) reasons[row.reason] = (reasons[row.reason] || 0) + 1;
  return { status: failed.length >= NEW_SET_FAILURES ? 'stopped' : 'ok', failedInARow: failed.length,
    lastTryAt: tries[0][1].at, reason: Object.entries(reasons).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null };
}

// The import runs on the owner's PC. When it fails there, nothing reaches GitHub, so silence is the signal.
function gemrateDelivery(progress, now) {
  const day = progress?.lastReceiptDay;
  if (!day) return { status: 'unknown' };
  const days = Math.round((Date.parse(jstDay(now)) - Date.parse(day)) / DAY);
  return { status: days >= DELIVERY_DAYS ? 'stopped' : 'ok', lastReceiptDay: day };
}

function buyback(shops, permissions, now, since) {
  const results = {};
  const day = jstDay(now);
  const observation = (acceptedAt, attemptAt, start = since) => {
    const accepted = valid(acceptedAt, now), attempted = valid(attemptAt, now);
    const status = age(accepted || start, now) >= 48 * HOUR ? 'stopped' : accepted ? 'ok' : 'unknown';
    return { status, lastAcceptedAt: accepted, lastAttemptAt: attempted };
  };
  for (const id of [...new Set([...SHOPS.map(shop => shop.id), ...Object.keys(shops)])].sort()) {
    const shop = shops[id] || {}, policy = permissions[id] || {};
    const pausedFrom = policy.acquisitionPausedFrom || shop.acquisitionPausedFrom;
    if (pausedFrom && day >= pausedFrom || ['pending', 'retired'].includes(policy.status || shop.acquisitionPermission)) {
      results[id] = { status: 'inactive' };
      continue;
    }
    const accepted = shop.lastSuccess;
    results[id] = observation(accepted, shop.lastAttempt);
    if (id !== 'torecabank') continue;
    results[id].slots = Object.fromEntries(Object.keys(slotsJst).map(slot => {
      const good = shop.slotGoodCounts?.[slot]?.at;
      // Date-only seed counts are baselines, not normal observation receipts.
      const acceptedAt = good?.includes('T') ? good : slotAt(Date.parse(accepted)) === slot ? accepted : null;
      const low = shop.slotLowCounts?.[slot] || [];
      const attemptAt = shop.slotAttempts?.[slot]?.at || low.at(-1)?.at
        || (slotAt(Date.parse(shop.lastAttempt)) === slot ? shop.lastAttempt : null);
      const start = [since, low[0]?.at, attemptAt].filter(at => valid(at, now)).sort()[0];
      return [slot, { ...observation(acceptedAt, attemptAt, start), lowCountDays: low.length }];
    }));
  }
  return results;
}

function sourcePayload(source, now) {
  const first = valid(source?.firstSeenAt, now), last = valid(source?.lastCheckedAt, now);
  if (!source?.payloadHash || !first || !last || last < first) return { status: 'unknown' };
  const unchanged = age(first, Date.parse(last)), unchecked = age(last, now);
  const hours = Math.max(unchanged, unchecked) / HOUR;
  const status = hours >= 48 ? 'stopped' : hours >= 24 ? 'warn' : 'ok';
  const reason = status === 'ok' ? null : unchanged >= (status === 'stopped' ? 48 : 24) * HOUR
    ? 'unchanged-payload' : 'no-recent-check';
  return { status, reason, lastChangeAt: first, lastCheckedAt: last };
}

function dailyIndex(trend) {
  const latest = trend?.days?.at(-1);
  const observed = trend?.days?.findLast(row => row.date === row.asOf);
  if (!latest || !observed) return { status: 'unknown' };
  const compared = Object.entries(observed.day?.groups || {}).filter(([, row]) => row.compared >= INDEX_MIN_PAIRS);
  const missing = compared.filter(([group]) => !Number.isFinite(observed.index?.[group])).map(([group]) => group);
  const consecutive = observed.day?.compareDate === observed.day?.targetDate;
  const waiting = latest.date !== latest.asOf || missing.length > 0 && !consecutive;
  const broken = missing.length > 0 && consecutive;
  return { status: broken ? 'stopped' : waiting ? 'warn' : compared.length ? 'ok' : 'unknown',
    reason: broken ? 'eligible-index-null' : waiting ? 'waiting-for-consecutive-observations' : null,
    reportDate: latest.date, observationDate: observed.asOf, comparisonDate: observed.day?.compareDate || null, missing };
}

function newCardLinks(samples, coverage, now) {
  const sources = ['cardrush', 'hareruya2', 'yuyutei', 'torecacamp', 'psaOfficial'];
  const rows = samples.filter(row => valid(row?.at, now) && row.rows).sort((a, b) => a.at.localeCompare(b.at));
  const cutoff = now - 7 * DAY;
  const baseline = rows.findLastIndex(row => Date.parse(row.at) <= cutoff);
  const last = rows.at(-1);
  const sites = coverage?.current?.sites;
  const remaining = sites ? sources.reduce((sum, source) => sum + (sites[source]?.unmatched || 0), 0) : null;
  const fresh = last && age(last.at, now) < DAY;
  const comparable = baseline >= 0 && fresh && Date.parse(last.at) - Date.parse(rows[baseline].at) >= 7 * DAY;
  let added = 0;
  let lastLinkedAt = null;
  let previous = null;
  for (const row of rows.slice(Math.max(0, baseline))) {
    const current = unpack(row).rows;
    if (previous) {
      for (const [id, card] of Object.entries(current)) for (const source of sources) {
        if (card.sources?.[source]?.linked && !previous[id]?.sources?.[source]?.linked) {
          added++;
          lastLinkedAt = row.at;
        }
      }
    }
    previous = current;
  }
  const status = remaining === 0 || added > 0 && fresh ? 'ok' : !comparable || remaining === null ? 'unknown' : 'warn';
  return { status, remaining, newLinks: added || (comparable ? 0 : null), lastLinkedAt, lastCheckedAt: last?.at || null };
}

function publication(receipts, proof, now) {
  const results = {};
  for (const key of ['daily', 'priority', 'catchup', 'safe']) {
    const saved = receipts?.pipelines?.[key];
    const recordedAt = valid(saved?.recordedAt, now);
    if (!saved?.runId || !recordedAt) continue;
    const verified = proof?.runs?.find(row => row.key === key && String(row.runId) === String(saved.runId)
      && row.recordedAt === recordedAt && valid(row.verifiedAt, now) && row.verifiedAt >= recordedAt);
    results[key] = { status: verified ? 'ok' : age(recordedAt, now) >= HOUR ? 'warn' : 'pending',
      runId: String(saved.runId), savedAt: recordedAt, verifiedAt: verified?.verifiedAt || null };
  }
  return results;
}

// Product pages that vanished. Hareruya2 replaced its pages in early December and 745 cards waited unseen for weeks.
// Relinking runs by itself every night; these are the signs that it is not keeping up, or that another shop moved.
const RELINK_DAYS = 21, DEAD_LINKS = 50, UNLISTED = 300;
function deadShopLinks({ cards, waits, relink, camp }, now) {
  if (!Array.isArray(cards) || !waits) return { status: 'unknown' };
  const byId = new Map(cards.map(card => [card.id, card]));
  const count = source => Object.entries(waits[source]?.manualWait || {}).filter(([id, row]) =>
    /\b404\b/.test(row.reason || '') && row.url && byId.get(id)?.[source + 'Url'] === row.url).length;
  const cardrush = count('cardrush'), hareruya2 = count('hareruya2');
  // The clock starts when automatic relinking began, not when the page died.
  const since = [relink?.oldestWaitingAt, relink?.startedAt].filter(at => valid(at, now)).sort().at(-1);
  const waiting = relink?.waiting || 0;
  const times = (camp || []).filter(row => byId.get(row.cardId)?.torecacampUrl === row.detailUrl).map(row => Date.parse(row.observedAt)).filter(at => at <= now);
  const newest = times.reduce((max, at) => Math.max(max, at), 0);
  const unlisted = times.filter(at => newest - at > 14 * DAY).length;
  return {
    hareruya2: { status: !relink ? 'unknown' : waiting && since && age(since, now) >= RELINK_DAYS * DAY ? 'stopped' : 'ok',
      dead: hareruya2, waiting, notListed: relink?.notListed ?? null, reason: waiting ? `つなぎ直し待ち${waiting}枚` : null },
    cardrush: { status: cardrush >= DEAD_LINKS ? 'stopped' : 'ok', dead: cardrush, reason: cardrush ? `${cardrush}枚` : null },
    torecacamp: { status: !times.length ? 'unknown' : unlisted >= UNLISTED ? 'stopped' : 'ok', unlisted, reason: unlisted ? `一覧に14日以上出てこない${unlisted}枚` : null },
  };
}

function evaluate(input, now, initialGemrateAt) {
  const checkedAt = new Date(now).toISOString();
  const firstCheckedAt = valid(input.previous?.firstCheckedAt, now) || checkedAt;
  const gemrateExpansion = gemrate(input.gemrate, input.previous?.items?.gemrateExpansion, now, initialGemrateAt);
  if (input.digest && input.gemrateReference && Array.isArray(input.gemrate?.targets)) {
    const { date, total, linked, queued, reasoned, gaps } = classify(input.digest, input.gemrate, input.gemrateReference,
      input.gemrateProgress, input.gemrateReasons, input.gemrateCatalogById);
    gemrateExpansion.candidates = { date, total, ...Object.fromEntries(
      Object.entries({ linked, queued, reasoned, gaps }).map(([status, ids]) => [status, ids.length])) };
  }
  return { version: 1, checkedAt, firstCheckedAt, items: {
    gemrateExpansion,
    gemrateNewSetTries: gemrateNewSetTries(input.gemrateProgress),
    gemrateDelivery: gemrateDelivery(input.gemrateProgress, now),
    buyback: buyback(input.shops || {}, input.permissions || {}, now, firstCheckedAt),
    sourcePayload: sourcePayload(input.source, now),
    dailyIndex: dailyIndex(input.trend),
    newCardLinks: newCardLinks(input.links || [], input.coverage, now),
    deadShopLinks: deadShopLinks(input.shopLinks || {}, now),
    pokecha: pokecha.watch(input.pokecha, now),
    pokecanow: pokecanow.watch(input.pokecanow, now),
    profitDisplay: profitDisplay.assess(input.profitDisplay, input.previous?.items?.profitDisplay, now),
    pagesPublication: publication(input.receipts, input.proof, now),
  } };
}

const LABELS = {
  gemrateExpansion: 'GemRate：新しいセットが7日以上増えていない',
  gemrateNewSetTries: 'GemRate：新しいセットの取得が続けて失敗',
  gemrateDelivery: 'GemRate：PC からの受け取りが2日以上ない（PC・Chrome の拡張・1時間ごとの取り込みのどれかが停止）',
  buyback: '買取価格：48時間以上、正常に受け取れていない',
  sourcePayload: 'みんトレ：48時間以上、中身が変わらないか確認できていない',
  dailyIndex: '日報の相場指数：比べられるのに出ていない',
  deadShopLinks: '店の商品ページ：リンク切れが直らずたまっている',
  profitDisplay: 'カード検索：買えて材料もそろっているのに期待利益が出ていないカードがある',
  pokecha: 'ポケチャ（PSA10 の値段の控え・計算には使っていない）：記録が止まっている',
  pokecanow: 'ポケカナウ（PSA10 の値段と売れ行きの控え・計算には使っていない）：記録が止まっている',
};
// Every item judged "stopped" becomes an alert, including items added later without a label.
// A shop that already has its own detailed hold alert is not listed twice.
function issues(report, reported = []) {
  const found = [];
  const visit = (node, trail) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (node.status === 'stopped') {
      if (trail[0] === 'buyback' && trail.length === 2 && reported.some(row => row.key?.startsWith(`buyback-hold:${trail[1]}:`))) return;
      const since = node.lastAcceptedAt || node.lastNewSetAt || node.lastReceiptDay || node.lastChangeAt || node.observationDate || null;
      const detail = [trail.slice(1).join(' '), node.failedInARow ? `${node.failedInARow}セット連続` : '', node.reason ? `理由 ${node.reason}` : '',
        since ? `最後の正常 ${since.slice(0, 10)}` : ''].filter(Boolean).join('・');
      found.push({ key: ['progress-watch', ...trail, 'stopped', ...(since ? [since] : [])].join(':'),
        reason: (LABELS[trail[0]] || `${trail[0]}：停止`) + (detail ? `（${detail}）` : ''), url: null });
      return;
    }
    for (const [key, child] of Object.entries(node)) visit(child, [...trail, key]);
  };
  for (const [key, node] of Object.entries(report.items)) visit(node, [key]);
  return found;
}

// Counting the cards takes about 20 seconds, so only the saved report does it; the alert step reads the last result.
function inspect(root = path.join(__dirname, '..'), now = Date.now(), initialGemrateAt, measured = null) {
  const read = file => {
    try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const links = [read('work/completion-outcomes-last.json')];
  for (let days = 9; days >= 0; days--) links.push(read(`work/completion-outcome-history/${jstDay(now - days * DAY)}.json`));
  return evaluate({ previous: read(FILE), profitDisplay: measured, gemrate: read('data/gemrate-collector-config.json'),
    digest: read('data/daily-digest.json'), gemrateReference: read('data/gemrate-reference-summary.json'),
    gemrateProgress: read('data/gemrate-expansion-progress.json'), gemrateReasons: read('work/gemrate-candidate-reasons.json'),
    gemrateCatalogById: new Map((read('data/card-catalog/index.json')?.cards ?? []).map(card => [card.id, card])),
    shops: read('data/shop-buyback-summary.json')?.shops, permissions: read('work/buyback-source-permissions.json')?.sources,
    source: read('data/market-source-freshness.json'), trend: read('data/market-trend.json'),
    links, coverage: read('data/link-coverage.json'), receipts: read('data/scheduled-cycle-receipts.json'),
    proof: read('data/effective-price-cadence.json'), pokecha: read(pokecha.FILE), pokecanow: read(pokecanow.FILE),
    shopLinks: { cards: read('data/pokemon-cards.json'), waits: read('work/candidate-shop-refresh.json')?.checkpoints,
      relink: read('data/state-a-url-discovery.json')?.relink, camp: read('work/torecacamp_catalog.json') },
  }, now, initialGemrateAt);
}

function build(root = path.join(__dirname, '..'), now = Date.now(), initialGemrateAt) {
  const report = inspect(root, now, initialGemrateAt, profitDisplay.tryMeasure(root, now));
  atomicWrite(path.join(root, FILE), report, 0);
  return report;
}

if (require.main === module) console.log(JSON.stringify(build()));
module.exports = { evaluate, inspect, build, issues, FILE };
