const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../psa-plan-model');
const services = require('./fixtures/psa-japan-services.json');
const { load } = require('./audit_search_profit_consistency');

const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const at = '2026-12-02T12:00:00+09:00';
const open = query => load(app, at, { url: 'https://example.test/?' + query, fixedModelClock: true, psaServices: services });
const unaffiliated = 'Collectors Club 未入会・バルクは比較試算のみ';
const minimum = 'バルクは1回15枚以上が必要';

const bulk = open('psaPlan=bulk');
// Handling fee 550 and insurance 3,400 are charged once per submission (owner 2026-12-07): 3,950 / 10 cards.
assert.equal(bulk.state.fee, 3980 + Math.ceil((550 + 3400) / 10) + Math.ceil(29980 / 180));
assert.equal(bulk.state.fee, 4542);
assert.match(bulk.getPsaPlanSummary(), /申込ごとの事務手数料・保険 ¥3,950÷10枚 ¥395/);
const batch = open('psaPlan=priority&batch=20');
assert.equal(batch.state.fee, 11980 + Math.ceil(3950 / 20), 'more cards per submission lower each card\'s share');
assert.equal(bulk.state.ccCards, 180);
assert.equal(bulk.state.lockDays, 133); // 2026-12-18 改定: バルク 90営業日（約126日）＋7日
assert.match(bulk.getPsaPlanSummary(), /年会費 ¥29,980÷180枚＝¥167\/枚/);
assert(bulk.getPsaPlanSummary().includes(unaffiliated));
assert(bulk.getPsaPlanSummary().includes(minimum));
assert(!bulk.buildShareUrl().searchParams.has('fee'), 'derived amounts stay linked to plan and annual card count');

const member = open('psaPlan=bulk&ccMember=1&ccCards=600&batch=14&lock=91');
assert.equal(member.state.fee, 3980 + Math.ceil(3950 / 14) + 50);
assert.equal(member.state.fee, 4313);
assert.match(member.getPsaPlanSummary(), /年会費 ¥29,980÷600枚＝¥50\/枚/);
assert(member.getPsaPlanSummary().includes(minimum));
assert(!member.getPsaPlanSummary().includes(unaffiliated));
const shared = member.buildShareUrl().searchParams;
assert.equal(shared.get('ccMember'), '1');
assert.equal(shared.get('ccCards'), '600');
assert(!shared.has('fee'));

const held = open('psaPlan=bulk&ccCards=600&batch=15&lock=91');
assert.equal(held.state.fee, 3980 + Math.ceil(3950 / 15) + 50, "same plan and membership; only the cards per submission differ");
assert(!held.getPsaPlanSummary().includes(minimum));
assert.equal(held.state.lockDays, 91, 'legacy lock overrides stay explicit');
function decision(api) {
  const fixture = api.state.cards.find(card => card.id === 'x-122054');
  assert(fixture);
  return api.prepareCalculatedCards([fixture])[0];
}
const hold = decision(held);
assert.equal(hold.purchaseDecision.verdict, '要確認');
assert(hold.purchaseDecision.reasons.includes(unaffiliated));
assert(!hold.forecastPeriodMismatch, 'the membership hold applies even on the 91-day horizon');
assert.equal(held.presetQualifications(hold).now, false);
assert(!decision(member).purchaseDecision.reasons.some(reason => reason.includes('15枚') || reason === unaffiliated));

const value = open('psaPlan=value&ccMember=1&ccCards=600');
assert.equal(value.state.fee, 4980 + 395);
assert.equal(value.state.lockDays, 112); // 2026-12-18: 75営業日（約105日）＋7日
assert(!value.getPsaPlanSummary().includes('年会費'));
assert(!value.getPsaPlanSummary().includes('週5営業日'));
assert.match(value.getPsaPlanSummary(), /公式告知/);
const priority = open('psaPlan=priority');
assert.equal(priority.state.lockDays, 70); // 2026-12-18: 45営業日（約63日）＋7日
assert.match(priority.getPsaPlanSummary(), /資金ロック目安 70日/);

const legacy = open('psaPlan=value&fee=6980&lock=175');
assert.equal(legacy.state.fee, 6980);
assert.equal(legacy.state.lockDays, 175);
assert.equal(legacy.buildShareUrl().searchParams.get('fee'), '6980');
assert.match(legacy.getPsaPlanSummary(), /URL の鑑定費 ¥6,980 は現在の公式料金 ¥5,375 と違います/);
assert(!open('psaPlan=value&fee=5375').getPsaPlanSummary().includes('と違います'));
const explicitBulk = open('psaPlan=bulk&fee=4375&ccMember=1&ccCards=0');
assert.equal(explicitBulk.state.ccCards, 1);
assert.equal(explicitBulk.state.fee, 4375);
assert(!explicitBulk.getPsaPlanSummary().includes('と違います'), 'compare a URL fee with the official plan and handling fees');

const bulkPlan = services.plans.find(plan => plan.id === 'bulk');
for (const key of ['price','businessDays','calendarDays','declaredValueMax']) {
  assert(model.problem({ ...bulkPlan, [key]: null }), 'bulk requires ' + key);
}
assert.equal(model.problem(bulkPlan), null);
const regularTable = services.plans.filter(plan => plan.id !== 'bulk').map(plan =>
  plan.name + ' ￥' + plan.price + '/枚 予定納期：' + plan.businessDays + '営業日 日数換算：約' + plan.calendarDays + '日 申告価格：￥' + plan.declaredValueMax + '以下'
).join(' ');
const bulkTable = '￥3,980/枚 予定納期：120営業日 日数換算：約168日 申告価格：￥80,000以下';
for (const heading of ['バルク', 'バルク <span>COLLECTORS CLUB</span>']) {
  const parsed = model.parse(heading + ' ' + bulkTable + ' ' + regularTable);
  assert(parsed.every(row => row.plan));
  assert.deepEqual(parsed.find(row => row.id === 'bulk').plan, {
    id: 'bulk', name: 'バルク', price: 3980, businessDays: 120, calendarDays: 168, declaredValueMax: 80000, available: true,
  });
}
assert(!model.parse('案内：バルクには入会が必要です。 ' + regularTable).some(row => row.id === 'bulk'));
assert.equal(model.parse('バルク ￥3,980/枚 ' + regularTable).find(row => row.id === 'bulk').plan, null);
console.log('PASS PSA bulk pricing, URL settings, membership hold, current plan terms and official table parsing');
