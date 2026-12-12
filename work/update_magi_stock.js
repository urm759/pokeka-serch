const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {isDeepStrictEqual} = require('node:util');
const {setTimeout: sleep} = require('node:timers/promises');
const {atomicWrite, classify} = require('./acquisition_retry');
const {catalogIndex, parseListing, adoptable, verification} = require('./magi_listing');
const {DAILY_LIMIT, INTERVAL, ROTATING, pageUrl, fresh, plan, PSA10_CATEGORY, psa10PageUrl} = require('./magi_daily_plan');
const psa10Reference = require('./magi_psa10_reference');
const captcha = /\b(?:captcha|recaptcha|hcaptcha)\b|画像認証/i;

const ROOT = path.join(__dirname, '..');
const DAY = 86400000;
const JST = 9 * 3600000;
const iso = now => new Date(now).toISOString();
const dayAt = now => iso(now + JST).slice(0, 10);
const nextDay = now => (Math.floor((now + JST) / DAY) + 1) * DAY - JST;
const SUMMARY = 'data/magi-stock-summary.json';
const STATUS = 'data/magi-collection-status.json';
const PROBE = 'work/magi-cloud-probe.json';

function initialState() {
  return {version: 1, ready: false, held: false, firstProbe: null, lastStop: null, restrictedDays: 0,
    lastResponseAt: null, lastSuccessAt: null, remaining: [...ROTATING], pages: {}, products: {}, day: null};
}

function requestListing(url) {
  return new Promise((resolve, reject) => {
    let statusResult;
    const failed = error => statusResult ? resolve(statusResult) : reject(error);
    const request = https.get(url, {
      signal: AbortSignal.timeout(12000),
      headers: {Accept: 'text/html'},
    }, response => {
      const result = {status: response.statusCode, retryAfter: response.headers['retry-after']};
      if (response.statusCode !== 200) {
        statusResult = result;
        response.on('end', () => resolve(result));
        response.on('error', failed);
        response.resume();
        return;
      }
      response.on('error', reject);
      const buffers = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) request.destroy(Error('magi の一覧応答が上限を超過'));
        else buffers.push(chunk);
      });
      response.on('end', () => resolve({...result, html: Buffer.concat(buffers).toString('utf8')}));
    });
    request.on('error', failed);
  });
}

function retryTime(value, now) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) {
    const at = now + Number(value) * 1000;
    return Number.isFinite(at) && at < 8.64e15 ? at : 8.64e15 - DAY;
  }
  return Date.parse(value) || 0;
}

function stop(state, attempt, outcome, now) {
  const restricted = ['access', 'rate-limit', 'verification'].includes(outcome.kind);
  if (restricted) state.restrictedDays++;
  const firstProbeBlocked = !state.ready && (outcome.httpStatus === 403 || !restricted && outcome.kind !== 'midnight');
  const held = firstProbeBlocked || state.restrictedDays >= 2;
  const report = {...outcome, date: state.day.date, url: attempt.url, runId: attempt.runId, at: iso(now),
    attempts: state.day.attempts.length, successes: state.day.attempts.filter(a => a.outcome?.kind === 'success').length,
    resumeAt: iso(Math.max(nextDay(Date.parse(attempt.sentAt)), retryTime(outcome.retryAfter, now)))};
  state.held = held;
  state.day.stop = report;
  state.lastStop = report;
}

function observe(state, rows, category, at) {
  let accepted = 0, beamsSeen = false;
  for (const row of rows) {
    // An omitted listing conveys nothing. An explicit change to a previously
    // observed product removes that particular offer, even if its ID is now unclear.
    if (adoptable(row)) {
      state.products[row.url] = {id: row.id, title: row.title, price: row.price, available: true, observedAt: at, category};
      accepted++;
      beamsSeen ||= row.id === 'x-93069';
    } else if (state.products[row.url] && (row.available === false || row.rank !== 'A' || row.placeholder
      || row.excluded || !row.id || row.id !== state.products[row.url].id)) {
      state.products[row.url] = {...state.products[row.url], available: row.available, invalid: true, lastSeenAt: at};
    }
  }
  state.pages[category] = {at, rows: rows.length, accepted, beamsSeen};
  return {rows: rows.length, accepted, ambiguous: rows.filter(row => row.ambiguous).length};
}

