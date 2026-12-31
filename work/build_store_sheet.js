const { readHistory } = require('./history_partitions');
'use strict';
// Store sheet (店頭用の上限早見表): for buying at a real shop, one line per card with the price to stay under.
// Cards: today's formal and owner candidates, plus owner cards with one shop price close to the store line.
// Display only: the cap is the site's own operational limit; nothing here changes caps, verdicts or conditions.
const fs = require('node:fs'), path = require('node:path');
const popModel = require('../gemrate-pop-model');
const {digestPurchase} = require('./build_daily_digest');
const shopPriceLows = require('./shop_price_lows');

const CAUTION_RATIO = 0.7; // a price under 70% of the cap is shown as "check why it is cheap" (reference only)
// Shop sales are mostly 10-20% off, so cards priced online up to 20% over the cap are the ones a sale can bring
// under the cap (owner decision 2026-12-07). The rest are folded away, not removed.
const REACH_PCT = 20;
const PSA9_NEAR_PSA10_PCT = 90;
const PSA9_JUMP_PCT = 30;
const PSA10_JUMP_LIMIT_PCT = 10;
// 2026-12-13: 90th percentile of 196 measurable stage 2 cards (4.9041%), rounded to 0.1 percentage points.
const POP_SURGE_MEASURED_ON = '2026-12-13';
const POP_SURGE_MIN_PCT = 4.9;
const DAY = 86400000;
// A card's own PSA official record under this share of PSA10 gets the "PSA10 rate is low" chip (display only;
// the rate itself is already in the profit and limits). Owner 12-13: the rate shown follows the calculation.
const OWN_SOURCES = new Map([['PSA公式取得率', 'このカードのPSA公式実績'], ['累計＋最近の鑑定', 'このカードの累計＋最近の鑑定']]), OFFICIAL_LOW_RATE = 0.5;
const read = (root, file, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch { return fallback; } };
const planLabels = new Map([['value', 'バリュー'], ['priority', 'プライオリティ']]);

function submissionPlan(profile) {
  for (const url of [profile.url, profile.effectiveUrl, profile.entry?.effectiveUrl]) {
    if (!url) continue;
    try {
      const plan = new URL(url, 'https://example.invalid').searchParams.get('psaPlan');
      if (planLabels.has(plan)) return plan;
    } catch { /* Try the next available URL. */ }
  }
  return null;
}

const prefers = (source, previous) =>
  !previous || (source.own === previous.own ? source.cap < previous.cap : source.own);

function compareRows(a, b) {
  const flagged = row => row.risks.some(risk => risk === 'サイト判定は見送り' || risk === '条件から外れかけ（境目）');
  const roi = row => row.plans[0]?.stressRoi ?? -Infinity;
  // Owner 12-24: the best use of the money first, by the capital efficiency at the line (the better plan of the card).
  const annual = row => Math.max(-1e9, ...row.plans.map(plan => plan.stressAnnual ?? -1e9));
  // Cards that need a shop discount still come after everything that can be bought now.
  return Number(!!a.storeOnly) - Number(!!b.storeOnly) || Number(flagged(a)) - Number(flagged(b)) || annual(b) - annual(a) ||
    (a.storeOnly && a.storeOnly.offPct - b.storeOnly.offPct) || (roi(a) === roi(b) ? 0 : roi(b) - roi(a)) ||
    String(a.name).localeCompare(String(b.name), 'ja');
}

const popSurgeComparison = popModel.recentGrowth;

function popSurgeSignal(id, gemrate, referenceDay, trades30 = 0) {
  const pop = gemrate?.cards?.[id], summary = gemrate?.population?.cards?.[id];
  const recent = popSurgeComparison(pop, summary, referenceDay);
  if (!recent || recent.rate < POP_SURGE_MIN_PCT) return null;
  const w30 = summary[3][1], w75 = summary[3][2];
  const earlierSpan = w75 ? (popModel.day(w30[0]) - popModel.day(w75[0])) / DAY : 0;
  return {pct30: recent.rate, recentDaily: recent.daily,
    earlierDaily: earlierSpan >= 7 ? (w30[1] - w75[1]) / earlierSpan : null, asOf: pop[3],
    span: recent.span, increase: recent.delta, trades30,
    monthlyIncrease: recent.daily * 30, monthlyGrowthRate: recent.daily * 30 / pop[1] * 100};
}

