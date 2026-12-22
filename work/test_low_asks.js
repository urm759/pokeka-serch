const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { addLowAsks } = require('./build_daily_digest');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'low-asks-'));
try {
  fs.mkdirSync(path.join(root, 'data'));
  const card = (id, snkPsa10Price, snkPsa10Min) => ({ id, snkPsa10Price, snkPsa10Min });
  fs.writeFileSync(path.join(root, 'data/pokemon-cards.json'), JSON.stringify([
    card('low', 75000, 52000), card('edge', 10000, 9500), card('near', 10000, 9600), card('no-listing', 10000, null),
    card('no-price', null, 9000), card('hidden', 10000, 5000),
  ]));
  const row = id => ({ id, name: id });
  const digest = { profiles: [{ id: 'user-value', candidates: ['low', 'near', 'no-listing', 'no-price'].map(row) }],
    storeSheet: { rows: [row('edge')] }, lowAsks: { old: [1, 99] } };
  addLowAsks(root, digest);
  assert.deepEqual(digest.lowAsks, { low: [52000, 31], edge: [9500, 5] },
    'only shown cards 5% or more under the market price, replacing the previous build');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('PASS 相場より安い出品の案内');