async function collect(state, {save, cards, planning, request = requestListing, clock = Date.now, wait = sleep,
  runId, release = false, psa10 = false, psa10Only = false, mintoreObservedAt, publishedDay}) {
  let now = clock();
  const date = dayAt(now);
  const pending = state.day?.attempts.at(-1);
  if (pending && !pending.outcome) {
    pending.outcome = {kind: 'missing-response', httpStatus: null, reason: '送信枠の保存後に応答記録がありません'};
    const sentAt = Date.parse(pending.sentAt);
    stop(state, pending, pending.outcome, sentAt);
    // The interrupted run could have received an answer after its reservation.
    state.lastResponseAt = iso(Math.max(now, sentAt));
    if (!state.ready) state.firstProbe ||= {...state.lastStop, runId: pending.runId};
    await save(state);
  }
  if (release && state.held && state.releaseRunId !== runId) {
    state.held = false;
    state.restrictedDays = 0;
    state.releaseRunId = runId;
    await save(state);
  }
  if (state.held || state.day?.date > date || now < Date.parse(state.lastStop?.resumeAt)) return;
  if (psa10Only && !state.ready) return;
  if (state.day?.date !== date) {
    const categories = state.ready ? plan(state, {...planning, now}) : ['251'];
    if (state.ready && !state.remaining.length) state.remaining = [...ROTATING];
    state.day = {date, probe: !state.ready, categories, attempts: [], complete: false, stop: null};
  }
  const day = state.day;
  if (day.stop || day.publicationBlocked) return;
  // A previous run may have saved its GETs on the checkpoint branch but
  // failed to publish them on main. Keep the block even if we publish them now.
  if (day.attempts.length && publishedDay !== undefined && !isDeepStrictEqual(publicStatus(state).day, publishedDay)) {
    day.publicationBlocked = true;
    await save(state);
    return;
  }
  const withPsa10 = (psa10 || psa10Only) && !day.probe;
  if (psa10Only && (!withPsa10 || day.psa10?.complete)) return;
  const rawRemaining = day.categories.slice(day.attempts.filter(a => !a.page).length, DAILY_LIMIT);
  const rawCategories = psa10Only ? [] : rawRemaining;
  let rawIndex, gradeIndex;
  for (;;) {
    const page = rawCategories.length || !withPsa10 || day.psa10?.complete ? null : (day.psa10?.pages || 0) + 1;
    const category = page ? PSA10_CATEGORY : rawCategories.shift();
    if (!category || page && page > (day.psa10?.pageCount || 1)) return;
    const next = Date.parse(state.lastResponseAt) + INTERVAL;
    while ((now = clock()) < next && dayAt(now) === date) await wait(next - now);
    if (dayAt(now) !== date) return;
    const attempt = {url: page ? psa10PageUrl(page) : pageUrl(category), category, ...(page && {page}),
      runId, sentAt: iso(now), outcome: null};
    day.complete = false;
    day.attempts.push(attempt);
    // A durable reservation is required even if the process dies before the GET.
    await save(state);
    if (dayAt(clock()) !== date) {
      attempt.outcome = {kind: 'midnight', reason: '送信前に日本時間の日付が変わりました'};
      stop(state, attempt, attempt.outcome, clock());
      await save(state);
      return;
    }
    let response, listing, outcome;
    try {
      response = await request(attempt.url);
      if (response.status === 403 || response.status === 429) {
        outcome = {kind: classify({httpStatus: response.status}).kind, reason: 'HTTP ' + response.status};
      } else if (response.status === 200 && (verification.test(response.html || '') || page && captcha.test(response.html || ''))) {
        outcome = {kind: 'verification', reason: 'HTTP 200 のアクセス確認画面'};
      } else if (response.status !== 200) {
        outcome = {kind: 'http', reason: 'HTTP ' + response.status};
      } else {
        try {
          listing = page
            ? psa10Reference.parsePage(response.html, gradeIndex ||= catalogIndex(cards, {psa10: true}), page, day.psa10?.total)
            : parseListing(response.html, rawIndex ||= catalogIndex(cards));
        }
        catch (error) { outcome = {kind: 'format', reason: error.message}; }
      }
    } catch (error) {
      outcome = {kind: 'transport', reason: String(error.message).slice(0, 200)};
    }
    now = clock();
    const at = iso(now);
    state.lastResponseAt = at;
    if (outcome) {
      attempt.outcome = {...outcome, httpStatus: response?.status ?? null, retryAfter: response?.retryAfter ?? null};
      stop(state, attempt, attempt.outcome, now);
      if (day.probe) state.firstProbe ||= {...state.lastStop, runId};
      await save(state);
      return;
    }
    if (page) {
      const sweep = day.psa10 ||= {total: listing.total, pageCount: listing.pageCount, pages: 0, cards: {}};
      sweep.pages = page;
      const accepted = psa10Reference.observe(sweep.cards, listing.rows, at);
      attempt.outcome = {kind: 'success', httpStatus: 200, at, rows: listing.rows.length, accepted};
      if (page === sweep.pageCount) {
        const reference = {version: 1, date, updatedAt: at, cards: sweep.cards};
        state.psa10Reference = {reference, comparison: psa10Reference.compare(reference, cards, mintoreObservedAt)};
        sweep.complete = true;
        delete sweep.cards;
      }
    } else {
      attempt.outcome = {kind: 'success', httpStatus: 200, at, ...observe(state, listing, category, at)};
      state.lastSuccessAt = at;
      if (day.probe) {
        state.firstProbe ||= {...attempt.outcome, date, url: attempt.url, attempts: 1, runId};
        state.ready = true;
      }
      state.remaining = state.remaining.filter(id => id !== category);
    }
    if (psa10Only ? day.psa10?.complete : !rawRemaining.length && (!withPsa10 || day.psa10?.complete)) {
      day.complete = !rawRemaining.length;
      state.restrictedDays = 0;
    }
    await save(state);
    if (day.complete) return;
  }
}

