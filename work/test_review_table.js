const assert = require('node:assert/strict');
const test = require('node:test');
const { build, compare, markdown } = require('./build_review_table');
const config = require('./review-sets.json');

test('保存日報の候補と金額を再現し、後日の下落と観測不足を区別する', () => {
  const asOf = '2026-12-03';
  const report = build(config, { asOf, ref: 'f3ddb75ae' });
  assert.equal(report.baseline.commit, report.latest.commit);
  assert.deepEqual(report.sets.map(set => set.cards.length), [5, 12, 3]);
  assert.deepEqual(report.sets.map(set => set.cards.filter(card => card.candidateNow).length), [4, 1, 3]);

  const excluded = report.sets.find(set => set.change === 'removed').cards;
  assert(excluded.every(card => card.verdict === 'pending'));
  const card = excluded.find(card => card.id === 'pk-49132');
  const before = card.before;
  assert.equal(before.psa10.value, 53000);
  assert.equal(card.delta.profit, 0);
  assert.equal(compare(before, before, true, true).verdict, 'pending');
  const after = {
    ...before,
    psa10: { value: 50000, at: '2026-12-16T00:00:00Z', clockScope: 'card' },
    raw: { value: 22000 },
    buyback: { value: null },
    profit: 10000
  };
  assert.deepEqual(compare(before, after, true, true), {
    delta: { psa10: -3000, raw: 1000, buyback: null, profit: 10000 - before.profit },
    verdict: 'down'
  });
  assert.match(markdown(report), /53,000 → 53,000 \(0\).*保留/);
});
