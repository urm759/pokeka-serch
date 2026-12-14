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
  at: now.toISOString(), day: '2026-12-12', gained: ['new-0', 'new-1', 'new-2', 'new-3', 'new-4', 'new-5', 'pika'],
  lost: ['victini'], ai: ['fallback', 'promoted'],
});
assert.doesNotMatch(body, /今日の合計|いま \d/);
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

// Cards dropping out later the same day are not news: nothing new was added.
const changed = { ...digest, profiles: [{ id: 'user-one', lost: [victini] }] };
const userComment = { user: { login: 'reader' }, body: makeNotification(changed, [], now) };
assert.equal(makeNotification(changed, [...posted, userComment], now), null);
assert.equal(run(changed, issues, now), false);
assert.equal(posted.length, 1);

// Same JST day: only cards not in the previous notification are listed, with the day's total.
const mew = { id: 'mew', name: 'ミュウ SAR 205/165' };
const zeraora = { id: 'zeraora', name: 'ゼラオラ RR 040/100' };
const later = {
  ...digest,
  profiles: [{ id: 'user-one', gained: [...gained, mew], lost: [victini, zeraora] }],
};
assert.equal(run(later, issues, now), true);
assert.equal(posted.length, 2);
const laterBody = posted[1].body;
assert.match(laterBody, /✓ 新しく入った 1枚：ミュウ SAR 205\/165（今日の合計 8枚）/);
assert.match(laterBody, /✗ 外れた 1枚：ゼラオラ RR 040\/100（今日の合計 2枚）/);
assert.doesNotMatch(laterBody, /ピカチュウ|ビクティニ|AI おすすめ/);
assert.deepEqual(JSON.parse(laterBody.match(/<!-- digest-notify: (.+) -->/)[1]).gained,
  ['mew', 'new-0', 'new-1', 'new-2', 'new-3', 'new-4', 'new-5', 'pika']);
assert.equal(run(later, issues, now), false);

// A new AI card is listed alone, with how many are below the cap now.
const cheap = { id: 'cheap', name: 'リザードン AR 185/165', cap: 30000, buy: 25000 };
const moreAi = { ...later, aiPicks: { ...digest.aiPicks, picks: [...digest.aiPicks.picks, cheap] } };
assert.equal(run(moreAi, issues, now), true);
assert.match(posted[2].body, /AI おすすめ 上限以下 1枚：リザードン AR 185\/165（¥25,000／条件の上限 ¥30,000）（いま 3枚）/);
assert.doesNotMatch(posted[2].body, /新しく入った|外れた/);

// Next JST day: gained/lost restart from yesterday, so the whole list is news again.
// The unchanged AI list is not repeated.
const nextDay = { ...moreAi, generatedAt: '2026-12-13T01:00:00Z' };
assert.equal(run(nextDay, issues, new Date('2026-12-13T01:05:00Z')), true);
assert.match(posted[3].body, /^@urm759 日報 12-13 10:00/);
assert.match(posted[3].body, /✓ 新しく入った 8枚：/);
assert.doesNotMatch(posted[3].body, /今日の合計|AI おすすめ/);

// Older markers without "day" fall back to the JST date of "at".
const oldMarker = { user: { login: 'github-actions[bot]' },
  body: '<!-- digest-notify: {"at":"2026-12-12T11:50:00Z","gained":["pika"],"lost":[],"ai":[]} -->' };
assert.match(makeNotification(digest, [oldMarker], now), /✓ 新しく入った 6枚：カード 1、.*（今日の合計 7枚）/);
assert.equal(creates, 1);
console.log('Digest notification tests passed (offline).');
