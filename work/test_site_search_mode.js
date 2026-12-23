const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const searchIndex = require('../search-index-model');

const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const {profiles} = require('../data/daily-digest.json');
const digestScript = fs.readFileSync(path.join(__dirname, '../digest.html'), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1];
const analysisUrl = vm.runInNewContext(digestScript.slice(0, digestScript.indexOf('  prepareOffline().then')) +
  'return analysisUrl;})()', {URL});
const lookupUrl = 'https://example.test/index.html';

const cards = [
  ...Array.from({length: 260}, (_, i) => ({
    id: 'pk-' + i, name: 'ピカチュウ ' + String(i).padStart(3, '0'), model: '170/165', setCode: 'SV2A', setName: 'ポケモンカード151',
  })),
  {id: 'other', name: 'ミュウ', model: '205/165', setCode: 'SV2A', setName: 'ポケモンカード151'},
  {id: 'outside-set', name: 'ミュウツー', model: '099/098', setCode: 'SV3', setName: '黒炎の支配者'},
];
const candidates = [cards.find(card => card.id === 'other'), cards[0]];

function fixture(url) {
  const timers = new Map();
  const listeners = new Map();
  let nextTimer = 0;
  const qInput = {
    value: '',
    addEventListener(type, callback) { listeners.set(type, callback); },
  };
  const showAll = {addEventListener(type, callback) { listeners.set(type, callback); }};
  const context = vm.createContext({
    window: {
      location: {href: String(url)}, CardSearchIndexModel: searchIndex,
      PurchaseDecisionModel: require('../decision-model'),
      history: {replaceState() {}},
    },
    document: {
      body: {dataset: {}},
      getElementById: id => ({qInput, showAllCardsBtn: showAll})[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    URL, URLSearchParams, cards, candidates, console,
    setTimeout(fn, ms) { timers.set(++nextTimer, {fn, ms}); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  });

  const model = app.split('// Browser event bindings start here;')[0];
  const binding = app.slice(app.indexOf('document.getElementById("showAllCardsBtn")?.addEventListener'),
    app.indexOf('for (const input of [els.year2020Input'));
  const ui = vm.runInContext(model + binding + `
    state.cards = cards;
    state.catalogIndex = cards;
    state.searchIndex = searchIndexModel.hydrate(cards.map(card => ({
      id:card.id, n:card.name + ' ' + card.setName, s:card.setCode, no:card.model,
    })));
    let rendered = [], draws = 0;
    const requested = [];
    loadCatalogEntries = async entries => { requested.push(entries.length); };
    commitCardRows = (_grid, rows) => { rendered = rows.map(card => card.id); };
    renderContent = () => {
      draws++;
      const rows = siteLookupMode ? siteLookupMatches(cards) : candidates;
      const cardId = new URL(window.location.href).searchParams.get('card');
      commitCardRows(null, visibleSearchCards(rows, cards, cardId).visibleCards);
    };
    syncFromUI = () => {
      state.q = els.qInput.value.trim();
      scheduleCatalogQueryLoad();
      render();
    };
    ({
      boot() { searchRuntime.booted = true; syncFromUI(); },
      result() { return {phase:searchRuntime.phase, ids:rendered, draws, requested}; },
    });
  `, context);

  return {
    ui,
    input(value) { qInput.value = value; listeners.get('input')(); },
    showAll() { listeners.get('click')(); },
    async flushInput() {
      const pending = [...timers.values()];
      timers.clear();
      assert.deepEqual(pending.map(timer => timer.ms), [200], 'debounce keeps only the latest input');
      await pending[0].fn();
    },
  };
}

async function run() {
  assert.match(html, /<label for="qInput"><span>カード名・型番で検索<\/span><\/label>/);
  assert.match(html, /<button id="showAllCardsBtn" type="button">全部のカードを出す<\/button>/);

  const lookup = fixture(lookupUrl);
  lookup.ui.boot();
  assert.equal(lookup.ui.result().phase, 'idle');
  assert.equal(lookup.ui.result().ids.length, 0);
  assert.equal(lookup.ui.result().draws, 0, 'empty search bypasses full calculation and list drawing');
  lookup.input('ミュ');
  lookup.input('ピカチュウ');
  assert.equal(lookup.ui.result().draws, 0);
  await lookup.flushInput();
  assert.deepEqual(Array.from(lookup.ui.result().ids), cards.slice(0, 50).map(card => card.id));
  assert.deepEqual(Array.from(lookup.ui.result().requested), [250]);

  lookup.input('SV2A 205/165');
  await lookup.flushInput();
  assert.deepEqual(Array.from(lookup.ui.result().ids), ['other']);
  lookup.input('黒炎の支配者');
  await lookup.flushInput();
  assert.deepEqual(Array.from(lookup.ui.result().ids), ['outside-set']);

  lookup.input('');
  assert.equal(lookup.ui.result().phase, 'idle');
  assert.equal(lookup.ui.result().ids.length, 0);
  lookup.showAll();
  assert.equal(lookup.ui.result().phase, 'ready');
  assert.deepEqual(Array.from(lookup.ui.result().ids), candidates.map(card => card.id));

  // The plan list is filled from the PSA plan data, so the page itself names no plan.
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'), /<option value="(?:express|priority|value)">/);
  assert.match(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8'), /els\.psaPlanInput\.innerHTML = \[\.\.\.missing, \.\.\.plans\]/);
  for (const [id, psaPlan] of [['user-priority','priority'], ['user-value','value']]) {
    const profile = profiles.find(profile => profile.id === id);
    const plan = fixture(profile.url);
    plan.ui.boot();
    assert.equal(plan.ui.result().phase, 'ready', id);
    assert.deepEqual(Array.from(plan.ui.result().ids), candidates.map(card => card.id), id);

    const target = new URL(analysisUrl(cards.find(card => card.id === 'other'), profile));
    assert.equal(target.searchParams.get('psaPlan'), psaPlan);
    const individual = fixture(target);
    individual.ui.boot();
    assert.equal(individual.ui.result().phase, 'ready', id);
    assert.deepEqual(Array.from(individual.ui.result().ids), ['other'], id);
  }
  console.log('PASS empty search, debounce, name/number/set lookup, 50-card cap, all cards, daily digest plan and individual URLs');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
