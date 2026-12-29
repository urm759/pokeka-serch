const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const SCHEMAS = {
  'work/verified-price-cadence-history.json': ['runs', 0, row => row.recordedAt],
  'work/calendar-progress-history.json': ['samples', 0, row => row.at],
  'work/market_stability_history.json': ['cards', 1, row => row[0]],
  'work/buyback-price-observations.json': ['shops', 2, row => row[0], true]
};
const FORMAT = 'partitioned-history-v1';
const PART_LIMIT = 32 * 1024 * 1024;
const directory = file => file.replace(/\.json$/, '-parts');
const isPartitioned = value => value?.historyFormat === FORMAT;
const supports = file => Object.hasOwn(SCHEMAS, file);
const digest = text => createHash('sha256').update(text).digest('hex');
const parse = text => JSON.parse(text.replace(/^\uFEFF/, ''));
const disk = root => file => {
  try { return fs.readFileSync(path.join(root, file), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return undefined; }
};

// Date-only observations already represent JST. Timestamped runs are grouped by JST.
function period(value) {
  if (typeof value !== 'string') return 'undated';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value
    : Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, 10) : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) + '-' + Math.ceil(Number(date.slice(8)) / 7) : 'undated';
}

function transform(value, depth, leaf, keys = []) {
  if (depth === 0) return leaf(value, JSON.stringify(keys));
  return Object.fromEntries(Object.entries(value).map(([key, rows]) =>
    [key, transform(rows, depth - 1, leaf, [...keys, key])]));
}

function partition(file, value) {
  const [field, depth, date, keyed] = SCHEMAS[file];
  const buckets = new Map(), index = { ...value };
  if (Object.hasOwn(value, field)) index[field] = transform(value[field], depth, (collection, group) => {
    const runs = [];
    for (const row of keyed ? Object.entries(collection) : collection) {
      const key = period(date(row));
      if (runs.at(-1)?.[0] === key) runs.at(-1)[1]++;
      else runs.push([key, 1]);
      if (!buckets.has(key)) buckets.set(key, new Map());
      const groups = buckets.get(key);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(row);
    }
    return runs;
  });
  return { index, buckets };
}

function* partFiles(file, parts) {
  for (const [key, names] of Object.entries(parts)) {
    if (!/^(?:\d{4}-\d{2}-[1-5]|undated)$/.test(key)) throw Error('Invalid history period: ' + key);
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) throw Error('Invalid history part: ' + name);
      yield [key, name, directory(file) + '/' + key + '/' + name];
    }
  }
}

function referencedFiles(root, file) {
  const manifest = parse(disk(root)(file));
  return isPartitioned(manifest) ? [...new Set(Array.from(partFiles(file, manifest.parts), ([,,relative]) => relative))] : [];
}

function verifiedPart(name, relative, read) {
  const text = read(relative);
  if (text === undefined || digest(text) !== name.slice(0, -5)) throw Error('Incomplete or damaged history part: ' + relative);
  return parse(text);
}

// One process that reads the same history many times (finalize_update_status.js) may keep the parts it
// has already verified. Only the parts are kept, frozen: every readHistory still returns its own
// collections, and the index and each part's size and time on disk are checked again.
const SHARED = new Set(['work/market_stability_history.json', 'work/buyback-price-observations.json']);
let keptParts = null;
function keepVerifiedParts(keep = true) { keptParts = keep ? new Map() : null; }
function freeze(value) {
  if (value && typeof value === 'object') { for (const key in value) freeze(value[key]); Object.freeze(value); }
  return value;
}
function keptPart(root, name, relative, read) {
  const target = path.resolve(root, relative), stat = fs.statSync(target, {throwIfNoEntry: false});
  const stamp = stat && [stat.size, stat.mtimeMs, stat.ino].join('|'), kept = keptParts.get(target);
  if (stamp && kept?.stamp === stamp) return kept.edits;
  const edits = freeze(verifiedPart(name, relative, read));
  keptParts.set(target, {stamp, edits});
  return edits;
}

function loadParts(file, parts, read, part = verifiedPart) {
  const buckets = new Map(Object.keys(parts).map(key => [key, new Map()]));
  for (const [key, name, relative] of partFiles(file, parts)) {
    const groups = buckets.get(key);
    for (const [group, offset, remove, added] of part(name, relative, read)) {
      const rows = groups.get(group) || [];
      if (offset < 0 || remove < 0 || offset + remove > rows.length) throw Error('Invalid history edit: ' + relative);
      groups.set(group, rows.slice(0, offset).concat(added, rows.slice(offset + remove)));
    }
  }
  return buckets;
}

function assemble(file, index, buckets) {
  const [field, depth, , keyed] = SCHEMAS[file];
  if (!Object.hasOwn(index, field)) return index;
  return { ...index, [field]: transform(index[field], depth, (runs, group) => {
    const rows = [], offsets = new Map();
    for (const [key, count] of runs) {
      const source = buckets.get(key)?.get(group);
      const offset = offsets.get(key) || 0;
      if (!source || offset + count > source.length) throw Error('Incomplete history collection: ' + file);
      for (let i = offset; i < offset + count; i++) rows.push(source[i]);
      offsets.set(key, offset + count);
    }
    return keyed ? Object.fromEntries(rows) : rows;
  }) };
}

