'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const pageUrl = 'https://example.test/pokeka-serch/digest.html';
const dataUrl = new URL('./data/daily-digest.json', pageUrl).href;
const syncUrl = new URL('./personal-sync.js?v=3', pageUrl).href;
const oldSyncUrl = new URL('./personal-sync.js?v=2', pageUrl).href;
const oldCard = {id:'pk-1', name:'保存済みカード', buy:15000, cap:10000};
const expiryNote = 'PSA の納期・料金が変わりました（2026-12-07）：プライオリティ';
const activeNote = 'PSA の納期・料金が変わりました（2026-12-08）：スタンダード';
const old = {generatedAt:'2026-12-13T23:38:20.663Z',
  psaServices:{changeDate:'2026-12-07', note:expiryNote},
  profiles:[{id:'user-value', name:'バリュー', candidates:[oldCard], gained:[oldCard]}],
  storeSheet:{rows:[{...oldCard, limits:{stress:12000}, plans:[
    {plan:'value', buy:15000, limits:{stress:12000}, profit:3500, roi:23.3},
  ]}]}};
const latest = {generatedAt:'2026-12-14T02:20:36.444Z', profiles:[],
  psaServices:{changeDate:'2026-12-08', note:activeNote}};
const worker = new Map(), cachesByName = new Map(), requests = [];
let offline = false, storageUnavailable = false, digest = latest;
const cachedAt = {'X-Digest-Saved-At':old.generatedAt};

const caches = {
  async keys() { return [...cachesByName.keys()]; },
  async delete(name) { return cachesByName.delete(name); },
  async open(name) {
    if (storageUnavailable) throw new Error('storage unavailable');
    if (!cachesByName.has(name)) cachesByName.set(name, new Map());
    const entries = cachesByName.get(name);
    return {
      async match(key) { return entries.get(key)?.clone(); },
      async put(key, response) { entries.set(key, response.clone()); },
      async add(request) { await this.put(request.url, await network(request)); },
    };
  },
};

async function network(request, init) {
  requests.push([request.url, init?.cache || request.cache]);
  if (offline) throw new Error('offline');
  if (request.url === syncUrl) return new Response('sync script');
  if (new URL(request.url).pathname.endsWith('/store.html')) return new Response('store HTML');
  return new URL(request.url).pathname.endsWith('/digest.html') ? new Response('current HTML') : Response.json(digest);
}

const self = {
  registration:{scope:pageUrl}, skipWaiting:async () => {}, clients:{claim:async () => {}},
  addEventListener(type, callback) { worker.set(type, callback); },
};
vm.runInNewContext(fs.readFileSync(path.join(root, 'digest-sw.js'), 'utf8'),
  {URL, Request, Response, fetch:network, caches, self});

function workerEvent(type, options = {}) {
  let response;
  const capture = promise => { response = promise; };
  worker.get(type)({...options, respondWith:capture, waitUntil:capture});
  return response;
}

function fetchDigest(url) {
  return workerEvent('fetch', {request:{url:new URL(url, pageUrl).href, method:'GET', mode:'same-origin'}});
}

// store.html has its own registration of the same file, and there a hopeless signal must not hold the page up.
async function storePage() {
  const storeUrl = new URL('./store.html', pageUrl).href, handlers = new Map(), saved = new Map(), waits = [];
  let signal = 'good';
  const fetch = async request => {
    if (signal === 'none') throw new Error('offline');
    if (signal === 'hopeless') return new Promise(() => {});
    return network(request);
  };
  const store = {
    async match(key) { return saved.get(key)?.clone(); },
    async put(key, response) { saved.set(key, response.clone()); },
    async add(request) { saved.set(request.url, await fetch(request)); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'digest-sw.js'), 'utf8'), {
    URL, Request, Response, fetch, setTimeout:(done, ms) => { waits.push(ms); setImmediate(done); },
    caches:{ keys:async () => ['pokeka-digest-v3'], open:async () => store, delete:async () => true },
    self:{ registration:{scope:storeUrl}, skipWaiting:async () => {}, clients:{claim:async () => {}},
      addEventListener(type, callback) { handlers.set(type, callback); } },
  });
  const send = (type, event = {}) => {
    let answer;
    handlers.get(type)({...event, waitUntil(promise) { answer ??= promise; }, respondWith(promise) { answer = promise; }});
    return answer;
  };
  const open = async () => (await send('fetch', {request:{url:storeUrl, method:'GET', mode:'navigate'}})).text();
  const lines = async () => (await send('fetch', {request:{url:dataUrl+'?ts=1', method:'GET', mode:'same-origin'}})).json();
  await send('install');
  await send('message', {source:{url:storeUrl}, data:{type:'save-digest', digest:latest}});
  for (signal of ['none', 'hopeless']) {
    assert.equal(await open(), 'store HTML', 'the shop page opens with signal: ' + signal);
    assert.deepEqual(await lines(), latest);
  }
  assert.deepEqual(waits, [4000, 4000, 4000, 300], 'the full wait happens once, not once per file');
  signal = 'good';
  assert.equal(await open(), 'store HTML');
}