const supplyGrowthComparison = popModel.growthComparison;

function addPopSurges(rows, gemrate, date, cards) {
  const candidates = [];
  const referenceDay = popModel.day(date);
  for (const row of rows) {
    const signal = popSurgeSignal(row.id, gemrate, referenceDay, Number(cards.get(row.id)?.p10tv30 || 0));
    if (signal) candidates.push({row, signal});
  }

  // Keep the ordinary sheet's warning threshold when single-shop rows are added.
  const ordinary = row => row.plans.some(plan => !plan.singleSource && !plan.storeOnly);
  const ordinarySurges = candidates.filter(({row}) => ordinary(row));
  const maxMarked = Math.floor(rows.filter(ordinary).length / 5);
  let thresholdPct = POP_SURGE_MIN_PCT;
  if (ordinarySurges.length > maxMarked) {
    const firstExcluded = ordinarySurges.sort((a, b) => b.signal.pct30 - a.signal.pct30)[maxMarked].signal.pct30;
    // Raise the line to the next tenth of a point, including when several cards tie at the cutoff.
    thresholdPct = (Math.floor(firstExcluded * 10) + 1) / 10;
  }
  for (const { row, signal } of candidates) {
    if (signal.pct30 >= thresholdPct) row.popSurge = signal;
  }
  return { thresholdPct, measuredOn: POP_SURGE_MEASURED_ON };
}

function psa9MarketWarnings(psa9, psa10, previous) {
  const oldPsa9 = previous?.psa9, oldPsa10 = previous?.psa10;
  if (![psa9, psa10].every(n => Number.isFinite(n) && n > 0)) return {};
  return {
    ...(psa9 * 100 >= psa10 * PSA9_NEAR_PSA10_PCT && {psa9ToPsa10Pct: Math.round(psa9 / psa10 * 100)}),
    ...([oldPsa9, oldPsa10].every(n => Number.isFinite(n) && n > 0) && psa9 * 100 > oldPsa9 * (100 + PSA9_JUMP_PCT) &&
      psa10 * 100 < oldPsa10 * (100 + PSA10_JUMP_LIMIT_PCT) && {previousPsa9: oldPsa9}),
  };
}

function build(root, digest, owners, previousSheet, previousDate) {
  const profileLimits = new Map();
  const profiles = (digest?.profiles || []).map(p => {
    const owner = owners?.get(submissionPlan(p));
    const limits = owner?.storeSheetLimits || {};
    profileLimits.set(p.id, limits);
    const ownBuys = new Map((owner?.rows || []).filter(r => r.qualified).map(r => [r.id, digestPurchase(r).buy]));
    const challengeBuys = new Map((owner?.challengeRows || []).map(r => [r.id, r.buy]));
    function checked(rows, challenge = false) {
      return (rows || []).flatMap(c => {
        const lines = limits[c.id];
        if (!lines || ![lines.store, lines.online, lines.stress, lines.cap].some(n => n > 0)) return [];
        const passed = challenge ? p.id === owner.id && challengeBuys.get(c.id) === c.buy
          : owner.prices?.[c.id]?.[c.buy]?.length === 0 || p.id === owner.id && ownBuys.get(c.id) === c.buy;
        if (!Number.isFinite(c.buy) || !passed) return [];
        const cap = c.cap > 0 && lines.cap > 0 ? Math.min(c.cap, lines.cap) : null;
        return [{...c, cap: cap >= (lines.minimumBuy ?? owner.plan.purchaseMin) ? cap : null}];
      });
    }
    const candidateIds = new Set((p.candidates || []).concat(p.challenge?.candidates || []).map(c => c.id));
    const singleSources = p.id === owner?.id ? (owner.storeSheetSingleSources || []).filter(c => !candidateIds.has(c.id)) : [];
    const storeOnlys = p.id === owner?.id ? (owner.storeSheetStoreOnlys || []).filter(c => !candidateIds.has(c.id)) : [];
    return {...p, candidates: checked(p.candidates), ...(p.challenge && {challenge: {...p.challenge, candidates: checked(p.challenge.candidates, true)}}), singleSources, storeOnlys};
  });
  const result = assemble(root, {...digest, profiles}, profileLimits, previousSheet, previousDate);
  if (!result) return result;
  const missing = missingCandidates(digest.profiles, profileLimits, result.rows);
  return missing.length ? {...result, missing} : result;
}

