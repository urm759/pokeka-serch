const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { atomicWrite, lock } = require('./acquisition_retry');
const { outside } = require('./gemrate_private_store');
const { validRoute, validSetCode, sameRoute, samePage, sameOptionsPage, nameMismatch, hasSetCodePrefix, temporaryProviderError } = require('./gemrate-collector-extension/core');

const ROOT = path.resolve(__dirname, '..');
const FILE = 'work/gemrate-collection-expansion.json';
const PROGRESS = 'data/gemrate-expansion-progress.json';
const DAILY_DIGEST = 'data/daily-digest.json';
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
      || (s.previousSetName != null && (typeof s.previousSetName !== 'string'
        || !s.previousSetName.startsWith('Pokemon Japanese ') || s.previousSetName === s.set))
      || (s.denominator != null && (!Number.isSafeInteger(s.denominator) || s.denominator <= 0)))) {
    throw Error('Invalid GemRate expansion plan');
  }
  return plan;
}

function active(plan) {
  return (plan?.candidates.slice(0, plan.stageEnds[plan.activeStage - 1]) || [])
    .map(({ setCode, set, year, denominator, nameStatus, previousSetName, cadenceDays, printedSetCode, pagePath }, index) => ({
      setCode, set, year, denominator, language: 'Japanese', grader: 'PSA',
      ...(nameStatus ? { nameStatus } : {}),
      ...(previousSetName ? { previousSetName } : {}),
      ...(printedSetCode ? { printedSetCode, pagePath } : {}),
      expansionRank: index + 1, cadenceDays: cadence({ year, cadenceDays })
    }));
}

const progressReasons = ['set-option-mismatch', 'page-not-ready', 'provider-check', 'csv-receipt'];
const validTime = at => typeof at === 'string' && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
const optionName = name => typeof name === 'string' && name.length <= 256
  && /^Pokemon Japanese [^\p{Cc}<>]+$/u.test(name) && name === name.trim();
const readProgress = root => fs.existsSync(path.join(root, PROGRESS)) ? read(path.join(root, PROGRESS)) : null;
const notQueuedStatus = 'candidate set not queued';

function candidateQueue(root, targets) {
  const file = path.join(root, DAILY_DIGEST);
  const counts = new Map();
  if (!fs.existsSync(file)) return { counts };
  const digest = read(file);
  const cards = digestCandidates(digest);
  // Count a covered promo by its printed code. Only an exact route code
  // contributes to a specific year's priority.
  const queuedCodes = new Set(targets.flatMap(set => set.printedSetCode ? [set.setCode, set.printedSetCode] : [set.setCode]));
  const missing = new Map();
  let queued = 0;
  for (const [id, card] of cards) {
    const code = candidateSetCode(card);
    if (queuedCodes.has(code)) {
      counts.set(code, (counts.get(code) ?? 0) + 1);
      queued++;
    } else {
      if (!missing.has(code)) missing.set(code, []);
      missing.get(code).push(id);
    }
  }
  const notQueuedSets = [...missing].sort(([a], [b]) => (a ?? '').localeCompare(b ?? ''))
    .map(([setCode, ids]) => ({ setCode, status: notQueuedStatus, cardIds: ids.sort() }));
  return { counts, coverage: { date: digest.date, total: cards.size, queued, notQueued: cards.size - queued, notQueuedSets } };
}

function digestCandidates(digest) {
  const candidates = digest.profiles?.filter(p => ['user-priority', 'user-value'].includes(p.id))
    .flatMap(p => p.candidates ?? []) ?? [];
  return new Map([...candidates, ...(digest.storeSheet?.rows ?? []).filter(row => !row.storeOnly)].map(card => [card.id, card]));
}

function candidateSetCode(card) {
  const { extractIdentity, normalizeWidth } = require('./card_identity');
  const promo = normalizeWidth(card.name).match(/\[\s*([A-Z0-9]+-P)\s+\d+\s*\]/i);
  return promo?.[1].toUpperCase() || extractIdentity(card).setCode || null;
}

function writeCandidateCoverage(root, coverage) {
  if (!coverage) return;
  const progress = readProgress(root) ?? { version: 1, sets: {} };
  if (JSON.stringify(progress.candidateCoverage) === JSON.stringify(coverage)) return;
  const result = { ...progress, candidateCoverage: coverage };
  validateProgress(root, result);
  atomicWrite(path.join(root, PROGRESS), result, 0);
}

