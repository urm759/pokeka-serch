const fs = require("fs");
const path = require("path");
const gradingFee = require('../psa-plan-model').auditFee(require('../data/psa-japan-services.json'));
const crypto = require("crypto");
const { publicJson } = require('./publication_privacy');
const { hasProductDetail, parseYuyuteiProduct, replayYuyuteiProduct } = require('./yuyutei_product_detail');

const ROOT = path.join(__dirname, "..");
const YUYUTEI = "https://yuyu-tei.jp";
const TORECA_CAMP = "https://torecacamp-pokemon.com";
const USER_AGENT = "PokecaBuyingGuide/1.0 (+read-only; low-rate)";
const FETCH_METRICS_PATH = path.join(__dirname, "source-fetch-metrics.json");

function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function write(file, value, serialize = JSON.stringify) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, serialize(value), "utf8");
  fs.renameSync(temporary, file);
}
function jstDate(value = new Date()) { return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value)); }
function updateProgressHealth(progress, currentValue) {
  const previousValue = Number(progress.progressHealth?.value);
  const stagnantRuns = Number.isFinite(previousValue) && currentValue <= previousValue
    ? Number(progress.progressHealth?.stagnantRuns || 0) + 1
    : 0;
  progress.progressHealth = {
    value: currentValue,
    previousValue: Number.isFinite(previousValue) ? previousValue : null,
    stagnantRuns,
    status: stagnantRuns >= 3 ? "stalled" : "progressing",
    checkedAt: new Date().toISOString(),
  };
  return progress.progressHealth;
}
function guardCatalogDrop(previousCatalog, nextCatalog) {
  const previousCount = previousCatalog.length;
  const proposedCount = nextCatalog.length;
  const abruptDrop = previousCount >= 20 && proposedCount < Math.floor(previousCount * 0.7);
  return { abruptDrop, previousCount, proposedCount, catalog: abruptDrop ? previousCatalog : nextCatalog };
}
function normalize(value) {
  return String(value || "").toLowerCase()
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[‐−–—]/g, "-")
    .replace(/[「」『』【】\[\]〈〉(){}:：・,，.\s]/g, "")
    .replace(/(?:状態a|状態b|状態c|状態d|キズなし|美品)/g, "")
    .trim();
}
function cardSignature(card) {
  const name = String(card?.name || "");
  const standard = name.match(/\[\s*([A-Za-z0-9-]+)\s+(\d{1,4}(?:\s*[-/]\s*\d{1,4})?)\s*\]/);
  const promo = name.match(/\[\s*(\d{1,4})\s+([A-Za-z0-9-]+-P)\s*\]/i);
  const setCode = normalizeSetCode(promo?.[2] || standard?.[1] || "");
  const cardNo = String(promo?.[1] || standard?.[2] || "").replace(/\s/g, "");
  const base = normalize(name.split("[")[0]
    .replace(/\b(?:MUR|BWR|MA|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR|PR|P|H|C|U|R)\b(?:\s*[:：]\s*SA)?/gi, " ")
    .replace(/[:：]\s*(?:SA|プロモ|ミラー|英語版|旧裏|仕様)/gi, " ")
    .replace(/(?:SAR)?仕様|スペシャルアート/gi, " "));
  return { setCode, cardNo, base };
}
function normalizeSetCode(value) {
  return String(value || "").toLowerCase().replace(/([a-z]+)0+(\d)/i, "$1$2");
}
function numberMatches(left, right) {
  const parts = (value) => String(value || "").split(/[/-]/).map((item) => /^\d+$/.test(item) ? String(Number(item)) : item.toLowerCase()).filter(Boolean);
  const a = parts(left); const b = parts(right);
  return a.length > 0 && b.length > 0 && a.length === b.length && a.every((value, index) => value === b[index]);
}
function titleMatches(card, title, cardNo, setCode = "") {
  const signature = cardSignature(card);
  const promoNumber = String(cardNo || "").match(/^\s*(\d{1,4})\s*\/\s*([A-Za-z]+-P)\s*$/i);
  const comparableNumber = promoNumber?.[1] || cardNo;
  const comparableSetCode = promoNumber?.[2] || setCode;
  if (!signature.cardNo || !numberMatches(signature.cardNo, comparableNumber)) return false;
  if (comparableSetCode && signature.setCode && signature.setCode !== normalizeSetCode(comparableSetCode)) return false;
  const productName = normalize(String(title || "").replace(/\d{1,4}\s*\/\s*\d{1,4}/g, ""));
  return Boolean(signature.base) && (productName.includes(signature.base) || signature.base.includes(productName));
}
function due(attempt, signature) {
  if (!attempt || attempt.signature !== signature) return true;
  const then = Date.parse(attempt.checkedAt || "");
  return !Number.isFinite(then) || Date.now() - then >= 30 * 86400000;
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
let lastRequestAt = 0;
async function fetchText(url, options = {}) {
  const retryLimit = Math.max(0, Number(options.retries ?? process.env.SHOP_FETCH_RETRIES ?? 2));
  const timeoutMs = Math.max(2000, Number(options.timeoutMs ?? process.env.SHOP_FETCH_TIMEOUT_MS ?? 10000));
  const intervalMs = Math.max(0, Number(options.intervalMs ?? 1100), Number(process.env.SHOP_ACCESS_INTERVAL_MS ?? 1100));
  let lastMetric = null;
  let firstRequestAt = null;
  for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
    const waitMs = Math.max(0, intervalMs - (Date.now() - lastRequestAt));
    if (waitMs) await sleep(waitMs);
    const startedAt = Date.now();
    firstRequestAt ??= new Date(startedAt).toISOString();
    lastRequestAt = startedAt;
    try {
      const response = await fetch(url, {
        headers: { "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      lastMetric = {
        url, requestStartedAt:firstRequestAt, httpStatus: response.status, fetchMs: Date.now() - startedAt,
        bytes: text.length, retryCount: attempt, timedOut: false,
      };
      if (response.ok) return { text, metric: lastMetric };
      if ((response.status === 429 || response.status >= 500) && attempt < retryLimit) {
        await sleep(1000 * (2 ** attempt));
        continue;
      }
      const error = new Error(`HTTP ${response.status}`);
      error.metric = lastMetric;
      throw error;
    } catch (error) {
      if (error.metric) throw error;
      lastMetric = {
        url, requestStartedAt:firstRequestAt, httpStatus: null, fetchMs: Date.now() - startedAt,
        bytes: 0, retryCount: attempt, timedOut: error.name === "TimeoutError",
        error: error.message,
      };
      // Network errors and local timeouts are not retried automatically. This
      // avoids repeatedly hammering a source that is unavailable.
      error.metric = lastMetric;
      throw error;
    }
  }
  const error = new Error("retry exhausted");
  error.metric = lastMetric;
  throw error;
}
async function fetchJson(url, options) {
  const result = await fetchText(url, options);
  return { value: JSON.parse(result.text), metric: result.metric };
}
function cacheKey(url) { return crypto.createHash("sha1").update(url).digest("hex"); }
function recordFetchMetric(sourceId, metric) {
  const state = read(FETCH_METRICS_PATH, { version: 1, updatedAt: null, sources: {} });
  state.sources ||= {};
  const source = state.sources[sourceId] || { pages: [], lastSuccessfulPage: null, lastFailure: null };
  source.pages = [...(source.pages || []), metric].slice(-200);
  if (metric.status === "success") source.lastSuccessfulPage = metric.pageKey ?? metric.page ?? null;
  if (metric.status === "failed") {
    source.lastFailure = metric;
    source.failures = [...(source.failures || []), metric].slice(-50);
  }
  source.updatedAt = new Date().toISOString();
  state.sources[sourceId] = source;
  state.updatedAt = source.updatedAt;
  write(FETCH_METRICS_PATH, state);
}
async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length); let cursor = 0;
  async function worker() { while (cursor < items.length) { const index = cursor; cursor += 1; results[index] = await mapper(items[index]); } }
  await Promise.all(Array.from({ length: Math.max(1, limit) }, worker));
  return results;
}
function parseYuyuteiResults(html) {
  // Product pages include previous/next links before their own price fields.
  // They are not search tiles: never attribute the current offer to those URLs.
  // Direct offers use parseYuyuteiProduct; they never enter the tile parser.
  if (hasProductDetail(html)) return [];
  if (String(html || "").startsWith("Title:")) {
    const source = String(html); const rows = []; const seen = new Set();
    for (const match of source.matchAll(/\]\((https:\/\/yuyu-tei\.jp\/sell\/poc\/card\/([^/]+)\/[^)]+)\)/g)) {
      if (seen.has(match[1])) continue;
      seen.add(match[1]);
      const block = source.slice(match.index, match.index + 900);
      const cardNo = (block.match(/\)(\d{1,4}\s*\/\s*\d{1,4})/) || [])[1];
      const title = (block.match(/####\s*\[([^\]]+)\]\(/) || [])[1];
      const price = Number(((block.match(/\*\*([0-9,]+)\s*円\*\*/) || [])[1] || "").replace(/,/g, ""));
      const stockText=(block.match(/在庫\s*:\s*([0-9,]+)\s*点/) || [])[1];
      const stock = stockText==null?null:Number(stockText.replace(/,/g, ""));
      if (cardNo && title && Number.isFinite(price) && Number.isFinite(stock)) rows.push({ detailUrl: match[1], setCode: match[2], cardNo, title, price, stock });
    }
    return rows;
  }
  const cards = []; const source = String(html || ""); const seen = new Set();
  const pattern = /href="(https:\/\/yuyu-tei\.jp\/sell\/poc\/card\/[^"?#]+)"/g;
  for (const found of source.matchAll(pattern)) {
    const url = found[1];
    if (!url || seen.has(url)) continue;
    seen.add(url);
    // The first link in each card tile is followed by its condition-A fields.
    const block = source.slice(found.index, found.index + 2600);
    const imageAlt = (block.match(/<img[^>]*\salt="\s*([^"<]+?)\s*"/i) || [])[1] || "";
    const cardNo = (block.match(/<span[^>]*>\s*([^<]+\/[^<]+)\s*<\/span>/) || imageAlt.match(/\d{1,4}\s*\/\s*\d{1,4}/) || [])[1];
    const title = (block.match(/<h[1-5][^>]*>\s*([^<]+?)\s*<\/h[1-5]>/i) || [])[1] || imageAlt.replace(/^\s*\d{1,4}\s*\/\s*\d{1,4}\s+(?:MUR|BWR|MA|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR|PR|P|H|C|U|R)\s+/i, "");
    const priceText = (block.match(/(?:<strong[^>]*>|販売価格[^0-9]{0,30})\s*([0-9,]+)\s*円/i) || block.match(/([0-9,]+)\s*円/) || [])[1];
    const stockText = (block.match(/在庫\s*:\s*([0-9,]+)\s*点/) || [])[1];
    const parts = String(url || "").match(/\/card\/([^/]+)\//);
    const price = Number(String(priceText || "").replace(/,/g, ""));
    const stock = stockText==null ? null : Number(String(stockText).replace(/,/g, ""));
    if (title && cardNo && Number.isFinite(price)) cards.push({ title, cardNo, setCode: parts?.[1] || "", detailUrl: url, price, stock: Number.isFinite(stock) ? stock : null });
  }
  return cards;
}
function findYuyuteiCard(card, html) {
  const signature = cardSignature(card); const source = String(html || ""); let offset = 0;
  while (offset >= 0) {
    offset = source.indexOf(signature.cardNo, offset);
    if (offset < 0) break;
    const block = source.slice(Math.max(0, offset - 500), offset + 1800);
    const url = (block.match(/https:\/\/yuyu-tei\.jp\/sell\/poc\/card\/([^/]+)\/[^)\s]+/) || []);
    const price = Number(((block.match(/\*\*([0-9,]+)\s*円\*\*/) || [])[1] || "").replace(/,/g, ""));
    const stock = Number(((block.match(/在庫\s*:\s*([0-9,]+)\s*点/) || [])[1] || "").replace(/,/g, ""));
    if (url[0] && normalizeSetCode(url[1]) === signature.setCode && Number.isFinite(price) && Number.isFinite(stock) && normalize(block).includes(signature.base)) {
      return { detailUrl: url[0], setCode: url[1], cardNo: signature.cardNo, title: card.name.split("[")[0].trim(), price, stock };
    }
    offset += signature.cardNo.length;
  }
  return null;
}
function historySummary(cards, catalog, history, field) {
  const latest = history.dates.length - 1;
  const catalogById = new Map(catalog.map((entry) => [entry.cardId, entry]));
  const output = {};
  for (const card of cards) {
    const entry = catalogById.get(card.id); const values = history.stocks[card.id] || [];
    if (!entry && !values.length) continue;
    const current = Number.isFinite(values[latest]) ? values[latest] : entry?.stock ?? null;
    output[card.id] = { [field]: Number(entry?.price) || null, stock: current, samples: values.filter(Number.isFinite).length,
      observedAt: entry?.observedAt || null, identityVerified: entry?.cardId === card.id };
  }
  return output;
}
function appendDate(history, date) {
  if (history.dates.at(-1) !== date) {
    history.dates.push(date);
    for (const values of Object.values(history.stocks)) values.push(null);
  }
  return history.dates.length - 1;
}
function setStock(history, cardId, index, value) {
  if (!history.stocks[cardId]) history.stocks[cardId] = Array(index + 1).fill(null);
  while (history.stocks[cardId].length <= index) history.stocks[cardId].push(null);
  history.stocks[cardId][index] = value;
}