// Owner 12-23: a card can stay in the owner's candidates while its row leaves the sheet, and nothing said so.
// The headline names every such card with the reason, for as long as it lasts.
function missingCandidates(profiles, profileLimits, rows) {
  const plansOnSheet = new Map(rows.map(row => [row.id, new Set(row.plans.map(p => p.plan))]));
  return profiles.filter(p => /^user-/.test(p.id || '')).flatMap(p => {
    const plan = submissionPlan(p);
    return (p.candidates || []).filter(c => !plansOnSheet.get(c.id)?.has(plan)).map(c => {
      const lines = profileLimits.get(p.id)?.[c.id], line = lines?.uncheckedStress, minimumBuy = lines?.minimumBuy;
      return {id: c.id, name: c.name, profile: p.id, ...(line > 0 && {line}), ...(minimumBuy > 1 && {minimumBuy}),
        reason: !lines || line === undefined ? 'unchecked' : !(line > 0) ? 'no-line' : line < minimumBuy ? 'below-minimum' : 'conditions'};
    });
  });
}

// In stock at a shop now, between a plan's lowest buy price and its ギリギリライン. `since` is the first digest that said so
// (unknown for rows without an earlier digest to compare), so the page can point out what became buyable in the last day.
function buyableNow(shopNow, plans, risks, previous, at) {
  const fits = shopNow && !risks.includes('サイト判定は見送り') ?
    plans.filter(p => p.limits?.stress > 0 && shopNow.price <= p.limits.stress && shopNow.price >= (p.minimumBuy || 0)) : [];
  if (!fits.length) return null;
  const since = previous?.buyNow ? previous.buyNow.since : previous && Object.hasOwn(previous, 'shopNow') ? at || null : null;
  return {plans: fits.map(p => p.plan), since: since || null, ...(since && at && Date.parse(at) - Date.parse(since) < DAY && {fresh: true})};
}

const cardImage = card => /^https:\/\/[a-z0-9.-]+\.r2\.dev\/[\w./-]+\.(webp|png|jpe?g)$/i.test(card?.img || '') ? card.img : null;
// Cards that left the sheet show the same picture as the rows on it (owner 2026-12-24).
function withImages(root, rows) {
  const wanted = new Set(rows.map(row => row.id)), images = new Map(), catalog = wanted.size ? read(root, 'data/pokemon-cards.json', []) : [];
  for (const card of Array.isArray(catalog) ? catalog : catalog?.cards || []) if (wanted.has(card?.id) && cardImage(card)) images.set(card.id, card.img);
  return rows.map(({ img, ...row }) => images.has(row.id) ? { ...row, img: images.get(row.id) } : row);
}

