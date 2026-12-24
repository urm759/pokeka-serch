const fs = require("fs");
const path = require("path");
const { productMatchesCard, stateFromTitle, parseProductPage: parseHareruya } = require("./update_hareruya2_stock.js");
const { parseProductPage: parseCardrush } = require("./update_cardrush_stock.js");
const condition = require("./hareruya2_condition.js");
const { updateRun, appendRunHistory } = require("./source_observability.js");
const { fairBatch, build: buildFocus } = require("./focus_monitor.js");
const priceQueue = require("./priority_price_queue.js");
const ROOT = path.join(__dirname, "..");
const read = (file, fallback = {}) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8")); } catch { return fallback; } };
const write = (file, value) => require('./acquisition_retry').atomicWrite(path.join(ROOT, file), value, 0);
function publishRunEvidence(root, cache) {
  const file = path.join(root, 'data/candidate-shop-refresh.json');
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const result = { ...previous, sources: { ...previous.sources }, checkpoints: { ...previous.checkpoints } };
  for (const [id, run] of Object.entries(cache.sources || {})) {
    const stamp = row => Date.parse(row?.endedAt || row?.startedAt || '') || 0;
    if (stamp(run) < stamp(previous.sources?.[id])) continue;
    result.sources[id] = run;
    if (cache.checkpoints?.[id]) result.checkpoints[id] = cache.checkpoints[id];
  }
  require('./acquisition_retry').atomicWrite(file, result, 0);
  return result;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rarity = (name) => String(name || "").toUpperCase().match(/\b(MUR|BWR|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR)\b/)?.[1] || null;
function budgetStop() {
  const error=new Error('時間予算・未取得カードから次回再開');
  error.code='SAFE_TIME_BUDGET';
  return error;
}
function requestDelay(lastRequestAt, now, intervalMs) {
  return Math.max(0,intervalMs-(now-lastRequestAt));
}

function issueCompatible(card, title) {
  const target = String(card.name || '');
  const primary = target.split('[')[0];
  if (/未開封|BOX|複数枚|枚セット/i.test(primary) || /[)）]\s*未開封(?:パック|BOX|ボックス)?\s*$/i.test(target)) return false;
  if (/電話抽選|抽選\s*\d+\s*名|当選者|当選品/.test(target) && !/電話抽選|抽選\s*\d+\s*名|当選者|当選品/.test(String(title || ''))) return false;
  const targetCount = target.normalize('NFKC').match(/抽選\s*(\d+)\s*名/)?.[1];
  const sourceCount = String(title || '').normalize('NFKC').match(/抽選\s*(\d+)\s*名/)?.[1];
  if (targetCount && targetCount !== sourceCount) return false;
  return true;
}
function exactIdentity(card, product) {
  const name = String(product.title || "").replace(/〔/g, "【").replace(/〕/g, "】");
  if (!issueCompatible(card,name)) return false;
  if(require('./quarantine_shop_identity').reason(card,name))return false;
  if (/PSA|BGS|CGC|TAG|ACE|英語版|韓国版|未開封|セット商品/i.test(name) || stateFromTitle(name) !== "A") return false;
  const promo = name.match(/〈\s*(\d+)\s*\/\s*((?:SM|SV|S|XY|BW)-P)\s*〉\s*\[([^\]]+)\]/i);
  if (promo && /\(PROMO\)/i.test(name)) {
    const { parseSetAndNumber, normalizeToken } = require('./card_identity.js');
    const identity = parseSetAndNumber(card.name, card.model);
    const base = String(card.name).split('[')[0].split(/[:：]/)[0].replace(/\([^)]*\)/g,'').replace(/\b(SR|SAR|HR|UR|RRR|RR|P)\b/gi,'').trim();
    const productBase = name.replace(/^【状態A】\s*/,'').split('(')[0].trim();
    // PROMO is not a printed SR rarity. Exact promo-series/number/name identify the issue, not the marketing qualifier.
    if (identity.setCode === normalizeToken(promo[2]) && normalizeToken(promo[3]) === identity.setCode
      && identity.cardNumber === normalizeToken(promo[1]) && normalizeToken(base) === normalizeToken(productBase)) return true;
  }
  const converted = { ...product, title: name.replace(/\{([^}]*\/[0-9]+)\}/g, "〈$1〉").replace(/【(MUR|BWR|SSR|CSR|CHR|SAR|UR|HR|SR|RRR|RR|AR)】/g, "($1)") };
  return productMatchesCard(card, converted)
    && (!rarity(card.name) || rarity(card.name) === rarity(name))
    && (!/[:：]\s*SA\b/i.test(card.name) || /\bSA\b|スペシャルアート/i.test(name))
    && !/PSA|BGS|CGC|TAG|ACE|英語版|韓国版|未開封|セット商品/i.test(name);
}

