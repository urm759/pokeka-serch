(function attachSearchIndexModel(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CardSearchIndexModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createSearchIndexModel() {
  function normalize(value) {
    return String(value || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[‐‑‒–—―ー−]/g, "-")
      .replace(/[\[\]【】()（）{}「」『』・,:：／/\\]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function compact(value) {
    return normalize(value).replace(/[^0-9a-z\u3040-\u30ff\u3400-\u9fff]+/gi, "");
  }

  function numberKey(value) {
    const normalized = String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const match = normalized.match(/(\d{1,3})\/(\d{1,3})/);
    if(match)return `${Number(match[1])}/${Number(match[2])}`;
    const promo=normalized.match(/^(?:(\d{1,3})\/(?:xy|sm|s|sv|m)-p|(?:xy|sm|s|sv|m)-p(\d{1,3})|(\d{1,3}))$/);
    return promo?String(Number(promo[1]||promo[2]||promo[3])):"";
  }

  function queryParts(value) {
    const normalized = normalize(value);
    const compacted = compact(value);
    const number = numberKey(value);
    const rawNormalized = String(value || "").normalize("NFKC").toLowerCase().replace(/[‐‑‒–—―ー−]/g, "-");
    const promo = rawNormalized.trim().match(/^(?:(\d{1,3})\s*\/\s*((?:xy|sm|s|sv|m)-p)|((?:xy|sm|s|sv|m)-p)\s+(\d{1,3}))$/);
    if(promo)return {normalized,compacted,number:String(Number(promo[1]||promo[4])),setCandidate:compact(promo[2]||promo[3]),promo:true};
    const setCandidate = rawNormalized
      .replace(/\d{1,3}\s*\/\s*\d{1,3}.*/, "")
      .split(" ")
      .filter(Boolean)
      .at(-1) || "";
    return { normalized, compacted, number, setCandidate: compact(setCandidate) };
  }

  function rankEntry(entry, query) {
    const parts = typeof query === "string" ? queryParts(query) : query;
    if (!parts.compacted) return 0;
    const text = String(entry.k || compact(`${entry.n || ""} ${(entry.a || []).join(" ")} ${entry.s || ""} ${entry.no || ""} ${entry.id || ""}`));
    const name = String(entry.nn || entry.k || compact(entry.n || ""));
    const setCode = String(entry.sk || compact(entry.s || ""));
    const cardNumber = String(entry.nok || numberKey(entry.no || ""));
    const exactNumber = Boolean(parts.number && cardNumber === parts.number);
    const exactSet = Boolean(!parts.setCandidate || setCode === parts.setCandidate || setCode.includes(parts.setCandidate));
    if (exactNumber && exactSet) return 1000 + (name.includes(parts.compacted) ? 50 : 0);
    if (exactNumber) return 850;
    if (name === parts.compacted) return 800;
    if (text.startsWith(parts.compacted)) return 700;
    if (text.includes(parts.compacted)) return 500;
    const tokens = parts.normalized.split(" ").map(compact).filter(Boolean);
    return tokens.length && tokens.every((token) => text.includes(token)) ? 350 : -1;
  }

  // Owner 2026-12-30: 「リザードン 011」 must not show another card because its pack is called リザードンVSTAR vs …, or because
  // 011 sits inside 201/165. Each step only applies while a card is left, so a pack name or a part of a number still finds cards.
  function focus(ranked, parts) {
    const words = parts.normalized.split(" ").filter(word => compact(word));
    // プロモ and ミラー are kinds of a print, written in some names and only in the pack text of others.
    const names = words.filter(word => /[\u3040-\u30ff\u3400-\u9fff]/.test(word)).map(compact).filter(word => !/^プロモ|ミラ$/.test(word));
    const numbers = words.filter(word => /^\d{1,3}$/.test(word)).map(Number);
    const keep = (items, test) => { const kept = items.filter(({entry}) => test(entry)); return kept.some(({entry}) => (entry.j || "ja") === "ja") ? kept : items; };
    const all = words.map(compact);
    let left = keep(ranked, entry => { const text = String(entry.k || compact(`${entry.n || ""} ${entry.no || ""}`)); return all.every(word => text.includes(word)); });
    if (names.length) left = keep(left, entry => {
      const full = String(entry.n || ""), pack = full.slice(full.indexOf("]") + 1), title = pack.match(/[「『](.+)[」』]/);
      if (title && compact(title[1]) === parts.compacted || names.length > 1 && compact(pack).includes(parts.compacted)) return true;
      const name = compact(`${full.split(/[:：\[]/)[0]} ${(entry.a || []).join(" ")}`);
      return names.some(word => name.includes(word));
    });
    if (numbers.length) left = keep(left, entry => {
      const printed = new Set((normalize(`${entry.n || ""} ${entry.no || ""}`).match(/[0-9a-z]+/g) || []).filter(part => /^\d+$/.test(part)).map(Number));
      return numbers.every(number => printed.has(number));
    });
    return left;
  }

  function search(entries, query, options = {}) {
    const parts = queryParts(query);
    const limit = Math.max(1, Number(options.limit || 250));
    const exactIdentity = parts.number && parts.setCandidate
      ? `${parts.setCandidate}|${parts.number}`
      : "";
    if (exactIdentity) {
      const exactMatches = (Array.isArray(entries) ? entries : []).filter((entry) => entry.x === exactIdentity);
      if (exactMatches.length) return exactMatches.slice(0, limit);
    }
    const ranked = (Array.isArray(entries) ? entries : [])
      .map((entry) => ({ entry, score: rankEntry(entry, parts) }))
      .filter((item) => item.score >= 0)
      .sort((left, right) => right.score - left.score || String(left.entry.n || "").localeCompare(String(right.entry.n || ""), "ja"));
    const exact = ranked.filter((item) => item.score >= 1000);
    return (exact.length ? exact : focus(ranked, parts))
      .slice(0, limit)
      .map((item) => item.entry);
  }

  function hydrate(entries) {
    return entries.map(entry => ({ ...entry,
      p:entry.p ?? `data/card-catalog/chunks/${String(Number(entry.c||0)).padStart(3,'0')}.json`,
      k:entry.k ?? compact(`${entry.n||''} ${(entry.a||[]).join(' ')} ${entry.s||''} ${entry.no||''} ${entry.r||''} ${entry.id||''}`),
      sk:entry.sk ?? compact(entry.s||''), nok:entry.nok ?? numberKey(entry.no||''),
      x:entry.x ?? (numberKey(entry.no||'')&&compact(entry.s||'')?`${compact(entry.s)}|${numberKey(entry.no)}`:'') }));
  }
  function matchesCard(card, query) {
    const parts=queryParts(query),text=`${card.name || ''} ${card.model || ''} ${card.id || ''}`;
    if(normalize(text).includes(parts.normalized)||compact(text).includes(parts.compacted))return true;
    return Boolean(parts.promo && compact(card.setCode)===parts.setCandidate
      && numberKey(card.cardNumber || card.model)===parts.number);
  }
  return { compact, normalize, numberKey, queryParts, rankEntry, search, hydrate, matchesCard };
});
