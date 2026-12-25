'use strict';
// Test helper: the market overview as market.html draws it (moved out of the daily report, owner 2026-12-25).
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
function overview(market, outlook) {
  const page = read('market.html'), from = page.indexOf('// market-shared:'), to = page.indexOf('// market-overview-end');
  if (from < 0 || to < from) throw new Error('market overview markers are missing in market.html');
  const esc = page.match(/^ *var esc=.*$/m)[0];
  return vm.runInNewContext('(function(){' + esc + '\n' + page.slice(from, to) + '\nreturn marketHtml;})()', {})(market, outlook);
}
module.exports = { overview, read };
