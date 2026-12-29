// The first view of a card search: names and the ギリギリライン worked out before publication (work/build_quick_lookup.js),
// shown while the page is still reading its data. The calculated result replaces it.
(function (root, factory) {
  const api = factory(root.CardSearchIndexModel || (typeof require === 'function' ? require('./search-index-model') : null),
    root.CatalogIndexAdapter || (typeof require === 'function' ? require('./catalog-index-adapter') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.QuickLook = api; api.start(root); }
})(typeof window !== 'undefined' ? window : globalThis, function (search, adapter) {
  'use strict';
  const LIMIT = 50, MAX_AGE = 48 * 3600000, yen = new Intl.NumberFormat('ja-JP');
  const escape = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const isForeignEdition = card => Boolean(card?.language && card.language !== 'ja')
    || /【[^】]*(?:台湾版|海外版|(?<!日本)語版)[^】]*】/.test(card?.name || '') || /•[A-Z]{2}•\d/.test(card?.name || '');
  let index = null, notes = null;

  function read(data, now = Date.now()) {
    if (data?.version !== 1 || !Array.isArray(data.cards)) return null;
    // The lines of 早見表 are as old as the digest, not as this list.
    const times = [data.at, data.sheetAt].filter(Boolean).map(at => now - Date.parse(at)), fresh = times.length > 0 && times.every(age => age > -600000 && age < MAX_AGE), found = new Map();
    const rows = data.cards.map(([id, n, s = 0, no = 0, r = 0, a = 0]) => {
      const printed = String(n || '').match(/\[([^\s\]]+) ([^\]]+)\]/);
      return { id, n, s: s === 0 ? printed?.[1] : s, no: no === 0 ? printed?.[2] : no, r: r || '', a: a || [], j: 'ja' };
    });
    if (fresh) {
      for (const [at, plans] of Object.entries(data.lines || {})) found.set(String(rows[at]?.id), plans);
      for (const at of data.none || []) found.set(String(rows[at]?.id), []);
    }
    return { index: search.hydrate(rows), notes: found };
  }
  // The search text of a card is the same in both lists, so what is already worked out is carried over, not repeated.
  function hydrate(rows) {
    if (!index) return search.hydrate(rows);
    const known = new Map(index.map(entry => [String(entry.id), entry]));
    const same = (row, entry) => entry && row.n === entry.n && (row.s || '') === (entry.s || '') && (row.no || '') === (entry.no || '')
      && (row.r || '') === (entry.r || '') && (row.a || []).join(' ') === entry.a.join(' ');
    return search.hydrate(rows.map(row => {
      const entry = known.get(String(row.id));
      return same(row, entry) ? { k: entry.k, sk: entry.sk, nok: entry.nok, x: entry.x, ...row } : row;
    }));
  }
  function matches(entries, query) {
    if (!search.compact(query)) return [];
    return adapter.fromSearchAndCompletion(search.search(entries, query, { limit: Infinity }), {}).filter(entry => !isForeignEdition(entry));
  }
  function note(id, known = notes) {
    const plans = known?.get(String(id));
    if (!plans) return known?.size ? '<span><b>PSA10の値段なし</b>・くわしくは計算中</span>' : '<span>価格・利益は計算中</span>';
    if (!plans.length) return '<span><b>条件内の買値なし</b>・くわしくは計算中</span>';
    return plans.map(([label, line, profit, annual], at) => `<span>${at ? '' : 'ギリギリライン '}<b>¥${yen.format(line)}</b>（${escape(label)}）で買えば 期待利益 ${profit < 0 ? '−' : '+'}¥${yen.format(Math.round(Math.abs(profit)))}${Number.isFinite(annual) ? `・資金効率 ${annual.toFixed(1)}%/年` : ''}</span>`).join('');
  }
  function view(entries, query, known = notes) {
    const all = matches(entries, query), shown = all.slice(0, LIMIT);
    const html = shown.length ? `<ul class="early-names">${shown.map(entry => {
      const end = entry.name.indexOf(']') + 1 || entry.name.length;
      return `<li data-early-row><strong>${escape(entry.name.slice(0, end))}</strong> <small>${escape(entry.name.slice(end))}</small>${note(entry.id, known)}</li>`;
    }).join('')}</ul>` : '';
    const progress = !all.length ? '一致するカードはありません'
      : all.length > shown.length ? `${yen.format(shown.length)}枚を表示・ほか ${yen.format(all.length - shown.length)}枚・くわしくは計算中`
      : `${yen.format(all.length)}枚・くわしくは計算中`;
    return { html, progress, matches: all };
  }

  function start(window) {
    const { document, location } = window, params = new URL(location.href).searchParams;
    const plain = [...params.keys()].every(key => key === 'q');
    if (!plain) return;
    const input = document.getElementById('qInput');
    const draw = () => {
      if (api.taken || !index) return;
      const query = input.value.trim(), grid = document.getElementById('grid'), text = document.getElementById('resultProgress');
      const seen = query ? view(index, query) : { html: '', progress: '' };
      grid.innerHTML = seen.html; if (text) text.textContent = seen.progress;
    };
    if (params.get('q') && !input.value) input.value = params.get('q');
    input.addEventListener('input', () => { api.typed = true; draw(); });
    window.fetch('./data/quick-lookup.json').then(response => response.ok ? response.json() : null).then(data => {
      const ready = read(data); if (!ready) return;
      index = ready.index; notes = ready.notes;
      if (document.getElementById('grid')) draw(); else document.addEventListener('DOMContentLoaded', draw, { once: true });
    }).catch(() => {});
  }
  const api = { read, hydrate, matches, view, note, isForeignEdition, start, taken: false, typed: false };
  return api;
});
