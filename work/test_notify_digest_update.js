const assert = require('node:assert/strict');
const { makeNotification, run } = require('./notify_digest_update');

const now = new Date('2026-12-12T12:00:00Z');
const date = { generatedAt: '2026-12-12T11:44:00Z' };
const pikachu = { id: 'pika', name: 'ピカチュウ [PROMO 200]（プロモ）' };
const victini = { id: 'victini', name: 'ビクティニ P 288' };
const gained = [pikachu, ...Array.from({ length: 6 }, (_, i) => ({ id: 'new-' + i, name: 'カード ' + (i + 1) }))];
const blocked = { id: 'blocked', name: '上限超過', cap: 9000, buy: 8400 };
const promoted = { id: 'promoted', name: '上限と同額', cap: 6000, buy: 7000 };
const fallback = { id: 'fallback', name: 'シートなし', cap: 22000, buy: 21000 };
const noCap = { id: 'no-cap', name: '比較不可', cap: 9000, buy: 8400 };
const digest = {
  ...date,
  profiles: [
    { id: 'user-one', gained, lost: [victini] },
    { id: 'user-two', gained: [pikachu], lost: [victini] },
    { id: 'user-three' },
    { id: 'formal-one', gained: [{ id: 'formal', name: '正式条件のみ' }], lost: [{ id: 'formal-lost' }] },
  ],
  aiPicks: { picks: [blocked, fallback, fallback, noCap], waits: [promoted] },
  storeSheet: { rows: [
    { id: 'blocked', cap: 7000, limits: { store: 9500, stress: 11000 } },
    { id: 'promoted', cap: 7000, limits: { store: 8000, stress: 10000 } },
    { id: 'no-cap', cap: null },
  ] },
};

const posted = [];
let number;
let creates = 0;
const issues = {
  findOpen: () => number,
  create: () => { creates++; number = 42; return number; },
  comments: id => { assert.equal(id, number); return posted; },
  comment: (id, body) => {
    assert.equal(id, number);
    posted.push({ user: { login: 'github-actions[bot]' }, body });
  },
};
assert.equal(run({ ...date, profiles: [] }, {}, now), false);
assert.equal(run(digest, issues, now), true);
assert.equal(posted.length, 1);
assert.equal(creates, 1);
const { body } = posted[0];
assert.match(body, /^@urm759 日報 12-12 20:44/);
assert.match(body, /✓ 新しく入った 7枚：ピカチュウ 200、カード 1、カード 2、カード 3、カード 4、ほか 2枚/);
assert.match(body, /✗ 外れた 1枚：ビクティニ P 288/);
assert.match(body, /AI おすすめ 上限以下 2枚：シートなし（¥21,000／条件の上限 ¥22,000）、上限と同額（¥7,000／条件の上限 ¥8,000・ギリギリ ¥10,000）/);
const incompleteSheet = { ...digest, storeSheet: { rows: [{ id: 'fallback', cap: 22000 }] } };
assert.match(makeNotification(incompleteSheet, [], now), /シートなし（¥21,000／条件の上限 —・ギリギリ —）/);
assert.match(body, /https:\/\/urm759\.github\.io\/pokeka-serch\/digest\.html/);
assert.match(body, /<!-- digest-notify: /);
assert.doesNotMatch(body, /上限超過|比較不可|正式条件のみ/);
const state = JSON.parse(body.match(/<!-- digest-notify: (.+) -->/)[1]);
assert.deepEqual(state, {
  at: now.toISOString(), gained: ['new-0', 'new-1', 'new-2', 'new-3', 'new-4', 'new-5', 'pika'],
  lost: ['victini'], ai: ['fallback', 'promoted'],
});
assert.equal(run(digest, issues, now), false);
const reordered = {
  ...digest,
  generatedAt: '2026-12-12T12:44:00Z',
  profiles: [{ ...digest.profiles[0], gained: gained.slice().reverse() }, ...digest.profiles.slice(1)],
  aiPicks: { ...digest.aiPicks, picks: [{ ...fallback, buy: 20000 }, blocked] },
};
assert.equal(run(reordered, issues, now), false);
assert.equal(run({ ...date, profiles: [] }, issues, now), false);
assert.equal(posted.length, 1);

const changed = { ...digest, profiles: [{ id: 'user-one', lost: [victini] }] };
const userComment = { user: { login: 'reader' }, body: makeNotification(changed, [], now) };
assert.ok(makeNotification(changed, [...posted, userComment], now));
assert.equal(run(changed, issues, now), true);
assert.equal(run(digest, issues, now), true);
assert.equal(posted.length, 3);
assert.equal(creates, 1);
console.log('Digest notification tests passed (offline).');
