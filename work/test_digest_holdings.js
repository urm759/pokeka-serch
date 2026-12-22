const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { load } = require('./audit_search_profit_consistency');
const { minimumAtPrice } = require('./build_daily_digest');
const { profiles, reasonKind } = require('./digest_holdings');
const definitions = require('./digest-user-profiles.json');
const digest = require('../data/daily-digest.json');
const published = require('../data/holdings-economics.json');
const index = require('../data/holdings-card-index.json');
const html = fs.readFileSync(require.resolve('../digest.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1].replace(/\}\)\(\);\s*$/, `
  globalThis.held = {holdingResult, heldProfit};
})();`);
const key = 'pokeka-digest-holdings';
const dataUrl = './data/holdings-economics.json';
const indexUrl = './data/holdings-card-index.json';
const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const at = digest.auditAt;

assert.equal(published.auditAt, at);
assert.match(html, /id="holdings">\s*<details class="formal"><summary>手持ちの見直し/);
// Sell-side problems mean the held card itself got worse.
for (const reason of ['買取出口データ不足・フリマへの自動切替なし', '単体資金効率算出不可・中央値の価格対立・仕様照合保留', '75日買取倍率・下限未達',
  '全体平均買取倍率・未取得／古値／比較根拠不足', 'フリマ代替の手取り倍率・75日下限未達', 'PSA9価格が古い・日時不正',
  '単体資金効率算出不可・買取出口データ不足・フリマへの自動切替なし／購入価格条件・期限超過・再確認待ち']) {
  assert.equal(reasonKind(reason), 'e', reason);
}
// Price-dependent reasons were judged at the shop's current price (app.js STORE_WIDE_PRICE_REASONS and the
// purchase decision there); the held card is shown at the owner's own price instead.
for (const reason of ['利益条件', '購入判定の期待利益未達', '購入判定のROI未達', '国内PSA9比率', '下落に弱い（耐えられる下落 12.8% ＜ 基準 17.8%）',
  '単体年換算資金効率条件', '現在買える状態A価格範囲', '購入価格範囲外', '在庫なし', 'プリセット条件', '購入価格条件・期限超過・再確認待ち',
  '単体資金効率算出不可・新鮮な独立2店舗の中央値根拠不足']) {
  assert.equal(reasonKind(reason), 'b', reason);
}

function checkPublishedProfit(heldProfit) {
  for (const [plan, id] of profiles.entries()) {
    const url = new URL(definitions.find(p => p.id === id).url);
    url.searchParams.delete('listingCurrentMax');
    url.searchParams.set('challenge', '1');
    const api = load(app, at, {url: url.href});
    const rows = Object.entries(published.cards);
    const samples = new Set([0, 1, 3].flatMap(exit => rows.filter(([, p]) => p[plan]?.[2] === exit).slice(0, 3).map(([id]) => id)));
    const cards = api.prepareCalculatedCards(api.state.cards.filter(card => samples.has(card.id)));
    assert(cards.length >= 6, 'samples cover available and unavailable exits');
    assert.equal(published.fees[plan], api.state.fee);
    for (const card of cards) {
      const [sale, psa9Net] = published.cards[card.id][plan];
      const atPrice = minimumAtPrice(api, card);
      for (const buy of [1, 10000, 23456, 91234, 1000000]) {
        assert.equal(heldProfit(sale, buy, api.state.fee), atPrice(buy).search.profit, `${id} ${card.id} at ${buy}`);
        const psa9 = api.psa9LossReference(card, buy).line.match(/^PSA9 なら 約([+−]?)([\d,]+)円/);
        const loss = heldProfit(psa9Net, buy, api.state.fee);
        if (!psa9) assert.equal(loss, null);
        else assert.deepEqual([loss < 0 ? '−' : loss > 0 ? '+' : '', Math.round(Math.abs(loss))],
          [psa9[1], Number(psa9[2].replaceAll(',', ''))]);
      }
    }
  }
}

const heldIndex = {version: 1, cards: [['loss','ピカチュウ [M-P 020]','M-P 020']]};
const example = {version: 1, auditAt: at, fees: [100, 50], reasons: [['75日買取倍率・下限未達','e'], ['在庫なし','b']],
  sets: [[], [0], [1]], cards: {
    loss: [[1100, 500, 3, 0], [950, 500, 1, 0]],
    review: [[1600, 500, 3, 1], [1450, 500, 1, 1]],
    stock: [[1600, 500, 3, 2], [1450, 500, 1, 2]],
    candidate: [[1600, 500, 3, 0], [1450, 500, 1, 1]],
  }, sell: {asOf: '2026-12-22', shops: ['店A'], cards: {review: [25, 0, null, 40, 0, 55000, 1200], stock: [null, null, 6, null]}}};
const gained = {id:'pk-1', name:'追加カード'};
const savedDigest = {auditAt: at, generatedAt: at, profiles: [
  {id:'user-priority', name:'プライオリティ', count:2, candidates:[{id:'candidate',name:'条件内カード'},gained], gained:[gained]},
]};
function element(){return {innerHTML:'', value:'', handlers:{}, addEventListener(event, fn){this.handlers[event]=fn;}, focus(){}, select(){}};}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function open(storage = new Map(), market = example) {
  const requests = [], timers = [];
  const elements = Object.fromEntries(['list', 'meta', 'offline-banner','headline','holdings',
    ...['form','query','card','buy','count','json','message','list','market','retry','export','import'].map(name => 'holdings-'+name)
  ].map(id => [id,element()]));
  elements['holdings-form'].reset = () => {elements['holdings-query'].value='';};
  const context = {
    URL, document: {getElementById: id => elements[id]},
    localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value)},
    fetch: async (url, options) => {
      requests.push([url, options]);
      if (url.startsWith('./data/daily-digest.json?')) return {ok:true, json: async () => savedDigest};
      assert([dataUrl,indexUrl].includes(url));
      assert(!options?.method && !options?.body);
      return {ok:true, json: async () => url===dataUrl ? market : heldIndex};
    },
    setTimeout: fn => timers.push(fn),
  };
  vm.runInNewContext(script,context);
  await tick();
  const holdings = name => elements['holdings-'+name];
  return {requests,holdings,held:context.held,headline:elements.headline, initial:elements.list.innerHTML,
    flush:async () => {timers.splice(0).forEach(fn=>fn());await tick();}};
}

(async () => {
  const storage = new Map();
  const page = await open(storage);
  const {holdings, headline} = page;
  await page.flush();
  assert.equal(page.requests.length,1, 'no holdings requests after startup with an empty list');
  assert.doesNotMatch(headline.outerHTML, /手持ち/);
  holdings('query').value = 'ｍ－ｐ ０２０';
  await holdings('query').handlers.input();
  assert.match(holdings('card').innerHTML, /ピカチュウ/);
  assert.equal(holdings('card').value,'loss');
  assert.deepEqual(page.requests.slice(1).map(([url])=>url),[indexUrl]);
  holdings('buy').value = '1200';
  holdings('count').value = '2';
  holdings('form').handlers.submit({preventDefault(){}});
  assert.deepEqual([...storage],[[key,JSON.stringify([{id:'loss',name:heldIndex.cards[0][1],buy:1200,count:2}])]]);
  assert.equal(page.requests.length,2, 'saving schedules the market request off the render path');
  await page.flush();
  assert.match(holdings('list').innerHTML, /chip warn" data-card-warning="holdingLoss">赤字の見込み.*期待利益 <b>−¥200<\/b>／枚・2枚で −¥400.*PSA9 なら <b>−¥800/);
  assert.match(headline.outerHTML, /⚠ 赤字の注意<\/b> 手持ち ピカチュウ .*2枚/);
  assert.match(headline.outerHTML, /data-card-list="headline-gained" data-card-id="pk-1"/);
  assert.doesNotMatch(headline.outerHTML + holdings('list').innerHTML, /check-toggle|is-checked/);
  assert.doesNotMatch(headline.outerHTML, /id="no-warning-line"/);
  holdings('export').handlers.click();
  const second = await open(new Map([[key,holdings('json').value]]));
  assert.equal(second.requests.length,1, 'stored holdings still render the digest before requesting economics');
  assert.doesNotMatch(second.initial, /赤字の注意.*手持ち/);
  await second.flush();
  assert.match(second.headline.outerHTML,/赤字の注意.*手持ち/);
  assert.deepEqual(second.requests.slice(1).map(([url])=>url),[dataUrl], 'restoring holdings does not request the search index');

  const rows = ['review','stock','candidate'].map(id=>({id,name:id,buy:1000,count:3}));
  holdings('json').value=JSON.stringify(rows);
  holdings('import').handlers.click();
  assert.deepEqual(JSON.parse(storage.get(key)),rows);
  assert.match(holdings('list').innerHTML,/chip check" data-card-warning="holdingReview">見直し/);
  assert.match(holdings('list').innerHTML,/chip info">買う側の都合で外れただけ/);
  assert.match(holdings('list').innerHTML,/chip info">条件内/);
  assert.match(holdings('list').innerHTML,/PSA10 で売るなら：早めに（30日で\+25%・60日の高値・出品が14日で\+40%） ／ 買取 店A ¥55,000（フリマより手取り 約\+¥1,200）/);
  assert.equal((holdings('list').innerHTML.match(/PSA10 で売るなら/g)||[]).length,1,'one sign alone is not shown');
  assert.match(headline.outerHTML,/<b>確認<\/b> 手持ち 3枚 見直し/);
  assert.doesNotMatch(headline.outerHTML,/<b>⚠ 赤字の注意/);
  holdings('json').value='[{"id":"bad","name":"bad","buy":1000,"count":0}]';
  holdings('import').handlers.click();
  assert.deepEqual(JSON.parse(storage.get(key)),rows,'invalid imports leave the saved list intact');
  holdings('list').handlers.click({target:{closest:()=>({dataset:{removeHolding:'0'}})}});
  assert.deepEqual(JSON.parse(storage.get(key)),rows.slice(1));
  holdings('json').value='[]';
  holdings('import').handlers.click();
  assert.doesNotMatch(headline.outerHTML,/手持ち|<b>⚠ 赤字の注意/);
  assert.match(headline.outerHTML,/<b>注意<\/b> なし/);

  const unavailable=await open(new Map([[key,JSON.stringify(rows)]]),{...example,auditAt:'old'});
  await unavailable.flush();
  assert.match(unavailable.holdings('market').textContent,/相場データが読めません/);
  assert.doesNotMatch(unavailable.headline.outerHTML,/手持ち/);
  assert.match(holdings('list').innerHTML,/手持ちはまだありません/);
  const zero=page.held.holdingResult({id:'loss',buy:1000},example,[new Set(),new Set()]);
  assert.equal(zero.plan.profit,0);
  assert.equal(zero.tone,'info');
  // Only the shown (best) plan's reasons decide the mark.
  const mixed=page.held.holdingResult({id:'mixed',buy:1000},{...example,cards:{mixed:[[1600,500,3,2],[1450,500,1,1]]}},[new Set(),new Set()]);
  assert.deepEqual([mixed.plan.name,mixed.tone,mixed.label],[mixed.plans[0].name,'info','買う側の都合で外れただけ']);
  assert(index.cards.length>0);
  for (const file of [dataUrl,indexUrl]) assert(require('../data/ui/manifest.json').hashes[file.slice(2)]);
  const addedBytes = [dataUrl,indexUrl].reduce((sum,file)=>sum+fs.statSync(require.resolve('../'+file)).size,0);
  assert(require('../data/performance-guard.json').startupBytes+addedBytes < require('../data/performance-budgets.json').maximum.startupBytes);
  checkPublishedProfit(page.held.heldProfit);
  console.log('PASS holdings profit and PSA9 parity, states, headline, local storage, JSON, search and deferred requests');
})().catch(error=>{console.error(error);process.exitCode=1;});