function assemble(root, digest, profileLimits = new Map(), previousSheet, previousDate) {
  if (!digest?.profiles?.length) return null;
  const history = readHistory(root, 'work/market_stability_history.json')?.cards || {};
  const gemrate = read(root, 'data/gemrate-reference-summary.json', null);
  const rateRef = read(root, 'data/psa10-rate-reference.json', null);
  const lookup = require('./psa10_rate_reference').lookup;
  const byId = new Map();
  const lineSources = new Map();
  const plansById = new Map();
  const flags = new Map();
  const amount = value => Number.isFinite(value) && value > 0 ? value : null;
  // A cap-less challenge appearance fills a missing card row without replacing a regular row.
  const cappedIds = new Set(digest.profiles.flatMap(p =>
    (p.candidates || []).concat(p.challenge?.candidates || []).filter(c => c?.cap > 0).map(c => submissionPlan(p) + '/' + c.id)));
  for (const profile of digest.profiles) {
    const lists = [profile.candidates, profile.challenge?.candidates];
    const own = /^user-/.test(profile.id || '');
    const from = own ? 'マイ条件' : '正式条件';
    const plan = submissionPlan(profile);
    if (own && profile.url && !plan) continue;
    for (const list of lists) for (const c of list || []) {
      const challenge = list === profile.challenge?.candidates;
      const limits = profileLimits.get(profile.id)?.[c?.id];
      if (!c?.id || (!(c.cap > 0) && (challenge ? cappedIds.has(plan + '/' + c.id) : !limits?.stress && !limits?.online))) continue;
      const cap = amount(c.cap);
      // Risk facts that the collapsed details would otherwise hide (owner 2026-12-11: a quick look must not lead to a loss).
      const flag = flags.get(c.id) || { regular: false, challenge: false, steady: false, pass: false, skip: false };
      if (!challenge) flag.regular = true;
      flag.skip ||= c.verdict === '見送り';
      if (!c.boundary) flag.steady = true;
      if (c.verdict && c.verdict !== '見送り') flag.pass = true;
      flags.set(c.id, flag);
      const online = cap != null && !c.stockWatch && !c.referenceBuy && c.fresh !== false ? amount(c.buy) : null;
      const economics = c.onlineEconomics ?? (Object.hasOwn(c, 'profitBuy') ? null : c);
      const source = { plan, own, cap, buy: online,
        profit: online != null && Number.isFinite(economics?.profit) ? Math.round(economics.profit) : null,
        roi: online != null && Number.isFinite(economics?.roi) ? economics.roi : null,
        stressProfit: Number.isFinite(limits?.stressProfit) ? limits.stressProfit : null,
        stressRoi: Number.isFinite(limits?.stressRoi) ? limits.stressRoi : null, stressAnnual: limits?.stressAnnual, missNet: limits?.missNet,
        limits: { store: amount(limits?.store), online: amount(limits?.online), stress: amount(limits?.stress) },
        minimumBuy: limits?.minimumBuy,
        hitRate: Number.isFinite(limits?.hitRate) ? limits.hitRate : null, hitRateSource: limits?.hitRateSource || null, hitRateAll: limits?.hitRateAll,
      };
      if (prefers(source, lineSources.get(c.id))) lineSources.set(c.id, source);
      if (!plansById.has(c.id)) plansById.set(c.id, new Map());
      const plans = plansById.get(c.id);
      const previousPlan = plans.get(plan);
      const origins = previousPlan?.from || new Set();
      origins.add(from);
      plans.set(plan, { source: prefers(source, previousPlan?.source) ? source : previousPlan.source, from: origins });
      const prev = byId.get(c.id);
      if (prev) {
        // The same card under two conditions: keep the lower (stricter) cap.
        if (cap != null && (prev.cap == null || cap < prev.cap)) prev.cap = cap;
        if (online != null && (prev.buy == null || online < prev.buy)) { prev.buy = online; prev.store = c.store || null; }
        if (!prev.from.includes(from)) prev.from.push(from);
        continue;
      }
      byId.set(c.id, { id: c.id, name: c.name, cap, buy: online, store: online != null ? c.store || null : null, from: [from] });
    }
  }
  for (const profile of digest.profiles) {
    const plan = submissionPlan(profile);
    for (const {id, name, limits, singleSource, storeOnly, verdict} of [...(profile.singleSources || []), ...(profile.storeOnlys || [])]) {
      const plans = plansById.get(id) || new Map();
      if (plans.has(plan)) continue;
      const source = {plan, own: true, cap: null, buy: null, profit: null, roi: null,
        stressProfit: limits.stressProfit ?? null, stressRoi: limits.stressRoi ?? null, stressAnnual: limits.stressAnnual, missNet: limits.missNet,
        limits: {store: amount(limits.store), online: amount(limits.online), stress: amount(limits.stress)},
        minimumBuy: limits.minimumBuy, hitRate: limits.hitRate, hitRateSource: limits.hitRateSource, hitRateAll: limits.hitRateAll, ...(singleSource && {singleSource}), ...(storeOnly && {storeOnly})};
      plans.set(plan, {source, from: new Set(['マイ条件'])});
      plansById.set(id, plans);
      if (!byId.has(id)) {
        byId.set(id, {id, name, cap: null, buy: null, store: null, from: ['マイ条件']});
        flags.set(id, {regular: true, steady: true, skip: verdict === '見送り'});
        lineSources.set(id, source);
      }
    }
  }
  // Card images from the site's own image bucket, so the sheet shows which card it is at a glance (owner 2026-12-11).
  const images = new Map(), cards = new Map();
  const previousRows = new Map((previousSheet?.rows || []).map(row => [row.id, row]));
  const catalog = read(root, 'data/pokemon-cards.json', []);
  for (const card of Array.isArray(catalog) ? catalog : catalog?.cards || []) {
    if (!byId.has(card?.id)) continue;
    cards.set(card.id, card);
    if (cardImage(card)) images.set(card.id, card.img);
  }
  const shopPrices = shopPriceLows.load(root);
  const rows = [...byId.values()].map(r => {
    const last = history[r.id]?.at(-1), own = gemrate?.cards?.[r.id], ref = rateRef && lookup(rateRef, r.id);
    // PSA10 change over about a week, from the same daily history (display only).
    const weekAgo = last && last[2] > 0 ? [...history[r.id]].reverse().find(e => e[2] > 0 &&
      Date.parse(last[0]) - Date.parse(e[0]) >= 7 * 86400e3) : null;
    const psa10Change7 = weekAgo ? Math.round((last[2] / weekAgo[2] - 1) * 1000) / 1000 : null; // fraction, e.g. -0.031
    const primary = lineSources.get(r.id);
    // 12-13: show the PSA10 rate the caps and profits were calculated with (e.g. this card's PSA population),
    // not a separate GemRate/group figure; 25 of 42 rows differed, some by 30 points.
    const used = Number.isFinite(primary.hitRate) ? primary.hitRate : null;
    const usedSource = used == null ? null : OWN_SOURCES.get(primary.hitRateSource) || primary.hitRateSource || '計算の想定';
    const rate = used ?? (own && own[2] > 0 ? own[1] / own[2] : ref ? ref.median : null);
    const planGroups = plansById.get(r.id);
    // The existing headline takes precedence when a formal-only plan has a lower cap.
    const otherPlans = [...planGroups.values()].filter(group => group.source.plan !== primary.plan)
      .sort((a, b) => a.source.cap - b.source.cap);
    const plans = [planGroups.get(primary.plan), ...otherPlans].map(({ source, from }) => ({
      plan: source.plan, label: planLabels.get(source.plan) || 'プラン不明', from: [...from],
      ...(source.minimumBuy > 0 && {minimumBuy:source.minimumBuy}),
      cap: source.cap, limits: source.limits, buy: source.buy, profit: source.profit, roi: source.roi,
      stressProfit: source.stressProfit, stressRoi: source.stressRoi,
      ...(Number.isFinite(source.stressAnnual) && {stressAnnual: Math.round(source.stressAnnual * 10) / 10}),
      ...(Number.isFinite(source.missNet) && {missNet: source.missNet}),
      ...(source.singleSource && {singleSource: source.singleSource}),
      ...(source.storeOnly && {storeOnly: source.storeOnly}),
    }));
    const flag = flags.get(r.id);
    const risks = [];
    if (!flag.pass && (r.cap != null || flag.skip)) risks.push('サイト判定は見送り');
    if (!flag.steady) risks.push('条件から外れかけ（境目）');
    if (!flag.regular) risks.push('挑戦枠のみ（ふつうの条件には届かない）');
    const card = cards.get(r.id);
    const psa9 = amount(card?.snkPsa9Price), psa10 = last?.[2] > 0 ? last[2] : null;
    const previous = previousRows.get(r.id);
    const singleSourcePlans = plans.filter(p => p.singleSource);
    const singleSourceAdded = singleSourcePlans.length > 0 && (
      singleSourcePlans.some(p => !previous?.plans?.some(old => old.plan === p.plan)) ||
      previousDate === digest.date && previous?.singleSourceAdded);
    const warnings = psa9MarketWarnings(psa9, psa10, previous);
    // Owner 12-23 ("where else could it be cheap"): the cheapest shop in stock now, also when the online cap is empty,
    // and how often the last 30 days reached today's highest ギリギリライン. Display only.
    const offer = shopPrices.rows?.[r.id], line = Math.max(0, ...plans.map(p => p.limits?.stress || 0));
    const shopNow = offer?.price > 0 ? {price: offer.price, store: offer.source, at: offer.at, ...(offer.url && {url: offer.url})} : null;
    const buyNow = buyableNow(shopNow, plans, risks, previousRows.get(r.id), digest.generatedAt);
    const low30 = shopPrices.rows && !(shopNow?.price <= line) ? shopPriceLows.summary(shopPrices.lows, r.id, line, digest.date) : null;
    return { ...r, ...(shopPrices.rows && {shopNow}), ...(buyNow && {buyNow}), ...(low30 && {low30}), limits: primary.limits, plans, risks, psa9, psa10,
      ...(singleSourcePlans.length && {singleSource: singleSourcePlans[0].singleSource}),
      ...(singleSourceAdded && {singleSourceAdded: true}),
      ...(plans.every(p => p.storeOnly) && {storeOnly: plans.map(p => p.storeOnly).sort((a, b) => a.offPct - b.offPct)[0]}),
      ...warnings,
      ...((warnings.psa9ToPsa10Pct != null || warnings.previousPsa9 != null) && typeof card?.snkUrl === 'string' && card.snkUrl.startsWith('https://snkrdunk.com/') && { snkUrl: card.snkUrl }),
      psa10At: last?.[2] > 0 ? last[0] : null, psa10Change7, img: images.get(r.id) || null,
      rate: rate == null ? null : Math.round(rate * 1000) / 1000,
      // The all-time rate, only when the used rate is far from it (gemrate-pop-model RATE_APART). Display only.
      ...(used != null && Number.isFinite(primary.hitRateAll) && {rateAll: Math.round(primary.hitRateAll * 1000) / 1000}),
      rateSource: used != null ? usedSource : own && own[2] > 0 ? 'このカード' : ref ? ref.label + 'の中央値' : null,
      // The card's own rate decides the caution when known; otherwise its era/kind group does. PSA official
      // records run lower than the GemRate-based group medians, so they get their own line (half or fewer PSA10).
      low: used != null && OWN_SOURCES.has(primary.hitRateSource) ? rate < OFFICIAL_LOW_RATE
        : used != null || (own && own[2] > 0) ? rate < (rateRef?.lowMedian ?? 0.75) : !!ref?.low, caution: r.cap == null ? null : Math.floor(r.cap * CAUTION_RATIO / 100) * 100,
      // Discount from the online price needed to reach the cap (0 when already at or under it).
      needOff: r.buy == null ? null : Math.max(0, Math.round((1 - r.cap / r.buy) * 1000) / 1000),
      // Within reach: online price at most REACH_PCT over the highest ギリギリライン of the card's plans (owner 12-13:
      // at a shop the owner looks for that line), or over the cap when no line exists, or no online price at all.
      reach: r.buy == null || r.buy <= (Math.max(0, ...plans.filter(p => !p.singleSource && !p.storeOnly).map(p => p.limits?.stress || 0)) || r.cap) * (1 + REACH_PCT / 100) };
  }).sort(compareRows);
  const popSurgeRule = addPopSurges(rows, gemrate, digest.date, cards);
  return { count: rows.length, reachPct: REACH_PCT, reachCount: rows.filter(r => r.reach).length, cautionRatio: CAUTION_RATIO, rows, popSurgeRule,
    note: '上限は状態Aで見た目に問題がない1枚が前提です。店頭の実質買値（ポイント・クーポン後）がプランの対象買値の下限からギリギリラインの間なら仕入れ候補です。上限の7割を切るほど安いときは、状態・版の違いなど安い理由を確かめてください。表示だけで、計算・上限・条件は変えません。',
    reachNote: `通販の値段がギリギリラインの+${REACH_PCT}%以内（約${Math.round(REACH_PCT / (100 + REACH_PCT) * 100)}%引きでギリギリラインに届く）のカードと、通販に在庫がないカードです。` };
}

module.exports = { build, assemble, withImages, buyableNow, missingCandidates, CAUTION_RATIO, REACH_PCT, POP_SURGE_MIN_PCT, popSurgeComparison, popSurgeSignal, supplyGrowthComparison, psa9MarketWarnings };
