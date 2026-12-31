const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {test} = require('node:test');
const {parse, indexCards, addPage, run, issues} = require('./update_daily_purchase_shops');
const access = require('./daily_shop_access');
const {SHOPS, adapterRefreshDue} = require('./update_shop_buybacks');
const {purchaseOfferUrl, candidateMedian} = require('../exploration-metrics');
const {load} = require('./audit_search_profit_consistency');
const {cardFacts} = require('./profile_candidate_evidence');
const {digestPurchase} = require('./build_daily_digest');

const at = '2026-12-20T04:00:00Z', now = Date.parse(at);
const card = {id:'one', name:'ミュウex SAR[SV2a 205/165]', language:'ja', setCode:'SV2a', model:'205/165', identityKey:'ja-one'};
const labo = (title = 'ミュウex【SAR】SV02A 205/165', price = '8,000', stock = 2) =>
  '<a href="https://www.c-labo-online.jp/product/1"><div class="list_item_data"><span class="goods_name">【ポケカ】' +
  title + '</span><span class="figure">' + price + '</span><p class="stock">在庫数' + stock + '枚</p></div></a>';
const fuku = (title = 'ミュウex(２０５／１６５)[SAR]【sv2a】', qty = 1) =>
  '<li class="product-list__item"><a class="title--name text-link" href="https://pokemon.fukufukutoreka.com/products/detail/2">' +
  title + '</a>' + (qty ? '<td class="table--price">￥7,000</td><span>/' + qty + '</span>' : '品切れ') + '</li>';
const blank = () => ({cards:{}, psa10:{}});
const shop = SHOPS.find(s => s.id === 'cardshop151-store');
const wait = async ms => assert.equal(ms, 6000);

test('unique pack and printed number, condition, stock, URL and grade separation', () => {
  const index = indexCards([card]), summary = blank();
  addPage(summary, index, parse('cardlabo', labo() + labo(undefined,'500',0) + labo(undefined,'9000')), at);
  assert.equal(summary.cards.one.price, 8000);
  assert.equal(summary.cards.one.stock, 2);
  assert.equal(summary.cards.one.observedAt, at);
  assert.equal(summary.cards.one.detailUrl, 'https://www.c-labo-online.jp/product/1');
  assert.equal(summary.cards.one.title, 'ミュウex【SAR】SV02A 205/165', 'the product name is kept');
  for (const id of ['cardlabo','fukufuku']) { // Same set and number, another card's name.
    const other = blank();
    addPage(other, index, parse(id, id === 'cardlabo' ? labo('ピカチュウex【SAR】SV02A 205/165') : fuku('ピカチュウex(205/165)[SAR]【sv2a】')), at);
    assert.deepEqual(other, blank());
  }
  const title = 'ミュウex(205/165)[SAR]【SV2a】';
  addPage(summary, index, parse('fukufuku', fuku(title,0) + fuku('【PSA10】' + title)), at);
  assert.equal(summary.psa10.one.price, 7000);
  assert.equal(summary.cards.one.price, 8000);
  for (const bad of ['【状態B】','状態Ａ－','状態C','エラー版','ミラー','未開封','プレイ用','傷あり','【PSA9】','【BGS10】','海外版']) {
    assert.equal(parse('fukufuku', fuku(bad + title)).length, 0, bad);
    assert.equal(parse('cardlabo', labo(bad + 'ミュウex【SAR】SV2A 205/165')).length, 0, bad);
  }
  for (const cards of [[card, {...card,id:'two'}], [{...card,setCode:'SV3'}], [{...card,model:'205/166'}],
    [{...card,language:'en'}], [{...card,identityReviewRequired:true}]]) {
    const held = blank();
    addPage(held, indexCards(cards), parse('fukufuku', fuku()), at);
    assert.deepEqual(held, blank());
  }
  const promo = indexCards([{...card, model:'001', setCode:'SV-P'}]);
  for (const row of [...parse('fukufuku', fuku('テスト(001/SV-P)【P】')), ...parse('cardlabo', labo('テスト【-】PROMO 001/SV-P'))])
    assert.equal(promo.get(row.key).id, card.id);
  assert.throws(() => parse('cardlabo', labo().replace('www.c-labo-online.jp','example.invalid')), /形式変更/);
});

