// ポケカナウ (pokecanow.com): PSA10 prices and how often they sell on flea markets, kept behind the scenes as a stand-in for みんトレ.
// Owner 2026-12-31「取り込むのはどう？みんトレ依存から抜け出せそう」→「作って」: once a day, about 150 pages.
// Nothing reads this record: no price, limit, candidate or page uses it until the owner decides so from the daily comparison.
// The page never states how many PSA10 sold, so only a coarse step of that count is kept (this repository is public).
const fs = require('node:fs');
const path = require('node:path');
const access = require('./daily_shop_access');

const ROOT = path.join(__dirname, '..');
const FILE = 'work/pokecanow-psa10.json';
const LINKS = 'work/pokecanow-links.json';
const HISTORY = 'work/pokecanow-psa10-comparison.json';
const SITE = 'https://pokecanow.com/';
const DAY = 86400000;
const PAGE_LIMIT = 150, PACKS_A_DAY = 5, SITEMAP_DAYS = 7, RECENT_DAYS = 7, NEAR = 0.1;
const TARGET_PSA10 = 10000, TARGET_TRADES = 5;
const STEPS = [50, 20, 10, 5, 1, 0];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const price = value => Number.isFinite(value) && value > 0;
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const days = (from, to) => (Date.parse(to) - Date.parse(from)) / DAY;
const failure = message => Object.assign(Error(message), {format: true});

