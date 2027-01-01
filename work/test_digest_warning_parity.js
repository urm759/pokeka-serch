'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {addWarningRegistry} = require('./build_daily_digest');

// Each warning, its visible wording and colour, and the lists where it applies.
const cardFacts = ['crossSource', 'sell', 'lowRate', 'supplyPressure', 'psa9NearPsa10', 'psa9Jump', 'ceiling'];
const atBuy = ['shopPsa9', 'psa9Loss'];
const purchase = ['stock', 'stale', 'boundary', 'aboveCap'];
const sheetChecks = ['singleSource', 'sheetSkip', 'sheetBoundary', 'sheetEye', 'declared'];
const parity = {
  warnings: {
    crossSource: ['check', /^PSA10 の値段が元どうしで食い違い（みんトレ ¥10,000／psa-index ¥12,000）$/],
    sell: ['check', /^売れ行き遅い（在庫70日分）$/],
    shopPsa9: ['check', /^店のPSA9が安い（シンソク [\d,]+円・比率 \d+%）$/],
    lowRate: ['check', /^(?:PSA10取得率が低い|⚠ PSA10取得率が低い種類)$/],
    supplyPressure: ['check', /^PSA10の枚数 (?:増加|増えすぎ)$/],
    psa9NearPsa10: ['check', /^⚠ PSA9≒PSA10$/],
    psa9Jump: ['check', /^⚠ PSA9 が急に上がった$/],
    ceiling: ['check', /^天井の印$/],
    psa9Loss: ['warn', /^⚠ PSA9の損が大きい$/],
    stock: ['check', /^在庫なし$/],
    stale: ['check', /^価格が古い/],
    boundary: ['check', /^境目$/],
    aboveCap: ['check', /^上限超 \+¥/],
    aiDecline: ['check', /（下がりやすい組）$/],
    singleSource: ['check', /^値段の手がかりは1店だけ/],
    cheap: ['check', /^安すぎ・理由を確認$/],
    sheetSkip: ['check', /^サイト判定は見送り$/],
    sheetBoundary: ['check', /^条件から外れかけ（境目）$/],
    sheetEye: ['check', /^目利きしだい$/],
    sheetNoLimit: ['check', /^ギリギリラインを算出できません$/],
    declared: ['check', /^申告\d+万円超$/],
    sheetStock: ['check', /^通販在庫なし$/],
    watchNoCap: ['check', /^上限が出ない（今の計算では利益なし）$/],
    watchGap: ['check', /^上限まで あと [\d,]+円$/],
    departureNarrow: ['check', /^ぎりぎり$/],
    holdingLoss: ['warn', /^赤字の見込み$/],
    holdingReview: ['check', /^見直し$/],
  },
  lists: {
    // Each source can supply a row to the same per-plan list, in this precedence order.
    candidates: [...cardFacts, ...atBuy, ...purchase],
    gained: [...cardFacts, ...atBuy, ...purchase],
    challenge: [...cardFacts, ...atBuy, ...purchase],
    'ai-picks': [...cardFacts, ...atBuy, 'aiDecline'],
    'store-near': [...cardFacts, ...atBuy, ...sheetChecks, 'cheap', 'sheetNoLimit', 'sheetStock'],
    // Slow sales, very cheap cards and online stockouts are promoted out of the fold.
    'store-far': [...cardFacts.filter(id => id !== 'sell'), ...atBuy, ...sheetChecks, 'sheetNoLimit'],
    // Off the sheet only because of today's online price: bought at a shop with the same care as the rows above.
    'store-left': [...cardFacts, ...atBuy],
    // Cards of new packs, bought at a shop at their line as well.
    'new-pack': [...cardFacts, ...atBuy],
    'bottom-watch': [...cardFacts, ...atBuy, 'watchNoCap', 'watchGap'],
    'ceiling-watch': ['ceiling'],
    // Departures have no current row buy or plan economics to support buy-dependent warnings.
    lost: [...cardFacts, 'departureNarrow'],
    recent: [...cardFacts, 'departureNarrow'],
    'headline-gained': ['ceiling'],
    'headline-returned': ['ceiling'],
    'headline-lost': ['ceiling'],
    'headline-holdings': ['ceiling'],
    'challenge-gained': ['ceiling'],
    'challenge-lost': ['ceiling'],
    // Local holdings can be any catalog card and already show loss and PSA9 at the owner's actual buy.
    holdings: ['holdingLoss', 'holdingReview', 'ceiling'],
    // The other contextual warnings are exclusive to their source (plan lines, cap gaps, departure moves, etc.).
  },
};

