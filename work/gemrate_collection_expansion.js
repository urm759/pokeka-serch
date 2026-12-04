const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { atomicWrite, lock } = require('./acquisition_retry');
const { outside } = require('./gemrate_private_store');
const { validRoute, sameRoute } = require('./gemrate-collector-extension/core');

const ROOT = path.resolve(__dirname, '..');
const FILE = 'work/gemrate-collection-expansion.json';
const LEDGER = 'gemrate-expansion-capacity.json';
const CADENCE = 10;
const cadence = s => s.cadenceDays ?? (s.year <= 2019 ? CADENCE : 1);
const MiB = 1024 ** 2;
const BUDGET = { data: 600 * MiB, ui: 28 * MiB, gemrateUi: 2 * MiB, private: 24 * 1024 * MiB };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const jstDay = at => new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10);

function load(root) {
  const file = path.join(root, FILE);
  if (!fs.existsSync(file)) return null;
  const plan = read(file);
  const { candidates, activeStage, stageEnds } = plan;
  if (plan.version !== 1 || !Array.isArray(stageEnds) || stageEnds.length !== 4
    || stageEnds.some((end, i) => !Number.isSafeInteger(end) || end <= (stageEnds[i - 1] ?? 0))
    || !Number.isSafeInteger(activeStage) || activeStage < 1 || activeStage > stageEnds.length
    || candidates?.length !== stageEnds.at(-1)
    || new Set(candidates.map(s => s.setCode)).size !== candidates.length
    || new Set(candidates.map(s => s.year + '|' + s.set)).size !== candidates.length
    || candidates.some(s => !validRoute(s) || !s.set.startsWith('Pokemon Japanese ')
      || !Number.isSafeInteger(s.year) || !Number.isSafeInteger(s.popOnly) || !Number.isSafeInteger(s.ordinary)
      || s.popOnly < s.ordinary || s.ordinary < 0
      || (s.cadenceDays != null && (!Number.isSafeInteger(s.cadenceDays) || s.cadenceDays <= 0))
      || (s.nameStatus != null && !['confirmed', 'needs-confirmation'].includes(s.nameStatus))
      || (s.denominator != null && (!Number.isSafeInteger(s.denominator) || s.denominator <= 0)))) {
    throw Error('Invalid GemRate expansion plan');
  }
  return plan;
}

function active(plan) {
  return (plan?.candidates.slice(0, plan.stageEnds[plan.activeStage - 1]) || [])
    .map(({ setCode, set, year, denominator, nameStatus, cadenceDays, printedSetCode, pagePath }, index) => ({
      setCode, set, year, denominator, language: 'Japanese', grader: 'PSA',
      ...(nameStatus ? { nameStatus } : {}),
      ...(printedSetCode ? { printedSetCode, pagePath } : {}),
      expansionRank: index + 1, cadenceDays: cadence({ year, cadenceDays })
    }));
}

function bytes(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += bytes(file);
      else if (e.isFile()) total += fs.statSync(file).size;
    } catch (error) {
      // The PC worker can atomically replace independent receipt and price files.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return total;
}

function publicBytes(root) {
  if (fs.existsSync(path.join(root, 'data/ui/manifest.json'))) {
    return {
      data: bytes(path.join(root, 'data')),
      ui: bytes(path.join(root, 'data/ui')),
      gemrateUi: fs.statSync(path.join(root, 'data/ui/gemrate-reference-summary.json')).size
    };
  }
  // The hourly receipt worker is sparse. Measure the tracked files at its checked-out commit.
  const result = { data: 0, ui: 0, gemrateUi: 0 };
  const files = execFileSync('git', ['ls-tree', '-rlz', 'HEAD', '--', 'data'], { cwd: root, encoding: 'utf8' });
  for (const entry of files.split('\0').filter(Boolean)) {
    const [meta, file] = entry.split('\t'), size = Number(meta.trim().split(/\s+/).at(-1));
    if (!Number.isSafeInteger(size)) throw Error('Invalid tracked data size');
    result.data += size;
    if (file.startsWith('data/ui/')) result.ui += size;
    if (file === 'data/ui/gemrate-reference-summary.json') result.gemrateUi = size;
  }
  if (!result.data || !result.ui || !result.gemrateUi) throw Error('Published data size unavailable');
  return result;
}

function estimate(current, candidates) {
  // Reserve compact public copies at 100 domestic catalog rows per set, including history.
  const rows = candidates.length * 100;
  const packed = rows * 256;
  const data = rows * 512 + packed + candidates.length * 1024;
  // Treat every success as an export. Allow 1 MiB for CSV, backup, parsed
  // rows, proof and indexing, over a rolling 90-day operating horizon.
  const exports = candidates.reduce((n, s) => n + Math.ceil(90 / cadence(s)), 0);
  const projected = {
    data: current.data + data, ui: current.ui + packed, gemrateUi: current.gemrateUi + packed,
    private: current.private + exports * MiB
  };
  return { projected, exports, rows, overBudget: Object.keys(BUDGET).filter(k => projected[k] >= BUDGET[k]) };
}

