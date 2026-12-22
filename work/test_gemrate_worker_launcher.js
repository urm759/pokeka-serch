const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { launch } = require('./gemrate_worker_launcher');
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'gemrate-launcher-'));
try {
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const bootstrap = path.join(store, 'pc/bootstrap.js'), released = path.join(store, 'worker/work/run_gemrate_worker.js');
  write(bootstrap, "module.exports={run:(root,store)=>['bootstrap',root,store]};");
  assert.deepEqual(launch('root', store, bootstrap), ['bootstrap', 'root', store], 'only a missing worker uses the PC copy');
  write(released, "module.exports={run:(root,store)=>['released',root,store]};");
  assert.deepEqual(launch('root', store, bootstrap), ['released', 'root', store]);
  delete require.cache[require.resolve(released)];
  write(released, 'this is not code');
  assert.throws(() => launch('root', store, bootstrap));
  const failure = JSON.parse(fs.readFileSync(path.join(store, 'last-worker-failure.json'), 'utf8'));
  assert(failure.reason && Date.parse(failure.at), 'broken released code leaves a failure record instead of silence');
  // The launcher must stay free of import rules, or it can go stale again.
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'gemrate_worker_launcher.js'), 'utf8'), /checkpoint|sparse|git\(/);
  console.log('PASS GemRate PC launcher always runs released code and records load failures');
} finally { fs.rmSync(store, { recursive: true, force: true }); }