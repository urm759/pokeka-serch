'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
const script = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
const renderScript = script.slice(0, script.indexOf('  prepareOffline().then'));
const elements = {meta: {}, list: {}};
const render = vm.runInNewContext(renderScript + 'return renderDigest;})()', {
  URL, document: {getElementById: id => elements[id]},
  fetch: () => assert.fail('The fixture must render offline'),
});

const shared = {id:'both-1', name:'リーリエのピッピ（拡張パック）', cap:16000, buy:12000, rate:0.8};
const single = {...shared, id:'one-1', name:'ピカチュウ'};
const profileUrl = plan => `https://example.invalid/index.html?psaPlan=${plan}&buyMin=${plan === 'priority' ? 10000 : 5000}`;
const urlFor = (plan, card) => profileUrl(plan) + '&card=' + card.id;
const profiles = [
  {id:'user-priority', name:'マイ条件・プライオリティ', url:profileUrl('priority'), count:2, candidates:[shared,single]},
  {id:'user-value', name:'マイ条件・バリュー', url:profileUrl('value'), count:1, candidates:[{...shared,cap:14000}]},
];
const priority = {plan:'priority', label:'プライオリティ', cap:16000, limits:{stress:15500}, stressProfit:4500, stressRoi:25};
const value = {...priority, plan:'value', label:'バリュー', cap:14000, limits:{stress:13500}};
const fixture = {
  date:'2026-12-01', generatedAt:'2026-12-01T00:00:00Z', profiles,
  storeSheet:{rows:[{...shared, plans:[priority,value]}, {...single, plans:[priority]}]},
  aiPicks:{picks:[{...shared, plan:'priority', profile:profiles[0].name}]},
  bottomWatch:{cards:[{...shared, plan:'プライオリティ'}, {...single, plan:'プライオリティ'}]},
  ceilingWatch:{cards:[shared,single]},
};

function row(list, card) {
  return [...elements.list.innerHTML.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)]
    .find(([, attrs]) => attrs.includes(`data-card-list="${list}" data-card-id="${card.id}"`))?.[2];
}
function analysisLinks(html) {
  return [...html.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].flatMap(([, attrs, label]) => {
    const href = attrs.match(/href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
    if (!href?.startsWith('https://example.invalid/index.html?')) return [];
    assert.match(attrs, /target="_blank" rel="noopener"/);
    return [{href, label, aria:attrs.match(/aria-label="([^"]+)"/)?.[1]}];
  });
}

render(fixture);
const sheetLinks = analysisLinks(row('store-near', shared));
assert.deepEqual(sheetLinks.map(({href, label}) => [href, label]), [
  [urlFor('priority', shared), 'リーリエのピッピ'],
  [urlFor('priority', shared), 'プライオリティ'], [urlFor('value', shared), 'バリュー'],
]);
for (const link of sheetLinks.slice(1)) assert.equal(link.aria, `リーリエのピッピの${link.label}の分析を見る`);
assert.deepEqual(analysisLinks(row('store-near', single)).map(link => link.href), [urlFor('priority', single)]);
assert.deepEqual(analysisLinks(row('candidates', shared)).map(link => link.href), [urlFor('priority', shared)]);

for (const list of ['ai-picks', 'bottom-watch', 'ceiling-watch']) {
  const links = analysisLinks(row(list, shared));
  assert.deepEqual(links.map(link => link.href), [urlFor('priority', shared),urlFor('value', shared)]);
  assert.equal(links[1].label, 'バリューで見る');
  assert.equal(links[1].aria, 'リーリエのピッピのバリューの分析を見る');
}
for (const list of ['bottom-watch', 'ceiling-watch']) {
  assert.deepEqual(analysisLinks(row(list, single)).map(link => link.href), [urlFor('priority', single)]);
}

fixture.storeSheet.rows = [{...shared, plans:[priority]}, {...single, plans:[priority,value]}];
render(fixture);
assert.deepEqual(analysisLinks(row('store-near', shared)).map(link => link.label), ['リーリエのピッピ', 'バリューで見る']);
assert.deepEqual(analysisLinks(row('store-near', single)).map(link => link.href), [urlFor('priority', single)],
  'A second displayed plan alone does not make the card a candidate in that plan');
// Owner 12-22 (リーリエのピッピex): both plans on the sheet come from マイ条件, e.g. a card priced at one shop only,
// so each plan label opens the card search with that plan even though the card is in neither candidate list.
const lone = {...shared, id:'lone-1', name:'1店だけのカード', cap:null, buy:null};
const mine = plan => ({...plan, from:['マイ条件'], singleSource:{source:'店', price:20000, observedAt:'2026-12-01T00:00:00Z'}});
fixture.storeSheet.rows = [{...lone, from:['マイ条件'], plans:[mine(priority),mine(value)]}];
render(fixture);
assert.deepEqual(analysisLinks(row('store-near', lone)).map(link => [link.href, link.label]), [
  [urlFor('priority', lone), '1店だけのカード'],
  [urlFor('priority', lone), 'プライオリティ'], [urlFor('value', lone), 'バリュー'],
]);
console.log('PASS digest plan links');
