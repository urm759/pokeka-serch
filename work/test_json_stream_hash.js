const assert = require('assert');
const crypto = require('crypto');
const { sha256Json, streamedSha256Json } = require('./json_stream_hash');

const plain = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Deterministic pseudo-random data covering what JSON.stringify treats specially.
let seed = 20261208;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
const strings = ['', 'a', 'ポケカ', '"quote"', 'back\\slash', 'line\nbreak', 'tab\t', '\u0001ctl', ' sep', '😀', '\ud800lone'];
const leaf = () => {
  const r = rand();
  if (r < 0.15) return strings[Math.floor(rand() * strings.length)];
  if (r < 0.3) return [0, -0, 1.5, -3, 1e21, 1e-7, NaN, Infinity, -Infinity, 12345678901234567890][Math.floor(rand() * 10)];
  if (r < 0.4) return rand() < 0.5;
  if (r < 0.5) return null;
  if (r < 0.55) return undefined;
  if (r < 0.58) return () => 1;
  if (r < 0.62) return new Date(Date.UTC(2026, 11, Math.floor(rand() * 28) + 1));
  return Math.round(rand() * 100000) / 100;
};
const make = depth => {
  if (depth <= 0 || rand() < 0.25) return leaf();
  if (rand() < 0.5) return Array.from({ length: Math.floor(rand() * 6) }, () => make(depth - 1));
  const out = {};
  for (let i = Math.floor(rand() * 6); i > 0; i--) out[strings[Math.floor(rand() * strings.length)] + i] = make(depth - 1);
  if (rand() < 0.2) out['2'] = make(depth - 1); // integer-like keys come first in Object.keys
  return out;
};

for (let i = 0; i < 400; i++) {
  const value = { rows: Array.from({ length: 5 }, () => make(5)), extra: make(4) };
  assert.strictEqual(streamedSha256Json(value), plain(value), `case ${i}`);
  assert.strictEqual(sha256Json(value), plain(value), `fast path ${i}`);
}
for (const value of [[], {}, [undefined, () => 1, null], { a: undefined, b: () => 1 }, 'x', 0, null, true]) {
  assert.strictEqual(streamedSha256Json(value), plain(value));
}

// Rows shaped like the research rows, large enough to cross the 1 MiB flush several times.
const rows = Array.from({ length: 20000 }, (_, i) => ({ id: 'pk-' + i, identity: 'id-' + (i % 977), date: '2026-12-0' + (i % 9 + 1),
  psa10: 10000 + i, raw: null, listings: [i % 7, i % 11], note: i % 13 ? undefined : '参考' }));
assert.strictEqual(streamedSha256Json(rows), plain(rows));

// A string past the maximum length cannot be built; the streamed digest must still be produced.
// (Checked with a stub instead of allocating ~1 GB in the test.)
const original = JSON.stringify;
let first = true;
JSON.stringify = function (...args) {
  if (first) { first = false; throw new RangeError('Invalid string length'); }
  return original.apply(this, args);
};
try { assert.strictEqual(sha256Json(rows), (JSON.stringify = original, plain(rows))); }
finally { JSON.stringify = original; }

// Other errors are not swallowed.
const circular = {}; circular.self = circular;
assert.throws(() => sha256Json(circular), TypeError);

console.log('PASS json stream hash: same digest as sha256(JSON.stringify), streamed past the max string length');
