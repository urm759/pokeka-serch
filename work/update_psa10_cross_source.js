const fs = require('node:fs');
const path = require('node:path');
const {atomicWrite, lock} = require('./acquisition_retry');
const access = require('./daily_shop_access');
const evidence = require('./psa10_observation_evidence');
const {positivePrice} = require('./psa10_cross_source_blend');

const ROOT = path.join(__dirname, '..');
const FILE = 'data/psa10-cross-source.json';
const URL = 'https://psa-index.com/';
const DAY = 86400000;
const BLOCKED = /captcha|cf-chl|challenge-platform|Just a moment|Access Denied|bot detection|checking your browser|verify (?:that )?you are human|ロボットではありません|人間であることを確認|安全な接続を確認中/i;

function parsePage(html) {
  const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,\s*("(?:[^"\\]|\\.)*")\s*\]\)/g)];
  const stream = chunks.map(([, json]) => JSON.parse(json)).join('');
  for (const line of stream.split('\n')) {
    if (!/^[0-9a-f]+:\["\$"/i.test(line) || !line.includes('"constituents"') || !line.includes('"prices"')) continue;
    const [, , , props] = JSON.parse(line.slice(line.indexOf(':') + 1));
    if (!Array.isArray(props?.constituents) || !props.prices || typeof props.prices !== 'object') continue;
    const rows = new Map();
    let priced = 0;
    for (const entry of props.constituents) {
      if (entry.index_type !== 'TOTAL' || entry.grade !== 10 || typeof entry.cards?.name_ja !== 'string' || !entry.card_id) continue;
      const id = entry.card_id;
      const quote = props.prices[id]?.snkrdunk;
      const valid = quote?.card_id === id && quote.grade === 10 && quote.source === 'snkrdunk'
        && positivePrice(quote.price_jpy) && /^\d{4}-\d{2}-\d{2}$/.test(quote.date)
        && evidence.calendarDay(quote.date) === quote.date;
      if (valid) priced++;
      rows.set(id, {sourceId: id, name: entry.cards.name_ja, rarity: entry.cards.rarity, set: entry.cards.set_name,
        price: valid ? quote.price_jpy : null, date: valid ? quote.date : null});
    }
    if (rows.size && priced) return [...rows.values()];
  }
  throw Error('PSA10 constituents or prices missing from the RSC payload');
}

const normalized = value => String(value || '').normalize('NFKC').trim();
const key = value => normalized(value).replace(/\s+/g, '').toUpperCase();
const RARITY = /\s+(MUR|BWR|SSR|CSR|CHR|SAR|UR|HR|SR|AR|RRR|RR|MA|PROMO|PR|SA|R|U|C|H|P)$/i;
const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SEALED = /未開封|sealed/i;
const NON_JAPANESE = /中国語版|英語版|韓国語版|台湾版|海外版|インドネシア語版|\[(?:CN|EN|KR)\]|\b(?:Chinese|English|Korean) (?:version|edition)\b/i;
const PROMO = '(?:XY|SM|SV|BW|S)-P';
const promoFirst = new RegExp(`^(${PROMO})\\s+(\\d+)(?:\\s*/\\s*\\1)?$`, 'i');
const numberFirst = new RegExp(`^(\\d+)(?:\\s*/\\s*|\\s+)(${PROMO})$`, 'i');
function printCode(code) {
  const first = code.trim().match(promoFirst);
  const second = code.trim().match(numberFirst);
  if (first) return `${first[1].toUpperCase()}:${Number(first[2])}`;
  if (second) return `${second[2].toUpperCase()}:${Number(second[1])}`;
  return key(code);
}

function finish(title) {
  if (/エラー|\berror\b/i.test(title)) return 'error';
  if (/マスターボールミラー|master\s*ball mirror/i.test(title)) return 'master-mirror';
  if (/モンスターボールミラー|pok[eé]\s*ball mirror/i.test(title)) return 'poke-mirror';
  if (/ミラー|\bmirror\b/i.test(title)) return 'mirror';
  if (/\bSA\b/i.test(title)) return 'special-art';
  return null;
}