function shopifyQuote(product, html, url) {
  // Shopify Ajax /products/*.js uses cents, unlike /products.json collection prices.
  const variants = condition.stateAVariants(product).filter((row) => stateFromTitle(row.title || "") === "A");
  const prices = variants.map((row) => Number(row.price) / 100).filter((value) => Number.isFinite(value) && value > 0);
  if (!prices.length) return null;
  const available = variants.some((row) => row.available === true);
  const page = html ? parseHareruya(html, url) : null;
  const stock = condition.pageShowsStateA(product) ? page?.shownStock ?? page?.stock ?? null : null;
  return { price: Math.min(...prices), stock: available ? stock : 0, available };
}

function provenanceOnly() {
  const result = require('./reconcile_shop_observations.js').run(ROOT);
  console.log(JSON.stringify(result));
  return result;
}

async function main() {
  if (process.argv.includes("--provenance-only")) return provenanceOnly();
  if (process.argv.includes('--finalize-saved')) return finalizeSaved(process.argv[2]);
  const sourceId = process.argv[2] || "hareruya2";
  if (!["cardrush", "hareruya2"].includes(sourceId)) throw new Error("Unsupported source");
  const cards = read("data/pokemon-cards.json", []);
  const baseline = read("work/acquisition-audit-baseline.json");
  const rows = baseline.availability?.rows || read("work/candidate-availability-history.json").runs?.at(-1)?.rows || {};
  const catalog = read(`work/${sourceId}_catalog.json`, []);
  const summary = read(`data/${sourceId}-stock-summary.json`);
  const history = read(`work/${sourceId}_stock_history.json`, { dates: [], stocks: {} });
  const cache = read("work/candidate-shop-refresh.json", { sources: {}, checkpoints: {} });
  cache.sources ||= {}; cache.checkpoints ||= {};
  const checkpoint = cache.checkpoints[sourceId] || { completedIds: [] };
  if (checkpoint.sourceBlocked && process.env.CANDIDATE_SHOP_RETRY_BLOCKED !== "1") {
    console.log(JSON.stringify({ status: "manual-wait", attemptedCount: 0, stopReason: checkpoint.sourceBlocked, nextId: checkpoint.nextId })); return;
  }
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  const completed = new Set(checkpoint.completedIds || []);
  const deadlineMode = process.env.CANDIDATE_SHOP_MODE === "deadline";
  const config = read("data/priority-price-config.json");
  const accessIntervalMs=Math.max(1000,Number(config.intervalMs || 1200),Number(process.env.CANDIDATE_SHOP_INTERVAL_MS || 0));
  const deadlines = read("work/priority-price-checkpoint.json", { sources: {} });
  deadlines.sources ||= {};
  const sourceJobs = deadlines.sources[sourceId] ||= { jobs: {} };
  const httpCache = read("work/priority-price-http-cache.json", {});
  const repaired = sourceId === "hareruya2" ? condition.repairSaved(catalog, summary, httpCache) : [];
  if (repaired.length) console.log(JSON.stringify({ stateAPriceRepaired: repaired.length, httpRequests: 0, sample: repaired.slice(0, 5) }));
  const cleared = sourceId === "hareruya2" ? condition.clearSearchPrices(catalog, summary, read("work/hareruya2_collection_progress.json", {}).searchAttemptedCards) : [];
  if (cleared.length) console.log(JSON.stringify({ hundredfoldPriceCleared: cleared.length, httpRequests: 0, sample: cleared.slice(0, 5) }));
  const planned = priceQueue.load(sourceId);
  const manualWait = checkpoint.manualWait || {};
  // つなぎ直したカードに残る、古いページの待ち記録は片づける。
  for (const card of cards) if (manualWait[card.id] && card[`${sourceId}Url`] && manualWait[card.id].url !== card[`${sourceId}Url`]) delete manualWait[card.id];
  const priorityIds = String(process.env.COMPLETION_PRIORITY_IDS || "").split(",").filter(Boolean);
  const priority = new Map(priorityIds.map((id, index) => [id, index]));
  const focus = buildFocus(ROOT);
  const focused = (card) => focus.cards[card.id]?.pending.includes("shopStateA");
  const candidates = cards.filter((card) => (priority.size ? priority.has(card.id) : rows[card.id]?.status === "価格待ち" || focused(card)) && card[`${sourceId}Url`])
    .sort((a, b) => priority.size ? priority.get(a.id) - priority.get(b.id) : Number(Boolean(rows[a.id]?.offerPrice)) - Number(Boolean(rows[b.id]?.offerPrice)) || (rows[a.id]?.gap ?? 0) - (rows[b.id]?.gap ?? 0));
  const pending = candidates.filter((card) => (priority.size || !completed.has(card.id)) && manualWait[card.id]?.url !== card[`${sourceId}Url`]);
  const size = Math.max(1, Number(process.env.CANDIDATE_SHOP_BATCH || 30));
  const batch = deadlineMode && !priority.size ? planned.queue.map((row) => row.card) : priority.size ? pending.slice(0, size) : fairBatch(pending, size, focused, focus.maxFocusedShare);
  const budget = Number(process.env.CANDIDATE_SHOP_TIME_MS || config.timeBudgetMs || 240000);
  const start = Date.now();
  const run = { startedAt: new Date(start).toISOString(), status: "running", attemptedCount: 0, refreshedCount: 0,
    workflowRunId:process.env.GITHUB_RUN_ID || null,workflowTrigger:process.env.GITHUB_EVENT_NAME || null,
    executionEnvironment:process.env.GITHUB_ACTIONS === 'true'?'GitHub Actions':'PCローカル',
    newAcquiredCount: 0, newLinkedCount: 0, changedCount: 0, failedCount: 0, httpRequests: 0, singleResponseQuotes:0,
    proactiveAttempted:0, proactiveVerified:0, deadlineOrderVersion:"deadline-v5-required-source-earliest-time",
    candidateTargets: deadlineMode ? planned.records.length : candidates.length, previouslyCompleted: completed.size, records: [], stopReason: null,
    mode: deadlineMode ? "deadline-price-refresh" : "completion-backfill", cacheHits: 0, llmCalls: 0, codexCalls: 0 };
  const byUrl = new Map(catalog.map((entry) => [entry.detailUrl, entry]));
  const byId = new Map(catalog.map((entry) => [entry.cardId, entry]));
  const save = () => {
    run.endedAt = new Date().toISOString(); run.durationMs = Date.now() - start;
    const done = new Set(run.records.filter(record=>record.status!=='deferred').map((record) => record.id));
    run.nextId = deadlineMode ? batch.find((card) => !done.has(card.id))?.id || null : candidates.find((card) => !completed.has(card.id) && manualWait[card.id]?.url !== card[`${sourceId}Url`])?.id || null;
    run.remaining = deadlineMode ? batch.filter((card) => !done.has(card.id)).length : candidates.filter((card) => !completed.has(card.id)).length;
    run.manualWaitCount = Object.keys(manualWait).length;
    cache.sources[sourceId] = run;
    cache.checkpoints[sourceId] = { completedIds: [...completed], nextId: run.nextId, baselineAt: baseline.at,
      cycleDate: today, manualWait, sourceBlocked: run.sourceBlocked || checkpoint.sourceBlocked || null };
    write(`work/${sourceId}_catalog.json`, catalog);
    write(`data/${sourceId}-stock-summary.json`, summary);
    write(`work/${sourceId}_stock_history.json`, history);
    write("work/candidate-shop-refresh.json", cache);
    publishRunEvidence(ROOT, cache);
    sourceJobs.nextId = run.nextId; sourceJobs.lastRunAt = run.startedAt;
    write("work/priority-price-checkpoint.json", deadlines);
    write("work/priority-price-http-cache.json", httpCache);
  };
  let lastRequestAt = 0;
  const executionResponses = new Map();
  async function request(url) {
    if (executionResponses.has(url)) {
      run.cacheHits += 1;
      return executionResponses.get(url);
    }
    for (let retry = 0; retry < 3; retry += 1) {
      if (Date.now() - start + 16000 > budget) throw budgetStop();
      await sleep(requestDelay(lastRequestAt,Date.now(),accessIntervalMs));
      lastRequestAt = Date.now();
      run.httpRequests += 1;
      const previous = httpCache[url] || {};
      const headers = { "User-Agent": "PokemonSourcingAudit/1.0" };
      if (previous.body && previous.etag) headers["If-None-Match"] = previous.etag;
      if (previous.body && previous.lastModified) headers["If-Modified-Since"] = previous.lastModified;
      const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers });
      if (response.status === 304 && previous.body) {
        run.cacheHits += 1;
        const cached = { text: async () => previous.body, json: async () => JSON.parse(previous.body) };
        executionResponses.set(url, cached); return cached;
      }
      if ([429, 500, 502, 503, 504].includes(response.status) && retry < 2) { await sleep(2000 * 2 ** retry); continue; }
      if (!response.ok) { const error = new Error(`HTTP ${response.status}`); error.status = response.status; throw error; }
      const body = await response.text();
      httpCache[url] = { etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified"),
        hash: require("node:crypto").createHash("sha256").update(body).digest("hex"), checkedAt: new Date().toISOString(),
        ...(body.length <= 32000 ? { body } : {}) };
      const value = { text: async () => body, json: async () => JSON.parse(body) };
      executionResponses.set(url, value); return value;
    }
  }
  for (const card of batch) {
    if (Date.now() - start + 16000 > budget) { run.stopReason = "時間上限・保存して安全停止"; break; }
    const url = card[`${sourceId}Url`];
    const plannedRecord = planned.records.find(row=>row.card.id===card.id);
    const record = { id: card.id, url, startedAt: new Date().toISOString(), status: "pending", error: null,
      proactive:plannedRecord?.proactive || false, deadlineAt:plannedRecord?.nextDueAt || null,
      important: plannedRecord?.important || false, refreshHours:plannedRecord?.refreshHours, fixedTarget:plannedRecord?.fixedTarget || false,
      focus:plannedRecord?.focus || false };
    run.attemptedCount += 1;
    if (record.proactive) run.proactiveAttempted++;
    try {
      let quote, name;
      if (sourceId === "hareruya2") {
        // Known in-stock products already need HTML for the actual quantity.
        // Use that same response only when all quote/identity fields are explicit.
        const old=byId.get(card.id);
        const html=old?.available===true?await (await request(url)).text():null;
        const single=html?require('./hareruya_single_response').parse(html,url):null;
        if(single&&exactIdentity(card,single.product)){
          name=single.product.title;quote=single.quote;run.singleResponseQuotes++;
        }else{
        const product = await (await request(`${url}.js`)).json();
        name = product.title;
        if (!exactIdentity(card, product)) throw new Error("同一カード・番号・セット・レアリティ・仕様の一致を確認できない");
        const available = condition.stateAVariants(product).some((row) => row.available === true);
        const stockHtml = available ? html||await (await request(url)).text() : null;
        quote = shopifyQuote(product, stockHtml, url);
        }
      } else {
        const page = parseCardrush(await (await request(url)).text(), url);
        name = page.title;
        if (!page.valid || !exactIdentity(card, { title: name })) throw new Error("商品形式または同一カードの一致を確認できない");
        quote = { price: page.price, stock: page.stock, available: Number(page.stock) > 0 };
      }
      if (!quote || !Number.isFinite(quote.price) || !(quote.price > 0)) throw new Error("実価格を解析できない");
      const existingUrl = byUrl.get(url), other = cards.find(row=>row.id===existingUrl?.cardId);
      if (!byId.has(card.id) && existingUrl && other?.id !== card.id
        && (!card.identityKey || !other?.identityKey || card.identityKey.split('|').slice(0,6).join('|') !== other.identityKey.split('|').slice(0,6).join('|'))) throw new Error('同一URLに異なるカード仕様が対応・曖昧一致で保留');
      let entry = byId.get(card.id);
      const oldPrice = entry?.price ?? null, oldStock = entry?.stock ?? null;
      if (!entry) { entry = { cardId: card.id, detailUrl: url }; catalog.push(entry); byId.set(card.id, entry); byUrl.set(url, entry); run.newAcquiredCount += 1; }
      Object.assign(entry, { cardId: card.id, detailUrl: url, name, ...quote, state: "A", observedAt: run.endedAt = new Date().toISOString(), identityVerifiedAt: new Date().toISOString(), identityVerified:true,cardMismatchSuspected:false,matchStatus:'verified',identityHoldReason:null });
      const previous = summary.cards?.[card.id] || {};
      summary.cards ||= {};
      summary.cards[card.id] = { ...previous, [`${sourceId}Price`]: quote.price, stock: quote.stock, available: quote.available,
        observedAt: entry.observedAt, updatedAt: entry.observedAt,
        priceObservedAt: entry.observedAt, inventoryObservedAt: entry.observedAt,
        conditionAccepted: true, identityVerifiedAt: entry.identityVerifiedAt,identityVerified:true,cardMismatchSuspected:false,matchStatus:'verified',identityHoldReason:null };
      // Do not fabricate a quantity from the boolean 'available' field.
      if (Number.isFinite(quote.stock)) {
        if (!history.dates.includes(today)) { history.dates.push(today); for (const values of Object.values(history.stocks)) values.push(null); }
        history.stocks[card.id] ||= Array(history.dates.length).fill(null);
        while (history.stocks[card.id].length < history.dates.length) history.stocks[card.id].push(null);
        history.stocks[card.id][history.dates.indexOf(today)] = quote.stock;
      }
      run.refreshedCount += 1;
      if (oldPrice !== quote.price || oldStock !== quote.stock) run.changedCount += 1;
      record.status = "verified"; Object.assign(record, { price: quote.price, stock: quote.stock, available: quote.available, oldPrice, oldStock,
        confirmedAt: entry.observedAt, previousConfirmedAt: previous.priceObservedAt || previous.observedAt || previous.updatedAt || null,
        currentMarketTarget: plannedRecord?.currentMarket || false, priceRefreshReady:plannedRecord?.priceRefreshReady || false });
      completed.add(card.id);
      delete manualWait[card.id];
      run.lastSuccessAt = entry.observedAt;
    } catch (error) {
      if (error.code==='SAFE_TIME_BUDGET') {
        record.status='deferred';record.error=error.message;
        run.stopReason=error.message;run.records.push(record);save();break;
      }
      run.failedCount += 1; record.status = "failed"; record.error = error.message; record.httpStatus = error.status || null;
      run.stopReason = `${card.id}: ${error.message}`;
      // Protected access, identity ambiguity and format changes require a human, never a proxy fallback.
      if ([401, 403].includes(error.status)) { run.status = "manual-wait"; run.sourceBlocked = run.stopReason; }
      else if (error.status === 404 || !error.status && !/timeout|fetch failed|aborted/i.test(error.message)) {
        manualWait[card.id] = { url, reason: error.message, checkedAt: new Date().toISOString() };
        record.status = "manual-wait";
        run.stopReason = null;
      }
    }
    sourceJobs.jobs[card.id] = priceQueue.finish(sourceJobs.jobs[card.id], record, new Date().toISOString(), config);
    if(record.proactive && record.status==='verified') run.proactiveVerified++;
    run.records.push(record); save();
    if (run.stopReason) break;
    // Every actual request passes through the shared start-to-start guard.
    // A second per-card sleep would spend the same access budget twice.
  }
  run.status = run.status === "manual-wait" ? run.status : run.refreshedCount ? "partial" : run.stopReason ? "failed" : "no-progress";
  require('./stock_history_statistics').apply(summary,history,{asOf:run.endedAt||new Date().toISOString()});
  save();
  const tracked = updateRun(sourceId, { ...run, lastAttemptAt: run.startedAt, acquiredCount: catalog.length, updatedCount: run.changedCount,
    fetchFailureCount: run.failedCount, lastError: run.stopReason, sourceState: `${run.refreshedCount}件の状態A実価格を再確認・新規紐づけ${run.newLinkedCount}件・${run.status}`,
    ...(run.lastSuccessAt ? { lastSuccessAt: run.lastSuccessAt } : {}) });
  appendRunHistory(sourceId, tracked);
  priceQueue.write(ROOT);
  console.log(JSON.stringify(run));
}
function finalizeSaved(sourceId) {
  if (!['cardrush','hareruya2'].includes(sourceId)) throw new Error('Unsupported source');
  const cache = read('work/candidate-shop-refresh.json');
  const run = cache.sources?.[sourceId];
  if (!run || run.status !== 'running') throw new Error('No interrupted saved batch');
  const catalog = read(`work/${sourceId}_catalog.json`, []);
  const summary = read(`data/${sourceId}-stock-summary.json`);
  for (const record of run.records || []) {
    if (record.status !== 'verified') continue;
    const entry = catalog.find(r => r.cardId === record.id && r.observedAt === record.confirmedAt);
    if (!entry || !entry.identityVerified || !entry.conditionAccepted) continue;
    summary.cards[record.id] = { ...summary.cards[record.id], price: entry.price, stock: entry.stock,
      available: entry.available, observedAt: entry.observedAt, updatedAt: entry.observedAt,
      priceObservedAt: entry.observedAt, inventoryObservedAt: entry.observedAt,
      identityVerified: entry.identityVerified, identityVerifiedAt: entry.identityVerifiedAt, conditionAccepted: true };
  }
  run.status = 'partial'; run.recoveryAt = new Date().toISOString();
  require('./stock_history_statistics').apply(summary,read(`work/${sourceId}_stock_history.json`,{dates:[],stocks:{}}),{asOf:run.endedAt||run.recoveryAt});
  run.stopReason = '保存工程が中断・正常な個別取得記録だけを復旧。未完走・再取得0';
  write(`data/${sourceId}-stock-summary.json`, summary);
  write('work/candidate-shop-refresh.json', cache);
  const tracked = updateRun(sourceId, { ...run, lastAttemptAt:run.startedAt, acquiredCount:catalog.length,
    updatedCount:run.changedCount, fetchFailureCount:run.failedCount, lastError:run.stopReason,
    sourceState:run.stopReason, lastSuccessAt:run.lastSuccessAt });
  appendRunHistory(sourceId, tracked);
  priceQueue.write(ROOT);
  console.log(JSON.stringify({status:'saved-batch-recovered',refreshed:run.refreshedCount,newHttpRequests:0,sourceId}));
}
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { exactIdentity, shopifyQuote, budgetStop, requestDelay, issueCompatible, publishRunEvidence };
