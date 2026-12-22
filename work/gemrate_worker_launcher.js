// Copy of this file runs on the owner's PC as run_gemrate_worker.js (hourly task). It holds no import rules:
// the released main code in the worker directory does the work, so a merged change reaches the PC by itself.
// 2026-12-22: a private copy of the rules went stale and every import failed for 19 hours.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const ROOT = path.resolve(__dirname, '..'), STORE = path.resolve(ROOT, '../private-research/gemrate');

function launch(root = ROOT, store = STORE, bootstrap = path.join(__dirname, 'run_gemrate_worker.bootstrap.js')) {
  const released = path.join(store, 'worker/work/run_gemrate_worker.js');
  try {
    // The bootstrap copy is used only to create a missing worker directory.
    return require(fs.existsSync(released) ? released : bootstrap).run(root, store);
  } catch (error) {
    // The released code records its own failures; this covers code that cannot even be loaded.
    fs.writeFileSync(path.join(store, 'last-worker-failure.json'),
      JSON.stringify({ at: new Date().toISOString(), reason: error.message, sourceAcquisitions: 0 }, null, 2) + '\n');
    throw error;
  }
}

if (require.main === module) {
  try { console.log(JSON.stringify(launch())); } catch (error) { console.error(error.message); process.exitCode = 1; }
  // Independent domestic maintenance, also when GemRate fails. Released code only.
  const bridge = path.join(STORE, 'worker/work/run_pc_freshness_bridge.js');
  if (fs.existsSync(bridge)) {
    const result = cp.spawnSync(process.execPath, [bridge], { cwd: path.join(STORE, 'worker'),
      env: { ...process.env, GEMRATE_PRIVATE_STORE: STORE }, encoding: 'utf8', maxBuffer: 8e6, timeout: 1200000 });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status !== 0 || result.error) process.exitCode = 1;
  }
}
module.exports = { launch };