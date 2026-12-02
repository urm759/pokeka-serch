const fs = require('node:fs');
const path = require('node:path');

const FILE = 'work/user-profile-refresh-targets.json';
const LIMIT = 400;

function select(personal, formalIds = []) {
  const byProfile = Object.fromEntries(personal.map(p => [p.id, (p.refreshIds || []).slice(0, LIMIT)]));
  const userIds = [...new Set(Object.values(byProfile).flat())].slice(0, LIMIT);
  const seen = new Set([...formalIds, ...userIds]);
  // Formal candidates keep their existing queue. Count them once when adding new priorities.
  const available = Math.max(0, LIMIT - seen.size);
  const ranked = personal.flatMap(p => p.nearMisses || []).sort((a, b) => a.reasons.length - b.reasons.length
    || b.psa10 - a.psa10 || a.id.localeCompare(b.id));
  const nearMissIds = [];
  for (const { id } of ranked) {
    if (nearMissIds.length >= available) break;
    if (seen.has(id)) continue;
    seen.add(id);
    nearMissIds.push(id);
  }
  return { ids: [...userIds, ...nearMissIds], byProfile, nearMissIds };
}

function read(root) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(root, FILE), 'utf8'));
    const ids = Array.isArray(saved.ids) ? saved.ids.filter(id => typeof id === 'string') : [];
    const nearMissIds = new Set(Array.isArray(saved.nearMissIds) ? saved.nearMissIds : []);
    return { userIds: ids.filter(id => !nearMissIds.has(id)),
      nearMissRanks: new Map(ids.filter(id => nearMissIds.has(id)).map((id, rank) => [id, rank])) };
  } catch {
    return { userIds: [], nearMissRanks: new Map() };
  }
}

// Move only ranked rows within an existing eligible queue. Formal, user, and maintenance
// rows continue to precede the newly prioritized rows.
function prioritize(rows, ranks, cardId, precedesNearMiss) {
  if (!ranks?.size) return rows;
  const ranked = [], rest = [];
  let insertion = 0;
  for (const row of rows) {
    if (precedesNearMiss(row)) {
      rest.push(row);
      insertion = rest.length;
    } else if (ranks.has(cardId(row))) ranked.push(row);
    else rest.push(row);
  }
  if (!ranked.length) return rows;
  ranked.sort((a, b) => ranks.get(cardId(a)) - ranks.get(cardId(b)));
  return [...rest.slice(0, insertion), ...ranked, ...rest.slice(insertion)];
}

module.exports = { FILE, select, read, prioritize };
