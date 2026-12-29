const { readHistory } = require('./history_partitions');
// Display-only projection of saved domestic observations.
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./acquisition_retry');
const { calendarDay, identity } = require('./psa10_observation_evidence');
const { dailyRows } = require('./build_psa10_period_statistics');
const { releaseAgeBand, releaseAgeBands } = require('../release-year-filter');

const ROOT = path.join(__dirname, '..');
const FILE = 'data/market-trend.json';
const DAY = 86400000;
const PERIODS = [7, 30, 91];
const INDEX_MIN_PAIRS = 200;
// Owner 12-22 「7日の値動きがずっと0%」: about 60% of all listed cards keep the same price for a week, so their
// middle is always 0%. The headline uses cards that really trade; the phase and the archive groups stay as they are.
const TRADED = { minPrice: 10000, minTrades30: 5 };
const PRICE_BANDS = [
  [10000, 'under10k', '1万円未満'],
  [30000, 'under30k', '1万〜3万円未満'],
  [100000, 'under100k', '3万〜10万円未満'],
  [Infinity, 'atLeast100k', '10万円以上'],
];
const GROUPS = {
  all: '全体', stage2: '段2',
  ...Object.fromEntries(Object.entries(releaseAgeBands).filter(([key]) => key !== 'unknown')),
  ...Object.fromEntries(PRICE_BANDS.map(([, key, label]) => [key, label])),
};
const PROFILE_LABELS = {
  'user-priority': 'プライオリティ', 'user-value': 'バリュー',
};
const PHASES = {
  decline: ['下げ続き', '値動きのあったカードでは下落が優勢です。', '新しいカードは引き続き慎重に。'],
  slowing: ['下げが鈍化', '値動きは小幅で、下げ止まりの印はまだ出ていません。', '仕入れを急がず、次の週も確認。'],
  bottom: ['下げ止まりの印', '2週連続で値動きが小さく、出品増も見られません。', '下げ止まりの印・ただし答え合わせ前。'],
  rebound: ['反発', '7日で2%以上上がったカードの割合が下落を上回りました。', '反発が続くか、買取の動きも確認。'],
};

const shift = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(value)) && shift(value, 0) === value;
const positive = n => Number.isFinite(n) && n > 0;
const pct = (a, b) => (a - b) * 100 / b;
const round = n => n == null ? null : Math.round(n * 10) / 10 || 0;
function median(values) {
  if (!values.length) return null;
  const sorted = values.sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}
