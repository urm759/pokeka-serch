'use strict';
// SHA-256 of JSON.stringify(value) without building the whole string.
// The research rows grew past V8's maximum string length (12-08: "RangeError: Invalid string length"),
// which stopped Daily and the priority refresh. The digest is byte-for-byte the same as
// crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'), so saved hashes stay valid.
const crypto = require('node:crypto');

const FLUSH_AT = 1 << 20;

function streamedSha256Json(value) {
  const hasher = crypto.createHash('sha256');
  let buffer = '';
  const write = text => {
    buffer += text;
    if (buffer.length >= FLUSH_AT) { hasher.update(buffer); buffer = ''; }
  };
  const skipped = v => v === undefined || typeof v === 'function' || typeof v === 'symbol';
  const walk = (input, key) => {
    let v = input;
    if (v !== null && (typeof v === 'object' || typeof v === 'bigint') && typeof v.toJSON === 'function') v = v.toJSON(key);
    if (v instanceof Number || v instanceof String || v instanceof Boolean) v = v.valueOf();
    if (v === null || typeof v !== 'object') { write(JSON.stringify(v)); return; }
    if (Array.isArray(v)) {
      write('[');
      for (let i = 0; i < v.length; i++) {
        if (i) write(',');
        if (skipped(v[i])) write('null'); else walk(v[i], String(i));
      }
      write(']');
      return;
    }
    write('{');
    let first = true;
    for (const k of Object.keys(v)) {
      const item = v[k];
      if (skipped(item)) continue;
      if (!first) write(',');
      first = false;
      write(JSON.stringify(k) + ':');
      walk(item, k);
    }
    write('}');
  };
  walk(value, '');
  if (buffer) hasher.update(buffer);
  return hasher.digest('hex');
}

function sha256Json(value) {
  let text;
  try { text = JSON.stringify(value); }
  catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return streamedSha256Json(value);
  }
  return crypto.createHash('sha256').update(text).digest('hex');
}

module.exports = { sha256Json, streamedSha256Json };
