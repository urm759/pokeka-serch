const fs = require('node:fs');
const path = require('node:path');
const {spawnSync, execFileSync} = require('node:child_process');
const {publish} = require('./publish_data_checkpoint');
const {FILE, HISTORY} = require('./magi_psa10_reference');

const STATUS = 'data/magi-collection-status.json';
const STOCK_SUMMARY = 'data/magi-stock-summary.json';
const STOCK_CHECKPOINT = 'work/magi-stock-checkpoint.json';
const FILES = [STATUS, FILE, HISTORY];
const RECOVERY = ['work/publish-recovery.json', 'work/publish-recovery.bundle'];

function git(cwd, ...args) {
  return execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
}

function publishMagiCheckpoint(root, runnerTemp) {
  const diff = spawnSync('git', ['diff', '--quiet', 'HEAD', '--', STATUS], {cwd: root});
  if (diff.status === 0) return;
  if (diff.status !== 1) throw diff.error || Error('Could not check magi collection status');

  const worktree = fs.mkdtempSync(path.join(runnerTemp, 'magi-checkpoint-'));
  git(root, 'worktree', 'add', '--detach', worktree, 'HEAD');
  try {
    for (const file of FILES) {
      fs.copyFileSync(path.join(root, file), path.join(worktree, file));
    }
    // The calculation uses STOCK_SUMMARY only after Daily finalizes its lineage.
    const stock = path.join(root, STOCK_SUMMARY);
    fs.copyFileSync(stock, path.join(worktree, STOCK_CHECKPOINT));
    git(worktree, 'add', '--', ...FILES, STOCK_CHECKPOINT);
    // A concurrent main update defers this checkpoint. A single-parent
    // publication lets Daily adopt it without replacing its other local data.
    const result = publish({cwd: worktree, message: 'Publish magi daily checkpoint',
      retries: 0, deferWriteConflict: true});
    if (!result.published) throw Error('Magi checkpoint publication: ' + result.status);
    fs.copyFileSync(path.join(worktree, STOCK_CHECKPOINT), path.join(root, STOCK_CHECKPOINT));
    git(root, 'reset', '--mixed', result.commit);
  } catch (error) {
    for (const file of RECOVERY) {
      const source = path.join(worktree, file);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(root, file));
    }
    throw error;
  } finally {
    git(root, 'worktree', 'remove', '--force', worktree);
  }
}

if (require.main === module) {
  try {
    publishMagiCheckpoint(path.join(__dirname, '..'), process.env.RUNNER_TEMP);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {publishMagiCheckpoint};
