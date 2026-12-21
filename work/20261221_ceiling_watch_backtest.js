// Reproduce the answer check from local saved observations and local Git objects only.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { load, rowNear, signalsFor, shift, GEMRATE_FILE, RULE, SIGNALS } = require('./ceiling_watch');

const root = path.join(__dirname, '..');
const until = Date.parse('2026-12-21T02:06:03.460Z');
const report = path.join(root, 'analysis/ceiling-watch-backtest-20261221.md');
const endOfDay = date => Date.parse(`${date}T23:59:59.999+09:00`);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: 16 * 1024 * 1024 }).trim();

function snapshots(file) {
  const log = git('log', '--first-parent', '--format=%H %cI', 'HEAD', '--', file);
  return log.split('\n').filter(Boolean).map(line => {
    const [commit, time] = line.split(' ');
    return { at: Date.parse(time), commit };
  }).sort((a, b) => a.at - b.at).filter(entry => entry.at <= until)
    .map(entry => ({ ...entry, value: JSON.parse(git('show', `${entry.commit}:${file}`)) }));
}

function coverage() {
  return Object.fromEntries(SIGNALS.map(signal => [signal, { judged: 0, true: 0 }]));
}

function tally(sums, detail) {
  for (const [key, { value }] of Object.entries(detail)) {
    if (value !== null) sums[key].judged++;
    if (value === true) sums[key].true++;
  }
}

function group() { return { count: 0, cards: new Set(), dates: new Set(), outcomes: { 30: [], 60: [] } }; }

function record(group, rows, { id, date, price }, through) {
  group.count++;
  group.cards.add(id);
  group.dates.add(date);
  for (const [days, outcomes] of Object.entries(group.outcomes)) {
    const end = shift(date, Number(days));
    if (end > through) continue;
    const last = rowNear(rows, end, 3);
    if (!last) continue;
    let low = last[2];
    for (const [day, , value] of rows) if (day > date && day <= end) low = Math.min(low, value);
    outcomes.push({ id, date, fall10: low * 100 <= price * 90, fall15: low * 100 <= price * 85,
      change: (last[2] - price) * 100 / price });
  }
}

function stats(outcomes) {
  if (!outcomes.length) return ['0（0枚・0日）', '—', '—', '—'];
  const n = outcomes.length, sorted = outcomes.map(row => row.change).sort((a, b) => a - b);
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  const share = key => (outcomes.filter(row => row[key]).length * 100 / n).toFixed(1) + '%';
  const cards = new Set(outcomes.map(row => row.id)).size, dates = new Set(outcomes.map(row => row.date)).size;
  return [`${n}（${cards}枚・${dates}日）`, share('fall10'), share('fall15'), median.toFixed(1) + '%'];
}

function table(marked, baseline) {
  const lines = [];
  for (const days of [30, 60]) {
    for (const [name, sample] of [['天井の印', marked], ['上昇のみ', baseline]]) {
      lines.push(`| ${days}日 | ${name} | ${sample.count} | ${sample.cards.size} | ${sample.dates.size} | ${stats(sample.outcomes[days]).join(' | ')} |`);
    }
  }
  const share = (group, days, key) => group.outcomes[days].filter(row => row[key]).length / group.outcomes[days].length;
  const outcome = days => {
    if (!marked.outcomes[days].length || !baseline.outcomes[days].length) return `${days}日は比較できない`;
    const thresholds = ['fall10', 'fall15'].filter(key => share(marked, days, key) > share(baseline, days, key)).length;
    return thresholds === 2 ? `${days}日は両方の下落率で上昇のみを上回った`
      : thresholds === 1 ? `${days}日は片方の下落率だけで上昇のみを上回った`
      : `${days}日は上昇のみを上回らなかった`;
  };
  return { summary: `${outcome(30)}。${outcome(60)}。`, lines,
    markdown: `| 期間 | 群 | 判定件数 | カード数 | 開始日数 | 追跡件数（カード数・開始日数） | 10%以上下落 | 15%以上下落 | 期末変化中央値 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${lines.join('\n')}` };
}