function yuyuteiPriority(card, buybackCards = {}, priorityContext = null) {
  const price = Number(card.price || 0);
  const psa10 = Number(card.snkPsa10Price || 0);
  const expectedGross = psa10 > 0 && price > 0 && gradingFee != null ? psa10 * 0.92 - price - gradingFee : -Infinity;
  const currentCandidate = expectedGross >= 0 && Number(card.tv30 || 0) >= 30;
  const hasPsa10Market = psa10 > 0;
  const hasBuyback = Object.values(buybackCards[card.id]?.shops || {})
    .some((shop) => Number(shop.price || 0) > 0 && !shop.quarantined);
  const oneItemAway = priorityContext?.oneItemAway?.has(card.id);
  const priceReview = priorityContext?.priceReview?.has(card.id);
  const rank = currentCandidate ? 0 : oneItemAway ? 1 : priceReview ? 2 : hasPsa10Market ? 3 : hasBuyback ? 4 : price >= 30000 ? 5 : 6;
  const labels = ["現在の候補カード", "必須不足1項目", "価格確認対象", "PSA10相場あり", "買取掲載あり", "高価格帯", "残り全件"];
  return {
    rank,
    label: labels[rank],
    expectedGross: Number.isFinite(expectedGross) ? Math.round(expectedGross) : null,
    secondaryScore: Number(card.tv30 || 0) * 1000000 + price,
  };
}

async function updateYuyutei(cards, paths) {
  let catalog = read(paths.catalog, []);
  const previousCatalog = [...catalog];
  const history = read(paths.history, { dates: [], stocks: {} });
  const progress = read(paths.progress, { attemptedCards: {} });
  const pageCache = read(paths.cache, { version: 1, entries: {} });
  if (!progress.attemptedCards || typeof progress.attemptedCards !== "object") progress.attemptedCards = {};
  progress.retryQueue = Array.isArray(progress.retryQueue) ? progress.retryQueue : [];
  if (!pageCache.entries || typeof pageCache.entries !== "object") pageCache.entries = {};
  const byId = new Map(catalog.map((entry) => [entry.cardId, entry]));
  const buybackCards = read(path.join(ROOT, "data", "shop-buyback-summary.json"), { cards: {} }).cards || {};
  const completion = read(path.join(ROOT, "data", "card-catalog-completion.json"), { cards: {} }).cards || {};
  const priceAudit = read(path.join(ROOT, "data", "state-a-price-audit.json"), { cards: [] });
  const priorityContext = {
    oneItemAway: new Set(Object.entries(completion).filter(([, entry]) => entry.a === 1).map(([id]) => id)),
    priceReview: new Set((priceAudit.cards || []).map((entry) => entry.id)),
  };
  const entryPriorities = require('./candidate_entry').priorityIds(read(path.join(__dirname,'search-profile-targets.json'),{}));
  const onlyIds = new Set(String(process.env.YUYUTEI_ONLY_ID || "").split(",").map((value) => value.trim()).filter(Boolean));
  const batchLimit = Math.max(1, Number(process.env.YUYUTEI_SEARCH_BATCH || 100));
  const maxFailures = Math.max(1, Number(process.env.SHOP_MAX_FAILURES || 3));
  const eligibleTargets = cards.filter((card) => {
    const signature = cardSignature(card);
    const searchable = Boolean(signature.setCode && signature.cardNo && signature.base);
    return searchable && (onlyIds.size ? onlyIds.has(card.id) : !byId.has(card.id) && due(progress.attemptedCards[card.id], JSON.stringify(signature)));
  })
    .sort((left, right) => {
      const a = yuyuteiPriority(left, buybackCards, priorityContext);
      const b = yuyuteiPriority(right, buybackCards, priorityContext);
      return Number(entryPriorities.has(right.id))-Number(entryPriorities.has(left.id)) || a.rank - b.rank || b.secondaryScore - a.secondaryScore || String(left.id).localeCompare(String(right.id));
    });
  const targets = eligibleTargets.slice(0, batchLimit);
  progress.priorityOrder = ["現在の候補カード", "必須不足1項目", "価格確認対象", "PSA10相場あり", "買取掲載あり", "高価格帯", "残り全件"];
  progress.batchLimit = batchLimit;
  progress.resumePosition = Math.max(0, cards.length - eligibleTargets.length);
  progress.lastBatchTargets = targets.map((card) => ({ cardId: card.id, ...yuyuteiPriority(card, buybackCards, priorityContext) }));
  let linked = 0;
  let matched = 0;
  let updated = 0;
  let failed = 0;
  let fetchedPages = 0;
  let cachedPages = 0;
  let parsedProducts = 0;
  const runFailures = [];
  const linkageMisses = [];
  let consecutiveAccessBlocks = 0;
  let externalBlock = null;
  const recentAccessBlocks = (progress.failures || []).slice(-3);
  if (!progress.lastExternalBlock && recentAccessBlocks.length === 3 && recentAccessBlocks.every((failure) => [401, 403].includes(Number(failure.httpStatus)))) {
    progress.lastExternalBlock = {
      type: "external_access_blocked",
      httpStatus: Number(recentAccessBlocks.at(-1).httpStatus),
      message: "GitHub Actions実行元から連続してアクセス拒否。過去の正常データを保持し、PCローカル更新待ちです。",
      stoppedAfterFailures: recentAccessBlocks.length,
      detectedAt: recentAccessBlocks.at(-1).at,
    };
  }
  for (const card of targets) {
    const signature = cardSignature(card); const signatureKey = JSON.stringify(signature);
    const priority = yuyuteiPriority(card, buybackCards, priorityContext);
    const pageKey = `${signature.setCode || "unknown"}/${signature.cardNo || card.id}`;
    const query = `${signature.base} ${signature.cardNo}`;
    const searchUrl = `${YUYUTEI}/sell/poc/s/search?${new URLSearchParams({ search_word: query, rare: "", type: "", kizu: "0" })}`;
    const key = cacheKey(searchUrl);
    const metric = {
      source: "yuyutei", pageKey, setCode: signature.setCode, cardId: card.id,
      priorityRank: priority.rank, priorityLabel: priority.label,
      url: searchUrl, startedAt: new Date().toISOString(), status: "running",
      httpStatus: null, retryCount: 0, fetchMs: 0, parseMs: 0, matchMs: 0, saveMs: 0,
      stage: "fetch",
    };
    try {
      const cached = pageCache.entries[key];
      const cacheAge = Date.now() - Date.parse(cached?.fetchedAt || "");
      let candidates;
      if (cached && Number.isFinite(cacheAge) && cacheAge < 7 * 86400000 && process.env.YUYUTEI_FORCE !== "1") {
        candidates = cached.candidates || [];
        cachedPages += 1;
        metric.fromCache = true;
        metric.httpStatus = cached.httpStatus;
      } else {
        const response = await fetchText(searchUrl, { intervalMs: 1100 });
        fetchedPages += 1;
        Object.assign(metric, response.metric);
        metric.stage = "parse";
        const parseStartedAt = Date.now();
        candidates = parseYuyuteiResults(response.text);
        metric.parseMs = Date.now() - parseStartedAt;
        pageCache.entries[key] = {
          url: searchUrl, fetchedAt: new Date().toISOString(), httpStatus: response.metric.httpStatus,
          candidates: candidates.slice(0, 100),
        };
      }
      parsedProducts += candidates.length;
      metric.stage = "match";
      const matchStartedAt = Date.now();
      const matches = candidates.filter((row) => titleMatches(card, row.title, row.cardNo, row.setCode));
      const match = matches.length === 1 ? matches[0] : null;
      metric.matchMs = Date.now() - matchStartedAt;
      metric.candidateCount = candidates.length;
      metric.matchCount = matches.length;
      metric.stage = "save";
      progress.attemptedCards[card.id] = { signature: signatureKey, checkedAt: new Date().toISOString(), found: Boolean(match), priorityRank: priority.rank, priorityLabel: priority.label };
      progress.retryQueue = progress.retryQueue.filter((entry) => entry.cardId !== card.id);
      if (!match) {
        linkageMisses.push({
          cardId: card.id, cardName: card.name, pageKey, url: searchUrl,
          reason: matches.length > 1 ? "ambiguous" : candidates.length ? "identity_mismatch" : "no_candidate",
          candidateCount: candidates.length, matchCount: matches.length, checkedAt: new Date().toISOString(),
        });
      }
      if (match) {
        matched += 1;
        const previousEntry = byId.get(card.id);
        if (!previousEntry || previousEntry.detailUrl !== match.detailUrl) linked += 1;
        else if (previousEntry.price !== match.price || previousEntry.stock !== match.stock) updated += 1;
        byId.set(card.id, { cardId: card.id, ...match, observedAt: new Date().toISOString() });
      }
      progress.lastSuccessfulPage = pageKey;
      catalog = [...byId.values()];
      const saveStartedAt = Date.now();
      write(paths.catalog, catalog);
      write(paths.progress, progress);
      write(paths.cache, pageCache);
      metric.saveMs = Date.now() - saveStartedAt;
      metric.status = "success";
      metric.stage = "complete";
      consecutiveAccessBlocks = 0;
      if (!metric.fromCache) progress.lastExternalBlock = null;
    } catch (error) {
      failed += 1;
      Object.assign(metric, error.metric || {});
      metric.status = "failed";
      metric.stage = metric.stage || "fetch";
      metric.error = error.message;
      metric.exceptionName = error.name || "Error";
      metric.exception = String(error.stack || error.message || error).slice(0, 1200);
      const failure = {
        pageKey, cardId: card.id, cardName: card.name, url: searchUrl,
        httpStatus: metric.httpStatus, stage: metric.stage, retryCount: metric.retryCount,
        timedOut: Boolean(metric.timedOut), exceptionName: metric.exceptionName,
        error: error.message, exception: metric.exception, at: new Date().toISOString(),
        lastSuccessfulPage: progress.lastSuccessfulPage || null,
      };
      progress.lastFailure = failure;
      progress.failures = [...(progress.failures || []), failure].slice(-50);
      progress.retryQueue = [...progress.retryQueue.filter((entry) => entry.cardId !== card.id), failure].slice(-500);
      runFailures.push(failure);
      write(paths.progress, progress);
      console.warn(`yuyutei search failed ${card.id}: ${error.message}`);
      if ([401, 403].includes(Number(metric.httpStatus))) consecutiveAccessBlocks += 1;
      else consecutiveAccessBlocks = 0;
      if (consecutiveAccessBlocks >= 1) {
        externalBlock = {
          type: "external_access_blocked",
          httpStatus: Number(metric.httpStatus),
          message: "アクセス拒否または認証切れのため停止。過去の正常データを保持し、取得元への正規アクセスを確認してください。",
          stoppedAfterFailures: consecutiveAccessBlocks,
          detectedAt: new Date().toISOString(),
        };
        progress.lastExternalBlock = externalBlock;
      }
    }
    metric.endedAt = new Date().toISOString();
    recordFetchMetric("yuyutei", metric);
    if (externalBlock || failed >= maxFailures) break;
  }
  const catalogGuard = guardCatalogDrop(previousCatalog, [...byId.values()]);
  catalog = catalogGuard.catalog;
  const searchableCards = cards.filter((card) => {
    const signature = cardSignature(card);
    return Boolean(signature.setCode && signature.cardNo && signature.base);
  });
  const remainingSearchCount = searchableCards.filter((card) => {
    if (byId.has(card.id)) return false;
    const signatureKey = JSON.stringify(cardSignature(card));
    return due(progress.attemptedCards[card.id], signatureKey);
  }).length;
  const searchedCurrentCount = Math.max(0, searchableCards.length - remainingSearchCount);
  const progressHealth = updateProgressHealth(progress, searchedCurrentCount);
  const completionStatus = failed > 0 || remainingSearchCount > 0 ? "partial" : "success";
  const priorityRemaining = searchableCards.reduce((counts, card) => {
    if (byId.has(card.id) || !due(progress.attemptedCards[card.id], JSON.stringify(cardSignature(card)))) return counts;
    const priority = yuyuteiPriority(card, buybackCards, priorityContext);
    counts[priority.label] = (counts[priority.label] || 0) + 1;
    return counts;
  }, {});
  const index = appendDate(history, jstDate());
  const stocks = catalog.filter((entry) => Number.isFinite(entry.stock) && typeof entry.observedAt==='string' && entry.observedAt.includes('T') && Number.isFinite(Date.parse(entry.observedAt)) && require('./stock_history_statistics').dayOf(entry.observedAt)===jstDate());
  for (const entry of stocks) setStock(history, entry.cardId, index, entry.stock);
  const summary = historySummary(cards, catalog, history, "yuyuteiPrice");
  progress.lastRun = {
    startedTargetCount: targets.length, succeededPages: targets.length - failed,
    searchableTargetCount: searchableCards.length, searchedCurrentCount, remainingSearchCount,
    batchLimit, resumePosition: searchedCurrentCount, priorityOrder: progress.priorityOrder,
    priorityRemaining, batchPriorityCounts: targets.reduce((counts, card) => {
      const label = yuyuteiPriority(card, buybackCards).label;
      counts[label] = (counts[label] || 0) + 1;
      return counts;
    }, {}),
    fetchFailureCount: failed, linkageMissCount: linkageMisses.length,
    matchedCount: matched, newLinkCount: linked, updatedCount: updated,
    noCandidateCount: linkageMisses.filter((entry) => entry.reason === "no_candidate").length,
    identityMismatchCount: linkageMisses.filter((entry) => entry.reason === "identity_mismatch").length,
    ambiguousCount: linkageMisses.filter((entry) => entry.reason === "ambiguous").length,
    retryQueueCount: progress.retryQueue.length,
    abruptDropDetected: catalogGuard.abruptDrop,
    previousCatalogCount: catalogGuard.previousCount,
    proposedCatalogCount: catalogGuard.proposedCount,
    progressHealth,
    lastSuccessfulPage: progress.lastSuccessfulPage || null,
    lastFailure: runFailures.at(-1) || null,
    externalBlock: externalBlock || progress.lastExternalBlock || null,
    linkageMisses: linkageMisses.slice(-20), completionStatus, completedAt: new Date().toISOString(),
  };
  write(paths.catalog, catalog); write(paths.history, history); write(paths.progress, progress); write(paths.cache, pageCache);
  write(paths.summary, {
    updatedAt: new Date().toISOString(), stockType: "point", cards: summary,
    crawl: { ...progress.lastRun, recentFailures: (progress.failures || []).slice(-10) },
  }, publicJson);
  return {
    linked, matched, updated, attempted: targets.length, fetchedPages, cachedPages, parsedProducts, failed,
    linkageMissCount: linkageMisses.length, coverage: catalog.length,
    lastSuccessfulPage: progress.lastSuccessfulPage || null,
    lastFailure: runFailures.at(-1) || null,
    searchableTargetCount: searchableCards.length, searchedCurrentCount,
    remainingSearchCount, completionStatus, externalBlock,
  };
}