function read(root, file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
// A missing comparison may use a recent older day, stated explicitly in the digest.
function comparison(dates, target) {
  const oldest = shift(target, -3);
  return dates.findLast(date => date <= target && date >= oldest) ?? null;
}

function marketDays(history, through) {
  const byDate = new Map();
  for (const [id, rows] of Object.entries(history.cards || {})) {
    let last, changedOn;
    for (const row of dailyRows(rows).sort((a, b) => a[0].localeCompare(b[0]))) {
      const [date, raw, price] = row, trades30 = row[7] ?? null, proof = row[10]?.[1];
      if (!isDate(date) || date > through) continue;
      if (!last || price !== last.price || (proof && last.proof && proof !== last.proof)) changedOn = date;
      if (!byDate.has(date)) byDate.set(date, new Map());
      last = { price, raw, trades30, proof: proof || last?.proof, changedOn };
      byDate.get(date).set(id, last);
    }
  }
  const dates = [];
  for (const date of [...byDate.keys()].sort()) {
    const before = byDate.get(dates.at(-1)), current = byDate.get(date);
    // A saved copy of an entire price snapshot is not a market update, even if
    // the provider or the save job confirmed it again on a later day.
    let overlap = false, changed = false;
    for (const [id, row] of current) {
      const old = before?.get(id);
      if (!old) continue;
      overlap = true;
      if (old.price !== row.price) { changed = true; break; }
    }
    if (overlap && !changed) continue;
    dates.push(date);
  }
  return { dates, byDate };
}

function listingDays(root, through, sourceReceipts = null) {
  const dir = 'work/mintore-listing-history';
  const days = new Map();
  const files = fs.existsSync(path.join(root, dir)) ? fs.readdirSync(path.join(root, dir)) : [];
  for (const name of files.filter(file => /^\d{4}-\d{2}\.json$/.test(file))) {
    const data = read(root, dir + '/' + name);
    if (data.source !== 'MINTORE' || data.version !== 1) continue;
    if (sourceReceipts) sourceReceipts.push(...data.receipts);
    const receiptDates = data.receipts.map(receipt => calendarDay(receipt[0]));
    for (const [id, card] of Object.entries(data.cards)) {
      const proof = identity({ id, identityKey: card.identityKey });
      for (const [date, row] of Object.entries(card.days)) {
        if (!isDate(date) || date > through) continue;
        const count = offset => receiptDates[row[offset]] === date && Number.isSafeInteger(row[offset + 1]) &&
          row[offset + 1] >= 0 && (row[offset + 2] === 0 || row[offset + 2] === 1)
          ? { lower: row[offset + 1], exact: row[offset + 2] === 1,
            ...(sourceReceipts && { observedAt: data.receipts[row[offset]][0] }) } : null;
        const psa = count(0), raw = count(3);
        if (!psa && !raw) continue;
        if (!days.has(date)) days.set(date, new Map());
        days.get(date).set(id, { psa, raw, proof });
      }
    }
  }
  return days;
}

function listingComparison(before, current, beforeListings, currentListings, compareDate, asOf) {
  if (!beforeListings || !currentListings) return null;
  let pairs = 0, from = 0, to = 0;
  for (const [id, now] of currentListings) {
    const then = beforeListings.get(id), a = before.get(id), b = current.get(id);
    if (!then || !a || !b || then.proof !== now.proof || (a.proof && a.proof !== then.proof) || (b.proof && b.proof !== now.proof)) continue;
    for (const grade of ['psa', 'raw']) {
      if (!then[grade]?.exact || !now[grade]?.exact) continue;
      pairs++;
      from += then[grade].lower;
      to += now[grade].lower;
    }
  }
  return pairs ? { asOf, compareDate, pairs, from, to } : null;
}

function stats(rows) {
  const n = rows.length;
  const updates = rows.filter(row => row.updated);
  const up = rows.filter(row => (row.to - row.from) * 50 >= row.from).length;
  const down = rows.filter(row => (row.from - row.to) * 50 >= row.from).length;
  return {
    compared: n, unchanged: n - updates.length,
    medianPct: round(median(rows.map(row => row.change))),
    updatedMedianPct: median(updates.map(row => row.change)),
    upPct: n ? round(up * 100 / n) : null,
    downPct: n ? round(down * 100 / n) : null,
    up, down,
  };
}

function marketRows(before, current, listings, releases) {
  const groups = Object.fromEntries(Object.keys(GROUPS).map(key => [key, []]));
  const rawChanges = [], premiumChanges = [], traded = [];
  let unknownRelease = 0;
  for (const [id, now] of current) {
    const then = before.get(id);
    if (!then || (then.proof && now.proof && then.proof !== now.proof)) continue;
    const row = {
      from: then.price, to: now.price, change: pct(now.price, then.price),
      updated: now.changedOn > then.changedOn,
    };
    groups.all.push(row);
    if (then.price >= TRADED.minPrice && now.trades30 >= TRADED.minTrades30) traded.push(row);
    const listing = listings?.get(id);
    if (now.price >= 10000 && listing && (!now.proof || listing.proof === now.proof) &&
        (listing.psa?.lower > 0 || listing.raw?.lower > 0)) groups.stage2.push(row);
    const age = releases.get(id);
    if (age && age !== 'unknown') groups[age].push(row);
    else unknownRelease++;
    groups[PRICE_BANDS.find(([max]) => now.price < max)[1]].push(row);
    if (positive(now.raw) && positive(then.raw)) {
      rawChanges.push(pct(now.raw, then.raw));
      premiumChanges.push(pct(now.price, now.raw) - pct(then.price, then.raw));
    }
  }
  return { groups, unknownRelease, rawChanges, premiumChanges, traded };
}

function tradedStats(rows) {
  const { compared, medianPct, upPct, downPct } = stats(rows);
  return { compared, medianPct, upPct, downPct };
}

function marketWindow({ groups, unknownRelease, rawChanges, premiumChanges, traded }, listings, asOf) {
  return {
    groups: Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, stats(rows)])),
    traded: tradedStats(traded), unknownRelease, stage2Observed: Boolean(listings),
    raw: { asOf, compared: rawChanges.length, medianPct: round(median(rawChanges)), premiumDeltaPp: round(median(premiumChanges)) },
  };
}

