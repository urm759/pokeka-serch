'use strict';
// Owner 2027-01-01「カード検索のほうにもカードの画像載せれない？」: the card search shows the same picture as the 早見表.
const assert = require('assert'), fs = require('fs'), path = require('path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js'), css = read('styles.css');
const body = name => { const at = app.indexOf(`function ${name}(`); assert(at >= 0, name); return app.slice(at, app.indexOf('\n}', at) + 2); };
const escapeHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const lookupPhoto = new Function('escapeHtml', `${body('lookupPhoto')}; return lookupPhoto;`)(escapeHtml);

const html = lookupPhoto({ img: 'https://pub-example.r2.dev/img_snk/pk-1.webp' }, 'ピカチュウ "V" 1/2');
assert.match(html, /^<button type="button" class="look-photo"/, 'the picture is a button, so a keyboard can open it');
assert.match(html, /src="https:\/\/pub-example\.r2\.dev\/img_snk\/pk-1\.webp"/);
assert.match(html, /loading="lazy"/, 'only the pictures near the screen are read');
assert.match(html, /width="60" height="84"/, 'the place is kept before the picture arrives');
assert(!html.includes('"V"'), 'the name is escaped');
for (const img of [undefined, '', 'https://example.com/a.webp', 'http://pub-example.r2.dev/a.webp', 'javascript:alert(1)'])
  assert.equal(lookupPhoto({ img }, 'x'), '', `no picture for ${img}`);

assert(app.includes('<div class="content">${siteLookupMode ? lookupPhoto(card, heading?.title || name) : ""}'), 'the card search draws it');
assert(app.includes('${siteLookupMode ? "" : `<a class="thumb"'), 'the other lists keep their own picture');
// A picture that cannot be read leaves no empty frame.
assert.match(app, /closest\?\.\("\[data-look-zoom\]"\);\n\s+if \(photo\) photo\.remove\(\);/);
assert.match(body('openCardPhoto'), /createElement\("dialog"\)[\s\S]*showModal\(\)/, 'Esc closes the enlarged picture');
assert.match(css, /\.look-photo \{ float:left; width:60px; height:84px;/);
console.log('PASS card search pictures: same host as the 早見表, lazy, enlarged on tap, nothing left behind without a picture');
