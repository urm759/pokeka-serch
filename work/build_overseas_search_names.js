const fs = require('node:fs');
const path = require('node:path');
const { decodeName } = require('./gemrate_identity_match');

const root = path.join(__dirname, '..');
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const clean = text => decodeName(text).normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”「」『』]/g, '"').replace(/\s+/g, ' ').trim();
const hasEnglishName = text => /^[\p{Script=Latin}\p{Script=Greek}\d .,'&+():!?#%/×★☆-]+$/u.test(text) && /[a-z]/i.test(text);

function printedNumber(text) {
  const print = clean(text).toUpperCase();
  const promo = print.match(/^(?:PROMO\s*)?(\d+)\s*[/ ]\s*([A-Z0-9]+-P)$/);
  if (promo) return [promo[2], promo[1], null];
  const match = print.match(/^([A-Z0-9+-]+)\s+((?:NO\.\s*)?\d+[A-Z]?)(?:\s*\/\s*(\d+|[A-Z0-9]+-P))?$/);
  if (!match || (match[3]?.endsWith('-P') && match[3] !== match[1])) return null;
  return [match[1], match[2].replace(/^NO\.\s*/, ''), /^\d+$/.test(match[3]) ? match[3] : null];
}

function searchableName(value) {
  return clean(value).replace(/(?:\s*:\s*|\s+)(?:PROMO|MUR|BWR|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR|SA|MA|R|C|U|P)(?=\s*[:(]|\s*$)/gi, '')
    .replace(/\s*:\s*1ED\b/gi, ' 1st Edition').replace(/\s*:\s*$/, '').trim();
}

function snkrNames(card, saved, print) {
  if (!saved || saved.url !== card.snkUrl) return null;
  const match = clean(saved.englishName).match(/^([^\[]+)\[([^\]]+)\]\s*\((.+)\)\s*"?$/);
  if (!match || JSON.stringify(printedNumber(match[2])) !== JSON.stringify(print)) return null;
  const set = match[3].match(/"([^"]+)"/)?.[1] || match[3];
  return [searchableName(match[1]), set.replace(/\s*×\s*Pokemon Card Game$/i, '').trim()];
}

// PokeDATA shows raw, PSA 10 and PSA 9 on one page. A print it names differently or does not separate
// (mirror kinds, first editions, unlisted sets) keeps the eBay words instead, so no other print's price is opened.
// Its card page opens when the words given are part of its own name, so a number that has only one print
// (a promo or a number above the set size) is sent alone; the others need the name to pick the ordinary print.
function pokedataPath(sets, card, name, setCode, number, denominator) {
  const set = Object.hasOwn(sets, setCode) && sets[setCode];
  if (!set || /1ED|初版|開封|エラー|再販|再録/i.test(card.name) || /resale|reprint|error|opened?\b/i.test(name)) return null;
  const [base, print = '', ...more] = name.replace(/[☆★]/g, '').replace(/\s*\([^)]*\)/g, '').split(/\s*:\s*/).map(part => part.trim());
  const masterBall = /^Master Ball Mirror$/i.test(print), digits = number.match(/^\d+$/)?.[0];
  const alone = !masterBall && (denominator === null || Number(digits) > Number(denominator));
  if (!base || !digits || !alone && (more.length || print && !masterBall) || /ミラー/.test(card.name) && !masterBall) return null;
  const part = text => encodeURIComponent(text).replace(/%20/g, '+');
  return part(set) + '/' + part([alone ? '' : base, masterBall ? 'Master Ball' : '', digits].filter(Boolean).join(' '));
}

function gemRateSetName(value, setCode) {
  const title = clean(value).replace(/^Pokemon Japanese\s+/i, '')
    .replace(/^(?:Sword & Shield|Sun & Moon)\s+/i, '');
  const prefix = setCode + '-';
  return title.toUpperCase().startsWith(prefix) ? title.slice(prefix.length) : title;
}

function gemRateNames(card, reviewed, [setCode, number, denominator]) {
  if (!reviewed || reviewed.language !== 'Japanese' || reviewed.catalogName !== card.name
    || reviewed.setCode !== setCode || Number(reviewed.number) !== Number(number)
    || reviewed.denominator !== Number(denominator)) return null;
  return [searchableName(reviewed.sourceName.replace(/^Full Art\//i, '').replace(/-Holo$/i, '')),
    gemRateSetName(reviewed.set, setCode)];
}

function build() {
  const catalog = read('data/pokemon-cards.json');
  const english = read('work/snkr_english_names.json').cards;
  const pokedataSets = read('work/pokedata-link-sets.json').sets;
  const reviewed = new Map(read('work/gemrate-reviewed-additions.json').cards.map(row => [row.cardId, row]));
  const setNames = new Map(read('work/gemrate-reviewed-sets.json').sets
    .filter(set => set.language === 'Japanese' && set.setCode && set.denominator)
    .map(set => [set.setCode + '/' + set.denominator, gemRateSetName(set.set, set.setCode)]));
  const shards = Array.from({ length: 16 }, () => Object.create(null));
  const counts = { pokedata: 0, snkr: 0, gemRate: 0, reviewedSet: 0 };
  for (const card of catalog) {
    if (card.language !== 'ja' || !card.identityKey || card.identityReviewRequired
      || /未開封|[2-9]\s*枚セット|エラー版/.test(card.name)) continue;
    const print = printedNumber(card.name.match(/\[([^\]]+)\]/)?.[1]);
    if (!print) continue;
    const snkr = snkrNames(card, english[card.id], print);
    const [setCode, number, denominator] = print;
    const reviewedSet = setNames.get(setCode + '/' + Number(denominator));
    const names = snkr && hasEnglishName(snkr[0]) && hasEnglishName(reviewedSet || snkr[1])
      ? snkr : gemRateNames(card, reviewed.get(card.id), print);
    if (!names) continue;
    const [name, product] = names;
    const set = reviewedSet || product;
    if (!hasEnglishName(name) || !hasEnglishName(set)) continue;
    const printed = denominator ? number + '/' + denominator : setCode + ' ' + number;
    // Match overseasGlanceShard in app.js, also used by other detail-only data.
    let hash = 0;
    for (const char of card.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    const direct = pokedataPath(pokedataSets, card, name, setCode, number, denominator);
    if (direct) counts.pokedata++;
    const row = direct ? [card.identityKey, direct] : [card.identityKey, name, set, printed];
    shards[hash % shards.length][card.id] = row;
    counts[names === snkr ? 'snkr' : 'gemRate']++;
    if (reviewedSet) counts.reviewedSet++;
  }
  // Static assets are outside the startup UI data manifest.
  const directory = path.join(root, 'assets/overseas-search');
  fs.mkdirSync(directory, { recursive: true });
  for (const [index, cards] of shards.entries()) {
    fs.writeFileSync(path.join(directory, index + '.json'), JSON.stringify({ version: 1, cards }) + '\n');
  }
  console.log(JSON.stringify({ catalog: catalog.length, ...counts }));
}

if (require.main === module) build();
module.exports = { pokedataPath };
