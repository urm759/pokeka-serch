// シンソク PSA9 参考の取得・照合（12-16 承認）。手元の作り物のページだけで、外への通信はしない。
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const listing = require('./shinsoku_psa9_listing');
const updater = require('./update_shinsoku_psa9');

const block = (id, title, price, stock = '在庫数 1点') => `<li class="list_item_cell wrapped_item flex_layout list_item_${id}"><div class="item_data">`
  + `<a href="https://www.cardshop-shinsoku.jp/product/${id}" class="item_data_link"><p class="item_name"><span class="goods_name">${title}</span>`
  + `<span class="model_number"><span class="model_number_value">IAX${id}</span></span></p><div class="price"><p class="selling_price">`
  + `<span class="figure">${price.toLocaleString('en-US')}<span class="currency_label after_price">円</span></span></p></div><p class="stock">${stock}</p></a></div></li>`;
const page = (blocks, last = 1) => `<html><head>${last > 1 ? '<link rel="next" href="https://www.cardshop-shinsoku.jp/product-group/29?page=2" />' : ''}</head><body>`
  + blocks.join('') + (last > 1 ? Array.from({length: last}, (_, i) => `<a href="https://www.cardshop-shinsoku.jp/product-group/29?page=${i + 1}">${i + 1}</a>`).join('') : '') + '</body></html>';

const cards = [
  {id: 'pk-1446', name: 'マオ SR[SM2L 055/050](拡張パック「アローラの月光」)', rarity: 'SR', snkPsa9Price: 44000},
  {id: 'pk-1629', name: 'ルザミーネ SR[SM4A 055/050](拡張パック「超次元の暴獣」)', rarity: 'SR', snkPsa9Price: 99800},
  {id: 'pk-834', name: 'ダイゴ: プロモ[XY-P 121/XY-P](プロモーションカード「XY-P」)', rarity: 'P', snkPsa9Price: 40000},
  {id: 'pk-2881', name: 'ピカチュウ C [SM9a 014/055](強化拡張パック「ナイトユニゾン」)', rarity: 'C', snkPsa9Price: 4930},
  {id: 'pk-9999', name: 'ピカチュウ C [SM1M 014/055](拡張パック「コレクション ムーン」)', rarity: 'C', snkPsa9Price: 3000},
  // 12-17 照合の見直し用（店の題名の書き方の違い）
  {id: 'x-91292', name: 'コイキング&ホエルオーGX SR: SA[SM9 099/095](拡張パック「タッグボルト」)', rarity: 'SR'},
  {id: 'x-104561', name: 'アルセウス&ディアルガ&パルキアGX SR[SM12 099/095](拡張パック「オルタージェネシス」)', rarity: 'SR'},
  {id: 'pk-20971', name: 'ピカチュウ [PtS 007/012](コレクションパック「シェイミLV.X」)'},
  {id: 'x-109178', name: 'ワタッコ R: ミラー :1ED [L1-H 008/070](拡張パック「ハートゴールドコレクション」)', rarity: 'R'},
  {id: 'x-556736', name: 'ワタッコ ★ :1ED [L1-H 008/070](拡張パック「ハートゴールドコレクション」)'},
  {id: 'x-408743', name: 'フーパ P (開封済) [XY-P 155](プロモーションカード「フーパのおでまし～！アルバムセット 映画公開記念」)', rarity: 'P'},
  {id: 'x-449057', name: 'ヨノワール ★ :1ED [DP6 041/092](拡張パック「破空の激闘」)'},
];

// 在庫は「在庫数 N点」（N≥1）のときだけ。売り切れ・品切れ・表示なし・見慣れない書き方は使わない。
{
  const stockOf = stock => listing.parseListPage(page([block(1, '【状態A-/PSA9鑑定済】マオ《SR》{055/050}[その他]', 26500, stock)]))[0].stock;
  assert.equal(stockOf('在庫数 1点'), 1);
  assert.equal(stockOf('在庫数 2点'), 2);
  for (const text of ['売り切れ', '売切れ', '品切れ', 'SOLD OUT', '在庫なし', '在庫数 0点', '', '入荷待ち']) assert.equal(stockOf(text), 0, text);
  const noStockTag = page([block(1, '【状態A-/PSA9鑑定済】マオ《SR》{055/050}[その他]', 26500).replace(/<p class="stock">[^<]*<\/p>/, '')]);
  assert.equal(listing.parseListPage(noStockTag)[0].stock, 0, 'no stock line means not usable');
}

