'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const {load} = require('./audit_search_profit_consistency');
const {minimumAtPrice} = require('./build_daily_digest');
const definitions = require('./digest-user-profiles.json');
const digest = require('../data/daily-digest.json');
const root = path.join(__dirname, '..');
const planOf = p => new URL(p.url).searchParams.get('psaPlan');

function verifyPlan(profile) {
  const plan = planOf(profile), own = digest.profiles.find(p => p.id === profile.id);
  const api = load(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), digest.auditAt, {url:profile.url});
  const cards = new Map(api.prepareCalculatedCards(api.state.cards).map(c => [c.id, c]));
  const s = api.state, params = new URL(profile.url).searchParams;
  function verify(section, id, buy, challenge = false) {
    const detail = [section, plan, id, buy].join(' ');
    assert.ok(Number.isFinite(buy) && buy > 0, detail);
    assert.ok(buy >= Number(params.get('purchaseMin')) && buy <= Number(params.get('purchaseMax')), detail);
    const card = cards.get(id);
    s.efficiencyManualPrice = buy;
    const search = api.cardEfficiency(card, undefined, undefined, undefined, 'manual');
    const scenarios = card.decisionScenarios, sale = scenarios[scenarios.adopted].economics.expectedSale;
    const investment = buy + s.fee, profit = sale - investment, roi = profit / investment * 100;
    const meets = (key, value) => assert.ok(Number.isFinite(value) && value >= Number(params.get(key)), detail + ' ' + key + '=' + value);
    meets('effMin', search.annual);
    meets('filterExpProfit', search.profit);
    meets('filterExpRoi', search.roi);
    meets('expProfit', profit);
    meets('expRoi', roi);
    meets('annual', roi * 365 / s.lockDays);
    const ratio = api.purchasePsa9Ratio(card, buy).ratio;
    meets('psa9RatioMin', ratio);
    assert.ok(ratio <= Number(params.get('psa9RatioMax')), detail);
    if (!challenge) meets('headroomMin', (api.purchaseExploration(card).cap / buy - 1) * 100);
    return search;
  }
  for (const p of digest.profiles.filter(p => planOf(p) === plan)) {
    const current = digest.current.ids[p.id], previous = digest.baselineState?.ids[p.id];
    assert.equal(p.count, current.length);
    assert.deepEqual(p.candidates.map(c => c.id), current.slice(0, p.id === profile.id ? current.length : 30));
    if (previous) {
      assert.deepEqual(p.gained.map(c => c.id), current.filter(id => !previous.includes(id)));
      assert.deepEqual(p.lost.map(c => c.id), previous.filter(id => !current.includes(id)));
    }
    for (const c of [...p.candidates, ...p.gained]) verify(p.id, c.id, c.buy);
  }
  const challenge = own.challenge.candidates;
  for (const c of challenge) verify('挑戦', c.id, c.buy, true);
  const today = fs.readFileSync(path.join(root, 'work/challenge-tier-history.jsonl'), 'utf8').trim().split(/\r?\n/)
    .filter(Boolean).map(JSON.parse).filter(r => r.date === digest.date && r.profile === own.id);
  assert.equal(own.challenge.count, challenge.length);
  assert.deepEqual(today.map(r => [r.id,r.basis.buy]), challenge.map(r => [r.id,r.buy]));
  const label = own.name.replace('マイ条件・','').replace('XP（エクスプレス）','XP');
  for (const c of digest.bottomWatch.cards.filter(c => c.plan === label)) {
    assert.equal(c.candidate, digest.current.ids[own.id].includes(c.id), '底値圏 ' + c.id);
  }
  for (const c of [...digest.aiPicks.picks, ...digest.aiPicks.waits].filter(c => c.plan === plan)) {
    assert.ok(digest.profiles.some(p => planOf(p) === plan && p.name === c.profile && p.candidates.some(r => r.id === c.id && r.buy === c.buy)));
    verify('AI', c.id, c.buy);
  }
  for (const row of digest.storeSheet.rows) for (const p of row.plans.filter(p => p.plan === plan)) {
    const trialOnly = challenge.some(c => c.id === row.id) && !own.candidates.some(c => c.id === row.id);
    for (const [label, buy] of Object.entries({...p.limits, cap:p.cap, buy:p.buy})) {
      if (buy == null) continue;
      const search = verify('店頭 ' + label, row.id, buy, trialOnly);
      if (label === 'stress') {
        assert.equal(search.profit, p.stressProfit);
        assert.equal(search.roi, p.stressRoi);
      }
    }
  }
}

if (process.argv[2]) {
  verifyPlan(definitions.find(p => p.id === process.argv[2]));
} else {
  // Just below a displayed boundary must fail, including when today's search passes.
  const state = {fee:1000, lockDays:100, minExpectedProfit:5000, minExpectedRoi:20,
    minAnnualEfficiency:40, minExpectedProfitFilter:4500, minExpectedRoiFilter:20, efficiencyMin:50};
  const search = {profit:5000, roi:20, annual:50};
  const api = {state, cardEfficiency:() => search};
  const card = {decisionScenarios:{adopted:'market', market:{economics:{expectedSale:30000}}}};
  const atPrice = minimumAtPrice(api, card);
  assert.deepEqual(atPrice(24000).reasons, []);
  assert.strictEqual(atPrice(24000), atPrice(24000));
  assert.ok(atPrice(24001).reasons.includes('購入判定の期待利益未達'));
  card.decisionScenarios.market.economics.expectedSale -= 0.01;
  assert.deepEqual(minimumAtPrice(api, card)(24000).reasons, ['購入判定の期待利益未達','購入判定のROI未達']);
  assert.ok(minimumAtPrice(api, {})(24000).reasons.includes('購入判定の年換算算出不可'));
  search.annual = null;
  assert.ok(minimumAtPrice(api, card)(24000).reasons.includes('単体年換算資金効率算出不可'));
  for (const c of [...digest.aiPicks.picks, ...digest.aiPicks.waits]) {
    assert.ok(definitions.some(p => planOf(p) === c.plan), 'AIのプラン ' + c.id);
  }
  for (const p of definitions) execFileSync(process.execPath, [__filename, p.id], {stdio:'inherit', cwd:root});
  console.log('PASS digest minimums: all published plans, prices, gains, losses and challenge history');
}
