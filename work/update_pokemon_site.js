const { readHistory } = require('./history_partitions');
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const { canonicalIdentity } = require("./card_identity");
const { sourceReference } = require("./source_identity_guard");
const { retainedPriceObservations } = require("./retained_price_observation.js");
const rawPriceGuard = require("./mintore_raw_price_guard");
const psa9PriceHold = require("./psa9_price_hold");

const FAST_UPDATE = process.env.FAST_UPDATE === "1";
const HTTP_CACHE_PATH = path.join(__dirname, "daily-http-cache.json");
const UPDATE_METRICS = { httpRequests: 0, cacheHits: 0 };

function contentHash(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

function resolveSiteRoot() {
  const standaloneRoot = path.join(__dirname, "..");
  if (fs.existsSync(path.join(standaloneRoot, "index.html"))) {
    return standaloneRoot;
  }
  return path.join(standaloneRoot, "outputs", "github-site");
}

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    UPDATE_METRICS.httpRequests += 1;
    const res = await fetch(url, {
      headers: {
        "user-agent": "Mozilla/5.0",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
    }
    const text=await res.text();
    const capture=require('./mintrade_source_capture');if(capture.eligible(url))capture.save(resolveSiteRoot(),{url,text,status:res.status});
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSourceGate(url, forceDeepScan = false) {
  const cache = safeReadJson(HTTP_CACHE_PATH, {});
  const previous = cache[url] || {};
  const headers = { "user-agent": "Mozilla/5.0" };
  if (!forceDeepScan && previous.etag) headers["if-none-match"] = previous.etag;
  if (!forceDeepScan && previous.lastModified) headers["if-modified-since"] = previous.lastModified;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    UPDATE_METRICS.httpRequests += 1;
    const response = await fetch(url, { headers, signal: controller.signal });
    if (response.status === 304) {
      UPDATE_METRICS.cacheHits += 1;
      return { changed: false, cache, pending: previous, reason: "HTTP 304" };
    }
    if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
    const text = await response.text();
    require('./mintrade_source_capture').save(resolveSiteRoot(),{url,text,status:response.status});
    const hash = contentHash(text);
    if (!forceDeepScan && previous.hash && previous.hash === hash) {
      UPDATE_METRICS.cacheHits += 1;
      return { changed: false, cache, pending: previous, reason: "content hash unchanged" };
    }
    return {
      changed: true,
      text,
      cache,
      pending: {
        etag: response.headers.get("etag") || null,
        lastModified: response.headers.get("last-modified") || null,
        hash,
        checkedAt: new Date().toISOString(),
      },
      reason: forceDeepScan ? "scheduled source-ID deep scan" : previous.hash ? "content changed" : "initial cache",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, limit) }, () => worker()));
  return results;
}