test('fixed URL budgets, six seconds, no redirects and no next page after a block', async () => {
  for (const [id, size] of [['cardlabo',16], ['fukufuku',14], [shop.id,1]]) {
    const urls = [], waits = [];
    await access.readPages(id, () => {}, {wait:async ms => waits.push(ms), fetchImpl:async (url, options) => {
      assert.equal(options.redirect, 'manual');
      urls.push(url);
      return new Response('ok');
    }});
    assert.equal(urls.length, size);
    assert.equal(new Set(urls).size, size);
    assert.deepEqual(waits, Array(size-1).fill(6000));
    if (id === 'cardlabo') assert(urls.every(url => url.includes('available=1&sort=price-desc')));
    if (id === 'fukufuku') assert.equal(urls.filter(url => url.includes('name=PSA10')).length,2);
    for (const block of [403,429,503,302,'captcha','cf-chl','安全な接続を確認中']) {
      let calls = 0;
      await assert.rejects(access.readPages(id, () => assert.fail('blocked body'), {wait, fetchImpl:async () => {
        calls++;
        return typeof block === 'number' ? new Response('',{status:block}) : new Response(block);
      }}), /HTTP|ボット/);
      assert.equal(calls,1);
    }
  }
  assert.throws(() => access.pages('other'));
  await assert.rejects(access.readApi('https://cardshop151.com/admin',{fetchImpl:assert.fail}), /未承認/);
});

test('JST daily claim survives a failed publication and a manual rerun', async () => {
  const env = {GITHUB_ACTIONS:'true', GITHUB_RUN_ID:'1', GITHUB_REPOSITORY:'sample/test', GITHUB_REF:'refs/heads/main',
    GITHUB_SHA:'a'.repeat(40), GH_TOKEN:'fixture', GITHUB_EVENT_NAME:'workflow_dispatch'};
  const refs = new Set();
  const request = async (url, options) => {
    if (url.endsWith('/actions/runs/1')) return Response.json({id:1, event:env.GITHUB_EVENT_NAME, head_branch:'main'});
    if (options.method === 'POST') {
      const {ref, sha} = JSON.parse(options.body);
      if (refs.has(ref)) return new Response(null,{status:422});
      refs.add(ref);
      return Response.json({ref, object:{sha}},{status:201});
    }
    return Response.json({ref:'refs/' + url.split('/git/ref/')[1]});
  };
  for (const id of [shop.id,'cardlabo','fukufuku']) {
    assert(await access.claim(id,now,env,request));
    assert(!await access.claim(id,now+3600000,env,request));
    assert(await access.claim(id,Date.parse('2026-12-20T15:00:00Z'),env,request));
  }
  assert(!adapterRefreshDue(shop,{lastAttempt:at},now+3600000));
  assert(adapterRefreshDue(shop,{lastAttempt:at},now+86400000));
});

test('partial sales run preserves prior observations and reports the stop until recovery', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'daily-purchase-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  for (const dir of ['data','work']) fs.mkdirSync(path.join(root,dir));
  fs.writeFileSync(path.join(root,'data/pokemon-cards.json'),JSON.stringify([card]));
  const target = path.join(root,'data/cardlabo-stock-summary.json');
  let time = now, calls = 0;
  const options = {root, now:() => time, wait, claim:async () => true, fetchImpl:async () =>
    ++calls === 18 ? new Response('cf-chl') : new Response(labo())};
  assert.equal((await run('cardlabo',options)).pages,16);
  const before = JSON.parse(fs.readFileSync(target)).cards;
  time += 86400000;
  assert((await run('cardlabo',options)).held);
  assert.match(issues(root)[0].reason,/カードラボ.*ボット/);
  assert.deepEqual(JSON.parse(fs.readFileSync(target)).cards,before);
  assert.equal((await run('cardlabo',options)).status,'not-due');
  assert.equal(calls,18);
  time += 86400000;
  assert.equal((await run('cardlabo',options)).status,'success');
  assert.deepEqual(issues(root),[]);
  assert(!fs.readFileSync(target,'utf8').includes('<a'));
});