function cardName(name) {
  const [, head, code, tail] = normalized(name).match(/^(.*?)\[([^\]]+)\](.*)$/) || [];
  if (!code) return {};
  const title = head.trim();
  const set = tail.match(/「([^」]+)」/)?.[1] || tail.match(/^\s*\(([^()]*)\)/)?.[1];
  const base = title.split(':')[0].trim();
  const edition = title.match(/\b(?:1ED|1st Edition|Unlimited)\b/i)?.[0];
  const rarity = key(base.match(RARITY)?.[1]);
  return {code: printCode(code), title: key(title), base: key(base.replace(RARITY, '')), finish: finish(title),
    specificCode: /\b(?:No\.\s*)?\d+(?:\s*\/\s*[\w-]+)?$/i.test(code.trim()) || numberFirst.test(code.trim()),
    rarity: /^(P|PR|PROMO)$/.test(rarity) ? 'PROMO' : rarity, set: key(set),
    edition: edition && (/unlimited/i.test(edition) ? 'unlimited' : 'first')};
}

function matchCards(rows, cards) {
  const byCode = new Map(), proposals = new Map(), matches = [], ambiguous = [], unmatched = [];
  for (const card of cards) {
    if (card.language !== 'ja' || card.identityReviewRequired || SEALED.test(card.name)) continue;
    const details = cardName(card.name);
    if (!details.code) continue;
    const group = byCode.get(details.code) || [];
    group.push({card, ...details, rarity: details.rarity || key(card.rarity)});
    byCode.set(details.code, group);
  }
  for (const row of rows) {
    const {sourceId, name} = row;
    const info = cardName(name);
    const codeMatches = byCode.get(info.code) || [];
    if (NON_JAPANESE.test(name) || SEALED.test(name)) {
      unmatched.push({sourceId, name, reason: 'non-japanese-or-sealed'});
      continue;
    }
    // English labels occur on Japanese cards. Only a specific numbered code can
    // stand in for the name when the catalog and source use different scripts.
    let candidates = codeMatches.filter(item => item.base === info.base
      || !JAPANESE.test(info.base) && (info.specificCode || codeMatches.length === 1) && JAPANESE.test(item.base));
    const rarity = info.rarity || key(row.rarity);
    if (rarity) candidates = candidates.filter(item => !item.rarity || item.rarity === rarity);
    if (info.edition) candidates = candidates.filter(item => item.edition === info.edition);
    if (info.finish) candidates = candidates.filter(item => item.finish === info.finish);
    for (const filter of [
      item => key(item.card.name) === key(name),
      item => item.title === info.title,
      item => item.base === info.base,
      item => rarity && item.rarity === rarity,
      item => item.set && (item.set === info.set || item.set === key(row.set)),
    ]) {
      const narrower = candidates.filter(filter);
      if (narrower.length) candidates = narrower;
    }
    if (!candidates.length) unmatched.push({sourceId, name, reason: codeMatches.length ? 'name-or-rarity' : 'code'});
    else if (candidates.length > 1) ambiguous.push({sourceId, name, candidateIds: candidates.map(item => item.card.id)});
    else {
      const {card} = candidates[0];
      const group = proposals.get(card.id) || [];
      group.push({row, card});
      proposals.set(card.id, group);
    }
  }
  for (const group of proposals.values()) {
    if (group.length === 1) matches.push(group[0]);
    else for (const {row, card} of group) {
      ambiguous.push({sourceId: row.sourceId, name: row.name, candidateIds: [card.id], reason: 'duplicate-source-match'});
    }
  }
  return {matches, ambiguous, unmatched};
}

function outlierReasons(price, mintore, previous) {
  const reasons = [];
  if (positivePrice(mintore) && (price > 3 * mintore || 3 * price < mintore)) reasons.push('mintore-ratio');
  if (positivePrice(previous) && price > 3 * previous) reasons.push('previous-day-jump');
  return reasons;
}

function mintoreObservation(card, proof) {
  for (const at of [proof.receipt?.observedAt, card.psa10ObservedAt, proof.sourceRun?.lastSuccessAt]) {
    const day = evidence.calendarDay(at);
    const checked = day && evidence.confirmation(card, day, proof);
    if (checked) return checked[0];
  }
  return null;
}

