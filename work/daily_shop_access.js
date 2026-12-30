const INTERVAL_MS = 6000;
const day = now => new Date(now + 9 * 3600000).toISOString().slice(0, 10);
const due = (at, now) => !at || day(Date.parse(at)) < day(now);
const BOT = /captcha|cf-chl|challenge-platform|Just a moment|アクセスが集中|ロボットではありません|bot detection|Access Denied|安全な接続を確認中|人間であることを確認|verify you are human/i;

// Exact allowlist reviewed against robots.txt on 2026-12-20 for PokecaBuyingGuide.
// Card Labo restricts other named crawlers. FukuFuku disallows CSV, cart,
// shopping and mypage. 151 returned 404 for robots.txt. No discovery or redirects.
function pages(id) {
  if (id === 'cardshop151-store') return ['https://cardshop151.com/api/items'];
  // Checked 2026-12-23: robots.txt is 404 and the page states no restriction. One public page, read only.
  if (id === 'avereel-mail') return [require('./avereel').URL];
  // Checked 2026-12-24: no robots.txt (every address answers with the page itself) and no stated restriction. One page.
  if (id === 'pokecha') return ['https://pokechafarm.com/'];
  if (id === 'cardlabo') {
    const groups = [2727,1685,2342,2309,1504,1686,2855,2376,2375,1775,2200,1776,2264];
    const url = group => 'https://www.c-labo-online.jp/product-group/' + group + '/0/photo?num=120&available=1&sort=price-desc&Submit=1';
    return [...groups.map(url), ...[2,3,4].map(n => url(2727) + '&page=' + n)];
  }
  if (id === 'fukufuku') {
    const url = 'https://pokemon.fukufukutoreka.com/products/list?';
    const list = (prefix, count) => Array.from({length: count}, (_, i) =>
      url + prefix + 'disp_number=5&orderby=0&pageno=' + (i + 1));
    return [...list('name=PSA10&', 2), ...list('', 12)];
  }
  throw Error('未承認の取得先');
}

async function claim(id, now, env = process.env, request = fetch) {
  if (env.GITHUB_ACTIONS !== 'true') return true;
  const {acquire} = await require('./claim_daily_slot').claimDailySlot(env, request, day(now) + '-' + id);
  return acquire;
}

// Checked 2026-12-31: robots.txt only closes /search/, and the terms do not forbid automatic reading.
// The addresses change from day to day, so their shape and number are fixed here instead.
const LISTED = {pokecanow: {limit: 150, url: /^https:\/\/pokecanow\.com\/(?:sitemap\.xml|packs\/[a-z0-9-]+\/|cards\/[A-Za-z0-9_-]+\/)$/}};

async function readPages(id, consume, options = {}) {
  const urls = pages(id), limit = {cardlabo:16, fukufuku:14, 'cardshop151-store':1, 'avereel-mail':1, pokecha:1}[id];
  if (urls.length > limit) throw Error('ページ上限超過');
  return readUrls(urls, consume, options);
}

// A page that no longer exists is handed over as null; every other answer but 200 ends the run.
async function readListed(id, urls, consume, options = {}) {
  const rule = LISTED[id];
  if (!rule || !urls.every(url => rule.url.test(url))) throw Error('未承認の取得先');
  if (urls.length > rule.limit) throw Error('ページ上限超過');
  return readUrls(urls, consume, {...options, skipMissing: true});
}

async function readUrls(urls, consume, {skipMissing = false, fetchImpl = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now} = {}) {
  const startDay = day(now());
  for (const [i, url] of urls.entries()) {
    if (i) await wait(INTERVAL_MS);
    if (day(now()) !== startDay) throw Error('日付変更のため取得停止');
    const response = await fetchImpl(url, {redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: {'user-agent': 'PokecaBuyingGuide/1.0 (+read-only; low-rate)', 'accept-language': 'ja'}});
    if (skipMissing && response.status === 404) { await consume(null, new Date(now()).toISOString(), url); continue; }
    if (response.status !== 200) throw Object.assign(Error('HTTP ' + response.status), {status: response.status});
    const body = await response.text();
    if (BOT.test(body)) throw Error('ボット確認画面のため取得停止');
    await consume(body, new Date(now()).toISOString(), url);
  }
  return urls.length;
}

async function readPage(id, options) {
  let text;
  await readPages(id, body => { text = body; }, options);
  return text;
}

async function readApi(url, options) {
  if (url !== pages('cardshop151-store')[0]) throw Error('未承認のAPI');
  return readPage('cardshop151-store', options);
}

module.exports = {day, due, pages, claim, readPages, readListed, readPage, readApi};