function main() {
  const input = load(root, until), pops = snapshots(GEMRATE_FILE);
  const { market } = input;
  const from = shift(input.dates.slice().sort()[0], RULE.priceWindowDays - 1), through = input.asOf;
  const marked = group(), baseline = group(), historical = coverage(), today = coverage(), examples = [];
  const firstMarks = new Map(), firstRises = new Map();
  const outcomes = new Map([...input.cards].map(([id, rows]) =>
    [id, rows.filter(row => !market.frozenPoint(row[0], row[10]?.[0]))]));
  const frozenDays = [], daily = [];
  for (let date = from; date <= through; date = shift(date, 1)) {
    const at = Math.min(endOfDay(date), until);
    const frozen = Boolean(market.frozenAt(at));
    if (frozen) frozenDays.push(date);
    const gemrate = date === through ? input.gemrate : pops.findLast(snapshot => snapshot.at <= at)?.value;
    const evidence = { ...input, gemrate, frozen };
    let rises = 0, marks = 0;
    for (const [id, rows] of input.cards) {
      const signals = signalsFor(id, rows, evidence, date);
      if (date === through) {
        tally(today, signals.detail);
        if (signals.marked) examples.push({ id, name: input.catalog.get(id)?.name, ...signals });
      }
      if (!signals.detail.rise.value) continue;
      tally(historical, signals.detail);
      rises++;
      if (signals.marked) marks++;
      const observation = { id, date, price: signals.now[2] };
      const first = signals.marked ? firstMarks : firstRises;
      if (!first.has(id)) first.set(id, observation);
      record(signals.marked ? marked : baseline, outcomes.get(id), observation, through);
    }
    daily.push(`| ${date} | ${rises} | ${marks} |`);
  }
  const onceMarked = group(), onceBaseline = group();
  for (const [id, observation] of firstMarks) record(onceMarked, outcomes.get(id), observation, through);
  for (const [id, observation] of firstRises) {
    if (!firstMarks.has(id)) record(onceBaseline, outcomes.get(id), observation, through);
  }
  const cardDays = table(marked, baseline), onePerCard = table(onceMarked, onceBaseline);
  const jst = at => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium' }).format(at);
  const spans = market.periods.map(({ first, last, end }) =>
    `${jst(first)}〜${jst(last)}（次の別ハッシュ ${Number.isFinite(end) ? jst(end) : '未観測'}）`).join('、');
  const text = `# 天井の印の答え合わせ（2026-12-21）

## カード日単位

${cardDays.summary}

${cardDays.markdown}

## 1カード1観測

${onePerCard.summary}

${onePerCard.markdown}

## 集計方法

- ${from}〜${through}の各日を再現。相場の保存開始から91日目以降を対象とし、カードごとの判定には本番と同じ60日以上の履歴を要求した。「上昇のみ」は必須の上昇条件を満たし、追加シグナルが3つ未満の日。
- 1カード1観測では、印が一度でも付いたカードは最初に印が付いた日を採用。期間中に印が一度も付かなかったカードは、最初に上昇条件を満たした日を採用。各カードの割り当て先は1群のみ。全期間の結果で群を分ける事後比較のため、各群の下落率にはこの群分けの影響が含まれる。
- 下落率は判定日のPSA10価格から期間内の観測安値への変化。中央値は判定日の価格から期末の価格（期末以前3日以内の直近観測）への変化。観測安値と期末価格からも凍結中の観測を除いた。対象期間全体が保存範囲内に収まり、期末の観測がある組だけを分母にした。
- GemRateは判定時点までに公開されたローカルGit上のスナップショットと観測日を使用。買取は同日の国内PSA10と時差6時間以内の提示日確認済みデータを同じ店で比較し、各店の比率低下幅の中央値が5ポイント以上なら成立。取引減少は比較元に取引があり、同じ比較期間内にPSA10価格が上がった場合を対象とした。
- 受領記録の同一ハッシュが24時間以上続いた区間は最初の受領から次の別ハッシュ受領までを凍結とした（JST、${spans || '該当なし'}）。判定時点が該当した日は${frozenDays.join('、') || 'なし'}。出品・取引は比較のどちらかが凍結中なら判定不可。14日の値幅は同一ハッシュを翌日以降も再取得した観測を含めず、更新由来の観測を8日以上要求した。
- ハッシュ受領記録がない日は、200枚以上の同一カード集合で価格・件数列がすべて前日と一致した日のみ複製と判定した。該当日は${[...market.copiedDays].sort().join('、') || 'なし'}。保存間隔より細かい停止や時刻の分からない個別の古値は判別できない。
- 日次の重複と観測欠損があり、保有期間147日の結果はこの集計からは評価できない。

## シグナルの観測数

「判定可」は真と偽の合計。過去欄は上昇を満たした延べ件数、12月21日欄は相場履歴に載る全カードが対象。

| シグナル | 過去 判定可 | 過去 真 | 12月21日 判定可 | 12月21日 真 |
| --- | ---: | ---: | ---: | ---: |
${SIGNALS.map(key => `| ${key} | ${historical[key].judged} | ${historical[key].true} | ${today[key].judged} | ${today[key].true} |`).join('\n')}

## 日別判定数

| 日付 | 上昇条件成立 | 天井の印 |
| --- | ---: | ---: |
${daily.join('\n')}
`;
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.writeFileSync(report, text);
  examples.sort((a, b) => b.count - a.count || b.detail.rise.pct - a.detail.rise.pct || a.id.localeCompare(b.id));
  console.log(JSON.stringify({ from, through, frozenDays, today, todayMarks: examples.length, examples: examples.slice(0, 3),
    cardDays: cardDays.lines, onePerCard: onePerCard.lines }));
}

main();
