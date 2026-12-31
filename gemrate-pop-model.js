// Same-source observations for POP display and PSA10 supply windows when official POP is stale.
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.GemRatePopModel=api;})(typeof window!=='undefined'?window:this,function(){
  const DAYS=[7,30,75,200],DAY=86400000;
  // Fewer days than this are not read as a monthly pace: 14 cards in 2 days became "210 a month" (owner 2026-12-25).
  const MONTHLY_MIN_SPAN=21;
  // The same few hundred dates are read tens of thousands of times, so each answer is kept.
  const dayMemo=new Map();
  function readDay(value){const at=Date.parse(value+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(at)&&new Date(at).toISOString().slice(0,10)===value?at:null;}
  function day(value){
    if(typeof value!=='string')return readDay(value);
    let at=dayMemo.get(value);
    if(at===undefined)dayMemo.set(value,at=readDay(value));
    return at;
  }
  // Short stand-in for a card's long identity text in the page's own copy of the data (53-bit, cyrb53).
  // It only has to notice that a saved row belongs to another print; the full text stays in the original file.
  function identityMark(text){
    let a=0xdeadbeef,b=0x41c6ce57;
    for(const c of String(text)){const n=c.codePointAt(0);a=Math.imul(a^n,2654435761);b=Math.imul(b^n,1597334677);}
    a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);
    b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);
    return '#'+(4294967296*(2097151&b)+(a>>>0)).toString(36);
  }
  function sameIdentity(saved,identityKey){return Boolean(identityKey)&&(saved===identityKey||saved===identityMark(identityKey));}
  function counts(ten,total){return Number.isSafeInteger(ten)&&Number.isSafeInteger(total)&&ten>=0&&total>0&&ten<=total;}
  function valid(row,summary){
    if(!Array.isArray(row)||row.length!==5||!counts(row[1],row[2])||day(row[3])===null)return false;
    if(!Array.isArray(summary)||summary.length!==4||!Number.isSafeInteger(summary[0])||summary[0]<1||day(summary[1])===null||summary[1]>row[3]||summary[0]>(day(row[3])-day(summary[1]))/DAY+1||!Number.isSafeInteger(summary[2])||summary[2]<0||summary[2]>200||!Array.isArray(summary[3])||summary[3].length!==4)return false;
    if(summary[0]===1&&(summary[1]!==row[3]||summary[2]!==0||summary[3].some(Boolean)))return false;
    return summary[3].every((w,i)=>w===null||Array.isArray(w)&&w.length===4&&day(w[0])!==null&&w[0]<row[3]&&(day(row[3])-day(w[0]))/DAY<=DAYS[i]&&counts(w[1],w[2])&&Number.isSafeInteger(w[3])&&w[3]>=2&&w[3]<=summary[0]&&w[3]<=(day(row[3])-day(w[0]))/DAY+1);
  }
  function summarize(row,points){
    // points already come from verified originals of this exact source identity.
    const byDate=new Map();
    for(const p of points){if(!Array.isArray(p)||p.length!==3||day(p[0])===null||!counts(p[1],p[2])||p[0]>row[3])throw Error('Invalid GemRate dated observation');const old=byDate.get(p[0]);if(old&&(old[1]!==p[1]||old[2]!==p[2]))throw Error('Conflicting GemRate same-date observation');byDate.set(p[0],p);}
    const sorted=[...byDate.values()].sort((a,b)=>a[0].localeCompare(b[0])),last=sorted.at(-1);
    if(!last||last[0]!==row[3]||last[1]!==row[1]||last[2]!==row[2])throw Error('GemRate history/latest mismatch');
    const recent=sorted.filter(p=>day(p[0])>=day(row[3])-200*DAY);
    const gap=recent.length<2?0:Math.max(...recent.slice(1).map((p,i)=>(day(p[0])-day(recent[i][0]))/DAY));
    const result=[sorted.length,sorted[0][0],gap,DAYS.map(days=>{const eligible=sorted.filter(p=>day(p[0])>=day(row[3])-days*DAY);return eligible.length<2?null:[eligible[0][0],eligible[0][1],eligible[0][2],eligible.length];})];
    if(!valid(row,result))throw Error('Invalid GemRate display summary');return result;
  }
  function compare(row,summary,days,now=Date.now()){
    if(!valid(row,summary)||!DAYS.includes(days))return {available:false,reason:'履歴接続待ち'};
    const stale=now-day(row[3])>168*3600000||now<day(row[3]),window=summary[3][DAYS.indexOf(days)];
    if(!window)return {available:false,reason:summary[0]===1?'実測1点・比較待ち':'期間内の実測不足',observed:1,stale};
    const span=(day(row[3])-day(window[0]))/DAY,delta=row[1]-window[1],partial=span<days;
    return {available:true,delta,rate:window[1]>0?100*delta/window[1]:null,daily:delta/span,
      psa10RateChange:100*(row[1]/row[2]-window[1]/window[2]),start:window[0],end:row[3],span,observed:window[3],maxGap:summary[2],partial,stale,
      label:stale?'比較不足・古値':delta<0?'減少・訂正確認':delta>0?'増加':'横ばい',correction:delta<0||row[2]<window[2]};
  }
  // Display only: one card's 30-day change when the window is long and fresh enough to read as a monthly pace.
 function recentGrowth(row,summary,referenceDay){
  const recent=compare(row,summary,30);
  if(!recent.available||recent.span<MONTHLY_MIN_SPAN||recent.rate===null)return null;
  const age=(referenceDay-day(row[3]))/DAY;
  return referenceDay!==null&&age>=0&&age<=30?recent:null;
 }
 // The PSA10 rate the profits and caps use (owner approval 2026-12-23): the all-time rate is too high for
 // cards graded now (2.8 points on traded cards, 4.7 on SM), so the cards graded since the saved official count are mixed in.
 // rate = all-time + (recent - all-time) * n / (n + 200); fewer than 20 recent cards keep the all-time rate.
 const RATE_BLEND=200,RATE_MIN_RECENT=20,RATE_DAYS=200;
 // Display only (owner 2026-12-31): the all-time rate is what PSA's own page shows, so a card whose used rate is
 // this many points away gets both; otherwise the used rate looks like a mistake.
 const RATE_APART=10;
 function gradeRate(saved,row,summary){
  if(!Number.isFinite(saved?.rate)||saved.bundle||!counts(saved.ten,saved.total)||!valid(row,summary))return null;
  const savedDate=String(saved.f||'').slice(0,10),from=day(savedDate),end=day(row[3]);
  // A newer official count wins; a count that went down is a correction or another print, so nothing is mixed.
  if(from===null||from>=end||row[1]<saved.ten||row[2]<saved.total)return null;
  const base=(end-from)/DAY<=RATE_DAYS?[savedDate,saved.ten,saved.total]:summary[3][3];
  const cumulative=row[1]/row[2]*100,count=base?row[2]-base[2]:0,ten=base?row[1]-base[1]:0;
  if(count<RATE_MIN_RECENT||ten<0||ten>count)return {rate:cumulative,cumulative,recent:null,count:Math.max(0,count),from:base?.[0]||null,to:row[3]};
  const recent=ten/count*100;
  const rate=cumulative+(recent-cumulative)*count/(count+RATE_BLEND);
  return {rate,cumulative,recent,count,from:base[0],to:row[3],...(Math.abs(rate-cumulative)>=RATE_APART&&{apart:cumulative})};
 }
 // Replaces each saved rate in place and keeps the saved one as savedRate for the official-count display.
 function applyGradeRates(population,data){
  let applied=0;
  if(data?.source!=='GemRate'||data?.grader!=='PSA'||data?.population?.rule!=='same-source-exact-print-dated-v1')return applied;
  for(const [id,row] of Object.entries(data.cards||{})){
   const saved=population[id];if(!saved||saved.recentGrades)continue;
   const result=gradeRate(saved,row,data.population.cards?.[id]);if(!result)continue;
   population[id]={...saved,rate:result.rate,savedRate:saved.rate,recentGrades:result};applied++;
  }
  return applied;
 }
 // Display only: where one card's monthly PSA10 growth stands among cards that really trade
 // (PSA10 of 10,000 yen or more, 5 or more trades in 30 days). Low-priced cards would distort the middle.
 const GROWTH_COMPARE={minPsa10:10000,minTrades30:5,minCards:30};
 function growthComparison(gemrate,referenceDay,cards){
  const rateOf=id=>{
   const row=gemrate?.cards?.[id],recent=recentGrowth(row,gemrate?.population?.cards?.[id],referenceDay);
   return recent?Math.max(0,recent.daily*30/row[1]*100):null;
  };
  const rates=[];
  for(const card of cards){
   if(!(card.snkPsa10Price>=GROWTH_COMPARE.minPsa10&&card.p10tv30>=GROWTH_COMPARE.minTrades30))continue;
   const rate=rateOf(card.id);if(rate!==null)rates.push(rate);
  }
  if(rates.length<GROWTH_COMPARE.minCards)return ()=>null;
  rates.sort((a,b)=>a-b);
  const at=share=>{const place=(rates.length-1)*share;return Math.round((rates[Math.floor(place)]+rates[Math.ceil(place)])/2*10)/10;};
  const low=at(0.25),median=at(0.5),high=at(0.75);
  // The yardstick: a quarter of the cards grow slower than low, a quarter faster than high.
  return Object.assign(id=>{
   const rate=rateOf(id);if(rate===null)return null;
   const above=rates.filter(value=>value>rate).length;
   return {top:Math.min(100,Math.max(1,Math.round(above/rates.length*100))),cards:rates.length,median,
    word:rate>=high?'多め':rate<=low?'少なめ':'普通'};
  },{rateOf,baseline:{cards:rates.length,low,median,high}});
 }
 return {identityMark,sameIdentity,DAYS,MONTHLY_MIN_SPAN,day,counts,valid,summarize,compare,recentGrowth,growthComparison,gradeRate,applyGradeRates};
});
