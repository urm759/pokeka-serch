'use strict';
// 4-J AH: PSA10 rate by era and card kind is a display-only reference built from saved files.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ref = require('./psa10_rate_reference');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psa10-rate-'));
fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'work'));
const url = 'https://www.gemrate.com/item-details?grader=psa&year=2023&category=tcg-cards&set_name=x';
const key = (set, num, name, rarity) => `${set}|${num}|${name}|${rarity}||ja|${name}`;
const cards = {}, catalog = [], shop = [];
const add = (id, set, name, rarity, ten, total, type) => {
  const k = key(set, id, name, rarity);
  if (ten != null) cards[id] = [k, ten, total, '2026-12-05', url];
  catalog.push({ id, identityKey: k });
  if (type) shop.push({ cardId: id, name: `${name}(${rarity}){${type}}〈001/100〉[${set}]` });
};
// Six SV trainer SRs around 55%, six SV Pokémon SRs around 90%.
for (let i = 0; i < 6; i++) add('t' + i, 'SV4A', 'トレーナー' + i, 'SR', 55 + i, 100, 'サポート');
for (let i = 0; i < 6; i++) add('p' + i, 'SV4A', 'ポケモン' + i, 'SR', 88 + i, 100, '炎');
add('e1', 'SV4A', '基本炎エネルギー', 'UR', 70, 100, '炎');        // energy: left out even if a shop tags it with a type
add('u1', 'SV4A', '正体不明', 'SR', 10, 100, null);                  // kind unknown: left out, not guessed
add('n1', 'SV4A', 'トレーナー0', 'SAR', null, null, null);            // same name as a known trainer: kind follows the name
add('old', '12', 'リザードン', '', 50, 100, '炎');                   // outside SM/S/SV/M: no group
fs.writeFileSync(path.join(root, 'data/gemrate-reference-summary.json'), JSON.stringify({ version: 2, cards }));
fs.writeFileSync(path.join(root, 'data/pokemon-cards.json'), JSON.stringify(catalog));
fs.writeFileSync(path.join(root, 'work/hareruya2_catalog.json'), JSON.stringify(shop));

const built = ref.write(root);
assert.equal(built.usedCards, 12, 'energy, unknown and pre-SM cards are not counted');
assert.deepEqual(built.groups['SV|trainer|SR'].slice(0, 2), [6, 0.575]);
assert.deepEqual(built.groups['SV|pokemon|SR'].slice(0, 2), [6, 0.905]);
assert.equal(built.groups['|trainer|'][0], 6);
assert(!Object.keys(built.groups).some(k => k.includes('energy')));
const t0 = ref.lookup(built, 't0'), p0 = ref.lookup(built, 'p0');
assert.deepEqual([t0.label, t0.low, t0.cards], ['SV・トレーナーズ・SR', true, 6]);
assert.deepEqual([p0.label, p0.low], ['SV・ポケモン・SR', false]);
assert.equal(ref.lookup(built, 'n1').label, 'SV・トレーナーズ', 'a SAR with too few cards falls back to series and kind');
for (const id of ['e1', 'u1', 'old']) assert.equal(ref.lookup(built, id), null, id + ' has no reference');
assert.match(built.rule, /計算・上限・GO・検索条件には使わない/);
assert.equal(fs.readFileSync(path.join(root, ref.FILE), 'utf8'), JSON.stringify(built));
assert.equal(ref.series('SM12A'), 'SM'); assert.equal(ref.series('S8B'), 'S'); assert.equal(ref.series('SVP'), 'SV');
assert.equal(ref.series('M1L'), 'M'); assert.equal(ref.series('MP'), 'M'); assert.equal(ref.series('XYBEST'), null);
fs.rmSync(root, { recursive: true, force: true });

// The page and the daily article only display it; the calculation code never reads it.
const repo = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(repo, 'app.js'), 'utf8');
assert.match(app, /psa10-rate-reference\\\.json\$/, 'loaded as display-only data');
assert.match(app, /data-psa10-rate-ref=/);
assert.match(app, /上限・GO・正式条件への適用なし/);
assert.equal((app.match(/psa10RateRefIndex/g) || []).length > 0, true);
assert(!/psa10RateRef[A-Za-z]*\s*[\s\S]{0,40}purchaseDecision/.test(app), 'not wired into purchase decisions');
const digest = fs.readFileSync(path.join(repo, 'digest.html'), 'utf8');
assert.match(digest, /legacy\.psa10RateRef\?\.cards\?\.\[row\.id\]/);
assert.match(digest, /warningChip\('lowRate'/);
assert.match(digest, /⚠ PSA10取得率が低い種類/);
const builder = fs.readFileSync(path.join(__dirname, 'build_daily_digest.js'), 'utf8');
assert.match(builder, /psa10_rate_reference/);
assert.match(builder, /PSA10 rate reference not built/, 'a failure must not stop the daily article');
console.log('PASS PSA10 rate reference: era x kind groups, energy/unknown excluded, low flag, display-only wiring');
