const assert=require('node:assert/strict'),{parse}=require('./hareruya_single_response');
const url='https://www.hareruya2.com/products/123',product={ '@type':'Product',name:'ピカチュウ&イーブイ(SAR)',url,
  offers:[{price:10000,priceCurrency:'JPY',url:url+'?variant=4',availability:'https://schema.org/InStock'}]};
const html=(p=product,stock='在庫3',extra='')=>`<section id="MainProduct-test"><h1>ピカチュウ&amp;イーブイ(SAR)</h1><p id="Inventory-test">${stock}</p><script type="application/ld+json">${JSON.stringify(p)}</script>${extra}</section>`;
assert.deepEqual(parse(html(),url),{product:{title:product.name},quote:{price:10000,stock:3,available:true}});
assert.equal(parse(html({...product,offers:[...product.offers,...product.offers]}),url),null);
for(const change of [{priceCurrency:'USD'},{price:null},{price:true},{price:0},{url:'https://evil.test/products/123'},{url:url+'4'},{availability:'https://schema.org/PreOrder'}])
  assert.equal(parse(html({...product,offers:[{...product.offers[0],...change}]}),url),null);
assert.equal(parse(html(product,'在庫0'),url),null);
assert.equal(parse(html(product,'残りわずか'),url),null);
assert.equal(parse(html(product,'在庫3').replace('Inventory-test','Inventory-other'),url),null);
assert.equal(parse(html({...product,url:url+'4'}),url),null);
assert.equal(parse(html(product,'在庫3').replace('<h1>','<h2>').replace('</h1>','</h2>'),url),null);
assert.equal(parse(html(product,'在庫3',`<script type="application/ld+json">${JSON.stringify(product)}</script>`),url),null);
const out={...product,offers:[{...product.offers[0],availability:'https://schema.org/OutOfStock'}]};
assert.equal(parse(html(out,'在庫0'),url).quote.available,false);
const updater=require('node:fs').readFileSync(require('node:path').join(__dirname,'refresh_candidate_shops.js'),'utf8');
assert(updater.includes('single&&exactIdentity(card,single.product)'));
assert(updater.includes('shopifyQuote(product, stockHtml, url)'),'unsupported pages keep existing strict Ajax path');
console.log('PASS single normal response: exact product/JPY/one offer/current quantity; fallback retains identity and access guards');

// 状態A-D as choices on one page (2026-12-07～): only 状態A's own price and availability may be recorded.
{
  const check=require('node:assert/strict'),shop=require('./update_hareruya2_stock.js'),{shopifyQuote}=require('./refresh_candidate_shops.js'),condition=require('./hareruya2_condition.js');
  const choice=(title,price,available)=>({title,price,available});
  const four=(a=true,b=false)=>[choice('状態A',1700000,a),choice('状態B',1360000,b),choice('状態C',1020000,false),choice('状態D',340000,false)];
  check.deepEqual(shopifyQuote({variants:four()},null,'url'),{price:17000,stock:null,available:true});
  check.deepEqual(shopifyQuote({variants:four().reverse()},null,'url'),{price:17000,stock:null,available:true},'order of the choices does not matter');
  check.deepEqual(shopifyQuote({variants:four(false,true)},null,'url'),{price:17000,stock:0,available:false},'状態B in stock is not 状態A in stock');
  check.equal(shopifyQuote({variants:four().slice(1)},null,'url'),null,'without 状態A there is no price to record');
  check.equal(shopifyQuote({variants:[choice('状態A-',900000,true)]},null,'url'),null);
  check.equal(shop.productPrice({variants:[choice('状態D','3400',true),choice('状態A','17000',false)]}),17000);
  check.equal(shop.isAvailable({variants:[choice('状態D','3400',true),choice('状態A','17000',false)]}),false);
  check.equal(shop.productPrice({variants:[choice('Default Title','800',true)]}),800);
  const json=rows=>rows.map((v,i)=>'{"id":'+(i+1)+',"title":"'+v.title+'","option1":"'+v.title+'","featured_image":null,"available":'+v.available+',"options":["'+v.title+'"],"price":'+v.price+',"weight":3}').join(',');
  const html=rows=>'<h1>カード</h1><p id="Inventory-1">在庫 22</p><script>['+json(rows)+']</script>';
  const page=rows=>{const {valid,price,stock}=shop.parseProductPage(html(rows),'url');return {valid,price,stock};};
  check.deepEqual(page(four()),{valid:true,price:17000,stock:22});
  check.deepEqual(page([four(true,true)[1],four()[0]]),{valid:true,price:17000,stock:null},'the quantity shown belongs to 状態B');
  check.deepEqual(page(four(false,true)),{valid:true,price:17000,stock:0});
  check.equal(shop.parseProductPage('<h1>カード</h1><option>状態D</option>"price":340000 在庫 3','url').valid,false,'several conditions but 状態A not isolated');
  check.equal(shopifyQuote({variants:four()},html(four()),'url').stock,22);
  const at='2026-12-20T00:00:00.000Z',body=JSON.stringify({variants:four()}),sold=JSON.stringify({variants:four(false,true)});
  const entry=(cardId,price)=>({cardId,detailUrl:cardId,price,stock:5,available:true,observedAt:at});
  const catalog=[entry('d',3400),entry('sold',3400),entry('right',17000),entry('other',9999),entry('none',3400)];
  const summary={cards:Object.fromEntries(catalog.map(row=>[row.cardId,{hareruya2Price:row.price,stock:5,available:true,observedAt:at}]))};
  const saved={'d.js':{body,checkedAt:at},'sold.js':{body:sold,checkedAt:at},'right.js':{body,checkedAt:at},'other.js':{body,checkedAt:at}};
  check.deepEqual(condition.repairSaved(catalog,summary,saved).map(row=>row.id),['d','sold']);
  check.deepEqual(summary.cards.d,{hareruya2Price:17000,stock:5,available:true,observedAt:at},'the time stays that of the saved response');
  check.deepEqual([summary.cards.sold.hareruya2Price,summary.cards.sold.stock,summary.cards.sold.available],[17000,0,false]);
  check.deepEqual(catalog.map(row=>row.price),[17000,17000,17000,9999,3400]);
  check.equal(condition.repairSaved(catalog,summary,saved).length,0);
}

