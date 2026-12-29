'use strict';
// The card search and the digest must divide the per-submission charge by the same number of cards.
const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const {load} = require('./audit_search_profit_consistency');
const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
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
// The trials beside the search (favourites, the buyback reference) use the usual number of their own plan.
const vm = require('vm'), costs = app.match(/const USUAL_SUBMISSION = [^\n]+[\s\S]*?function psaPlanCosts\([\s\S]*?\n\}/)[0];
const beside = (searched, count, plan) => vm.runInNewContext(costs + '\npsaPlanCosts(plan).total', {
  state: {psaPlan: searched, submissionCount: count, psaServices: services, ccCards: 1}, window: {PsaPlanModel: model}, plan: model.planById(services, plan)});
assert.equal(beside('priority', usual.priority, 'value'), fee('value', usual.value));
assert.equal(beside('value', usual.value, 'priority'), fee('priority', usual.priority));
assert.equal(beside('value', 10, 'priority'), fee('priority', 10), 'a number typed in goes for every plan');
assert.equal(beside('value', 6, 'value'), fee('value', 6));
assert.match(app, /fee: psaPlanCosts\(plan, psaPlan\)\.total/, 'the reference compares with the plan of the search, not with the one it set a moment ago');
console.log('usual submission ok');