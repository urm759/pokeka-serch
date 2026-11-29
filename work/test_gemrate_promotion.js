const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const cp = require('node:child_process');
const {mock} = require('node:test');
const promotionReview = require('./gemrate_promotion_review');
const {matchRows,checkCoverage,FILES} = promotionReview;
const reviewStub = mock.method(promotionReview,'review',() => ({
  reviewed:{},collection:{},latest:{parallels:['Base']},inboxCount:1,legacyCount:0,targetReceipts:1,
}));
const {reportHold,run} = require('./gemrate_promotion_pr');
reviewStub.mock.restore();
assert.doesNotThrow(() => checkCoverage(20,40));
assert.throws(() => checkCoverage(20,41), /21枚/);
assert.throws(() => checkCoverage(19,19), /20枚/);
assert.throws(() => checkCoverage(50,165), /83枚/);
assert.doesNotThrow(() => checkCoverage(46,63));
const context = {grader:'PSA',language:'Japanese',set:'Pokemon Japanese Example',year:2019,
  pageUrl:'https://www.gemrate.com/item-details?grader=psa&category=tcg-cards&set_name=Pokemon+Japanese+Example&year=2019',
  sourceUpdatedDate:'2026-11-01',retrievedAt:'2026-11-02T00:00:00Z',contextProof:'sha256:'+'a'.repeat(64)};
const header = 'Card #,Name,Parallel,Gems,Total\n';
const rows = ['1,Pikachu,Base,10,15','2,Pikachu Error,Base,10,15','3,Pikachu,Reverse Holo,10,15','4,Unmatched,Art Rare,10,15'];
const check = input => matchRows(Buffer.from(header+input.join('\n')),context,{setCode:'EX',denominator:10},[],{},[]);
assert.equal(check(rows).eligible,2);
assert.equal(check(rows).matched,0);
assert.throws(() => check([...rows,rows[0]]), /重複/);
const comments = [];
const fake = (cmd,args,cwd,input) => {
  assert.equal(cmd,'gh');
  if (args[1] === 'list') return JSON.stringify([{number:124,state:'OPEN'}]);
  if (args[0] === 'api') return comments.join('\n');
  assert.deepEqual(args.slice(0,3), ['issue','comment','124']);
  comments.push(input);
};
for (let i=0;i<2;i++) reportHold('.', {setCode:'MC'}, '対象165行中50枚', 'same', fake);
assert.equal(comments.length,1);
assert.match(comments[0],/対象165行中50枚/);
console.log('PASS threshold boundaries, prospective denominator, error prints, duplicate CSV and one monitor comment');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(),'gemrate-promotion-test-'));
const root = path.join(sandbox,'repo'), store = path.join(sandbox,'private');
const draftUrl = 'https://github.com/urm759/pokeka-serch/pull/999';
const author = {};
let checkout, refreshed = false, failFetch = true;
const commandStub = mock.method(cp,'execFileSync',(program,args,{cwd}) => {
  if (program === 'gh' && args[1] === 'list') return '[]';
  if (program === 'gh' && args[1] === 'create') {
    assert(args.includes('--draft'));
    return draftUrl;
  }
  if (program === process.execPath) {
    assert.equal(cwd,checkout);
    return '';
  }
  assert.equal(program,'git');
  if (args[0] === 'ls-remote') return '';
  if (args[0] === 'fetch') {
    assert.equal(cwd,root);
    assert.deepEqual(args,['fetch','--no-tags','origin','+refs/heads/main:refs/remotes/origin/main']);
    if (failFetch) throw Error('origin unavailable');
    refreshed = true;
  } else if (args[0] === 'worktree' && args[1] === 'add') {
    assert(refreshed,'fetch must complete before making the worktree');
    assert.equal(cwd,root);
    assert.equal(args[4],'origin/main');
    checkout = args[3];
    fs.mkdirSync(path.join(checkout,'work'),{recursive:true});
  } else if (args[0] === 'worktree' && args[1] === 'remove') {
    assert.equal(args[3],checkout);
    for (const file of FILES) fs.unlinkSync(path.join(checkout,file));
    fs.rmdirSync(path.join(checkout,'work'));
    fs.rmdirSync(checkout);
  } else {
    assert.equal(cwd,checkout);
    if (args[0] === 'config' && args[1] === '--bool') return 'true';
    if (args[0] === 'config') {
      assert.equal(args[1],'--worktree');
      author[args[2]] = args[3];
    } else if (args[0] === 'diff') return FILES.join('\n');
    else if (args[0] === 'commit') assert.deepEqual(author,{
      'user.name':'GemRate set promotion (automatic)',
      'user.email':'301757673+urm759@users.noreply.github.com',
    });
    else if (args[0] === 'rev-parse') return 'a'.repeat(40);
    else assert(['add','push','sparse-checkout'].includes(args[0]),args.join(' '));
  }
  return '';
});
try {
  fs.mkdirSync(path.join(root,'work'),{recursive:true});
  fs.mkdirSync(store);
  fs.writeFileSync(path.join(root,FILES[0]),JSON.stringify({sets:[]}));
  fs.writeFileSync(path.join(root,FILES[1]),JSON.stringify({sets:[{setCode:'EX',set:context.set,year:context.year}]}));
  fs.writeFileSync(path.join(store,'manifest.json'),JSON.stringify({files:[{kind:'list',context,sha256:'b'.repeat(64)}]}));
  assert.throws(() => run(root,store),/再試行するセット EX/);
  assert.equal(checkout,undefined,'a failed fetch must not create a worktree');
  failFetch = false;
  run(root,store);
  assert.equal(JSON.parse(fs.readFileSync(path.join(store,'gemrate-promotion-state.json'))).EX.pr,draftUrl);
  assert(!fs.existsSync(checkout));
} finally {
  commandStub.mock.restore();
  assert.equal(path.dirname(sandbox),path.resolve(os.tmpdir()));
  assert(path.basename(sandbox).startsWith('gemrate-promotion-test-'));
  fs.rmSync(sandbox,{recursive:true,force:true});
}
console.log('PASS automatic draft retries failed fetch, starts on fresh origin/main, and sets author only in its worktree');
