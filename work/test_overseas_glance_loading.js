const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync('app.js','utf8'),code=app.slice(app.indexOf('const overseasGlanceCache='),app.indexOf('const psaPopGlanceCache='));
const card={id:'test',identityKey:'same',psa10:10000,psa10ObservedAt:'2026-10-19T01:00:00Z'},now=Date.parse('2026-10-19T02:00:00Z');
const row={identity:'same',url:'https://www.pokedata.io/card/test',at:'2026-10-19T01:00:00Z',fx:{rate:150,rateDate:'2026-10-18'},
  psa10:{grade:'PSA10',jpy:12000,count:3,lastSale:'2026-10-18',source:'PokeDATA / eBay 実成約',condition:'PSA10'}};
function setup(fetch){
  const c=vm.createContext({Date,Map,Set,fmt:new Intl.NumberFormat('ja-JP'),escapeHtml:String,document:{querySelectorAll:()=>[]},
    state:{pokedataManifest:{sets:[{localCardIds:['test']}]}},uiDataManifest:{revision:'v1'},fetchJsonMaybe:fetch});
  vm.runInContext(app.slice(app.indexOf('function formatJstTimestamp('),app.indexOf('function formatDuration('))+code+'\nglobalThis.api={ensureOverseasGlance,overseasPriceGlance,cache:overseasGlanceCache};',c);return c;
}

