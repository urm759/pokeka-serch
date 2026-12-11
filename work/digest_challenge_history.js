const { readHistory: readMarketHistory } = require('./history_partitions');
const fs = require('node:fs');
const path = require('node:path');
const { addDays, economics } = require('../challenge-tier-model');
const { historyGraceDays } = require('../data/challenge-tier-config.json');
const { calendarDay } = require('./psa10_observation_evidence');

const FILE = 'work/challenge-tier-history.jsonl';

function priceOnDate(observations, date, identity) {
  let newest = -Infinity;
  let price = null;
  for (const row of observations || []) {
    const [at, key] = row[10] || [];
    if (row[0] !== date || !(row[2] > 0) || key !== identity || calendarDay(at) !== date) continue;
    const time = Date.parse(at);
    if (time >= newest) {
      newest = time;
      price = row[2];
    }
  }
  return price;
}

function summarize(history, prices, today) {
  const summary = { pending: 0, settled: 0, wins: 0, losses: 0, even: 0, profit: 0, missing: 0 };
  for (const row of history) {
    const due = addDays(row.date, row.basis.days);
    if (today < due) {
      summary.pending++;
      continue;
    }
    const price = priceOnDate(prices[row.id], due, row.identity);
    const profit = economics(row.basis, price)?.profit;
    if (!Number.isFinite(profit)) {
      summary.missing++;
      continue;
    }
    summary.settled++;
    summary.profit += profit;
    if (profit > 0) summary.wins++;
    else if (profit < 0) summary.losses++;
    else summary.even++;
  }
  summary.profit = Math.round(summary.profit);
  return summary;
}

function readHistory(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

function buildChallengeHistory(root, personal, previous, today) {
  const profiles = personal.filter(profile => Array.isArray(profile.challengeRows));
  if (!profiles.length) return new Map();
  const file = path.join(root, FILE);
  const currentIds = new Set(profiles.map(profile => profile.id));
  const history = readHistory(file).filter(row => !(row.date === today && currentIds.has(row.profile))
    && row.date <= today && addDays(row.date, row.basis.days + historyGraceDays) >= today);
  for (const profile of profiles) {
    for (const row of profile.challengeRows) {
      const { lowRoi, medianRoi, ...saved } = row;
      history.push({...saved, date: today, profile: profile.id});
    }
  }
  const needsPrices = history.some(row => addDays(row.date, row.basis.days) <= today);
  const prices = needsPrices ? readMarketHistory(root, 'work/market_stability_history.json').cards : {};
  const previousDay = addDays(today, -1);
  const baseline = previous?.date === previousDay ? previous.profiles : previous?.date === today ? previous.challengeBaseline : null;
  const result = new Map(profiles.map(profile => {
    const candidates = profile.challengeRows.map(({id, name, buy, lowProfit, medianProfit, eye, required, basis}) => ({id, name, buy, lowProfit, medianProfit,
      ...(eye && {eye: true, required, nowRate: Number.isFinite(basis?.hitRate) ? basis.hitRate : null})}));
    const before = baseline?.find(row => row.id === profile.id)?.challenge?.candidates;
    const beforeIds = new Set(before?.map(card => card.id));
    const ids = new Set(candidates.map(card => card.id));
    return [profile.id, {url: profile.challengeUrl, candidates, count: candidates.length, previousCount: before?.length ?? null,
      gained: before ? candidates.filter(card => !beforeIds.has(card.id)).map(card => card.name) : [],
      lost: before ? before.filter(card => !ids.has(card.id)).map(card => card.name) : [],
      // Eye-selected rows are scored apart: their premise is a better-than-average PSA10 rate (owner's eye).
      answer: summarize(history.filter(row => row.profile === profile.id && !row.eye), prices, today),
      eyeAnswer: summarize(history.filter(row => row.profile === profile.id && row.eye), prices, today)}];
  }));
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, history.map(row => JSON.stringify(row) + '\n').join(''));
  fs.renameSync(temporary, file);
  return result;
}

module.exports = { buildChallengeHistory, priceOnDate, summarize };
