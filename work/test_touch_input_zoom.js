'use strict';
// iPhone は文字が16px未満の入力欄に触ると画面を自動で拡大し、そのまま左右に動くようになる（2026-12-25）。
const assert=require('assert'),fs=require('fs'),path=require('path');
const root=path.resolve(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const RULE="@media (pointer:coarse){input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]),select,textarea{font-size:16px!important}}";
const TYPED=/<(?:select|textarea)\b|<input\b(?![^>]*type=["']?(?:checkbox|radio|range|file|hidden|button|submit)\b)/i;
const pages=fs.readdirSync(root).filter(name=>name.endsWith('.html'));
assert(pages.includes('digest.html')&&pages.includes('index.html'));
let checked=0;
for(const page of pages){
  const html=read(page);
  if(!TYPED.test(html))continue;
  checked++;
  const css=html+(/href="\.\/styles\.css/.test(html)?read('styles.css'):'');
  assert(css.includes(RULE),page+': 指で触る画面では入力欄の文字を16px以上にする');
  // 後ろから !important で小さく戻されると、また拡大する。
  assert(!/(?:input|select|textarea)[^{}]*\{[^}]*font(?:-size)?:[^;}]*!important/i.test(css.split(RULE).join('')),page+': 入力欄の文字の大きさを !important で上書きしない');
}
assert(checked>=2);
console.log('touch input zoom: ok');
