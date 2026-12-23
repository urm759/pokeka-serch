'use strict';
// The name shown in reports: everything up to the printed number, without the product name after it.
// "ミミッキュV (アセロラ) CSR[s8b 233/184](ハイクラスパック…)" keeps "(アセロラ) CSR[s8b 233/184]" (owner 2026-12-23).
function cardLabel(name) {
  const text = String(name || ''), end = text.search(/\[[^\]]*\]/) < 0 ? 0 : text.indexOf(']', text.indexOf('[')) + 1;
  return text.slice(0, end) + text.slice(end).replace(/\s*\(.*$/, '');
}
module.exports = { cardLabel };