async function verifySearchLinks() {
  const markup = app.slice(app.indexOf('const overseasLinks ='), app.indexOf('const markupMs'));
  assert.match(markup, /<section class="market-links overseas-links"[^>]*>[\s\S]*?data-overseas-search-links=""[\s\S]*?<\/section>/);
  assert.match(markup, /\$\{rawMode \? "" : marketLinks\}\$\{overseasLinks\}\s*\$\{cardSection\(/, 'the links sit above the folded sections');
  assert.equal(markup.match(/\$\{overseasLinks\}/g).length, 1);
  assert.equal(markup.match(/data-overseas-search-links=""/g).length, 1, 'overseas search links appear in one section');
  assert.match(app, /const committed = commitCardRows\(els\.grid, cardRows\);\s*observeOverseasSearchLinks\(\)/);
  const toggle = app.slice(app.indexOf('committed.changed.forEach(bindPsaHistoryDetails)'));
  assert.equal([...toggle.matchAll(/if \(!overseasSearchObserver\) void loadOverseasSearchLinks\(details\.closest\('\.card'\)\)/g)].length, 2, 'opening details is a fallback only');

  const requests = [], rows = [], cardById = Object.create(null);
  let observer;
  class Observer {
    constructor(callback, options) {
      this.callback = callback;
      assert.equal(options.rootMargin, '200px');
      this.targets = new Set();
      observer = this;
    }
    observe(row) { this.targets.add(row); }
    unobserve(row) { this.targets.delete(row); }
    disconnect() { this.targets.clear(); }
    emit(...entries) { this.callback(entries.map(([target,isIntersecting])=>({target,isIntersecting}))); }
  }
  for (let i = 0; i < 60; i++) {
    const id = `test-${String.fromCharCode(65+i)}`, target = {dataset:{overseasSearchLinks:''},isConnected:true};
    cardById[id] = {id,identityKey:'same'};
    rows.push({dataset:{cardId:id},isConnected:true,target,querySelector(selector) {
      assert.equal(selector, '[data-overseas-search-links=""]');
      return this.target.dataset.overseasSearchLinks === '' ? this.target : null;
    }});
  }
  const source = app.slice(app.indexOf('const overseasSearchRequests'), app.indexOf('const psa10PeriodDetails'));
  const shard = app.match(/^function overseasGlanceShard\(id\).*$/m)[0];
  const fetch = url => new Promise(resolve => {
    assert.match(url, /^\.\/assets\/overseas-search\/\d+\.json\?v=20261223$/);
    requests.push({url,resolve});
  });
  const globals = {state:{cardById},els:{grid:{children:rows}},URLSearchParams,fetch,escapeHtml:s=>s.replaceAll('&','&amp;')};
  const setup = IntersectionObserver => vm.runInNewContext(`${source}\n${shard}\n({observeOverseasSearchLinks,loadOverseasSearchLinks,overseasGlanceShard,overseasSearchLinks})`, {...globals,IntersectionObserver});
  const api = setup(Observer), [first,offscreen] = rows;
  const shared = rows.slice(1).find(row => api.overseasGlanceShard(row.dataset.cardId) === api.overseasGlanceShard(first.dataset.cardId));
  assert(shared && shared !== offscreen);
  api.observeOverseasSearchLinks();
  assert.equal(observer.targets.size,60);
  assert.equal(requests.length,0);
  observer.emit([offscreen,false], [first,true], [shared,true]);
  assert.equal(requests.length,1,'two visible rows share one pending shard; offscreen rows request nothing');
  assert.equal(observer.targets.size,58);
  const fixture = {version:1,cards:{[first.dataset.cardId]:['same','Test Card','Test Set','12/100']}};
  requests[0].resolve({ok:true,json:async()=>fixture});
  await new Promise(setImmediate);
  const links = [...first.target.innerHTML.matchAll(/<a class="market-link" href="([^"]+)" target="_blank" rel="noopener noreferrer">([^<]+)<\/a>/g)];
  assert.deepEqual(links.map(m=>m[2]), ['eBay 落札済み・PSA 10','PSA 9','素体']);
  const urls = links.map(m=>new URL(m[1].replaceAll('&amp;','&')));
  for (const url of urls) {
    assert.equal(url.hostname,'www.ebay.com');
    assert.equal(url.searchParams.get('LH_Sold'),'1');
    assert.equal(url.searchParams.get('LH_Complete'),'1');
  }
  assert.equal(urls[0].searchParams.get('_nkw'), 'Pokemon Japanese Test Card 12/100 PSA 10');
  const words = (...x) => new URL(api.overseasSearchLinks(...x)[0][1]).searchParams.get('_nkw');
  assert.equal(words('Lugia V','S-P Promotional cards','S-P 324'), 'Pokemon Japanese Lugia V S-P 324 PSA 10');
  assert.equal(words("Farfetch'd: Master Ball Mirror",'Pokemon Card 151','083/165'), "Pokemon Japanese Farfetch'd Master Ball 083/165 PSA 10");
  assert.equal(words('Scizor : Old Back','Crossing the Ruins...','NEO2 212'), 'Pokemon Japanese Scizor Crossing the Ruins... NEO2 212 PSA 10');
  assert.match(urls[1].searchParams.get('_nkw'), /12\/100 PSA 9$/);
  assert.match(urls[2].searchParams.get('_nkw'), /-graded/);
  assert.deepEqual(JSON.parse(JSON.stringify(api.overseasSearchLinks('S-P+Promos/Lugia+V+324'))), [['PokeDATA（素体・PSA10・PSA9）','https://www.pokedata.io/card/S-P+Promos/Lugia+V+324']], 'one link when PokeDATA has the print');
  const {pokedataPath} = require('./build_overseas_search_names'), sets = require('./pokedata-link-map.json').sets;
  assert.deepEqual(require('./enforce_overseas_publication').project('work/pokedata-link-map.json', {sets}, {cancelled:true}).sets, sets, 'the stop on PokeDATA prices keeps the link map');
  const direct = (domestic, ...x) => pokedataPath(sets, {name:domestic}, ...x);
  assert.equal(direct('ルギアV: プロモ[324 S-P]','Lugia V','S-P','324',null), 'S-P+Promos/324', 'a promo number has one print');
  assert.equal(direct('エーフィVMAX: SA/プロモ[S-P 189]','Espeon VMAX: SA','S-P','189',null), 'S-P+Promos/189');
  assert.equal(direct('ピカチュウ :再販[S-P 001]','Pikachu: Resale','S-P','001',null), null);
  assert.equal(direct('ミミッキュVMAX(アセロラ) [S8b 234/184]','Mimikyu VMAX (Acerola)','S8B','234','184'), 'VMAX+Climax/234');
  assert.equal(direct('ブラッキー R[SV8a 092/187]','Umbreon','SV8A','092','187'), 'Terastal+Festival+ex/Umbreon+092', 'mirror prints share this number');
  assert.equal(direct('ゲンガー R:マスターボールミラー[SV2a 094/165]','Gengar: Master Ball Mirror','SV2A','094','165'), 'Pokemon+Card+151+Japanese/Gengar+Master+Ball+094');
  assert.equal(direct('ブラッキー&ダークライGX [SMM 010/031]','Umbreon & Darkrai GX','SMM','010','031'), 'Tag+Team+GX+Starter+Sets/Umbreon+%26+Darkrai+GX+010');
  for (const other of [['ゲンガー R:モンスターボールミラー[SV2a 094/165]','Gengar :Monster Ball Mirror','SV2A','094','165'], ['ゲンガー R ミラー[SV2a 094/165]','Gengar','SV2A','094','165'],
    ['ラティオス R :1ED [CP2 019/027]','Latios 1st Edition','CP2','019','027'], ['フーパ :開封済[XY-P 155]','Hoopa','XY-P','155',null], ['カード[ZZZ 001/010]','Card','ZZZ','001','010']]) assert.equal(direct(...other), null, other[0]);
  assert.equal(shared.target.textContent,'海外リンクなし（英語名未登録）');
  assert.equal(offscreen.target.dataset.overseasSearchLinks,'');

  const sameShard = rows.slice(rows.indexOf(shared)+1).find(row => api.overseasGlanceShard(row.dataset.cardId) === api.overseasGlanceShard(first.dataset.cardId));
  assert(sameShard);
  api.observeOverseasSearchLinks();
  observer.emit([sameShard,true]);
  await new Promise(setImmediate);
  assert.equal(requests.length,1,'the shard is reused after it resolves');
  observer.emit([offscreen,true]);
  assert.equal(requests.length,2,'entering the viewport margin loads another shard');
  requests[1].resolve({ok:false});
  await new Promise(setImmediate);
  assert.match(offscreen.target.textContent,/失敗/);
  const fallback = setup(undefined);
  fallback.observeOverseasSearchLinks();
  assert.equal(requests.length,2,'without IntersectionObserver, wait for details to open');
  const opened = fallback.loadOverseasSearchLinks(offscreen);
  assert.equal(requests.length,3);
  requests[2].resolve({ok:true,json:async()=>fixture});
  await opened;
  assert.equal(offscreen.target.textContent,'海外リンクなし（英語名未登録）');
  assert.equal(requests.length,3);
  console.log('PASS overseas search links outside details; 60 rows lazy, shard reuse, safe new tabs, missing names and toggle fallback');
}

function verifySearchResults(baseline) {
  const {execFileSync} = require('node:child_process');
  const {createHash} = require('node:crypto');
  const {load} = require('./audit_search_profit_consistency');
  const {searchModeProfiles} = require('./search_profile_variants');
  const at = require('./search-profile-targets.json').at;
  const before = execFileSync('git', ['show', `${baseline}:app.js`], {encoding:'utf8'});
  function snapshot(source,url) {
    const api = load(source,at,{url});
    const cards = api.prepareCalculatedCards(api.state.cards);
    const financial = createHash('sha256');
    for (const card of cards) financial.update(JSON.stringify([card.id,card.buyLimits,card.psaDecision,
      card.purchaseDecision,card.purchaseAvailability,card.goConfidence,api.searchProfitView(card),api.cardSearchExclusions(card)]));
    const {strict,boundary} = api.candidateSearchResults(cards);
    return {calculated:cards.length,financial:financial.digest('hex'),
      strict:strict.sort(api.resultSorter()).map(card=>card.id), boundary:[...boundary].map(card=>card.id)};
  }
  for (const {id,url} of searchModeProfiles(require('./priority-search-profiles.json'))) {
    const expected = snapshot(before,url), actual = snapshot(app,url);
    assert.deepEqual(actual,expected,id);
    console.log(`PASS ${id}: calculation, GO and candidates match ${baseline} (${actual.calculated} cards, ${actual.strict.length} candidates)`);
  }
}

(async()=>{
  for(const fetch of [async()=>null,async()=>{throw Error('network');},async()=>({version:2,cards:{}}),async()=>({version:1,cards:[]})]){
    const c=setup(fetch);await c.api.ensureOverseasGlance([card]);
    assert(c.api.overseasPriceGlance(card,'psa10',now).includes('要約読込失敗'));
  }
  let calls=0;const c=setup(async()=>{calls++;return {version:1,cards:{test:row}};});
  await c.api.ensureOverseasGlance([card]);await c.api.ensureOverseasGlance([card]);assert.equal(calls,1);
  assert(c.api.overseasPriceGlance(card,'psa10',now).includes('+20.0%'));
  assert(c.api.overseasPriceGlance(card,'psa10',now).includes('最終成約 2026-10-18'));
  assert(c.api.overseasPriceGlance({...card,identityKey:'other'},'psa10',now).includes('仕様不一致'));
  assert(!c.api.overseasPriceGlance(card,'psa10',now+50*3600000).includes('国内比'));
  c.uiDataManifest.revision='v2';await c.api.ensureOverseasGlance([card]);assert.equal(calls,2);
  const missing=setup(async()=>({version:1,cards:{}}));await missing.api.ensureOverseasGlance([card]);
  assert(missing.api.overseasPriceGlance(card,'psa10',now).includes('実成約未取得'));
  let cancelledRequests=0;const cancelled=setup(async()=>{cancelledRequests++;throw Error('cancelled must not load');});
  cancelled.state.updateStatus={sources:{pokedata:{status:'cancelled'}}};
  await cancelled.api.ensureOverseasGlance([card]);
  assert.equal(cancelledRequests,0);assert.equal(cancelled.api.overseasPriceGlance(card,'psa10',now),'');
  let resolveOld;const race=setup(()=>new Promise(resolve=>{resolveOld=resolve;}));
  const first=race.api.ensureOverseasGlance([card]);race.uiDataManifest.revision='v2';
  race.fetchJsonMaybe=async()=>({version:1,cards:{test:{...row,psa10:{...row.psa10,jpy:13000}}}});
  await race.api.ensureOverseasGlance([card]);resolveOld({version:1,cards:{test:row}});await first;
  assert.equal(race.api.cache.get('test').psa10.jpy,13000,'old asynchronous response cannot replace new version');
  for(const bad of [{...row,url:'javascript:bad'},{...row,psa10:{...row.psa10,jpy:null}},{...row,psa10:{...row.psa10,count:2}}]){
    const c=setup(async()=>({version:1,cards:{test:bad}}));await c.api.ensureOverseasGlance([card]);assert(c.api.overseasPriceGlance(card,'psa10',now).includes('要約読込失敗'));
  }
  console.log('PASS overseas summary null/schema/identity/stale/version/race handling; visible-only loading; no financial fallback');
  await verifySearchLinks();
  const baseline = process.argv[2];
  if (baseline) verifySearchResults(baseline);
})().catch(e=>{console.error(e);process.exitCode=1;});