function from(file, read, fallback, part) {
  const text = read(file);
  if (text === undefined) return fallback;
  const value = parse(text);
  if (!isPartitioned(value)) return value;
  return assemble(file, value.index, loadParts(file, value.parts, read, part));
}

const readHistory = (root, file, fallback = {}) => from(file, disk(root), fallback,
  keptParts && SHARED.has(file) ? (...args) => keptPart(root, ...args) : undefined);
function gitReader(root, ref) {
  return name => {
    const spec = ref.endsWith(':') ? ref + name : ref + ':' + name;
    try { return execFileSync('git', ['show', spec], {cwd: root, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
      env: {...process.env, GIT_NO_LAZY_FETCH: '1'}, stdio: ['ignore', 'pipe', 'pipe']}); }
    catch (error) { if (error.status !== 128) throw error; return undefined; }
  };
}

const atRef = (root, ref, file, fallback) => from(file, gitReader(root, ref), fallback);

function atomicWrite(target, text) {
  fs.mkdirSync(path.dirname(target), {recursive: true});
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, text);
    fs.renameSync(temporary, target);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function edits(before, after) {
  const changes = [];
  for (const [group, rows] of after) {
    const old = before.get(group) || [];
    const same = (i, j) => JSON.stringify(old[i]) === JSON.stringify(rows[j]);
    let start = 0, end = 0;
    while (start < Math.min(old.length, rows.length) && same(start, start)) start++;
    while (start + end < Math.min(old.length, rows.length) && same(old.length - end - 1, rows.length - end - 1)) end++;
    if (start !== old.length || start !== rows.length) changes.push([group, start, old.length - start - end, rows.slice(start, rows.length - end)]);
  }
  return changes;
}

function append(root, file, key, names, changes) {
  let entries = [], bytes = 2;
  function flush() {
    if (!entries.length) return;
    const text = '[' + entries.join(',') + ']', name = digest(text) + '.json';
    const target = path.join(root, directory(file), key, name);
    if (!fs.existsSync(target)) atomicWrite(target, text);
    names.push(name);
    entries = [];
    bytes = 2;
  }
  function add(change) {
    const text = JSON.stringify(change), size = Buffer.byteLength(text) + 1;
    if (size + 2 > PART_LIMIT) throw Error('Single history entry exceeds 32 MiB: ' + file);
    if (bytes + size > PART_LIMIT) flush();
    entries.push(text);
    bytes += size;
  }
  for (const [group, offset, remove, added] of changes) {
    // A run bucket can contain many large observations. Keep each splice bounded.
    if (added.length > 1 && Buffer.byteLength(JSON.stringify(added)) > PART_LIMIT / 2) {
      add([group, offset, remove, []]);
      added.forEach((row, i) => add([group, offset + i, 0, [row]]));
    } else add([group, offset, remove, added]);
  }
  flush();
}

function writeHistory(root, file, value, options) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  const unlock = require('./acquisition_retry').lock(target + '.lock');
  try { save(root, file, value, options); }
  finally { unlock(); }
}
function revision(root, file, value, previousParts, previous) {
  const { index, buckets } = partition(file, value);
  const parts = Object.create(null);
  for (const [key, groups] of buckets) {
    const prior = previous.get(key) || new Map();
    const names = parts[key] = [...(previousParts[key] || [])];
    append(root, file, key, names, edits(prior, groups));
  }
  return {historyFormat: FORMAT, index, parts};
}

function save(root, file, value, { previousRef = null } = {}) {
  const read = disk(root), current = read(file);
  const oldText = previousRef ? gitReader(root, previousRef)(file) : current;
  let old = oldText === undefined ? undefined : parse(oldText);
  if (previousRef && !isPartitioned(old)) {
    const incoming = gitReader(root, 'MERGE_HEAD')(file);
    const candidate = incoming === undefined ? undefined : parse(incoming);
    if (isPartitioned(candidate)) old = candidate;
  }

  let previous = new Map(), unchanged = false;
  if (isPartitioned(old)) {
    previous = loadParts(file, old.parts, read);
  } else if (old !== undefined) {
    // Write and verify the complete legacy history before applying the new update.
    // Until the final rename, readers can still use the original file.
    const migrated = revision(root, file, old, {}, previous);
    previous = loadParts(file, migrated.parts, read);
    const original = JSON.stringify(old);
    if (JSON.stringify(assemble(file, migrated.index, previous)) !== original) {
      throw Error('History migration round-trip mismatch: ' + file);
    }
    unchanged = old === value || original === JSON.stringify(value);
    old = migrated;
  }

  // The index is the commit point. Parts stay immutable, including those
  // containing observations removed by existing retention rules.
  const text = JSON.stringify(unchanged ? old : revision(root, file, value, old?.parts || {}, previous));
  if (text === current) return;
  if (read(file) !== current) throw Error('History changed during save; retry from the latest revision: ' + file);
  atomicWrite(path.join(root, file), text);
}

module.exports = { SCHEMAS, isPartitioned, supports, directory, referencedFiles, from, readHistory, writeHistory, atRef, keepVerifiedParts };
