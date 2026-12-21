const fs = require('node:fs');
const path = require('node:path');
const { FILE, SOURCE } = require('../market-source-freshness.mjs');
const { atomicWrite } = require('./acquisition_retry');

function readFreshness(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, FILE), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function recordFreshness(root, { payloadHash, observedAt }) {
  const previous = readFreshness(root);
  const samePayload = previous?.version === 1 && previous.source === SOURCE && previous.payloadHash === payloadHash;
  const previousFirst = Date.parse(previous?.firstSeenAt);
  const firstSeenAt = samePayload && previousFirst <= Date.parse(observedAt) ? previous.firstSeenAt : observedAt;
  const freshness = { version: 1, source: SOURCE, payloadHash, firstSeenAt, lastCheckedAt: observedAt };
  atomicWrite(path.join(root, FILE), freshness, 0);
  return freshness;
}

module.exports = { readFreshness, recordFreshness };
