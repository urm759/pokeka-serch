'use strict';
// Outside market outlook (owner 12-13): provisional reference, one line beside the measured market lines.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const outlook = require('./market_outlook_reference');

const repo = path.join(__dirname, '..');
const ref = JSON.parse(fs.readFileSync(path.join(repo, outlook.FILE), 'utf8'));
assert.ok(ref.provisional && ref.source, 'the file says it is provisional and where it came from');
assert.equal(ref.months.length, 7);
for (const row of ref.monthEnd) assert.ok(row[1] > row[2] && row[2] > 0, 'PSA10 index above the raw index each month');

const now = new Date('2026-12-13T14:00:00Z'); // 12-13 23:00 JST
const built = outlook.build(repo, now);
assert.deepEqual(built.month.slice(0, 3), ['2026-12', '横ばい', '下げ止まりを探す']);
// JST month: 12-31 16:00Z is already January in Japan.
assert.equal(outlook.build(repo, new Date('2026-12-31T16:00:00Z')).month[0], '2027-01');
assert.equal(outlook.build(repo, new Date('2027-07-01T00:00:00Z')), null, 'an outlook past its end is not shown');
// The digest builder passes Date.now() as a number (12-14: the outlook was missing in production).
assert.equal(outlook.build(repo, Date.parse('2026-12-31T16:00:00Z')).month[0], '2027-01', 'a number timestamp works');
assert.equal(outlook.build(repo, '2026-12-14T00:00:00Z').month[0], '2026-12', 'a date string works');
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
assert.equal(outlook.build(empty, now), null, 'no file, no outlook');

async function render(digest) {
  const page = fs.readFileSync(path.join(repo, 'digest.html'), 'utf8');
  const elements = { meta: {}, list: {} };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: id => elements[id] }, URL,
    fetch: async () => ({ ok: true, json: async () => digest }),
  });
  await new Promise(setImmediate);
  assert.ok(elements.list.innerHTML, elements.meta.textContent);
  return elements.list.innerHTML + '<section id="market">' + require('./market_overview_fixture').overview(digest.market, digest.marketOutlook) + '</section>';
}

(async () => {
  const market = {
    date: '2026-12-13', asOf: '2026-12-13', groups: { all: '全体' }, summary: '値動きが小さい',
    periods: [{ days: 7, targetDate: '2026-12-06', compareDate: '2026-12-06',
      groups: { all: { compared: 10, unchanged: 5, medianPct: 0, updatedMedianPct: -1, upPct: 10, downPct: 20 } } }],
    candidates: { compareDate: '2026-12-06', profiles: {} },
  };
  const plan = (id, name, lockDays) => ({ id, name, count: 0, candidates: [], plan: { lockDays, fee: 5375 } });
  const official = { ...plan('user-value', 'マイ条件・バリュー', 112) };
  Object.assign(official.plan, { businessDays: 75, calendarDays: 105 });
  assert.match(await render({ date: '2026-12-13', generatedAt: now.toISOString(), market, profiles: [official] }), /バリュー<small>（PSAの納期 75営業日＝約105日）<\/small>/);
  const profiles = [plan('user-priority', 'マイ条件・プライオリティ', 91), plan('user-value', 'マイ条件・バリュー', 147)];
  const html = await render({ date: '2026-12-13', generatedAt: now.toISOString(), market, marketOutlook: built, profiles });
  const line = html.match(/<p class="market-quick outlook">(.*?)<\/p>/)[1];
  assert.equal(line, '外の見通し（仮）12月 PSA10 横ばい／素体 下げ止まりを探す');
  // The return months already in 返却予定 carry the outside word of their sale month:
  // Value sold from about 5-09 (May), Priority from about 3-14 (March).
  assert.match(html, /<details class="formal" open><summary>返却予定<\/summary><section id="return-season".*バリュー<small>（PSAの納期 約140日）<\/small><\/div>.*5月上旬〜中旬.*上がりやすい時期.*プライオリティ<small>（PSAの納期 約84日）<\/small><\/div>.*3月中旬〜下旬/);
  assert.match(html, /売り出し <b>5月上旬〜中旬<\/b><\/span><span class="chip good">上がりやすい時期<\/span><span class="chip muted">外の見通し（仮）持ち直し<\/span>/);
  const returns = html.match(/<section id="return-season"[\s\S]*?<\/section>/)[0];
  assert.match(returns, /プライオリティ<small>（PSAの納期 約84日）<\/small><\/div>.*売り出し <b>3月中旬〜下旬<\/b>.*外の見通し（仮）底の候補/);
  assert.equal((returns.match(/外の見通し（仮）底の候補/g) || []).length, 1);
  assert.match(html, /外のまとめ（仮・12\/12時点）/);
  assert.match(html, /<th scope="row">2026\/09<\/th><td>10\.9万<\/td><td>4\.73万<\/td><td>2\.3倍<\/td>/);
  assert.match(html, /2026年 \+10%／\+12%/);
  assert.match(html, /計算・上限・条件には使いません/);
  // The outside forecast and its supporting data both stay folded.
  const front = html.slice(html.indexOf('<section id="market"')).split('<details')[0];
  assert.doesNotMatch(front, /market-quick outlook|外のまとめ/);
  assert.match(html, /<summary>内訳<\/summary>(?:(?!<\/details>).)*market-quick outlook/);
  assert.match(html, /<summary>くわしく<\/summary>(?:(?!<\/details>).)*外のまとめ/);
  // Without the reference the market section is unchanged.
  const plain = await render({ date: '2026-12-13', generatedAt: now.toISOString(), market, profiles });
  assert.ok(!plain.includes('外の見通し'));
  assert.match(plain, /<details class="formal" open><summary>返却予定<\/summary><section id="return-season".*バリュー<small>（PSAの納期 約140日）<\/small><\/div>.*5月上旬〜中旬.*上がりやすい時期.*プライオリティ<small>（PSAの納期 約84日）<\/small><\/div>.*3月中旬〜下旬/);
  console.log('PASS market outlook reference: provisional, folded outlook, return months by plan, display only');
})().catch(error => { console.error(error); process.exit(1); });