// Only consecutive observations contribute. Keep the unrounded level across
// gaps, but publish no point for a missing or undersampled comparison.
function priceIndex(levels, groups) {
  return Object.fromEntries(Object.keys(GROUPS).map(key => {
    const rows = groups?.[key];
    if (!rows || rows.length < INDEX_MIN_PAIRS) return [key, null];
    if (levels[key] == null) levels[key] = 100;
    else {
      const sum = rows.reduce((total, row) => total + Math.log(row.to / row.from), 0);
      levels[key] *= Math.exp(sum / rows.length);
    }
    return [key, Number(levels[key].toFixed(6))];
  }));
}

function buybackDays(input, through) {
  const days = new Map();
  for (const [shop, cards] of Object.entries(input?.shops || {})) {
    for (const [id, rows] of Object.entries(cards)) {
      for (const [date, quote] of Object.entries(rows)) {
        if (date > through || !positive(quote.price) || quote.grade !== 'PSA10' || quote.currency !== 'JPY' ||
            !quote.identity || quote.quarantined || quote.campaign || quote.quantityLimited ||
            quote.conditionsConfirmed === false || calendarDay(quote.observedAt) !== date) continue;
        if (!days.has(date)) days.set(date, new Map());
        days.get(date).set([shop, id, quote.identity].join('|'), quote.price);
      }
    }
  }
  return days;
}

// Owner 12-29 「買取倍率も大切」: the best shop offer against that day's PSA10 price, middle of the cards that really
// trade (same cards as the headline). Shops come and go; on 10-14〜12-29 fixing the shops moved it by 2 points or less.
// A shop not read yet today keeps its latest list of the last three days, the same limit as the buyback on the cards.
const RATIO_MIN_CARDS = 100;
function recentQuotes(days, date) {
  const seen = new Set(), quotes = new Map();
  for (const back of [0, -1, -2]) {
    const day = days.get(shift(date, back)) || [], shops = new Set();
    for (const [key, offer] of day) {
      const shop = key.split('|')[0];
      if (seen.has(shop)) continue;
      shops.add(shop);
      quotes.set(key, offer);
    }
    for (const shop of shops) seen.add(shop);
  }
  return quotes;
}
function buybackRatio(quotes, prices) {
  const best = new Map(), ratios = [];
  for (const [key, offer] of quotes || []) {
    const id = key.split('|')[1];
    best.set(id, Math.max(best.get(id) || 0, offer));
  }
  for (const [id, offer] of best) {
    const now = prices?.get(id);
    if (now?.price >= TRADED.minPrice && now.trades30 >= TRADED.minTrades30) ratios.push(offer * 100 / now.price);
  }
  return ratios.length < RATIO_MIN_CARDS ? null : { pct: round(median(ratios)), cards: ratios.length };
}

function buybackTrend(days, dates, date) {
  const asOf = dates.findLast(value => value <= date);
  if (!asOf) return null;
  const targetDate = shift(asOf, -7), compareDate = comparison(dates, targetDate);
  const before = days.get(compareDate), values = [];
  for (const [key, value] of days.get(asOf)) {
    if (before?.has(key)) values.push(pct(value, before.get(key)));
  }
  return { asOf, targetDate, compareDate, compared: values.length, medianPct: round(median(values)) };
}

