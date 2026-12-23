const { readHistory } = require('./history_partitions');
'use strict';
// Daily "AIおすすめ" (automatic pick, display only). No language model is called.
// Pool: formal candidates that also pass the owner's plan at the displayed purchase price.
// Price outlook: walk-forward check on saved PSA10 history. Cards are put in a group by their last 30 days
// (big drop / flat / big rise) and the group's actual next-60-day change is measured again every day from the past.
// Nothing here changes caps, GO verdicts, search conditions or formal profiles.
const fs = require('node:fs'), path = require('node:path');

const HISTORY_FILE = 'data/ai-picks-history.json';
const RULE = {
  horizonDays: 60, fallbackHorizonDays: 30, minGroupObs: 100,
  bigMovePct: 15,           // last 30 days: <= -15% "big drop", >= +15% "big rise"
  minTrades30: 5,           // PSA10 trades in 30 days
  maxPsa9LossPct: 50,       // PSA9 loss as % of buy price
  minOutlookProfit: 5000,   // same bar as the formal profiles' expected profit
  waitWithinPct: 10,        // "wait" list: buy is above cap by at most this
  picks: 3, waits: 3, sampleDays: 60, historyDays: 180, rateFallback: 0.7, saleFeeRate: 0.1,
};
const GROUP_LABEL = { down: '30日で大きく下げた後', flat: '30日の動きが小さい', up: '30日で大きく上げた後' };

const dayNumbers = new Map();
const day = d => {
  const key = String(d).slice(0, 10);
  let value = dayNumbers.get(key);
  if (value === undefined) dayNumbers.set(key, value = Math.floor(Date.parse(key + 'T00:00:00Z') / 864e5));
  return value;
};
const read = (root, file, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch { return fallback; } };
function rowAt(rows, t, tolerance) { let best = null; for (const r of rows) { const d = day(r[0]); if (d <= t && d >= t - tolerance) best = r; } return best; }
function group(change) { if (change == null || !Number.isFinite(change)) return null; return change <= -RULE.bigMovePct / 100 ? 'down' : change >= RULE.bigMovePct / 100 ? 'up' : 'flat'; }
function quantile(values, p) { const a = [...values].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null; }

// Past observations only: base date t, outcome t+H must be on or before today.
function outlookModel(history, today) {
  const T = day(today), out = {};
  for (const H of [RULE.horizonDays, RULE.fallbackHorizonDays]) {
    const obs = { down: [], flat: [], up: [] };
    for (const rows of Object.values(history)) {
      for (let t = T - H - RULE.sampleDays; t <= T - H; t += 7) {
        const x = rowAt(rows, t, 3), f = rowAt(rows, t + H, 2), p = rowAt(rows, t - 30, 4);
        if (!x || !f || !p || !(x[2] >= 10000) || !(x[7] >= 3) || !(p[2] > 0) || !(f[2] > 0)) continue;
        obs[group(x[2] / p[2] - 1)].push(f[2] / x[2] - 1);
      }
    }
    out[H] = Object.fromEntries(Object.entries(obs).map(([k, a]) => [k, { n: a.length, median: quantile(a, 0.5), lower: quantile(a, 0.25) }]));
  }
  const pick = {};
  for (const g of ['down', 'flat', 'up']) {
    const main = out[RULE.horizonDays][g], back = out[RULE.fallbackHorizonDays][g];
    pick[g] = main.n >= RULE.minGroupObs ? { ...main, horizon: RULE.horizonDays } : back.n >= RULE.minGroupObs ? { ...back, horizon: RULE.fallbackHorizonDays } : null;
  }
  return pick;
}

const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const lossPct = text => { const m = String(text || '').match(/買値の([\d.]+)%/); return m ? Number(m[1]) : null; };

