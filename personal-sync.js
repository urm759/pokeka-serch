'use strict';

(function () {
  const SYNC_URL = 'https://pokeka-checks.urm759-pokeka.workers.dev';
  const KEY = 'pokeka-checks-key-v1';
  const META = 'pokeka-personal-sync-v1';
  const QUICK_FILTERS = 'pokeka-quick-filter-preferences-v1';
  const MAX_BYTES = 1024 * 1024;
  const WRITE_DELAY = 2000;
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  // day|shop|card. The worker refuses a whole batch over one bad record, so this has to be the same check.
  const storePrice = (value, id) => isObject(value) && /^\d{4}-\d{2}-\d{2}\|[^|]{1,40}\|[a-z]+-\d+$/.test(id) &&
    [value.price, ...(Array.isArray(value.sales ?? []) ? value.sales ?? [] : [{}]).map(copy => copy?.price)]
      .every(price => price === null || (Number.isSafeInteger(price) && price > 0));
  const storeShop = (value, id) => isObject(value) && /^[^|]{1,40}$/.test(id);
  const layouts = new Map([
    ['pokeka-buy-favorites-v1', ['ids', value => value === true]],
    ['pokeka-buy-favorite-quantities-v1', ['map', Number.isFinite]],
    ['pokeka-buy-favorite-costs-v1', ['map', Number.isFinite]],
    ['pokeka-buy-favorite-plans-v1', ['map', value => typeof value === 'string']],
    ['pokeka-fixed-purchase-anchor-v1', ['map', isObject]],
    ['pokeka-backtest-actual-results-v1', ['map', isObject]],
    ['pokeka-grade-observations-v1', ['map', isObject]],
    ['pokeka-challenge-purchases-v1', ['records', (value, id) => isObject(value) && value.key === id]],
    ['pokeka-store-prices-v1', ['map', storePrice]],
    ['pokeka-store-shops-v1', ['map', storeShop]],
    [QUICK_FILTERS, ['json', isObject]],
    ['pokeka-look-view', ['text', value => value === 'list' || value === 'gallery']],
    ['pokeka-digest-holdings', ['json', Array.isArray]],
  ]);
  const numericKey = /^pokeka-digest-(?:funds|target|mixp|own-psa10-rate|buy-user-[a-z0-9-]+)$/;
  const numericLayout = ['text', value => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))];
  const layout = key => layouts.get(key) || (numericKey.test(key) ? numericLayout : null);
  const perRecord = type => type === 'map' || type === 'ids' || type === 'records';
  const validId = (type, id) => perRecord(type) ? Boolean(id) && !['__proto__', 'constructor', 'prototype'].includes(id) : id === '';
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  function localEntries(raw, [type, valid]) {
    if (raw === null) return [];
    const value = type === 'text' ? raw : JSON.parse(raw);
    if (type === 'ids' && Array.isArray(value)) return value.map(id => [String(id), true]);
    if (type === 'records' && value?.version === 1 && Array.isArray(value.records)) {
      return value.records.filter(row => typeof row?.key === 'string').map(row => [row.key, row]);
    }
    if (type === 'map' && isObject(value)) return Object.entries(value);
    if (!perRecord(type) && valid(value)) return [['', value]];
    return null;
  }

  function localValue(records, [type]) {
    const live = Object.entries(records).filter(([, row]) => !row.deleted);
    if (type === 'ids') return JSON.stringify(live.map(([id]) => id));
    if (type === 'map') return JSON.stringify(Object.fromEntries(live.map(([id, row]) => [id, row.value])));
    if (type === 'records') return JSON.stringify({ version: 1, records: live.map(([, row]) => row.value) });
    if (!live.length) return null;
    return type === 'text' ? live[0][1].value : JSON.stringify(live[0][1].value);
  }

  function pendingBody(items) {
    const encoder = new TextEncoder();
    const outgoing = {};
    let bytes = encoder.encode('{"v":1,"items":{}}').length;
    for (const [key, records] of Object.entries(items)) {
      for (const [id, row] of Object.entries(records)) {
        if (!row.pending) continue;
        const wire = row.deleted ? { at: row.at, deleted: true } : { at: row.at, value: row.value };
        const size = encoder.encode(JSON.stringify(id) + ':' + JSON.stringify(wire)).length + 1 +
          (outgoing[key] ? 0 : encoder.encode(JSON.stringify(key)).length + 4);
        if (bytes + size > MAX_BYTES) continue;
        (outgoing[key] ||= {})[id] = wire;
        bytes += size;
      }
    }
    return Object.keys(outgoing).length ? JSON.stringify({ v: 1, items: outgoing }) : null;
  }

  function createSync(host) {
    let endpoint, onChange, onStatus, key, timer, running, ready = false, started = false;
    let retryDelay = 5000, retryAt = 0, generation = 0, notifyTimer;
    const storageChanges = new Set(), uncaptured = new Set();
    let initialKeys = new Set();
    const storage = () => host.localStorage;
    const connectedKey = () => {
      try {
        const value = storage().getItem(KEY);
        return value && /^[\x20-\x7e]{12,}$/.test(value) ? value : null;
      } catch { return null; }
    };
    const readItems = () => {
      const saved = JSON.parse(storage().getItem(META) || 'null');
      return saved?.v === 1 && isObject(saved.items) ? saved.items : {};
    };
    const saveItems = items => storage().setItem(META, JSON.stringify({ v: 1, items }));
    const hasPending = items => Object.values(items).some(records => Object.values(records).some(row => row.pending));

    function capture(keys, initial = false) {
      const items = readItems();
      let changed = false;
      for (const key of keys) {
        const format = layout(key);
        const known = Object.hasOwn(items, key);
        // Search writes page defaults and migrates old settings at startup.
        if (!format || (initial && known && key === QUICK_FILTERS)) continue;
        let entries;
        try { entries = localEntries(storage().getItem(key), format); } catch { continue; }
        if (!entries) continue;
        const records = items[key] || {};
        const live = new Map(entries.filter(([id]) => validId(format[0], id)));
        for (const id of new Set([...live.keys(), ...Object.keys(records)])) {
          const row = records[id], value = live.get(id), deleted = !live.has(id);
          if (!deleted && !format[1](value, id)) continue;
          if (deleted ? row?.deleted : row && !row.deleted && same(row.value, value)) continue;
          const at = initial && !known ? 0 : Math.max(Date.now(), (row?.at ?? 0) + 1);
          records[id] = { at, ...(deleted ? { deleted: true } : { value }), pending: true, pulled: row?.pulled };
          items[key] = records;
          changed = true;
        }
      }
      if (changed) saveItems(items);
      return changed;
    }

    // Retry reading the current local values before sending or applying any remote state.
    function captureChanges() {
      const initial = initialKeys.size > 0 && capture(initialKeys, true);
      initialKeys.clear();
      const changed = uncaptured.size > 0 && capture(uncaptured);
      uncaptured.clear();
      return initial || changed;
    }

    function merge(remote) {
      if (remote?.v !== 1 || !isObject(remote.items)) throw new Error('Invalid sync state');
      const items = readItems();
      const changed = new Set();
      for (const key of new Set([...Object.keys(remote.items), ...Object.keys(items)])) {
        const format = layout(key);
        if (!format) continue;
        const incoming = remote.items[key] || {};
        const records = items[key] || {};
        let updateLocal = false;
        for (const id of new Set([...Object.keys(incoming), ...Object.keys(records)])) {
          if (!validId(format[0], id)) continue;
          const row = incoming[id], current = records[id];
          if (!Number.isSafeInteger(row?.at) || row.at < 0 || (row.deleted !== true && !format[1](row.value, id)) ||
              (current && row.at < current.at)) {
            // A later pull can repair a write lost to an overlapping KV update.
            if (current) current.pending = true;
            continue;
          }
          const deleted = row.deleted === true;
          const different = deleted ? current && !current.deleted : !current || current.deleted || !same(current.value, row.value);
          records[id] = { at: row.at, ...(deleted ? { deleted: true } : { value: row.value }),
            pulled: different || current?.pulled };
          updateLocal ||= Boolean(different);
        }
        items[key] = records;
        if (updateLocal) {
          const value = localValue(records, format);
          if (value === null) storage().removeItem(key);
          else storage().setItem(key, value);
          changed.add(key);
        }
      }
      saveItems(items);
      if (changed.size) onChange(changed);
      return hasPending(items);
    }

    function schedule(delay, write = true) {
      host.clearTimeout(timer);
      if (!endpoint || !key || host.navigator.onLine === false) return;
      timer = host.setTimeout(() => {
        timer = null;
        sync(write);
      }, Math.max(delay, retryAt - Date.now()));
    }

    async function sync(write = false) {
      if (!endpoint || !key || running || host.navigator.onLine === false || Date.now() < retryAt) return;
      if (connectedKey() !== key) { connectionChanged(); return; }
      const passphrase = key;
      const startedAt = generation;
      const active = () => generation === startedAt && connectedKey() === passphrase;
      let pending = false, retry = false;
      running = true;
      try {
        captureChanges();
        const items = readItems();
        const body = write && ready ? pendingBody(items) : null;
        if (write && ready && !body) {
          onStatus(hasPending(items) ? 'large' : 'synced');
          return;
        }
        const headers = { Authorization: 'Bearer ' + passphrase };
        if (body) headers['Content-Type'] = 'application/json';
        const res = await host.fetch(endpoint + '/sync', { method: body ? 'PUT' : 'GET', headers, body,
          cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
          signal: host.AbortSignal?.timeout?.(10000) });
        if (!active()) return;
        if (!res.ok) {
          ready = false;
          if (res.status === 429) retryAt = Date.now() + 600000;
          retry = res.status >= 500 || res.status === 429;
          onStatus(res.status === 413 ? 'large' : res.status === 404 ? 'unavailable' : 'waiting');
          return;
        }
        const remote = await res.json();
        if (!active()) return;
        captureChanges();
        pending = merge(remote);
        ready = true;
        retryDelay = 5000;
        onStatus(pending ? 'waiting' : 'synced');
      } catch {
        if (!active()) return;
        retry = true;
        onStatus('waiting');
      } finally {
        running = false;
        if (!active()) connectionChanged();
        else if (retry) {
          schedule(retryDelay, false);
          retryDelay = Math.min(retryDelay * 2, 60000);
        } else if (pending && !timer) schedule(WRITE_DELAY);
      }
    }

    function connectionChanged() {
      const current = connectedKey();
      if (current !== key) {
        key = current;
        generation++;
        ready = false;
        retryDelay = 5000;
        retryAt = 0;
        host.clearTimeout(timer);
        timer = null;
      }
      if (!key) onStatus('disconnected');
      else if (host.navigator.onLine === false) onStatus('waiting');
      else sync();
    }

    function start(change, { url = SYNC_URL, status = () => {} } = {}) {
      if (started) return;
      started = true;
      endpoint = url;
      onChange = change;
      onStatus = status;
      try {
        const local = storage();
        initialKeys = new Set(layouts.keys());
        for (let i = 0; i < local.length; i++) initialKeys.add(local.key(i));
        for (const key of Object.keys(readItems())) initialKeys.add(key);
        captureChanges();
      } catch { /* The pages keep working without storage access. */ }
      host.addEventListener('storage', event => {
        if (event.key === KEY) connectionChanged();
        if (event.key && layout(event.key)) {
          storageChanges.add(event.key);
          notifyTimer ??= host.setTimeout(() => {
            const changed = new Set(storageChanges);
            storageChanges.clear();
            notifyTimer = null;
            onChange(changed);
          }, 0);
        }
        if (event.key === META && ready && !timer) {
          try { if (hasPending(readItems())) schedule(WRITE_DELAY + 1000); } catch { /* Storage is optional. */ }
        }
      });
      host.addEventListener('online', connectionChanged);
      host.addEventListener('pageshow', event => { if (event.persisted) connectionChanged(); });
      host.document.addEventListener('visibilitychange', () => {
        if (host.document.visibilityState === 'visible') connectionChanged();
      });
      connectionChanged();
    }

    return {
      start,
      connectionChanged() { if (started) connectionChanged(); },
      connected: () => Boolean(connectedKey()),
      received(key, id = '') {
        try { return Boolean(readItems()[key]?.[id]?.pulled); } catch { return false; }
      },
      changed(...keys) {
        for (const key of keys) {
          initialKeys.delete(key);
          uncaptured.add(key);
        }
        try {
          if (captureChanges() && started) {
            onStatus(key ? 'waiting' : 'disconnected');
            if (ready) schedule(WRITE_DELAY);
          }
        } catch {
          if (!started) return;
          onStatus(key ? 'waiting' : 'disconnected');
          if (!timer && !running) schedule(retryDelay, false);
        }
      },
    };
  }

  if (typeof module === 'object' && module.exports) module.exports = { createSync };
  else globalThis.PokekaSync = createSync(window);
})();