function candidateStates(previous, current) {
  const states = new Map();
  for (const row of [...(previous?.marketCandidateHistory || []), previous?.baselineState, previous?.current, current]) {
    if (!isDate(row?.date) || !row.ids || row.date > current.date || row.date < shift(current.date, -7)) continue;
    const ids = Object.fromEntries(Object.keys(PROFILE_LABELS).filter(id => Array.isArray(row.ids[id])).map(id => [id, row.ids[id]]));
    if (Object.keys(ids).length && (!states.has(row.date) || row.at >= states.get(row.date).at)) states.set(row.date, { date: row.date, at: row.at, ids });
  }
  return [...states.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// The owner's searches count the grading fee with a number of cards per submission. Changing that number moves the candidates by
// itself (12-29: 10 -> 3 and 6), so every day keeps its number and days with different ones are not compared.
const BATCH_CHANGED = '2026-12-29', BATCH_BEFORE = 10;
function ownBatches(root) {
  const batch = row => Number(new URL(row.url).searchParams.get('batch'));
  return Object.fromEntries((read(root, 'work/digest-user-profiles.json') || []).filter(row => row.url && batch(row) > 0).map(row => [row.id, batch(row)]));
}

function candidateTrend(date, saved, states, archived, batches = () => ({})) {
  const compareDate = shift(date, -7);
  const current = states.get(date), before = states.get(compareDate);
  const general = saved.get(date), prior = saved.get(compareDate);
  const compatible = general && prior && JSON.stringify(general.settings) === JSON.stringify(prior.settings);
  const change = (ids, previous) => {
    const now = new Set(ids), then = new Set(previous);
    return { count: now.size, delta: now.size - then.size,
      gained: [...now].filter(id => !then.has(id)).length, lost: [...then].filter(id => !now.has(id)).length };
  };
  return {
    compareDate,
    profiles: Object.fromEntries(Object.entries(PROFILE_LABELS).map(([id, label]) => {
      const ids = current?.ids[id], previous = before?.ids[id], old = archived?.profiles?.[id];
      const batch = batches(date)[id], recounted = ids && previous && batch !== batches(compareDate)[id];
      const value = recounted ? { count: ids.length, delta: null, gained: null, lost: null, recounted: true }
        : ids && previous ? change(ids, previous)
        : ids && ids.length !== old?.count ? { count: ids.length, delta: null, gained: null, lost: null }
        : old || { count: null, delta: null, gained: null, lost: null };
      return [id, { label, ...value, ...(batch && { batch }) }];
    })),
    general: compatible ? change(general.ids, prior.ids)
      : general && (prior || general.ids.length !== archived?.general?.count) ? { count: general.ids.length, delta: null, gained: null, lost: null }
      : archived?.general ?? null,
  };
}

function phaseFor(week, earlierWeek, listings) {
  const now = week.groups?.all, prior = earlierWeek?.groups?.all;
  const usable = group => group?.updatedMedianPct != null && group.compared - group.unchanged >= group.compared * 0.05;
  if (!usable(now)) return null;
  const m = now.updatedMedianPct;
  const downShare = stats => stats.down / (stats.compared - stats.unchanged);
  if (week.compareDate === week.targetDate && earlierWeek?.compareDate === earlierWeek?.targetDate &&
      Math.abs(m) <= 2 && usable(prior) && Math.abs(prior.updatedMedianPct) <= 2 &&
      downShare(now) < 0.5 && listings && listings.to <= listings.from) return 'bottom';
  // A median of zero can hide improving breadth when prices revisit their baselines.
  if (m >= 0 && now.up > now.down) return 'rebound';
  const easing = usable(prior) && m - prior.updatedMedianPct >= 2 && downShare(now) < downShare(prior);
  if (m < -2 && !easing) return 'decline';
  return 'slowing';
}

function commentary(phase, groups) {
  if (!phase) return { summary: '7日の比較に使える値動きの記録が不足しています。', movement: null, buying: null };
  const ranked = Object.entries(groups || {}).filter(([key, g]) => key !== 'all' && key !== 'stage2' &&
    g.compared >= 30 && g.compared - g.unchanged >= g.compared * 0.05 && g.updatedMedianPct !== null)
    .sort((a, b) => a[1].updatedMedianPct - b[1].updatedMedianPct);
  const low = ranked[0], high = ranked.at(-1), [, summary, buying] = PHASES[phase.key];
  const format = ([key, row]) => {
    const value = round(row.updatedMedianPct);
    return GROUPS[key] + ' ' + (value > 0 ? '+' : '') + value + '%';
  };
  const movement = low && high !== low ?
    (low[1].updatedMedianPct < 0 ? '下げが大きいのは' : '伸びが小さいのは') + format(low) + '。相対的に強いのは' + format(high) + '。' : null;
  return { summary, movement, buying };
}

// 12-17 利用者「全体の鑑定枚数の増え方がわかれば…全体の相場が上がるか下がるかで需要がわかる」。
// GemRate の同じ印刷の実測（世界全体の PSA10）を、7日と30日の両方が使えるカードだけで合計する。
// 参考表示のみ。計算・上限・条件には使わない。過去の日はその日に記録した値をそのまま残す。
function gradingPace(root, now) {
  const data = read(root, 'data/gemrate-reference-summary.json');
  if (!data?.population?.cards || data.source !== 'GemRate') return null;
  const model = require('../gemrate-pop-model.js');
  let cards = 0, week = 0, monthWeek = 0, base = 0, asOf = null, total = 0, totalMonth = 0;
  // 12-17 利用者「中期ぐらいで増加・減少・横ばいの評価も」「価格と同じで短中長期の三つは？」:
  // 短期＝7日÷30日、中期＝30日÷75日窓、長期＝75日窓÷200日窓の1週平均。長い窓は記録が足りない間は記録の始まりから
  // （中期 40日以上・長期 120日以上）。それぞれ両方の窓がそろうカードだけで合計する（対象が増えても割合はずれない）。
  const acc = Object.fromEntries(Object.keys(GRADING_TERMS).map(key => [key, { cards: 0, recent: 0, long: 0, totalRecent: 0, totalLong: 0, starts: [], spans: [] }]));
  const firsts = [];
  // 12-17 利用者「長期はデータ足りないなら今の時点でわかる量の長期で」: 200日窓が120日たまるまでは仮の長期として、
  // 重ならない2区間（記録の始まり〜30日前 と 直近30日）の1週平均を比べる。前の区間は14日以上のカードだけ。
  const early = { cards: 0, recent: 0, long: 0, totalRecent: 0, totalLong: 0, starts: [], spans: [], untils: [] };
  for (const [id, row] of Object.entries(data.cards || {})) {
    const summary = data.population.cards[id];
    const a = model.compare(row, summary, 7, now), b = model.compare(row, summary, 30, now);
    if (summary?.[1]) firsts.push(summary[1]);
    const c = model.compare(row, summary, 75, now);
    if (b.available && c.available && !b.stale && !c.stale && !b.correction && !c.correction && b.span >= 21 && c.span - b.span >= 14) {
      const w30 = summary[3][1], w75 = summary[3][2], gap = c.span - b.span;
      if (w30[1] >= w75[1] && w30[2] >= w75[2]) {
        early.cards++;
        early.recent += b.delta * 7 / b.span;
        early.long += (w30[1] - w75[1]) * 7 / gap;
        early.totalRecent += (row[2] - w30[2]) * 7 / b.span;
        early.totalLong += (w30[2] - w75[2]) * 7 / gap;
        early.starts.push(c.start);
        early.untils.push(b.start);
        early.spans.push(gap);
      }
    }
    for (const [key, [recentDays, longDays, recentMin, longMin]] of Object.entries(GRADING_TERMS)) {
      const r = model.compare(row, summary, recentDays, now), l = model.compare(row, summary, longDays, now);
      if (!r.available || !l.available || r.stale || l.stale || r.correction || l.correction || r.span < recentMin || l.span < longMin) continue;
      const m = acc[key], ri = model.DAYS.indexOf(recentDays), li = model.DAYS.indexOf(longDays);
      m.cards++;
      m.recent += r.delta * 7 / r.span;
      m.long += l.delta * 7 / l.span;
      m.totalRecent += (row[2] - summary[3][ri][2]) * 7 / r.span;
      m.totalLong += (row[2] - summary[3][li][2]) * 7 / l.span;
      m.starts.push(l.start);
      m.spans.push(l.span);
    }
    if (!a.available || !b.available || a.stale || b.stale || a.correction || b.correction || a.span < 5 || b.span < 21) continue;
    cards++;
    week += a.delta * 7 / a.span;
    monthWeek += b.delta * 7 / b.span;
    base += row[1] - b.delta;
    // 12-17 利用者: 全等級の提出枚数（提出人口の目安）と、新しく鑑定された分の PSA10 の割合（取りやすさ）。
    // 窓の始まりの総数は summary[3]（7日=0・30日=1）の [日付, PSA10, 総数, 点数]。
    total += (row[2] - summary[3][0][2]) * 7 / a.span;
    totalMonth += (row[2] - summary[3][1][2]) * 7 / b.span;
    if (!asOf || row[3] > asOf) asOf = row[3];
  }
  if (cards < 100 || !(monthWeek > 0) || !(base > 0) || !(totalMonth > 0) || !(total > 0)) return null;
  return { asOf, cards, week: Math.round(week), monthWeek: Math.round(monthWeek),
    pacePct: round((week / monthWeek - 1) * 100), monthGrowthPct: round(monthWeek * 30 / 7 * 100 / base),
    submitted: { week: Math.round(total), monthWeek: Math.round(totalMonth), pacePct: round((total / totalMonth - 1) * 100) },
    gemRate: { week: round(week * 100 / total), month: round(monthWeek * 100 / totalMonth) },
    trend: { short: trendLabels(round((total / totalMonth - 1) * 100), round((week / monthWeek - 1) * 100),
      round(week * 100 / total) - round(monthWeek * 100 / totalMonth)) },
    ...(periodTerm(acc.mid) && { mid: periodTerm(acc.mid) }),
    ...(periodTerm(acc.long) ? { long: periodTerm(acc.long) }
      : { ...(provisionalLong(early) && { long: provisionalLong(early) }), longReadyFrom: readyFrom(firsts, GRADING_TERMS.long[3]) }) };
}

// 仮の長期：直近30日と、それより前の記録（記録の始まり〜30日前）の1週平均。区間の日付は真ん中のカードのもの。
function provisionalLong(m) {
  const term = periodTerm(m);
  if (!term) return null;
  const middle = list => [...list].sort()[Math.floor(list.length / 2)];
  return { ...term, provisional: true, until: middle(m.untils) };
}

// [近い窓, 長い窓, 近い窓の最小日数, 長い窓の最小日数]
const GRADING_TERMS = { mid: [30, 75, 21, 40], long: [75, 200, 60, 120] };
// 長期が出せる見込みの日：100枚目に古い記録の始まり＋最小日数。
function readyFrom(firsts, minDays) {
  if (firsts.length < 100) return null;
  const start = [...firsts].sort()[99];
  return new Date(Date.parse(start + 'T00:00:00Z') + minDays * 86400000).toISOString().slice(0, 10);
}
// 増加・減少・横ばい：枚数は ±10%（短期の「いつもの鑑定ペース」と同じ幅）、PSA10率は ±2pt。
function trendLabels(submittedPct, psa10Pct, gemRateDiff) {
  const count = pct => pct == null ? null : pct >= 10 ? '増加' : pct <= -10 ? '減少' : '横ばい';
  const rate = diff => !Number.isFinite(diff) ? null : diff >= 2 ? '上昇' : diff <= -2 ? '低下' : '横ばい';
  return { submitted: count(submittedPct), psa10: count(psa10Pct), gemRate: rate(Math.round(gemRateDiff * 10) / 10) };
}
function periodTerm(m) {
  if (m.cards < 100 || !(m.long > 0) || !(m.totalLong > 0) || !(m.totalRecent > 0)) return null;
  const middle = list => [...list].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))[Math.floor(list.length / 2)];
  const submittedPct = round((m.totalRecent / m.totalLong - 1) * 100), psa10Pct = round((m.recent / m.long - 1) * 100);
  const gemRate = { recent: round(m.recent * 100 / m.totalRecent), long: round(m.long * 100 / m.totalLong) };
  return { cards: m.cards, since: middle(m.starts), days: Math.round(middle(m.spans)),
    submitted: { recentWeek: Math.round(m.totalRecent), longWeek: Math.round(m.totalLong), pacePct: submittedPct },
    psa10: { recentWeek: Math.round(m.recent), longWeek: Math.round(m.long), pacePct: psa10Pct }, gemRate,
    labels: trendLabels(submittedPct, psa10Pct, gemRate.recent - gemRate.long) };
}

