const path = require('node:path');

function baselinePath(key, kind) {
  const runId = process.env.GITHUB_RUN_ID || 'local';
  const attempt = process.env.GITHUB_RUN_ATTEMPT || '1';
  if (!/^[a-z0-9-]+$/i.test(key) || !/^[a-z0-9-]+$/i.test(runId) || !/^\d+$/.test(attempt)) {
    throw new Error('Invalid cycle baseline identity');
  }
  // Steps and the publication retry share a checkout. A new run or retry starts fresh.
  return path.join('work', 'cycle-baselines', `${runId}-${attempt}`, `${kind}-${key}.json`);
}

module.exports = {baselinePath};