function campA(variant) { return /(?:^|【\s*)状態A(?:\s*】|$)/.test(String(variant?.title || variant?.option1 || "")); }
function campVariantPrice(variant) {
  const minorUnits = Number(variant?.price);
  return Number.isFinite(minorUnits) && minorUnits > 0 ? minorUnits / 100 : null;
}
function campPriceQuarantine(card, price) {
  if (card?.rawPriceGuard?.status === 'pending') {
    return { quarantined: false, ratio: null, reason: null, pendingAnchor: true };
  }
  const value = Number(price);
  const anchor = Number(card?.price);
  if (!(value > 0) || !(anchor > 0)) return { quarantined: false, ratio: null, reason: null };
  const ratio = value / anchor;
  // Low prices are useful purchase candidates when identity and condition
  // match. Only quarantine implausibly high prices here; identity mismatches,
  // graded products and multi-item products are rejected by separate checks.
  const quarantined = ratio >= 10;
  return {
    quarantined,
    ratio,
    reason: quarantined ? `みんトレ状態A相場の${ratio.toFixed(1)}倍。桁違い・別商品・複数枚セット・誤紐付け疑い` : null,
  };
}
function applyCampPriceCheck(entry, card, roundRatio = true) {
  const check = campPriceQuarantine(card, entry.price);
  entry.priceQuarantined = check.quarantined;
  entry.quarantineReason = check.reason;
  entry.marketPriceRatio = roundRatio && Number.isFinite(check.ratio) ? Math.round(check.ratio * 1000) / 1000 : check.ratio;
  if (check.pendingAnchor) entry.marketPriceCheckPending = true;
  else delete entry.marketPriceCheckPending;
  return check;
}

function hasIndependentPriceHold(row) {
  return row.priceQuarantined && !String(row.quarantineReason).startsWith('みんトレ状態A相場の');
}

// Recheck an already matched offer without changing its price, stock, or observation time.
function recheckCampCatalog(catalog, summary, cards) {
  const byId = new Map(cards.map(card => [card.id, card]));
  let catalogChanged = false;
  let summaryChanged = false;
  let restored = 0;
  for (const entry of catalog) {
    const card = byId.get(entry.cardId);
    const row = summary.cards?.[entry.cardId];
    if (!card || !row || (!card.rawPriceGuard && !entry.marketPriceCheckPending && !row.marketPriceCheckPending)) continue;
    if (entry.priceUnit !== 'JPY' || row.torecacampPrice !== entry.price || row.detailUrl !== entry.detailUrl
        || !entry.observedAt || row.observedAt !== entry.observedAt || row.identityVerified !== true) continue;
    const identityCheck = require('./quarantine_shop_identity');
    if (card.identityReviewRequired || !identityCheck.identityUsable(entry) || !identityCheck.identityUsable(row)
        || entry.identityHoldReason || row.identityHoldReason || identityCheck.reason(card, entry.title)
        || hasIndependentPriceHold(entry) || hasIndependentPriceHold(row)) continue;
    const fields = ['priceQuarantined', 'quarantineReason', 'marketPriceRatio', 'marketPriceCheckPending'];
    const previous = fields.map(field => entry[field]);
    const wasQuarantined = row.priceQuarantined;
    applyCampPriceCheck(entry, card);
    for (const [index, field] of fields.entries()) {
      if (previous[index] !== entry[field]) catalogChanged = true;
      if (row[field] === entry[field]) continue;
      summaryChanged = true;
      if (entry[field] === undefined) delete row[field];
      else row[field] = entry[field];
    }
    if (wasQuarantined && !row.priceQuarantined) restored++;
  }
  return { catalogChanged, summaryChanged, restored };
}

function reconcileCampPriceChecks(root, cards = read(path.join(root, 'data/pokemon-cards.json'), [])) {
  const catalogPath = path.join(root, 'work/torecacamp_catalog.json');
  const summaryPath = path.join(root, 'data/torecacamp-stock-summary.json');
  if (!cards.some(card => card.rawPriceGuard)
      && !Object.values(read(summaryPath, {}).cards || {}).some(row => row.marketPriceCheckPending)
      && !read(catalogPath, []).some(row => row.marketPriceCheckPending)) {
    return { catalogChanged: false, summaryChanged: false, restored: 0 };
  }
  const { lock, atomicWrite } = require('./acquisition_retry');
  const release = lock(path.join(root, 'work/torecacamp-acquisition.lock'));
  try {
    const catalog = read(catalogPath, []);
    const summary = read(summaryPath, {});
    const result = recheckCampCatalog(catalog, summary, cards);
    if (result.catalogChanged) atomicWrite(catalogPath, catalog, 0);
    if (result.summaryChanged) atomicWrite(summaryPath, summary, 0);
    return result;
  } finally {
    release();
  }
}