// 題名の読み分けと照合。あやしいものは使わない。
{
  const index = listing.buildIndex(cards);
  const match = title => listing.matchItem({title, price: 1000, stock: 1}, cards, index);
  assert.deepEqual(match('【状態A-/PSA9鑑定済】マオ《SR》{055/050}[その他]'), {status: 'matched', cardId: 'pk-1446'});
  assert.deepEqual(match('【状態A-/PSA9鑑定済】ダイゴ(SR仕様)《P》{121/XY-P}[その他]'), {status: 'matched', cardId: 'pk-834'});
  assert.equal(match('【状態A-/PSA9鑑定済】ピカチュウ《-C》{014/055}[-]').reason, '同じ番号・名前が複数', 'two sets share 014/055');
  assert.equal(match('【状態A-/PSA9鑑定済】マオ《AR》{055/050}[その他]').reason, 'レアリティ不一致');
  assert.equal(match('【PSA10鑑定済】マオ《SR》{055/050}[その他]').reason, 'PSA9 以外');
  assert.equal(match('【状態A-/PSA9鑑定済】シャワーズ Lv.42《-》{旧裏}[その他]').reason, '番号で一意にできない');
  assert.equal(match('【状態A-/PSA9鑑定済】ゲッコウガex(SAR仕様/英語版) 132《-》{132}[-]').reason, 'ポケカ日本語版以外の疑い');
  assert.equal(match('【PSA9鑑定済】シリアル　モンキー・D・ルフィ《-》{ST01-001}').status, 'held');
  assert.equal(match('【状態A-/PSA9鑑定済】マオ SR 055/050').reason, '題名の形が違う');
  // 12-17：＆・名前に混ざった番号・1ED の書き方・「開封済」の登録を同じとみなす。
  assert.deepEqual(match('【状態A-/PSA9鑑定済】コイキング＆ホエルオーGX(SA)《-》{099/095}[-]'), {status: 'matched', cardId: 'x-91292'});
  assert.deepEqual(match('【状態A-/PSA9鑑定済】ピカチュウ 007/012（CPs）《-》{007/012}[CPs]'), {status: 'matched', cardId: 'pk-20971'});
  assert.deepEqual(match('【PSA9鑑定済】ワタッコ 1ED《-》{008/070}[-]'), {status: 'matched', cardId: 'x-109178'}, '★ is a different card');
  assert.equal(match('【PSA9鑑定済】ワタッコ《-》{008/070}[-]').reason, '一致なし', 'unlimited must not match the 1ED card');
  assert.deepEqual(match('【状態A-/PSA9鑑定済】フーパ《P》{155/XY-P}[-]'), {status: 'matched', cardId: 'x-408743'});
  assert.equal(match('【状態A-/PSA9鑑定済】ヨノワール LV.48《-》{041/092}[-]').reason, '一致なし', 'LV.48 is not the ★ card');
  // 遊戯王・ワンピースの番号はポケカ以外として数える。
  for (const t of ['【状態A-/PSA9鑑定済】混沌の三幻魔《OFプリズマティック》{CORI-JP029}', '【状態A-/PSA9鑑定済】トニートニー・チョッパー《R》{EB02-003}',
    '【PSA9鑑定済】シャーロット・リンリン (パラレル)《SR》{OP17-112}', '【状態A-/PSA9鑑定済】ブラックマジシャンガール《ウルトラ》{MVP1-EN056}'])
    assert.equal(match(t).reason, 'ポケカ日本語版以外の疑い', t);
}

const okResponse = html => ({status: 200, text: async () => html});
const tmpRoot = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinsoku-psa9-'));
  fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
  fs.writeFileSync(path.join(root, 'data/pokemon-cards.json'), JSON.stringify(cards));
  return root;
};