function snapshot(html, {cards, attemptedAt, fetchedAt, receipt, sourceRun, meta, previous, input}) {
  const {matches, ambiguous, unmatched} = matchCards(parsePage(html), cards);
  const yesterday = access.day(Date.parse(fetchedAt) - DAY);
  const previousPrices = previous?.date === yesterday
    ? new Map([...previous.cards, ...previous.dropped].map(row => [row.id, row.psaIndexPrice])) : new Map();
  const accepted = [], dropped = [];
  for (const {card, row} of matches) {
    const match = {id: card.id, psaIndexPrice: row.price, psaIndexDate: row.date,
      mintorePrice: positivePrice(card.snkPsa10Price) ? card.snkPsa10Price : null,
      mintoreObservedFor: mintoreObservation(card, {receipt, sourceRun, meta})};
    const prior = previousPrices.get(card.id);
    const reasons = row.price === null ? [] : outlierReasons(row.price, match.mintorePrice, prior);
    if (reasons.length) dropped.push({...match, name: card.name, reasons, previousPsaIndexPrice: prior ?? null});
    else accepted.push(match);
  }
  return {version: 1, input, fetch: {status: 'success', attemptedAt}, fetchedAt, date: access.day(Date.parse(fetchedAt)),
    counts: {matched: matches.length, ambiguous: ambiguous.length, unmatched: unmatched.length,
      dropped: dropped.length, missingPrice: accepted.filter(row => row.psaIndexPrice === null).length},
    cards: accepted, dropped, ambiguous, unmatched};
}

function read(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function buildSnapshot(root, html, times) {
  const data = file => read(path.join(root, 'data', file));
  return snapshot(html, {...times, cards: data('pokemon-cards.json'), receipt: data('psa10-observation-receipt.json'),
    sourceRun: data('update-status.json')?.sources?.toreca, meta: data('pokemon-cards-meta.json')});
}

async function run({root = ROOT, now = Date.now, fetchImpl = fetch, claim = access.claim} = {}) {
  const target = path.join(root, FILE);
  const release = lock(path.join(root, 'work/psa10-cross-source.lock'));
  try {
    const previous = read(target);
    const started = now();
    if (previous?.date === access.day(started) || !access.due(previous?.fetch?.attemptedAt, started)) return {status: 'not-due'};
    if (!await claim('psa-index', started) || access.day(started) !== access.day(now())) return {status: 'not-due'};
    const attemptedAt = new Date(now()).toISOString();
    const kept = {...previous, version: 1, input: 'live'};
    atomicWrite(target, {...kept, fetch: {status: 'interrupted', attemptedAt}}, 0);
    let result;
    try {
      const response = await fetchImpl(URL, {redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: {'user-agent': 'PokekaDataCollector/1.0'}});
      if (response.status !== 200) throw Error('HTTP ' + response.status);
      const html = await response.text();
      if (BLOCKED.test(html)) throw Error('Captcha or bot protection');
      result = buildSnapshot(root, html, {attemptedAt, fetchedAt: new Date(now()).toISOString(), previous, input: 'live'});
    } catch (error) {
      const status = /^HTTP (403|429|503)$/.test(error.message) || error.message === 'Captcha or bot protection' ? 'blocked' : 'error';
      atomicWrite(target, {...kept, fetch: {status, attemptedAt, reason: error.message}}, 0);
      return {status, reason: error.message};
    }
    atomicWrite(target, result, 0);
    return {status: 'success', ...result.counts};
  } finally {
    release();
  }
}

if (require.main === module) {
  const [flag, sample, output] = process.argv.slice(2);
  Promise.resolve().then(() => {
    if (flag === '--sample' && sample && output) {
      const fetchedAt = fs.statSync(sample).mtime.toISOString();
      const result = buildSnapshot(ROOT, fs.readFileSync(sample, 'utf8'),
        {attemptedAt: fetchedAt, fetchedAt, input: 'sample'});
      atomicWrite(output, result, 0);
      return result.counts;
    }
    if (flag || process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main') {
      throw Error('Live mode requires GitHub Actions on main. Local mode: --sample HTML OUTPUT');
    }
    return run();
  }).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {FILE, parsePage, matchCards, outlierReasons, snapshot, run};