function migrateCampCatalogPrices(catalog, cards) {
  const byId = new Map(cards.map((card) => [String(card.id), card]));
  let correctedCount = 0;
  let preCorrectionExtremeCount = 0;
  const examples = [];
  const migrated = catalog.map((row) => {
    let entry = { ...row };
    if (entry.sourceSitemap && entry.priceUnit !== "JPY" && Number(entry.price) > 0) {
      const before = Number(entry.price);
      const card = byId.get(String(entry.cardId));
      const beforeRatio = Number(card?.price) > 0 ? before / Number(card.price) : null;
      if (Number.isFinite(beforeRatio) && beforeRatio >= 10) preCorrectionExtremeCount += 1;
      entry.price = before / 100;
      entry.priceUnit = "JPY";
      entry.priceMigration = "shopify-minor-unit-to-jpy-v1";
      correctedCount += 1;
      if (examples.length < 20) examples.push({ cardId: entry.cardId, title: entry.title, before, after: entry.price, url: entry.detailUrl });
    }
    const card = byId.get(String(entry.cardId));
    if (card?.rawPriceGuard?.status !== 'pending' || !hasIndependentPriceHold(entry)) applyCampPriceCheck(entry, card);
    return entry;
  });
  return {
    catalog: migrated,
    audit: {
      version: 1,
      updatedAt: new Date().toISOString(),
      correctedCount,
      cumulativeCorrectedCount: migrated.filter((entry) => entry.priceMigration === "shopify-minor-unit-to-jpy-v1").length,
      preCorrectionExtremeCount,
      quarantinedCount: migrated.filter((entry) => entry.priceQuarantined).length,
      examples,
    },
  };
}
function campSignature(product) {
  const title = String(product?.title || "");
  const standard = title.match(/(\d{1,4}(?:\s*-\s*\d{1,4})?\s*\/\s*\d{1,4})/);
  const promo = title.match(/(\d{1,4})\s*\/\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*-P)\b/i);
  const titleSet = title.match(/(?:^|\s)([A-Za-z]{1,5}\d{0,3}[A-Za-z]?(?:-[A-Za-z0-9]+)?)\s+\d{1,4}(?:\s*-\s*\d{1,4})?\s*\/\s*\d{1,4}/i);
  const savedTitleSet = title.match(/(?:〉|\s)\[([A-Za-z]{1,5}\d{0,3}[A-Za-z]?(?:-[A-Za-z0-9]+)?)\]\s*$/i);
  const tagCodes = (product?.tags || []).map((tag) => {
    const clean = String(tag || "").replace(/^#/, "").trim();
    const prefix = clean.split("_")[0];
    return /^[A-Za-z0-9+-]+$/i.test(prefix) ? normalizeSetCode(prefix) : "";
  }).filter(Boolean);
  const setCodes = [...new Set([
    ...tagCodes,
    titleSet?.[1] ? normalizeSetCode(titleSet[1]) : "",
    savedTitleSet?.[1] ? normalizeSetCode(savedTitleSet[1]) : "",
    promo?.[2] ? normalizeSetCode(promo[2]) : "",
  ].filter(Boolean))];
  return { title, cardNo: String(standard?.[1] || promo?.[1] || "").replace(/\s/g, ""), setCodes };
}
function campMatchesCard(card, product) {
  if(card?.identityReviewRequired)return false;
  const signature = cardSignature(card); const productSig = campSignature(product);
  if(require('./quarantine_shop_identity').reason(card,productSig.title))return false;
  if (/\b(?:PSA|BGS|CGC)\s*\d+|鑑定品/i.test(productSig.title)) return false;
  const finish=require('./shop_finish_identity');
  if(!productSig.setCodes.includes(signature.setCode)||!numberMatches(signature.cardNo,productSig.cardNo))return false;
  if (titleMatches({...card,name:finish.strip(card.name)}, finish.strip(productSig.title), productSig.cardNo)) return true;
  // An abbreviated title needs an explicit review of this exact print and product.
  // The match is invalidated by a new product ID or title.
  const reviewed=require('./confirmed-camp-products.json').entries.find(entry=>entry.reviewedTitleAlias===true
    &&entry.cardId===card.id&&entry.identityKey===card.identityKey);
  return Boolean(reviewed&&card.language==='ja'&&String(product.id??product.productId)===reviewed.productId
    &&productSig.title===reviewed.title);
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}

function parseProductSitemapIndex(xml) {
  return [...String(xml || "").matchAll(/<loc>([^<]*sitemap_products_[^<]+)<\/loc>/g)]
    .map((match) => decodeXml(match[1]));
}