test('151 only accepts Japanese Pokemon PSA10 and counts once in mail exit and demand', async () => {
  const item = {genre:'ポケモンカード', type:'PSA10', id:1, name:'ミュウex', listNo:'205/165', displayPrice:45000};
  const result = await require('./cardshop151').fetchItems(shop, async url => {
    assert.equal(url,'https://cardshop151.com/api/items');
    return {mode:'live', items:[item,{...item,id:2,acceptStopped:true},{...item,type:'PSA9'},{...item,genre:'他'}]};
  },[card]);
  assert.equal(result.pages,1);
  assert.equal(result.items.length,2);
  assert.equal(result.items[0].verifiedCardId,card.id);
  assert.equal(result.items[0].fulfilment,'both');
  assert.equal(result.items[1].active,false);
  const rows = [shop, {id:'second',fulfilment:'mail'}].map((s,i) => ({shopId:s.id, fulfilment:s.fulfilment,
    ...require('../market-analysis').buybackMetrics({marketPrice:50000, buybackPrice:i ? 43000 : result.items[0].price,
      priceDate:at.slice(0,10), asOfDate:at.slice(0,10)})}));
  const exit = require('../decision-model').conservativeBuybackExit({rows, buybackStoreMode:'mail', currentPsa10Price:50000,
    assumptions:{hitRate:0.8,lowerGradePrice:10000}});
  assert.equal(exit.storeCount,2);
  assert.equal(exit.grossCurrent,44000);
  assert.equal(require('../market-analysis').evaluateStoreDemand({rows}).activeStores,2);
});

test('search and digest use the same product, leaving the full market and conflict evidence unchanged', () => {
  const api = load(fs.readFileSync(path.join(__dirname,'../app.js'),'utf8'),at);
  const raw = api.state.cards.find(c => c.id === 'pk-43864'), id = raw.id;
  Object.assign(api.state, {cardlaboStock:{}, fukufukuStock:{}, magiStock:{}, yuyuteiStock:{}, torecacampStock:{},
    cardrushStock:{[id]:{cardrushPrice:20000, stock:1, observedAt:at}},
    hareruya2Stock:{[id]:{hareruya2Price:22000, stock:1, observedAt:at}}});
  const calculate = () => api.prepareCalculatedCards([raw])[0];
  const before = calculate();
  for (const [key,html] of [['cardlabo',labo()],['fukufuku',fuku()]]) {
    const summary = blank();
    addPage(summary, indexCards([raw]), parse(key,html), at);
    api.state[key+'Stock'] = summary.cards;
  }
  const after = calculate();
  assert.deepEqual(after.priceAggregation,before.priceAggregation);
  assert.deepEqual(after.priceIntegrity,before.priceIntegrity);
  assert.deepEqual(candidateMedian(after,now),candidateMedian(before,now));
  assert.equal(after.currentStoreOffer.source,'福福トレカ通販');
  assert.equal(purchaseOfferUrl(after.currentStoreOffer),'https://pokemon.fukufukutoreka.com/products/detail/2');
  const metrics = cardFacts(api,after);
  assert.equal(digestPurchase({metrics}).buy,7000);
  assert.equal(metrics.purchase.url,after.currentStoreOffer.url);
  assert.equal(after.storePriceAudit.filter(r => r.purchaseEligible && !r.marketIncluded && ['カードラボ','福福トレカ通販'].includes(r.source)).length,2);
  api.state.fukufukuStock[id].stock = 0;
  assert.equal(purchaseOfferUrl(calculate().currentStoreOffer),'https://www.c-labo-online.jp/product/1');
  api.state.cardlaboStock[id].observedAt = '2026-12-17T00:00:00Z';
  assert.equal(calculate().currentStoreOffer.value,20000);
});