const page = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8');
const script = Array.from(page.matchAll(/<script>([\s\S]*?)<\/script>/g)).at(-1)[1];
const renderScript = script.slice(0, script.indexOf('  prepareOffline().then'));
const builder = fs.readFileSync(path.join(__dirname, 'build_daily_digest.js'), 'utf8');
const registryFields = [...builder.matchAll(/\bwarning\.(\w+)\s*=/g)].map(match => match[1]);
assert.deepEqual([...new Set(registryFields)].sort(), [...cardFacts, 'shopPsa9', 'popSurge'].sort(),
  'cover every published warning type, including popSurge evidence for supplyPressure');

// Follow card arrays in the published digest independently of the renderer markers.
const dataLists = {
  profiles:null, // Plan sections, each of which contains its own card arrays.
  'profiles[].candidates':'candidates',
  'profiles[].gained':'gained',
  'profiles[].challenge.candidates':'challenge',
  'profiles[].lost':'lost',
  'profiles[].entry.recentDepartures':'recent',
  'storeSheet.rows':['store-near','store-far'],
  'storeSheet.left':'store-left',
  'storeSheet.hold.cards':null, // Only the morning order; each card is drawn from its current row.
  'storeSheet.joined':['headline-gained','headline-returned'],
  // The headline only explains why these candidates are not on the sheet; their own candidate rows carry the warnings.
  'storeSheet.missing':null,
  'aiPicks.picks':'ai-picks',
  'aiPicks.waits':'ai-picks', // Waits are only shown if the sheet cap puts them in recommendations.
  newPackWatch:'new-pack',
  'bottomWatch.cards':'bottom-watch',
  'ceilingWatch.cards':'ceiling-watch',
  challengeBaseline:null, // Plan sections used to compare challenge counts.
  'challengeBaseline[].challenge.candidates':null, // Saved IDs for tomorrow's comparison.
};
function checkCardArrays(value, location = '', unknown = null) {
  if (Array.isArray(value)) {
    if (value.some(row => row && typeof row.id === 'string')) {
      if (unknown && !Object.hasOwn(dataLists,location)) return unknown.push(location);
      assert.ok(Object.hasOwn(dataLists,location), 'classify the new digest card array: ' + location);
      for (const list of [dataLists[location]].flat().filter(Boolean)) assert.ok(Object.hasOwn(parity.lists,list), list);
    }
    value.forEach(row => checkCardArrays(row,location + '[]',unknown));
  } else if (value && typeof value === 'object') {
    for (const [key,child] of Object.entries(value)) checkCardArrays(child,location ? location + '.' + key : key,unknown);
  }
}
// A list can receive its first card from today's data. A pull request must then classify it, but a scheduled
// update only reports it: prices must not stop being published because of a display list (12-24).
function checkPublished(digest, env = process.env, log = console.log) {
  const unknown = env.GITHUB_ACTIONS && env.GITHUB_EVENT_NAME !== 'pull_request' ? [] : null;
  checkCardArrays(digest, '', unknown);
  for (const location of unknown || []) log('::warning::classify the new digest card array: ' + location);
  return unknown;
}
checkPublished(require('../data/daily-digest.json'));
const newList = {storeSheet:{rows:[{id:'pk-1'}], brandNew:[{id:'pk-1'}]}};
assert.throws(() => checkPublished(newList,{}), /storeSheet\.brandNew/);
assert.throws(() => checkPublished(newList,{GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'pull_request'}), /storeSheet\.brandNew/);
assert.deepEqual(checkPublished(newList,{GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'schedule'}, () => {}), ['storeSheet.brandNew']);