function parseProductSitemap(xml) {
  const rows = [];
  for (const match of String(xml || "").matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const block = match[1];
    const url = decodeXml((block.match(/<loc>([^<]+)<\/loc>/) || [])[1]);
    if (!/\/products\//.test(url)) continue;
    const title = decodeXml((block.match(/<image:title>([\s\S]*?)<\/image:title>/) || [])[1]);
    const lastModified = decodeXml((block.match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1]);
    const handle = decodeURIComponent((url.match(/\/products\/([^/?#]+)/) || [])[1] || "");
    if (handle) rows.push({ url, handle, title, lastModified });
  }
  return rows;
}

function campPurchaseUrl(entry, previousUrl, reset=false) {
  if(!entry)return reset?null:previousUrl || null;
  if(!require('./quarantine_shop_identity').identityUsable(entry))return reset||previousUrl===entry.detailUrl?null:previousUrl || null;
  return entry.detailUrl || (reset?null:previousUrl) || null;
}
function preferCampEntry(previous, candidate) {
  if (!previous) return candidate;
  if(Boolean(previous.referenceOnly)!==Boolean(candidate.referenceOnly))return candidate.referenceOnly?previous:candidate;
  if(Boolean(previous.cardMismatchSuspected)!==Boolean(candidate.cardMismatchSuspected))return candidate.cardMismatchSuspected?previous:candidate;
  if (previous.detailUrl === candidate.detailUrl) return candidate;
  if (previous.priceQuarantined !== candidate.priceQuarantined) return candidate.priceQuarantined ? previous : candidate;
  if (candidate.available !== previous.available) return candidate.available ? candidate : previous;
  const previousPrice = Number(previous.price);
  const candidatePrice = Number(candidate.price);
  if (candidatePrice > 0 && (!(previousPrice > 0) || candidatePrice < previousPrice)) return candidate;
  return previous;
}

function migrateCampRetries(progress, now = Date.now()) {
  const policy = require("./acquisition_retry.js");
  progress.retryByUrl ||= {};
  for (const [key, row] of Object.entries(progress.retryByUrl)) {
    const url = String(row.url || key).replace(/\.js$/, "");
    if (url !== key) {
      const previous = progress.retryByUrl[url];
      if (!previous || Date.parse(row.lastAttemptAt || "") > Date.parse(previous.lastAttemptAt || "")) progress.retryByUrl[url] = { ...row, url };
      delete progress.retryByUrl[key];
    } else row.url = url;
  }
  for (const [key, row] of Object.entries(progress.failedSitemaps || {})) {
    if (row.stage === "fetch-product" && row.url) {
      const url = row.url.replace(/\.js$/, "");
      progress.retryByUrl[url] ||= { ...policy.failure({}, row, Date.parse(row.at) || now), url, sitemapIndex: Math.max(0, Number(row.sitemapNumber || key) - 1), entryIndex: Math.max(0, Number(row.productEntry || 1) - 1) };
      delete progress.failedSitemaps[key];
    } else if (!row.retry) row.retry = policy.failure({}, row, Date.parse(row.at) || now);
  }
  return progress;
}

async function updateTorecaCamp(cards, paths) {
  const reset = process.env.TORECACAMP_RESET === "1";
  const loadedCatalog = reset ? [] : read(paths.catalog, []);
  const priceMigration = migrateCampCatalogPrices(loadedCatalog, cards);
  let catalog = priceMigration.catalog;
  write(path.join(__dirname, "torecacamp_price_migration_audit.json"), priceMigration.audit);
  const previousCatalog = [...catalog];
  const progress = reset ? {} : read(paths.progress, {});
  const retryPolicy = require("./acquisition_retry.js");
  progress.retryByUrl ||= {};
  if (progress.manualHold && /2回失敗/.test(progress.manualHold.reason || "") && !retryPolicy.classify(progress.lastFailure).manual) delete progress.manualHold;
  if (progress.sourceRetry && !retryPolicy.eligible(progress.sourceRetry)) {
    progress.manualHold = progress.sourceRetry.manual ? progress.sourceRetry : null;
    write(paths.progress, progress);
    return { completionStatus: progress.sourceRetry.status, stopReason: progress.sourceRetry.reason, failed: 0, detailFetched: 0, lastFailure: progress.lastFailure, nextRetryAt: progress.sourceRetry.nextRetryAt, currentCursor: progress.currentSitemapIndex, coverage: previousCatalog.length };
  }
  const sitemapCache = reset ? { version: 1 } : read(paths.sitemapCache, { version: 1 });
  const migratedFromCollectionApi = progress.paginationMode !== "sitemap";
  if (migratedFromCollectionApi) {
    progress.legacyCollectionApi = {
      processedPages: Number(progress.processedPages?.length || 0),
      products: 25000,
      matchedCardsPreserved: catalog.length,
      stoppedAt: progress.lastFailure?.at || null,
    };
    progress.lastFailure = null;
    progress.stoppingReason = null;
  }
  progress.paginationMode = "sitemap";
  if (progress.lastFailure?.reasonCode === "public_collection_api_25000_limit") progress.lastFailure = null;
  progress.failures = (progress.failures || []).filter((failure) => {
    return failure.reasonCode !== "public_collection_api_25000_limit"
      && !/\/collections\/all\/products\.json/.test(String(failure.url || ""));
  });
  progress.processedSitemaps = Array.isArray(progress.processedSitemaps) ? progress.processedSitemaps : [];
  progress.failedSitemaps = progress.failedSitemaps && typeof progress.failedSitemaps === "object" ? progress.failedSitemaps : {};
  migrateCampRetries(progress);
  progress.sitemapProductCounts = progress.sitemapProductCounts && typeof progress.sitemapProductCounts === "object" ? progress.sitemapProductCounts : {};
  progress.seenProductUrls = Array.isArray(progress.seenProductUrls) ? progress.seenProductUrls : [];
  progress.seenProductIds = Array.isArray(progress.seenProductIds) ? progress.seenProductIds : [];
  progress.currentSitemapIndex = Math.max(0, Number(progress.currentSitemapIndex || 0));
  progress.currentEntryIndex = Math.max(0, Number(progress.currentEntryIndex || 0));
  const byId = new Map(catalog.map((entry) => [entry.cardId, entry]));
  const seenProductUrls = new Set(progress.seenProductUrls);
  const seenProductIds = new Set(progress.seenProductIds.map(String));
  const byNumber = new Map();
  for (const card of cards) { const signature = cardSignature(card); if (signature.cardNo) { if (!byNumber.has(signature.cardNo)) byNumber.set(signature.cardNo, []); byNumber.get(signature.cardNo).push(card); } }
  const sitemapLimit = Math.max(1, Number(process.env.TORECACAMP_SITEMAPS_PER_RUN || 1));
  const detailLimit = Math.max(1, Number(process.env.TORECACAMP_PRODUCT_DETAIL_BATCH || 100));
  const proactiveLead=require('./camp_postpass').proactiveLead(process.env.TORECACAMP_PROACTIVE_LEAD_MS);
  const runtimeLimitMs = Math.max(30000, Number(process.env.TORECACAMP_RUNTIME_LIMIT_MS || 480000));
  const stopBy = Date.now() + runtimeLimitMs;
  const startedAt = new Date().toISOString();
  const forcedSitemap = Math.max(0, Number(process.env.TORECACAMP_RETRY_SITEMAP || 0) - 1);
  let sitemapUrls = [];
  let listedProducts = 0; let detailFetched = 0; let parsed = 0; let stateA = 0; let referenceUpdated = 0;
  let linked = 0; let updated = 0; let failed = 0; let cacheHits = 0; let sitemapsSucceeded = 0;
  let duplicateUrls = 0; let duplicateProductIds = 0;
  let stoppingReason = null;
  const excluded = { noStateA: 0, gradedProduct: 0, noCardNumber: 0, noLocalCandidate: 0, identityMismatch: 0, ambiguous: 0 };
  let maintenanceMode = false;
  const postpass = require('./camp_postpass');
  const knownByUrl = new Map(catalog.map(entry=>[entry.detailUrl,entry]));
  const important = new Set(Object.keys(read(path.join(__dirname,'purchase-price-targets.json'),{}).rows||{}));
  for(const row of read(path.join(__dirname,'search-profile-targets.json'),{}).routes?.domesticShops||[])important.add(row.id);
  const comparisonIds=read(path.join(__dirname,'comparison-price-targets.json'),{}).ids||[];
  for(const id of comparisonIds)important.add(id);
  try {
    const indexResponse = await fetchText(`${TORECA_CAMP}/sitemap.xml`, { intervalMs: 1100 });
    sitemapUrls = parseProductSitemapIndex(indexResponse.text);
    if (!sitemapUrls.length) throw new Error("商品サイトマップが見つかりません");
    progress.totalSitemaps = sitemapUrls.length;
    progress.sitemapUrls = sitemapUrls;
    maintenanceMode = postpass.prepare(progress,sitemapUrls.length);
  } catch (error) {
    failed += 1;
    progress.lastFailure = { pageKey: "sitemap-index", url: `${TORECA_CAMP}/sitemap.xml`, stage: "fetch-index", httpStatus: error.metric?.httpStatus || null, retryCount: error.metric?.retryCount || 0, error: error.message, at: new Date().toISOString() };
    progress.failures = [...(progress.failures || []), progress.lastFailure].slice(-50);
    progress.sourceRetry = { ...retryPolicy.failure(progress.sourceRetry, { error: error.message, httpStatus: error.metric?.httpStatus, scope: "source" }), scope: "source" };
    stoppingReason = progress.sourceRetry.reason;
  }

  // Legacy known URLs lack a sitemap number. Refresh them without inventing provenance or moving the normal cursor.
  progress.knownUrlRetries ||= {};
  const alternateRequests=alternateCampIds(proactiveLead);
  const requestedTargets=read(path.join(__dirname,'search-profile-targets.json'),{});
  const formalIds=read(path.join(__dirname,'priority-search-profiles.json'),{}).focusProfileIds||[];
  const criticalRequests=campCriticalIds(requestedTargets,formalIds);
  const medianCompletions=require('./profile_completion_routes').medianCompletionIds(requestedTargets,'torecacamp',formalIds);
  const deadlines=require('./formal_freshness_queue').forSource(requestedTargets,formalIds,'torecacamp');
  const fixed=require('./fixed_price_cohort').ids(ROOT,'torecacamp');
  const fixedSet=new Set(fixed), plannedFixed=new Set(), attemptedFixed=new Set(), fixedObservations=new Map(), attemptedDetailUrls=new Set();
  const reachedFormalProducts=new Map();
  const markFixed=(set,ids)=>{for(const id of ids)if(fixedSet.has(id))set.add(id);};
  const recordFixed=(entry,requestStartedAt)=>{
    if(fixedSet.has(entry.cardId)&&requestStartedAt)fixedObservations.set(entry.cardId,{id:entry.cardId,at:entry.observedAt,requestStartedAt});
    if(deadlines[entry.cardId]?.formalCandidate && deadlines[entry.cardId].url===entry.detailUrl && requestStartedAt){
      reachedFormalProducts.set(entry.cardId,entry.detailUrl);
      if(bulkState.formalPageMisses?.[entry.cardId]?.url===entry.detailUrl)delete bulkState.formalPageMisses[entry.cardId];
    }
  };
  const refreshOrder = {...require('./user_refresh_targets').read(ROOT), fixedIds: fixed,
    entryPriorities:require('./candidate_entry').priorityIds(requestedTargets)};
  const legacyRequested=[...new Set([...campRequestedIds(requestedTargets,comparisonIds,alternateRequests,refreshOrder.userIds),...Object.keys(deadlines),...fixed,...require('./confirmed_camp_products').ids(ROOT)])];
  for(const id of legacyRequested)important.add(id);
  const bulk = require('./camp_collection_batch');
  const bulkVerified = new Set();
  const bulkRun = {requests:0, products:0, verified:0, newLinks:0, failures:[], pages:[], elapsedMs:0};
  const bulkStart=Date.now();
  progress.collectionBatch ||= {navigation:null,routes:{},lastPages:[]};
  const bulkState=progress.collectionBatch;
  const previousPageMisses=bulkState.formalPageMisses||{};
  let assignedFormalProducts=new Map();
  // Retained full-page bodies establish membership only, never new prices/dates.
  // A bad archived proof cannot stop independent known-product maintenance.
  try{bulk.recoverPages(bulkState,catalog);}catch(error){bulkRun.failures.push({stage:'saved-page-membership',error:error.message});}
  // At most four ordinary collection responses, sharing the existing rate and
  // runtime budget. Individual sitemap discovery keeps its existing 35 slots.
  if(!stoppingReason && process.env.TORECACAMP_COLLECTION_BATCH!=='0') {
    try {
      if(bulkState.navigation?.version!==2 || Date.now()-Date.parse(bulkState.navigation.checkedAt||'')>=86400000) {
        const response=await fetchText(TORECA_CAMP+'/',{intervalMs:1100});
        const routes=bulk.navigation(response.text);
        if(!routes.length)throw Error('公開ナビゲーションのセット一覧を確認できない');
        const checkedAt=new Date().toISOString(),prior=new Map((bulkState.navigation?.routes||[]).map(r=>[r.url,r]));
        bulkState.navigation={version:2,checkedAt,routes:routes.map(r=>({...r,firstSeenAt:prior.get(r.url)?.firstSeenAt||checkedAt}))};bulkRun.requests++;
      }
      const plans=bulk.plan({routes:bulkState.navigation.routes,cards,catalog,requested:legacyRequested,critical:criticalRequests,fixed,deadlines,pageMisses:previousPageMisses,
        retryByUrl:{...progress.knownUrlRetries,...progress.retryByUrl},state:bulkState.routes,membership:bulkState.pageMembership,now:Date.now(),leadMs:proactiveLead,
        due:postpass.due,signature:cardSignature,eligible:retryPolicy.eligible});
      assignedFormalProducts=bulk.assignedFormalProducts(plans,deadlines,byId);
      if(assignedFormalProducts.size){
        // Keep the fallback even if the cycle stops after the assignment.
        bulkState.formalPageMisses=bulk.carryFormalMisses(previousPageMisses,assignedFormalProducts,reachedFormalProducts,deadlines,new Date().toISOString());
        write(paths.progress,progress);
      }
      for(const plan of plans)markFixed(plannedFixed,plan.expectedIds||[]);
      for(const plan of plans) {
        if(Date.now()>=stopBy-Math.max(20000,runtimeLimitMs/2))break;
        const url=bulk.pageUrl(plan,plan.page),before=bulkState.routes[plan.url]||{};
        try {
          bulkRun.requests++;
          const response=await fetchText(url,{intervalMs:1100,retries:0});
          markFixed(attemptedFixed,plan.expectedIds||[]);
          const at=new Date().toISOString(),proof=bulk.receipt(response.text,url,at,null);
          bulkState.lastPages=[...bulkState.lastPages,proof].slice(-4);
          const products=bulk.parse(response.text);
          if(plan.page===1 && !products.length && plan.targets)throw Error('既知対象のセット一覧が空・原票を保持して確認待ち');
          proof.productCount=products.length;
          bulkRun.products+=products.length;
          const page={url,page:plan.page,lane:plan.lane,previousCheckedAt:before.checkedAt||null,observedAt:at,coverageKnown:plan.coverageKnown,expectedIds:plan.expectedIds,advanceCursor:plan.advanceCursor,maintenanceDeadlineAt:Number.isFinite(plan.maintenanceDeadlineAt)?new Date(plan.maintenanceDeadlineAt).toISOString():null,productCount:products.length,verified:0,fixedVerified:0,criticalVerified:0,newLinks:0,omitted:{identity:0,condition:0,hold:0,binding:0,price:0,otherProduct:0},bytes:response.metric.bytes,fetchMs:response.metric.fetchMs,payloadHash:proof.payloadHash};
          for(const product of products) {
            const detailUrl=TORECA_CAMP+'/products/'+product.handle;
            if(!retryPolicy.eligible(progress.retryByUrl[detailUrl]||progress.knownUrlRetries[detailUrl]))continue;
            const matches=(byNumber.get(campSignature(product).cardNo)||[]).filter(c=>campMatchesCard(c,product));
            if(matches.length!==1){page.omitted.identity++;continue;}
            if(bulkVerified.has(matches[0].id))continue;
            const card=matches[0],previousEntry=byId.get(card.id),v=bulk.stateA(product,campA);
            if(card.language!=='ja'){page.omitted.hold++;continue;}
            if(!v){page.omitted.condition++;continue;}
            if(previousEntry?.priceQuarantined || previousEntry?.cardMismatchSuspected || previousEntry?.identityHoldReason){page.omitted.hold++;continue;}
            // Never relabel an existing URL/product binding on a conflicting ID.
            if(previousEntry?.detailUrl===detailUrl && String(previousEntry.productId)!==String(product.id)){page.omitted.binding++;continue;}
            const entry={cardId:card.id,productId:String(product.id),title:product.title,detailUrl,price:v.price,priceUnit:'JPY',available:v.available,
              observedAt:at,identityVerifiedAt:at,variantId:v.variantId,sourceCollection:plan.url,sourcePayloadHash:proof.payloadHash,
              ...(previousEntry?.detailUrl===detailUrl?{sourceSitemap:previousEntry.sourceSitemap}:{}),lastModified:product.updated_at||null};
            const q=applyCampPriceCheck(entry,card,false);
            if(q.quarantined){page.omitted.price++;continue;}
            if(require('./quarantine_shop_identity').recordReference(ROOT,'torecacamp',entry,card))referenceUpdated++;
            const chosen=preferCampEntry(previousEntry,entry);
            if(chosen!==entry){page.omitted.otherProduct++;continue;}
            byId.set(card.id,entry);knownByUrl.set(detailUrl,entry);seenProductUrls.add(detailUrl);seenProductIds.add(String(product.id));
            recordFixed(entry,response.metric.requestStartedAt);
            if(!previousEntry){linked++;page.newLinks++;bulkRun.newLinks++;}
            else if(entry.price!==previousEntry.price||entry.available!==previousEntry.available)updated++;
            bulkVerified.add(card.id);page.verified++;page.fixedVerified+=Number(fixed.includes(card.id));page.criticalVerified+=Number(criticalRequests.includes(card.id));
          }
          bulkRun.pages.push(page);
          bulk.rememberPage(bulkState.pageMembership,proof,products,[...byId.values()]);
          bulkState.routes[plan.url]={...before,checkedAt:at,firstSeenAt:before.firstSeenAt||plan.firstSeenAt||at,nextPage:plan.advanceCursor?(products.length===250?plan.page+1:1):before.nextPage||1,lastCompletedAt:plan.advanceCursor&&products.length<250?at:before.lastCompletedAt||null,productCount:products.length,verified:page.verified};
          catalog=[...byId.values()];write(paths.catalog,catalog);write(paths.progress,progress);
          recordFetchMetric('torecacamp',{...response.metric,source:'torecacamp',pageKey:url,startedAt:at,endedAt:new Date().toISOString(),status:'success',stage:'public-collection',productCount:products.length,verifiedCards:page.verified});
        }catch(error){
          if(error.metric?.requestStartedAt)markFixed(attemptedFixed,plan.expectedIds||[]);
          const retry=retryPolicy.failure(before.retry,{error:error.message,httpStatus:error.metric?.httpStatus});
          bulkState.routes[plan.url]={...before,retry};failed++;
          const failure={url,at:new Date().toISOString(),error:error.message,httpStatus:error.metric?.httpStatus||null,stage:'public-collection'};
          bulkRun.failures.push(failure);progress.failures=[...(progress.failures||[]),failure].slice(-50);
          recordFetchMetric('torecacamp',{...error.metric,...failure,pageKey:url,status:'failed'});
          if(retry.scope==='source'){progress.sourceRetry=retry;stoppingReason=retry.reason;break;}
          if(retry.kind==='transient')break;
          // A malformed set page must not block independent known-product URLs.
        }
      }
    }catch(error){
      const failure={url:TORECA_CAMP+'/',at:new Date().toISOString(),error:error.message,httpStatus:error.metric?.httpStatus||null,stage:'collection-navigation'};
      bulkRun.failures.push(failure);failed++;progress.failures=[...(progress.failures||[]),failure].slice(-50);
      const retry=retryPolicy.failure({},failure);
      if(retry.scope==='source'){progress.sourceRetry=retry;stoppingReason=retry.reason;}
    }
  }
  bulkRun.verified=bulkVerified.size;bulkRun.elapsedMs=Date.now()-bulkStart;
  bulkState.lastRun=bulkRun;
  const legacyRecords=[];
  const unassigned=catalog.filter(entry=>assignedFormalProducts.get(entry.cardId)!==entry.detailUrl);
  const priorityDetails=stoppingReason?[]:postpass.unreachedTargets(unassigned,legacyRequested,{...progress.knownUrlRetries,...progress.retryByUrl},Date.now(),proactiveLead,criticalRequests,medianCompletions,deadlines,previousPageMisses,refreshOrder).slice(0,Math.floor(detailLimit/2));
  markFixed(plannedFixed,priorityDetails.map(r=>r.cardId));
  for(const previousEntry of priorityDetails) {
    if(Date.now()>=stopBy-Math.max(15000,runtimeLimitMs/2))break;
    const url=previousEntry.detailUrl,record={id:previousEntry.cardId,url,startedAt:new Date().toISOString(),sourceSitemap:previousEntry.sourceSitemap??null,routeReason:'bulk-unreached-priority'};
    try {
      attemptedDetailUrls.add(url);
      const {value:product,metric:detailMetric}=await fetchJson(url+'.js',{intervalMs:1100});detailFetched++;
      markFixed(attemptedFixed,[previousEntry.cardId]);
      if(!product?.id||typeof product.title!=='string'||!Array.isArray(product.variants))throw new Error('商品JSON形式変更・正規確認待ち');
      if(previousEntry.productId!=null&&String(previousEntry.productId)!==String(product.id))throw new Error('商品ID不一致・確定済みURLの再照合待ち');
      const matches=(byNumber.get(campSignature(product).cardNo)||[]).filter(c=>campMatchesCard(c,{id:product.id,title:product.title,tags:Array.isArray(product.tags)?product.tags:[]}));
      if(matches.length!==1||matches[0].id!==previousEntry.cardId)throw new Error('仕様不一致または曖昧一致・正規確認待ち');
      const variants=product.variants.filter(campA);if(variants.length!==1)throw new Error('状態A仕様を一意に確認できない');const variant=variants[0];
      if(typeof variant.available!=='boolean')throw new Error('状態A在庫不明・在庫なしへ代用しない');
      const entry={...previousEntry,title:product.title,productId:String(product.id),price:campVariantPrice(variant),priceUnit:'JPY',available:variant.available===true,
        observedAt:new Date().toISOString(),identityVerifiedAt:new Date().toISOString()};
      if(!(entry.price>0))throw new Error('実価格解析不能');
      applyCampPriceCheck(entry,matches[0],false);
      if(require('./quarantine_shop_identity').recordReference(ROOT,'torecacamp',entry,matches[0]))referenceUpdated++;
      const chosen=preferCampEntry(previousEntry,entry);byId.set(entry.cardId,chosen);
      if(chosen===entry){updated+=Number(entry.price!==previousEntry.price||entry.available!==previousEntry.available);stateA+=Number(!entry.referenceOnly);knownByUrl.set(url,entry);recordFixed(entry,detailMetric.requestStartedAt);}
      delete progress.knownUrlRetries[url];Object.assign(record,{status:'verified',confirmedAt:entry.observedAt,price:entry.price,available:entry.available,adopted:chosen===entry});
    }catch(error){
      if(error.metric?.requestStartedAt)markFixed(attemptedFixed,[previousEntry.cardId]);
      failed++;const r=retryPolicy.failure(progress.knownUrlRetries[url],{error:error.message,httpStatus:error.metric?.httpStatus});
      progress.knownUrlRetries[url]={...r,url};Object.assign(record,{status:r.status,reason:r.reason});
      if(r.scope==='source'){progress.sourceRetry=r;stoppingReason=r.reason;}
    }
    legacyRecords.push(record);catalog=[...byId.values()];write(paths.catalog,catalog);write(paths.progress,progress);
    if(stoppingReason)break;
  }
  for (let runIndex = 0; runIndex < sitemapLimit && sitemapUrls.length && detailFetched < detailLimit && !stoppingReason; runIndex += 1) {
    const due = Object.values(progress.retryByUrl).find(row => retryPolicy.eligible(row));
    const dueSitemap = Object.entries(progress.failedSitemaps).find(([, row]) => row.retry && retryPolicy.eligible(row.retry));
    const normalCursor = { sitemap: progress.currentSitemapIndex, entry: progress.currentEntryIndex };
    const retryOnly = Boolean(due && !process.env.TORECACAMP_RETRY_SITEMAP);
    const retrySitemap = !retryOnly && Boolean(dueSitemap) && !process.env.TORECACAMP_RETRY_SITEMAP;
    let sitemapIndex = retryOnly ? due.sitemapIndex : retrySitemap ? Number(dueSitemap[0]) - 1 : forcedSitemap >= 0 && process.env.TORECACAMP_RETRY_SITEMAP
      ? forcedSitemap
      : progress.currentSitemapIndex;
    while (!maintenanceMode && !retryOnly && !retrySitemap && sitemapIndex < sitemapUrls.length && progress.processedSitemaps.includes(sitemapIndex + 1)) sitemapIndex += 1;
      if (sitemapIndex >= sitemapUrls.length) break;
    const sitemapRetry = progress.failedSitemaps[sitemapIndex + 1]?.retry;
    if (!retryOnly && sitemapRetry && !retryPolicy.eligible(sitemapRetry)) {
      progress.currentSitemapIndex = sitemapIndex + 1; progress.currentEntryIndex = 0;
      write(paths.progress, progress); continue;
    }
    const sitemapUrl = sitemapUrls[sitemapIndex];
    const pageKey = `sitemap-${sitemapIndex + 1}`;
    const metric = { source: "torecacamp", pageKey, sitemapNumber: sitemapIndex + 1, url: sitemapUrl, startedAt: new Date().toISOString(), status: "running", stage: "fetch-sitemap", retryCount: 0 };
    let entries = [];
    try {
      const cacheAge = Date.now() - Date.parse(sitemapCache.fetchedAt || "");
      if (sitemapCache.url === sitemapUrl && Array.isArray(sitemapCache.entries) && Number.isFinite(cacheAge) && cacheAge < 86400000 && process.env.TORECACAMP_FORCE !== "1") {
        entries = sitemapCache.entries;
        cacheHits += 1;
        metric.fromCache = true;
      } else {
        const response = await fetchText(sitemapUrl, { intervalMs: 1100 });
        Object.assign(metric, response.metric);
        metric.stage = "parse-sitemap";
        entries = parseProductSitemap(response.text);
        sitemapCache.url = sitemapUrl;
        sitemapCache.fetchedAt = new Date().toISOString();
        sitemapCache.entries = entries;
        write(paths.sitemapCache, sitemapCache);
      }
      progress.sitemapProductCounts[sitemapIndex + 1] = entries.length;
      listedProducts += entries.length;
      const normalEntryCount=entries.length;
      const normalStart=retryOnly || retrySitemap ? 0 : progress.currentSitemapIndex === sitemapIndex ? progress.currentEntryIndex : 0;
      const prioritized=!retryOnly&&!retrySitemap;
      if(prioritized) {
        const requested=[...new Set([...campRequestedIds(read(path.join(__dirname,'search-profile-targets.json'),{}),comparisonIds,alternateRequests,refreshOrder.userIds),...fixed,...require('./confirmed_camp_products').ids(ROOT)])];
        entries=postpass.prioritize(entries,normalStart,catalog.filter(r=>r.sourceSitemap<=sitemapUrls.length),requested,detailLimit,progress.retryByUrl,Date.now(),proactiveLead,criticalRequests,medianCompletions,{...refreshOrder,priorityBudgetRemaining:Math.max(0,Math.floor(detailLimit/2)-legacyRecords.length)});
      }
      const startingEntry=prioritized?0:normalStart;
      let retryEntryCursor = 0;
      for (let entryIndex = startingEntry; entryIndex < entries.length; entryIndex += 1) {
        if (Date.now() >= stopBy - 5000) {
          stoppingReason = `安全停止時間 ${Math.round(runtimeLimitMs / 1000)}秒に到達`;
          break;
        }
        const sitemapEntry = entries[entryIndex];
        const productSitemapIndex=sitemapEntry.priorityRefresh?sitemapEntry.sourceSitemap-1:sitemapIndex;
        const productEntryIndex=sitemapEntry.normalIndex??entryIndex;
        const advance = () => {
          if (retrySitemap) retryEntryCursor = entryIndex + 1;
          else if (!retryOnly&&!sitemapEntry.priorityRefresh) progress.currentEntryIndex = (sitemapEntry.normalIndex??entryIndex) + 1;
          if (maintenanceMode) postpass.checkpoint(progress,sitemapUrls.length);
        };
        if (retryOnly && (sitemapEntry.url !== due.url || !retryPolicy.eligible(progress.retryByUrl[sitemapEntry.url]))) continue;
        if (attemptedDetailUrls.has(sitemapEntry.url) || !retryPolicy.eligible(progress.knownUrlRetries[sitemapEntry.url])) { advance(); continue; }
        if (!retryOnly && progress.retryByUrl[sitemapEntry.url]) { advance(); continue; }
        if (!retryOnly && !retrySitemap && !sitemapEntry.priorityRefresh) { progress.currentSitemapIndex = sitemapIndex; progress.currentEntryIndex = sitemapEntry.normalIndex??entryIndex; }
        const existingProduct = knownByUrl.get(sitemapEntry.url);
        const refreshExisting = existingProduct && postpass.due(existingProduct,important.has(existingProduct.cardId),Date.now(),proactiveLead);
        if (seenProductUrls.has(sitemapEntry.url) && !refreshExisting) { duplicateUrls += 1; advance(); continue; }
        parsed += 1;
        const stub = { title: sitemapEntry.title, handle: sitemapEntry.handle, tags: [] };
        const sig = campSignature(stub);
        if (!sig.cardNo) { excluded.noCardNumber += 1; seenProductUrls.add(sitemapEntry.url); advance(); continue; }
        const candidates = byNumber.get(sig.cardNo) || [];
        if (!candidates.length) { excluded.noLocalCandidate += 1; seenProductUrls.add(sitemapEntry.url); advance(); continue; }
        const matches = candidates.filter((row) => campMatchesCard(row, stub));
        if (matches.length !== 1) { excluded[matches.length > 1 ? "ambiguous" : "identityMismatch"] += 1; seenProductUrls.add(sitemapEntry.url); advance(); continue; }
        if (detailFetched >= detailLimit) {
          stoppingReason = `商品詳細の1回上限 ${detailLimit}件に到達`;
          break;
        }
        metric.stage = "fetch-product";
        let productResponse;
        try {
          attemptedDetailUrls.add(sitemapEntry.url);
          markFixed(plannedFixed,[matches[0].id]);
          productResponse = await fetchJson(`${sitemapEntry.url}.js`, { intervalMs: 1100 });
          markFixed(attemptedFixed,[matches[0].id]);
        } catch (error) {
          if(error.metric?.requestStartedAt)markFixed(attemptedFixed,[matches[0].id]);
          failed += 1;
          const retry = retryPolicy.failure(progress.retryByUrl[sitemapEntry.url], { error: error.message, httpStatus: error.metric?.httpStatus });
          progress.retryByUrl[sitemapEntry.url] = { ...retry, url: sitemapEntry.url, sitemapIndex:productSitemapIndex, entryIndex:productEntryIndex };
          progress.lastFailure = { ...retry, error: error.message, httpStatus: error.metric?.httpStatus || null, stage: "fetch-product", url: sitemapEntry.url, sitemapNumber: productSitemapIndex + 1, productEntry: productEntryIndex, at: new Date().toISOString() };
          progress.failures = [...(progress.failures || []), progress.lastFailure].slice(-50);
          if (retry.scope === "source") { progress.sourceRetry = retry; stoppingReason = retry.reason; break; }
          advance();
          write(paths.progress, progress);
          continue;
        }
        detailFetched += 1;
        const product = productResponse.value;
        if (!product?.id || typeof product.title !== "string" || !Array.isArray(product.variants)) {
          progress.retryByUrl[sitemapEntry.url] = { ...retryPolicy.failure(progress.retryByUrl[sitemapEntry.url], { error: "商品JSON形式変更・このURLのみ確認待ち" }), url: sitemapEntry.url, sitemapIndex:productSitemapIndex, entryIndex:productEntryIndex };
          failed++; advance(); write(paths.progress, progress); continue;
        }
        if(!campMatchesCard(matches[0],{id:product.id,title:product.title,tags:Array.isArray(product.tags)?product.tags:[]})) {
          excluded.identityMismatch++;
          progress.retryByUrl[sitemapEntry.url]={...retryPolicy.failure({}, {error:'取得商品と対象カードの仕様不一致・正規確認待ち',kind:'ambiguous'}),
            url:sitemapEntry.url,sitemapIndex:productSitemapIndex,entryIndex:productEntryIndex};
          advance();write(paths.progress,progress);continue;
        }
        delete progress.retryByUrl[sitemapEntry.url];
        if (seenProductIds.has(String(product.id)) && !refreshExisting) { duplicateProductIds += 1; seenProductUrls.add(sitemapEntry.url); advance(); continue; }
        const variant = (product.variants || []).find(campA);
        if (!variant) { excluded.noStateA += 1; seenProductUrls.add(sitemapEntry.url); seenProductIds.add(String(product.id)); advance(); continue; }
        if(typeof variant.available!=='boolean'||!(campVariantPrice(variant)>0)){
          progress.retryByUrl[sitemapEntry.url]={...retryPolicy.failure({}, {error:'状態Aの価格・在庫を確認できない'}),url:sitemapEntry.url,sitemapIndex:productSitemapIndex,entryIndex:productEntryIndex};
          failed++;advance();write(paths.progress,progress);continue;
        }
        const card = matches[0];
        const entry = {
          cardId: card.id, productId: String(product.id), title: product.title,
          detailUrl: sitemapEntry.url, price: campVariantPrice(variant), priceUnit: "JPY",
          available: variant.available === true, observedAt: new Date().toISOString(),
          sourceSitemap: sitemapEntry.sourceSitemap || sitemapIndex + 1, lastModified: sitemapEntry.lastModified || null,
        };
        applyCampPriceCheck(entry, card);
        const previousEntry = byId.get(card.id);
        if(require('./quarantine_shop_identity').recordReference(ROOT,'torecacamp',entry,card))referenceUpdated++;else stateA++;
        const chosen = preferCampEntry(previousEntry, entry);
        if (!previousEntry && chosen === entry) linked += 1;
        else if (chosen === entry && (previousEntry.detailUrl !== entry.detailUrl || previousEntry.price !== entry.price || previousEntry.available !== entry.available)) updated += 1;
        byId.set(card.id, chosen);
        if(chosen===entry)recordFixed(entry,productResponse.metric.requestStartedAt);
        if (maintenanceMode) {
          progress.maintenance.refreshed += 1;
          if (!previousEntry) progress.maintenance.newLinks += 1;
        }
        // First-pass priority and normal visits share the same actual response.
        knownByUrl.set(sitemapEntry.url,entry);
        seenProductUrls.add(sitemapEntry.url);
        seenProductIds.add(String(product.id));
        advance();
        if (progress.lastFailure?.sitemapNumber === sitemapIndex + 1 && progress.currentEntryIndex > progress.lastFailure.productEntry) {
          progress.lastFailure = null;
          delete progress.manualHold;
        }
        progress.seenProductUrls = [...seenProductUrls];
        progress.seenProductIds = [...seenProductIds];
        catalog = [...byId.values()];
        write(paths.catalog, catalog);
        write(paths.progress, progress);
      }
      if (!retryOnly && !stoppingReason && (retrySitemap ? retryEntryCursor : progress.currentEntryIndex) >= normalEntryCount) {
        progress.processedSitemaps = [...new Set([...progress.processedSitemaps, sitemapIndex + 1])].sort((a, b) => a - b);
        progress.lastSuccessfulSitemap = sitemapIndex + 1;
        if (!retrySitemap) { progress.currentSitemapIndex = sitemapIndex + 1; progress.currentEntryIndex = 0; }
        delete progress.failedSitemaps[sitemapIndex + 1];
        progress.lastFailure = null;
        sitemapsSucceeded += 1;
      }
      metric.status = "success";
      metric.stage = stoppingReason ? "checkpoint" : "complete";
      metric.productCount = entries.length;
      metric.detailFetched = detailFetched;
    } catch (error) {
      failed += 1;
      Object.assign(metric, error.metric || {});
      metric.status = "failed";
      metric.error = error.message;
      metric.exceptionName = error.name || "Error";
      metric.exception = String(error.stack || error.message || error).slice(0, 1200);
      const failure = { sitemapNumber: sitemapIndex + 1, pageKey, url: metric.url, productEntry: progress.currentEntryIndex, httpStatus: metric.httpStatus || null, stage: metric.stage, retryCount: metric.retryCount || 0, timedOut: Boolean(metric.timedOut), exceptionName: metric.exceptionName, error: error.message, exception: metric.exception, at: new Date().toISOString(), lastSuccessfulSitemap: progress.lastSuccessfulSitemap || null };
      const previousRetry = progress.failedSitemaps[sitemapIndex + 1]?.retry;
      progress.failedSitemaps[sitemapIndex + 1] = failure;
      progress.lastFailure = failure;
      progress.failures = [...(progress.failures || []), failure].slice(-50);
      const retry = retryPolicy.failure(previousRetry, failure);
      progress.failedSitemaps[sitemapIndex + 1].retry = retry;
      if (retry.scope === "source") progress.sourceRetry = retry;
      stoppingReason = `サイトマップ${sitemapIndex + 1}の${metric.stage}で停止。次回は同じ商品から再開`;
    }
    if (retryOnly || retrySitemap) { progress.currentSitemapIndex = normalCursor.sitemap; progress.currentEntryIndex = normalCursor.entry; }
    progress.seenProductUrls = [...seenProductUrls];
    progress.seenProductIds = [...seenProductIds];
    if (maintenanceMode) postpass.checkpoint(progress,sitemapUrls.length);
    write(paths.catalog, [...byId.values()]);
    write(paths.progress, progress);
    metric.endedAt = new Date().toISOString();
    recordFetchMetric("torecacamp", metric);
    if (stoppingReason || process.env.TORECACAMP_RETRY_SITEMAP) break;
  }
  const catalogGuard = guardCatalogDrop(previousCatalog, [...byId.values()]);
  if (maintenanceMode) postpass.checkpoint(progress,sitemapUrls.length);
  const nextCatalog = catalogGuard.catalog;
  const summary = {};
  for (const entry of nextCatalog) summary[entry.cardId] = {
    torecacampPrice: Number(entry.price) || null,
    available: entry.available,
    availabilityLabel: entry.available ? "在庫あり" : "在庫なし",
    detailUrl: entry.detailUrl || null,
    observedAt: entry.observedAt || null,
    identityVerified: Boolean(entry.cardId) && !entry.cardMismatchSuspected,
    cardMismatchSuspected: entry.cardMismatchSuspected === true,
    matchStatus: entry.matchStatus || null,
    identityHoldReason: entry.identityHoldReason || null,
    priceQuarantined: entry.priceQuarantined === true,
    quarantineReason: entry.quarantineReason || null,
    rawCondition: entry.rawCondition || null, referenceOnly: entry.referenceOnly === true,
    conditionAccepted: entry.referenceOnly ? false : entry.conditionAccepted,
    marketPriceRatio: Number.isFinite(entry.marketPriceRatio) ? entry.marketPriceRatio : null,
    ...(entry.marketPriceCheckPending ? { marketPriceCheckPending: true } : {}),
  };
  const processedSitemapCount = progress.processedSitemaps.length;
  const knownProducts = Object.values(progress.sitemapProductCounts).reduce((total, count) => total + Number(count || 0), 0);
  const knownSitemaps = Object.keys(progress.sitemapProductCounts).length;
  const estimatedTotalProducts = knownSitemaps > 0 ? Math.round(knownProducts / knownSitemaps * Number(progress.totalSitemaps || knownSitemaps)) : 0;
  const estimatedRemainingProducts = estimatedTotalProducts > 0 ? Math.max(0, estimatedTotalProducts - seenProductUrls.size) : null;
  const firstPassComplete = Boolean(progress.totalSitemaps && processedSitemapCount >= progress.totalSitemaps);
  const crawlComplete = firstPassComplete && !Object.keys(progress.retryByUrl || {}).length && !Object.keys(progress.knownUrlRetries || {}).length && !Object.keys(progress.failedSitemaps || {}).length;
  const progressHealth = updateProgressHealth(progress, seenProductUrls.size + Number(progress.maintenance?.refreshed || 0));
  if (crawlComplete && !maintenanceMode) stoppingReason = null;
  const acquiredIds=new Set(nextCatalog.filter(r=>Date.parse(r.observedAt)>=Date.parse(startedAt)&&r.price>0&&!r.priceQuarantined&&!r.cardMismatchSuspected&&!r.identityHoldReason&&!r.referenceOnly&&typeof r.available==='boolean').map(r=>r.cardId));
  bulkRun.queue={asOf:new Date().toISOString(),routes:bulkState.navigation?.routes?.length||0,
    unfinishedPages:Object.values(bulkState.routes).filter(r=>(r.nextPage||1)>1).length,
    unchecked:(bulkState.navigation?.routes||[]).filter(r=>!bulkState.routes[r.url]?.checkedAt).length,
    waitTimeUnknown:(bulkState.navigation?.routes||[]).filter(r=>!Number.isFinite(Date.parse(bulkState.routes[r.url]?.checkedAt||r.firstSeenAt))).length,
    longestKnownWaitMs:Math.max(0,...(bulkState.navigation?.routes||[]).map(r=>{const at=bulkState.routes[r.url]?.checkedAt||r.firstSeenAt;return at?Date.now()-Date.parse(at):0;}))};
  progress.lastRun = {
    startedAt, durationMs: Date.now() - Date.parse(startedAt),
    paginationMode: "sitemap", currentCursor: progress.currentSitemapIndex + 1,
    currentSitemapIndex: progress.currentSitemapIndex + 1, currentEntryIndex: progress.currentEntryIndex,
    currentSitemapUrl: sitemapUrls[progress.currentSitemapIndex] || null,
    processedSitemapCount, processedSitemaps: progress.processedSitemaps.slice(-44),
    totalSitemaps: progress.totalSitemaps || sitemapUrls.length || 44,
    cumulativeProductCount: seenProductUrls.size, estimatedTotalProducts, estimatedRemainingProducts,
    cumulativeMatchedCount: nextCatalog.length, hasMorePages: maintenanceMode || !crawlComplete, crawlComplete,
    firstPassComplete, retryQueue: [...Object.values(progress.retryByUrl || {}),...Object.values(progress.knownUrlRetries||{})],legacyRecords,collectionBatch:bulkRun,
    fixedEvidence:{planned:[...plannedFixed],attempted:[...attemptedFixed],observations:[...fixedObservations.values()]},
    maintenanceMode, maintenance:progress.maintenance||null, firstPassCompletedAt:progress.firstPassCompletedAt||null,
    maintenancePendingCount: maintenanceMode ? nextCatalog.filter(entry=>postpass.due(entry,important.has(entry.cardId))).length : null,
    priceMigration: priceMigration.audit,
    quarantinedPriceCount: nextCatalog.filter((entry) => entry.priceQuarantined).length,
    sitemapsSucceeded, listedProducts, detailFetched, acquiredCount:acquiredIds.size, parsed, stateA, referenceUpdated, newLinkCount: linked,
    updatedCount: updated, fetchFailureCount: failed, duplicateUrlCount: duplicateUrls,
    duplicateProductIdCount: duplicateProductIds,
    abruptDropDetected: catalogGuard.abruptDrop,
    previousCatalogCount: catalogGuard.previousCount,
    proposedCatalogCount: catalogGuard.proposedCount,
    progressHealth,
    lastSuccessfulPage: progress.lastSuccessfulSitemap ? `サイトマップ ${progress.lastSuccessfulSitemap}` : null,
    lastFailure: progress.lastFailure || null,
    failedSitemaps: Object.values(progress.failedSitemaps),
    stoppingReason,
    completionStatus: maintenanceMode ? "partial" : crawlComplete && failed === 0 ? "success" : "partial",
    completedAt: new Date().toISOString(),
  };
  bulkState.formalPageMisses=bulk.carryFormalMisses(previousPageMisses,assignedFormalProducts,reachedFormalProducts,deadlines,progress.lastRun.completedAt);
  write(paths.catalog, nextCatalog); write(paths.progress, progress); write(paths.sitemapCache, sitemapCache);
  write(paths.summary, {
    updatedAt: new Date().toISOString(), stockType: "availability", cards: summary,
    crawl: { ...progress.lastRun, recentFailures: (progress.failures || []).slice(-10) },
  }, publicJson);
  return {
    sitemapsSucceeded, listedProducts, detailFetched, parsed, stateA, referenceUpdated, linked, updated, failed, cacheHits, excluded,
    collectionBatch:bulkRun,acquiredCount:acquiredIds.size,
    duplicateUrls, duplicateProductIds, progressHealth,
    coverage: nextCatalog.length, lastSuccessfulPage: progress.lastRun.lastSuccessfulPage,
    currentCursor: progress.currentSitemapIndex + 1, processedSitemapCount,
    totalSitemaps: progress.totalSitemaps || sitemapUrls.length || 44,
    estimatedRemainingProducts, cumulativeProductCount: seenProductUrls.size,
    cumulativeMatchedCount: nextCatalog.length, crawlComplete,
    firstPassComplete, retryQueue: [...Object.values(progress.retryByUrl || {}),...Object.values(progress.knownUrlRetries||{})], sourceRetry: progress.sourceRetry || null,
    maintenanceMode, maintenance:progress.maintenance||null,
    completionStatus: maintenanceMode ? "partial" : crawlComplete && failed === 0 ? "success" : "partial",
  };
}

async function main() {
  require('./confirmed_camp_products').build(ROOT,{match:campMatchesCard,addCards:true});
  const cards = read(path.join(ROOT, "data", "pokemon-cards.json"), []);
  const sourceOnly = String(process.env.SHOP_SOURCE_ONLY || "all").toLowerCase();
  const yuyutei = sourceOnly === "all" || sourceOnly === "yuyutei" ? await updateYuyutei(cards, {
    catalog: path.join(__dirname, "yuyutei_catalog.json"), history: path.join(__dirname, "yuyutei_stock_history.json"), progress: path.join(__dirname, "yuyutei_progress.json"), cache: path.join(__dirname, "yuyutei_page_cache.json"), summary: path.join(ROOT, "data", "yuyutei-stock-summary.json"),
  }) : null;
  const torecacamp = sourceOnly === "all" || sourceOnly === "torecacamp" ? await updateTorecaCamp(cards, {
    catalog: path.join(__dirname, "torecacamp_catalog.json"), progress: path.join(__dirname, "torecacamp_progress.json"), cache: path.join(__dirname, "torecacamp_page_cache.json"), sitemapCache: path.join(__dirname, "torecacamp_sitemap_cache.json"), summary: path.join(ROOT, "data", "torecacamp-stock-summary.json"),
  }) : null;
  const latestCards = read(path.join(ROOT, "data", "pokemon-cards.json"), []);
  const yuyuteiById = new Map(read(path.join(__dirname, "yuyutei_catalog.json"), []).map((entry) => [entry.cardId, entry]));
  const campById = new Map(read(path.join(__dirname, "torecacamp_catalog.json"), []).map((entry) => [entry.cardId, entry]));
  const resetCamp = process.env.TORECACAMP_RESET === "1";
  const updatedCards = latestCards.map((card) => ({ ...card, yuyuteiUrl: yuyuteiById.get(card.id)?.detailUrl || card.yuyuteiUrl || null, torecacampUrl: campPurchaseUrl(campById.get(card.id),card.torecacampUrl,resetCamp) }));
  write(path.join(ROOT, "data", "pokemon-cards.json"), updatedCards);
  console.log(JSON.stringify({ sourceOnly, yuyutei, torecacamp }));
}
async function exclusiveMain() {
  const retry = require("./acquisition_retry.js"), releases = [];
  try {
    for (const source of (process.env.SHOP_SOURCE_ONLY === "all" || !process.env.SHOP_SOURCE_ONLY ? ["yuyutei", "torecacamp"] : [process.env.SHOP_SOURCE_ONLY])) releases.push(retry.lock(path.join(__dirname, `${source}-acquisition.lock`)));
    return await main();
  } finally { for (const release of releases.reverse()) release(); }
}
if (require.main === module) exclusiveMain().catch((error) => { console.error(error); process.exitCode = 1; });

function alternateCampIds(leadMs=0){return require('./alternate_purchase_evidence').load(ROOT,Date.now(),leadMs).filter(r=>r.request&&r.source==='torecacamp').map(r=>r.id);}
function campCriticalIds(targets,focusProfileIds){
  const focus=new Set(focusProfileIds);
  return campRequestedIds({...targets,readyRoutes:{domesticShops:[]},freshnessRecovery:[],repairRequests:[],
    profiles:(targets.profiles||[]).filter(p=>focus.has(p.id))});
}
// Owner-condition cards (work/user-profile-refresh-targets.json, written by the daily digest; owner approval
// 2026-12-01) follow the formal qualified cards. Only the order inside the existing Camp budget changes.
function userProfileRefreshIds(root=ROOT) {
  return require('./user_refresh_targets').read(root).userIds;
}
function campRequestedIds(targets,comparisonIds=[],alternate=[],userIds=[]) {
  const fields=new Set(['referenceMedian','shopStateA']);
  const urgent=new Set([...(targets.freshnessRecovery||[]).map(r=>r.id),...(targets.repairRequests||[])
    .filter(r=>r.source==='domesticShops'&&r.automatic===true&&fields.has(r.field)).map(r=>r.id)]);
  const rows=(targets.readyRoutes?.domesticShops||[]).filter(r=>fields.has(r.field)&&require('./profile_completion_routes').requestForSource(r,'torecacamp'))
    .sort((a,b)=>Number(urgent.has(b.id))-Number(urgent.has(a.id))||Number(b.priority||0)-Number(a.priority||0));
  // Qualified cards disappear from the missing-field routes. Keep the exact
  // currently adopted Camp source in maintenance before it expires again.
  const qualified=[];
  for(const profile of (targets.profiles||[]).filter(p=>!p.entryOnly))for(const id of profile.urlsMatched||[]){
    const facts=profile.qualifiedFacts?.[id];
    const used=[facts?.purchase,...(profile.id.includes('median')?facts?.medianEvidence?.rows||[]:[])];
    if(used.some(r=>{try{const u=new URL(r?.url);return u.hostname==='torecacamp-pokemon.com'&&u.pathname.startsWith('/products/');}catch{return false;}}))qualified.push(id);
  }
  return [...new Set([...rows.filter(r=>urgent.has(r.id)).map(r=>r.id),...qualified,...userIds,...rows.map(r=>r.id),...alternate,...comparisonIds])];
}
module.exports = {
  historySummary,
  campA, campMatchesCard, campPriceQuarantine, campSignature, campVariantPrice, cardSignature, migrateCampCatalogPrices, normalizeSetCode,
  recheckCampCatalog, reconcileCampPriceChecks,
  guardCatalogDrop, updateProgressHealth, migrateCampRetries,
  parseProductSitemap, parseProductSitemapIndex, preferCampEntry, campPurchaseUrl,
  yuyuteiPriority,
  campRequestedIds,campCriticalIds,userProfileRefreshIds,
  numberMatches, parseYuyuteiResults, parseYuyuteiProduct, replayYuyuteiProduct, titleMatches,
};
