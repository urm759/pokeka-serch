const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const psa = require('../psa-plan-model');

const serviceFile = 'data/psa-japan-services.json';
const profileFile = 'work/digest-user-profiles.json';
const hash = value => createHash('sha256').update(value).digest('hex');
const readText = (root, file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const day = at => new Date(at + 9 * 3600000).toISOString().slice(0, 10);
const DAY = 86400000;

function readInputs(root) {
  const source = readText(root, serviceFile);
  const profiles = readText(root, profileFile);
  return {services: JSON.parse(source), profiles: JSON.parse(profiles),
    sourceHash: hash(source), profileHash: hash(profiles)};
}

function terms(services) {
  const fields = ['id', 'name', 'price', 'businessDays', 'calendarDays', 'declaredValueMax', 'available',
    'acceptingFrom', 'validationStatus', 'membershipRequired', 'membershipAnnualFee', 'minCardsPerSubmission', 'maxCardsPerMonth'];
  return {handlingFee: services.handlingFee, submissionFees: ['handlingFee', 'insurance'].map(key => services.submissionFees?.[key]),
    plans: services.plans.slice().sort((a, b) => a.id.localeCompare(b.id)).map(plan =>
      Object.fromEntries(fields.map(key => [key, plan[key]])))};
}

function publication(inputs, previous, now) {
  const {services, sourceHash, profileHash} = inputs;
  const current = terms(services);
  const termsHash = hash(JSON.stringify(current));
  const today = day(now);
  const sourceDate = String(services.updatedAt ?? '').match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  const changeDate = previous?.termsHash === termsHash ? previous.changeDate
    : previous ? today : sourceDate && sourceDate <= today ? sourceDate : today;
  const elapsed = Date.parse(today) - Date.parse(changeDate);
  const note = elapsed >= 0 && elapsed < 7 * DAY
    ? `PSA の納期・料金が変わりました（${changeDate}）：${[...current.plans].sort((a, b) =>
      Number(b.id === 'priority') - Number(a.id === 'priority')).map(plan => {
      if (plan.available === false) return `${plan.name} 受付停止`;
      if (psa.problem(plan)) return `${plan.name} 受付・条件確認中`;
      return `${plan.name} ${plan.businessDays}営業日・${plan.price.toLocaleString('ja-JP')}円`;
    }).join('、')}`
    : null;
  return { sourceHash, profileHash, termsHash, changeDate, note };
}

module.exports = {readInputs, publication, serviceFile, profileFile};