function summary(state, now) {
  const byCard = new Map();
  for (const [detailUrl, offer] of Object.entries(state.products)) {
    if (offer.invalid) continue;
    const {id, title, price, observedAt, category} = offer;
    if (!byCard.has(id)) byCard.set(id, []);
    byCard.get(id).push({magiPrice: price, name: title, detailUrl, listingUrl: pageUrl(category),
      state: 'A', available: true, stock: null, identityVerified: true, conditionAccepted: true,
      observedAt, priceObservedAt: observedAt, inventoryObservedAt: observedAt});
  }
  const cards = {};
  for (const [id, rows] of byCard) {
    const valid = rows.filter(row => fresh(row.observedAt, now))
      .sort((a, b) => a.magiPrice - b.magiPrice || b.observedAt.localeCompare(a.observedAt));
    if (!valid.length) {
      cards[id] = rows.sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0];
      continue;
    }
    // A more expensive offer is only needed if it can outlive a cheaper one.
    const [best, ...others] = valid;
    let newest = best.observedAt;
    const alternates = others.filter(row => {
      if (row.observedAt <= newest) return false;
      newest = row.observedAt;
      return true;
    });
    cards[id] = alternates.length ? {...best, alternates} : best;
  }
  return {source: 'magi', updatedAt: state.lastSuccessAt, held: state.held, cards};
}

function publicStatus(state) {
  const day = state.day && {...state.day};
  if (day?.psa10) {
    const {cards, ...progress} = day.psa10;
    day.psa10 = progress;
  }
  return {version: 1, ready: state.ready, held: state.held, firstProbe: state.firstProbe, lastStop: state.lastStop,
    restrictedDays: state.restrictedDays, lastSuccessAt: state.lastSuccessAt, remaining: state.remaining,
    day};
}

function issues(status, repository = process.env.GITHUB_REPOSITORY) {
  if (!status?.held || !status.lastStop) return [];
  const stop = status.lastStop;
  const url = /^[\w.-]+\/[\w.-]+$/.test(repository || '') && /^\d+$/.test(stop.runId || '')
    ? 'https://github.com/' + repository + '/actions/runs/' + stop.runId : './' + STATUS;
  return [{key: 'magi:acquisition-held', reason: 'magi の取得を停止しました（' + stop.date + '、' + stop.reason + '）。',
    url}];
}

const read = (file, fallback) => fs.existsSync(path.join(ROOT, file))
  ? JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')) : fallback;

async function main() {
  if (process.argv[2] !== '--actions') throw Error('実行には GitHub Actions の永続台帳が必要です');
  const {openCheckpoint} = require('./magi_actions_checkpoint');
  const {state, save} = await openCheckpoint(process.env);
  const psa10Only = process.argv.includes('--psa10-only');
  if (state.version !== 1) throw Error('magi 台帳の版が不明です');
  await collect(state, {save, cards: read('data/pokemon-cards.json'), runId: process.env.GITHUB_RUN_ID,
    release: process.env.MAGI_RELEASE === 'true',
    psa10: true, psa10Only, publishedDay: read(STATUS, {})?.day ?? null,
    mintoreObservedAt: read('data/psa10-observation-receipt.json', {}).observedAt,
    planning: {deadlines: read('data/formal-freshness-deadlines.json', {}), digest: read('data/daily-digest.json', {}),
      refreshTargets: read(require('./user_refresh_targets').FILE, {}),
      shops: Object.fromEntries(['hareruya2', 'torecacamp'].map(source =>
        [source, read('data/' + source + '-stock-summary.json', {}).cards || {}]))}});
  const now = Date.now();
  if (!psa10Only) atomicWrite(path.join(ROOT, SUMMARY), summary(state, now), 0);
  psa10Reference.write(ROOT, state.psa10Reference, now);
  if (psa10Only) {
    const file = 'data/daily-digest.json';
    const digest = read(file, null);
    if (digest) {
      const notice = psa10Reference.digestNotice(ROOT, now);
      if (notice) digest.magiPsa10 = notice;
      else delete digest.magiPsa10;
      atomicWrite(path.join(ROOT, file), digest, 0);
    }
  }
  // The status file marks that all of this run's public outputs were written.
  atomicWrite(path.join(ROOT, STATUS), publicStatus(state), 0);
  if (state.firstProbe?.runId === process.env.GITHUB_RUN_ID) atomicWrite(path.join(ROOT, PROBE), state.firstProbe);
  const alerts = issues(state);
  const publicationBlocked = state.day?.date === dayAt(now) && state.day.publicationBlocked;
  const message = alerts[0]?.reason || state.day?.stop?.reason ||
    (publicationBlocked ? 'magi の日次台帳と main の公開記録が一致しなかったため、本日の取得を停止しました' : null);
  if (message) console.log('::warning::' + message.replace(/[\r\n]/g, ' '));
  console.log(JSON.stringify({held: state.held, waiting: Boolean(state.day?.stop || publicationBlocked), reason: message || null,
    ready: state.ready, date: state.day?.date, attempts: state.day?.attempts.length || 0}));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = {initialState, collect, summary, publicStatus, issues};
