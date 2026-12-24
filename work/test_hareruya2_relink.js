const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const relink = require('./hareruya2_relink');
const { strictMatch } = require('./discover_state_a_urls');

const now = Date.parse('2026-12-24T12:00:00Z'), day = 86400000;
const ago = days => new Date(now - days * day).toISOString();
const url = handle => 'https://www.hareruya2.com/products/' + handle;
const card = (id, name, handle, extra = {}) => ({ id, name, hareruya2Url: url(handle), psa10Price: 30000, ...extra });
const product = (handle, title) => ({ handle, title });
const NAME = 'リザードンex SAR [SV2a 201/165](強化拡張パック「ポケモンカード151」)', TITLE = 'リザードンex(SAR){炎}〈201/165〉[SV2a]';
const wait = (handle, days = 10, reason = 'HTTP 404') => ({ url: url(handle), reason, checkedAt: ago(days) });
const find = (cards, waits, cache) => relink.findReplacements(cards, relink.deadLinks(cards, waits), cache, strictMatch);
const list = (days, ...rows) => ({ fetchedAt: ago(days), rows });

test('only a page that answered 404 and is still the saved link counts as dead', () => {
  const cards = [card('a', NAME, '1'), card('b', NAME, '2'), card('c', NAME, '3'), { id: 'd', name: NAME }];
  assert.deepEqual([...relink.deadLinks(cards, { a: wait('1'), b: wait('old'), c: wait('3', 10, '仕様不一致で保留'), d: wait('4') }).keys()], ['a']);
});

test('a list read after the page vanished gives the new page', () => {
  const cards = [card('a', NAME, '1')], waits = { a: wait('1') };
  assert.equal(strictMatch(cards[0], product('9', TITLE)), true, 'fixture');
  assert.equal(find(cards, waits, { set: list(3, product('9', TITLE)) }).get('a').url, url('9'));
  assert.equal(find(cards, waits, { set: list(11, product('9', TITLE)) }).size, 0, 'an older list may still show vanished pages');
  assert.equal(find(cards, waits, { set: list(3, product('1', TITLE)) }).get('a').status, 'returned', 'the shop put the same page back');
  assert.equal(find(cards, waits, { set: list(3, product('1', TITLE), product('9', TITLE)) }).get('a').status, 'returned', 'the original page wins');
  assert.equal(find(cards, waits, { set: list(11, product('1', TITLE)) }).size, 0, 'listed before it vanished');
  assert.equal(find(cards, waits, { set: list(3, product('9', TITLE)), other: list(2, product('9', TITLE)) }).get('a').status, 'linked', 'one page in two lists');
});

test('anything not certain stays held', () => {
  const cards = [card('a', NAME, '1')], waits = { a: wait('1') };
  for (const title of ['リザードンex(SR){炎}〈201/165〉[SV2a]', 'リザードンex(SAR){炎}〈202/165〉[SV2a]', '【状態B】' + TITLE, TITLE + ' PSA10'])
    assert.equal(find(cards, waits, { set: list(3, product('9', title)) }).size, 0, title);
  assert.equal(find(cards, waits, { set: list(3, product('8', TITLE), product('9', TITLE)) }).get('a').status, 'ambiguous');
  const other = card('z', 'ピカチュウ', '9', { identityKey: 'x|y' });
  assert.equal(find([...cards, other], waits, { set: list(3, product('9', TITLE)) }).get('a').status, 'ambiguous', 'the page belongs to another card');
});

test('relinking never touches prices or the time they were seen', () => {
  const cards = [card('a', NAME, '1')], waits = { a: wait('1') }, dead = relink.deadLinks(cards, waits);
  const catalog = [{ cardId: 'a', detailUrl: url('1'), handle: '1', price: 12000, stock: 2, observedAt: ago(20) }];
  const records = relink.apply(dead, relink.findReplacements(cards, dead, { set: list(3, product('9', TITLE)) }, strictMatch), catalog, waits, now);
  assert.deepEqual(waits, {}, 'the old hold is cleared');
  assert.equal(cards[0].hareruya2Url, url('9'));
  assert.deepEqual([catalog[0].detailUrl, catalog[0].handle, catalog[0].price, catalog[0].stock, catalog[0].observedAt, catalog[0].relinkedFrom], [url('9'), '9', 12000, 2, ago(20), url('1')]);
  assert.deepEqual(records.map(row => [row.id, row.status, row.url]), [['a', 'linked', url('9')]]);
  assert.equal(relink.deadLinks(cards, { a: wait('1') }).size, 0, 'the old hold no longer applies');
});

test('a page that came back is only released, never rewritten', () => {
  const cards = [card('a', NAME, '1')], waits = { a: wait('1'), b: wait('2') }, before = JSON.stringify(cards), catalog = [{ cardId: 'a', detailUrl: url('1') }];
  const dead = relink.deadLinks(cards, waits);
  assert.deepEqual(relink.apply(dead, relink.findReplacements(cards, dead, { set: list(3, product('1', TITLE)) }, strictMatch), catalog, waits, now), []);
  assert.deepEqual(Object.keys(waits), ['b']);
  assert.equal(JSON.stringify(cards), before);
  assert.deepEqual(catalog, [{ cardId: 'a', detailUrl: url('1') }]);
});

test('lists are read by value, once, and never crowd out the usual search', () => {
  const pack = (id, name, price) => card(id, 'リザードンex SAR [SV2a 201/165](' + name + ')', id, { psa10Price: price });
  const cards = [pack('low', '拡張パック「安いほう」', 1000), pack('high', '拡張パック「高いほう」', 90000), pack('done', '拡張パック「読んだほう」', 99000), pack('lost', '見つからない箱', 5000)];
  const waits = Object.fromEntries(cards.map(row => [row.id, wait(row.id)]));
  const sets = [['h-low', '拡張パック「安いほう」'], ['h-high', '拡張パック「高いほう」'], ['h-done', '拡張パック「読んだほう」']].map(([handle, title]) => ({ handle, title }));
  const { lists, summary } = relink.wantedLists(relink.deadLinks(cards, waits), sets, { 'h-low': list(20), 'h-done': list(3) }, now);
  assert.deepEqual(lists.map(row => row.handle), ['h-high', 'h-low']);
  assert.deepEqual(summary, { waiting: 2, notListed: 1, noList: 1, oldestWaitingAt: ago(10) });
  assert.deepEqual(relink.wantedLists(relink.deadLinks(cards, { done: wait('done', 30) }), sets, { 'h-done': list(15) }, now).lists.map(row => row.handle), ['h-done'], 'read again after two weeks');
  const order = relink.interleave(new Map([['u1', ['x']], ['h-low', ['y']], ['u3', ['z']]]), lists);
  assert.deepEqual(order.map(row => row.handle), ['u1', 'h-high', 'h-low', 'u3']);
  assert.deepEqual(order[2].targets, ['y']);
  assert.ok(order[2].newerThan > 0 && order[0].newerThan === 0);
});

test('the nightly search uses it inside the same time budget', () => {
  const source = fs.readFileSync(path.join(__dirname, 'discover_state_a_urls.js'), 'utf8');
  assert.match(source, /relink\.interleave\(groups,relink\.wantedLists/);
  assert.match(source, /if\(Date\.now\(\)-start>budget-30000\)/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'hareruya2_relink.js'), 'utf8'), /fetch(?:Collection|All|Json|Text|\()/);
});
