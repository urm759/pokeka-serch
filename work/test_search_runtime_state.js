const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('app.js','utf8'),html=fs.readFileSync('index.html','utf8');
const section=source.slice(source.indexOf('const searchRuntime ='),source.indexOf('function psaChangeBadge('));
const status={dataset:{},innerHTML:'',setAttribute(k,v){this[k]=v;}},count={textContent:'0'},progress={textContent:''},grid={replaceChildren(){this.cleared=true;}};
const context=vm.createContext({window:{location:{href:'https://example.test/?effBuy=auto'}},
 document:{getElementById:id=>id==='searchResultState'?status:null},
 els:{countStat:count,resultProgress:progress,grid},fmt:new Intl.NumberFormat('ja-JP'),URL,
 uiDataManifest:{revision:'same-version'},searchConditionOrigins:new Map(),escapeHtml:s=>String(s),state:{}});
vm.runInContext(section+';globalThis.api={searchRuntime,searchResultStatus,failSearch,urlOnlySearch};',context);
context.api.searchResultStatus('loading');assert.equal(count.textContent,'—');assert.match(status.innerHTML,/読込・計算中/);
context.api.searchRuntime.count=0;context.api.searchResultStatus('ready');assert.match(status.innerHTML,/検索完了：0件/);assert.equal(status.role,'status');
context.api.failSearch(Error('hash mismatch'));assert.equal(count.textContent,'—');assert.equal(status.role,'alert');assert(grid.cleared);assert(!status.innerHTML.includes('検索完了：0件'));
context.window.location.href+='&savedFilters=ignore';assert(context.api.urlOnlySearch());
context.api.searchRuntime.count=17;context.api.searchResultStatus('ready');assert.match(status.innerHTML,/URLのみ.*保存保持/);
assert.match(html,/id="countStat">—/);assert.match(html,/id="searchResultState"[^>]*data-phase="loading"/);
for(const name of ['restoreQuickFilters','persistExplicitSearchSettings','saveQuickFilters'])assert.match(source,
 new RegExp('function '+name+'\\([^\\n]*\\) \\{\\n  if \\(urlOnlySearch\\(\\)\\) return;'),'URL-only never mutates saved filters: '+name);