// Cards found by search: the shop answers in hundredths of a yen.
{
  const check=require('node:assert/strict'),shop=require('./update_hareruya2_stock.js'),condition=require('./hareruya2_condition.js');
  check.equal(shop.productPrice(condition.inYen({variants:[{title:'状態A',price:1800000},{title:'状態D',price:360000}]})),18000);
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'update_hareruya2_stock.js'),'utf8');
  check.match(source,/condition\.inYen\(await fetchJson\([^\n]*\.js`\)\)/);
  const at='2026-12-19T06:33:00.000Z',row=(cardId,more)=>({cardId,price:360000,stock:null,observedAt:at,...more});
  const catalog=[row('wrong'),row('new',{priceUnit:'yen'}),row('read',{stock:3}),row('listed'),row('later',{observedAt:'2026-12-20T06:33:00.000Z'})];
  const summary={cards:Object.fromEntries(catalog.map(r=>[r.cardId,{hareruya2Price:r.price}]))};
  const found=Object.fromEntries(['wrong','new','read','later'].map(id=>[id,{found:true,checkedAt:'2026-12-19T06:31:00.000Z'}]));
  check.deepEqual(condition.clearSearchPrices(catalog,summary,found).map(r=>r.id),['wrong']);
  check.equal(summary.cards.wrong.hareruya2Price,null);
  check.equal(summary.cards.read.hareruya2Price,360000);
  check.equal(condition.clearSearchPrices(catalog,summary,found).length,0);
}

// Many large gaps between two shops mean a misread page, and have to be reported.
{
  const check=require('node:assert/strict'),{issues}=require('./shop_price_sanity.js'),now=Date.parse('2026-12-24T00:00:00Z');
  const shops=(price,count,n=100,age=1)=>{const at=new Date(now-age*86400000).toISOString(),make=(key,value)=>({cards:Object.fromEntries(Array.from({length:n},(_,i)=>['c'+i,{[key]:value(i),observedAt:at}]))});
    return {hareruya2:make('hareruya2Price',i=>i<count?price:9000),torecacamp:make('torecacampPrice',()=>10000)};};
  const keys=(...args)=>issues(shops(...args),now).map(row=>row.key);
  check.deepEqual(keys(2000,12),['shop-price:gap:hareruya2']);
  check.deepEqual(keys(30000,12),['shop-price:gap:torecacamp']);
  check.deepEqual(keys(1000000,5),['shop-price:extreme']);
  check.deepEqual(keys(2000,5),[],'a few real gaps are normal');
  check.deepEqual(keys(2000,50,100,30),[],'old prices are not judged');
  check.deepEqual(keys(2000,20,20),[]);
  check(require('node:fs').readFileSync(require('node:path').join(__dirname,'watch_update_health.js'),'utf8').includes("require('./shop_price_sanity').issues("));
}
