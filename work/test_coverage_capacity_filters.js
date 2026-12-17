const assert=require('node:assert/strict'),fs=require('node:fs'),m=require('../exploration-metrics'),c=require('./coverage_capacity');
const now=Date.parse('2026-10-31T03:00:00Z'),at=new Date(now).toISOString();
const stock={identityVerified:true,conditionAccepted:true,inventoryObservedAt:at,drop7:0,drop30:4,stockStatistics:{asOfDate:'2026-10-31',pairs7:5,pairs30:20}};
assert.equal(m.stockTrend([stock],now).periods[7].drop,0,'real zero retained');
assert.equal(m.stockTrend([{...stock,inventoryObservedAt:'2026-10-20T00:00:00Z'}],now).periods[7].drop,null,'stale is not sales');
assert.equal(m.stockTrend([{...stock,stockStatistics:{asOfDate:'2026-10-31',pairs7:0,pairs30:0}}],now).label,'判断材料不足');
assert.equal(m.stockTrend([{...stock,identityVerified:false}],now).periods[30].drop,null);
const slim=require('./build_ui_data').project('hareruya2-stock-summary',{cards:{a:stock}});
assert.deepEqual(m.stockTrend([slim.cards.a],now),m.stockTrend([stock],now),'slim and full inventory provenance agree');
const value={mean:1.05,meanReference:false,meanWindows:{7:{mean:1,days:5,reference:true,stale:false},30:{mean:.9,days:30,reference:false,stale:false},75:{mean:1.02,days:25,reference:true,stale:false}}};
assert.deepEqual(m.buybackSearch(value,{}).reasons,[],'new filters default off');
assert.equal(m.buybackSearch(value,{buybackMeanMin:1.05}).reasons.length,0);
assert(m.buybackSearch(value,{buybackMeanMin:1.050000001}).reasons.length,'no rounding before comparison');
assert(m.buybackSearch(value,{buyback7RatioMin:.9}).reasons[0].includes('参考'));
assert.equal(m.buybackSearch(value,{buyback7RatioMin:.9,buybackRatioReference:true,buybackRatioDaysMin:5}).reasons.length,0);
assert(m.buybackSearch(value,{buyback7RatioMin:.9,buybackRatioReference:true,buybackRatioDaysMin:6}).reasons[0].includes('日数'));
assert(m.buybackSearch({...value,meanWindows:{7:{mean:1,days:7,stale:true}}},{buyback7RatioMin:0}).reasons.length);
assert(m.buybackSearch({},{buyback30RatioMin:0}).reasons.length,'missing is not zero');
assert.equal(m.buybackSearch({},{buybackRatioDaysMin:3}).reasons.length,0,'days alone does not activate a price filter');
// 12-07 4-J (b): no shop has listed the card at all → say so (still excluded); a listed card with missing data keeps the generic text.
const none={rows:[],mean:null,meanWindows:{75:{mean:null,days:0}},coverage:{target:5,listed:0,comparable:0}};
assert.deepEqual(m.buybackSearch(none,{buyback75RatioMin:1}).reasons,['75日買取倍率・取得中の買取店に掲載なし']);
assert.deepEqual(m.buybackSearch({...none,coverage:{target:5,listed:1,comparable:0}},{buyback75RatioMin:1}).reasons,['75日買取倍率・未取得／古値／比較根拠不足']);
assert.deepEqual(m.buybackSearch({...none,meanWindows:{75:{status:'recalculation-pending'}}},{buyback75RatioMin:1}).reasons,['75日買取倍率・日次再集計待ち']);
const {load}=require('./audit_search_profit_consistency'),app=fs.readFileSync('app.js','utf8');
const api=load(app,at,{url:'https://urm759.github.io/pokeka-serch/?bbMeanMin=1.05&bbRatio7Min=0&bbRatio30Min=0.9&bbRatio75Min=1.02&bbRatioDays=5&bbRatioRef=1'});
for(const [key,field,val]of [['bbMeanMin','buybackMeanMin',1.05],['bbRatio7Min','buyback7RatioMin',0],['bbRatio30Min','buyback30RatioMin',.9],['bbRatio75Min','buyback75RatioMin',1.02],['bbRatioDays','buybackRatioDaysMin',5]]){assert.equal(api.state[field],val);assert.equal(api.buildShareUrl().searchParams.get(key),String(val));}
assert.equal(api.state.buybackRatioReference,true);assert.equal(api.buildShareUrl().searchParams.get('bbRatioRef'),'1');
const finance=api.computationKey();api.state.buybackMeanMin=3;assert.equal(api.computationKey(),finance,'filter does not alter finance/cache inputs');
const early={at:new Date(now-10*3600000).toISOString(),id:'a'},recent={at,id:'a'};
const runs=[{key:'priority',observations:{shop:[early]}},{key:'daily',observations:{shop:[recent,recent,{id:'a',at:'2026-10-31'}]}}];
const result=c.capacity({runs},{shop:[recent]},now).shop;
assert.equal(result.verifiedCohort24h,2,'same timestamp copied across runs is not a confirmation');assert.equal(result.intervals.medianMs,10*3600000);assert.equal(result.requiredConfirmationsPerDay,4);
const unknown=c.capacity({runs:[]},{shop:[{id:'a',at:'2026-10-31'}]},now).shop;assert.equal(unknown.confirmationTimeUnknown,1);assert.equal(unknown.verifiedCohort24h,0);
assert.equal(unknown.latestObservationCards24h,0,'date-only is not an individual confirmation');
const distinct=c.capacity({runs:[]},{shop:[{id:'a',at},{id:'a',at},{id:'b',at:new Date(now-25*3600000).toISOString()},{id:'future',at:new Date(now+1000).toISOString()}]},now).shop;
assert.equal(distinct.latestObservationCards24h,1,'current published distinct cards and verified receipt events are separate');
assert.equal(distinct.latestObservationCards7d,2);assert.equal(distinct.verifiedCohort24h,0);
const coverage=c.coverage({cards:[{id:'a'},{id:'a'},{id:'b'}]},[{id:'a',name:'カード SR'},{id:'b',name:'カード AR'}],{cards:{a:{s:'分析可能',m:[],ry:2020},b:{s:'データ不足',m:['psa10Trades']}}},{cards:{a:{stale:true}}},now);
assert.equal(coverage.sourceCards,2);assert.equal(coverage.structural,1);assert.equal(coverage.freshAllRequiredConfirmed,0);assert.equal(coverage.additionalToGoal,1);
const stats=require('./build_psa10_period_statistics').statistics([['2026-08-01',0,10],['2026-10-01',0,20],['2026-10-31',0,30]],'2026-10-31',75,0,2);
assert.equal(stats.firstDate,'2026-10-01');assert.equal(stats.outsideRecords,1);assert.equal(stats.observedDays,2);
const instructions=fs.readFileSync('index.html','utf8');
assert(instructions.includes('7・30・75日は日次の店舗間平均を観測日で平均'));
assert(!instructions.includes('7/30日は日次店舗中央値'),'search help must not describe the retained legacy median metric');
const averageFixture=m.buybackMeanWindows({a:{meanDays:[['2026-10-31',.6]]},b:{meanDays:[['2026-10-31',.9]]},c:{meanDays:[['2026-10-31',2.1]]}},{a:{merchantId:'a'},b:{merchantId:'b'},c:{merchantId:'c'}},'all',[],'2026-10-31');
for(const d of [7,30,75])assert(Math.abs(averageFixture[d].mean-1.2)<1e-12,'period search uses arithmetic shop mean, not the 0.9 median');
assert.equal(m.buybackSearch({meanWindows:averageFixture},{buyback7RatioMin:1.1,buybackRatioReference:true}).reasons.length,0);
console.log('PASS coverage/throughput, actual timestamps/dedup, slim inventory provenance, reference/stale/day-aware ratio filters, URL/zero/unrounded and finance separation');