function reconciliation(root, store, plan) {
  const reviewed = read(path.join(root, 'work/gemrate-reviewed-sets.json')).sets;
  const file = path.join(store, 'manifest.json');
  const receipts = fs.existsSync(file) ? read(file).files : [];
  const overrides = path.join(store, 'gemrate-expansion-reference-only.json');
  const referenceOnly = fs.existsSync(overrides) ? read(overrides) : {};
  return active(plan).map(s => {
    const promoted = !s.printedSetCode && reviewed.some(r => r.setCode === s.setCode && sameRoute(r, s)
      && r.automaticReference?.rule === 'exact-reviewed-set-v1');
    const receipt = receipts.findLast(r => ['processed', 'review'].includes(r.status)
      && r.context?.set === s.set && r.context?.year === s.year && r.expansionReview?.setCode === s.setCode
      && r.expansionReview.reason !== 'manual-promo-print-review-required');
    const hold = referenceOnly[s.setCode];
    return {
      setCode: s.setCode,
      status: promoted ? 'reviewed' : receipt?.expansionReview.matched > 0 ? 'csv-reconciled'
        : receipt || (hold?.set === s.set && hold?.year === s.year) ? 'reference-only' : 'awaiting-reconciliation',
      ...(receipt ? { matched: receipt.expansionReview.matched, reason: receipt.expansionReview.reason } : {})
    };
  });
}

function storePath(root, store) {
  const dir = fs.realpathSync(store);
  if (!outside(fs.realpathSync(root), dir) || !fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').split(/\r?\n/).includes('*')) {
    throw Error('Expansion ledger requires the private deny-all store');
  }
  return dir;
}

function markReferenceOnly(root, store, code, job, reason) {
  const dir = storePath(root, store);
  const set = active(load(root)).find(s => s.setCode === code);
  if (!set || !/^[a-f0-9-]{36}$/i.test(job) || !reason?.trim()) throw Error('Set, collector job ID and reason required');
  const index = read(path.join(dir, 'browser-receipts.json')).receipts[job];
  const bytes = fs.readFileSync(path.join(dir, 'browser-receipts', job + '.receipt.json'));
  const receipt = JSON.parse(bytes);
  if (!index?.held || index.setCode !== code || index.status !== 'complete' || receipt.temporary
    || index.metadataSha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw Error('No completed permanent collector hold for this set');
  }
  require('./gemrate_browser_receipts').validateHold(receipt, root);
  const file = path.join(dir, 'gemrate-expansion-reference-only.json');
  const release = lock(path.join(dir, '.gemrate-expansion.lock'));
  try {
    const rows = fs.existsSync(file) ? read(file) : {};
    rows[code] = { set: set.set, year: set.year, sha256: index.metadataSha256, reason };
    atomicWrite(file, rows);
  } finally { release(); }
}

function monitor(root, store, { advance = false, onceDaily = false, at = new Date().toISOString() } = {}) {
  if (!load(root)) return null;
  const dir = storePath(root, store), file = path.join(dir, LEDGER);
  const release = lock(path.join(dir, '.gemrate-expansion.lock'));
  try {
    const plan = load(root), saved = fs.existsSync(file) ? read(file) : null;
    if (onceDaily && saved?.evaluatedStage === plan.activeStage && jstDay(saved.at) === jstDay(at)) return saved;
    const nextStage = plan.activeStage + 1;
    const previous = reconciliation(root, dir, plan);
    const unresolved = previous.filter(s => s.status === 'awaiting-reconciliation').map(s => s.setCode);
    const result = { at, evaluatedStage: plan.activeStage, nextStage: plan.stageEnds[nextStage - 1] ? nextStage : null,
      current: null, budget: BUDGET, previous, unresolved };
    try {
      result.current = { ...publicBytes(root), private: bytes(dir) };
      result.stages = plan.stageEnds.map(end => estimate(result.current, plan.candidates.slice(0, end)));
      result.full = result.stages.at(-1);
      const overBudget = result.stages[Math.min(nextStage, plan.stageEnds.length) - 1].overBudget;
      result.status = overBudget.length ? 'capacity-hold' : !result.nextStage ? 'final-stage'
        : unresolved.length ? 'reconciliation-hold' : 'ready';
      result.overBudget = overBudget;
    } catch (error) {
      result.status = 'measurement-hold';
      result.reason = error.code || error.message;
    }
    atomicWrite(file, result);
    if (advance && result.status === 'ready') {
      atomicWrite(path.join(root, FILE), { ...plan, activeStage: nextStage });
      result.advancedTo = nextStage;
      atomicWrite(file, result);
    }
    return result;
  } finally { release(); }
}

if (require.main === module) {
  const [action, code, job, reason] = process.argv.slice(2);
  const store = process.env.GEMRATE_PRIVATE_STORE || path.resolve(ROOT, '../private-research/gemrate');
  if (action === '--reference-only') markReferenceOnly(ROOT, store, code, job, reason);
  else {
    if (action && action !== '--advance') throw Error('Unknown expansion action');
    const result = monitor(ROOT, store, { advance: action === '--advance' });
    console.log(JSON.stringify(result));
    if (action === '--advance' && !result?.advancedTo) process.exitCode = 1;
  }
}
module.exports = { load, active, monitor, estimate, publicBytes, bytes, markReferenceOnly };
