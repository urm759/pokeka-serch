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

// Printed set code to the name in PokeDATA's card page address, checked by hand on 2026-12-23.
// Outbound links only: PokeDATA prices stay cancelled and are not fetched, stored or shown.
const POKEDATA_SET_PAGES = Object.freeze({
  "M6": "Storm Emeralda", "M5": "Abyss Eve", "M4": "Ninja Spinner",
  "M3": "Nihil Zero", "M2A": "Mega Dream", "M2": "Inferno X",
  "M1S": "Mega Symphonia", "M1L": "Mega Brave", "M-P": "M-P Promos",
  "SV11B": "Black Bolt Japanese", "SV11W": "White Flare Japanese", "SV10": "Glory of Team Rocket",
  "SV9A": "Hot Air Arena", "SV9": "Battle Partners", "SV8A": "Terastal Festival ex",
  "SV8": "Super Electric Breaker", "SV7A": "Paradise Dragona", "SV7": "Stellar Miracle",
  "SV6A": "Night Wanderer", "SV6": "Mask of Change", "SV5A": "Crimson Haze",
  "SV5M": "Cyber Judge", "SV5K": "Wild Force", "SV4A": "Shiny Treasure ex",
  "SV4M": "Future Flash", "SV4K": "Ancient Roar", "SV3A": "Raging Surf",
  "SV3": "Ruler of the Black Flame", "SV2A": "Pokemon Card 151 Japanese", "SV2D": "Clay Burst",
  "SV2P": "Snow Hazard", "SV1A": "Triplet Beat", "SV1S": "Scarlet ex",
  "SV1V": "Violet ex", "SV-P": "SV-P Promos", "CLF": "Trading Card Game Classic Japanese Venusaur",
  "CLL": "Trading Card Game Classic Japanese Charizard", "CLK": "Trading Card Game Classic Japanese Blastoise", "S12A": "VSTAR Universe",
  "S12": "Paradigm Trigger", "S11A": "Incandescent Arcana", "S11": "Lost Abyss",
  "S10B": "Pokemon GO Japanese", "S10A": "Dark Phantasma", "S10P": "Space Juggler",
  "S10D": "Time Gazer", "S9A": "Battle Region", "S9": "Star Birth",
  "SN": "Start Deck 100 CoroCoro Comic Version", "SI": "Start Deck 100", "S8B": "VMAX Climax",
  "S8A-P": "Promo Card Pack 25th Anniversary Edition", "S8A": "25th Anniversary Collection", "S8": "Fusion Arts",
  "SP5": "V-UNION Special Card Sets", "S7D": "Towering Perfection", "S7R": "Blue Sky Stream",
  "SH": "Sword & Shield Family Pokémon Card Game", "SP4": "Eevee Heroes VMAX Special Set", "SGI": "Inteleon VMAX High-Class Deck",
  "S6A": "Eevee Heroes", "SGG": "Gengar VMAX High-Class Deck", "S6K": "Jet Black Spirit",
  "S6H": "Silver Lance", "S5A": "Matchless Fighter", "S5R": "Rapid Strike Master",
  "S5I": "Single Strike Master", "S4A": "Shiny Star V s4A", "S4": "Astonishing Volt Tackle",
  "S3A": "Legendary Heartbeat", "S3": "Infinity Zone", "S2A": "Explosive Walker",
  "S2": "Rebellion Crash", "S1A": "VMAX Rising", "S1H": "Shield",
  "S1W": "Sword", "S-P": "S-P Promos", "SM12A": "Tag Team GX All Stars",
  "SM12": "Alter Genesis", "SM11B": "Dream League", "SM11A": "Remix Bout",
  "SM11": "Miracle Twin", "SMM": "Tag Team GX Starter Sets", "SMP2": "Great Detective Pikachu",
  "SM10B": "Sky Legend", "SM10A": "GG End", "SML": "Sun & Moon Family Box",
  "SM10": "Double Blaze", "SM9B": "Full Metal Wall", "SM9A": "Night Unison",
  "SM9": "Tag Bolt", "SM8B": "GX Ultra Shiny", "SM8A": "Dark Order",
  "SM8": "Explosive Impact", "SM7B": "Fairy Rise", "SMH": "GX Starter Decks",
  "SM7A": "Thunderclap Spark", "SM7": "Charisma of the Cracked Sky", "SM6A": "Dragon Storm",
  "SM6B": "Champion Road", "SM6": "Forbidden Light Japanese", "SM5+": "Ultra Force",
  "SM5M": "Ultra Moon", "SM5S": "Ultra Sun", "SM4+": "GX Battle Boost",
  "SM4A": "Transdimensional Beast", "SM4S": "Awakened Heroes", "SM3+": "Shining Legends Japanese",
  "SM3H": "Seen the Rainbow Battle", "SM3N": "Light Consuming Darkness", "SM2+": "Facing a New Trial",
  "SMD": "Ash vs Team Rocket Deck Kit", "XY-BEST": "The Best of XY", "SM2L": "Alolan Moonlight",
  "SM2K": "Islands Await You", "SM1+": "Strength Expansion Pack Sun & Moon", "SM1S": "Collection Sun",
  "SM1M": "Collection Moon", "SM-P": "SM-P Promos", "CP6": "Expansion Pack 20th Anniversary",
  "CP5": "Mythical & Legendary Dream Shine Collection", "XY10": "Awakening Psychic King", "CP4": "Premium Champion Pack",
  "XY-20TH": "BREAK Starter Pack", "CP3": "PokéKyun Collection", "XY9": "Rage of the Broken Heavens",
  "CP2": "Legendary Shine Collection", "XY7": "Bandit Ring", "XY6": "Emerald Break",
  "CP1": "Magma Gang vs Aqua Gang: Double Crisis", "XY4": "Phantom Gate", "XY3": "Rising Fist",
  "XY2": "Wild Blaze", "MMB": "M Master Deck Build Box Power Style", "XY-P": "XY Promos",
  "EBB": "EX Battle Boost", "BW9": "Megalo Cannon", "BW7": "Plasma Gale",
  "DS": "Dragon Selection", "BW4": "Dark Rush", "BW-P": "Black & White Promos"
});

// PokeDATA shows raw, PSA 10 and PSA 9 on one page. A print it names differently or does not separate
// (mirror kinds, first editions, unlisted sets) keeps the eBay words instead, so no other print's price is opened.
// Its card page opens when the words given are part of its own name, so a number that has only one print
// (a promo or a number above the set size) is sent alone; the others need the name to pick the ordinary print.
function pokedataPath(card, name, setCode, number, denominator) {
  const set = Object.hasOwn(POKEDATA_SET_PAGES, setCode) && POKEDATA_SET_PAGES[setCode];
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
    const direct = pokedataPath(card, name, setCode, number, denominator);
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
