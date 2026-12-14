'use strict';
// Market outlook reference (owner 12-13): an outside summary of the index history and the month-by-month outlook,
// taken in provisionally because the site has no measurements from before it started. Display only: nothing here
// feeds caps, verdicts, conditions or the floor learning. The digest's own measured lines stay the judgment;
// this sits beside them as "the other view" and is checked against them month by month.
const fs = require('node:fs'), path = require('node:path');

// Kept under work/: it is embedded in the digest, so it is not a published data file of its own.
const FILE = 'work/market-outlook-reference.json';
// The digest builder passes Date.now() (a number); accept a Date, a number or a date string.
const jstShift = now => new Date(new Date(now).getTime() + 9 * 3600e3).toISOString();
const jstMonth = now => jstShift(now).slice(0, 7);

function build(root, now = new Date()) {
  let ref;
  try { ref = JSON.parse(fs.readFileSync(path.join(root, FILE), 'utf8')); } catch { return null; }
  if (!ref || !Array.isArray(ref.months) || !ref.months.length) return null;
  const today = jstShift(now).slice(0, 10);
  // An outlook past its end is history, not a view of what comes next.
  if (ref.validUntil && today > ref.validUntil) return null;
  const month = jstMonth(now);
  return { ...ref, month: ref.months.find(row => row[0] === month) || null };
}

module.exports = { build, jstMonth, FILE };
