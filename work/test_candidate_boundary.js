const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {load} = require('./audit_search_profit_consistency');
const {searchModeProfiles} = require('./search_profile_variants');
const explorationMetrics = require('../exploration-metrics');
const decisionModel = require('../decision-model');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const at = require('./search-profile-targets.json').at;
const now = Date.parse(at);
const {state, candidateSearchResults, candidateBoundaryBounds} = vm.runInNewContext(
  app.slice(app.indexOf('const CANDIDATE_BOUNDARY_WIDTH'), app.indexOf('let commitCardRows;')) +
    '\n({state,candidateSearchResults,candidateBoundaryBounds})',
  {
    state:{candidateBoundary:true,purchaseMode:'specified',goConfidenceFilter:'all',minExpectedProfitFilter:5000},
    Date:{now:()=>now},
    explorationMetrics,
    decisionModel,
    cardSearchExclusions: card => card.profit >= 5000 ? [] : card.reasons || ['利益条件'],
    withSettingsPass: run => run(),
    passesCardSearch: card => card.profit >= 5000,
    computeCardSearchExclusions: (card, options, bounds) => card.profit >= bounds.minExpectedProfitFilter ? [] : ['利益条件'],
    buildShareUrl: () => new URL('https://example.invalid/?preset=specified&sort=profit&candidateBoundary=1'),
    localStorage:{getItem:()=>null,setItem(){}},
  },
);
const offer = {value:15000,fresh:true,available:true,updatedAt:at,inventoryAt:at};
const fresh = {id:'known',profit:5000,currentStoreOffer:offer,goConfidence:'GO・確認済み'};
const near = {...fresh,profit:4900};
const deep = {...fresh,profit:4899};
assert.equal(candidateBoundaryBounds({purchaseHeadroomMin:-25,psa9RatioMax:120,minExpectedRoiFilter:0},0.02).purchaseHeadroomMin,-25.5);
assert.equal(candidateBoundaryBounds({psa9RatioMax:120},0.02).psa9RatioMax,122.4);
assert.equal(candidateBoundaryBounds({minExpectedRoiFilter:0},0.02).minExpectedRoiFilter,0);
assert.equal(candidateSearchResults([near]).boundary.size,0,'history starts empty');
assert.equal(candidateSearchResults([fresh]).strict[0],fresh);
assert(candidateSearchResults([near]).boundary.has(near),'inclusive threshold');
assert(candidateSearchResults([near]).boundary.has(near),'multiple renders may retain a card');
assert.equal(candidateSearchResults([deep]).boundary.size,0,'leave immediately after the width is exceeded');
assert.equal(candidateSearchResults([near]).boundary.size,0,'a dropped card needs to strictly qualify again');
for (const row of [
  {...near,currentStoreOffer:{...offer,available:false}},
  {...near,currentStoreOffer:{...offer,inventoryAt:'2026-11-26T00:00:00Z'}},
  {...near,dataQuality:{dataShortage:true}},
  {...near,reasons:['利益条件','プリセット条件']},
]) {
  candidateSearchResults([fresh]);
  assert.equal(candidateSearchResults([row]).boundary.size,0,'blocked exclusion must end retention');
  assert.equal(candidateSearchResults([near]).boundary.size,0,'restoring evidence alone does not re-enter');
}
candidateSearchResults([fresh]);
for (const change of [{candidateBoundary:false},{purchaseMode:'now'},{goConfidenceFilter:'verified'},{fundingOnly:true}]) {
  const old = Object.fromEntries(Object.keys(change).map(key=>[key,state[key]]));
  Object.assign(state,change);
  assert.equal(candidateSearchResults([near]).boundary.size,0,'strict settings suppress boundary results');
  Object.assign(state,old);
}
state.specifiedImplicitInputs = ['roiInput'];
assert.equal(candidateSearchResults([near]).boundary.size,0,'a new set of conditions starts with no history');
assert.equal(fresh.goConfidence,'GO・確認済み','underlying card verdict is unmodified');
assert.match(app, /boundary: onBoundary \|\| historyBoundary/);
assert.match(app, /boundary: "条件の境目"/);
assert.match(app,/const displayVerdict = onBoundary \|\| entryHeld \? "購入保留"/);
assert.match(app,/if \(els.goCountStat\) els.goCountStat.textContent = fmt.format\(strict.filter/);

const css = fs.readFileSync(path.join(root,'styles.css'),'utf8');
const badge = css.match(/\.candidate-boundary-badge\{[^}]*background:#([0-9a-f]{6});color:#([0-9a-f]{6})/);
assert(badge);
const luminance = hex => hex.match(/../g).map(n=>parseInt(n,16)/255)
  .map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4)
  .reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
assert((luminance(badge[1])+0.05)/(luminance(badge[2])+0.05)>7,'explicit badge colors work on dark backgrounds');
const html = fs.readFileSync(path.join(root,'index.html'),'utf8');
assert.equal(html.match(/app\.js\?v=[^"]+" integrity="sha384-([^"]+)"/)?.[1],createHash('sha384').update(app).digest('base64'));

const profiles = searchModeProfiles(require('./priority-search-profiles.json'));
const preferenceKey = 'pokeka-quick-filter-preferences-v1';
const stored = new Map([[preferenceKey,JSON.stringify({candidateBoundary:true})]]);
const storage = {getItem:key=>stored.get(key) ?? null,setItem:(key,value)=>stored.set(key,value)};
const defaultUrl = new URL(profiles[0].url);
const without = load(app,at,{url:defaultUrl.href});
assert.equal(without.state.candidateBoundary,false);
assert.equal(without.buildShareUrl().searchParams.has('candidateBoundary'),false);
const withSaved = load(app,at,{url:defaultUrl.href,storage});
assert.equal(withSaved.state.candidateBoundary,true);
assert.equal(withSaved.buildShareUrl().searchParams.get('candidateBoundary'),'1');
defaultUrl.searchParams.set('candidateBoundary','0');
const explicitOff = load(app,at,{url:defaultUrl.href,storage});
assert.equal(explicitOff.state.candidateBoundary,false);
explicitOff.persistExplicitSearchSettings();
assert.equal(JSON.parse(stored.get(preferenceKey)).candidateBoundary,false);
defaultUrl.searchParams.set('candidateBoundary','1');
const explicitOn = load(app,at,{url:defaultUrl.href,storage});
assert.equal(explicitOn.state.candidateBoundary,true);
explicitOn.persistExplicitSearchSettings();
assert.equal(JSON.parse(stored.get(preferenceKey)).candidateBoundary,true);
console.log('PASS candidate boundary lifecycle, disqualifiers, URL, saved preferences, GO display, contrast and SRI');

if (process.argv.includes('--full')) {
  const before = execFileSync('git',['show','639ecfd86516e1baef928546b158dce3591facc6:app.js'],{cwd:root,encoding:'utf8'});
  function snapshot(source,url) {
    const api = load(source,at,{url});
    const rows = api.prepareCalculatedCards(api.state.cards);
    const fingerprint = createHash('sha256');
    const reasons = rows.map(c=>api.cardSearchExclusions(c));
    for (const c of rows) fingerprint.update(JSON.stringify([c.id,c.buyLimits,c.purchaseDecision,c.purchaseAvailability,c.goConfidence]));
    const selected = api.candidateSearchResults?.(rows);
    const strict = rows.filter((c,i)=>!reasons[i].length).map(c=>c.id);
    if (selected) {
      assert.equal(JSON.stringify(selected.strict.map(c=>c.id)),JSON.stringify(strict));
      assert.equal(selected.boundary.size,0,'no boundary result at first use');
    }
    const share = api.buildShareUrl();
    share.searchParams.delete('candidateBoundary');
    return {financial:fingerprint.digest('hex'),strict:JSON.stringify(strict),reasons:JSON.stringify(reasons),share:share.href,count:rows.length};
  }
  for (const {id,url} of profiles) {
    const baseline = snapshot(before,url);
    const off = snapshot(app,url);
    assert.deepEqual(off,baseline,id+' off must match baseline');
    const enabled = new URL(url);
    enabled.searchParams.set('candidateBoundary','1');
    const on = snapshot(app,enabled.href);
    assert.deepEqual(on,off,id+' all limits, availability, GO and strict search reasons must match off');
    console.log('PASS '+id+' '+on.count+' cards: all purchase limits, availability, GO and strict search match');
  }
}
