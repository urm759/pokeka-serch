'use strict';
// 12-24 利用者「資金効率とか年間何%って書かれてもイメージがつかない」→ guide.html（見方）。
// 円への直し方が日報・カード検索と同じ式であること、項目の名前が本物の画面と同じであることを確かめる。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const page = read('guide.html');
const { efficiency } = require('../exploration-metrics.js');

async function open(digest) {
  const nodes = {}, yards = ['profit', 'annual', 'roi', 'rate'].map(key => ({ key, textContent: '' }));
  const node = id => nodes[id] ||= { innerHTML: '', textContent: '', value: '', on: {}, addEventListener(name, fn) { this.on[name] = fn; }, querySelector: () => ({ focus() {} }) };
  const context = { console, Date, Math, Number, String, Object, Error, isFinite, encodeURIComponent,
    document: { getElementById: node, querySelectorAll: selector => yards.filter(row => selector.includes(`"${row.key}"`)) },
    fetch: async url => { context.url = url; if (!digest) throw Error('offline'); return { ok: true, json: async () => digest }; } };
  vm.runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  await new Promise(resolve => setImmediate(resolve));
  return { nodes, yards, url: context.url, press: (id, value) => nodes[id].on.click({ target: { closest: () => ({ value }) } }) };
}
const DAYS = { priority: 80, value: 122 };
const row = (id, plan, line, fee, profit, days = DAYS[plan]) => {
  const result = efficiency({ expectedSale: line + fee + profit }, line, fee, 0, days - 10, 7, 3);
  return { id, name: `カード${id} SR[SM8 1/95](拡張パック「超爆インパクト」)`, rate: .8, psa10: 60000,
    plans: [{ plan, limits: { stress: line }, stressProfit: profit, stressRoi: result.roi, stressAnnual: result.annual }] };
};
const rows = [row('a', 'value', 30000, 5825, 6000), row('b', 'value', 30000, 5825, 9000), row('c', 'value', 30000, 5825, 14051),
  row('d', 'priority', 40000, 12825, 20000), row('e', 'value', 10000, 5825, 14000)];

test('the yen figures use the same formula as the site', async () => {
  const { nodes, press } = await open(null);
  press('budget', '100000'); press('plan', 'value'); nodes.rate.on.input.call({ value: '120' });
  // 10万円 × 120% ÷ 12 と、10万円 × 120% × 122 ÷ 365
  assert.match(nodes.answer.innerHTML, /10万円を 年120%/);
  assert.match(nodes.answer.innerHTML, /1か月あたり<\/dt><dd>約1万円/);
  assert.match(nodes.answer.innerHTML, /1回（約122日）<\/dt><dd>約4万円/);
  assert.match(nodes.answer.innerHTML, /1年つづける<\/dt><dd>約12万円/);
  assert.match(nodes.live.innerHTML, /読み込めませんでした。上の計算はそのまま使えます/, 'the calculator works without the digest');
});

test('the worked example adds up and shows the published numbers', async () => {
  const { nodes, yards, url } = await open({ storeSheet: { rows } });
  assert.match(url, /^\.\/data\/daily-digest\.json\?ts=/);
  const html = nodes.live.innerHTML;
  for (const text of ['¥30,000', '¥5,825', '¥35,825', '¥49,876', '¥14,051', '39%', '÷ 122日', '年117%', '約9,800円', '#sheet-c', '80%']) assert(html.includes(text), text);
  assert(!html.includes('超爆インパクト'), 'the set name is left out');
  assert.match(nodes.table.innerHTML, /class="here"><th scope="row">年100% <small>今日の真ん中 年117%/);
  assert.match(yards.find(x => x.key === 'annual').textContent, /真ん中 年117%（多くは 年75%〜年173%）/);
  assert.match(yards.find(x => x.key === 'profit').textContent, /真ん中 ¥14,000/);
});

test('an older digest and rows without a line are handled', async () => {
  const old = rows.map(r => ({ ...r, plans: r.plans.map(({ stressAnnual, ...plan }) => plan) }));
  const odd = { id: 'x', name: 'x', plans: [{ plan: 'value', limits: null }, { plan: 'other', limits: { stress: 1 }, stressRoi: 5, stressProfit: 5 }] };
  const { nodes } = await open({ storeSheet: { rows: [...old, odd] } });
  assert(nodes.live.innerHTML.includes('年117%'));
  const longer = await open({ storeSheet: { rows: [row('z', 'value', 30000, 5825, 14051, 150)] } });
  assert.match(longer.nodes.plan.innerHTML, /バリュー 約150日/, 'a new PSA turnaround follows the digest');
});