function pickScriptUrls(html) {
  return [...new Set([...html.matchAll(/\/_next\/static\/chunks\/[^"'\\s]+\.js(?:\?dpl=[^"'\\s]+)?/g)].map((m) => m[0]))];
}

function resolveCardsChunkUrl(html, runtime) {
  const chunkPathMatch = runtime.match(/static\/chunks\/"\+e\+"\.([a-z0-9]+)\.js"/);
  if (!chunkPathMatch) {
    throw new Error("Unable to read current chunk hash from webpack runtime");
  }
  return `https://toreca-souba.com/_next/static/chunks/280.${chunkPathMatch[1]}.js`;
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function isRecentDate(value, maxDays = 30) {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) && Date.now() - parsed <= maxDays * 86400000;
}

const MIN_OFFICIAL_PSA_RATE = Number(process.env.PSA_MIN_OFFICIAL_RATE || 1);
const MIN_OFFICIAL_PSA_TOTAL = Number(process.env.PSA_MIN_OFFICIAL_TOTAL || 500);

function buildPsaQuery(name) {
  const match = String(name || "").match(/\[([^\]]+)\]/);
  if (!match) return null;
  const raw = match[1].trim();
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const setCode = parts[0].toUpperCase();
    const cardNo = String(parts[1]).split("/")[0].replace(/^#/, "").toUpperCase();
    if (setCode && cardNo) {
      return `Pokemon Japanese ${setCode} ${cardNo}`;
    }
  }
  const codeOnly = raw.match(/^([A-Za-z0-9-]+)$/);
  if (codeOnly) {
    return `Pokemon Japanese ${codeOnly[1].toUpperCase()}`;
  }
  return null;
}

function buildTorecaCardUrl(id) {
  return `https://toreca-souba.com/cards/${id}`;
}

function extractSnkrProductUrl(html) {
  const candidates = [];
  const regexes = [
    /snkrdunk\.com\/(?:apparels|trading-cards|products)\/\d+(?:\/used\/\d+)?/gi,
    /https?:\/\/snkrdunk\.com\/(?:apparels|trading-cards|products)\/\d+(?:\/used\/\d+)?/gi,
    /href=["']([^"']*\/(?:apparels|trading-cards|products)\/\d+(?:\/used\/\d+)?)["']/gi,
  ];
  for (const regex of regexes) {
    for (const match of String(html || "").matchAll(regex)) {
      const raw = match[1] || match[0] || "";
      if (!raw) continue;
      const normalized = raw.startsWith("http")
        ? raw
        : raw.startsWith("snkrdunk.com/")
          ? `https://${raw}`
          : `https://snkrdunk.com${raw.startsWith("/") ? raw : `/${raw}`}`;
      candidates.push(normalized.replace(/\/used\/\d+.*$/i, ""));
    }
  }
  return [...new Set(candidates)].find(Boolean) || "";
}

function isSnkrProductUrl(value) {
  return /^https?:\/\/(?:www\.)?snkrdunk\.com\/(?:apparels|trading-cards|products)\/\d+/i.test(String(value || ""));
}

function buildSnkrSearchUrl(card) {
  const query = String(card?.name || card?.psaQuery || "")
    .split("[")[0]
    .replace(/\(.+?\)/g, "")
    .trim();
  return query
    ? `https://snkrdunk.com/search?brandId=pokemon&categoryId=25&isUnderRetail=false&keywords=${encodeURIComponent(query)}`
    : "https://snkrdunk.com/search/";
}

async function resolveSnkrUrlFromPage(pageUrl, fallbackCard) {
  const result = { snkrUrl: "" };
  try {
    const html = await fetchText(pageUrl);
    const direct = extractSnkrProductUrl(html);
    if (direct) {
      result.snkrUrl = direct;
      return result;
    }
  } catch {
    // Fall back below.
  }
  result.snkrUrl = buildSnkrSearchUrl(fallbackCard);
  return result;
}

function normalizeCardNo(cardNo) {
  const raw = String(cardNo || "").trim().replace(/^#/, "").toUpperCase();
  if (!raw) return "";
  const stripped = raw.replace(/^0+/, "");
  return stripped || raw;
}

function psaQueryCandidates(query) {
  const match = String(query || "").match(/^Pokemon Japanese\s+(.+?)\s+([A-Z0-9-]+)$/i);
  if (!match) return query ? [query] : [];
  const setCode = match[1].trim().toUpperCase();
  const cardNo = normalizeCardNo(match[2]);
  const padded = String(match[2]).trim().replace(/^#/, "").toUpperCase();
  const candidates = [];
  if (setCode && padded) candidates.push(`Pokemon Japanese ${setCode} ${padded}`);
  if (setCode && cardNo && cardNo !== padded) candidates.push(`Pokemon Japanese ${setCode} ${cardNo}`);
  return [...new Set(candidates)];
}

function jstDate() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function safeReadJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function readPsaSetManifest() {
  const manifestPath = path.join(__dirname, "psa_set_urls.json");
  const fallback = [];
  const manifest = safeReadJson(manifestPath, fallback);
  return Array.isArray(manifest) ? manifest : fallback;
}

function readCardrushCatalog() {
  const catalogPath = path.join(__dirname, "cardrush_catalog.json");
  const fallback = [];
  const catalog = safeReadJson(catalogPath, fallback);
  return Array.isArray(catalog) ? catalog : fallback;
}

function normalizeLooseText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[０-９]/g, (s) => String.fromCharCode(s.charCodeAt(0) - 0xfee0))
    .replace(/[‐−–—]/g, "-")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function extractFinishKind(value) {
  const text = String(value || "");
  if (/マスターボールミラー|マスボ(?:ミラー)?/i.test(text)) return "master-ball-mirror";
  if (/モンスターボールミラー|モンボ(?:ミラー)?/i.test(text)) return "monster-ball-mirror";
  if (/SAR\s*仕様/i.test(text)) return "sar-style";
  if (/ミラー/i.test(text)) return "mirror";
  if (/旧裏/i.test(text)) return "old-back";
  if (/英語版/i.test(text)) return "english";
  if (/アンリミ/i.test(text)) return "unlimited";
  if (/(?:^|[^A-Z0-9])1ED(?:[^A-Z0-9]|$)/i.test(text)) return "first-edition";
  return "";
}

function resolveCardrushMatch(card, catalog) {
  const haystack = normalizeLooseText(
    [
      card.name,
      card.model,
      card.variant,
      card.rarity,
      card.psaQuery,
    ]
      .filter(Boolean)
      .join(" ")
  );
  const cardFinish = extractFinishKind(card.name);
  for (const entry of catalog || []) {
    if (String(entry.state || "A").toUpperCase() !== "A") continue;
    const entryFinish = extractFinishKind(entry.name);
    if ((cardFinish || entryFinish) && cardFinish !== entryFinish) continue;
    const keys = Array.isArray(entry.matchKeys) ? entry.matchKeys : [];
    if (keys.length && keys.every((key) => haystack.includes(normalizeLooseText(key)))) {
      return entry;
    }
  }
  return null;
}

function readOfficialPsaPopulation() {
  const filePath = path.join(resolveSiteRoot(), "data", "psa-official-populations.json");
  const data = safeReadJson(filePath, null);
  if (!data || typeof data !== "object") return {};
  return data.byQuery && typeof data.byQuery === "object" ? data.byQuery : {};
}

function extractSetCodeFromLabel(label) {
  const match = String(label || "").match(/Pokemon Japanese\s+(.+?)$/i);
  if (!match) return "";
  return match[1].trim().replace(/\s+/g, " ").toUpperCase();
}

function buildOfficialPsaAliases(byQuery) {
  function shortCodeFromOfficial(rest) {
    const token = String(rest || "").trim().split(/\s+/)[0] || "";
    if (!token) return "";
    if (/^(?:SV|SM|XY|S|M|PCG|PMCG|CP|E)\-P$/i.test(token)) return token.toUpperCase();
    if (/^PMCG\d*\-\d+$/i.test(token)) return token.toUpperCase();
    const hyphen = token.indexOf("-");
    if (hyphen > 0) {
      const head = token.slice(0, hyphen).toUpperCase();
      const tail = token.slice(hyphen + 1).toUpperCase();
      if (head.length <= 3 && tail.length <= 3) return token.toUpperCase();
      return head;
    }
    return token.toUpperCase();
  }

  const aliases = {};
  for (const [query, row] of Object.entries(byQuery || {})) {
    const match = String(query || "").match(/^Pokemon Japanese\s+(.+?)\s+(\d+)$/i);
    const cardNo = match ? match[2] : String(row?.cardNo || "").trim();
    const derivedSources = [];
    if (match) derivedSources.push(match[1]);
    const sourceSet = extractSetCodeFromLabel(row?.sourceSet || "");
    if (sourceSet) derivedSources.push(sourceSet);
    for (const source of derivedSources) {
      const shortCode = shortCodeFromOfficial(source);
      if (!shortCode || !cardNo) continue;
      aliases[`Pokemon Japanese ${shortCode} ${cardNo}`] = row;
    }
  }
  return aliases;
}

async function main() {
  const sourceUrl = "https://toreca-souba.com/cards";
const startedAt = Date.now();
  const pairReceipt=safeReadJson(path.join(resolveSiteRoot(),'data/psa10-observation-receipt.json'),null);
  const pairPlan=require('./buyback_pair_refresh').plan(safeReadJson(path.join(resolveSiteRoot(),'data/pokemon-cards.json'),[]),
    safeReadJson(path.join(resolveSiteRoot(),'data/shop-buyback-summary.json'),{}),pairReceipt,
    safeReadJson(path.join(resolveSiteRoot(),'work/source-update-runs.json'),{}).sources?.toreca,startedAt);
  const requiredDay=process.env.PRICE_PAIR_RECHECK_DAY||pairPlan.requiredDay;
  const pricePayloadDue=require('./price_payload_gate').due(pairReceipt,startedAt,{requiredDay});
  const gate = FAST_UPDATE ? await fetchSourceGate(sourceUrl, process.env.FAST_DEEP_SCAN === "1" || pricePayloadDue) : null;
  if(gate?.changed && pricePayloadDue)gate.reason=requiredDay?'買取提示と同日の相場を既存一括枠で実確認':'価格原票の6時間目標・次回2時間枠へ先回り再確認';
  if (FAST_UPDATE && !gate.changed) {
    require('./update_yuyutei_torecacamp').reconcileCampPriceChecks(resolveSiteRoot());
    console.log(`FAST_UPDATE_RESULT ${JSON.stringify({ changed: false, changedCards: 0, processedCards: 0, regeneratedFiles: 0, httpRequests: UPDATE_METRICS.httpRequests, cacheHits: UPDATE_METRICS.cacheHits, durationMs: Date.now() - startedAt, reason: gate.reason, llmCalls: 0 })}`);
    return;
  }
  const cardsHtml = FAST_UPDATE ? gate.text : await fetchText(sourceUrl);
  const scriptUrls = pickScriptUrls(cardsHtml);
  const runtimePath = scriptUrls.find((u) => u.includes("/webpack-"));
  if (!runtimePath) {
    throw new Error("Unable to find webpack runtime script on cards page");
  }
  const runtimeUrl = `https://toreca-souba.com${runtimePath}`;
  const runtime = await fetchText(runtimeUrl);
  const chunkUrl = resolveCardsChunkUrl(cardsHtml, runtime);
  const chunk = await fetchText(chunkUrl);
  const psaSetManifest = readPsaSetManifest();
  const cardrushCatalog = readCardrushCatalog();
  const officialPsaByQuery = readOfficialPsaPopulation();
  const officialPsaAliases = buildOfficialPsaAliases(officialPsaByQuery);
  const base = path.join(resolveSiteRoot(), "data");
  const jsonPath = path.join(base, "pokemon-cards.json");
  const previousCards = safeReadJson(jsonPath, []);
  const previousById = new Map((Array.isArray(previousCards) ? previousCards : []).map((card) => [card.id, card]));
  const previousByIdentity = new Map(
    (Array.isArray(previousCards) ? previousCards : []).map((card) => [card.identityKey || canonicalIdentity(card).key, card])
  );
  const metaJsonPath = path.join(base, "pokemon-cards-meta.json");
  const previousMeta = safeReadJson(metaJsonPath, {});
  const stableIdAliases = safeReadJson(path.join(__dirname, "card-id-aliases.json"), {});
  const arrivalsPath = path.join(__dirname, "card-new-arrivals.json");
  const arrivals = safeReadJson(arrivalsPath, { version: 1, cards: {} });
  arrivals.cards ||= {};
  const lifecyclePath = path.join(__dirname, "card-lifecycle.json");
  const lifecycle = safeReadJson(lifecyclePath, { version: 1, cards: {} });
  lifecycle.cards ||= {};
  const updatedAt = jstDate();
  const priceBatchObservedAt = new Date().toISOString();
  const payloadHash = contentHash(chunk);
  const rawSales = rawPriceGuard.indexSales(safeReadJson(path.join(__dirname, 'domestic-raw-sale-evidence.json'), null));
  const psa9Seed = safeReadJson(path.join(__dirname, 'psa9-price-seed.json'), {})?.cards || {};
  const incidentHistory = previousMeta.updatedAt === rawPriceGuard.INCIDENT_DAY
    ? readHistory(path.join(__dirname, '..'), 'work/market_stability_history.json').cards : null;

  let moduleMap = null;
  const sandbox = {
    self: {
      webpackChunk_N_E: {
        push(args) {
          moduleMap = args[1];
          return args;
        },
      },
    },
  };
  vm.runInNewContext(chunk, sandbox, { timeout: 30000 });
  if (!moduleMap || typeof moduleMap[93280] !== "function") {
    throw new Error("Unable to locate data module 93280");
  }

  const mod = { exports: {} };
  moduleMap[93280](mod);
  const all = mod.exports;
  const pokemonSourceRaw = all.filter((c) => c.title === "ポケモン");
  const sourceDuplicateIds = [];
  const sourceIdentityKeys = new Set();
  const pokemonSource = pokemonSourceRaw.filter((card) => {
    const identity = canonicalIdentity(card);
    const key = identity.reviewRequired ? `${identity.key}|source:${card.id}` : identity.key;
    if (sourceIdentityKeys.has(key)) {
      sourceDuplicateIds.push(card.id);
      return false;
    }
    sourceIdentityKeys.add(key);
    return true;
  });
  if (previousCards.length >= 1000 && pokemonSource.length < Math.floor(previousCards.length * 0.85)) {
    throw new Error(`みんトレ掲載数急減 ${previousCards.length}→${pokemonSource.length}。既存カタログを保持して形式・取得状態の確認待ち`);
  }
  const sourceIds = new Set(pokemonSource.map((card) => card.id));
  const addedCards = pokemonSource.filter((card) => !previousById.has(card.id) && !previousByIdentity.has(canonicalIdentity(card).key));
  for (const card of addedCards) {
    const stableId = stableIdAliases[card.id] || card.id;
    arrivals.cards[stableId] ||= { firstSeenAt: updatedAt, sourceId: card.id, name: card.name };
    const previousLife = lifecycle.cards[stableId] || {};
    lifecycle.cards[stableId] = {
      ...previousLife,
      firstSeenAt: previousLife.firstSeenAt || updatedAt,
      lastSeenAt: updatedAt,
      reappearedAt: previousLife.lastRemovedAt ? updatedAt : previousLife.reappearedAt || null,
    };
  }
  const supplementIds = new Set(safeReadJson(path.join(__dirname,'domestic-catalog-supplements.json'),{cards:[]}).cards.map(card=>card.id));
  const removedIds = [...previousById.entries()]
    .filter(([id]) => !supplementIds.has(id))
    .filter(([id, card]) => !sourceIds.has(id) && !sourceIdentityKeys.has(card.identityKey || canonicalIdentity(card).key))
    .map(([id]) => id);
  for (const id of removedIds) {
    lifecycle.cards[id] = { ...(lifecycle.cards[id] || {}), lastRemovedAt: updatedAt };
    delete arrivals.cards[id];
  }
  for (const card of pokemonSource) {
    const stableId = stableIdAliases[card.id] || card.id;
    lifecycle.cards[stableId] = {
      ...(lifecycle.cards[stableId] || {}),
      firstSeenAt: lifecycle.cards[stableId]?.firstSeenAt || arrivals.cards[stableId]?.firstSeenAt || updatedAt,
      lastSeenAt: updatedAt,
    };
  }
  const isPromo = (card) => /プロモ|PROMO|(?:^|\s)[A-Z0-9-]+-P(?:\s|\]|$)/i.test(`${card.name || ""} ${card.model || ""}`);
  const snkrBatch = Math.max(0, Number(process.env.SNKR_BATCH || 500));
  const snkrPending = new Set(
    pokemonSource
      .filter((card) => !isSnkrProductUrl((previousById.get(card.id) || previousByIdentity.get(canonicalIdentity(card).key))?.snkUrl))
      .slice(0, snkrBatch || 0)
      .map((card) => card.id)
  );
  const snkrConcurrency = Math.max(1, Number(process.env.SNKR_CONCURRENCY || 8));
  console.log(`snkr direct lookup: ${snkrPending.size} card(s)`);
  const pokemonRows = await mapLimit(
    pokemonSource,
    snkrConcurrency,
    async (c) => {
        const identity = canonicalIdentity(c);
        const psaQuery = buildPsaQuery(c.name);
        const officialRow =
          psaQueryCandidates(psaQuery).map((key) => officialPsaByQuery[key] || officialPsaAliases[key]).find(Boolean) || null;
        const aliasedId = stableIdAliases[c.id] || null;
        const previous = previousById.get(c.id) || (aliasedId ? previousById.get(aliasedId) : null) || previousByIdentity.get(identity.key) || {};
        const stableId = aliasedId || previous.id || c.id;
        const sourceRef = sourceReference(c.id, stableId, previous, c.img);
        const guard = rawPriceGuard.inspect({
          id: stableId, sourceId: sourceRef.sourceId, name: c.name, model: c.model, rarity: c.rarity,
          cardNumber: identity.cardNumber, language: identity.language,
          identityKey: identity.key, identityReviewRequired: identity.reviewRequired,
        }, previous, c.price, {
          observedAt: priceBatchObservedAt, payloadHash, sales: rawSales.get(stableId),
          history: incidentHistory, previousBatchAt: previousMeta.updatedAt,
        });
        const holdingRawPrice = guard?.status === 'pending';
        const arrival = arrivals.cards[stableId] || arrivals.cards[c.id] || null;
        // Cardrush matching scans its public catalog. Preserve existing links and
        // skip cards without a PSA10 market price, which cannot affect this site's
        // profit decisions and made a source refresh needlessly expensive.
        const cardrushMatch = FAST_UPDATE || previous.cardrushUrl || !Number(c.snkPsa10Price)
          ? null
          : resolveCardrushMatch(c, cardrushCatalog);
        const officialRate = num(officialRow?.psa10Rate);
        const officialTotal = num(officialRow?.psaTotal);
        const officialCount = num(officialRow?.psa10Count);
        const keepOfficial =
          Number.isFinite(officialRate) &&
          Number.isFinite(officialTotal) &&
          Number.isFinite(officialCount) &&
          officialTotal >= MIN_OFFICIAL_PSA_TOTAL &&
          officialRate >= MIN_OFFICIAL_PSA_RATE;
        const pageUrl = buildTorecaCardUrl(c.id);
        const previousSnkrUrl = previous.snkUrl || "";
        const pageMeta = snkrPending.has(c.id)
          ? await resolveSnkrUrlFromPage(pageUrl, c)
          : { snkrUrl: previousSnkrUrl || buildSnkrSearchUrl(c) };
        return {
          id: stableId,
          sourceId: sourceRef.sourceId,
          title: c.title,
          name: c.name,
          pageUrl,
          model: c.model,
          variant: c.variant || "",
          rarity: c.rarity || "",
          psaQuery,
          img: sourceRef.image,
          snkrUrl: pageMeta.snkrUrl || "",
          price: holdingRawPrice ? guard.baseline.price : num(c.price) ?? num(previous.price),
          snkPrice: num(c.snkPrice) ?? num(previous.snkPrice),
          snkPsa10Price: num(c.snkPsa10Price) ?? num(previous.snkPsa10Price),
          snkPsa9Price: num(c.snkPsa9Price) ?? num(previous.snkPsa9Price),
          ...retainedPriceObservations(c, previous, previousMeta.updatedAt, priceBatchObservedAt),
          ...psa9PriceHold.resolve({ price: num(c.snkPsa9Price), psa10: num(c.snkPsa10Price) ?? num(previous.snkPsa10Price),
            previous, identityKey: identity.key, observedAt: priceBatchObservedAt, seed: psa9Seed[stableId] }),
          ...(guard ? { rawPriceGuard: guard } : {}),
          ...(holdingRawPrice ? { priceObservedAt: guard.baseline.observedAt } : {}),
          snkPsa10Min: num(c.snkPsa10Min) ?? num(previous.snkPsa10Min),
          snkPsa10Count: num(c.snkPsa10Count) ?? num(previous.snkPsa10Count),
          snkPsa9Count: num(c.snkPsa9Count) ?? num(previous.snkPsa9Count),
          snkPsa10Trades: Array.isArray(c.snkPsa10Trades) ? c.snkPsa10Trades : Array.isArray(previous.snkPsa10Trades) ? previous.snkPsa10Trades : null,
          snkPsa9Trades: Array.isArray(c.snkPsa9Trades) ? c.snkPsa9Trades : Array.isArray(previous.snkPsa9Trades) ? previous.snkPsa9Trades : null,
          officialPsa10Count: keepOfficial ? officialCount : null,
          officialPsaTotal: keepOfficial ? officialTotal : null,
          officialPsaRate: keepOfficial ? officialRate : null,
          tv7: num(c.tv7) ?? num(previous.tv7),
          tv30: num(c.tv30) ?? num(previous.tv30),
          p10tv7: num(c.p10tv7) ?? num(previous.p10tv7),
          p10tv30: num(c.p10tv30) ?? num(previous.p10tv30),
          chg7: num(c.chg7) ?? num(previous.chg7),
          chg30: num(c.chg30) ?? num(previous.chg30),
          tvel: num(c.tvel) ?? num(previous.tvel),
          days: num(c.days) ?? num(previous.days),
          kaitori: num(c.kaitori) ?? num(previous.kaitori),
          tLast: num(c.tLast) ?? num(previous.tLast),
          tLastAt: c.tLastAt || previous.tLastAt || "",
          rawBacked: holdingRawPrice ? previous.rawBacked ?? null
            : c.rawBacked === true || c.rawBacked === 1 ? true : c.rawBacked === false || c.rawBacked === 0 ? false : previous.rawBacked ?? null,
          stateATv7: num(c.stateATv7) ?? num(previous.stateATv7),
          stateATv30: num(c.stateATv30) ?? num(previous.stateATv30),
          snkListings: num(c.snkListings) ?? num(previous.snkListings),
          cardrushUrl: previous.cardrushUrl || cardrushMatch?.detailUrl || null,
          cardrushState: cardrushMatch?.state || null,
          cardrushName: cardrushMatch?.name || null,
          hareruya2Url: previous.hareruya2Url || null,
          yuyuteiUrl: previous.yuyuteiUrl || null,
          torecacampUrl: previous.torecacampUrl || null,
          identity,
          firstSeenAt: arrival?.firstSeenAt || previous.firstSeenAt || (addedCards.includes(c) ? updatedAt : previousMeta.updatedAt || updatedAt),
          isNew: Boolean(arrival && isRecentDate(arrival.firstSeenAt)) || addedCards.includes(c) || Boolean(previous.isNew && isRecentDate(previous.firstSeenAt)),
          sourceIdChanged: Boolean(previous.id && previous.id !== c.id),
        };
    }
  );
  const pokemon = pokemonRows.sort((a, b) => (b.tv30 || 0) - (a.tv30 || 0) || (b.price || 0) - (a.price || 0));
  const sitePokemon = pokemon.map((card) => ({
    id: card.id,
    sourceId: card.sourceId || card.id,
    name: card.name,
    model: card.model,
    rarity: card.rarity || null,
    variant: card.variant || null,
    img: card.img,
    snkUrl: card.snkrUrl,
    price: card.price,
    snkPsa10Price: card.snkPsa10Price,
    snkPsa9Price: card.snkPsa9Price,
    psa9ObservedAt: card.psa9ObservedAt || null,
    ...(card.psa9Held ? { psa9Held: card.psa9Held } : {}),
    ...(Object.hasOwn(card, 'priceObservedAt') ? { priceObservedAt: card.priceObservedAt } : {}),
    ...(card.rawPriceGuard ? { rawPriceGuard: card.rawPriceGuard } : {}),
    ...(Object.hasOwn(card, 'psa10ObservedAt') ? { psa10ObservedAt: card.psa10ObservedAt } : {}),
    snkPsa10Min: card.snkPsa10Min,
    snkPsa10Count: card.snkPsa10Count,
    ...(Array.isArray(card.snkPsa10Trades) && card.snkPsa10Trades.length ? { snkPsa10Trades: card.snkPsa10Trades } : {}),
    ...(Array.isArray(card.snkPsa9Trades) && card.snkPsa9Trades.length ? { snkPsa9Trades: card.snkPsa9Trades } : {}),
    tv7: card.tv7,
    tv30: card.tv30,
    rawBacked: card.rawBacked,
    ...(card.stateATv7 != null ? { stateATv7: card.stateATv7 } : {}),
    ...(card.stateATv30 != null ? { stateATv30: card.stateATv30 } : {}),
    p10tv7: card.p10tv7,
    p10tv30: card.p10tv30,
    chg7: card.chg7,
    chg30: card.chg30,
    tvel: card.tvel,
    days: card.days,
    tLastAt: card.tLastAt,
    snkListings: card.snkListings,
    cardrushUrl: card.cardrushUrl || null,
    hareruya2Url: card.hareruya2Url || null,
    yuyuteiUrl: card.yuyuteiUrl || null,
    torecacampUrl: card.torecacampUrl || null,
    identityKey: card.identity.key,
    setCode: card.identity.setCode || null,
    cardNumber: card.identity.cardNumber || null,
    language: card.identity.language,
    identityReviewRequired: card.identity.reviewRequired,
    firstSeenAt: card.firstSeenAt,
    isNew: card.isNew,
  }));
  require('./domestic_catalog_supplements').apply(sitePokemon, safeReadJson(path.join(__dirname,'domestic-catalog-supplements.json'),{cards:[]}).cards, previousCards);
  sitePokemon.push(...require('./retain_catalog_history').retained(previousCards,sitePokemon,priceBatchObservedAt));
  const stableComparable = (card) => JSON.stringify(card || null);
  const changedIds = sitePokemon
    .filter((card) => stableComparable(card) !== stableComparable(previousById.get(card.id)))
    .map((card) => card.id);
  changedIds.push(...removedIds);
  // This receipt is written only after parsing the actual price payload, not the HTML/304 gate.
  const observedSourceRows=new Map(pokemonSource.map(card=>[String(card.id),card]));
  const listingCapture=require('./mintore_listing_observations').capture(resolveSiteRoot(),sitePokemon,observedSourceRows,
    {observedAt:priceBatchObservedAt,sourceUrl,chunkUrl,payloadHash});
  console.log('MINTORE_LISTINGS_RESULT '+JSON.stringify(listingCapture));
  const tradeReceipt=require('./domestic_trade_evidence').capture(sitePokemon,observedSourceRows,
    {observedAt:priceBatchObservedAt,sourceUrl,payloadHash,completeCardList:true});
  require('./acquisition_retry').atomicWrite(path.join(base,'domestic-trade-source-audit.json'),tradeReceipt,0);
  const observationReceipt = {
    version: 1, observedAt: priceBatchObservedAt, sourceUrl, chunkUrl, payloadHash,
    rawCards:Object.fromEntries(sitePokemon.filter(card=>!card.identityReviewRequired&&card.language==='ja'&&Number.isFinite(card.price)&&card.price>0
      &&card.rawPriceGuard?.status!=='pending'
      &&num(observedSourceRows.get(String(card.sourceId||card.id))?.price)===card.price)
      .map(card=>[card.id,[require('./psa10_observation_evidence').identity(card),card.price]])),
    cards: Object.fromEntries(sitePokemon.filter(card=>observedSourceRows.has(String(card.sourceId||card.id)) && !card.identityReviewRequired && card.language === 'ja'
      && !Object.hasOwn(card,'psa10ObservedAt') && Number.isFinite(card.snkPsa10Price) && card.snkPsa10Price > 0)
      .map(card=>{const original=observedSourceRows.get(String(card.sourceId || card.id));return [card.id,[require('./psa10_observation_evidence').identity(card),card.snkPsa10Price,
        num(original?.p10tv7),num(original?.p10tv30)]];})),
  };
  const receiptPath = path.join(base,'psa10-observation-receipt.json');
  if (Object.keys(observationReceipt.cards).length) {
    fs.writeFileSync(receiptPath+'.tmp',JSON.stringify(observationReceipt));
    fs.renameSync(receiptPath+'.tmp',receiptPath);
  }
  require('./record_market_source_freshness').recordFreshness(resolveSiteRoot(), observationReceipt);
  if (FAST_UPDATE && changedIds.length === 0) {
    require('./update_yuyutei_torecacamp').reconcileCampPriceChecks(resolveSiteRoot(), sitePokemon);
    require('./mintore_listing_observations').build(resolveSiteRoot());
    console.log(`FAST_UPDATE_RESULT ${JSON.stringify({ changed: false, changedCards: 0, processedCards: sitePokemon.length, regeneratedFiles: 0, httpRequests: UPDATE_METRICS.httpRequests, cacheHits: UPDATE_METRICS.cacheHits, durationMs: Date.now() - startedAt, reason: "深掘り確認済み・新ID/価格変更なし", llmCalls: 0 })}`);
    return;
  }

  // Arrivals describe cards that are currently listed. Removed cards retain
  // their lifecycle history and will be marked as relisted if they return.
  const currentCardIds = new Set(sitePokemon.map((card) => String(card.id)));
  for (const id of Object.keys(arrivals.cards || {})) {
    if (!currentCardIds.has(String(id))) delete arrivals.cards[id];
  }

  fs.mkdirSync(base, { recursive: true });

  require('./acquisition_retry').atomicWrite(jsonPath, sitePokemon, 0);
  const campRecheck = require('./update_yuyutei_torecacamp').reconcileCampPriceChecks(resolveSiteRoot(), sitePokemon);
  const rawGuardStatus = rawPriceGuard.health(sitePokemon, priceBatchObservedAt);
  console.log('MINTORE_RAW_GUARD_RESULT ' + JSON.stringify({
    pendingCount: rawGuardStatus.pendingCount, campRecheck,
    acceptedCount: sitePokemon.filter(card => card.rawPriceGuard?.status === 'accepted' && card.rawPriceGuard.observedAt === priceBatchObservedAt).length,
  }));
  fs.writeFileSync(arrivalsPath, JSON.stringify({ ...arrivals, updatedAt, cards: arrivals.cards }, null, 2), "utf8");
  fs.writeFileSync(lifecyclePath, JSON.stringify({ ...lifecycle, updatedAt, cards: lifecycle.cards }, null, 2), "utf8");
  // Keep a compact, reproducible snapshot of the source identities used by the
  // modern high-rarity coverage audit. This is intentionally separate from the
  // rendered card data so the audit never proves completeness against itself.
  const providerPokemon=require('./domestic_catalog_supplements').providerRows(sitePokemon,safeReadJson(path.join(__dirname,'domestic-catalog-supplements.json'),{cards:[]}).cards);
  fs.writeFileSync(
    path.join(__dirname, "toreca-source-inventory.json"),
    JSON.stringify({
      updatedAt,
      sourceUrl,
      total: providerPokemon.length,
      currentResponseTotal: providerPokemon.filter(card=>!card.providerPresence).length,
      retainedHistoricalTotal: providerPokemon.filter(card=>card.providerPresence?.state==='not-in-latest-response').length,
      cards: providerPokemon.map((card) => ({
        id: card.id,
        sourceId: card.sourceId || card.id,
        name: card.name,
        model: card.model || null,
        rarity: card.rarity || null,
        variant: card.variant || null,
        identityKey: card.identityKey,
        setCode: card.setCode,
        cardNumber: card.cardNumber,
        language: card.language,
        identityReviewRequired: card.identityReviewRequired,
        firstSeenAt: card.firstSeenAt,
        isNew: card.isNew,
        ...(card.providerPresence?{providerPresence:card.providerPresence}:{}),
        days: Number.isFinite(Number(card.days)) ? Number(card.days) : null,
      })),
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(__dirname, "toreca_source_diff.json"),
    JSON.stringify({
      updatedAt,
      sourceTotal: sitePokemon.length,
      sourceRawTotal: pokemonSourceRaw.length,
      previousTotal: previousCards.length,
      listingRatePct: pokemonSource.length ? Number((sitePokemon.length / pokemonSource.length * 100).toFixed(3)) : null,
      added: addedCards.map((card) => ({ id: card.id, name: card.name, promo: isPromo(card), identityKey: canonicalIdentity(card).key })),
      removedIds,
      sourceDuplicateIds,
      addedPromoCount: addedCards.filter(isPromo).length,
    }),
    "utf8"
  );
  fs.writeFileSync(
    metaJsonPath,
    JSON.stringify(
      {
        ...previousMeta,
        sourceUrl,
        chunkUrl,
        updatedAt,
        generatedAt: new Date().toISOString(),
        totalCards: sitePokemon.length,
      },
      null,
      2
    ),
    "utf8"
  );
  fs.writeFileSync(path.join(__dirname, "changed-card-ids.json"), JSON.stringify({ updatedAt: new Date().toISOString(), ids: [...new Set(changedIds)] }, null, 2), "utf8");
  require('./mintore_listing_observations').build(resolveSiteRoot());
  if (FAST_UPDATE) {
    const committedCache = { ...gate.cache, [sourceUrl]: gate.pending };
    fs.writeFileSync(HTTP_CACHE_PATH, JSON.stringify(committedCache, null, 2), "utf8");
  }
  console.log(`pokemon cards: ${sitePokemon.length}`);
  console.log(jsonPath);
  console.log(`FAST_UPDATE_RESULT ${JSON.stringify({ changed: changedIds.length > 0, changedCards: new Set(changedIds).size, processedCards: sitePokemon.length, regeneratedFiles: 6, httpRequests: UPDATE_METRICS.httpRequests, cacheHits: UPDATE_METRICS.cacheHits, durationMs: Date.now() - startedAt, reason: FAST_UPDATE ? gate.reason : "full update", llmCalls: 0 })}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