function build(root, digest, now = Date.now(), qualifies) {
  const history = readHistory(root, 'work/market_stability_history.json', null)?.cards;
  if (!history || !digest?.profiles) return null;
  const today = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  const model = outlookModel(history, today);
  const gem = read(root, 'data/gemrate-reference-summary.json', {})?.cards || {};
  const rateRef = read(root, 'data/psa10-rate-reference.json', null);
  const lookup = require('./psa10_rate_reference').lookup;
  const T = day(today), best = new Map();
  for (const profile of digest.profiles) {
    if (/^user-/.test(profile.id || '')) continue;
    for (const c of profile.candidates || []) {
      if (!c?.id || !(c.buy > 0) || !(c.cap > 0) || !Number.isFinite(c.profit)) continue;
      if (!qualifies?.(profile, c)) continue;
      if (c.stockWatch || c.referenceBuy || c.fresh === false) continue;
      const rows = history[c.id]; if (!rows?.length) continue;
      const last = rows.at(-1), p30 = rowAt(rows, T - 30, 4), p7 = rowAt(rows, T - 7, 3);
      const psa10 = last[2], trades = last[7];
      if (!(psa10 >= 10000) || !(trades >= RULE.minTrades30) || !(p30?.[2] > 0)) continue;
      const change30 = psa10 / p30[2] - 1, g = group(change30), m = model[g];
      if (!m) continue;
      const loss = lossPct(c.psa9Loss);
      if (loss != null && loss >= RULE.maxPsa9LossPct) continue;
      const own = gem[c.id], ref = rateRef && lookup(rateRef, c.id);
      const rate = own && own[2] > 0 ? own[1] / own[2] : ref ? ref.median : RULE.rateFallback;
      const shift = x => Math.round(rate * psa10 * x * (1 - RULE.saleFeeRate));
      const outlook = Math.round(c.profit + shift(m.median)), downside = Math.round(c.profit + shift(m.lower));
      if (downside < 0 || outlook < RULE.minOutlookProfit) continue;
      const row = { id: c.id, name: c.name, profile: profile.name, plan: profile.url && new URL(profile.url).searchParams.get('psaPlan'),
        buy: c.buy, cap: c.cap, store: c.store, url: c.url, profit: c.profit,
        psa10, psa10Outlook: Math.round(psa10 * (1 + m.median)), horizon: m.horizon, group: g, groupLabel: GROUP_LABEL[g],
        change30: round(change30), change7: p7?.[2] > 0 ? round(psa10 / p7[2] - 1) : null, trades30: trades,
        rate: round(rate), rateSource: own ? 'このカードのGemRate' : ref ? ref.label + 'の中央値' : '仮の値', rateLow: !!ref?.low,
        outlookProfit: outlook, downsideProfit: downside, score: round(outlook / c.buy, 4), psa9LossPct: loss };
      const prev = best.get(c.id);
      if (!prev || row.score > prev.score) best.set(c.id, row);
    }
  }
  const all = [...best.values()].sort((a, b) => b.score - a.score);
  const picks = all.filter(r => r.buy <= r.cap).slice(0, RULE.picks);
  const waits = all.filter(r => r.buy > r.cap && r.buy <= r.cap * (1 + RULE.waitWithinPct / 100)).slice(0, RULE.waits);
  const result = { date: today, rule: RULE, model, poolSize: all.length, picks, waits,
    note: '言語モデルは使わず、正式条件と同じプランのマイ条件を満たす候補から、保存済みの値動きで自動選定。予測は過去の同じ動きのカードの実績で、外れることがあります。表示だけで、計算・上限・条件には使いません。' };
  saveHistory(root, result);
  return result;
}

// Keep each day's picks so the outlook can be checked against what really happened.
function saveHistory(root, result) {
  const file = path.join(root, HISTORY_FILE), value = read(root, HISTORY_FILE, { version: 1, days: {} });
  value.days[result.date] = { picks: result.picks.map(r => [r.id, r.buy, r.psa10, r.psa10Outlook, r.horizon, r.group]),
    waits: result.waits.map(r => [r.id, r.buy, r.psa10, r.psa10Outlook, r.horizon, r.group]) };
  const keep = Object.keys(value.days).sort().slice(-RULE.historyDays);
  value.days = Object.fromEntries(keep.map(d => [d, value.days[d]]));
  value.fields = ['id', 'buy', 'psa10', 'psa10Outlook', 'horizonDays', 'group'];
  fs.writeFileSync(file + '.tmp', JSON.stringify(value)); fs.renameSync(file + '.tmp', file);
}

module.exports = { build, outlookModel, group, RULE, HISTORY_FILE };
