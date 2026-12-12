const fs = require('node:fs');
const path = require('node:path');
const {atomicWrite} = require('./acquisition_retry');
const {parseListing} = require('./magi_listing');
const {PSA10_PAGE_SIZE, psa10PageCount} = require('./magi_daily_plan');

const FILE = 'data/magi-psa10-reference.json';
const HISTORY = 'work/magi-psa10-history.json';
const DAY = 86400000;
const JST = 9 * 3600000;
const dayAt = now => new Date(now + JST).toISOString().slice(0, 10);
const emptyReference = {version: 1, date: null, updatedAt: null, cards: {}};

function parsePage(html, index, page, firstTotal) {
  const count = /class="[^"]*\bitem_count\b[^"]*"[^>]*>\s*<div[^>]*>\s*<span class="number">(\d[\d,]*)<\/span>/i.exec(html);
  const total = count ? Number(count[1].replaceAll(',', '')) : NaN;
  const pager = /<div\b[^>]*id="pagertop"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const current = Number(/<strong>\s*(\d+)\s*<\/strong>/i.exec(pager?.[1] || '')?.[1]);
  const rows = parseListing(html, index, {psa10: true});
  const needsPageMarker = page > 1 || total > PSA10_PAGE_SIZE || Number.isFinite(current);
  if (!Number.isSafeInteger(total) || firstTotal != null && total !== firstTotal
    || needsPageMarker && current !== page
    || rows.length !== Math.min(PSA10_PAGE_SIZE, total - (page - 1) * PSA10_PAGE_SIZE)) {
    throw Error('magi の PSA10 一覧の総件数・ページ番号・商品件数を確認できません');
  }
  return {total, pageCount: psa10PageCount(total), rows};
}

function observe(cards, rows, at) {
  let accepted = 0;
  for (const row of rows) {
    if (!row.id || !row.graded || !row.taxIncluded || row.placeholder || row.available !== true
      || !Number.isSafeInteger(row.price) || row.price <= 0) continue;
    const offer = {price: row.price, available: true, observedAt: at, url: row.url};
    const previous = cards[row.id];
    if (!previous || offer.price < previous.price || offer.price === previous.price && offer.observedAt > previous.observedAt) {
      cards[row.id] = offer;
    }
    accepted++;
  }
  return accepted;
}

function compare(reference, catalog, mintoreObservedAt) {
  const prices = new Map(catalog.map(card => [card.id, card.snkPsa10Price]));
  const ratios = Object.entries(reference.cards).flatMap(([id, offer]) => {
    const price = prices.get(id);
    return Number.isFinite(price) && price > 0 ? [offer.price / price] : [];
  }).sort((a, b) => a - b);
  const middle = Math.floor(ratios.length / 2);
  return {count: ratios.length, median: !ratios.length ? null : ratios.length % 2 ? ratios[middle]
    : (ratios[middle - 1] + ratios[middle]) / 2, mintoreObservedAt: mintoreObservedAt || null};
}

function digestNotice(root, now) {
  const read = file => {
    try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch { return null; }
  };
  const mintoreAt = Date.parse(read('data/update-status.json')?.sources?.toreca?.lastSuccessAt);
  if (Number.isFinite(mintoreAt) && mintoreAt <= now && now - mintoreAt <= 30 * 3600000) return null;
  const reference = read(FILE);
  if (reference?.version !== 1 || !Number.isFinite(Date.parse(reference.updatedAt))) return null;
  const count = Object.keys(reference?.cards || {}).length;
  return count ? {count, observedAt: reference.updatedAt} : null;
}

function write(root, snapshot, now) {
  const reference = snapshot?.reference || emptyReference;
  atomicWrite(path.join(root, FILE), reference, 0);
  const file = path.join(root, HISTORY);
  const days = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).days : {};
  const cutoff = dayAt(now - 29 * DAY);
  const today = dayAt(now);
  if (reference.date) days[reference.date] = {updatedAt: reference.updatedAt, cards: reference.cards,
    comparison: snapshot.comparison};
  const retained = Object.entries(days).filter(([date]) => date >= cutoff && date <= today).sort();
  if (retained.length || fs.existsSync(file)) {
    atomicWrite(file, {version: 1, days: Object.fromEntries(retained)}, 0);
  }
}

module.exports = {FILE, HISTORY, parsePage, observe, compare, digestNotice, write};