// 中期・長期の読み（参考）：PSA10 の増え方が強まった／弱まった。長期が出ていればそれも並べる。
function midRead(pace) {
  // 12-17 利用者「言葉が長い」→ 短く。横ばいは表の → で足りるので出さない。
  const words = (term, label) => label === '増加' ? term + 'で PSA10 の伸びが加速（先の供給増に注意）'
    : label === '減少' ? term + 'で PSA10 の伸びが鈍化（底の印の材料）' : null;
  const mid = pace?.mid?.labels?.psa10, long = pace?.long?.labels?.psa10;
  if (mid && mid === long) return words('中期・長期', mid);
  const parts = [words('中期', mid), words('長期', long)].filter(Boolean);
  return parts.length ? parts.join('。') : null;
}

// 新しく鑑定された分の PSA10 の割合が、30日平均から2pt 以上動いたときだけ一言（参考）。
function gemRateRead(pace) {
  const change = pace?.gemRate && pace.gemRate.week - pace.gemRate.month;
  if (change == null || Math.abs(change) < 2) return null;
  return change > 0 ? 'PSA10 が取りやすくなっている：PSA10 の供給が増えやすい' : 'PSA10 が取りにくくなっている：PSA10 の供給は増えにくい';
}

// 鑑定ペースと相場の局面を並べた読み（参考）。±10% 以内は「いつもの」。
function gradingRead(pace, phaseKey) {
  if (!pace || pace.pacePct == null) return null;
  const faster = pace.pacePct >= 10, slower = pace.pacePct <= -10;
  if (faster) return phaseKey === 'decline' ? '鑑定が増えて相場は下げ：供給に押されている'
    : phaseKey === 'rebound' || phaseKey === 'bottom' ? '鑑定が増えても相場は保っている：需要が強い'
    : '鑑定が増えている：下げが戻らないか注意';
  if (slower) return phaseKey === 'decline' ? '鑑定も値段も弱い：需要が弱っている'
    : phaseKey === 'rebound' ? '鑑定が減って値段が上向き：供給が細っている'
    : '鑑定が減って下げが落ち着いている：底の印を後押し';
  return 'いつもの鑑定ペース';
}

