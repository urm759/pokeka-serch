// Run several isolated Node workers at the same time and wait for all of them.
// The callers are synchronous, so a helper process does the waiting. Each worker keeps its own
// memory limit, time limit and output check; results come back in the order they were given.
const cp = require('node:child_process'), os = require('node:os');
const CONCURRENCY = 2; // each worker may hold about 2 GB

function runAll(jobs, {concurrency = Math.max(1, Math.min(CONCURRENCY, os.cpus().length)), cwd = process.cwd()} = {}) {
  if (!jobs.length) return [];
  const turns = Math.ceil(jobs.length / concurrency);
  const child = cp.spawnSync(process.execPath, [__filename, '--run-jobs'], {cwd, encoding: 'utf8',
    input: JSON.stringify({jobs, concurrency}), maxBuffer: 256 * 1024 * 1024,
    timeout: turns * Math.max(...jobs.map(job => job.timeout)) + 30000});
  if (child.error || child.status !== 0) throw Error('Parallel workers failed; previous outputs retained: '
    + String(child.error?.message || child.stderr || child.status).slice(-1200));
  const results = JSON.parse(child.stdout);
  if (results.length !== jobs.length) throw Error('Parallel workers returned an incomplete set');
  return results;
}

function runOne(job) {
  return new Promise(resolve => {
    const child = cp.spawn(process.execPath, job.args, {cwd: job.cwd, stdio: ['pipe', 'pipe', 'pipe']});
    const out = [], err = [];
    let size = 0, failure = null;
    const stop = message => { failure ||= message; child.kill('SIGKILL'); };
    const timer = setTimeout(() => stop(`worker exceeded ${job.timeout} ms`), job.timeout);
    child.stdout.on('data', part => { size += part.length; if (size > job.maxBuffer) stop('worker output too large'); else out.push(part); });
    child.stderr.on('data', part => err.push(part));
    child.stdin.on('error', () => {}); // a worker that died early is reported by its exit status
    child.on('error', error => { failure ||= error.message; });
    child.on('close', status => {
      clearTimeout(timer);
      const stderr = Buffer.concat(err).toString('utf8').slice(-4000);
      resolve({status, stdout: Buffer.concat(out).toString('utf8'), stderr, ...(failure ? {error: {message: failure}} : {})});
    });
    child.stdin.end(job.input);
  });
}

async function main() {
  const {jobs, concurrency} = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  const results = Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(concurrency, jobs.length)}, async () => {
    while (next < jobs.length) { const index = next++; results[index] = await runOne(jobs[index]); }
  }));
  process.stdout.write(JSON.stringify(results));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = {runAll, CONCURRENCY};