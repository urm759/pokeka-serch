(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.DropGuardRecovery = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const dayMs = 86400000;

  function recentStart(today) {
    return new Date(Date.parse(`${today}T00:00:00Z`) - 6 * dayMs).toISOString().slice(0, 10);
  }

  function recentHold(observations, recoveryPrice, today) {
    const start = recentStart(today);
    const prices = observations.filter(([day]) => day >= start && day <= today).map(([, price]) => price);
    return { days: prices.length, held: prices.length >= 3 && prices.every(price => price >= recoveryPrice) };
  }

  function qualifies(data, id, today) {
    const row = data?.version === 1 && data.cards?.[id];
    if (!row || today < data.asOf) return false;
    const [recoveryPrice, observations] = row;
    return recentHold(observations, recoveryPrice, today).held;
  }

  return { recentStart, recentHold, qualifies };
});