// A new row template must use cardRowAttrs or deliberately identify its non-card output here.
// The fixture independently checks which actual rows use each marker.
const nonCardRows = [
  'group.names.map(function(name,i)', // return timing by plan
  '<b>相場</b>', '<b>マイ条件</b>', '<b>追加 ', '<b>新しいパック</b>', '赤字の注意</b>', '<b>確認</b>', 'id="no-warning-line"',
  'a.mix&&c.p', '：今週 ', 'items.map(function(t)', '手持ちはまだありません',
  'vc==null', '<th scope="col">出し方',
  '<th scope="col">条件', 'esc(row[0])', // the conditions that select the sheet
  '<b>買うとき</b>', '<b>買ったカード</b>', 'esc(c.name)+\'</b>：\'+c.n', '<b>分け方</b>', // how to submit
  '<th scope="col">提出の合計', 'esc(r.name)+\'</th>\'+r.cells', // losses by the number of cards
  'class="sheet-gone"', // a morning card that dropped out: it says not to buy, so no buying caution applies
];
// Scan all literal li/tr openings, including those embedded in longer templates.
const rowTemplates = renderScript.split(/\r?\n/).flatMap(line => [...line.matchAll(/<(?:li|tr)(?=[\s'"+>$\x60])/g)]
  .map(match => ({line, tail:line.slice(match.index)})));
for (const {line, tail} of rowTemplates) {
  const row = tail.split(/<\/(?:li|tr)>/)[0];
  assert.ok(row.includes('cardRowAttrs(') || nonCardRows.some(pattern =>
    row.includes(pattern) || pattern === 'items.map(function(t)' && line.includes(pattern)),
  'Classify the new digest row in the warning matrix: ' + line.trim());
}
assert.equal(rowTemplates.filter(({tail}) => !tail.split(/<\/(?:li|tr)>/)[0].includes('cardRowAttrs(')).length,
  nonCardRows.length, 'the source and non-card row exemptions must agree');
// Only the store fold's aggregate count uses an inline warning chip outside warningChip().
assert.deepEqual(renderScript.match(/class="chip (?:warn|check)[^"]*">[^<']*/g),
  ['class="chip check">うち注意つき '], 'register new warning chips in the matrix and use warningChip');
// A warning missing from MARK_ORDER would always be plain text. These are shown outside fewMarks and stay marks.
const markOrder = [...renderScript.match(/var MARK_ORDER=\[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map(match => match[1]).filter(id => id !== 'status');
assert.deepEqual([...markOrder, 'aboveCap', 'aiDecline', 'watchNoCap', 'watchGap', 'departureNarrow', 'holdingLoss', 'holdingReview'].sort(),
  Object.keys(parity.warnings).sort(), 'rank every warning in MARK_ORDER');
for (const [,id] of renderScript.matchAll(/warningChip\('(\w+)'/g)) {
  assert.ok(Object.hasOwn(parity.warnings,id), 'register the warning ' + id);
}

const id = 'pk-1', name = '警告テストカード', at = '2026-12-21T02:06:03.460Z';
const profileUrl = plan => 'https://example.invalid/?psaPlan=' + plan;
const row = {id, name, buy:12000, cap:11000, store:'店', priceAt:at, boundary:true, psa9LossWarning:60};
const departure = {id, name, reasons:['利益条件'], narrow:true, causes:[{kind:'buy', before:11900, after:12000, pct:0.8}]};
const evidence = {source:'店', price:12000, observedAt:at};
const ceilingTitle = '91日安値から+22%・14日の幅3%・出品 8→14・取引 30日 12→6';
const flags = {crossSource:[10000,12000], sell:{stockDays:70, warning:'在庫の根拠'}, shopPsa9:7000,
  lowRate:['SM・ポケモン',0.6,15], popSurge:{pct30:9,span:30,increase:240,trades30:100,monthlyIncrease:240,monthlyGrowthRate:8},
  psa9NearPsa10:93, psa9Jump:[9000,14000], ceiling:ceilingTitle};

function render(digest, sale) {
  const elements = Object.fromEntries(['meta','list','holdings-list','holdings-market','holdings-retry'].map(key => [key, {}]));
  const context = {URL, document:{getElementById:key => elements[key]}, fetch:() => assert.fail('network in warning test')};
  const page = vm.runInNewContext(renderScript + '\nreturn {tones:CARD_WARNING_TONES, show:function(d,h,m){holdings=h;holdingsData=m;renderDigest(d);}};})()', context);
  assert.deepEqual(Object.keys(page.tones).sort(), Object.keys(parity.warnings).sort());
  page.show(digest, [{id,name,buy:12000,count:1}], {auditAt:at, fees:[2000,2000], reasons:[], sets:[[]],
    cards:{[id]:[[sale,8000,1,0],null]}});
  return elements.list.innerHTML + elements['holdings-list'].innerHTML;
}

function fixture(variant) {
  const stock = variant === 'stock', far = variant.startsWith('far'), noLimit = variant.endsWith('no-limit');
  const oneShop = variant === 'one-shop';
  const purchaseRow = {...row, stockWatch:stock};
  const plan = {plan:'value', label:'バリュー', cap:20000, buy:12000,
    limits:{stress:noLimit?null:10000}, psa9LossWarning:55, singleSource:evidence};
  const warnings = {...flags};
  if (far) delete warnings.sell;
  return {date:at.slice(0,10), auditAt:at, generatedAt:at, cardWarnings:{[id]:warnings}, lowAsks:{[id]:[9000,10]},
    profiles:[
      {id:'user-priority', name:'プライオリティ', url:profileUrl('priority'), count:0, candidates:[], lost:[departure],
        challenge:{count:1, candidates:[{...purchaseRow,eye:true}], gained:[name]}},
      {id:'user-value', name:'バリュー', url:profileUrl('value'), count:1, gained:[{...purchaseRow}], entry:{pendingCount:0,recentDepartures:[{...departure}]},
        challenge:{count:0, candidates:[], lost:[name]}},
      {id:'formal-value', name:'正式条件・バリュー', url:profileUrl('value'), count:1, candidates:[{...purchaseRow}]},
    ],
    challengeBaseline:[{id:'user-value',challenge:{candidates:[{id,name}]}},{id:'user-priority',challenge:{candidates:[]}}],
    marketCandidateHistory:stock ? [{date:'2026-12-18',ids:{'user-value':[id]}}] : [],
    storeSheet:{missing:[{id, name, profile:'user-value', line:5500, minimumBuy:5934, reason:'below-minimum'}],
      rows:[{...row, buy:stock||oneShop?null:12000, cap:noLimit||oneShop?null:20000, psa10:100000, reach:!far,
      caution:far?0:14000, limits:plan.limits, plans:[plan], singleSource:evidence,
      risks:['サイト判定は見送り','条件から外れかけ（境目）']}]},
    aiPicks:{picks:[{...row, plan:'value', group:'up', groupLabel:'値上がり後', rate:0.6}]},
    newPackWatch:[{id, name, psa10:20000, sold:'2026-12-20', offer:null, shops:3, buyback:20000, change:0, graded:[900,1000,'2026-12-20'],
      plans:[{plan:'value',label:'バリュー',line:10000,profit:5000,annual:150,miss:-6000,buy:false}]}],
    bottomWatch:{cards:[{...row, cap:stock?null:11000, buy:null, referenceBuy:12000, count:4, plan:'バリュー'}]},
    ceilingWatch:{cards:[{id, name, psa10:12300, risePct:22}]},
  };
}

const observed = Object.fromEntries(Object.keys(parity.lists).map(list => [list,new Set()]));
for (const variant of ['near','stock','near-no-limit','far','far-no-limit','one-shop','left']) {
  const digest = fixture(variant);
  if (variant === 'left') digest.storeSheet = {rows:[{id:'pk-other',name:'ほか',plans:[],limits:{}}], left:[{id, name, at, plan:'value', label:'バリュー', why:'理由',
    plans:[{plan:'value',label:'バリュー',line:10000,minimumBuy:5000,psa9Loss:'買値の55%の損'}], price:12000, store:'店A'}]};
  checkCardArrays(digest);
  const html = render(digest, variant === 'stock' ? null : 10000);
  const seen = [];
  for (const match of html.matchAll(/<(li|span)\b[^>]*data-card-list="([^"]+)" data-card-id="([^"]+)"[^>]*>/g)) {
    const [open,tag,list,card] = match;
    if (card === 'pk-other') continue;
    const rest = html.slice(match.index + open.length);
    const body = tag === 'li' ? rest.split('</li>', 1)[0]
      : rest.match(/^(?:<span\b[^>]*>[^<]*<\/span>|(?!<\/span>)[\s\S])*/)[0];
    assert.equal(card, id);
    assert.ok(Object.hasOwn(parity.lists,list), 'unlisted card renderer: ' + list);
    assert.equal(tag, list.startsWith('headline-') || ['challenge-gained','challenge-lost'].includes(list) ? 'span' : 'li');
    assert.equal((body.match(/class="check-toggle"/g)||[]).length, list.startsWith('store-') || list === 'new-pack' ? 1 : 0, list); // new-pack: owner 2027-01-01
    seen.push(list);
    // The low listing is plain text wherever the profit is used to decide a purchase.
    assert.equal(body.includes('PSA10 の一番安い出品は ¥9,000（相場より10%安い）'),
      list.startsWith('store-') || ['candidates','gained','challenge','ai-picks'].includes(list), list + ' low listing');
    // Owner 12-23: at most three coloured marks per card, however many warnings apply; the rest are plain text or folded.
    if (tag === 'li') {
      const marks = [...body.replace(/<details[\s\S]*?<\/details>/g, '').matchAll(/class="chip([^"]*)"/g)].filter(([,classes]) => !/ plain\b/.test(classes));
      assert.ok(marks.length <= 3, variant + ' ' + list + ': ' + marks.length + ' coloured marks');
    }
    const chips = new Set();
    for (const [,tone,key,label] of body.matchAll(/<span class="chip (check|warn)(?: [^"]*)?"([^>]*)>([^<]*)<\/span>/g)) {
      const warning = key.match(/data-card-warning="([^"]+)"/)?.[1];
      assert.ok(Object.hasOwn(parity.warnings,warning), list + ': unregistered warning ' + label);
      assert.ok(parity.lists[list].includes(warning), list + ': warning outside its scope ' + warning);
      assert.equal(tone, parity.warnings[warning][0], list + '/' + warning + ' colour');
      assert.match(label, parity.warnings[warning][1], list + '/' + warning + ' text');
      if (warning === 'ceiling') assert.ok(key.includes('title="' + ceilingTitle + '"'), list + '/ceiling values');
      assert.ok(!chips.has(warning), list + ': duplicate ' + warning);
      chips.add(warning);
      observed[list].add(warning);
    }
    const shared = list === 'store-far' ? cardFacts.filter(key => key !== 'sell')
      : variant.startsWith('far') ? cardFacts.filter(key => key !== 'sell') : cardFacts;
    for (const key of [...shared, ...atBuy].filter(key => parity.lists[list].includes(key))) {
      assert.ok(chips.has(key), variant + ' ' + list + '/' + key + ' missing');
    }
  }
  // An AI pick needs its row on the sheet.
  assert.deepEqual(seen.sort(), [...(variant === 'left' ? [] : ['ai-picks']),'bottom-watch','ceiling-watch','candidates','challenge','challenge-gained','challenge-lost','gained','headline-lost',
    variant === 'stock' ? 'headline-returned' : 'headline-gained','holdings','lost','new-pack','recent',
    ...(variant === 'stock' ? [] : ['headline-holdings']),
    variant === 'left' ? 'store-left' : variant.startsWith('far') ? 'store-far' : 'store-near'].sort(), variant + ' row coverage');
}
const supplyCases = [
  ['普通', 8, 495, 59, false, ''],
  ['普通', 16, 47, 12, false, ''],
  ['普通', 0, 0, 12, false, ''],
  ['普通', 8, 495, 59, true, '増えすぎ'],
  ['高い', 8, 460, 100, false, '増加'],
  ['高い', 8, 495, 59, false, '増えすぎ'],
  ['高い', 15.99, 99, 10, false, '増加'],
  ['高い', 16, 99, 10, false, '増えすぎ'],
  ['高い', 8, 100, 17, false, '増加'],
  ['高い', 8, 102, 17, false, '増えすぎ'],
  ['低い', 1, 4, 12, true, '増加'],
  ['低い', 0.5, 4, 12, false, 'ゆるやか'],
  ['低い', 0.49, 4, 12, false, '横ばい'],
  ['低い', 0, -1, 12, true, ''],
  ['未判定', null, null, 12, false, ''],
];
for (const variant of ['near', 'far']) {
  for (const [level, rate, increase, trades30, surge, label] of supplyCases) {
    const d = fixture(variant);
    const regular = {...row, id:'own-candidate'};
    d.profiles.push({id:'user-standard', url:profileUrl('standard'), count:1, candidates:[regular]});
    const days = variant === 'far' ? 7 : 30, span = days === 7 ? 6 : 24;
    d.cardWarnings[id].supplyPressure = {level, source:'GemRate', days, span, increase,
      trades30, monthlyIncrease:increase, monthlyGrowthRate:rate};
    if (!surge) delete d.cardWarnings[id].popSurge;
    d.cardWarnings[regular.id] = d.cardWarnings[id];
    const tip = `GemRate ${days}日（${span}日間の実測）でPSA10 +${increase}枚（月+${rate}%）・30日取引 ${trades30}件`;
    const covered = new Set();
    for (const [, list, card, body] of render(d, 10000).matchAll(/<li\b[^>]*data-card-list="([^"]+)" data-card-id="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)) {
      const caution = label === '増加' || label === '増えすぎ';
      const good = ['ゆるやか','横ばい'].includes(label);
      const own = ['challenge','gained','new-pack','store-' + variant].includes(list) || card === regular.id;
      const expected = (caution && parity.lists[list].includes('supplyPressure')) || (good && own);
      const chips = [...body.matchAll(/<span class="chip ([^"]+)"[^>]* title="([^"]*)">(✓ )?PSA10の枚数 (?:増え方(?=ゆるやか))?(増えすぎ|増加|ゆるやか|横ばい)<\/span>/g)];
      assert.equal(chips.length, Number(expected), [list, level, rate, increase, trades30, surge, label].join('/'));
      if (expected) {
        const [, tone, title, tick, text] = chips[0];
        assert.equal(text, label);
        assert.equal(title, tip);
        assert.equal(tone.replace(/ plain$/, ''), label === '増えすぎ' ? 'check supply-strong' : caution ? 'check' : 'good');
        assert.equal(Boolean(tick), good);
      }
      if (own) covered.add(list);
    }
    assert.deepEqual([...covered].sort(), ['candidates','challenge','gained','new-pack','store-' + variant]);
  }
}
for (const [list, warnings] of Object.entries(parity.lists)) {
  assert.deepEqual([...observed[list]].sort(), [...warnings].sort(), list + ' warning coverage');
}

const ceilingFixture = fixture('near');
const ceilingHtml = render(ceilingFixture, 10000);
assert.match(ceilingHtml, /href="#bottom-watch"[^>]*>底値圏<\/a><a href="#ceiling-watch">天井圏<\/a>/);
const ceilingSection = ceilingHtml.split('<section id="ceiling-watch">')[1].split('</section>')[0];
assert.match(ceilingSection, /^<details class="formal"><summary>天井圏ウォッチ（参考） 1枚<\/summary>/);
assert.ok(ceilingSection.includes('card=' + id) && ceilingSection.includes('¥12,300'));
assert.ok(ceilingSection.includes('<span>' + ceilingTitle + '</span>'));
const frozenNote = '元サイトの更新停止中';
ceilingFixture.ceilingWatch = {frozenNote};
delete ceilingFixture.cardWarnings[id].ceiling;
const frozenSection = render(ceilingFixture, 10000).split('<section id="ceiling-watch">')[1].split('</section>')[0];
assert.ok(frozenSection.includes('<p class="reason">' + frozenNote + '</p>'));
assert.ok(!frozenSection.includes('data-card-list='));

// Distinct IDs catch a registry accidentally seeded from candidates, even when render parity passes.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-warning-parity-'));
try {
  fs.mkdirSync(path.join(root,'data'));
  const distinct = fixture('near');
  const arrays = [distinct.profiles[0].challenge.candidates, distinct.profiles[0].lost,
    distinct.profiles[1].gained, distinct.profiles[1].entry.recentDepartures,
    distinct.storeSheet.rows, distinct.aiPicks.picks, distinct.bottomWatch.cards, distinct.profiles[2].candidates];
  const ids = arrays.map(([card], i) => { card.id = 'card-' + i; return card.id; });
  distinct.storeSheet.rows[0].plans[0].psa9LossWarning = undefined;
  const shop = distinct.storeSheet.rows[0], watch = distinct.bottomWatch.cards[0];
  fs.writeFileSync(path.join(root,'data/psa10-cross-source.json'), JSON.stringify({input:'live',
    date:distinct.date, fetch:{status:'success'}, cards:[...ids,'unlisted'].map(id => ({id,mintorePrice:10000,psaIndexPrice:12000}))}));
  // The same sale net produces a different loss at the stress line and the watch reference buy.
  delete watch.psa9LossWarning;
  const supplyPressure = {level:'高い', source:'GemRate', days:30, increase:24, trades30:12};
  addWarningRegistry(root, distinct, Date.parse(at), {personal:[{id:'user-value',url:profileUrl('value'),
    plan:{fee:2000}, warningPsa9Net:{[shop.id]:7000,[watch.id]:7000}, supplyByCard:{[shop.id]:supplyPressure}}]});
  assert.deepEqual(Object.keys(distinct.cardWarnings), ids);
  for (const warning of Object.values(distinct.cardWarnings)) assert.deepEqual(warning.crossSource, [10000,12000]);
  assert.equal(shop.plans[0].psa9LossWarning, 50);
  assert.deepEqual(distinct.cardWarnings[shop.id].supplyPressure, supplyPressure);
  assert.equal(watch.psa9LossWarning, 58.3);
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
console.log('digest warning parity passed');