// --- matching: set, number and name must all agree, one card on each side ---
const plain = text => String(text || '').normalize('NFKC').toUpperCase().replace(/[^0-9A-Zぁ-んァ-ヶー一-龠]/g, '');
const RARITY = /\s(?:SAR|SR|HR|UR|AR|CSR|CHR|SSR|SA|RRR|RR|R|MUR|PROMO|P|C|U|TR|S|K|A|H|BWR|MA)(?:仕様)?(?::.*)?\s*$/;
const plainName = text => plain(String(text || '').normalize('NFKC').split('[')[0].split(':')[0].replace(/\(.*?\)/g, ' ').replace(RARITY, ''));
// The site has one row for all printings, so a mirror or a first edition would get the ordinary card's price.
const OTHER_PRINTING = /1ED|ミラー/;
function number(text) {
  const m = String(text || '').normalize('NFKC').match(/(\d{1,3})\s*\/\s*([0-9A-Z-]+)/i);
  return m ? Number(m[1]) + '/' + plain(m[2]).replace(/^0+/, '') : null;
}
function ourKey(card) {
  const promo = String(card.model || '').match(/^([A-Z0-9]+-P)\s*(\d+)/i) || String(card.name || '').match(/\[([A-Z0-9]+-P)\s+(\d+)/i);
  const n = promo ? Number(promo[2]) + '/' + plain(promo[1]) : number(card.model);
  // SM1+ is filed as SM1 here and as sm1p there.
  const plus = String(card.name || '').match(/\[(SM\d)\+\s/i);
  const set = plus ? plus[1].toUpperCase() + 'P' : plain(card.setCode);
  return n && set ? set + '|' + n : null;
}

// The pack page lists every card as a link; its caption holds the name, rarity and number.
function parsePack(html, pack) {
  const rows = [];
  for (const m of html.matchAll(/<tr[\s\S]*?<\/tr>/g)) {
    const slug = m[0].match(/href="\/cards\/([A-Za-z0-9_-]+)\/?"/)?.[1];
    if (!slug) continue;
    const text = m[0].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
    rows.push({slug, text, key: plain(pack) + '|' + number(text)});
  }
  // Three starter sets are listed without any card: that is an empty pack, not a changed page.
  if (!rows.length && (html.includes('/cards/') || !html.includes('収録カード'))) throw failure('パックの一覧の形が違う');
  return rows;
}

function link(rows, cards, linked) {
  const ours = new Map(), theirs = new Map(), taken = new Set(Object.values(linked)), result = {...linked};
  for (const card of cards) {
    const key = card.language === 'ja' && !card.identityReviewRequired && !OTHER_PRINTING.test(String(card.name).split('[')[0]) && ourKey(card);
    if (key) ours.set(key, [...(ours.get(key) || []), card]);
  }
  for (const row of rows) theirs.set(row.key, [...(theirs.get(row.key) || []), row]);
  for (const [key, found] of theirs) {
    const own = ours.get(key) || [];
    for (const row of found) {
      const hits = own.filter(card => plain(row.text).includes(plainName(card.name)) && plainName(card.name).length > 1);
      if (hits.length !== 1 || result[hits[0].id] || taken.has(row.slug)) continue;
      if (found.filter(other => plain(other.text).includes(plainName(hits[0].name))).length !== 1) continue;
      result[hits[0].id] = row.slug;
      taken.add(row.slug);
    }
  }
  return result;
}

// --- one card page ---
function series(text, key) {
  const start = text.indexOf('"' + key + '":[');
  if (start < 0) return null;
  const from = text.indexOf('[', start), to = text.indexOf(']', from);
  return JSON.parse(text.slice(from, to + 1)).filter(row => DATE.test(row?.date) && price(row.median) && row.n > 0);
}
function parseCard(html, slug) {
  const text = html.replace(/\\"/g, '"'), at = text.indexOf('{"card_id":"' + slug + '"');
  const own = at < 0 ? '' : text.slice(at, at + 600), psa10 = series(text, 'psa10');
  const updated = html.replace(/<!--[\s\S]*?-->/g, '').match(/最終更新:\s*(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (!own || !psa10 || !updated) throw failure('カードのページの形が違う');
  const asOf = [updated[1], updated[2].padStart(2, '0'), updated[3].padStart(2, '0')].join('-');
  const latest = Number(own.match(/"psa10_price":(\d+)/)?.[1]);
  const from = new Date(Date.parse(asOf) - 30 * DAY).toISOString().slice(0, 10);
  const sold = psa10.filter(row => row.date > from).reduce((sum, row) => sum + row.n, 0);
  return {asOf, row: price(latest) && psa10.length ? [latest, psa10.at(-1).date, STEPS.find(step => sold >= step)] : null};
}

// A pack みんトレ has hardly priced yet: at least half of its cards worth grading have no PSA10 price there (owner 2027-01-01).
// Its cards take their turn with the rest, inside the same daily page limit.
const NEW_PACK_RAW = 1500, NEW_PACK_CARDS = 3;
function newPackCards(cards) {
  const packs = new Map();
  for (const card of cards) if (card.setCode && card.language === 'ja' && !card.identityReviewRequired && card.price >= NEW_PACK_RAW)
    packs.set(card.setCode, [...(packs.get(card.setCode) || []), card]);
  return new Set([...packs.values()].flatMap(rows => {
    const open = rows.filter(card => !price(card.snkPsa10Price));
    return open.length >= NEW_PACK_CARDS && open.length * 2 >= rows.length ? open.map(card => card.id) : [];
  }));
}

// --- what to read today: the sheet and the candidates every day, the rest in turn, a few pack lists for new cards ---
function plan(cards, digest, links, record, day) {
  const wanted = new Set([...(digest?.storeSheet?.rows || []), ...(digest?.profiles || []).flatMap(p => p.candidates || [])].map(row => row.id));
  const last = id => record?.cards?.[id]?.[3] || record?.missing?.[id] || '';
  const fresh = newPackCards(cards);
  const oldest = (a, b) => last(a) < last(b) ? -1 : last(a) > last(b) ? 1 : fresh.has(b) - fresh.has(a) || (a < b ? -1 : 1);
  const daily = [...wanted].filter(id => links.cards[id]).sort(oldest);
  const rest = cards.filter(card => links.cards[card.id] && !wanted.has(card.id) && (fresh.has(card.id) || card.snkPsa10Price >= TARGET_PSA10 && card.p10tv30 >= TARGET_TRADES))
    .map(card => card.id).sort(oldest);
  const packs = Object.entries(links.packs).sort(([a, x], [b, y]) => x < y ? -1 : x > y ? 1 : a < b ? -1 : 1).slice(0, PACKS_A_DAY).map(([pack]) => pack);
  const sitemap = !links.sitemapAt || days(links.sitemapAt, day) >= SITEMAP_DAYS;
  const room = PAGE_LIMIT - packs.length - (sitemap ? 1 : 0);
  return {sitemap, packs, ids: [...daily, ...rest].slice(0, room), daily: daily.length, rest: rest.length};
}

function compare(found, readToday, day, cards, digest) {
  const byId = new Map(cards.map(card => [card.id, card])), sheet = (digest?.storeSheet?.rows || []).map(row => row.id);
  const ratios = readToday.filter(id => found[id] && days(found[id][1], day) <= RECENT_DAYS && price(byId.get(id)?.snkPsa10Price))
    .map(id => found[id][0] / byId.get(id).snkPsa10Price).sort((a, b) => a - b);
  return {read: readToday.length, cards: Object.keys(found).length, recent: ratios.length,
    near: ratios.filter(ratio => Math.abs(ratio - 1) <= NEAR).length,
    median: ratios.length ? Math.round(ratios[Math.floor((ratios.length - 1) / 2)] * 1000) / 1000 : null,
    sheet: [sheet.filter(id => found[id]).length, sheet.length]};
}

const sorted = object => Object.entries(object || {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const lines = object => '{\n' + sorted(object).map(([key, value]) => JSON.stringify(key) + ':' + JSON.stringify(value)).join(',\n') + '\n}';
const stringify = ({cards, ...head}) => JSON.stringify(head).slice(0, -1) + ',"cards":' + lines(cards) + '}\n';
function write(file, text) {
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
}

async function run({root = ROOT, now = Date.now, readListed = access.readListed, claim = access.claim} = {}) {
  const at = file => path.join(root, file), previous = read(at(FILE)), started = now(), day = access.day(started);
  // Refused once: never asked again until a person has looked and cleared it.
  if (previous?.fetch?.status === 'blocked') return {status: 'held', reason: previous.fetch.reason};
  if (!access.due(previous?.fetch?.attemptedAt, started) || !await claim('pokecanow', started)) return {status: 'not-due'};
  const catalog = read(at('data/pokemon-cards.json')), cards = Array.isArray(catalog) ? catalog : catalog?.cards || [];
  const digest = read(at('data/daily-digest.json')), links = {cards: {}, packs: {}, sitemapAt: null, ...read(at(LINKS))};
  const todo = plan(cards, digest, links, previous, day), slugs = new Map(todo.ids.map(id => [SITE + 'cards/' + links.cards[id] + '/', id]));
  const urls = [...(todo.sitemap ? [SITE + 'sitemap.xml'] : []), ...todo.packs.map(pack => SITE + 'packs/' + pack + '/'), ...slugs.keys()];
  const found = {...previous?.cards}, missing = {...previous?.missing}, readToday = [];
  let pages = 0, broken = 0, asOf = previous?.asOf || null, status = 'success', reason = null, formatReason = null;
  const consume = (body, _at, url) => {
    pages++;
    const id = slugs.get(url), pack = url.match(/\/packs\/([^/]+)\/$/)?.[1];
    try {
      if (body == null) {
        // The page is gone. The card waits its turn again; a missing pack list is simply tried again later.
        if (id) { delete found[id]; missing[id] = day; } else if (pack) links.packs[pack] = day;
      } else if (id) {
        const card = parseCard(body, links.cards[id]);
        if (card.asOf > day) throw failure('日付が先の日になっている');
        if (!asOf || card.asOf > asOf) asOf = card.asOf;
        if (card.row) { found[id] = [...card.row, day]; delete missing[id]; readToday.push(id); } else { delete found[id]; missing[id] = day; }
      } else if (pack) {
        links.cards = link(parsePack(body, pack), cards, links.cards);
        links.packs[pack] = day;
      } else {
        const packs = [...body.matchAll(/\/packs\/([a-z0-9-]+)\/?</g)].map(m => m[1]);
        if (!packs.length) throw failure('サイトマップの形が違う');
        for (const name of packs) links.packs[name] ??= '';
        links.sitemapAt = day;
      }
    } catch (error) {
      if (!error.format && !(error instanceof SyntaxError)) throw error;
      formatReason = error.format ? error.message : 'カードのページの形が違う';
      // Ten changed pages are enough to know: stop asking for today.
      if (++broken >= 10) throw Error(formatReason);
    }
  };
  try {
    await readListed('pokecanow', urls, consume, {now});
    if (!readToday.length) throw Error(formatReason || '読めたカードがない');
  } catch (error) {
    status = [403, 429, 503].includes(error.status) || /ボット確認/.test(error.message) ? 'blocked' : 'error';
    reason = error.message;
  }
  const attemptedAt = new Date(started).toISOString(), ok = readToday.length > 0;
  write(at(FILE), stringify({version: 1, source: SITE, columns: ['PSA10直近5件の真ん中', '最後に売れた日', '30日の件数の段階（以上）', '読んだ日'],
    fetch: {status, attemptedAt, pages, broken, ...(reason && {reason})}, date: ok ? day : previous?.date || null, asOf, missing, cards: found}));
  write(at(LINKS), JSON.stringify({version: 1, sitemapAt: links.sitemapAt}).slice(0, -1) + ',"packs":' + lines(links.packs) + ',"cards":' + lines(links.cards) + '}\n');
  const summary = compare(found, readToday, day, cards, digest);
  if (ok) write(at(HISTORY), lines({...read(at(HISTORY)), [day]: summary}) + '\n');
  return {status, pages, broken, ...summary, ...(reason && {reason})};
}

// For progress_watch: a refusal, three days without a good read, or a site whose own date stopped moving.
const STALE_DAYS = 3;
function watch(record, now) {
  if (!record?.fetch) return {status: 'unknown'};
  const today = access.day(now), old = day => !DATE.test(day || '') || days(day, today) > STALE_DAYS;
  const reason = record.fetch.status === 'blocked' ? `アクセスを断られた（${record.fetch.reason}）`
    : old(record.date) ? record.fetch.reason || '3日より長く読めていない' : old(record.asOf) ? '向こうの更新が止まっている' : null;
  return {status: reason ? 'stopped' : 'ok', observationDate: record.asOf || null, reason};
}

if (require.main === module) {
  run().then(result => {
    console.log(JSON.stringify(result));
    if (!['success', 'not-due'].includes(result.status)) console.log('::warning::ポケカナウ: ' + result.reason);
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = {FILE, LINKS, HISTORY, PAGE_LIMIT, parsePack, parseCard, link, plan, compare, run, watch};
