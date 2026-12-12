const {ORIGIN} = require('./magi_listing');
const {adoptionHours, REFRESH_HOURS} = require('./formal_freshness_queue');
const {isSuspectedCardMismatch, shopObservation} = require('../decision-model');
const idsByCategory = require('./magi-category-cards.json');

const HOUR = 3600000;
const DAILY_LIMIT = 12;
const INTERVAL = 15000;
const PSA10_CATEGORY = '344';
const PSA10_PAGE_SIZE = 120;
const PSA10_PAGE_LIMIT = 5;
const DAILY = ['251', '171'];
const ROTATING = '288 315 275 286 336 339 173 244 295 337 334 314 323 324 321 217 293 294 245'.split(' ');
const FRESH_FOR = adoptionHours.shopStateA * HOUR;
const pageUrl = category => ORIGIN + '/product-list/' + category + '?num=120&available=1&order=desc';
const psa10PageUrl = page => pageUrl(PSA10_CATEGORY) + (page > 1 ? '&page=' + page : '');
const psa10PageCount = total => Math.min(PSA10_PAGE_LIMIT, Math.max(1, Math.ceil(total / PSA10_PAGE_SIZE)));

function fresh(at, now) {
  const age = now - Date.parse(at);
  return age >= 0 && age <= FRESH_FOR;
}

function plan(checkpoint, {now, deadlines, digest, refreshTargets, shops}) {
  const nextRun = now + REFRESH_HOURS * HOUR;
  const urgent = new Set((deadlines.formal || [])
    .filter(card => card.dependencies?.some(dep => dep.source === 'magi' && Date.parse(dep.deadlineAt) <= nextRun))
    .map(card => card.id));
  const candidates = new Set((deadlines.previous || []).map(card => card.id));
  for (const id of (digest.profiles || []).flatMap(profile =>
    [...(profile.candidates || []), ...(profile.lost || [])].map(card => card.id))) candidates.add(id);
  const observedIds = new Map();
  for (const row of Object.values(checkpoint.products)) {
    if (candidates.has(row.id) && Date.parse(row.observedAt) + FRESH_FOR <= nextRun) urgent.add(row.id);
    if (!observedIds.has(row.category)) observedIds.set(row.category, []);
    observedIds.get(row.category).push(row.id);
  }
  const targetIds = new Set(refreshTargets.ids || []);
  const storeSummaries = Object.entries(shops);
  const ranked = (checkpoint.remaining.length ? checkpoint.remaining : ROTATING).map(category => {
    const ids = new Set([...(idsByCategory[category] || []), ...(observedIds.get(category) || [])]);
    const score = [0, 0, 0];
    for (const id of ids) {
      if (urgent.has(id)) score[0]++;
      if (!targetIds.has(id)) continue;
      const shopCount = storeSummaries.filter(([source, shop]) => {
        const row = shop[id];
        if (!(row?.[source + 'Price'] > 0) || row.conditionAccepted === false || row.priceQuarantined === true
          || isSuspectedCardMismatch(row)) return false;
        const at = shopObservation(row).priceAt;
        return fresh(at, now) && fresh(at, nextRun);
      }).length;
      if (shopCount === 1) score[1]++;
      else if (!shopCount) score[2]++;
    }
    // SM promo can renew the same BEAMS offer when the series page missed it.
    if (category === '288' && checkpoint.pages['251'] && !checkpoint.pages['251'].beamsSeen) score[0]++;
    return {category, score, last: Date.parse(checkpoint.pages[category]?.at) || 0};
  }).sort((a, b) => b.score[0] - a.score[0] || b.score[1] - a.score[1] || b.score[2] - a.score[2]
    || a.last - b.last || ROTATING.indexOf(a.category) - ROTATING.indexOf(b.category));
  return [...DAILY, ...ranked.map(page => page.category)].slice(0, DAILY_LIMIT);
}

module.exports = {DAILY_LIMIT, INTERVAL, ROTATING, pageUrl, fresh, plan,
  PSA10_CATEGORY, PSA10_PAGE_SIZE, psa10PageUrl, psa10PageCount};