require('./test_confirmation_observations');

// A new verified receipt must reach the public capacity projection in the same
// observer cycle; stored quote times alone never count as published updates.
{
 const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),root=fs.mkdtempSync(path.join(os.tmpdir(),'verified-capacity-'));
 const put=(file,value)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),JSON.stringify(value));};
 try {
  const cards=Array.from({length:144},(_,i)=>({id:'fixed-'+i,name:'テスト RR [S1 '+String(i+1).padStart(3,'0')+'/200]',price:1000}));
  put('data/pokemon-cards.json',cards);put('data/card-catalog-completion.json',{cards:Object.fromEntries(cards.map(r=>[r.id,{s:'分析可能',m:[]}])),summary:{analyzable:144}});
  put('work/camp-fixed-cohort.json',{version:1,source:'torecacamp',ids:cards.map(r=>r.id)});
  put('data/torecacamp-stock-summary.json',{cards:Object.fromEntries(cards.map(r=>[r.id,{priceObservedAt:at}]))});
  put('work/verified-price-cadence-history.json',{runs:[]});
  assert.equal(c.build(root,now).updateCapacity.fixed192.torecacamp.verifiedCohort24h,0,'unverified source confirmations remain uncounted');
  const receipt={key:'catchup',runId:1,recordedAt:at,publicationKind:'verified-non-scheduled-publication',observationScope:{version:2,from:new Date(now-3600000).toISOString(),to:at},observations:{torecacamp:[{id:'fixed-0',at},{id:'fixed-1',at:'2026-10-31'}]}};
  put('work/verified-price-cadence-history.json',{runs:[receipt,{...receipt,runId:2}]});
  const files=['data/pokemon-cards.json','data/card-catalog-completion.json','data/torecacamp-stock-summary.json','work/verified-price-cadence-history.json'],hash=()=>files.map(f=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,f))).digest('hex'));
  const before=hash(),result=c.build(root,now),saved=JSON.parse(fs.readFileSync(path.join(root,'data/acquisition-progress-audit.json')));
  assert.equal(result.updateCapacity.fixed192.torecacamp.verifiedCohort24h,1,'new receipt is reflected, copied rows and date-only values excluded');
  assert.equal(saved.updateCapacity.fixed192.torecacamp.verifiedCohort24h,1);
  assert.equal(result.updateCapacity.fixed192.torecacamp.targets,144);assert.equal(result.updateCapacity.fixed192.torecacamp.requiredConfirmationsPerDay,576);assert.equal(result.updateCapacity.fixed192.torecacamp.capacityWith25PctHeadroom,720);
  assert.deepEqual(hash(),before,'capacity refresh changes neither originals nor source confirmation dates');
  const watcher=fs.readFileSync(path.join(__dirname,'watch_update_health.js'),'utf8');
  assert(watcher.indexOf('recordVerified(ROOT')<watcher.indexOf("require('./coverage_capacity').build(ROOT)"));
  assert(watcher.indexOf("require('./effective_price_cadence').build(ROOT)")<watcher.indexOf("require('./coverage_capacity').build(ROOT)"));
  console.log('PASS same-cycle verified capacity projection, fixed 144/576/720, copied/date-only exclusion and immutable source evidence');
 } finally {
  assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('verified-capacity-'));fs.rmSync(root,{recursive:true,force:true});
 }
}
