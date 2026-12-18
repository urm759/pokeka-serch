const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {load} = require('./audit_search_profit_consistency');
const search = require('../search-index-model');

const root = path.join(__dirname,'..');
const queries = ['ピカチュウ','SV2A 205/165','zz-no-matching-card'];
const epoch = Date.parse('2026-12-17T12:00:20Z');
let now = epoch;

function fixture() {
  const read = file => fs.readFileSync(path.join(root,file),'utf8');
  const marker = '// Browser event bindings start here;';
  const instrumentation = `
    let detailCalls = 0;
    const originalCalc = calc;
    calc = card => { detailCalls++; return originalCalc(card); };
    Object.defineProperty(state,'lookupTest',{value:{
      get calls(){return detailCalls;}, get expires(){return calculatedCardCache.expires;},
      get partial(){return Boolean(calculatedCardCache.matches);},
      catalogIndexMatches,siteLookupView,freshnessDeadline,canCalculateLookupOnly,els,buildLookupPeers,
      get peers(){return calculatedCardCache.lookup;}
    }});
  `;
  const app = read('raw-psa9-gap-model.js') + '\n' + read('grade-calibration.js')
    + '\nwindow.GradeCalibrationModel=globalThis.GradeCalibrationModel;\n'
    + read('app.js').replace(marker,instrumentation + marker);
  const api = load(app,{toString:() => new Date(now).toISOString()},{url:'https://example.test/'});
  api.state.catalogIndex = api.state.cards;
  api.state.searchIndex = search.hydrate(require('../data/card-catalog/search-index.json').cards);
  return api;
}

function select(api,query) {
  api.state.q = query;
  api.state.lookupTest.catalogIndexMatches('analysis',query,true);
}

function serialize(value) {
  return JSON.stringify(value,(key,v) => key === 'currentMarketQualityScore' && typeof v === 'function' ? v() : v);
}

function checkPeers(raw,full,lookup) {
  for (const [i,card] of full.entries()) {
    const peer = lookup.peerByCard.get(raw[i]);
    assert.equal(peer.psa10,card.psa10);
    const credible = card.psaTx30d >= 5 && card.saleTx30d >= 3 && card.price > 0 && card.psa10 > card.price
      && Number.isFinite(card.roi) && card.roi >= -50 && card.roi <= 300;
    assert.equal(peer.roi,credible ? card.roi : null,card.id+' ROI input');
    assert.equal(peer.band.rois.length,card.roiPeerCount);
    assert.equal(peer.band.roiMedian,card.roiPeerMedian);
    assert.equal(peer.band.txMedian,card.psaTxPeerMedian);
    assert.equal(peer.buybackAnalysis.trustedCount,card.buybackAnalysis.trustedCount);
    if (card.buybackAnalysis.trustedCount) {
      for (const key of ['score','absoluteStrongEligible','label','relativePercentile'])
        assert.equal(peer.buybackAnalysis[key],card.buybackAnalysis[key],card.id+' '+key);
    }
  }
}

function check(api,{partial=true,newDetails} = {}) {
  const {state} = api, probe = state.lookupTest;
  const calls = probe.calls;
  const result = api.calculatedCardsForSearch(state.cards,{lookupOnly:true});
  const rows = probe.siteLookupView(result).enriched;
  assert.equal(probe.partial,partial);
  assert.equal(probe.calls-calls,newDetails ?? (partial ? rows.length : state.cards.length),'detail calculations');
  const full = api.prepareCalculatedCards(state.cards);
  assert.equal(probe.expires,probe.freshnessDeadline(full,now),'whole-set expiry');
  if (partial) checkPeers(state.cards,full,probe.peers);
  const expected = probe.siteLookupView(full).enriched;
  assert.deepEqual(Array.from(rows,c=>c.id),Array.from(expected,c=>c.id),'ordered lookup IDs');
  for (const [i,card] of rows.entries()) {
    assert.deepEqual(Object.keys(card),Object.keys(expected[i]),card.id+' fields');
    for (const key of Object.keys(card)) {
      const field = row => key === 'futurePriceForecast' && row[key]?.currentMarketQualityScore
        ? {...row[key],currentMarketQualityScore:row[key].currentMarketQualityScore()} : row[key];
      assert.deepEqual(field(card),field(expected[i]),card.id+'.'+key);
    }
    for (const fn of ['presetQualifications','cardSearchExclusions','searchProfitView']) {
      assert.equal(serialize(api[fn](card)),serialize(api[fn](expected[i])),card.id+' '+fn);
    }
  }
  return rows;
}

