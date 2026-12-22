const { digestCandidates, candidateSetCode } = require('./gemrate_collection_expansion');
const { withExpansion } = require('./gemrate-collector-extension/core');
const { normalizeWidth } = require('./card_identity');
const { normalizeSetCode, resolveRelease } = require('./catalog_semantics');

// Limit the fallback to legacy codes. XY-BEST, for example, was released in 2017.
const legacySetCodes = [
  /^(?:XY(?:P|[A-H]|20TH|10|11[12]?|[1-9][A-Z]?)?|CP[1-6])$/,
  /^(?:BW(?:P|[1-9][A-Z]?)?|DP(?:P|T(?:P|[1-4])?|[1-6])?|LEGEND|LP|L[1-3][A-Z]?)$/,
  /^(?:ADV(?:P|EX|G|[1-4][A-Z]?)?|PCG(?:P|[1-9]|E|MR|RS|SBL|SSI|WC)?|NEO(?:[1-4]|I|P)?)$/,
];

function isOldCard(card, code, catalogCard) {
  const cardRelease = resolveRelease({ ...card, setCode: null }, catalogCard);
  if (cardRelease.year != null) return cardRelease.year < 2017;

  const printedPromo = normalizeWidth(card.name).match(/\[\s*([A-Z0-9]+-P)\s+\d+\/\1\s*\]/i)?.[1];
  const setCode = printedPromo || code || catalogCard?.setCode;
  const setRelease = resolveRelease({ ...card, setCode });
  if (setRelease.year != null) return setRelease.year < 2017;
  const normalizedCode = normalizeSetCode(setCode);
  return legacySetCodes.some(pattern => pattern.test(normalizedCode));
}

function classify(digest, config, reference, progress, reasons, catalogById = new Map()) {
  const staged = config.advancedExpansion?.targets ?? config.weeklyExpansion?.targets ?? [];
  const targets = withExpansion(config.targets, staged);
  const queuedCodes = new Set(targets.filter(set => set.provisional
    && (!progress?.sets[set.setCode] || ['untried', 'set-option-mismatch', 'page-not-ready']
      .includes(progress.sets[set.setCode].reason ?? progress.sets[set.setCode].status)))
    .map(set => set.printedSetCode ?? set.setCode));
  const cards = digestCandidates(digest);
  const result = { date: digest.date, total: cards.size, linked: [], queued: [], reasoned: [], gaps: [],
    automaticReasons: new Map() };
  for (const [id, card] of cards) {
    const code = candidateSetCode(card);
    const reason = reasons?.[id];
    if (Object.hasOwn(reference.cards, id)) result.linked.push(id);
    else if (reason?.setCode === code && reason.reason && reason.sourceDate && reason.detail) result.reasoned.push(id);
    else if (queuedCodes.has(code)) result.queued.push(id);
    else if (isOldCard(card, code, catalogById.get(id))) {
      result.reasoned.push(id);
      result.automaticReasons.set(id, 'old-card-deferred');
    }
    else result.gaps.push(id);
  }
  return result;
}

module.exports = { classify };
