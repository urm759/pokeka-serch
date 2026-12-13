// 12-13: Daily/Priority/Watchdog all stopped on "Unproven automatic public identity official-sm12a-082".
// A provider started listing the same printed card, so the official-supplement card left the catalog
// (same identityKey, new id). Its GemRate reference must be skipped, not stop every data update.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..');
const links=require('./gemrate_confirmed_links');
const summary=JSON.parse(fs.readFileSync(path.join(root,'data/gemrate-reference-summary.json')));
const registered=JSON.parse(fs.readFileSync(path.join(root,'work/gemrate-confirmed-reference-registry.json')));
const catalogFile=path.join(root,'data/pokemon-cards.json');
const realCards=JSON.parse(fs.readFileSync(catalogFile));
const [id,entry]=Object.entries(registered.automatic).find(([cardId])=>cardId.startsWith('official-'))||Object.entries(registered.automatic)[0];
assert(entry,'fixture needs one automatic registration');
const original=fs.readFileSync;
function withCatalog(cards,fn){
  fs.readFileSync=function(file,...rest){return path.resolve(String(file))===catalogFile?JSON.stringify(cards):original.call(fs,file,...rest);};
  try{return fn();}finally{fs.readFileSync=original;}
}
const old=realCards.find(c=>c.id===id);
assert(old,'registered card is in the current catalog');
assert.equal(links.validatePublic(root,summary,registered),true,'current data passes');
// Same printed card now comes from a provider under a new id: skip the old reference, keep publishing.
const replaced=realCards.filter(c=>c.id!==id).concat({...old,id:'x-provider-'+id});
assert.equal(withCatalog(replaced,()=>links.validatePublic(root,summary,registered)),true);
// A card that vanished without a same-identity replacement still stops publication.
const vanished=realCards.filter(c=>c.id!==id);
assert.throws(()=>withCatalog(vanished,()=>links.validatePublic(root,summary,registered)),/Unproven automatic public identity|Invalid public reference/);
// A card that is still present but changed identity still stops publication.
const changed=realCards.map(c=>c.id===id?{...c,identityKey:c.identityKey+'|changed'}:c);
assert.throws(()=>withCatalog(changed,()=>links.validatePublic(root,summary,registered)),/Unproven automatic public identity/);
console.log('PASS GemRate public reference: superseded official supplement skipped; vanished or changed identity still stops');
