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

// 12-28 利用者「入力欄は背景と同じ色だとわかりにくいから分けて欲しい」。中の色と枠の色を、明るい画面・暗い画面の両方で確かめる。
const light=hex=>{const n=hex.length===4?[...hex.slice(1)].map(c=>c+c):hex.slice(1).match(/../g);
  const [r,g,b]=n.map(c=>{const v=parseInt(c,16)/255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;});return .2126*r+.7152*g+.0722*b;};
const contrast=(a,b)=>{const x=light(a),y=light(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
// 後に書いた値が勝つ。暗い画面は、明るい画面の値に暗い画面だけの値を重ねる。
const colours=css=>Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)\b/gi)].map(m=>[m[1],m[2]]));
const distinct=(name,c,{field,line})=>{
  assert(c[field]&&c[line],name+': 入力欄の色の指定がある');
  assert(contrast(c[field],c['--card'])>=1.15,name+': 入力欄の中の色がカードと同じに見える');
  assert(contrast(c[line],c['--card'])>=3,name+': 入力欄の枠が薄い');
  assert(contrast(c['--text'],c[field])>=4.5,name+': 入力欄の文字が読みにくい');
};
const ALL='input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]),select,textarea';
let coloured=0;
for(const page of pages){
  const html=read(page);
  if(!TYPED.test(html))continue;
  coloured++;
  if(/href="\.\/styles\.css/.test(html))continue;
  const css=html.match(/<style>([\s\S]*?)<\/style>/)[1],dark=/@media \(prefers-color-scheme: dark\)\{:root\{[^}]*\}\}/g;
  assert(css.includes(':root :is('+ALL+'){color-scheme:light dark;color:var(--text);background:var(--field);border:1px solid var(--field-line)'),page+': 入力欄をまとめて塗る決まりがある');
  const bright=colours(css.replace(dark,''));
  distinct(page+' 明るい画面',bright,{field:'--field',line:'--field-line'});
  distinct(page+' 暗い画面',{...bright,...colours(css.match(dark).join(''))},{field:'--field',line:'--field-line'});
}
assert(coloured>=3);
const shared=read('styles.css'),base=colours(shared.match(/^:root\{[\s\S]*?\n\}/m)[0]),bright=shared.match(/body\[data-look-theme="light"\] \{\r?\n\s*color-scheme:light;[\s\S]*?\n\}/)[0];
distinct('styles.css 暗い画面',base,{field:'--input',line:'--field-line'});
distinct('styles.css 明るい画面',{...base,...colours(bright)},{field:'--input',line:'--field-line'});
assert(/:root body :is\(input[^{]*select,textarea\)\{background-color:var\(--input\);border-color:var\(--field-line\);color:var\(--text\)\}/.test(shared));
console.log('touch input zoom: ok');
