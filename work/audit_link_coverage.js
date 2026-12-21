const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OUTPUT = path.join(ROOT, "data", "link-coverage.json");

function read(relativePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), "utf8"));
  } catch {
    return fallback;
  }
}

function countProperties(value) {
  return value && typeof value === "object" ? Object.keys(value).length : 0;
}

const cards = read("data/pokemon-cards.json", []);
const psa = read("data/psa-population-summary.json", { matched: 0 });
const shopCatalog = read("work/shop_buyback_catalog.json", { shops: {} });
const shopUnmatched = read("work/shop_buyback_unmatched.json", { shops: {} });
const itemMatches = read("work/shop_buyback_item_matches.json", {});
const sourceDiff = read("work/toreca_source_diff.json", { added: [], addedPromoCount: 0 });
const { buildStoreCoverage } = require("./source_observability.js");
const total = cards.length;
// 4-J K: this runs before finalize detaches quarantined links; count the final links only.
const pending = require("./quarantine_shop_identity").pendingDetachments(ROOT);
const linked = (site) => cards.filter((card) => card[`${site}Url`] && !pending[site]?.has(card.id)).length;
const directSnkr = cards.filter((card) => /^https?:\/\/(?:www\.)?snkrdunk\.com\/(?:apparels|trading-cards|products)\/\d+/i.test(card.snkUrl || "")).length;
const shops = {};
for (const shopId of new Set([...Object.keys(shopCatalog.shops || {}), ...Object.keys(shopUnmatched.shops || {})])) {
  shops[shopId] = {
    matched: Array.isArray(shopCatalog.shops?.[shopId]) ? shopCatalog.shops[shopId].length : 0,
    unmatched: Array.isArray(shopUnmatched.shops?.[shopId]) ? shopUnmatched.shops[shopId].length : 0,
  };
}
const current = {
  total,
  sites: {
    cardrush: { matched: linked("cardrush"), heldBeforeFinalize: pending.cardrush.size },
    hareruya2: { matched: linked("hareruya2"), heldBeforeFinalize: pending.hareruya2.size },
    yuyutei: { matched: linked("yuyutei"), heldBeforeFinalize: pending.yuyutei.size },
    torecacamp: { matched: linked("torecacamp"), heldBeforeFinalize: pending.torecacamp.size },
    snkrdunk: { matched: directSnkr },
    psaOfficial: { matched: Number(psa.matched || 0) },
  },
  shops,
  confirmedItemMappings: countProperties(itemMatches),
  torecaAdded: (sourceDiff.added || []).length,
  torecaAddedPromos: Number(sourceDiff.addedPromoCount || 0),
  storeCoverage: buildStoreCoverage(ROOT),
};
for (const site of Object.values(current.sites)) site.unmatched = total - site.matched;

const previous = read("data/link-coverage.json", null)?.current || null;
fs.writeFileSync(OUTPUT, require('./publication_privacy').publicJson({ updatedAt: new Date().toISOString(), previous, current }), "utf8");
console.log(JSON.stringify(current));
