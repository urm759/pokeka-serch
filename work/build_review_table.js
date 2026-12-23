const { cardLabel } = require('./card_label');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { jstDate } = require('./build_daily_digest');
const { load } = require('./audit_search_profit_consistency');
const { cardFacts } = require('./profile_candidate_evidence');

const root = path.join(__dirname, '..');
const digestPath = 'data/daily-digest.json';
const profiles = new Map(require('./digest-user-profiles.json').map(p => [p.id, p]));
const yen = new Intl.NumberFormat('ja-JP');

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
}

function dateEnd(date) {
  const time = Date.parse(`${date}T23:59:59+09:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(time) || jstDate(time) !== date) {
    throw new Error(`日付は YYYY-MM-DD で指定してください (${date})`);
  }
  return new Date(time).toISOString();
}

function snapshot(ref, date, exact) {
  const commit = git('log', '--first-parent', '-1', '--format=%H', `--until=${dateEnd(date)}`, ref, '--', digestPath);
  const digest = commit ? JSON.parse(git('show', `${commit}:${digestPath}`)) : null;
  if (!digest || digest.date > date || (exact && digest.date !== date) || !Number.isFinite(Date.parse(digest.auditAt))) {
    throw new Error(`${date} の保存済み日報を ${ref} から取得できません`);
  }
  return { commit, date: digest.date, at: digest.auditAt, digest };
}

function positive(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function measure(saved, wanted, appSource) {
  const measures = new Map();
  const missingInputs = new Set();
  for (const [profile, ids] of wanted) {
    const api = load(appSource, saved.at, { url: profiles.get(profile).url, dataRef: saved.commit });
    if (!api.state.cards.length) throw new Error(`${saved.date} のカード一覧が空です`);
    for (const card of api.prepareCalculatedCards(api.state.cards)) {
      if (!ids.has(card.id)) continue;
      const facts = cardFacts(api, card);
      const best = facts.buyback.filter(row => row.adoptable).sort((a, b) => b.price - a.price)[0];
      const profit = facts.efficiency.profit;
      measures.set(`${profile}/${card.id}`, {
        name: cardLabel(card.name),
        psa10: { value: positive(facts.psa10), at: facts.psa10ObservedAt, clockScope: facts.psa10ClockScope },
        raw: { value: positive(card.torecaPrice), at: card.priceObservedAt ?? null },
        buyback: { value: best?.price ?? null, at: best?.observedAt || best?.priceDate || null, shop: best?.shopId ?? null },
        profit: Number.isFinite(profit) ? Math.round(profit) : null,
        profitBasis: facts.efficiency.basis ?? null,
        profitExit: facts.efficiency.exit ?? null,
        profitReasons: facts.efficiency.blockingReasons
      });
    }
    for (const file of api.missingHistoricalInputs) missingInputs.add(file);
  }
  return { measures, missingInputs: [...missingInputs] };
}

function candidate(saved, { profile, id }) {
  const ids = saved.digest.current?.ids?.[profile];
  return Array.isArray(ids) ? ids.includes(id) : null;
}

function change(before, after) {
  return Number.isFinite(before) && Number.isFinite(after) ? after - before : null;
}

function compare(before, after, removed, laterSnapshot) {
  const delta = {
    psa10: change(before?.psa10.value, after?.psa10.value),
    raw: change(before?.raw.value, after?.raw.value),
    buyback: change(before?.buyback.value, after?.buyback.value),
    profit: change(before?.profit, after?.profit)
  };
  let verdict = null;
  if (removed) {
    const newerObservation = Date.parse(after?.psa10.at) > Date.parse(before?.psa10.at) &&
      before?.psa10.clockScope === 'card' && after?.psa10.clockScope === 'card';
    if (!laterSnapshot || delta.psa10 === null || (!newerObservation && delta.psa10 === 0)) verdict = 'pending';
    else if (delta.psa10 < 0) verdict = 'down';
    else if (delta.psa10 > 0) verdict = 'up';
    else verdict = 'flat';
  }
  return { delta, verdict };
}

function build(config, { base = config.baseDate, asOf = jstDate(), ref = 'HEAD' } = {}) {
  dateEnd(base);
  dateEnd(asOf);
  if (base > asOf || asOf > jstDate()) throw new Error('基準日 ≤ 集計日 ≤ 今日（日本時間）で指定してください');
  const revision = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);
  const baseline = snapshot(revision, base, true);
  const latest = snapshot(revision, asOf, false);
  const wanted = new Map();
  for (const set of config.sets) {
    if (!['added', 'removed'].includes(set.change)) throw new Error(`${set.id} の change は added または removed を指定してください`);
    for (const { id, profile } of set.cards) {
      if (!id || !profiles.has(profile)) throw new Error(`カードID・プロファイルを確認してください (${id}, ${profile})`);
      if (!wanted.has(profile)) wanted.set(profile, new Set());
      wanted.get(profile).add(id);
    }
  }
  const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const before = measure(baseline, wanted, appSource);
  const after = baseline.commit === latest.commit ? before : measure(latest, wanted, appSource);
  const snapshotInfo = ({ commit, date, at }, { missingInputs }) => ({ commit, date, at, missingInputs });
  const sets = config.sets.map(set => ({
    ...set,
    cards: set.cards.map(member => {
      const key = `${member.profile}/${member.id}`;
      const start = before.measures.get(key) ?? null;
      const end = after.measures.get(key) ?? null;
      return {
        ...member, name: end?.name ?? start?.name ?? member.id,
        before: start, after: end,
        candidateBefore: candidate(baseline, member), candidateNow: candidate(latest, member),
        ...compare(start, end, set.change === 'removed', latest.date > baseline.date)
      };
    })
  }));
  return { base, asOf, baseline: snapshotInfo(baseline, before), latest: snapshotInfo(latest, after), sets };
}

const verdictLabels = { pending: '保留', down: '下落あり', up: '上昇', flat: '横ばい' };
const fmt = value => Number.isFinite(value) ? yen.format(value) : '—';
const cell = value => String(value).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

function movement(before, after, delta) {
  const diff = delta === null ? '' : ` (${delta > 0 ? '+' : ''}${fmt(delta)})`;
  return `${fmt(before)} → ${fmt(after)}${diff}`;
}

function markdown(report) {
  const lines = [
    '# 候補カードの見直し表',
    '',
    `対象期間 ${report.base} ～ ${report.asOf}（日本時間）`,
    `比較した日報 ${report.baseline.date}（${report.baseline.at}） → ${report.latest.date}（${report.latest.at}）`,
    '',
    '金額は円。素体はみんトレの参考相場、買取は既存判定で採用可能な店の最高値。期待利益は両時点を実行時の同じマイ条件で再計算。候補欄は最終保存の日報での所属条件。',
    '除外の答え合わせは基準日より後の国内PSA10相場で判定。同じ日報、欠測、または値が同じでカード単位の再観測を確認できない場合は保留。',
    ''
  ];
  for (const saved of new Map([report.baseline, report.latest].map(s => [s.commit, s])).values()) {
    if (saved.missingInputs.length) lines.push(`${saved.date} の保存データにない入力 ${saved.missingInputs.join('、')}`, '');
  }
  for (const set of report.sets) {
    lines.push(`## ${set.label}`, '', set.source, '');
    const candidates = set.cards.filter(row => row.candidateNow === true).length;
    const unknown = set.cards.filter(row => row.candidateNow === null).length;
    lines.push(`${set.cards.length}枚中${candidates}枚が候補${unknown ? `（${unknown}枚は所属不明）` : ''}`, '');
    lines.push('| カード | 条件 | PSA10 | 素体 | 買取 | 期待利益 | 候補 | 除外後 |',
      '| --- | --- | ---: | ---: | ---: | ---: | --- | --- |');
    for (const row of set.cards) {
      const { before: b, after: a, delta } = row;
      const name = `${row.name} (${row.id})${row.source ? `・${row.source}` : ''}`;
      lines.push('| ' + [
        name, profiles.get(row.profile).reportName.replace('マイ条件・', ''),
        ...['psa10', 'raw', 'buyback'].map(key => movement(b?.[key]?.value, a?.[key]?.value, delta[key])),
        movement(b?.profit, a?.profit, delta.profit),
        row.candidateNow === true ? '○' : row.candidateNow === false ? '外' : '不明',
        verdictLabels[row.verdict] ?? '—'
      ].map(cell).join(' | ') + ' |');
    }
    lines.push('');
  }
  return lines.join('\n');
}

function main() {
  process.env.GIT_NO_LAZY_FETCH = '1';
  const { values } = parseArgs({ options: { base: { type: 'string' }, 'as-of': { type: 'string' }, ref: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('node work/build_review_table.js [--base YYYY-MM-DD] [--as-of YYYY-MM-DD] [--ref HEAD]');
    return;
  }
  const config = require('./review-sets.json');
  const report = build(config, { base: values.base, asOf: values['as-of'], ref: values.ref });
  const stem = `review-table-${report.base}-to-${report.asOf}`;
  fs.writeFileSync(path.join(__dirname, `${stem}.json`), JSON.stringify(report, null, 2) + '\n');
  const table = markdown(report);
  fs.writeFileSync(path.join(__dirname, `${stem}.md`), table);
  console.log(table);
}

if (require.main === module) main();
module.exports = { build, compare, markdown };
