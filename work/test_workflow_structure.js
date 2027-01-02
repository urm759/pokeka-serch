const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{jobProperty,testCommands}=require('./workflow_structure');
const actual=fs.readFileSync(path.join(__dirname,'../.github/workflows/watch-data-health.yml'),'utf8'),expression=jobProperty(actual,'catchup','if');assert(expression?.includes('github.event_name'));
const fields={outputs:"    outputs:\n      published_receipt_run_id: ${{ steps.publication.outputs.id }}\n",env:"    env:\n      EXAMPLE: value\n",if:'    if: >-\n      github.event_name != \'workflow_run\' ||\n      github.event.workflow_run.head_branch == \'main\'\n',concurrency:'    concurrency:\n      group: shared\n',steps:'    steps:\n      - run: node work/test_fixture.js\n        if: false\n'};
for(const order of [['outputs','if','concurrency','steps'],['env','concurrency','outputs','if','steps'],['steps','if','outputs','env'],['if','outputs','concurrency','steps']]){
 const text='jobs:\n  catchup:\n'+order.map(k=>fields[k]).join('')+'  neighbor:\n    if: false\n    steps:\n      - run: node work/test_other.js\n';
 for(const value of [text,text.replace(/\n/g,'\r\n')])assert.equal(jobProperty(value,'catchup','if'),"github.event_name != 'workflow_run' || github.event.workflow_run.head_branch == 'main'");
}
assert.equal(jobProperty('jobs:\n  catchup:\n    outputs:\n      if: false\n    steps:\n      - if: false\n        run: echo ok\n  neighbor:\n    if: true\n','catchup','if'),null,'nested and neighboring if do not replace a missing job gate');
assert.throws(()=>jobProperty('jobs:\n  catchup:\n    if: true\n    if: false\n','catchup','if'),/Duplicate/);
assert.throws(()=>jobProperty('jobs:\n  other:\n    if: true\n','catchup','if'),/job missing/);
assert.deepEqual(testCommands('jobs:\n  a:\n    steps:\n      - run: |\n          # node work/test_comment.js\n          echo "node work/test_echo.js"\n          node --check work/test_syntax_only.js\n          node work/test_actual.js\n      - run: node work/test_inline.js\n'),['work/test_actual.js','work/test_inline.js']);
console.log('PASS job ownership, outputs/env/concurrency reordering, folded conditions, nested/neighbor isolation, CRLF, duplicate/missing gate and executable test inventory');

const workflow = name => fs.readFileSync(path.join(__dirname, '../.github/workflows', name), 'utf8');
const notify = workflow('notify-monitor-alerts.yml');
assert.match(notify, /workflows: \[Data Update Health Watchdog, Check published Pages release\]/);
assert.equal(jobProperty(notify, 'notify', 'if'), [
  'github.event.workflow_run.head_repository.full_name == github.repository &&',
  "(github.event.workflow_run.name != 'Check published Pages release' ||",
  "github.event.workflow_run.conclusion != 'skipped')",
].join(' '), 'skip only the skipped Pages result from the same repository');
assert.match(notify, /^    concurrency:\r?\n      group: monitor-alert-issue\r?\n      cancel-in-progress: false$/m);
assert.doesNotMatch(notify, /^concurrency:/m, 'skipped notifications must stay out of the shared queue');
assert.match(notify, /node work\/sync_health_issue\.js --with-pages/);

const schedules = {
  'resolve-unmatched-cards.yml': ['18 1 * * *'],
  'gemrate-reference-publication.yml': ['23 5 * * *'],
  'daily-fast-update.yml': ['30 19 * * *', '0 8 * * *'],
  'priority-price-refresh.yml': ['20 */2 * * *'],
  'watch-data-health.yml': ['47 * * * *'],
  'pokecanow-record.yml': ['5 2 * * *'],
  'safe-checkpoint-backfill.yml': ['0 17 * * *'],
};
for (const [name, expected] of Object.entries(schedules)) {
  const crons = [...workflow(name).matchAll(/^\s*- cron: "([^"]+)"\s*$/gm)].map(match => match[1]);
  assert.deepEqual(crons, expected, name);
}
console.log('PASS notification job gate, queue placement and scheduled workflow times');

// 取り込みが何も返さずに固まると、仕事の制限時間まで待ち、読み終えたデータごと失う（2027-01-01 のポケカナウ）。
const pulls = fs.readdirSync(path.join(__dirname, '../.github/workflows')).filter(name => name.endsWith('.yml'))
  .flatMap(name => workflow(name).split(/\r?\n/).filter(line => /\bgit\b.*\bpull\b/.test(line) && !/^\s*#/.test(line)).map(line => [name, line.trim()]));
assert(pulls.some(([name]) => name === 'pokecanow-record.yml'));
for (const [name, line] of pulls) assert.match(line, /\btimeout -k \d+ \d+ git pull\b/, name + ': ' + line);
assert.match(workflow('pokecanow-record.yml'), /for attempt in 1 2 3; do/);
console.log('PASS every workflow pull has a time limit, and the pokecanow pull is tried again');
