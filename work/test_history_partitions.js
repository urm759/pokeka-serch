const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const history = require('./history_partitions');
const size = require('./publication_file_size');
const {capture} = require('./capture_unpublished_data');
const {restore} = require('./restore_price_artifact');
const zip = require('./fixtures/recovery_zip');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-partitions-'));
const git = (...args) => execFileSync('git', args, {cwd:root, stdio:['ignore','pipe','pipe']});
const text = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
const bytes = file => fs.readFileSync(path.join(root, file), 'utf8');
const modifiedAt = file => fs.statSync(path.join(root, file), {bigint:true}).mtimeNs;
try {
  git('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'work'));
  const [cadence, calendar, market, buyback] = Object.keys(history.SCHEMAS);
  const dates = ['2026-11-01', '2026-12-01', '2026-11-02'];
  const cards = {last:dates.map((d,i) => [d, i]), empty:[], first:[['2026-11-01',3],['2026-11-01',4]]};
  const quotes = Object.fromEntries(dates.map((date, i) => [date, {price:i, observedAt:date, grade:'PSA10'}]));
  const data = [
    [cadence, {version:1, runs:[{recordedAt:'2026-11-30T15:00:00Z'}, {recordedAt:'2026-11-30T14:59:59Z'}], sources:{}}],
    [calendar, {samples:[{at:'2026-11-01', runId:'one'},{at:'2026-12-01', runId:'two'}], version:1}],
    [market, {dates, cards}],
    [buyback, {version:1, shops:{a:{card:quotes, empty:{}}, b:{}}}]
  ];
  for (const [file,value] of data) {
    text(file,value);
    assert.deepEqual(history.readHistory(root,file),value);
    assert.deepEqual(history.referencedFiles(root,file), []);
    history.writeHistory(root,file,value);
    assert(history.isPartitioned(JSON.parse(bytes(file))));
    assert.equal(JSON.stringify(history.readHistory(root,file)),JSON.stringify(value));
    const files = [file, ...history.referencedFiles(root,file)];
    const before = files.map(modifiedAt);
    history.writeHistory(root,file,value);
    assert.deepEqual([file, ...history.referencedFiles(root,file)], files);
    assert.deepEqual(files.map(modifiedAt), before);
  }
  // Keeping verified parts in one process changes speed only, never the values or the checks.
  history.keepVerifiedParts();
  try {
    for (const [file,value] of data) {
      const one = history.readHistory(root,file), two = history.readHistory(root,file);
      assert.equal(JSON.stringify(one),JSON.stringify(value));
      assert.equal(JSON.stringify(two),JSON.stringify(value));
      const field = history.SCHEMAS[file][0];
      assert.notEqual(one[field],two[field]);
    }
    const rows = history.readHistory(root,market).cards.last;
    rows.push(['2026-12-09',9]); // a reader's own collection
    assert.equal(JSON.stringify(history.readHistory(root,market)),JSON.stringify(data[2][1]));
    assert.throws(() => { 'use strict'; rows[0][1] = 99; }, TypeError); // the kept rows themselves
    assert.throws(() => rows[0].push(1), TypeError);
    // A later save in the same process is visible, and a part that changed on disk is still refused.
    history.writeHistory(root,market,{dates, cards:{...cards, last:[...cards.last,['2026-12-05',8]]}});
    assert.equal(history.readHistory(root,market).cards.last.at(-1)[1],8);
    history.writeHistory(root,market,data[2][1]);
    assert.equal(JSON.stringify(history.readHistory(root,market)),JSON.stringify(data[2][1]));
    const kept = history.referencedFiles(root,market)[0], good = bytes(kept);
    fs.writeFileSync(path.join(root,kept),good + ' ');
    assert.throws(() => history.readHistory(root,market), /Incomplete or damaged history part/);
    fs.unlinkSync(path.join(root,kept));
    assert.throws(() => history.readHistory(root,market), /Incomplete or damaged history part/);
    fs.writeFileSync(path.join(root,kept),good);
    assert.equal(JSON.stringify(history.readHistory(root,market)),JSON.stringify(data[2][1]));
  } finally { history.keepVerifiedParts(false); }

  // A legacy collection with an unexpected shape must survive a failed round trip.
  const unsupported = {shops:{shop:{card:[{price:1}]}}};
  const originalBuyback = bytes(buyback);
  text(buyback,unsupported);
  assert.throws(() => history.writeHistory(root,buyback,unsupported), /History migration round-trip mismatch/);
  assert.equal(bytes(buyback),JSON.stringify(unsupported));
  fs.writeFileSync(path.join(root,buyback),originalBuyback);

  // Simulate a retry with a damaged part left by an interrupted migration.
  const firstPart = history.referencedFiles(root,market)[0];
  const goodPart = bytes(firstPart);
  text(market,data[2][1]);
  const legacy = bytes(market);
  text(firstPart,[]);
  const appended = {dates, cards:{...cards, last:[...cards.last,['2026-12-02',7]]}};
  assert.throws(() => history.writeHistory(root,market,appended), /Incomplete or damaged history part/);
  assert.equal(bytes(market),legacy);
  assert.deepEqual(history.readHistory(root,market),data[2][1]);
  fs.writeFileSync(path.join(root,firstPart),goodPart);
  history.writeHistory(root,market,appended);
  assert.equal(JSON.stringify(history.readHistory(root,market)),JSON.stringify(appended));
  assert.equal(bytes(firstPart),goodPart);
  history.writeHistory(root,market,data[2][1]);

  fs.mkdirSync(path.join(root,'data'));
  text('data/pokemon-cards.json', [{id:'fixture'}]);
  git('add','work','data');
  git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','Partitions');
  assert.equal(JSON.stringify(history.atRef(root,'HEAD',market)),JSON.stringify(data[2][1]));
  const closed = path.join(root,history.directory(market),'2026-11-1');
  const original = new Map(fs.readdirSync(closed).map(file => [file,fs.readFileSync(path.join(closed,file),'utf8')]));
  const next = {dates, cards:{empty:[],last:[['2026-11-01',5],['2026-12-01',1],['2026-11-03',6]]}};
  history.writeHistory(root,market,next);
  for (const [file,bytes] of original) assert.equal(fs.readFileSync(path.join(closed,file),'utf8'),bytes);
  assert.equal(JSON.stringify(history.readHistory(root,market)),JSON.stringify(next));
  const index = fs.readFileSync(path.join(root,market),'utf8');
  history.writeHistory(root,market,next);
  assert.equal(fs.readFileSync(path.join(root,market),'utf8'),index);
  const savedRun=process.env.GITHUB_RUN_ID;
  process.env.GITHUB_RUN_ID='12345';
  let checkpoint;
  try { checkpoint=capture({cwd:root, source:'daily-prevalidation'}); }
  finally {
    if(savedRun===undefined)delete process.env.GITHUB_RUN_ID;
    else process.env.GITHUB_RUN_ID=savedRun;
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(checkpoint.directory,'recovery-manifest.json'),'utf8'));
  const archive=path.join(root,'checkpoint.zip');
  const prefix='checkpoint/';
  const members=Object.fromEntries(manifest.files.map(({file})=>[prefix+file,fs.readFileSync(path.join(checkpoint.directory,file),'utf8')]));
  members[prefix+'recovery-manifest.json']=JSON.stringify(manifest);
  fs.writeFileSync(archive,zip(members));
  git('checkout','HEAD','--',market);
  const base=git('rev-parse','HEAD').toString().trim();
  assert(restore(archive,'12345',base,root).restored.includes(market));
  assert.equal(JSON.stringify(history.readHistory(root,market)),JSON.stringify(next));
  const part=history.referencedFiles(root,market).find(f=>f.includes('2026-11-1'));
  const incomplete=path.join(root,'incomplete.zip');
  delete members[prefix+part];
  fs.writeFileSync(incomplete,zip(members));
  assert.throws(()=>restore(incomplete,'12345',base,root), /Missing recovery input/);

  fs.unlinkSync(path.join(closed,original.keys().next().value));
  assert.throws(() => history.readHistory(root,market), /Incomplete or damaged history part/);

  const big = 'work/large staged.json';
  fs.writeFileSync(path.join(root,big),'');
  fs.truncateSync(path.join(root,big),95 * 1024 ** 2);
  git('add','--',big);
  size.checkStaged(root);
  assert.match(size.notice(root), /large staged\.json/);
  fs.truncateSync(path.join(root,big),95 * 1024 ** 2 + 1);
  git('add','--',big);
  fs.truncateSync(path.join(root,big),0);
  assert.throws(() => size.checkStaged(root), /large staged\.json \(99614721 bytes\)/);
  assert.equal(size.notice(root),null);
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
console.log('History migration, retry, no-op replay, immutable late edits, recovery and staged blob limits passed.');
