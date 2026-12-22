const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const psa = require('../psa-plan-model');
const floor = require('../floor-learning-model');
const {DAYS} = require('../return-horizon-model');
const {standardSettings} = require('./build_market_backtest');
const {readInputs, publication, serviceFile, profileFile} = require('./psa_plan_publication');

const root = path.join(__dirname, '..');
const text = file => fs.readFileSync(path.join(root, file), 'utf8');
const json = file => JSON.parse(text(file));
const fixedUrlFiles = new Set(['work/priority-search-profiles.json', 'work/priority-search-median-profiles.json']);
const planName = '(?:プライオリティ|スタンダード|エクスプレス|バリュー|バルク|priority|standard|express|value|bulk)';
const daysOrYen = '[0-9０-９][0-9０-９_,，]*';
const literal = String.raw`(?:["']?[1-9][\d_]*\b)`;
const feeField = '(?:gradingFee|gradingReserve|defaultFee|psaFee|handlingFee|psaHandlingFee|membershipAnnualFee)';
const planField = '(?:businessDays|calendarDays|declaredValueMax|lockDays|returnDays)';
const checks = [
  [new RegExp(String.raw`\b${planField}["']?\s*(?:[:=]|\?\?|\|\|)\s*${literal}`, 'i'), 'PSA の日数・申告価格'],
  [new RegExp(String.raw`\b${feeField}["']?\s*(?:[:=]|\?\?|\|\|)\s*${literal}`, 'i'), 'PSA の料金'],
  [/\b(?:(?:const|let|var)\s+|state\.)fee\s*=\s*\d[\d_]*|\bfee["']?\s*:\s*[1-9][\d_]*/i, '固定の鑑定費'],
  [/[?&](?:fee|lock)=\d+/i, '固定 URL の日数・鑑定費'],
  [/公式料金\s*[¥￥][\d,]+|鑑定費(?:は初期値)?\s*(?:[¥￥][\d,]+|[\d,]+円)/i, '料金表示の固定値'],
  [/<input\b(?=[^>]*\bid=["'](?:lockDays|fee|psaHandlingFee|gradingReserve)Input["'])(?=[^>]*\bvalue=["']\d)[^>]*>/i, 'HTML の初期値'],
  [new RegExp(String.raw`${planName}\s*[：:（(は＝=]?\s*${daysOrYen}\s*(?:営業日|暦日|円)`, 'i'), 'プラン説明の固定値'],
  [new RegExp(String.raw`\b${planName}["']?\s*:\s*\{[^{}]*\b(?:price|available)["']?\s*:\s*(?:\d|true|false)`, 'i'), '固定のプラン定義'],
  [new RegExp(String.raw`\{[^{}]*\b(?:psaPlan|id)["']?\s*:\s*["']${planName}["'][^{}]*\b(?:price|available)["']?\s*:\s*(?:\d|true|false)`, 'i'), '固定のプラン定義'],
];

function findings(file, source) {
  // These user-supplied scenarios intentionally pin their own economic assumptions.
  // Saved observations/reports are build outputs, not configuration.
  if (fixedUrlFiles.has(file)) source = source.replace(/("url"\s*:\s*)"[^"]*"/g, '$1""');
  if (file === 'work/audit_search_profit_consistency.js') source = source.replace(/^const specifiedUrl = '[^']+';$/m, '');
  if (file === 'README.md') source = source.replace(/^- URL パラメータ .* にも対応$/m, '');
  return checks.flatMap(([pattern, label]) => [...source.matchAll(new RegExp(pattern, pattern.flags + 'g'))]
    .map(({index}) => `${file}:${source.slice(0, index).split('\n').length} ${label}`));
}

function checkLiterals() {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {cwd: root})
    .toString().split('\0');
  const candidates = [...new Set(files)].filter(file =>
    !/(?:^|\/)(?:tests?|fixtures?|node_modules|analysis[^/]*)(?:\/|$)|(?:^|\/)test[_-]|[.-]test\./.test(file)
    && !/^(?:docs\/\d{8}|work\/\d{8})/.test(file)
    && (file === 'README.md' || /\.(?:[cm]?js|ts|py|ps1|sh|html|ya?ml)$/.test(file)
      || /(?:config|policy|profiles|settings|presets)\.json$/.test(file))
    && file !== serviceFile && fs.existsSync(path.join(root, file)));
  const errors = candidates.flatMap(file => findings(file, text(file)));
  assert.deepEqual(errors, [], 'PSA プラン値の固定コピーを削除し、原本から算出してください');
}

function checkPublished(inputs, digest, holdings, floorCalibration, returnCalibration, challenge) {
  const {services, profiles, sourceHash, profileHash} = inputs;
  const {psaServices: saved} = digest;
  assert.equal(saved?.sourceHash, sourceHash, 'PSA 原本の版が変わっています。ダイジェスト・マイ条件を再生成してください');
  assert.equal(saved.profileHash, profileHash, 'マイ条件 URL の版が変わっています。ダイジェストを再生成してください');
  assert.match(saved.changeDate, /^\d{4}-\d{2}-\d{2}$/);
  assert(saved.changeDate <= digest.date, 'PSA 告知日は日報の日付以前');
  assert.deepEqual(saved, publication(inputs, saved, Date.parse(digest.generatedAt)));
  assert.equal(holdings.auditAt, digest.auditAt, '手持ち試算の監査時刻');
  assert.deepEqual(digest.challengeRules.plans, challenge.plans);
  assert(!Object.hasOwn(challenge, 'returnDays'), '挑戦枠の日数は PSA 原本から算出する');
  for (const profile of profiles) {
    const url = new URL(profile.url);
    assert(!url.searchParams.has('fee') && !url.searchParams.has('lock'), `${profile.id} の費用・日数は自動算出する`);
    const id = url.searchParams.get('psaPlan');
    assert(challenge.plans.includes(id), `${profile.id} の挑戦枠プランを確認してください`);
    const plan = psa.planById(services, id);
    const batch = Number(url.searchParams.get('batch')) || psa.defaultBatch;
    const available = !psa.problem(plan) && !psa.submissionProblem(plan, Date.parse(digest.auditAt));
    const {total: fee} = psa.costs(services, plan, batch, Number(url.searchParams.get('ccCards')) || 180);
    const published = digest.profiles.find(row => row.id === profile.id);
    assert.deepEqual([published.plan.id, published.plan.available, published.plan.calendarDays, published.plan.lockDays, published.plan.fee],
      [id, available, plan?.calendarDays ?? null, psa.lockDays(plan), fee], `${profile.id} の費用・返却予定の入力`);
    const challengeUrl = new URL(profile.url);
    challengeUrl.searchParams.set('challenge', '1');
    assert.equal(published.url, profile.url);
    if (published.challenge) assert.equal(published.challenge.url, challengeUrl.href);
    assert(available || published.count === 0, `${profile.id} は受付停止中`);
  }
  const returns = [...new Set([...DAYS, ...services.plans.map(psa.lockDays).filter(Number.isSafeInteger)])].sort((a,b) => a-b);
  const floors = [...new Set([...returns, ...returns.map(days => days + floor.DEFAULT_SALE_DAYS)])].sort((a,b) => a-b);
  assert.deepEqual(Object.keys(returnCalibration.horizons).map(Number), returns, '返却時価格の校正期間を再生成してください');
  assert.deepEqual(Object.keys(floorCalibration.horizons).map(Number), floors, '下値補正の校正期間を再生成してください');
}

checkLiterals();
const inputs = readInputs(root);
const digest = json('data/daily-digest.json');
const holdings = json('data/holdings-economics.json');
const floorCalibration = json('data/floor-calibration.json');
const returnCalibration = json('data/return-horizon-calibration.json');
const challenge = json('data/challenge-tier-config.json');
checkPublished(inputs, digest, holdings, floorCalibration, returnCalibration, challenge);
const {hashes} = json('data/ui/manifest.json');
for (const file of [serviceFile, 'data/challenge-tier-config.json', 'data/daily-digest.json',
  'data/holdings-economics.json', 'data/operational-limit-history.json', 'data/ui/operational-limit-history.json',
  'data/floor-calibration.json', 'data/return-horizon-calibration.json']) {
  const digest = createHash('sha256').update(text(file).replace(/\r\n/g, '\n')).digest('hex');
  assert.equal(hashes[file], digest, `${file} 更新後は UI マニフェストを再生成してください`);
}
const auditSettings = json('data/purchase-limit-model-audit.json').settings;
const historySettings = json('data/operational-limit-history.json').settings;
const auditPlan = psa.planById(inputs.services, 'priority');
for (const settings of [auditSettings, historySettings]) {
  assert.equal(settings.fee, psa.auditFee(inputs.services, auditPlan), '公開監査の鑑定費');
  assert.equal(settings.lockDays, psa.lockDays(auditPlan), '公開監査の資金ロック');
  assert.equal(settings.gradingReserve, settings.fee * settings.submissionCount, '公開監査の鑑定予算');
}

// Exercise a future change and a failed read, rather than testing only today's numbers.
const future = structuredClone(inputs);
const {services} = future;
const priority = psa.planById(services, 'priority');
Object.assign(priority, {businessDays: 53, calendarDays: 79, price: 14111, declaredValueMax: 123456, available: false});
services.handlingFee = 725;
services.submissionFees.handlingFee = 600;
future.sourceHash = 'edited';
assert.throws(() => checkPublished(future, digest, holdings, floorCalibration, returnCalibration, challenge), /再生成/);
assert.equal(psa.lockDays(priority), 86);
assert.equal(psa.auditFee(services), 14836);
assert.equal(psa.costs(services, priority, 10, 180).total, 14511);
const staleProfile = structuredClone(digest);
staleProfile.profiles.find(profile => profile.id === 'user-priority').plan.lockDays++;
assert.throws(() => checkPublished(inputs, staleProfile, holdings, floorCalibration, returnCalibration, challenge), /返却予定/);
const staleChallenge = {...challenge, returnDays: {priority: 119}};
assert.throws(() => checkPublished(inputs, digest, holdings, floorCalibration, returnCalibration, staleChallenge), /挑戦枠の日数/);
const at = Date.parse('2026-12-22T00:00:00+09:00');
const change = publication(future, digest.psaServices, at);
assert.match(change.note, /2026-12-22.*プライオリティ 受付停止/);
assert(publication(future, change, at + 6 * 86400000).note);
assert.equal(publication(future, change, at + 7 * 86400000).note, null);
const rechecked = {...future, sourceHash: 'check-only', services: {...services, checkedAt: '2026-12-27'}};
assert.equal(publication(rechecked, change, at + 5 * 86400000).changeDate, change.changeDate);
assert.equal(standardSettings(null, at), null);
const standard = psa.planById(services, 'standard');
assert.equal(standardSettings(services, at).lockDays, psa.lockDays(standard));
standard.available = false;
assert.equal(standardSettings(services, at), null);
const app = text('app.js'), from = app.indexOf('function availablePsaPlans()'), to = app.indexOf('function psaPriceBand(');
const browser = vm.createContext({state: {psaPlan: 'priority', psaServices: null}});
vm.runInContext(app.slice(from, to), browser);
assert.equal(browser.availablePsaPlans().length, 0, 'PSA JSON の読込失敗は判断保留');
assert.equal(browser.selectedPsaPlan(), undefined);
browser.state.psaServices = services;
assert.deepEqual(browser.selectedPsaPlan(), priority);
const pricing = require('./audit_search_profit_consistency').load(app, new Date(at).toISOString(), {
  url: 'https://example.test/?psaPlan=priority', psaServices: services,
});
assert.equal(pricing.state.fee, 14511);
assert.equal(pricing.state.lockDays, 86);
assert.match(pricing.getPsaPlanSummary(), /申告価格 ¥123,456以下/);
assert(findings('example.js', 'const old = { lockDays: 193, declaredValueMax: 124500 };').length);
assert(findings('work/build_purchase_limit_audit.js', 'state.fee =\n 12_980;').length);
assert(findings(profileFile, '{"url":"https://example.test/?fee=20437"}').length);
console.log('PSA plan source, digest/profile publication, and calibration guards passed');
