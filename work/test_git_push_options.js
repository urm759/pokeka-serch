// main へ送る処理すべてに path-walk の設定が付いているか、付けても同じ中身が届くかを確かめる。
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PUSH_CONFIG, withPushConfig, sentSize, withoutProgress } = require('./git_push_options');
assert.deepEqual(withPushConfig(['push', 'origin', 'HEAD:main']), [...PUSH_CONFIG, 'push', 'origin', 'HEAD:main']);
assert.deepEqual(withPushConfig(['fetch', 'origin']), ['fetch', 'origin'], 'only push is changed');
// 送った量の読み取り。拒否の行は残し、進み具合の行だけを消す（拒否の判定は残った文を読む）。
const shown = 'Counting objects: 100% (333/333), done.\nWriting objects:  50% (158/316)\rWriting objects: 100% (316/316), 3.63 MiB | 742.00 KiB/s, done.\nTotal 316 (delta 300), reused 0 (delta 0), pack-reused 0 (from 0)\nremote: Resolving deltas: 100% (300/300), done.\nTo https://example.invalid/x.git\n ! [rejected]        HEAD -> main (fetch first)\n';
assert.deepEqual(sentSize(shown), { size: '3.63 MiB', objects: 316, deltas: 300 });
assert.equal(withoutProgress(shown), 'To https://example.invalid/x.git\n ! [rejected]        HEAD -> main (fetch first)\n');
assert.equal(sentSize('Everything up-to-date\n'), null); assert.equal(sentSize(undefined), null); assert.equal(withoutProgress(undefined), '');
assert.match(fs.readFileSync(path.join(__dirname, 'publish_data_checkpoint.js'), 'utf8'), /sent:sentSize\(run\.stderr\)/, 'the sent size reaches the job log');

const root = path.resolve(__dirname, '..');
// 小さい枝だけを送る処理。データの一括の保存ではない。
const SMALL = new Set(['gemrate_promotion_pr.js']);
const pushes = source => source.split(/\r?\n/).filter(line => /\[\s*['"]push['"]\s*,/.test(line) && !/\.includes\(/.test(line));
let checked = 0;
for (const name of fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && !f.startsWith('test_') && !SMALL.has(f) && f !== 'git_push_options.js')) {
  const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
  for (const line of pushes(source)) {
    checked++;
    assert(line.includes('withPushConfig(') || /spawnSync\("git", withPushConfig\(args\)/.test(source), name + ' の push に設定がない: ' + line.trim());
  }
}
assert(checked >= 4, 'push の行を見つけられていない: ' + checked);
for (const name of fs.readdirSync(path.join(root, '.github/workflows')).filter(f => f.endsWith('.yml'))) {
  for (const line of fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8').split(/\r?\n/)) {
    if (/^\s*(?:run:\s*)?git\b.*\bpush\b/.test(line)) assert(line.includes(PUSH_CONFIG.join(' ')), name + ' の push に設定がない: ' + line.trim());
  }
}

// 本番と同じ「最新1版だけの取り出し」から送り、届いた中身が一致し、送った後の置き場が壊れていないこと。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-options-'));
try {
  const git = (cwd, ...args) => {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(run.status, 0, args.join(' ') + '\n' + run.stderr);
    return run.stdout.trim();
  };
  const server = path.join(dir, 'server.git'), first = path.join(dir, 'first'), shallow = path.join(dir, 'shallow');
  git(dir, 'init', '-q', '--bare', '--initial-branch=main', server);
  git(dir, 'init', '-q', '--initial-branch=main', first);
  const identity = repo => { git(repo, 'config', 'user.name', 'test'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'core.autocrlf', 'false'); };
  identity(first);
  const write = (repo, seed) => { for (const group of ['a', 'b']) for (let i = 0; i < 6; i++) {
    const file = path.join(repo, 'data', group, i + '.json'); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(Array.from({ length: 200 }, (_, n) => ({ id: group + i + '-' + n, value: n === 3 ? seed : n }))));
  } };
  write(first, 'before'); git(first, 'add', '.'); git(first, 'commit', '-q', '-m', 'before'); git(first, 'push', '-q', server, 'main');
  git(dir, 'clone', '-q', '--depth', '1', '-c', 'core.autocrlf=false', 'file:///' + server.replace(/\\/g, '/').replace(/^\//, ''), shallow);
  identity(shallow); assert.equal(git(shallow, 'rev-parse', '--is-shallow-repository'), 'true');
  write(shallow, 'after'); git(shallow, 'add', '.'); git(shallow, 'commit', '-q', '-m', 'after');
  const pushed = spawnSync('git', withPushConfig(['push', '--progress', 'origin', 'HEAD:main']), { cwd: shallow, encoding: 'utf8' });
  assert.equal(pushed.status, 0, pushed.stderr);
  const sent = sentSize(pushed.stderr); assert(sent && sent.objects > 12 && sent.deltas >= 12, 'the sent size is readable from this git: ' + pushed.stderr);
  assert.equal(git(server, 'rev-parse', 'main^{tree}'), git(shallow, 'rev-parse', 'HEAD^{tree}'), 'the pushed content is identical');
  assert.match(git(server, 'show', 'main:data/b/5.json'), /"after"/);
  git(server, 'fsck', '--full');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('PASS push options: every data push compares with the same path, content unchanged from a shallow checkout');
