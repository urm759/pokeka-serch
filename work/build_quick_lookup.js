// The first answer of the card search: every card's name with its ギリギリライン, worked out before the page is published, so
// that a search shows it at once instead of after the page's own calculation (owner 12-29). Written into the Pages output
// only, never committed. The numbers come from app.js itself, opened the way the owner opens the search.
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..'), FILE = 'data/quick-lookup.json';
const enough = data => data?.cards?.length >= 5000 && Object.keys(data.lines || {}).length >= 20 && Array.isArray(data.none);
const LABEL = { priority: 'プライオリティ', value: 'バリュー' };

function calculate(at = new Date().toISOString()) {
  const { load } = require('./audit_search_profit_consistency');
  const { minimumAtPrice, checkedSheetLimits } = require('../sheet-limits-model');
  const api = load(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), at, { url: 'https://urm759.github.io/pokeka-serch/?q=x' });
  const digest = JSON.parse(fs.readFileSync(path.join(root, 'data/daily-digest.json'), 'utf8'));
  const age = Date.parse(at) - Date.parse(digest.auditAt), sheet = new Map();
  // Same rule as readPublishedSheet in app.js: a 早見表 card shows the digest's own lines, the highest first.
  if (age >= 0 && age <= 48 * 3600000) for (const row of digest.storeSheet?.rows || []) {
    const plans = (row.plans || []).filter(plan => plan.limits?.stress > 0).sort((a, b) => b.limits.stress - a.limits.stress)
      .map(plan => [plan.label, plan.limits.stress, plan.stressProfit, plan.stressAnnual]);
    if (plans.length) sheet.set(row.id, plans);
  }
  const lines = new Map(), none = new Set();
  for (const card of api.prepareCalculatedCards(api.state.cards)) {
    const id = String(card.id);
    if (sheet.has(id)) { lines.set(id, sheet.get(id)); continue; }
    const atPrice = minimumAtPrice(api, card, { skipUnset: true }), stress = checkedSheetLimits(api, card, atPrice, false)?.stress;
    if (stress > 0) { const { profit, annual } = atPrice(stress).search; lines.set(id, [[LABEL[api.state.psaPlan] || '', stress, profit, annual]]); }
    else if (card.psa10 > 0) none.add(id);
  }
  return { at, sheetAt: sheet.size ? digest.auditAt : null, lines, none };
}

function pack({ at, sheetAt = null, lines, none }, entries) {
  const { isForeignEdition } = require('../quick-look');
  const cards = [], out = {}, noLine = [];
  for (const entry of entries) {
    if (isForeignEdition({ name: entry.n, language: entry.j })) continue;
    const id = String(entry.id), at = cards.length, printed = String(entry.n || '').match(/\[([^\s\]]+) ([^\]]+)\]/);
    // The set and the number are printed in nearly every name; only the others are written out.
    const row = [id, entry.n, printed?.[1] === entry.s ? 0 : entry.s || '', printed?.[2] === entry.no ? 0 : entry.no || '', entry.r || 0, entry.a?.length ? entry.a : 0];
    while (row.at(-1) === 0) row.pop();
    cards.push(row);
    if (lines.has(id)) out[at] = lines.get(id).map(([label, ...numbers]) => [label, ...numbers.map(value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null)]);
    else if (none.has(id)) noLine.push(at);
  }
  return { version: 1, at, sheetAt, commit: process.env.GITHUB_SHA || null, cards, lines: out, none: noLine };
}

function write(site, result = calculate()) {
  const entries = JSON.parse(fs.readFileSync(path.join(root, 'data/card-catalog/search-index.json'), 'utf8')).cards;
  const data = pack(result, entries);
  if (!enough(data)) throw Error(`先出しの一覧が少なすぎます（カード ${data.cards.length}・ライン ${Object.keys(data.lines).length}）`);
  fs.writeFileSync(path.join(site, FILE), JSON.stringify(data));
  return data;
}

if (require.main === module) {
  // Without this file the search still works, only later, so a failure must not stop the publication. It is reported here
  // and by check_pages_release.js, which looks for the file on the live site.
  try {
    const data = write(process.argv[2] || path.join(root, '_site'));
    console.log(`先出しの一覧：カード ${data.cards.length}枚・ラインあり ${Object.keys(data.lines).length}枚・条件内の買値なし ${data.none.length}枚`);
  } catch (error) {
    console.log('::error title=先出しの一覧を作れません::' + String(error.message).split('\n')[0]);
  }
}
module.exports = { FILE, enough, calculate, pack, write };
