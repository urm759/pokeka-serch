const fs = require('node:fs');
const path = require('node:path');
const { privateContent } = require('./publication_privacy');

const root = path.resolve(__dirname, '..');
const entries = ['index.html', 'digest.html', 'psa-market-trial.html'];
const manifestFile = 'data/ui/manifest.json';
const releaseFile = 'pages-release.json';
// Written into _site by build_quick_lookup.js after this build, so it has no copy in the repository.
const generatedFile = 'data/quick-lookup.json';
const siteUrl = new URL('https://urm759.github.io/pokeka-serch/');

function collectFiles(sourceRoot) {
  const files = new Set();
  const read = file => fs.readFileSync(path.join(sourceRoot, file), 'utf8');
  const json = file => JSON.parse(read(file));
  const manifest = json(manifestFile);
  if (manifest.version !== 1 || !manifest.revision || !manifest.hashes || !manifest.aliases) {
    throw Error('Invalid UI manifest');
  }

  function add(file, referrer) {
    // Public pages may link to specific work or docs files. Never copy a directory,
    // a dotfile, a symlink (including parent directories), or a path outside the root.
    if (!/^(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*\.[a-z0-9]+$/i.test(file)) {
      throw Error('Invalid public path ' + file + ' from ' + referrer);
    }
    if (files.has(file)) return;
    const components = file.split('/');
    let current = sourceRoot;
    for (const [index, part] of components.entries()) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!(index === components.length - 1 ? stat?.isFile() : stat?.isDirectory())) {
        throw Error('Missing required Pages file ' + file + ' from ' + referrer);
      }
    }
    files.add(file);
  }

  function addUrl(value, from) {
    if (!value || /^[#?]/.test(value)) return;
    const url = new URL(value, new URL(from, siteUrl));
    if (url.origin !== siteUrl.origin || !url.pathname.startsWith(siteUrl.pathname)) return;
    const local = decodeURIComponent(url.pathname.slice(siteUrl.pathname.length)) || 'index.html';
    if (path.posix.extname(local) && local !== generatedFile) add(local, from);
  }

  function addData(file, from, detail = false) {
    const target = detail ? file : manifest.aliases[file] || file;
    if (['data/magi-stock-summary.json', 'data/domestic-trade-source-audit.json',
      'data/drop-guard-recovery-recent.json'].includes(file) && !Object.hasOwn(manifest.hashes, target)) return;
    add(target, from);
  }

  entries.forEach(file => add(file, 'public entry points'));
  // These URLs are already used by installed clients. Keep the extension's
  // settings and the PC bridge's exact (including receipt SHA) price rows.
  add('data/gemrate-collector-config.json', 'work/gemrate-collector-extension/service-worker.js');
  const gemrateProgress = 'data/gemrate-expansion-progress.json';
  if (Object.hasOwn(manifest.hashes, gemrateProgress)) add(gemrateProgress, manifestFile);
  add('data/yuyutei-stock-summary.json', 'work/run_pc_freshness_bridge.js');
  add(manifestFile, 'app.js');
  const progress = 'data/progress-watch.json';
  if (Object.hasOwn(manifest.hashes, progress)) add(progress, manifestFile);
  for (const [original, alias] of Object.entries(manifest.aliases)) {
    if (!alias.startsWith('data/ui/') || !manifest.hashes[alias]) {
      throw Error('Invalid UI alias ' + original + ' -> ' + alias);
    }
    add(alias, manifestFile);
  }

  // Walk the local dependencies of the public entry points, including references
  // in inline scripts and HTML templates. Bare JS paths are accepted only at
  // URL-loading call sites (e.g. the service worker's registration scope).
  for (const file of files) {
    if (!/\.(html|m?js|css|webmanifest)$/i.test(file)) continue;
    const source = read(file);
    for (const [, value] of source.matchAll(/(?:\b(?:src|href|poster)\s*=|\burl\(\s*)["']([a-z0-9_./-][a-z0-9_./:%?&=#-]*)["']/gi)) {
      addUrl(value, file);
    }
    for (const [, value] of source.matchAll(/\burl\(\s*([a-z0-9_./-][a-z0-9_./:%?&=#-]*)\s*\)/g)) {
      addUrl(value, file);
    }
    for (const [, call, value, options] of source.matchAll(/\b(fetchJsonMaybe|fetch|json|register|import|new URL)\s*\(\s*["'\x60]((?:\.{1,2}\/)?[\w./-]+\.[a-z0-9]+)(?:[?#][^"'\x60]*)?["'\x60]\s*(?:,\s*(\{[^}]*\}))?/gi)) {
      if (call === 'fetchJsonMaybe') addData(value.replace(/^\.\//, ''), file, /\bdetail\s*:\s*true\b/.test(options || ''));
      else addUrl(value, file);
    }
    // Other local literals used as links, e.g. auditLink.href and generated HTML.
    for (const [, value] of source.matchAll(/\bhref\s*=\s*[^;\r\n]*?["'](\.\/[\w./-]+\.[a-z0-9]+)["']/gi)) {
      addUrl(value, file);
    }
    if (file.endsWith('.webmanifest')) {
      const webmanifest = json(file);
      addUrl(webmanifest.start_url, file);
      for (const icon of [...(webmanifest.icons || []), ...(webmanifest.screenshots || [])]) addUrl(icon.src, file);
      for (const shortcut of webmanifest.shortcuts || []) {
        addUrl(shortcut.url, file);
        for (const icon of shortcut.icons || []) addUrl(icon.src, file);
      }
    }
  }

  const app = read('app.js');
  // Paths formed from name lists in loadDropGuardData, loadDeferredAudits and boot.
  const lists = [
    /const files = (\[\["dropGuardThresholds"[\s\S]*?)return Promise\.all\(files/,
    /const fields = (\{ updateHistory:[\s\S]*?\});/,
    /const initialFiles = (\[[\s\S]*?\]);/
  ];
  for (const list of lists) {
    const block = app.match(list)?.[1];
    if (!block) throw Error('Missing dynamic data declaration in app.js: ' + list);
    for (const [, name] of block.matchAll(/["']([\w/]+(?:-[\w/]+)+)["']/g)) {
      const file = 'data/' + name + '.json';
      addData(file, 'app.js dynamic file list');
    }
  }
  for (const [, name] of app.matchAll(/\bread\('([\w-]+\.json)'\)/g)) add('data/' + name, 'app.js candidate/digest read');

  function addManifestEntries(file, entriesKey, prefix) {
    const rows = json(manifest.aliases[file] || file)[entriesKey];
    if (!Array.isArray(rows)) throw Error('Invalid ' + entriesKey + ' in ' + file);
    for (const row of rows) {
      if (typeof row.file !== 'string' || !row.file.startsWith(prefix)) throw Error('Invalid shard in ' + file);
      addData(row.file, file);
    }
  }
  addManifestEntries('data/card-catalog/manifest.json', 'files', 'data/card-catalog/chunks/');
  addManifestEntries('data/pokedata/manifest.json', 'sets', 'data/pokedata/');
  const buybackFile = 'data/buyback-observation-summary.json';
  const buyback = json(buybackFile);
  for (const file of new Set(Object.values(buyback.support?.detailFiles || {}))) addData(file, buybackFile, true);

  // These filename families are built by the same buckets used by app.js.
  // Enumerate complete fixed-size families so deleting a shard from both Git
  // and the next UI manifest cannot silently remove a browser dependency.
  const shards = [
    ['assets/overseas-search', 16, n => n],
    ['data/overseas-glance', 16, n => n],
    ['data/raw-condition-reference', 16, n => n],
    ['data/price-dynamics', 16, n => n],
    ['data/psa10-periods', 16, n => n],
    ['data/psa-history', 32, n => String(n).padStart(2, '0')],
    ['data/psa-pop-glance', 32, n => String(n).padStart(2, '0')]
  ];
  for (const [dir, count, shard] of shards) {
    for (let i = 0; i < count; i++) add(dir + '/' + shard(i) + '.json', 'app.js shard loader');
  }
  // Recovered history is optional per shard. The fixed-reference generator
  // writes only its populated buckets and records their total in its index.
  const fixed = Object.keys(manifest.hashes).filter(file => /^data\/fixed-price-reference\/[0-9a-f]{2}\.json$/.test(file));
  if (fixed.length !== json('data/fixed-price-reference-index.json').chunkCount) {
    throw Error('Fixed price reference shard count differs from its index');
  }
  for (const file of fixed) addData(file, manifestFile);
  for (const file of Object.keys(manifest.hashes).filter(file => /^data\/psa-pop-recovered\/\d{2}\.json$/.test(file))) {
    add(file, manifestFile);
  }
  return [...files].sort();
}

function build(sourceRoot = root, commit = process.env.GITHUB_SHA) {
  if (commit && !/^[0-9a-f]{40}$/.test(commit)) throw Error('Invalid Pages commit SHA');
  const files = collectFiles(sourceRoot);
  const output = path.join(sourceRoot, '_site');
  const staging = fs.mkdtempSync(path.join(sourceRoot, '_site-'));
  try {
    for (const file of files) {
      const bytes = fs.readFileSync(path.join(sourceRoot, file));
      const finding = privateContent(bytes.toString('utf8'));
      if (finding) throw Error('Private content in Pages file ' + file + ': ' + finding);
      const target = path.join(staging, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
    }
    // The observer binds the live artifact to the successful deployment SHA.
    if (commit) fs.writeFileSync(path.join(staging, releaseFile), JSON.stringify({ commit, files }));
    fs.rmSync(output, { recursive: true, force: true });
    fs.renameSync(staging, output);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return { output, files: commit ? [...files, releaseFile] : files };
}

if (require.main === module) {
  try {
    const { output, files } = build();
    console.log('Built ' + files.length + ' Pages files in ' + output);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { build, collectFiles, releaseFile };
