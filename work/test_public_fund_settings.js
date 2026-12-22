'use strict';
// Owner 12-22: the published links and pages never carry the owner's funds. The three placeholders give the same results.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const variants = require('./search_profile_variants');
const root = path.join(__dirname, '..');
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const placeholder = {cap:'800000', locked:'0', reserve:'300000'};

let links = 0;
(function check(value) {
  if (typeof value === 'string' && /[?&](?:cap|locked|reserve)=/.test(value)) {
    links++;
    const params = new URL(value).searchParams;
    for (const [key, expected] of Object.entries(placeholder)) assert.equal(params.get(key), expected, key + ' must stay the placeholder');
  } else if (value && typeof value === 'object') Object.values(value).forEach(check);
})(['work/digest-user-profiles.json','work/priority-search-profiles.json','work/priority-search-median-profiles.json'].map(read)
  .concat(require('./audit_search_profit_consistency').specifiedUrl));
assert(links > 10);

// The candidate history saved under the old link text continues under the new one.
const {renamed} = read('work/profile-url-hash-renames.json');
const current = new Set(variants.searchModeProfiles(read('work/priority-search-profiles.json')).map(p => hash(p.url)));
assert.equal(Object.keys(renamed).length, current.size);
for (const next of Object.values(renamed)) assert(current.has(next), 'every carried history belongs to a current link');
const [[oldHash, newHash]] = Object.entries(renamed);
const history = {urlsMatched:['a'], entryPending:{}};
assert.deepEqual(variants.renameSavedHashes({profiles:[{urlHash:oldHash, ...history}, {urlHash:'other'}]}, renamed).profiles,
  [{urlHash:newHash, ...history}, {urlHash:'other'}]);
assert.deepEqual(variants.renameSavedHashes({profiles:[]}, renamed), {profiles:[]});

// 挑戦枠: amounts only from the funds typed on this device; otherwise the shares.
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const start = app.indexOf('function challengeBudget()');
const store = new Map(), config = {challengeShare:10, challengeCardPct:3};
const context = vm.createContext({window:{ChallengeTier:require('../challenge-tier-model')}, challengeConfig:config,
  localStorage:{getItem:key => store.get(key) ?? null}});
const budget = vm.runInContext(app.slice(start, app.indexOf('\n}\n', start) + 2) + 'challengeBudget', context);
assert.equal(budget(), null);
store.set('pokeka-digest-funds', '1000000');
assert.deepEqual({...budget()}, {total:100000, perCard:30000});
assert.doesNotMatch(app, /budget\(challengeConfig, state\.psaCapital\)/);
console.log('public fund settings: ok');
