// Cards that can be bought now and whose materials are all there, but whose 期待利益 or 資金効率 is still a dash (owner 2026-12-27).
// The materials are read from the inputs, not from the reason shown on the page: a hold added later that hides the profit is
// found even when nobody told this file about it. Read only: no prices are fetched and nothing in the calculation changes.
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('./audit_search_profit_consistency');
const decisionModel = require('../decision-model');
const explorationMetrics = require('../exploration-metrics');

const PAGE = 'https://urm759.github.io/pokeka-serch/';
const DAY = 86400000;
const MIN_PSA10 = 10000;

// The only accepted explanations for a dash next to a shop that has the card.
function missingMaterials(card, api) {
  const limit = card.buyLimits?.clean, missing = [];
  const old = at => !(api.now - Date.parse(at) <= 30 * DAY);
  if (!(limit?.assumptions?.lowerGradePrice > 0) || card.psa9Audit?.estimated !== false) missing.push('PSA9の値段がない');
  else if (old(card.psa9Audit.latestSaleAt || card.psa9Audit.updatedAt)) missing.push('PSA9の値段が古い');
  if (!Number.isFinite(limit?.assumptions?.hitRate)) missing.push('PSA10率がない');
  if (Object.hasOwn(card, 'psa10ObservedAt') && old(card.psa10ObservedAt)) missing.push('PSA10の相場が古い');
  if (card.psa10Audit?.measured && old(card.psa10Audit.lastTradeAt)) missing.push('PSA10の取引が古い');
  if (!api.storeBuybackExitUsable(limit?.buybackExit) && !api.marketplaceFallbackState(card).active) missing.push('売り先の値段が足りない');
  if (card.priceIntegrity?.disputed) missing.push('参考価格と店の値段の開き');
  if (card.identityReviewRequired || api.hasCardMismatchSignal(card)) missing.push('カード違いの疑い');
  if (decisionModel.hasBlockingDataAnomaly(card.dataQuality)) missing.push('隔離したデータ');
  if (card.buybackAggregation?.conflicted) missing.push('買取価格の割れ');
  return missing;
}

// What the card draws: its own result, or the trial at 今の最安 / ギリギリライン.
function shownProfit(card, api) {
  const own = api.cardEfficiency(card);
  return Number.isFinite(own.profit) ? own
    : api.profitAlternative(card, api.sheetStressLine(card), own.reason, api.publishedSheetPlans(card)) || own;
}

function gaps(cards, api) {
  const result = { buyable: 0, shown: 0, explained: {}, gaps: [] };
  for (const card of cards) {
    if (!(card.psa10 >= MIN_PSA10) || !(explorationMetrics.offerPrice(card.currentStoreOffer, api.now) > 0)) continue;
    result.buyable++;
    const view = shownProfit(card, api);
    if (Number.isFinite(view.profit) && Number.isFinite(view.annual)) { result.shown++; continue; }
    const missing = missingMaterials(card, api);
    if (!missing.length) result.gaps.push({ id: card.id, name: card.name, reason: view.reason || null });
    else for (const reason of missing) result.explained[reason] = (result.explained[reason] || 0) + 1;
  }
  return result;
}

// The plain search and the owner's own link: both are used to look up a card.
function measure(root = path.join(__dirname, '..'), now = Date.now()) {
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const profiles = JSON.parse(fs.readFileSync(path.join(root, 'work/digest-user-profiles.json'), 'utf8'));
  const urls = [PAGE, profiles.find(row => row.id === 'user-value')?.url].filter(Boolean);
  const views = urls.map(url => {
    const api = load(source, new Date(now).toISOString(), { url });
    api.now = now;
    return gaps(api.prepareCalculatedCards(api.state.cards), api);
  });
  const found = new Map(views.flatMap(view => view.gaps.map(row => [row.id, row])));
  return { buyable: views[0].buyable, shown: views[0].shown, explained: views[0].explained, gaps: found.size, examples: [...found.values()].slice(0, 5) };
}

// One day of patience: a shop price can change between two saves of the same run.
function assess(measured, previous, now) {
  if (!measured) return previous || { status: 'unknown' };
  const failed = Boolean(measured.error) || !measured.buyable;
  if (!failed && !measured.gaps) return { status: 'ok', ...measured, lastChangeAt: new Date(now).toISOString() };
  const lastChangeAt = previous?.lastChangeAt || new Date(now).toISOString();
  return { status: now - Date.parse(lastChangeAt) >= DAY ? 'stopped' : 'warn', ...measured, lastChangeAt,
    reason: failed ? '数えられない' + (measured.error ? '：' + measured.error : '')
      : measured.gaps + '枚・' + measured.examples.slice(0, 3).map(row => row.name.split('(')[0].trim()).join('、') };
}

function tryMeasure(root, now) {
  try { return measure(root, now); } catch (error) { return { error: error.message }; }
}

if (require.main === module) console.log(JSON.stringify(measure(), null, 1));
module.exports = { gaps, missingMaterials, measure, tryMeasure, assess };
