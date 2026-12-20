const HOUR = 3600000;
const DAY = 24 * HOUR;
const slotsJst = {A:[1,5], B:[11,15], C:[22,24]};
const seedCounts = {
  A:{count:385, at:'2026-12-17'},
  B:{count:476, at:'2026-12-17'},
  C:{count:441, at:'2026-12-17'},
};
const acceptedReason = 'トレカバンクの一覧が3日続けて同じ時間帯で少ないため、新しい件数として受け入れ';

function jstDayStart(at) {
  return Math.floor((at + 9 * HOUR) / DAY) * DAY - 9 * HOUR;
}

function slotAt(at) {
  const hour = (at - jstDayStart(at)) / HOUR;
  return Object.keys(slotsJst).find(slot => hour >= slotsJst[slot][0] && hour < slotsJst[slot][1]);
}

function due(meta, now) {
  const slot = slotAt(now);
  const last = Date.parse(meta?.lastAttempt || meta?.lastSuccess);
  return Boolean(slot) && !(last > now || jstDayStart(last) === jstDayStart(now) && slotAt(last) === slot);
}

function nextAfter(meta) {
  const last = Date.parse(meta?.lastAttempt || meta?.lastSuccess);
  if (!Number.isFinite(last)) return null;
  const day = jstDayStart(last);
  const next = Object.values(slotsJst).map(([start]) => day + start * HOUR).find(start => start > last);
  return new Date(next ?? day + DAY + slotsJst.A[0] * HOUR).toISOString();
}

function goodCounts(meta) {
  return meta?.slotGoodCounts ?? structuredClone(seedCounts);
}

function goodCount(counts, slot) {
  return counts[slot]?.count ?? Object.values(counts).map(row => row.count).filter(Number.isFinite)
    .sort((a,b) => a-b)[0];
}

function reviewLow(meta, slot, at, count, evidence) {
  const {pages, pageCounts, lastPageSeen, httpStatuses} = evidence;
  if (count < 20 || lastPageSeen !== true || !Number.isInteger(pages) || pages < 1
    || pageCounts?.length !== pages || !pageCounts.every(n => n > 0)
    || httpStatuses?.length !== pages || !httpStatuses.every(status => status === 200)) return {low:[]};

  const day = jstDayStart(Date.parse(at));
  const prior = meta.slotLowCounts?.[slot] || [];
  const consecutive = jstDayStart(Date.parse(prior.at(-1)?.at)) === day - DAY;
  const low = [...(consecutive ? prior.slice(-2) : []), {at, count}];
  const counts = low.map(row => row.count);
  const accepted = low.length === 3 && jstDayStart(Date.parse(low[0].at)) === day - 2 * DAY
    && Math.max(...counts) * 10 <= Math.min(...counts) * 13;
  return {low:accepted ? [] : low.slice(-2), accepted};
}

module.exports = {slotsJst, slotAt, due, nextAfter, goodCounts, goodCount, reviewLow, acceptedReason};
