const { cardLabel } = require('./card_label');
const fs = require('node:fs');
const path = require('node:path');
const { capPsa9SalePrice } = require('../decision-model');
const { meanSale } = require('../exploration-metrics');

const profiles = ['user-priority', 'user-value'];
// Price-dependent reasons are judged at the shop's current price (app.js STORE_WIDE_PRICE_REASONS and the purchase
// decision at that price). A held card is shown at the owner's own price, so they do not mean the card got worse.
const purchase = /在庫|中央値根拠不足|状態A価格範囲|参考買値の価格範囲|購入価格|購入先|買値|中央値の採用価格|仕入れ余裕率|利益条件|年換算資金効率|国内PSA9比率|購入判定の|下落に弱い|^(?:古値|店舗価格が古い|プリセット条件|価格帯・相場比|見送り非表示)$/;
// The sell side itself: exits, buyback ratios, conflicting or stale market data.
const economics = /買取出口(?:データ)?不足|手取り倍率|分析データ不足|表示範囲・データ不足|PSA10出品数|買取倍率|価格の?対立|PSA10.*(?:古い|未取得)|PSA9.*(?:古い|未取得|未確認)|評価・予測条件/;

function reasonKind(reason) {
  // A sell-side problem outweighs a purchase-side one in the same reason text.
  if (economics.test(reason)) return 'e';
  if (purchase.test(reason)) return 'b';
  return 'i';
}

// The same price and net proceeds as psa9LossReference, independent of the price paid.
function psa9Net(api, card) {
  const { fee, saleFeeRate, saleExtraCost } = api.state;
  const audit = card.psa9Audit;
  const price = audit?.estimated === false ? capPsa9SalePrice(audit.value, card.psa10) : audit?.value;
  return meanSale(price, 1, fee, saleFeeRate, saleExtraCost).net;
}

function cardEconomics(api, card, reasons) {
  const { fee, exitPolicy, efficiencyScenario } = api.state;
  const view = api.currentMarketView(card, true);
  if (efficiencyScenario !== 'current') throw Error('Holdings require the current-market efficiency scenario');
  // cardEfficiency's manual-buy scenario uses this exact expected sale before subtracting buy and fee.
  const sale = view.eligible && Number.isFinite(view.rawCap) ? view.rawCap + fee : null;
  const exit = sale == null ? 0 : view.marketplaceFallback || exitPolicy === 'marketplace' ? 1 : exitPolicy === 'buyback' ? 2 : 3;
  const currentBuy = api.cardEfficiency(card).purchasePrice;
  // A missing purchase quote can also trigger the price-dependent profit and PSA9 filters.
  // Keep their original text, but classify those derived failures as purchase-side if the exit works.
  const failures = [...new Set(reasons)].map(reason => [reason,
    sale != null && !(currentBuy > 0) && /^(利益条件|国内PSA9比率)$/.test(reason) ? 'b' : reasonKind(reason)]);
  for (const reason of view.reasons || []) {
    if (!failures.some(([text]) => text === reason)) failures.push([reason, reasonKind(reason)]);
  }
  return [sale, psa9Net(api, card), exit, failures];
}

function write(root, personal, auditAt, sell) {
  const plans = profiles.map(id => personal.find(profile => profile.id === id)?.holdings);
  if (plans.some(plan => !plan)) return;
  const reasons = [], sets = [], reasonIds = new Map(), setIds = new Map();
  function intern(values, index, value) {
    const key = JSON.stringify(value);
    if (!index.has(key)) {
      index.set(key, values.length);
      values.push(value);
    }
    return index.get(key);
  }
  const cards = Object.fromEntries([...new Set(plans.flatMap(plan => Object.keys(plan.cards)))].sort().map(id => [id,
    plans.map(plan => {
      const row = plan.cards[id];
      if (!row) return null;
      const [sale, psa9Net, exit, failures] = row;
      // Deduplicate both individual reasons and combinations across cards and plans.
      const set = failures.map(reason => intern(reasons, reasonIds, reason));
      return [sale, psa9Net, exit, intern(sets, setIds, set)];
    })]));
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'data/pokemon-cards.json'), 'utf8'));
  const searchIds = new Set(plans.flatMap(plan => plan.search));
  const search = catalog.filter(card => searchIds.has(card.id))
    .map(card => [card.id, cardLabel(card.name), card.model || card.cardNumber || '']);
  fs.writeFileSync(path.join(root, 'data/holdings-card-index.json'), JSON.stringify({version: 1, cards: search}));
  fs.writeFileSync(path.join(root, 'data/holdings-economics.json'), JSON.stringify({version: 1, auditAt,
    fees: plans.map(plan => plan.fee), reasons, sets, cards, ...(sell && {sell})}));
}

module.exports = { profiles, cardEconomics, psa9Net, reasonKind, write };