// 12-28 利用者「作って」: 10取得率が下がったときの利益。今の率の行は早見表の期待利益と同じ。
test('the profit at lower PSA10 rates starts from the sheet figure', async () => {
  const table = async (rate, missNet) => {
    const base = row('m', 'value', 30000, 5825, 14051);
    const { nodes } = await open({ storeSheet: { rows: [{ ...base, rate, plans: [{ ...base.plans[0], missNet }] }] } });
    return nodes.live.innerHTML.split('10取得率が下がると')[1];
  };
  const html = await table(.8, 9450);
  // 使うお金 35,825・手もとに残る平均 49,876 → 10になったとき 59,982.5、外れたとき 9,450
  assert.match(html, /<tr class="here"><th scope="row">80%<small>早見表の計算<\/small><\/th><td>¥14,051<\/td><td>年117%<\/td><\/tr>/);
  assert.match(html, /10枚中 7枚<\/th><td>¥8,998<\/td><td>年75%<\/td>/);
  assert.match(html, /10枚中 5枚<\/th><td class="loss">−¥1,109<\/td><td class="loss">年−9%<\/td>/);
  assert.doesNotMatch(html, /10枚中 [894]枚/, 'three steps below the rate used');
  assert.match(html, /10枚中 <b>5\.3枚<\/b>が損得ゼロの線。これより少ないと赤字/);
  assert.match(await table(.565, 9450), /10枚中 5枚[\s\S]*4枚[\s\S]*3枚/);
  assert.match(await table(.8, 36000), /1枚も10にならなくても、計算では赤字になりません/);
  for (const [rate, miss] of [[.8, undefined], [undefined, 9450], [.8, 60000]]) assert.equal(await table(rate, miss), undefined, 'not shown without the figures');
});

// 利用者 12-24「見方のページあるなら検索ページとかには説明載せる必要ないよね」
test('general explanations live only in the guide', () => {
  const screens = ['app.js', 'digest.html', 'market.html'].map(read).join('\n');
  for (const [meaning, old] of [
    [/ギリギリラインの決まり方/, /期待利益率20%以上を守る上限/], [/店で安ければ<\/dt>/, /店で安ければ：/], [/増えすぎ」は、1か月に100枚以上/, /増えすぎは、1か月に/],
    [/底値圏ウォッチ<\/dt>/, /何円まで上がるかは出しません/], [/返却の時期<\/dt>/, /季節の目安は/], [/PSA9≒PSA10／急に上がった<\/dt>/, /急に上がった＝/],
    [/鑑定の週比<\/dt>/, /週比は、直近7日/], [/売り切れるまでの日数の色<\/dt>/, /今の売れ行きが続いた場合の日数/], [/値動き・水準の数え方<\/dt>/, /水準＝毎日の値動き/],
    [/買取倍率<\/dt>/, /1\.000倍は同額/], [/在庫の減り<\/dt>/, /在庫減少が速いほど/], [/銘柄品質<\/dt>/, /銘柄品質は互換性/], [/高回転<\/dt>/, /高回転候補の基準は/],
  ]) { assert.match(page, meaning); assert.doesNotMatch(screens, old, String(old)); }
});

test('names match the real screens, and the page stays private and local', () => {
  const app = read('app.js'), digest = read('digest.html'), market = read('market.html');
  const terms = [...page.matchAll(/<dt>(?:<span class="n">\d<\/span>)?([^<]+)<\/dt><dd>/g)].map(m => m[1]);
  for (const name of ['ギリギリライン', '期待利益', '期待利益率', '資金効率/年', 'PSA10率', '耐える下落', '30日取引数']) {
    assert(app.includes(`["${name}", `), name + ' is still the card search label');
    assert(terms.includes(name), name + ' is explained');
  }
  assert.match(page, /<dt>早見表の分け方<\/dt><dd>.*?通販で今買える.*?ライン以下.*?✓の枚数/);
  assert.match(page, /<dt>通販の上限<\/dt><dd>.*?上限がない.*?緑の✓/);
  assert.doesNotMatch(page, /通販の上限 超え/);
  for (const name of ['ギリギリライン', '今の最安', '通販の上限', '期待利益', '資金効率']) assert(digest.includes(name) && page.includes(name), name);
  for (const name of ['局面', '値動き', '在庫が売り切れるまでの日数', '買取の値動き', 'マイ条件の候補数', '鑑定の推移']) assert(market.includes(name) && page.includes(name), name);
  for (const id of [...page.matchAll(/href="#([^"]+)"/g)].map(m => m[1])) assert(page.includes(`id="${id}"`), id);
  assert.match(page, /<meta name="robots" content="noindex, nofollow" \/>/);
  assert.doesNotMatch(page, /https?:\/\//, 'no external requests');
  assert.match(read('index.html'), /<nav aria-label="画面メニュー">[\s\S]*?guide\.html[\s\S]*?<\/nav>/, 'reachable from card search');
  assert([...require('./build_pages_site.js').collectFiles(root)].includes('guide.html'), 'published');
});
