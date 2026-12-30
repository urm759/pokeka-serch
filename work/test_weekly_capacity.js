const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];

// Weekly capacity (4-J AG) is display only: funds are loaded from localStorage, never from the digest.
async function render(digest, stored) { return renderWith(digest, stored == null ? {} : { 'pokeka-digest-funds': stored }); }
async function renderWith(digest, inputs) {
  const saved = { 'pokeka-digest-funds': '4500000', ...inputs };
  const elements = { meta: {}, list: {} };
  vm.runInNewContext(script, {
    document: { getElementById: id => elements[id] }, URL,
    localStorage: { getItem: key => saved[key] ?? null, setItem: (key, value) => { saved[key] = value; }, removeItem: key => { delete saved[key]; } },
    fetch: async () => ({ ok: true, json: async () => digest }),
  });
  await new Promise(setImmediate);
  assert.ok(elements.list.innerHTML, elements.meta.textContent);
  return elements.list.innerHTML;
}
function calculator(saved = {}) {
  return vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) +
    'return {allocation, monthly, needFor, monthRisk, set(rows){submitRows=rows;}};})()', { localStorage: { getItem: key => saved[key] ?? null } });
}
function submitGuide(profiles, rows) {
  return vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) +
    'return function(profiles,rows){submitRows=rows;return submitGuideHtml(profiles);};})()', { localStorage: { getItem: () => null } })(profiles, rows);
}
const card = buy => ({ id: 'c' + buy, name: 'C' + buy, buy, cap: buy, store: 's', url: 'https://example.com/', fresh: true });
const digest = { generatedAt: '2026-12-07T06:00:00Z', profiles: [
  { id: 'user-priority', name: 'マイ条件・プライオリティ', count: 2, candidates: [card(30000), card(50000)],
    plan: { lockDays: 91, fee: 12980, extraCost: 450, purchaseMin: 20000, purchaseMax: 99999 } },
  { id: 'user-value', name: 'マイ条件・バリュー', count: 0, candidates: [],
    plan: { lockDays: 147, fee: 5500, extraCost: 450, purchaseMin: 0, purchaseMax: 30000 } },
  { id: 'formal', name: '正式', count: 0, candidates: [], plan: { lockDays: 91, fee: 1, extraCost: 0 } },
]};

