// Small extension-only configuration; never an observation or an initial UI input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),core=require('./gemrate-collector-extension/core');
const expansion=require('./gemrate_collection_expansion');
const digest=targets=>crypto.createHash('sha256').update(JSON.stringify(targets)).digest('hex');
function build(root=path.join(__dirname,'..')){
 const read=f=>JSON.parse(fs.readFileSync(path.join(root,f))),optional=(f,fallback)=>fs.existsSync(path.join(root,f))?read(f):fallback;
 const focus=new Set((optional('work/pop-focus-targets.json',{rows:[]}).rows||[]).map(r=>r.setCode));
 const targets=core.groups(read('work/gemrate-reviewed-sets.json'),read('data/gemrate-reference-summary.json'),optional('work/gemrate-collection-sets.json',{version:1,sets:[]}))
   .map(s=>({...s,priority:focus.has(s.printedSetCode??s.setCode)?1:0})).sort((a,b)=>a.setCode.localeCompare(b.setCode));
 const result={schema:1,version:null,targets};
 const plan=expansion.load(root),ranked=expansion.effective(root,plan);
 if(ranked.length){
   const {counts,coverage}=expansion.candidateQueue(root,[...targets,...ranked]);
   const byCode=new Map(targets.map(s=>[s.setCode,s]));
   const staged=ranked.map(({setCode,expansionRank,cadenceDays,...scope})=>{
     const known=byCode.get(setCode);
     if(known&&!core.sameRoute(known,scope))throw Error('Staged GemRate scope disagrees with registered set '+setCode);
     const candidateCount=counts.get(setCode);
     if(known&&!known.cards&&candidateCount)known.candidateCount=candidateCount;
     return known?{setCode,expansionRank,cadenceDays}:{setCode,...scope,url:core.url(scope),cards:0,baselineDate:null,
       expansionRank,cadenceDays,provisional:true,...(candidateCount?{candidateCount}:{})};
   });
   const pack=rows=>({version:digest(core.withExpansion(targets,rows)),targets:rows});
   if(staged.some(s=>s.printedSetCode)){
     // Version 0.1.7 reads weeklyExpansion and only understands the standard path.
     result.weeklyExpansion=pack(staged.slice(0,plan.stageEnds[0]));
     result.advancedExpansion=pack(staged);
   }else result.weeklyExpansion=pack(staged);
   expansion.writeCandidateCoverage(root,coverage);
 }
 result.version=digest(targets);
 const file=path.join(root,'data/gemrate-collector-config.json'),text=JSON.stringify(result);if(!fs.existsSync(file)||fs.readFileSync(file,'utf8')!==text)fs.writeFileSync(file,text);
 return result;
}
module.exports={build};if(require.main===module){const r=build(),stage=r.advancedExpansion??r.weeklyExpansion;console.log(JSON.stringify({version:stage?.version??r.version,targets:stage?core.withExpansion(r.targets,stage.targets).length:r.targets.length,cards:r.targets.reduce((n,s)=>n+s.cards,0)}));}
