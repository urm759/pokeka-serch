'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cardLabel } = require('./card_label');

// A note before the number must not take the rarity and number with it.
assert.equal(cardLabel('ミミッキュV (アセロラ) CSR[s8b 233/184](ハイクラスパック「VMAXクライマックス」)'), 'ミミッキュV (アセロラ) CSR[s8b 233/184]');
assert.equal(cardLabel('ソルガレオ&ルナアーラGX (リーリエ) SR :SA (ソルルナGX) [SM11b 063/049](拡張パック「ドリームリーグ」)'), 'ソルガレオ&ルナアーラGX (リーリエ) SR :SA (ソルルナGX) [SM11b 063/049]');
assert.equal(cardLabel('ミミッキュV SR[s5I 073/070](拡張パック「一撃マスター」)'), 'ミミッキュV SR[s5I 073/070]');
assert.equal(cardLabel('ピカチュウ P [SV-P 057]【中国語版】(プロモーションカード)'), 'ピカチュウ P [SV-P 057]【中国語版】');
assert.equal(cardLabel('番号の無いカード (プロモーションカード)'), '番号の無いカード');
assert.equal(cardLabel(null), '');

// Every report uses this one helper, so the same cut cannot come back in one of them.
for (const file of ['build_daily_digest.js', 'build_review_table.js', 'candidate_transition_log.js', 'digest_holdings.js', 'bottom_watch.js']) {
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
  assert(source.includes("require('./card_label')"), file);
  assert(!source.includes(String.raw`.replace(/\s*\(.*$/, '')`), file + ' cuts the name at the first bracket');
}
console.log('card labels keep the rarity and number');