(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.ReleaseYearFilter = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function year(card, completion = {}) {
    const date = card.releaseDate || completion.rd;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date || "") && Number.isFinite(Date.parse(date))) return Number(date.slice(0, 4));
    const value = card.releaseYear ?? completion.ry;
    return value != null && Number.isInteger(Number(value)) && Number(value) >= 1996 && Number(value) <= 2100 ? Number(value) : null;
  }
  function matches(card, completion, enabled, includeUnknown) {
    if (!enabled) return true;
    const value = year(card, completion);
    return value == null ? Boolean(includeUnknown) : value >= 2020;
  }
  const releaseAgeBands = {
    under6: "発売6か月未満",
    under18: "発売6〜18か月未満",
    under72: "発売18〜72か月未満",
    atLeast72: "発売72か月以上",
    unknown: "発売日不明",
  };
  function releaseAgeBand(card, today) {
    const date = card.catalogCompletion?.rd || card.releaseDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return { key: "unknown", date: null };
    const release = new Date(`${date}T00:00:00Z`);
    if (!Number.isFinite(release.getTime()) || release.toISOString().slice(0, 10) !== date || date > today) {
      return { key: "unknown", date: null };
    }
    const beforeAnniversary = months => {
      const year = release.getUTCFullYear(), month = release.getUTCMonth() + months;
      const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      const anniversary = new Date(Date.UTC(year, month, Math.min(release.getUTCDate(), lastDay)));
      return today < anniversary.toISOString().slice(0, 10);
    };
    const key = beforeAnniversary(6) ? "under6" : beforeAnniversary(18) ? "under18"
      : beforeAnniversary(72) ? "under72" : "atLeast72";
    return { key, date };
  }
  return { year, matches, releaseAgeBand, releaseAgeBands };
});
