'use strict';
// 出たばかりのパックの買取を取りこぼさない（2027-01-01：30周年パックがまるごと漏れていた）
const assert = require('node:assert/strict'), { test } = require('node:test');
const { buildMatcher } = require('./update_shop_buybacks'), rows = require('./buyback_new_set_rows');
const pack = '(拡張パック「30th CELEBRATION」)';
const card = (id, name, model, extra = {}) => ({ id, name, model, language: 'ja', snkPsa10Price: null, ...extra });
const cards = [
  card('liz', 'リザードン [M6a 137/103]' + pack, '137/103'), card('mew', 'ミュウex FUR [M6a 135/103]' + pack, '135/103'),
  card('gen', 'ゲンガーex SAR [M6a 131/103]' + pack, '131/103'), card('lugia', 'ルギア [M6a 142/103]' + pack, '142/103'),
  card('eevee', 'エーフィex SAR仕様 [MF 043/040](構築デッキ「30th CELEBRATION プレミアムデッキセット」)', '043/040'),
  card('old', 'リザードン R [XX 137/103](拡張パック「むかし」)', '137/103'),
  card('priced', 'ピカチュウ AR [SV2a 173/165](強化拡張パック「151」)', '173/165', { snkPsa10Price: 9000 }),
  card('twinA', 'イーブイ [M7 050/078](拡張パック「ハドウシーカー」)', '050/078'), card('twinB', 'イーブイ [M9 050/078](拡張パック「べつ」)', '050/078'),
];
const match = buildMatcher(cards), id = name => match({ name })?.card.id ?? null;

test('a card without a PSA10 price is linked when number and name leave one card', () => {
  for (const [name, want] of [['ゲンガーex(30th)  131/103', 'gen'], ['ゲンガーex(30th) [131/103] SAR', 'gen'], ['ゲンガーex(30th)【SAR】{131/103} [M6a]', 'gen'],
    ['ミュウex 135/103 [M6a]', 'mew'], ['ミュウex FUR 135/103', 'mew'], ['リザードン LV.76(30th/復刻版) [137/103] \'-', 'liz'], ['リザードンLV.76(30th/復刻版)(137/103)', 'liz'],
    ['ルギア(30th/復刻版/クリスタルタイプ) [142/103] \'-', 'lugia'], ['エーフィex(SAR仕様/30th) [043/040] \'-', 'eevee'], ['ピカチュウ AR 173/165', 'priced']]) assert.equal(id(name), want, name);
});

test('a doubtful row stays unlinked', () => {
  for (const name of ['リザードン 137/103', 'イーブイ 050/078', 'ゲンガーex(30th/英語版) 131/103', 'ゲンガーex(30th) 999/103', 'カビゴン(30th) 131/103', 'ミュウ(30th) [R/RGB]', 'ゲンガーex(30th)']) assert.equal(id(name), null, name);
  assert.equal(rows.matcher([card('p', 'ピカチュウ SR [S1 101/100](拡張パック「A」)', '101/100', { snkPsa10Price: 5000 })])({ name: 'ピカチュウ SR 101/100' }), null, 'priced cards are left to the ordinary matcher');
});

test('shops that hold rows themselves get one more try, never two rows for one card', () => {
  const row = (shopItemId, name, extra = {}) => ({ shopItemId, name, strictIdentity: true, verifiedCardId: null, identityStatus: '確認待ち', mismatchReason: '日本語・セット・仕様が一意に確定できない', candidateIds: [], identityEvidence: null, ...extra });
  const items = [row('1', 'リザードンLV.76(30th/復刻版)(137/103)'), row('2', 'ミュウex(30th)(135/103)'), row('3', 'ミュウex FUR(30th)(135/103)'),
    row('4', 'ゲンガーex(30th)(131/103)', { mismatchReason: '同じカードに複数の提示・照合保留' }), row('5', 'ルギア(30th)(142/103)'), row('6', 'ルギア(142/103)', { verifiedCardId: 'lugia' })];
  assert.equal(rows.recoverStrict(items, cards), 1);
  assert.deepEqual(items.map(item => item.verifiedCardId), ['liz', null, null, null, null, 'lugia']);
  assert.equal(items[0].identityStatus, '一致');
  // 根拠が空のまま保存すると、あとの再確認が落ちて定期更新ごと止まる（2027-01-02）
  assert.equal(items[0].identityEvidence.name, 'リザードンLV.76(30th/復刻版)(137/103)');
  assert.equal(items[0].identityEvidence.number, '137/103');
  assert.equal(items[1].identityEvidence, null, 'a row that stays unlinked gets no evidence');
  // 保存した根拠だけで、値段が付いたあとも同じカードに戻れる
  const later = rows.identify(cards.map(item => ({ ...item, snkPsa10Price: 9000 })));
  assert.equal(later({ name: items[0].identityEvidence.name }).card.id, 'liz');
});

test('the promo numbers of the M series are read', () => {
  const { number } = require('./cardshop151'), { mismatch } = require('./buyback_printed_number');
  assert.equal(number('ピカチュウex(30th)(132/M-P)'), '132/M-P');
  assert.equal(number('サトシのピカチュウ 074/SM-P'), '74/SM-P');
  assert.equal(mismatch({ name: 'ピカチュウex 132/M-P' }, { name: 'ピカチュウex プロモ [131/M-P](特別セット)' }), true);
});

test('the leak watch reports a set several shops buy and nothing is linked to', () => {
  const now = Date.parse('2027-01-01T07:00:00Z'), at = '2027-01-01T06:00:00Z', quote = name => ({ name, price: 20000, active: true, observedAt: at });
  const both = list => ({ shops: { a: list.map(quote), b: list.map(quote) } });
  const [issue] = rows.issues(cards, both(['ミュウex（新しい書き方） 135/103', 'ゲンガーex★ 131/103']), now);
  assert.equal(issue.key, 'buyback-new-set:M6a'); assert.match(issue.reason, /M6aのカード2枚/);
  assert.equal(rows.issues(cards, both(['ミュウex 135/103']), now).length, 0, 'one card alone is no leak of a set');
  assert.equal(rows.issues(cards, { shops: { a: both(['ミュウex 135/103', 'ゲンガーex 131/103']).shops.a } }, now).length, 0, 'one shop alone is not enough');
  assert.equal(rows.issues(cards, both(['ミュウex 135/103', 'ゲンガーex 131/103']), now + 9 * 86400000).length, 0, 'old rows are not reported');
  assert.equal(rows.issues(cards, both(['ピカチュウ 173/165']), now).length, 0);
  assert.deepEqual(rows.issues([], {}, now), []);
});