function equivalence() {
  const api = fixture(), {state} = api;
  // The default lookup keeps its whole-set audits inside closed disclosures.
  const probe = state.lookupTest;
  const details = {tagName:'DETAILS',open:false};
  for (const id of ['limitModelAudit','shopRateSummary','operationalConcentrationStat']) probe.els[id].parentElement = details;
  state.q = 'ピカチュウ';
  assert.equal(probe.canCalculateLookupOnly(null),true);
  details.open = true;
  assert.equal(probe.canCalculateLookupOnly(null),false);
  details.open = false;
  assert.equal(probe.canCalculateLookupOnly({confirmed:true}),false);
  const all = state.cards;
  const numberId = search.search(state.searchIndex,queries[1])[0].id;
  state.cards = all.filter((card,i) => i < 100 || i % 50 === 0 || card.id === numberId);
  for (const [i,query] of queries.entries()) {
    select(api,query);
    const rows = check(api);
    assert(i === 2 ? rows.length === 0 : rows.length > 0);
  }
  select(api,queries[0]);
  check(api,{newDetails:0});
  check(api,{newDetails:0});
  state.searchRankById = new Map([[numberId,0]]);
  assert.deepEqual(Array.from(check(api,{newDetails:0}),c=>c.id),[numberId],'same query with a refreshed catalog match set');
  select(api,queries[0]);
  check(api,{newDetails:0});
  state.fee += 1500;
  check(api);
  state.buybackStoreMode = 'selected';
  state.selectedBuybackStores = Object.keys(state.buybackShops).slice(0,1);
  check(api);
  state.psaPlan = state.psaPlan === 'priority' ? 'value' : 'priority';
  check(api);
  const full = api.calculatedCardsForSearch(state.cards);
  assert.equal(full.length,state.cards.length,'all-cards request after a partial lookup');
  assert.strictEqual(api.calculatedCardsForSearch(state.cards,{lookupOnly:true}),full);

  // Equal demand scores straddle the strong-share cutoff; nonmatches occupy ranks between hits.
  state.catalogIndex = [];
  state.searchRankById = new Map();
  state.q = '同点';
  state.buybackStoreMode = 'all';
  state.buybackUpdatedAt = '2026-12-17';
  state.cards = Array.from({length:12},(_,i) => ({
    id:'tie-'+i,name:(i%2 ? '他' : '同点')+i,model:'101/100',price:9000+i*100,
    snkPsa10Price:30000,snkPsa9Price:7000,p10tv30:30,tv30:12,
  }));
  const quote = {price:28000,priceDate:state.buybackUpdatedAt,c7:7,c30:30,observed7:7,observed30:30,avg30:28000};
  state.shopBuybacks = Object.fromEntries(state.cards.map(c=>[c.id,{shops:{a:quote,b:quote}}]));
  const tied = check(api);
  assert.equal(new Set(tied.map(c=>c.buybackAnalysis.score)).size,1);
  assert.equal(new Set(tied.map(c=>c.buybackAnalysis.relativePercentile)).size,tied.length);
  assert(tied.some(c=>c.buybackAnalysis.label === '強い') && tied.some(c=>c.buybackAnalysis.label === '普通'));
  assert.equal(tied[0].roiPeerCount,12);

  // The earliest expiry belongs to a card outside the result set.
  const expires = now+10000;
  state.cards = state.cards.map((c,i) => i === 1 ? {...c,psa10ObservedAt:new Date(expires-30*3600000-1).toISOString()} : c);
  check(api);
  assert.equal(state.lookupTest.expires,expires);
  const before = api.calculatedCardsForSearch(state.cards,{lookupOnly:true});
  now = expires-1;
  assert.strictEqual(api.calculatedCardsForSearch(state.cards,{lookupOnly:true}),before);
  state.q = '他';
  assert.equal(api.calculatedCardsForSearch(state.cards,{lookupOnly:true})[0].id,'tie-1');
  assert.equal(probe.expires,expires,'changing the query keeps the original deadline');
  state.q = '同点';
  assert.strictEqual(api.calculatedCardsForSearch(state.cards,{lookupOnly:true})[0],before[0]);
  now = expires;
  check(api);
  assert.notStrictEqual(api.calculatedCardsForSearch(state.cards,{lookupOnly:true}),before);

  // A nearly expired store quote requires the full eligibility audit. At its exact
  // deadline the quote disappears, and the lookup can safely use two stages again.
  const shopExpiry = now+10000;
  const at = new Date(shopExpiry-48*3600000-1).toISOString();
  state.cardrushStock = {'tie-0':{cardrushPrice:9100,stock:1,priceObservedAt:at,inventoryObservedAt:at}};
  const fresh = check(api,{partial:false});
  assert.equal(fresh[0].currentStoreOffer.value,9100);
  assert.equal(state.lookupTest.expires,shopExpiry);
  now = shopExpiry;
  assert.equal(check(api)[0].currentStoreOffer,null);
  console.log('PASS two-stage search: complete ordered results, settings, tied ranks, expiry and full-path fallback');
}

// Each timed run starts an independent process with the same saved data and clock.
// Include lookup ordering and exclude fixture loading, digesting and DOM work.
function measure(mode,query) {
  const api = fixture(), {state} = api;
  select(api,query);
  const start = performance.now();
  const calculated = api.calculatedCardsForSearch(state.cards,{lookupOnly:mode === 'lookup'});
  const rows = state.lookupTest.siteLookupView(calculated).enriched;
  const ms = performance.now()-start;
  assert.equal(state.lookupTest.partial,mode === 'lookup');
  if (mode === 'full') checkPeers(state.cards,calculated,state.lookupTest.buildLookupPeers(state.cards,now));
  const hash = createHash('sha256');
  for (const card of rows) hash.update(serialize(card));
  console.log(JSON.stringify({ms,loaded:state.cards.length,hits:rows.length,hash:hash.digest('hex')}));
}

if (process.argv[2] === '--measure') measure(process.argv[3],process.argv[4]);
else if (process.argv[2] === '--benchmark') {
  for (const query of queries) {
    const run = mode => JSON.parse(execFileSync(process.execPath,[__filename,'--measure',mode,query],{encoding:'utf8'}));
    const full = run('full'), lookup = run('lookup');
    assert.equal(lookup.hash,full.hash);
    assert.equal(lookup.hits,full.hits);
    console.log(JSON.stringify({query,loaded:full.loaded,hits:full.hits,beforeMs:full.ms,afterMs:lookup.ms}));
  }
} else equivalence();
