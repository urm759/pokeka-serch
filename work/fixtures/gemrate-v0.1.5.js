// GemRate 0.1.5, taken from the first parent of #205 (5bba64008).
// Keep the prior chooser independent of the live extension. Target fields
// retain the ordering and inputs used by choose and by the receipt replay.

const DAY=86400000;
const day=at=>new Date(Date.parse(at)+9*3600000).toISOString().slice(0,10);
const hasBudget=(state,at)=>(state.attempts||state.checks||[]).filter(c=>day(c.at)===day(at)).length<25;
function choose(sets,state,at){
  const verified=Boolean(state.runtimeVersion&&state.exportBindingVersion===state.runtimeVersion);
  const today=day(at), weekly=s=>Number.isInteger(s.year)&&s.year<=2019;
  if(!hasBudget(state,at))return null;
  const layered=sets.some(s=>s.expansionRank);
  const lastCheck=s=>state.sets?.[s.setCode]?.checkedAt||state.sets?.[s.setCode]?.checkedDay||'';
  const lane=s=>{
    if(s.cards) return !weekly(s)?0:s.expansionRank?5:1;
    if(lastCheck(s)) return 4; // Rechecks of collection-only sets cannot starve first receipts.
    return s.expansionRank?3:2;
  };
  const due=sets.filter(s=>{
    const old=state.sets?.[s.setCode];
    if(old?.hold&&old.hold.stage!=='csv-receipt'||old?.retryAt>Date.parse(at)||old?.attemptDay===today&&old.attempts>=2)return false;
    const last=old?.checkedDay||(old?.checkedAt&&day(old.checkedAt));
    if(s.provisional&&last)return false; // Collect one CSV while awaiting reconciliation.
    if(recoverableCsv(s,old,old?.sourceDate,verified))return true;
    if(!last)return true;
    return Date.parse(today)-Date.parse(last)>=(s.cadenceDays??(weekly(s)?7:1))*DAY;
  });
  const oldest=(a,b)=>lastCheck(a).localeCompare(lastCheck(b));
  return due.filter(s=>s.cards||state.newSetDay!==today).sort((a,b)=>
    (layered?lane(a)-lane(b):Number(b.cards>0)-Number(a.cards>0))
    || (a.provisional&&b.provisional?a.expansionRank-b.expansionRank:oldest(a,b))
    || Number(weekly(a))-Number(weekly(b))||(b.priority||0)-(a.priority||0)||a.setCode.localeCompare(b.setCode))[0]||null;
}
function recoverableCsv(set,old,date,verified){
  if(!verified||old?.hold?.stage!=='csv-receipt'||!Number.isFinite(Date.parse(old.hold.at||'')))return false;
  const baseline=[set.baselineDate,old.exportedDate].filter(Boolean).sort().at(-1)||'';
  return date>day(old.hold.at)&&date>baseline;
}

const base = [
  {"setCode":"M1L","year":2025,"cards":43,"priority":0},
  {"setCode":"M1S","year":2025,"cards":46,"priority":1},
  {"setCode":"MC","year":2025,"cards":0,"priority":1},
  {"setCode":"S4A","year":2020,"cards":57,"priority":0},
  {"setCode":"S6A","year":2021,"cards":60,"priority":0},
  {"setCode":"S8B","year":2021,"cards":133,"priority":1},
  {"setCode":"SM10","year":2019,"cards":0,"priority":0},
  {"setCode":"SM10B","year":2019,"cards":17,"priority":0},
  {"setCode":"SM11B","year":2019,"cards":31,"priority":1},
  {"setCode":"SM12A","year":2019,"cards":75,"priority":0},
  {"setCode":"SM8B","year":2018,"cards":0,"priority":1},
  {"setCode":"SM9","year":2018,"cards":57,"priority":1},
  {"setCode":"SM9A","year":2019,"cards":0,"priority":0},
  {"setCode":"SM9B","year":2019,"cards":0,"priority":1},
  {"setCode":"SV-P","year":2023,"cards":9,"priority":1},
  {"setCode":"SV11B","year":2025,"cards":93,"priority":0},
  {"setCode":"SV11W","year":2025,"cards":104,"priority":0},
  {"setCode":"SV1S","year":2023,"cards":38,"priority":0},
  {"setCode":"SV2A","year":2023,"cards":119,"priority":0},
  {"setCode":"SV2D","year":2023,"cards":49,"priority":0},
  {"setCode":"SV3","year":2023,"cards":61,"priority":1},
  {"setCode":"SV4A","year":2023,"cards":89,"priority":0},
  {"setCode":"SV7A","year":2024,"cards":38,"priority":1},
  {"setCode":"XYBEST","year":2017,"cards":0,"priority":0},
];
const staged = [
  {"setCode":"SM3+","set":"Pokemon Japanese Sun & Moon Strength Expansion Pack Shining Legends","year":2017,"denominator":72,"cards":0,"expansionRank":1,"cadenceDays":10,"provisional":true},
  {"setCode":"SM4+","set":"Pokemon Japanese Sun & Moon GX Battle Boost","year":2017,"denominator":114,"cards":0,"expansionRank":2,"cadenceDays":10,"provisional":true},
  {"setCode":"SM5+","set":"Pokemon Japanese Sun & Moon Strength Expansion Pack Ultra Force","year":2018,"denominator":50,"cards":0,"expansionRank":3,"cadenceDays":10,"provisional":true},
  {"setCode":"CLF","set":"Pokemon Japanese CLF-Trading Card Game Classic Venusaur Suicune ex Deck","year":2023,"denominator":32,"cards":0,"expansionRank":4,"cadenceDays":1,"provisional":true},
  {"setCode":"SML","set":"Pokemon Japanese Family Pokemon Card Game","year":2019,"denominator":51,"cards":0,"expansionRank":5,"cadenceDays":10,"provisional":true},
  {"setCode":"SM5S","set":"Pokemon Japanese Sun & Moon Ultra Sun","year":2017,"denominator":66,"cards":0,"expansionRank":6,"cadenceDays":10,"provisional":true},
  {"setCode":"SM6A","set":"Pokemon Japanese Sun & Moon Dragon Storm","year":2018,"denominator":53,"cards":0,"expansionRank":7,"cadenceDays":10,"provisional":true},
  {"setCode":"SMP2","set":"Pokemon Japanese Sun & Moon Detective Pikachu","year":2019,"denominator":24,"cards":0,"expansionRank":8,"cadenceDays":10,"provisional":true},
  {"setCode":"SM7B","set":"Pokemon Japanese Sun & Moon Strength Expansion Pack Fairy Rise","year":2018,"denominator":50,"cards":0,"expansionRank":9,"cadenceDays":10,"provisional":true},
  {"setCode":"SM7A","set":"Pokemon Japanese Sun & Moon Strength Expansion Pack Thunderclap Spark","year":2018,"denominator":60,"cards":0,"expansionRank":10,"cadenceDays":10,"provisional":true},
];
const configVersion = "7d227625134ec9f2e209182f27a6d58c92c20f9234c53e8a542e2e310a5460e8";
const usesNewSetSlot = set => !set.cards; // service-worker.js finish()

module.exports = {choose, usesNewSetSlot, base, staged, configVersion};
