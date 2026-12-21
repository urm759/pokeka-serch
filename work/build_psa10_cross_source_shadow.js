const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {atomicWrite} = require('./acquisition_retry');
const evidence = require('./psa10_observation_evidence');
const {blend, mintoreFrozen, positivePrice} = require('./psa10_cross_source_blend');
const {FILE} = require('./update_psa10_cross_source');

const ROOT = path.join(__dirname, '..');
const REPORT = 'data/psa10-cross-source-shadow.json';
const profiles = require('./digest-user-profiles.json');

function projectObservations(cards, snapshot, frozen, at) {
  const quotes = new Map(snapshot.cards.map(row => [row.id, row]));
  const observedAt = snapshot.fetchedAt;
  const day = evidence.calendarDay(observedAt);
  if (!day || day !== evidence.calendarDay(at) || Date.parse(observedAt) > Date.parse(at)) return cards;
  const receipt = {version: 1, observedAt, payloadHash: 'shadow-psa10-cross-source', cards: Object.create(null)};
  return cards.map(card => {
    const quote = quotes.get(card.id);
    if (!positivePrice(quote?.psaIndexPrice) || !positivePrice(card.snkPsa10Price)
        || quote.mintorePrice !== card.snkPsa10Price || card.language !== 'ja'
        || !card.identityKey || card.identityReviewRequired) return card;
    const {price} = blend(card.snkPsa10Price, quote.psaIndexPrice, frozen);
    const projected = {...card, snkPsa10Price: price};
    // A simulation-only confirmation of the hypothetical value, using the actual
    // acquisition time. The live receipt and all raw-price dates stay on disk as-is.
    receipt.cards[card.id] = [evidence.identity(card), price];
    const confirmed = evidence.confirmation(projected, day, {receipt});
    return {...projected, psa10ObservedAt: confirmed[0], shadowPsa10Observed: true};
  });
}

function projectBuybackSupport(summary, original, projected) {
  const support = summary?.support;
  if (!support?.cards) return summary;
  const cards = {...support.cards};
  for (let i = 0; i < original.length; i++) {
    const {id, identityKey, snkPsa10Price} = original[i];
    const blended = projected[i].snkPsa10Price;
    if (snkPsa10Price === blended || !Object.hasOwn(cards, id)) continue;
    cards[id] = Object.fromEntries(Object.entries(cards[id]).map(([shop, row]) => {
      const [ratio, offer, market, ...proof] = row.current || [];
      // Carry forward the scope and dates of the actual matched pair. Reprice
      // its current denominator only. Historical ratios and unverified pairs
      // retain their original values and eligibility checks.
      if (summary.cards?.[id]?.[shop]?.identity !== identityKey || market !== snkPsa10Price
          || !positivePrice(offer) || !positivePrice(ratio)) return [shop, row];
      return [shop, {...row, current: [offer / blended, offer, blended, ...proof]}];
    }));
  }
  return {...summary, support: {...support, cards}};
}

function prepareSource(source) {
  const marker = '// Browser event bindings start here; the audit runner evaluates the same model above this line.';
  return source.replace(marker, `
    const originalPsa10Audit = buildPsa10Audit;
    buildPsa10Audit = (card, price) => {
      const audit = originalPsa10Audit(card, price);
      if (card.shadowPsa10Observed) audit.adoptedPrice = price;
      return audit;
    };
    ${marker}
  `);
}

function compare(profile, before, after, quotes, frozen) {
  const old = new Map(before.rows.map(row => [row.id, row]));
  const next = new Map(after.rows.map(row => [row.id, row]));
  const change = (selected, excluded, gained) => {
    const quote = quotes.get(selected.id);
    return {id: selected.id, name: selected.name, mintorePrice: quote?.mintorePrice ?? null,
      psaIndexPrice: quote?.psaIndexPrice ?? null,
      beforePsa10: (gained ? excluded : selected)?.psa10 ?? null,
      afterPsa10: (gained ? selected : excluded)?.psa10 ?? null,
      mismatch: blend(quote?.mintorePrice, quote?.psaIndexPrice, frozen).mismatch,
      reasons: excluded?.reasons?.map(String) || []};
  };
  const beforeCandidates = before.rows.filter(row => row.qualified);
  const afterCandidates = after.rows.filter(row => row.qualified);
  return {id: profile.id, before: beforeCandidates.length, after: afterCandidates.length,
    gained: afterCandidates.filter(row => !old.get(row.id)?.qualified).map(row => change(row, old.get(row.id), true)),
    lost: beforeCandidates.filter(row => !next.get(row.id)?.qualified).map(row => change(row, next.get(row.id), false))};
}

function evaluateInProcess(root, profile, at, snapshot, frozen) {
  const {evaluate} = require('./digest_user_profiles');
  const before = evaluate(root, profile, at, [], {}, {});
  const after = evaluate(root, profile, at, [], {}, {prepareSource, projectState(state) {
    const projected = projectObservations(state.cards, snapshot, frozen, at);
    state.buybackObservationSummary = projectBuybackSupport(state.buybackObservationSummary, state.cards, projected);
    state.cards = projected;
  }});
  return compare(profile, before, after, new Map(snapshot.cards.map(row => [row.id, row])), frozen);
}

function read(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function run({root = ROOT, snapshotFile = path.join(root, FILE), output = path.join(root, REPORT),
  now = Date.now(), sample = false} = {}) {
  const snapshot = read(snapshotFile);
  const at = sample && snapshot?.fetchedAt ? snapshot.fetchedAt : new Date(now).toISOString();
  const date = evidence.calendarDay(at);
  const available = snapshot?.fetch?.status === 'success' && snapshot.date === date
    && Date.parse(snapshot.fetchedAt) <= Date.parse(at) && snapshot.input === (sample ? 'sample' : 'live');
  const previous = sample ? null : read(output);
  if (previous?.date === date && (available
    ? previous.status === 'success' && previous.snapshotAt === snapshot.fetchedAt
    : previous.status === 'source-unavailable')) return {status: 'not-due'};
  if (!available) {
    const unavailable = {version: 1, date, at, status: 'source-unavailable', fetch: snapshot?.fetch || null};
    atomicWrite(output, unavailable, 0);
    return unavailable;
  }
  const frozen = mintoreFrozen(read(path.join(root, 'data/market-source-freshness.json')));
  const results = profiles.map(profile => JSON.parse(execFileSync(process.execPath, [__filename, '--evaluate'], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({profile, at, snapshot, frozen}),
    maxBuffer: 8 * 1024 * 1024, timeout: 90000,
  })));
  const report = {version: 1, date, at, status: 'success', input: snapshot.input,
    snapshotAt: snapshot.fetchedAt, mintoreFrozen: frozen, profiles: results};
  atomicWrite(output, report, 0);
  return report;
}

if (require.main === module) {
  try {
    const [flag, snapshotFile, output] = process.argv.slice(2);
    if (flag === '--evaluate') {
      const {profile, at, snapshot, frozen} = JSON.parse(fs.readFileSync(0, 'utf8'));
      process.stdout.write(JSON.stringify(evaluateInProcess(process.cwd(), profile, at, snapshot, frozen)));
    } else {
      if (flag && (flag !== '--sample' || !snapshotFile || !output)) throw Error('Usage: --sample SNAPSHOT OUTPUT');
      console.log(JSON.stringify(run({snapshotFile, output, sample: flag === '--sample'})));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {projectObservations, projectBuybackSupport, compare, evaluateInProcess, run};
