const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const MIB = 1024 * 1024;
const WARN = 80 * MIB;
const LIMIT = 95 * MIB;

function git(root, args, options) {
  return execFileSync('git', args, {cwd:root, encoding:'utf8', maxBuffer:32 * MIB, ...options});
}

function indexRows(root, {staged = false, env, base} = {}) {
  const options = {env};
  const selected = staged ? new Set(git(root,
    ['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '--no-renames', '-z', ...(base ? [base] : [])],
    options).split('\0')) : null;
  return git(root, ['ls-files', '--stage', '-z'], options).split('\0').flatMap(entry => {
    const match = /^(\d+) ([a-f0-9]+) 0\t([^]*)$/.exec(entry);
    return match && (!selected || selected.has(match[3])) ? [{mode:match[1], oid:match[2], file:match[3]}] : [];
  });
}

function checkStaged(root, options) {
  const rows = indexRows(root, {...options, staged:true}).filter(row => row.mode !== '160000');
  if (!rows.length) return;
  const oids = [...new Set(rows.map(row => row.oid))];
  const sizes = git(root, ['cat-file', '--batch-check=%(objecttype) %(objectsize)'], {
    input:oids.join('\n') + '\n', env:options?.env
  }).trimEnd().split('\n');
  const byId = new Map(oids.map((oid, i) => [oid, sizes[i]]));
  const oversized = rows.flatMap(({file, oid}) => {
    const [type, size] = (byId.get(oid) || '').split(' ');
    if (type !== 'blob' || !Number.isSafeInteger(Number(size))) throw Error('Could not measure staged file: ' + file);
    return Number(size) > LIMIT ? [file + ' (' + size + ' bytes)'] : [];
  });
  if (oversized.length) throw Error('Commit stopped: staged files exceed 95 MiB (99,614,720 bytes). Split these files before publishing:\n' + oversized.join('\n'));
}

function notice(root) {
  if (!fs.existsSync(path.join(root,'.git'))) return null;
  const large = indexRows(root).flatMap(({file}) => {
    const stat = fs.lstatSync(path.join(root,file),{throwIfNoEntry:false});
    return stat?.isFile() && stat.size > WARN ? [{file,bytes:stat.size}] : [];
  }).sort((a,b) => b.bytes-a.bytes || a.file.localeCompare(b.file));
  if (!large.length) return null;
  const first = large[0];
  return '\u8ffd\u8de1\u30d5\u30a1\u30a4\u30eb\u304c 80 MiB \u3092\u8d85\u3048\u307e\u3057\u305f\u3002 ' + first.file +
    ' (' + (first.bytes / MIB).toFixed(2) + ' MiB' + (large.length > 1 ? ', +' + (large.length - 1) : '') + ')';
}

function warnTracked(root) {
  try {
    const warning = notice(root);
    if (warning) console.warn('::warning title=Tracked file size::' + warning);
  } catch (error) {
    console.warn('::warning title=Tracked file size::' + error.message);
  }
}

if (require.main === module) {
  if (process.argv.includes('--staged')) {
    try { checkStaged(process.cwd()); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  } else warnTracked(process.cwd());
}
module.exports = {checkStaged, notice, warnTracked};