async function run() {
  const legacy = await caches.open('pokeka-digest-v1');
  await legacy.put(pageUrl, new Response('previous HTML'));
  await legacy.put(dataUrl, Response.json(old,{headers:cachedAt}));
  await caches.open('other-service');
  await (await caches.open('pokeka-digest-v3')).put(oldSyncUrl, new Response('previous sync script'));
  await workerEvent('install');
  await workerEvent('activate');

  offline = true;
  assert.deepEqual(await (await fetchDigest(dataUrl+'?ts=1')).json(), old, 'older saved data survives a worker install');
  offline = false;
  assert.deepEqual(await (await fetchDigest(dataUrl+'?ts=2')).json(), latest);
  assert.deepEqual(await caches.keys(), ['other-service','pokeka-digest-v3']);
  const navigation = await workerEvent('fetch', {request:{url:pageUrl+'?open=1', method:'GET', mode:'navigate'}});
  assert.equal(await navigation.text(), 'current HTML');
  assert.deepEqual(requests.at(-1), [pageUrl+'?open=1','no-cache']);
  assert.equal(workerEvent('fetch', {request:{url:pageUrl, method:'GET', mode:'same-origin'}}), undefined);
  assert.equal(workerEvent('fetch', {request:new Request('https://checks.invalid/checks', {
    headers:{Authorization:'Bearer fixture passphrase'},
  })}), undefined, 'the service worker leaves authenticated sync requests to the network');
  assert.equal(workerEvent('fetch', {request:new Request('https://checks.invalid/sync', {
    headers:{Authorization:'Bearer fixture passphrase'},
  })}), undefined);

  digest = old;
  const stale = await fetchDigest(dataUrl+'?ts=3');
  assert.deepEqual(await stale.json(), latest, 'a successful older response cannot replace the latest saved digest');
  assert.ok(stale.headers.get('X-Digest-Saved-At'));
  assert.deepEqual(requests.at(-1), [dataUrl+'?ts=3','no-store']);
  await workerEvent('message', {source:{url:pageUrl},data:{type:'save-digest',digest:old}});
  digest = {profiles:[]};
  assert.deepEqual(await (await fetchDigest(dataUrl)).json(), latest, 'invalid JSON payload falls back to saved data');
  offline = true;
  assert.deepEqual(await (await fetchDigest(dataUrl)).json(), latest, 'offline uses the most recently saved version');
  assert.equal(await (await fetchDigest(syncUrl)).text(), 'sync script', 'offline edits can be queued by the cached script');
  assert.equal(await (await fetchDigest(oldSyncUrl)).text(), 'previous sync script', 'a cached page can still load its previous script URL');
  assert.equal(await (await workerEvent('fetch', {request:{url:pageUrl, method:'GET', mode:'navigate'}})).text(), 'current HTML');
  offline = false;
  storageUnavailable = true;
  digest = latest;
  assert.deepEqual(await (await fetchDigest(dataUrl)).json(), latest, 'storage failure leaves online data readable');
  storageUnavailable = false;

  await storePage();

  const script = fs.readFileSync(path.join(root, 'digest.html'), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1];
  const pageEvents = new Map();
  const elements = {meta:{}, list:{}, 'offline-banner':{hidden:true}};
  const document = {visibilityState:'visible', getElementById:id => elements[id],
    addEventListener(type, callback) { pageEvents.set(type, callback); }};
  const window = {addEventListener:document.addEventListener};
  const settle = () => new Promise(resolve => setImmediate(resolve));
  let response = () => Response.json(old,{headers:cachedAt}), pageFetches = 0;
  class PageDate extends Date { static now() { return Date.parse(latest.generatedAt); } }
  vm.runInNewContext(script, {URL, Date:PageDate, document, window, fetch:async (url, options) => {
    pageFetches++;
    assert.match(url, /^\.\/data\/daily-digest\.json\?ts=/);
    assert.equal(options.cache, 'no-store');
    return response();
  }});
  await settle();
  assert.match(elements.meta.textContent, /08:38/);
  assert(!elements.meta.textContent.includes(expiryNote), 'a cached notice expires on the seventh day');
  assert.equal(elements['offline-banner'].hidden, false);
  assert.equal((elements.list.innerHTML.match(/class="check-toggle"/g)||[]).length, 1);
  const cachedRow = elements.list.innerHTML.match(/<li id="sheet-pk-1".*?<\/li>/)[0];
  const [visible, details] = cachedRow.split('<details');
  assert.match(visible, /class="check-toggle"/);
  assert.match(visible, /今の最安 ¥15,000 <span class="need-off">あと20%引きで届く<\/span>/);
  assert.doesNotMatch(visible, /期待利益/);
  assert.match(details, /期待利益 <b>¥3,500<\/b>/);
  document.visibilityState = 'hidden';
  pageEvents.get('visibilitychange')();
  assert.equal(pageFetches, 1);
  response = () => fetchDigest(dataUrl);
  document.visibilityState = 'visible';
  pageEvents.get('visibilitychange')();
  pageEvents.get('focus')();
  pageEvents.get('pageshow')({persisted:true});
  await settle();
  assert.equal(pageFetches, 2, 'resume events share a pending fetch');
  assert.match(elements.meta.textContent, /11:20/);
  assert(elements.meta.textContent.endsWith('\n'+activeNote), 'a notice is visible through the sixth day');
  assert.equal(elements['offline-banner'].hidden, true);
  response = () => Response.json(old);
  await pageEvents.get('online')();
  assert.match(elements.meta.textContent, /11:20/);
  response = () => { throw Error('offline without a worker'); };
  await pageEvents.get('online')();
  assert.match(elements.meta.textContent, /11:20/);
  offline = true;
  response = () => fetchDigest(dataUrl);
  pageEvents.get('pageshow')({persisted:true});
  await settle();
  assert.equal(elements['offline-banner'].hidden, false);
  offline = false;
  await pageEvents.get('online')();
  assert.equal(elements['offline-banner'].hidden, true, 'online revalidation clears the banner even for the same digest');
  console.log('PASS digest offline cache, version ordering, and foreground revalidation');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