function build(root = ROOT, now = Date.now(), profileStates) {
  const date = calendarDay(new Date(now).toISOString());
  const history = readHistory(root, 'work/market_stability_history.json', null);
  if (!history) return null;
  const { dates, byDate } = marketDays(history, date), start = dates[0];
  if (!start) return null;
  const archived = read(root, FILE), past = new Map((archived?.days || []).map(row => {
    if (!row.candidates?.profiles) return [row.date, row];
    const profiles = Object.fromEntries(Object.entries(row.candidates.profiles).filter(([id]) => Object.hasOwn(PROFILE_LABELS, id)));
    return [row.date, {...row, candidates: {...row.candidates, profiles}}];
  }));
  const completion = read(root, 'data/card-catalog-completion.json')?.cards || {};
  const release = read(root, 'work/release-evidence.json', {});
  const releaseDates = new Map(Object.keys(history.cards).map(id => [id, release.cardOverrides?.[id]?.date || completion[id]?.rd]));
  const listings = listingDays(root, date);
  const buybacks = buybackDays(readHistory(root, 'work/buyback-price-observations.json', null), date);
  const buybackDates = [...buybacks.keys()].sort();
  const candidates = new Map((read(root, 'work/candidate-daily-history.json')?.days || []).map(day => [day.date, {
    settings: day.settings, ids: Object.keys(day.rows || {}).filter(id => day.rows[id][0]),
  }]));
  const states = new Map((profileStates || read(root, 'data/daily-digest.json')?.marketCandidateHistory || []).map(row => [row.date, row]));
  const days = [], byReportDate = new Map(), markets = new Map();
  const usual = ownBatches(root), batches = day => Object.fromEntries(Object.entries(usual).map(([id, now]) => [id, day === date ? now
    : past.get(day)?.candidates?.profiles?.[id]?.batch ?? (day < BATCH_CHANGED ? BATCH_BEFORE : now)]));
  const levels = {};
  for (let day = archived?.days?.[0]?.date < start ? archived.days[0].date : start; day <= date; day = shift(day, 1)) {
    const old = past.get(day), asOf = dates.findLast(value => value <= day);
    if (!asOf && old) {
      for (const [key, value] of Object.entries(old.index || {})) if (positive(value)) levels[key] = value;
      days.push(old);
      byReportDate.set(day, old);
      continue;
    }
    if (!asOf) continue;
    let index;
    if (!markets.has(asOf)) {
      const current = byDate.get(asOf), currentListings = listings.get(asOf);
      const releases = new Map([...current.keys()].map(id => [id, releaseAgeBand({ releaseDate: releaseDates.get(id) }, asOf).key]));
      const periods = PERIODS.map(length => {
        const targetDate = shift(asOf, -length), compareDate = comparison(dates, targetDate);
        if (!compareDate) return old?.asOf === asOf && targetDate < start && old.periods.find(row => row.days === length)?.compareDate
          ? old.periods.find(row => row.days === length) : { days: length, targetDate, compareDate };
        const rows = marketRows(byDate.get(compareDate), current, currentListings, releases);
        return { days: length, targetDate, compareDate, ...marketWindow(rows, currentListings, asOf) };
      });
      const week = periods[0], prior = byReportDate.get(week.compareDate);
      const supply = week.compareDate && byDate.has(week.compareDate)
        ? listingComparison(byDate.get(week.compareDate), current, listings.get(week.compareDate), currentListings, week.compareDate, asOf)
        : old?.asOf === asOf ? old.supply : null;
      const lastPhase = days.at(-1)?.phase;
      const key = phaseFor(week, prior?.periods?.[0], supply);
      const phase = key ? { key, label: PHASES[key][0], since: lastPhase?.key === key ? lastPhase.since : asOf } : null;
      const previousObservation = dates.findLast(value => value < asOf);
      const daily = marketRows(byDate.get(previousObservation) || current, current, currentListings, releases);
      const dayChange = previousObservation ? {
        days: 1, targetDate: shift(asOf, -1), compareDate: previousObservation,
        ...marketWindow(daily, currentListings, asOf),
      } : null;
      // The first snapshot establishes the base. After a gap, the first new
      // consecutive pair continues from the previous level. The comparison
      // above still describes the gap without compounding it into the index.
      if (!dayChange || dayChange.compareDate === dayChange.targetDate) index = priceIndex(levels, daily.groups);
      markets.set(asOf, { asOf, periods, phase, supply, ...commentary(phase, week.groups), ...(dayChange && { day: dayChange }) });
    }
    const next = Object.values(release.sets || {}).filter(row => isDate(row.date) && row.date > day &&
      (row.checkedAt || release.checkedAt || '') <= day).map(row => row.date).sort()[0];
    const latestBuyback = buybackTrend(buybacks, buybackDates, day);
    const ratio = latestBuyback?.asOf === day ? buybackRatio(recentQuotes(buybacks, day), byDate.get(day)) : null;
    const pace = day === date ? gradingPace(root, now) : old?.grading ?? null;
    const gemRead = pace && gemRateRead(pace);
    const midWords = pace && midRead(pace);
    const grading = pace && { ...pace, read: gradingRead(pace, markets.get(asOf).phase?.key), ...(gemRead && { gemRead }), ...(midWords && { midRead: midWords }) };
    const report = {
      date: day, ...markets.get(asOf), stale: asOf !== day, index: index || priceIndex(levels, null),
      candidates: candidateTrend(day, candidates, states, old?.candidates, batches),
      buyback: latestBuyback?.compareDate || !old?.buyback ? latestBuyback : old.buyback,
      ...(ratio && { buybackRatio: ratio }),
      ...(next && { nextRelease: { date: next, daysAway: (Date.parse(next) - Date.parse(day)) / DAY } }),
      ...(grading && { grading }),
    };
    if (new Date(day).getUTCDay() === 1) {
      const from = shift(day, -7), before = byReportDate.get(from);
      const phases = days.slice(-7).filter(row => row.date > from && row.phase?.since === row.date).map(row => row.phase);
      if (report.phase?.since === day) phases.push(report.phase);
      report.weekly = { from, to: day, startingPhase: before?.phase ?? null, changes: phases };
    }
    days.push(report);
    byReportDate.set(day, report);
  }
  const output = { version: 1, date, groups: GROUPS, days };
  const file = path.join(root, FILE);
  if (JSON.stringify(archived) !== JSON.stringify(output)) atomicWrite(file, output, 0);
  // Owner 12-14: next to "7日（12/7比） -0.6%", show the same figure from the previous observation
  // (12/13 vs 12/6) so the change from yesterday is visible. Only the digest gets it; the archive stays as is.
  const last = days.at(-1), previousAsOf = last?.asOf && dates.findLast(value => value < last.asOf);
  const before = previousAsOf && markets.get(previousAsOf);
  const previous = before ? { asOf: previousAsOf, periods: before.periods.map(row => ({
    days: row.days, compareDate: row.compareDate ?? null,
    updatedMedianPct: row.groups?.all?.compared ? row.groups.all.updatedMedianPct ?? null : null,
    ...(row.traded && { traded: { compared: row.traded.compared, medianPct: row.traded.medianPct } }),
  })) } : null;
  // Owner 12-17: the grading lines show their change from the previous GemRate date, like the price lines.
  const earlier = last?.grading && days.slice(0, -1).findLast(report => report.grading?.asOf && report.grading.asOf < last.grading.asOf)?.grading;
  const previousGrading = earlier ? { asOf: earlier.asOf, cards: earlier.cards ?? null, pacePct: earlier.pacePct ?? null,
    submittedPacePct: earlier.submitted?.pacePct ?? null, gemRateWeek: earlier.gemRate?.week ?? null } : null;
  const { index, ...digest } = last;
  return { groups: GROUPS, ...digest, ...(previous && { previous }), ...(previousGrading && { previousGrading }) };
}

if (require.main === module) {
  const result = build();
  console.log(result ? JSON.stringify({ date: result.date, asOf: result.asOf, phase: result.phase }) : 'No saved market observations');
}
module.exports = { build, candidateTrend, buybackRatio, recentQuotes, candidateStates, listingDays, marketDays, TRADED, PRICE_BANDS, INDEX_MIN_PAIRS, gradingPace, gradingRead, gemRateRead, midRead, trendLabels };
