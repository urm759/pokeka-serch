'use strict';
// The card search and the digest must divide the per-submission charge by the same number of cards.
const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const {load} = require('./audit_search_profit_consistency');
const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8'), html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const profiles = JSON.parse(fs.readFileSync(path.join(__dirname, 'digest-user-profiles.json'), 'utf8'));
const services = JSON.parse(fs.readFileSync(path.join(root, 'data/psa-japan-services.json'), 'utf8'));
const model = require('../psa-plan-model');
const site = 'https://urm759.github.io/pokeka-serch/', at = '2026-12-29T00:00:00.000Z';

const usual = Object.fromEntries(profiles.map(p => {
  const url = new URL(p.url);
  return [url.searchParams.get('psaPlan') || p.id.replace(/^user-/, ''), Number(url.searchParams.get('batch'))];
}));
const kept = JSON.parse(app.match(/const USUAL_SUBMISSION = (\{[^}]*\});/)[1].replace(/(\w+):/g, '"$1":'));
assert.deepEqual(kept, usual, 'the search knows the same usual numbers as the digest profiles');
assert.equal(Number(html.match(/id="submissionCountInput"[^>]*value="(\d+)"/)[1]), usual.priority, 'the search opens with the priority number');

const fee = (plan, batch) => model.costs(services, model.planById(services, plan), batch, 1).total;
const plain = load(app, at, {url: site + '?q=x'}).state;
assert.equal(plain.psaPlan, 'priority');
assert.equal(plain.fee, fee('priority', usual.priority), 'a plain search charges what the digest charges');
for (const p of profiles) {
  const s = load(app, at, {url: p.url}).state;
  assert.equal(s.fee, fee(s.psaPlan, usual[s.psaPlan]), p.id);
}
const formal = load(app, at, {url: site + '?batch=10&psaPlan=priority'}).state;
assert.equal(formal.fee, fee('priority', 10), 'a link that carries its own number keeps it');
console.log('usual submission ok');