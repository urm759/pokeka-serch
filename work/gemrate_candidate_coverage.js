const { digestCandidates, candidateSetCode } = require('./gemrate_collection_expansion');
const { withExpansion } = require('./gemrate-collector-extension/core');

function classify(digest, config, reference, progress, reasons) {
  const staged = config.advancedExpansion?.targets ?? config.weeklyExpansion?.targets ?? [];
  const targets = withExpansion(config.targets, staged);
  const queuedCodes = new Set(targets.filter(set => set.provisional
    && (!progress?.sets[set.setCode] || ['untried', 'set-option-mismatch', 'page-not-ready']
      .includes(progress.sets[set.setCode].reason ?? progress.sets[set.setCode].status)))
    .map(set => set.printedSetCode ?? set.setCode));
  const cards = digestCandidates(digest);
  const result = { date: digest.date, total: cards.size, linked: [], queued: [], reasoned: [], gaps: [] };
  for (const [id, card] of cards) {
    const code = candidateSetCode(card);
    const reason = reasons?.[id];
    if (Object.hasOwn(reference.cards, id)) result.linked.push(id);
    else if (reason?.setCode === code && reason.reason && reason.sourceDate && reason.detail) result.reasoned.push(id);
    else if (queuedCodes.has(code)) result.queued.push(id);
    else result.gaps.push(id);
  }
  return result;
}

module.exports = { classify };