function validSetOptions(evidence, set) {
  return evidence?.year === set.year && evidence.grader === 'psa' && evidence.category === 'tcg-cards'
    && sameOptionsPage(evidence.url, set) && Array.isArray(evidence.names)
    && evidence.names.every(optionName);
}

function effective(root, plan = load(root), progress = readProgress(root)) {
  return active(plan).map(set => {
    const correction = progress?.sets[set.setCode]?.correction;
    if (!correction || set.printedSetCode || correction.configuredSetName !== set.set || correction.year !== set.year
      || !optionName(correction.set) || !hasSetCodePrefix(set.setCode, correction.set)) return set;
    return { ...set, set: correction.set, nameStatus: 'confirmed-from-page',
      previousSetName: correction.previousSetName, configuredSetName: set.set };
  });
}

const family = /^(?:Sun\s*&\s*Moon|Sword\s*&\s*Shield)\b/i;
function title(name) {
  return name.slice('Pokemon Japanese '.length).replace(/^[A-Z]+\d+[A-Z]*-\s*/i, '').replace(family, '')
    .normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function similarity(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, char] of [...a].entries()) {
    const previous = row;
    row = [i + 1];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + Number(char !== b[j - 1]));
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

function proposeName(set, names) {
  if (names.includes(set.set)) return {};
  const prefixes = names.filter(name => hasSetCodePrefix(set.setCode, name));
  if (prefixes.length === 1) return { byCode: prefixes[0] };
  if (prefixes.length > 1) return { options: [...new Set(prefixes)].sort().slice(0, 3) };
  if (!family.test(set.set.slice('Pokemon Japanese '.length))) return {};
  const expected = title(set.set);
  const scored = [...new Set(names)].filter(name => name !== set.set)
    .map(name => ({ name, score: similarity(expected, title(name)) })).filter(row => row.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return { options: scored.filter(row => row.score === scored[0].score).slice(0, 3).map(row => row.name) };
}

function validateCoverage(coverage) {
  const invalid = () => Error('Invalid GemRate candidate coverage');
  if (!coverage || Object.keys(coverage).length !== 5 || !/^\d{4}-\d{2}-\d{2}$/.test(coverage.date)
    || !['total', 'queued', 'notQueued'].every(key => Number.isSafeInteger(coverage[key]) && coverage[key] >= 0)
    || coverage.total !== coverage.queued + coverage.notQueued || !Array.isArray(coverage.notQueuedSets)) throw invalid();
  const codes = new Set(), cards = new Set();
  for (const row of coverage.notQueuedSets) {
    if (!row || Object.keys(row).length !== 3 || (row.setCode !== null && !validSetCode(row.setCode))
      || codes.has(row.setCode) || row.status !== notQueuedStatus || !Array.isArray(row.cardIds) || !row.cardIds.length) throw invalid();
    codes.add(row.setCode);
    for (const id of row.cardIds) {
      if (typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(id) || cards.has(id)) throw invalid();
      cards.add(id);
    }
  }
  if (cards.size !== coverage.notQueued) throw invalid();
}

const validDay = day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
  && new Date(day).toISOString().slice(0, 10) === day;
const receiptDay = at => new Date(at + 9 * 3600000).toISOString().slice(0, 10);

function validateProgress(root, progress) {
  const codes = new Set(load(root)?.candidates.map(s => s.setCode));
  if (progress?.version !== 1 || Object.keys(progress).some(key => !['version', 'sets', 'candidateCoverage', 'lastReceiptDay'].includes(key)) || !progress.sets
    || typeof progress.sets !== 'object' || Array.isArray(progress.sets)) throw Error('Invalid GemRate expansion progress');
  if (Object.hasOwn(progress, 'candidateCoverage')) validateCoverage(progress.candidateCoverage);
  if (Object.hasOwn(progress, 'lastReceiptDay') && !validDay(progress.lastReceiptDay)) throw Error('Invalid GemRate receipt day');
  for (const [code, row] of Object.entries(progress.sets)) {
    if (!codes.has(code) || !row || typeof row !== 'object') throw Error('Invalid GemRate expansion set status');
    const { correction, suggestion, ...attempt } = row;
    if (correction !== undefined && (!correction || Object.keys(correction).length !== 6
      || correction.status !== 'confirmed-from-page' || !validTime(correction.at) || !Number.isSafeInteger(correction.year)
      || !optionName(correction.configuredSetName) || !optionName(correction.previousSetName) || !optionName(correction.set)
      || correction.previousSetName === correction.set || !hasSetCodePrefix(code, correction.set))) {
      throw Error('Invalid GemRate expansion name correction');
    }
    if (suggestion !== undefined && (!suggestion || Object.keys(suggestion).length !== 3 || row.status !== 'failed'
      || suggestion.status !== 'needs-confirmation' || !validTime(suggestion.at) || !Array.isArray(suggestion.options)
      || suggestion.options.length < 1 || suggestion.options.length > 3 || !suggestion.options.every(optionName))) {
      throw Error('Invalid GemRate expansion name suggestion');
    }
    const keys = Object.keys(attempt).length;
    if (row.status === 'untried' && keys === 1) continue;
    if (row.status === 'matched' && keys === 2 && validTime(row.at)) continue;
    if (row.status === 'failed' && keys === 3 && validTime(row.at) && progressReasons.includes(row.reason)) continue;
    throw Error('Invalid GemRate expansion set status');
  }
}

function laterProgress(old, incoming) {
  if (!old) return incoming;
  if (old.correction?.at !== incoming.correction?.at) {
    return (incoming.correction?.at || '') > (old.correction?.at || '') ? incoming : old;
  }
  if (old.status === 'untried') return incoming;
  if (incoming.status === 'untried') return old;
  if (old.status === 'matched') return incoming.status === 'matched' && incoming.at < old.at ? incoming : old;
  if (incoming.status === 'matched') return incoming;
  const latest = incoming.at > old.at ? incoming : old;
  const suggestion = (incoming.suggestion?.at || '') > (old.suggestion?.at || '') ? incoming.suggestion : old.suggestion;
  return suggestion ? { ...latest, suggestion } : latest;
}

function mergeProgress(root, existing, incoming) {
  validateProgress(root, incoming);
  const candidates = new Map(load(root).candidates.map(set => [set.setCode, set]));
  const current = ([code, row]) => !row.correction || (row.correction.configuredSetName === candidates.get(code)?.set
    && row.correction.year === candidates.get(code)?.year);
  const sets = Object.fromEntries(Object.entries(existing?.sets || {}).filter(current));
  for (const [code, row] of Object.entries(incoming.sets).filter(current)) sets[code] = laterProgress(sets[code], row);
  // Daily report coverage belongs to the local config build. A receipt
  // checkpoint may have been produced against an older daily report.
  const lastReceiptDay = [existing?.lastReceiptDay, incoming.lastReceiptDay].filter(Boolean).sort().at(-1);
  return { version: 1, sets, ...(existing?.candidateCoverage ? { candidateCoverage: existing.candidateCoverage } : {}),
    ...(lastReceiptDay ? { lastReceiptDay } : {}) };
}

function buildProgress(root, store) {
  const plan = load(root);
  if (!plan) return null;
  const existing = readProgress(root);
  const activeSets = new Map(effective(root, plan, existing).map(set => [set.setCode, set]));
  const corrections = new Map([...activeSets].filter(([, set]) => set.configuredSetName)
    .map(([code]) => [code, existing.sets[code].correction]));
  const sets = Object.fromEntries([...activeSets.keys()].map(code => [code, { status: 'untried',
    ...(corrections.has(code) ? { correction: corrections.get(code) } : {}) }]));
  const optionLists = new Map();
  const indexFile = path.join(store, 'browser-receipts.json');
  const receipts = fs.existsSync(indexFile) ? read(indexFile).receipts : {};
  for (const [id, row] of Object.entries(receipts)) {
    const set = activeSets.get(row.setCode);
    if (!set || !['queued', 'complete'].includes(row.status) || !Number.isFinite(Date.parse(row.checkedAt))
      || !/^[a-f0-9-]{36}$/i.test(id)) continue;
    const file = path.join(store, 'browser-receipts', id + '.receipt.json');
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== row.metadataSha256) continue;
    const receipt = JSON.parse(bytes);
    const at = new Date(row.checkedAt).toISOString();
    let result;
    if (row.held && receipt.kind === 'gemrate-source-hold-v1') {
      const current = samePage(receipt.url, set);
      if (!current && (corrections.has(row.setCode) || !set.previousSetName
        || !samePage(receipt.url, { ...set, set: set.previousSetName }))) continue;
      const reason = nameMismatch(receipt) ? 'set-option-mismatch'
        : receipt.stage === 'csv-receipt' ? 'csv-receipt'
          : temporaryProviderError(receipt.reason) ? 'page-not-ready' : 'provider-check';
      if (current && reason === 'set-option-mismatch' && !receipt.temporary && validSetOptions(receipt.setOptions, set)
        && (!optionLists.has(set.setCode) || at > optionLists.get(set.setCode).at)) {
        optionLists.set(set.setCode, { at, names: receipt.setOptions.names });
      }
      result = { status: 'failed', at, reason };
    } else if (!row.held && receipt.kind === 'gemrate-normal-csv-v1' && samePage(receipt.page?.url, set)) {
      result = { status: 'matched', at };
    }
    if (result) sets[row.setCode] = laterProgress(sets[row.setCode], { ...result,
      ...(corrections.has(row.setCode) ? { correction: corrections.get(row.setCode) } : {}) });
  }
  const received = Object.values(receipts).filter(row => ['queued', 'complete'].includes(row.status))
    .map(row => Date.parse(row.checkedAt)).filter(at => at <= Date.now());
  const result = mergeProgress(root, existing, { version: 1, sets,
    ...(received.length ? { lastReceiptDay: receiptDay(Math.max(...received)) } : {}) });
  const registered = ['gemrate-reviewed-sets.json', 'gemrate-collection-sets.json'].flatMap(file => {
    const full = path.join(root, 'work', file);
    return fs.existsSync(full) ? read(full).sets : [];
  });
  for (const [code, { at, names }] of optionLists) {
    const set = activeSets.get(code);
    const row = result.sets[code];
    if (row.status !== 'failed' || row.reason !== 'set-option-mismatch' || row.at !== at
      || (corrections.has(code) && at <= corrections.get(code).at)) continue;
    const proposal = proposeName(set, names);
    const taken = [...registered, ...activeSets.values()].some(other => other.setCode !== code
      && other.year === set.year && other.set === proposal.byCode);
    if (proposal.byCode && !taken && !set.printedSetCode && !registered.some(other => other.setCode === code)) {
      const configuredSetName = set.configuredSetName ?? set.set;
      result.sets[code] = { status: 'untried', correction: {
        status: 'confirmed-from-page', configuredSetName, previousSetName: set.set, set: proposal.byCode, year: set.year, at
      } };
      activeSets.set(code, { ...set, set: proposal.byCode });
    } else {
      const options = proposal.byCode ? [proposal.byCode] : proposal.options;
      if (options?.length && (!row.suggestion || at >= row.suggestion.at)) {
        row.suggestion = { status: 'needs-confirmation', options, at };
      }
    }
  }
  atomicWrite(path.join(root, PROGRESS), result, 0);
  return result;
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
  return effective(root, plan).map(s => {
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
  const set = effective(root).find(s => s.setCode === code);
  if (!set || !/^[a-f0-9-]{36}$/i.test(job) || !reason?.trim()) throw Error('Set, collector job ID and reason required');
  const index = read(path.join(dir, 'browser-receipts.json')).receipts[job];
  const bytes = fs.readFileSync(path.join(dir, 'browser-receipts', job + '.receipt.json'));
  const receipt = JSON.parse(bytes);
  if (!index?.held || index.setCode !== code || index.status !== 'complete' || receipt.temporary
    || !samePage(receipt.url, set) || index.metadataSha256 !== createHash('sha256').update(bytes).digest('hex')) {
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
module.exports = { load, active, effective, monitor, estimate, publicBytes, bytes, markReferenceOnly, PROGRESS,
  buildProgress, validateProgress, mergeProgress, validSetOptions, candidateQueue, writeCandidateCoverage, digestCandidates, candidateSetCode };