async function test() {
  const html = await render(digest);
  assert.match(html, /<h2>提出の配分（簡易計算）<\/h2>/);
  // How to submit: folded, with the spread rule; counts appear only when the 早見表 has profits for the plan.
  const guide = html.match(/<details class="report-explanation" id="submit-guide"><summary>出し方の目安<\/summary>[\s\S]*?<\/details>/)[0];
  assert.match(guide, /毎回5種類以上。1種類の金額は、直近1か月の提出の合計の3割まで（同じカードは重ねてよい）。PSA に同時に預ける合計は12枚以上が目安/);
  assert.match(guide, /資金効率の高い順[\s\S]*安いカードも残さず出す/);
  assert.doesNotMatch(guide, /枚くらいから|NaN|undefined/);
  const profits = (plan, values) => values.map((stressProfit, i) => ({ id: plan + i, plans: [{ plan, stressProfit }] }));
  const counted = submitGuide(digest.profiles, [...profits('priority', [5000, 14430, 30000]), ...profits('value', [11214, null])]);
  // priority: 14,430 / 101 days * 7 = 1,000 a week -> 3,950 / 1,000 = 4 cards; value: 11,214 / 157 * 7 = 500 -> 8 cards.
  assert.match(counted, /<b>プライオリティ<\/b>：4枚くらいから、その週に出す。少ない週は翌週の分とまとめる（1枚を1週待たせる損 約¥1,000）/);
  assert.match(counted, /<b>バリュー<\/b>：8枚くらいから/);
  assert.doesNotMatch(submitGuide(digest.profiles, profits('value', [100])), /枚くらいから/);
  // Losses by the number of cards (owner 12-29): bought at the line, so cost = profit / roi. One 60% card: +10,000 with a 10, -10,000 without.
  const even = n => Array.from({ length: n }, (_, i) => ({ id: 'e' + i, rate: 0.6, plans: [{ plan: 'value', stressProfit: 2000, stressRoi: 10, missNet: 10000 }] }));
  const table = (rows, rate) => vm.runInNewContext(script.slice(0, script.indexOf('  prepareOffline().then')) +
    'return function(profiles,rows,rate){submitRows=rows;ownRate=rate;return lossTableHtml(profiles);};})()', { localStorage: { getItem: () => null } })(digest.profiles, rows, rate);
  const times = html => [...html.matchAll(/<b>(\d+)%(?:未満)?<\/b><br><small>(\d+)%/g)].map(m => [Number(m[1]), Number(m[2])]);
  const lossTable = table(even(20), null), found = times(lossTable);
  // Exact binomial: 1 card 40%; 5 cards lose with two 10s or fewer 31.7%; 20 cards with nine or fewer 12.8%.
  assert.equal(found.length, 5); [[0, 40], [1, 31.7], [4, 12.8]].forEach(([i, exact]) => assert.ok(Math.abs(found[i][0] - exact) <= 2.5, i + ': ' + found[i][0]));
  assert.ok(found.every(([now, down]) => down >= now), 'a falling market never helps');
  assert.match(lossTable, /全部合わせて赤字になる確率/); assert.doesNotMatch(lossTable, /\d回/); // owner 12-29: a probability, not a count
  assert.equal(lossTable, table(even(20), null), 'the same table gives the same figures every time');
  assert.match(table(even(12), null), /<td>—<\/td><\/tr>/, 'no figure for more cards than the table has');
  assert.equal(table(even(4), null), ''); assert.equal(table([], null), '');
  const better = table(even(20), 90); assert.ok(times(better)[1][0] < found[1][0]); assert.match(better, /自分の率 90%で計算/);
  // Where more cards stop helping. At 90% the exact chances are 10, 1, 2.8, 0.4, 0.9, 0.1% ...: flat from 4 (5 or 6 within the sampling error).
  const flat = Number(better.match(/ほぼ横ばいになる枚数：<b>バリュー (\d+)枚<\/b>/)?.[1]); assert.ok(flat >= 4 && flat <= 6, 'flat from ' + flat);
  assert.doesNotMatch(lossTable, /横ばい/, 'still falling at 20 cards: no figure'); assert.doesNotMatch(table(even(5), null), /横ばい/);
  const charge = require('../data/psa-japan-services.json').submissionFees;
  assert.equal(Number(script.match(/SUBMISSION_FEE=(\d+)/)[1]), charge.handlingFee + charge.insurance, 'the fixed charge follows the service data');
  const capacity = html.match(/<section class="capacity" id="capacity">[\s\S]*?<\/section>/)[0];
  const [front, folded] = capacity.split('<details class="report-explanation calc-conditions">');
  const inputIds = part => [...part.matchAll(/<input id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(inputIds(front), ['funds', 'target']);
  assert.match(front, /<label>資金 <input[^>]+> 円<\/label><span aria-hidden="true">・<\/span><label>月の目標 <input[^>]+> 円<\/label>/);
  assert.equal((front.match(/<table id="split-table">/g) || []).length, 1);
  assert.match(front, /<thead><tr><th scope="col">出し方<\/th><th scope="col">毎週<\/th><th scope="col">月の利益<\/th><th scope="col">赤字の確率<\/th><\/tr><\/thead>/);
  assert.doesNotMatch(front, /資金は未入力|1枚あたりの利益は|最初の返却|組み合わせ（1週間）|プランごと|月の利益 ＝/);
  const [conditions, details] = folded.split('</details>');
  assert.match(conditions, /^<summary>条件を変える<\/summary>/);
  assert.deepEqual(inputIds(conditions), ['mixp', 'buy-user-priority', 'buy-user-value', 'own-rate']);
  assert.match(details, /<summary>組み合わせ・くわしく<\/summary>.*1枚あたりの利益は.*最初の返却.*組み合わせ（1週間）.*プランごと.*月の利益 ＝/);
  assert.match(html, /value="4500000"/);
  // Priority: (30,000+50,000)/2 + 12,980 = 52,980 per card (the selling cost is not tied up);
  // Owner 12-13 (B): 90% of 4,500,000 over (91+7+3)/7 = 14.43 weeks = 280,693 a week -> 5 cards.
  assert.match(html, /プライオリティ：今週 <span class="key-num"><b>5枚<\/b><\/span> まで/);
  assert.match(html, /1枚あたり <b>¥52,980<\/b>（仕入れ ¥40,000＋鑑定費 ¥12,980）/);
  assert.doesNotMatch(html, /送料など ¥450/);
  assert.match(html, /寝かせる 101日（PSA 91日＋売る7日＋入金3日・14\.4週）/);
  assert.match(html, /今日の候補を全部出すと ¥105,960（1週間に使える額の 0\.4週分）/);
  // Value: no candidates, the middle of the purchase window: 15,000 + 5,500 = 20,500; 4,050,000 / 22.43 weeks -> 8 cards.
  assert.match(html, /バリュー：今週 <span class="key-num"><b>8枚<\/b><\/span> まで/);
  assert.match(html, /今日は候補なし。仕入れ値は価格帯（¥0〜¥30,000）の中央/);
  assert.doesNotMatch(html, /正式：今週/, 'formal URLs are not part of the owner capacity');
  // Owner 12-12 split, 12-13 B: each weekly card ties up cost x weeks out. Priority 52,980 x 14.43 = 764,425; value 20,500 x 22.43 = 459,786.
  // Value only: 4,050,000 / 459,786 -> 8. Two priority cards leave 2,521,149 -> 5 value cards.
  assert.match(html, /<b>提出の配分<\/b> 1週間に バリューだけ <b>8枚<\/b>／プライオリティだけ <b>5枚<\/b>／プライオリティ 2＋バリュー 5（合計 7枚）/);
  assert.match(front, /バリュー<wbr>だけ<\/th><td>8枚<\/td><td>—<\/td><td>—<\/td>/);
  assert.match(front, /プライオリティ<wbr>だけ<\/th><td>5枚<\/td><td>—<\/td><td>—<\/td>/);
  assert.doesNotMatch(front, /おすすめ|1か月に出した分/, 'no suggestion without the 早見表'); assert.match(front, /赤字の確率は、早見表に5枚以上あるプランだけ出ます/);
  assert.match(front, /両方<\/th><td>P2＋V5<\/td><td>—<\/td><td>—<\/td>/);
  assert.match(front, /仕入れ平均 V ¥15,000（価格帯の中央）・P ¥40,000（今日の候補）/);
  assert.equal((front.match(/P＝プライオリティ、V＝バリュー/g) || []).length, 1);
  assert.match(html, /バリューの平均仕入れ <input id="buy-user-value" class="plan-buy" [^>]*value="" placeholder="15000"> 円/);
  const combos = [...html.matchAll(/<li(?: class="key")?>プライオリティ (\d+)枚＋バリュー (\d+)枚/g)].map(m => [Number(m[1]), Number(m[2])]);
  assert.deepEqual(combos, [[0, 8], [1, 7], [2, 5], [3, 3], [4, 2], [5, 0]]);
  assert.match(html, /<li class="key">プライオリティ 2枚＋バリュー 5枚/);
  assert.match(details, /1割は、PSA の返却の遅れや PSA10 にならなかったときのために残します/);
  assert.match(html, /<summary>組み合わせ・くわしく<\/summary>/);
  assert.match(html, /この端末に保存し、接続中はほかの端末と共有します/);
  // Owner 12-22: the public page has no amount of its own. Without typed funds only the inputs are shown.
  const unset = (await renderWith(digest, { 'pokeka-digest-funds': null })).match(/<section class="capacity" id="capacity">[\s\S]*?<\/section>/)[0];
  assert.deepEqual(inputIds(unset), ['funds', 'target']);
  assert.match(unset, /<input id="funds" [^>]*value="">/);
  assert.match(unset, /資金を入れると、1週間に出せる枚数と月の利益を計算します/);
  assert.doesNotMatch(unset, /split-table|<table>|今週|NaN|undefined/);
  assert.doesNotMatch(page, /DEFAULT_FUNDS|\d+万円で計算/);
  // Saved funds are used.
  const rich = await render(digest, '10000000');
  assert.match(rich, /value="10000000"/);
  assert.match(rich, /プライオリティ：今週 <span class="key-num"><b>11枚<\/b>/);
  // Owner 12-13 calculator: monthly profit and what a monthly target needs (expected profit of today's candidates).
  // Priority profit 20,000, value 10,000; a month is 52/12 weeks. Value only 8 a week -> 346,667 -> shown as 347,000.
  const withProfit = { ...digest, profiles: digest.profiles.map(p => p.id === 'user-priority' ? { ...p, candidates: p.candidates.map(c => ({ ...c, profit: 20000 })) }
    : p.id === 'user-value' ? { ...p, candidates: [{ ...card(15000), profit: 10000 }] } : p) };
  const calc = await render(withProfit);
  assert.match(calc, /バリュー<wbr>だけ<\/th><td>8枚<\/td><td><span>約35万<\/span><br><small>目標 69%<\/small><\/td><td>—<\/td>/);
  // Priority only: 5 x 20,000 x 52/12 = 433,333.
  assert.match(calc, /プライオリティ<wbr>だけ<\/th><td>5枚<\/td><td><span>約43万<\/span><br><small>目標 86%<\/small><\/td>/);
  assert.match(calc, /両方<\/th><td>P2＋V5<\/td><td><span>約39万<\/span><br><small>目標 78%<\/small><\/td>/);
  // Owner 12-16: what the target would need stays as a quiet line, not the answer of the row.
  assert.match(calc, /<p class="legend">目標に届く枚数：バリューだけ 12枚（資金 あと163万）／プライオリティだけ 6枚（資金 あと60万）／両方 P2＋V8（資金 あと129万）<\/p>/);
  assert.doesNotMatch(calc, /class="down">あと/);
  assert.match(calc, /仕入れ平均 V ¥15,000・P ¥40,000（今日の候補）/);
  const { allocation, monthly, needFor } = calculator();
  const split = allocation(withProfit.profiles, 4500000, 2);
  const atThousand = value => Math.round(value / 1000) * 1000;
  assert.equal(atThousand(monthly(split, 0, split.valueOnly)), 347000);
  // 500,000 a month: value only ceil(500,000 / 43,333) = 12 a week; funds 12 x 459,786 / 0.9 = 6,130,476 -> 6,130,000.
  const valueGoal = needFor(split, 500000, 0);
  assert.equal(valueGoal.v, 12);
  assert.equal(atThousand(valueGoal.funds), 6130000);
  assert.equal(atThousand(valueGoal.funds - 4500000), 1630000);
  // Mixed with 2 priority: 173,333 from priority, value ceil(326,667 / 43,333) = 8; funds (2 x 764,425 + 8 x 459,786) / 0.9.
  const mixedGoal = needFor(split, 500000, 2);
  assert.equal(mixedGoal.p, 2);
  assert.equal(mixedGoal.v, 8);
  assert.equal(atThousand(mixedGoal.funds), 5786000);
  assert.match(calc, /id="target" [^>]*value="500000"/);
  assert.match(calc, /id="mixp" [^>]*value="" placeholder="自動 2"/);
  // The owner's own target and priority count are read from this browser only.
  const own = await renderWith(withProfit, { 'pokeka-digest-target': '200000', 'pokeka-digest-mixp': '0' });
  assert.match(own, /id="target" [^>]*value="200000"/);
  assert.match(own, /バリュー<wbr>だけ<\/th><td>8枚<\/td><td><span>約35万<\/span><br><small class="up">目標OK<\/small><\/td>/);
  assert.doesNotMatch(own, /目標に届く枚数/); assert.doesNotMatch(own, /<th scope="row">両方/);
  const low = await render(withProfit, '500000');
  assert.match(low, /両方<\/th><td>—<\/td><td>—<\/td><td>—<\/td>[\s\S]*目標に届く枚数：[^<]*両方 P2＋V8（資金 あと529万）/);
  // A typed average purchase (a dearer value mix) replaces today's candidates for counts and funds.
  // Value 30,000 + 5,500 = 35,500 x 22.43 weeks = 796,214; 4,050,000 / 796,214 -> 5 a week.
  const typed = await renderWith(withProfit, { 'pokeka-digest-buy-user-value': '30000' });
  // Owner 12-20 (A): profit is a range. Low = today's 10,000 a card; high = today's rate 10,000 / (15,000 + 5,500)
  // = 48.8% on 35,500 = 17,317 a card. 5 x 17,317 x 52/12 = 375,203. The target is judged on the low end (43%).
  assert.match(typed, /バリュー<wbr>だけ<\/th><td>5枚<\/td><td><span>約22万〜38万<\/span><br><small>目標 43%<\/small><\/td>/);
  assert.match(typed, /入力した平均は幅で表示（高いほうは今日の候補と同じ利益率と仮定）。目標は低いほうで判定/);
  assert.match(typed, /バリューは入力した平均仕入れなので、今日の候補と同じ利益率（49%）なら1枚 ¥17,317/);
  assert.match(typed, /仕入れ平均 V ¥30,000（入力）・P ¥40,000（今日の候補）/);
  assert.match(typed, /1枚あたり <b>¥35,500<\/b>（仕入れ ¥30,000＋鑑定費 ¥5,500）/);
  assert.match(typed, /仕入れ値は入力した平均（今日の候補の平均は ¥15,000）/);
  assert.match(typed, /id="buy-user-value" [^>]*value="30000"/);
  // Profit per card stays today's candidates: 5 x 10,000 x 52/12 = 216,667 -> 217,000.
  assert.match(typed, /月の利益の見込み ¥217,000/);
  // Owner 12-29「設定した金額とかでおすすめだせない？」: with 5 cards or more in the 早見表, the averages come from buying them at the line.
  const lineRows = [...Array.from({ length: 6 }, (_, i) => ({ id: 'v' + i, rate: 0.7, plans: [{ plan: 'value', stressProfit: 9000, stressRoi: 36, missNet: 9000, limits: { stress: 19050 } }] })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, rate: 0.6, plans: [{ plan: 'priority', stressProfit: 16000, stressRoi: 25, missNet: 25000, limits: { stress: 50570 } }] }))];
  const c = calculator(); c.set(lineRows);
  // Cost 25,000: a 10 brings (34,000 - 0.3 x 9,000) / 0.7 = 44,714. Tied up: value 24,550 x 157 / 7 = 550,621 -> 7; priority 63,550 x 101 / 7 = 916,936 -> 4.
  const auto = c.allocation(digest.profiles, 4500000, null);
  assert.deepEqual([auto.valueOnly, auto.maxP], [7, 4]); assert.equal(Math.round(auto.profitV.value), 9000); assert.equal(Math.round(auto.profitP.value), 16000);
  // The normal figure agrees with an exact count: 7 a week = 30.33 cards; 2割下げ: mean 2,200 and sd 13,095 a card -> z 0.925 -> 17.7%.
  assert.ok(Math.abs(c.monthRisk(auto, 0, 7, 0.8) - 17.7) < 0.2, String(c.monthRisk(auto, 0, 7, 0.8))); assert.ok(Math.abs(c.monthRisk(auto, 0, 7, 1) - 0.12) < 0.02); // z 3.03
  assert.ok(c.monthRisk(auto, 4, 0, 0.8) > 40, 'priority alone hardly bears a fall');
  // Only value alone stays at 20% or less, so it is the suggestion although priority alone earns as much or more.
  assert.deepEqual([auto.best.p, auto.best.v], [0, 7]); assert.equal(auto.mix.p, 2, 'no split with both is safe enough: the usual two');
  assert.equal(c.allocation(digest.profiles, 4500000, 1).mix.p, 1, 'a typed number stays');
  assert.equal(c.allocation(digest.profiles, 1100000, null).mix, null, 'no split with both when the funds hold only one card');
  // Owner 12-29「赤字の確率が横棒なんだけどなんで？」: a typed average purchase must not blank the chance.
  const withAverage = (inputs, week, keep) => { const t = calculator(inputs); t.set(lineRows); const a = t.allocation(digest.profiles, 4500000, 2); return { a, risk: t.monthRisk(a, ...week, keep) }; };
  for (const keep of [1, 0.8]) {
    const plain = withAverage({}, [2, 5], keep).risk;
    assert.ok(Math.abs(withAverage({ 'pokeka-digest-buy-user-value': '19050', 'pokeka-digest-buy-user-priority': '50570' }, [2, 5], keep).risk - plain) < 0.01, 'typing the same average changes nothing');
    assert.ok(withAverage({ 'pokeka-digest-buy-user-value': '30000' }, [2, 5], keep).risk > plain, 'a dearer average at the same yen profit is riskier');
  }
  // 30,000 + 5,500 = 35,500 a card is 1.446 x the line; the profit stays 9,000: win 60,658, miss 9,014, cost 36,151.
  const dear = withAverage({ 'pokeka-digest-buy-user-value': '30000' }, [0, 5], 1).a, one = dear.cardsV[0];
  assert.ok(Math.abs(one.rate * one.win + (1 - one.rate) * one.miss - one.cost - 9000) < 1 && Math.abs(one.cost - 36151) < 2, JSON.stringify(one));
  // Better cards: the split with both is found by itself and suggested.
  c.set(lineRows.map(r => r.id[0] === 'v' ? r : { ...r, rate: 0.8, plans: [{ ...r.plans[0], stressProfit: 24000, stressRoi: 37.5 }] }));
  const both = c.allocation(digest.profiles, 4500000, null);
  assert.ok(both.auto && both.best && both.best.p > 0); assert.ok(c.monthRisk(both, both.best.p, both.best.v, 0.8) <= 20);
  for (const s of [{ p: 0, v: both.valueOnly }, { p: both.maxP, v: 0 }, both.mix]) if (c.monthRisk(both, s.p, s.v, 0.8) <= 20) assert.ok(c.monthly(both, both.best.p, both.best.v) >= c.monthly(both, s.p, s.v));
  const shown = await render({ ...digest, storeSheet: { rows: lineRows.map(r => ({ ...r, name: r.id })) } });
  if (/id="loss-table"/.test(shown)) { assert.match(shown, /バリュー<wbr>だけ<br><span class="chip good">おすすめ<\/span><\/th><td>7枚<\/td><td><span>約27万<\/span>/); assert.equal((shown.match(/おすすめ<\/span>/g) || []).length, 1); assert.match(shown, /早見表のライン/); }
  else assert.fail('the 早見表 rows did not reach the calculator');
  // Without plan data (an older digest) the section is left out.
  const old = await render({ ...digest, profiles: digest.profiles.map(({ plan, ...p }) => p) });
  assert.doesNotMatch(old, /提出の配分/);
  console.log('PASS weekly capacity: funds per week, lock weeks, cost per card and locally stored inputs');
}

test().catch(error => { console.error(error); process.exitCode = 1; });
