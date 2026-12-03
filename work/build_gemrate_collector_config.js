// Small extension-only configuration; never an observation or an initial UI input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),core=require('./gemrate-collector-extension/core');
const expansion=require('./gemrate_collection_expansion');
const digest=targets=>crypto.createHash('sha256').update(JSON.stringify(targets)).digest('hex');
function build(root=path.join(__dirname,'..')){
 const read=f=>JSON.parse(fs.readFileSync(path.join(root,f))),optional=(f,fallback)=>fs.existsSync(path.join(root,f))?read(f):fallback;
 const focus=new Set((optional('work/pop-focus-targets.json',{rows:[]}).rows||[]).map(r=>r.setCode));
 const targets=core.groups(read('work/gemrate-reviewed-sets.json'),read('data/gemrate-reference-summary.json'),optional('work/gemrate-collection-sets.json',{version:1,sets:[]}))
   .map(s=>({...s,priority:focus.has(s.setCode)?1:0})).sort((a,b)=>a.setCode.localeCompare(b.setCode));
 const result={schema:1,version:digest(targets),targets};
 const ranked=expansion.active(expansion.load(root));
 if(ranked.length){
   const byCode=new Map(targets.map(s=>[s.setCode,s]));
   const staged=ranked.map(({setCode,expansionRank,cadenceDays,...scope})=>{
     const known=byCode.get(setCode);
     if(known&&(known.set!==scope.set||known.year!==scope.year))throw Error('Staged GemRate scope disagrees with registered set '+setCode);
     if(!known&&targets.some(s=>s.year===scope.year&&s.set===scope.set))throw Error('Staged GemRate page already belongs to another code '+setCode);
     return known?{setCode,expansionRank,cadenceDays}:{setCode,...scope,url:core.url(scope),cards:0,baselineDate:null,expansionRank,cadenceDays,provisional:true};
   });
   // Older collectors only read expansion. Give them the base schedule until
   // the collector that protects established rechecks has been reloaded.
   result.weeklyExpansion={version:digest(core.withExpansion(targets,staged)),targets:staged};
 }
 const file=path.join(root,'data/gemrate-collector-config.json'),text=JSON.stringify(result);if(!fs.existsSync(file)||fs.readFileSync(file,'utf8')!==text)fs.writeFileSync(file,text);
 return result;
}
module.exports={build};if(require.main===module){const r=build();console.log(JSON.stringify({version:r.version,targets:r.weeklyExpansion?core.withExpansion(r.targets,r.weeklyExpansion.targets).length:r.targets.length,cards:r.targets.reduce((n,s)=>n+s.cards,0)}));}
