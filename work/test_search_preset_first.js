'use strict';
// The search leaves out the detailed reasons of cards outside the preset. The candidates, their order and the
// counts by reason must be the same as when every reason of every card is worked out.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const {load} = require('./audit_search_profit_consistency');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const at = new Date().toISOString();
const api = load(app, at);
api.state.listingCurrentMax = null; // read later by the page, not by this loader
const cards = api.prepareCalculatedCards(api.state.cards);
const base = {...api.state};
const ids = rows => Array.from(rows, card => card.id);

function expected() {
  const rows = cards.map(card => ({card, inside: api.presetQualifications(card).combined, reasons: api.cardSearchExclusions(card)}));
  const overlap = {};
  for (const row of rows) if (row.inside) for (const reason of new Set(row.reasons)) overlap[reason] = (overlap[reason] || 0) + 1;
  return {rows, strict: ids(rows.filter(row => !row.reasons.length).map(row => row.card)), overlap};
}

let outside = 0, listed = 0;
for (const [name, set] of [
  ['site conditions', {}],
  ['店頭向け', {storeNearCap: true}],
  ['near misses', {candidateBoundary: true}],
  ['loose conditions', {minRoi: null, minExpectedRoiFilter: null, minExpectedProfitFilter: null, efficiencyMin: null, psa9RatioMin: null}],
  ['name', {q: 'リザードン'}],
  ['diagnosis by name', {q: 'リザードン', diagnosticSearch: true}],
]) {
  Object.assign(api.state, base, {purchaseMode: 'combined'}, set);
  const full = expected();
  const audit = api.buildSearchAudit(cards, {includePresets: false});
  const result = api.candidateSearchResults(cards);
  assert.deepEqual(ids(result.strict), full.strict, name + ': same candidates in the same order');
  if (!api.state.diagnosticSearch) {
    assert.deepEqual(JSON.parse(JSON.stringify(audit.overlap)), full.overlap, name + ': same counts by reason');
    // What the shortcut relies on: a card outside the preset is never a candidate, not even through 店頭向け.
    for (const row of full.rows) if (!row.inside) { outside++; assert(row.reasons.length > 0, name + ': ' + row.card.id); }
  }
  listed += full.strict.length;
}
assert(outside > 0 && listed > 0, 'both kinds of cards were compared');
console.log(`PASS preset first: same candidates and reason counts; ${cards.length} cards, ${outside} checks outside the preset`);