(async () => {
  // 1ページ1回だけ・3秒あける・最大19ページで止まる。
  {
    const urls = [], waits = [];
    const html = page([block(1, '【状態A-/PSA9鑑定済】マオ《SR》{055/050}[その他]', 26500)], 25);
    const result = await updater.fetchPages({fetchImpl: async url => { urls.push(url); return okResponse(html); }, wait: async ms => waits.push(ms)});
    assert.equal(result.stop, null);
    assert.equal(urls.length, 19, 'never more than 19 pages a day');
    assert.equal(new Set(urls).size, 19, 'each page once');
    assert.deepEqual(waits, Array(18).fill(3000));
    assert.equal(updater.MAX_PAGES, 19); assert.equal(updater.INTERVAL_MS, 3000);
  }
  // 403・429・形の違うページはそこでやめる（読み直さない）。
  for (const [response, reason] of [[{status: 403, text: async () => ''}, /HTTP 403/], [{status: 429, text: async () => ''}, /HTTP 429/],
    [okResponse('<html>Just a moment...</html>'), /商品が読めない/]]) {
    let calls = 0;
    const result = await updater.fetchPages({fetchImpl: async () => { calls++; return response; }, wait: async () => {}});
    assert.match(result.stop, reason); assert.equal(calls, 1);
  }
  // 2ページ目で止まったら、その日はやめて前の値を残す。
  {
    const root = tmpRoot(), now = Date.parse('2026-12-17T00:30:00Z');
    const previous = {version: 1, observedAt: '2026-12-15T23:00:00Z', cards: {'pk-1446': {price: 27000, url: 'https://www.cardshop-shinsoku.jp/product/1', observedAt: '2026-12-15T23:00:00Z'}}};
    fs.writeFileSync(path.join(root, updater.FILE), JSON.stringify(previous));
    let n = 0;
    const html = page([block(1, '【状態A-/PSA9鑑定済】マオ《SR》{055/050}[その他]', 26500)], 3);
    const result = await updater.run({root, now, wait: async () => {}, fetchImpl: async () => (++n === 1 ? okResponse(html) : {status: 429, text: async () => ''})});
    assert.equal(result.status, 'stopped');
    const saved = JSON.parse(fs.readFileSync(path.join(root, updater.FILE), 'utf8'));
    assert.equal(saved.cards['pk-1446'].price, 27000, 'previous values are kept');
    assert.match(saved.lastStop.reason, /page 2: HTTP 429/);
    // 同じ日本時間の日の2回目は読まない（止まった日も含む）。
    let again = 0;
    assert.equal((await updater.run({root, now: now + 3600000, fetchImpl: async () => { again++; return okResponse(html); }})).status, 'not-due');
    assert.equal(again, 0);
  }
  // 正常な日：在庫ありの最安をカードごとに残し、みんトレと並べた記録を作る。
  {
    const root = tmpRoot(), now = Date.parse('2026-12-17T00:30:00Z');
    const html = page([block(1, '【状態A-/PSA9鑑定済】マオ《SR》{055/050}[その他]', 26500), block(2, '【PSA9鑑定済】マオ《SR》{055/050}[-]', 25000, '売り切れ'),
      block(3, '【状態A-/PSA9鑑定済】マオ《SR》{055/050}[-]', 28000), block(4, '【状態A-/PSA9鑑定済】ルザミーネ《SR》{055/050}[その他]', 83000),
      block(5, '【状態A-/PSA9鑑定済】ヨノワール LV.48《-》{041/092}[-]', 9000), block(6, '【状態A-/PSA9鑑定済】シャワーズ《-》{旧裏}[-]', 5000, '売り切れ')], 1);
    const result = await updater.run({root, now, wait: async () => {}, fetchImpl: async () => okResponse(html)});
    assert.equal(result.status, 'success'); assert.equal(result.requests, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(root, updater.FILE), 'utf8'));
    assert.deepEqual(Object.keys(saved.cards).sort(), ['pk-1446', 'pk-1629']);
    assert.equal(saved.cards['pk-1446'].price, 26500, 'sold-out 25,000 is not used');
    assert.equal(saved.cards['pk-1446'].url, 'https://www.cardshop-shinsoku.jp/product/1');
    // 在庫を先に見る：売り切れは照合せず「在庫なし」だけに数える。保留の内訳は在庫ありのものだけ。
    assert.deepEqual(saved.held, {'在庫なし・値段なし': 2, '一致なし': 1});
    assert.equal(saved.items, 6); assert.equal(saved.inStock, 4); assert.equal(saved.matched, 3);
    assert.deepEqual(saved.heldSamples, ['一致なし｜【状態A-/PSA9鑑定済】ヨノワール LV.48《-》{041/092}[-]']);
    const history = JSON.parse(fs.readFileSync(path.join(root, updater.HISTORY), 'utf8'));
    assert.deepEqual(history.days['2026-12-17']['pk-1446'], [26500, 44000]);
  }
  // 計算・条件のファイルからは読まない（参考表示だけ）。
  for (const file of ['decision-model.js', 'purchase-ratio-model.js', 'current-market-model.js', 'work/candidate_entry.js'])
    assert(!fs.readFileSync(path.join(__dirname, '..', file), 'utf8').includes('shinsoku-psa9'), file);
  const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
  assert.match(app, /fetchJsonMaybe\('\.\/data\/shinsoku-psa9-reference\.json', \{detail: true, affectsCalculation: false\}\)/);
  assert(fs.readFileSync(path.join(__dirname, 'run_daily_sources.js'), 'utf8').includes("process.env.SHINSOKU_PSA9_DAILY === '1'"));
  console.log('PASS シンソク PSA9 参考: 1日1回・最大19ページ・3秒間隔・1ページ1回、403/429/確認画面で停止し前の値を保持、厳しい照合、計算には不使用');
})().catch(error => { console.error(error); process.exitCode = 1; });
