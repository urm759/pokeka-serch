const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {load} = require('./audit_search_profit_consistency');
const {searchModeProfiles} = require('./search_profile_variants');

const root = path.join(__dirname, '..');
const base = process.argv[2] || '639ecfd86516e1baef928546b158dce3591facc6';
const targetFile = 'work/search-profile-targets.json';
const git = (...args) => execFileSync('git', args, {cwd:root,encoding:'utf8',maxBuffer:32*1024*1024});
const read = (ref, file) => JSON.parse(git('show', ref + ':' + file));
const current = read(base, targetFile);
const events = current.transitionLog;
const outs = events.filter(e => e.e === 'out');
assert(outs.length > 0);
const profileUrls = new Map(searchModeProfiles(read(base, 'work/priority-search-profiles.json')).map(p => [p.id, p.url]));
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const widths = [0.02, 0.05, 0.10];
const results = widths.map(width => ({width, retained:new Set(), returnedLater:new Set(), returnedWhileRetained:new Set(), active:new Map(), delayed:0, cancelledReturns:0, hiddenOuts:0}));
const allowed = new Set(['利益条件','仕入れ余裕率条件','単体年換算資金効率条件','国内PSA9比率']);
const key = e => e.profile + ':' + e.id;
const eventTimes = new Map();
for (const event of events) {
  if (!eventTimes.has(event.at)) eventTimes.set(event.at, []);
  eventTimes.get(event.at).push(event);
}
const returnsLater = event => events.some(e => e.e === 'in' && key(e) === key(event) && e.at > event.at);
const start = events[0].at;
const since = new Date(Date.parse(start) - 86400000).toISOString();
const snapshots = new Map();
for (const ref of git('log','--format=%H','--reverse','--since='+since,base,'--',targetFile).trim().split(/\s+/)) {
  const data = read(ref, targetFile);
  if (!snapshots.has(data.at)) snapshots.set(data.at, {ref,data});
}
assert([...eventTimes.keys()].every(at => snapshots.has(at)), 'every logged time must have a saved evaluation');
const sorted = [...snapshots.values()].sort((a,b) => a.data.at.localeCompare(b.data.at));
let checked = 0;
const mismatches = [];
function ready(facts) {
  return facts?.purchase?.available === true && facts.purchase.fresh === true && !facts.specificationHeld
    && !facts.dataQuality?.dataShortage && !facts.dataQuality?.manualReview
    && !(facts.dataQuality?.dataAnomaly && !facts.dataQuality.dataAnomalyIsolated)
    && !facts.priceReview?.conflicted && !facts.priceReview?.integrityDisputed;
}

let previousProfiles = new Map();
for (const {ref,data} of sorted) {
  const profiles = new Map(data.profiles.map(p => [p.id,p]));
  const departures = new Map((data.pendingDepartures || []).map(d => [key(d),d]));
  const observed = eventTimes.get(data.at) || [];
  const outgoing = new Map(observed.filter(e => e.e === 'out').map(e => [key(e),e]));
  const incoming = new Set(observed.filter(e => e.e === 'in').map(key));
  const settings = new Set(observed.filter(e => e.e === 'settings').map(e => e.profile));
  const inspect = new Map(outgoing);
  for (const r of results) for (const [id,item] of r.active) inspect.set(id,item);
  const matches = new Map();
  for (const [profile,p] of profiles) {
    const test = [];
    for (const [id,item] of inspect) {
      if (item.profile !== profile || p.urlsMatched.includes(item.id) || settings.has(profile)) continue;
      const record = departures.get(id);
      assert(record, 'missing departure snapshot ' + data.at + ' ' + id);
      const {after} = record;
      const excluded = after?.exclusions || [];
      if (!ready(after) || !excluded.length || excluded.some(reason => !allowed.has(reason))) continue;
      if (outgoing.has(id) && !results.some(r => r.active.has(id))
          && !ready(previousProfiles.get(profile)?.qualifiedFacts?.[item.id] || record.before)) continue;
      test.push([id,item,excluded]);
    }
    if (!test.length) continue;
    const url = profileUrls.get(profile);
    assert(url, profile);
    const api = load(app, data.at, {url,dataRef:ref});
    assert.deepEqual(api.missingHistoricalInputs, []);
    const ids = new Set(test.map(([,item]) => item.id));
    let rows = new Map(api.prepareCalculatedCards(api.state.cards.filter(c => ids.has(c.id))).map(c => [c.id,c]));
    const same = (a,b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    if (test.some(([,item,reasons]) => !rows.has(item.id) || !same(api.cardSearchExclusions(rows.get(item.id)),reasons))) {
      rows = new Map(api.prepareCalculatedCards(api.state.cards).filter(c => ids.has(c.id)).map(c => [c.id,c]));
    }
    for (const [id,item,reasons] of test) {
      const card = rows.get(item.id);
      const actual = card ? api.cardSearchExclusions(card) : [];
      if (!same(actual,reasons)) { mismatches.push({at:data.at,id,recorded:reasons,actual}); continue; }
      checked++;
      if (!api.candidateBoundaryEvidence(card, Date.parse(data.at))) continue;
      matches.set(id, widths.map(width => api.candidateBoundaryMatch(card, actual, api.candidateBoundaryBounds(api.state,width))));
    }
  }
  for (const [i,r] of results.entries()) {
    for (const [id,item] of r.active) {
      if (settings.has(item.profile)) { r.active.delete(id); continue; }
      if (incoming.has(id)) {
        r.returnedWhileRetained.add(item.id);
        r.cancelledReturns++;
        r.active.delete(id);
      } else if (!matches.get(id)?.[i]) {
        r.delayed++;
        r.active.delete(id);
      }
    }
    for (const [id,item] of outgoing) {
      if (!matches.get(id)?.[i]) continue;
      r.retained.add(item.id);
      if (returnsLater(item)) r.returnedLater.add(item.id);
      r.hiddenOuts++;
      r.active.set(id,item);
    }
  }
  previousProfiles = profiles;
}
const summary = results.map(r => ({width:r.width, transitionsAvoided:r.hiddenOuts+r.cancelledReturns-r.delayed,
  retainedCards:r.retained.size, returnedCards:r.returnedLater.size, returnedWhileRetainedCards:r.returnedWhileRetained.size, heldDepartures:r.hiddenOuts,
  returnsWithoutFlicker:r.cancelledReturns, delayedDepartures:r.delayed, stillRetained:r.active.size}));
const baseline = {departures:outs.length,cards:new Set(outs.map(e => e.id)).size,
  returnedCards:new Set(outs.filter(returnsLater).map(e => e.id)).size};
console.log(JSON.stringify({baseline,snapshots:sorted.filter(s=>s.data.at>=start).length,checked,mismatches,summary},null,2));
assert.equal(mismatches.length, 0, 'historical numeric candidates must reproduce their recorded strict reasons');