const probe=require('./search_runtime_probe');
const fake=count=>()=>({state:{cards:[{id:'a'}]},prepareCalculatedCards:c=>c,cardSearchExclusions:()=>count?[]:['test']});
const zero=probe.evaluate('2026-11-04T15:00:00Z',{load:fake(false)});assert(zero.profiles.every(r=>r.status==='zero'&&r.count===0));
const failed=probe.evaluate('2026-11-04T14:59:59Z',{load:()=>{throw Error('missing input')}});assert(failed.profiles.every(r=>r.status==='error'&&r.count===null));
const start=source.indexOf('async function ensureVerifiedListingReferences('),end=source.indexOf('\n}',start)+2;
async function deferredCase(valid){
 let release,rendered=0,failed=0;const request=new Promise(resolve=>release=resolve);
 const ctx=vm.createContext({verifiedListingFields:['listingCurrentMin'],verifiedListingRevision:null,verifiedListingRequest:null,
   state:{listingCurrentMin:1},uiDataManifest:{revision:'r',hashes:{'data/pokemon-cards.json':'catalog'}},
   document:{querySelector:()=>null,querySelectorAll:()=>[]},fetchJsonMaybe:()=>request,
   render:()=>rendered++,failSearch:()=>failed++});
 vm.runInContext(source.slice(start,end)+';globalThis.run=ensureVerifiedListingReferences;',ctx);
 const pending=ctx.run([]);assert.equal(ctx.state.verifiedListingStatus,'loading');assert.equal(rendered,0,'no ready/zero render before the selected data arrives');
 release({version:1,source:'MINTORE',scope:'provider-listed-psa10-and-clean-v1',catalogHash:valid?'catalog':'wrong-version',cards:{}});
 await pending;assert.equal(ctx.state.verifiedListingStatus,valid?'ready':'failed');assert.equal(failed,valid?0:1);
}
async function sharedChunk(){
 let release,calls=0;const request=new Promise(r=>release=r),chunkStart=source.indexOf('const catalogChunkRequests ='),chunkEnd=source.indexOf('\nfunction catalogIndexMatches(',chunkStart);
 const ctx=vm.createContext({Map,state:{catalogLoadedChunks:new Set(),catalogLoadingChunks:new Set(),catalogManifest:{files:[{file:'data/card-catalog/0.json'}]}},uiDataManifest:{revision:'r'},
 fetchJsonMaybe:()=>{calls++;return request;},mergeCatalogCards:rows=>ctx.rows=rows});
 vm.runInContext(source.slice(chunkStart,chunkEnd)+';globalThis.run=loadCatalogChunk;',ctx);
 const a=ctx.run(0),b=ctx.run(0);let secondDone=false;b.then(()=>secondDone=true);await Promise.resolve();assert(!secondDone,'later query joins the in-flight shard rather than returning an empty result');assert.equal(calls,1);
 release([{id:'same'}]);assert(await a);assert(await b);assert.equal(ctx.rows[0].id,'same');assert.equal(ctx.state.catalogLoadingChunks.size,0);
}
async function originalFailure(){
 const start=source.indexOf('async function fetchJsonMaybe('),end=source.indexOf('\nasync function loadDeferredAudits(',start);
 let displayed;const ctx=vm.createContext({uiDataManifest:{revision:'r',hashes:{'data/a.json':'a','data/b.json':'b'}},uiFetchCache:new Map(),uiDataInvalid:false,uiDataError:null,
   failSearch:e=>displayed=e.message,els:{},console:{error(){}},performance:{now:()=>0},fetch:async url=>({ok:false,status:url.includes('a.json')?503:502})});
 vm.runInContext(source.slice(start,end)+';globalThis.run=fetchJsonMaybe;',ctx);
 await ctx.run('./data/a.json');await ctx.run('./data/b.json');assert(ctx.uiDataInvalid);assert.match(displayed,/a.json HTTP 503/,'later load failures and generic version guards retain the first concrete cause');assert.equal(ctx.uiDataError.message,displayed);
}
// The startup files are read side by side (bounded), each once, and a version mismatch stops the start.
async function startupReads(filterSet,mismatchAt,byName=true){
 const from=source.indexOf('// Bound parallel reads;'),to=source.indexOf('state.updateStatus = await',from);assert(from>0&&to>from);
 const seen=[],names=Array.from({length:30},(_,i)=>'file-'+i);let open=0,most=0;
 const ctx=vm.createContext({initialFiles:names,siteLookupMode:byName,earlyNameIndex:null,renderEarlyNames:()=>{},els:{qInput:{value:' ピカ '}},Set,
  window:{QuickLook:{hydrate:cards=>cards,matches:(cards,q)=>{assert.equal(q,'ピカ');return cards;}}},uiDataInvalid:false,uiDataError:null,verifiedListingFields:['listingCurrentMax'],Error,
  document:{getElementById:id=>id==='listingCurrentMaxInput'?{value:filterSet?'50':''}:null},parseOptionalNumber:v=>v==null||v===''?null:Number(v),
  fetchJsonMaybe:async url=>{seen.push(url);most=Math.max(most,++open);await new Promise(r=>setImmediate(r));open--;if(url.includes('/'+mismatchAt+'.'))ctx.uiDataInvalid=true;
   if(url.includes('search-index'))return {cards:[{chunk:7},{chunk:7},{chunk:12}]};},
  loadPsa10RateRef:async()=>{seen.push('rate');},ensureVerifiedListingReferences:async(cards,force)=>{assert(!cards.length&&force);seen.push('listing');}});
 const limit=source.match(/const STARTUP_PARALLEL_READS = (\d+);/);assert(limit);
 const run=vm.runInContext('(async()=>{const STARTUP_PARALLEL_READS='+limit[1]+';'+source.slice(from,to)+'})',ctx);
 if(mismatchAt){await assert.rejects(run(),/版が一致しません/);assert(seen.length<names.length,'no further file is requested after a version mismatch');return;}
 await run();
 assert.equal(most,Number(limit[1]),'files do not wait for the previous group');
 assert.deepEqual(seen.filter(x=>x.includes('file-')).sort(),names.map(x=>'./data/'+x+'.json').sort());
 assert(seen.includes('./data/gemrate-reference-summary.json')&&seen.includes('rate'));
 assert.deepEqual(seen.filter(x=>x.includes('/chunks/')),byName?['./data/card-catalog/chunks/007.json','./data/card-catalog/chunks/012.json']:[],'files of the cards found by name are read side by side');
 if(byName)assert(seen[0].includes('search-index')&&seen.indexOf('./data/card-catalog/chunks/012.json')<seen.indexOf('./data/file-29.json'),'the names come first and hold up nothing');
 assert.equal(seen.filter(x=>x==='listing').length,filterSet?1:0,'the listing file is read early only when a listing filter is set');
 assert.equal(new Set(seen).size,seen.length,'nothing is read twice');
}
// One settings change draws once, after every setting is read (it used to calculate twice, first with stale capital).
function oneDrawPerChange(){
 const from=source.indexOf('function syncFromUI('),body=source.slice(from,source.indexOf('\n}',from));
 const load=body.indexOf('scheduleCatalogQueryLoad({ redraw: false });'),draw=body.lastIndexOf('\n  render();');
 assert(load>0&&draw>body.indexOf('state.snkrRawIncludeReference =')&&draw>load);
 assert(!/scheduleCatalogQueryLoad\(\)/.test(body));assert.equal(body.split('\n  render();').length-1,1);
 const at=source.indexOf('function scheduleCatalogQueryLoad('),state={q:'',searchRequestId:0,catalogScope:'analysis',catalogIndex:[]};let draws=0;
 const ctx=vm.createContext({state,siteLookupMode:false,catalogQueryTimer:null,searchRuntime:{booted:true,queryPending:true,queryError:Error('old')},clearTimeout(){},render:()=>draws++,Map});
 vm.runInContext(source.slice(at,source.indexOf('\n}',at)+2)+';globalThis.run=scheduleCatalogQueryLoad;',ctx);
 ctx.run({redraw:false});assert.equal(draws,0);assert.equal(ctx.searchRuntime.queryPending,false);assert.equal(ctx.searchRuntime.queryError,null);assert.equal(state.searchRequestId,1,'older requests are still cancelled');
 ctx.run();assert.equal(draws,1);
}
(async()=>{oneDrawPerChange();await startupReads(true);await startupReads(false);await startupReads(true,'file-0');await startupReads(false,undefined,false);await deferredCase(true);await deferredCase(false);await sharedChunk();await originalFailure();console.log('PASS loading/zero/error separation, exact-version deferred listing search, shared concurrent shard completion, first HTTP cause retention, read-only URL comparison and live-monitor unknown/error distinction');})().catch(e=>{console.error(e);process.exitCode=1});
