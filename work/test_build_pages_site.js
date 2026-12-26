const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build, collectFiles, releaseFile } = require('./build_pages_site');

const source = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'build-pages-'));
const manifest = require('../data/ui/manifest.json');
const catalog = require('../data/card-catalog/manifest.json');
const pokedata = require('../data/pokedata/manifest.json');
const receipt = require('../data/buyback-observation-summary.json');
const sha = 'a'.repeat(40);
const walk = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.relative(dir, path.join(entry.parentPath, entry.name))
    .split(path.sep).join('/')).sort();

try {
  const files = collectFiles(source);
  const sourceFiles = new Set([...files, 'data/buyback-observation-summary.json']);
  const irrelevant = ['work/price-source-x-146990.html', 'work/test_ui_data.js',
    'data/scheduled-cycle-receipts.json', 'data/overseas-access-policy.json'];
  for (const file of [...sourceFiles, ...irrelevant]) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (sourceFiles.has(file)) fs.copyFileSync(path.join(source, file), dest, fs.constants.COPYFILE_FICLONE);
    else fs.writeFileSync(dest, 'not a browser input');
  }
  const result = build(root, sha);
  assert.deepEqual(walk(result.output), [...result.files].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(result.output, releaseFile))), {commit: sha, files});
  const expectedFiles = [
    'index.html', 'digest.html', 'psa-market-trial.html', 'digest-sw.js', 'personal-sync.js', 'app.js', 'styles.css',
    'assets/site-mark.svg', 'assets/digest-icon-32.png', 'assets/digest-touch-icon.png',
    'market.html', 'store.html', 'market-source-freshness.mjs', 'data/market-source-freshness.json',
    'data/daily-digest.json', 'data/ui/manifest.json', 'data/pokemon-cards.json',
    'data/holdings-economics.json', 'data/holdings-card-index.json',
    'data/candidate-entry.json', 'data/drop-guard-thresholds.json', 'work/digest-user-profiles.json',
    'data/gemrate-collector-config.json', 'data/gemrate-expansion-progress.json', 'data/yuyutei-stock-summary.json',
    'data/progress-watch.json',
    ...Object.values(manifest.aliases), ...[...catalog.files, ...pokedata.sets].map(entry => entry.file),
    ...Object.values(receipt.support?.detailFiles || {}),
    ...Object.keys(manifest.hashes).filter(file => /^data\/(?:fixed-price-reference|overseas-glance|price-dynamics|psa-history|psa-pop-glance|psa-pop-recovered|psa10-periods|raw-condition-reference)\//.test(file)),
    ...Array.from({ length: 16 }, (_, i) => 'assets/overseas-search/' + i + '.json')
  ];
  for (const file of new Set(expectedFiles)) {
    assert(files.includes(file), file);
    assert(fs.readFileSync(path.join(root, file)).equals(fs.readFileSync(path.join(result.output, file))), file);
  }
  assert.deepEqual(files.filter(file => file.startsWith('work/')), ['work/digest-user-profiles.json']);
  for (const file of irrelevant) assert(!fs.existsSync(path.join(result.output, file)), file);

  const privacyInput = 'data/ui/update-status.json';
  const privacyPath = path.join(root, privacyInput);
  const clean = fs.readFileSync(privacyPath);
  for (const value of ['C:\\Users\\example\\site', '/Users/example/site', '/home/example/site',
    'polar@example.test', 'urm759%40example.test']) {
    fs.writeFileSync(privacyPath, JSON.stringify({ value }));
    assert.throws(() => build(root, sha), error => error.message.includes('Private content in Pages file ' + privacyInput)
      && !error.message.includes(value));
    assert(fs.readFileSync(path.join(result.output, privacyInput)).equals(clean));
  }
  fs.writeFileSync(privacyPath, clean);

  for (const file of ['digest-sw.js', 'data/daily-digest.json', 'data/market-source-freshness.json', 'data/ui/update-status.json',
    'assets/overseas-search/12.json', 'data/psa10-periods/12.json', catalog.files[0].file]) {
    const input = path.join(root, file);
    fs.renameSync(input, input + '.missing');
    assert.throws(() => build(root, sha), error => error.message.includes('Missing required Pages file ' + file));
    assert(fs.existsSync(path.join(result.output, file)), 'failed builds retain previous complete output');
    fs.renameSync(input + '.missing', input);
  }
  // 12-17 利用者承認: 店のページの原票 HTML は公開リポジトリに入れない（ハッシュと判定だけ data に残す）。
  const { execFileSync } = require('node:child_process');
  const ignored = execFileSync('git', ['check-ignore', 'work/price-source-x-146990.html'], { cwd: source, encoding: 'utf8' }).trim();
  assert.equal(ignored, 'work/price-source-x-146990.html');
  assert.equal(execFileSync('git', ['ls-files', 'work/price-source-*.html'], { cwd: source, encoding: 'utf8' }).trim(), '');
  console.log('PASS Pages entry points, aliases, detail shards, exact bytes, excluded files and missing-file failure');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
