// Receipt processing is separate from acquisition and domestic updates.
const fs=require('node:fs'),path=require('node:path');
function run({push=false}={}){
 const root=path.resolve(__dirname,'..'),store=process.env.GEMRATE_PRIVATE_STORE||path.resolve(root,'../private-research/gemrate'),at=new Date().toISOString();
 const browserReceipts=require('./gemrate_browser_receipts').receive(root,store);
 const collectionExpansion=require('./gemrate_collection_expansion');
 collectionExpansion.buildProgress(root,store);
 const imported=require('./gemrate_private_inbox').run(store);
 let expansion;
 try{expansion=collectionExpansion.monitor(root,store,{onceDaily:true});}
 catch(error){expansion={status:'measurement-hold',reason:error.code||error.message};require('./acquisition_retry').atomicWrite(path.join(store,'gemrate-expansion-capacity.json'),{at,...expansion});}
 const projection=require('./build_gemrate_public_reference').build(root,store);
 const checkpoint=require('./gemrate_reference_checkpoint');
 const publication=push?checkpoint.push(root,store):{status:'validated-local-outbox',path:checkpoint.enqueue(root,store)};
 const browserCleanup=require('./gemrate_browser_receipts').finalize(root,store);
 if(push){
  try{require('./gemrate_promotion_pr').run(root,store,{browser:browserReceipts.status,inbox:imported.status,expansionBlocked:['capacity-hold','measurement-hold'].includes(expansion?.status)});}
  catch(error){require('./acquisition_retry').atomicWrite(path.join(store,'last-promotion-error.json'),{at,reason:error.message});console.warn('GemRate確認済み提案は保留。次の受領処理で再試行します。');}
 }
 const result={at,browserReceipts,browserCleanup,expansion:expansion?.status,imported:{newPrivateObservations:imported.newPrivateObservations,firstMatchedIdentities:imported.firstMatchedIdentities,reusedMappings:imported.reusedMappings,retainedCsvReevaluations:imported.retainedCsvReevaluations},projection,publication,sourceAcquisitions:0,calculationAdopted:0,llmCalls:0,codexCalls:0};
 require('./acquisition_retry').atomicWrite(path.join(store,'last-reference-pipeline.json'),result);console.log(JSON.stringify(result));return result;
}
if(require.main===module){try{run({push:process.argv.includes('--push')});}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={run};
