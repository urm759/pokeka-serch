'use strict';
// 4-J AH: PSA10 rate by era (series) and card kind (Pokémon / Trainers), from the saved GemRate summary only.
// Display-only reference. It never feeds the profit calculation, caps, GO verdicts or search conditions.
// Card kind comes from the official type already saved in work/hareruya2_catalog.json ("{サポート}", "{炎}" ...);
// no new request is made. Cards whose kind is not known are left out rather than guessed.
const fs = require('node:fs'), path = require('node:path');

const FILE = 'data/psa10-rate-reference.json';
const MIN_CARDS = 5;          // a group needs at least this many cards to be shown
const LOW_MEDIAN = 0.75;      // groups below this median are flagged as "hard to get PSA10"

const POKEMON_TYPES = new Set(['無', '闘', '悪', '鋼', '超', '水', '草', '雷', '炎', 'ドラゴン', 'フェアリー', '妖']);
const TRAINER_TYPES = { サポート: 'サポート', グッズ: 'グッズ・どうぐ', ワザマシン: 'グッズ・どうぐ', スタジアム: 'スタジアム', トレーナー: 'トレーナーズ' };
// Fallback for names the shop catalog does not carry: Trainers' names reviewed by hand from the GemRate-matched cards (2026-12-07).
const HAND_TRAINERS = {
  サポート: ['Nの筋書き', 'Nの覚悟', 'かいじゅうマニア', 'かんこうきゃく', 'とりつかい', 'アセロラのいたずら', 'アセロラの予感', 'アロマなおねえさん',
    'イツキ', 'ウカッツ', 'エリカのおもてなし', 'エリカの招待', 'オニオン', 'オモダカ', 'オルティガ', 'カキツバタ', 'カスミカンナ', 'カブ', 'ガラルの仲間たち',
    'キバナ', 'クラウン', 'サイトウ', 'サカキのカリスマ', 'サカキの追放', 'サワロ', 'ジニア', 'ジムトレーナー', 'ジャッジマン', 'ジュジュベハチクマン',
    'スター団のしたっぱ', 'ソッドとシルディ', 'タケシのガッツ', 'トウコ', 'ドラセナ', 'ナツメの暗示', 'ナナミの手助け', 'ナンジャモ', 'ネズ', 'ネモ', 'ネルケ',
    'ハプウ', 'バーネット博士', 'フウロ', 'ブルーの探索', 'ペパー', 'ホミカ', 'ボタン', 'ボールガイ', 'ポピー', 'ポプラ', 'マクワ', 'マコモ',
    'マサキの解析', 'マサキの転送', 'マスタードいちげきのかた', 'マツリカ', 'マリィ', 'マリィシャイニーマリィ', 'ミツルの思いやり', 'ムサシとコジロウ', 'メイ',
    'メロン', 'ヤロー', 'ヤーコン', 'ユウリ', 'ライム', 'リーリエの全力', 'リーリエの決心', 'ルチア', 'ルチアのアピール', 'ルリナ', 'レッドの挑戦', 'ローズ',
    '冒険家の発見', '溶接工'],
  'グッズ・どうぐ': ['ぐんぐんシェイク', 'たべのこし', 'なかよしポフィン', 'ふうせん', '大きなふうせん', 'ふしぎなアメ', 'はげましのてがみ', 'エネルギーシール',
    'エレキジェネレーター', 'カウンターゲイン', 'ガチガチバンド', 'クイックボール', 'スナッチアーム', 'スーパーエネルギー回収', 'ドリームボール', 'ネストボール',
    'パワープロテイン', 'ポケモンいれかえ', 'ポケモンごっこ', 'メガシグナル', 'リベンジパンチ', '古びたひみつのコハク', 'ファイトゴング', '夜のタンカ'],
  スタジアム: ['ミステリーガーデン', 'ターフスタジアム', 'トレーニングコート', 'ボウルタウン', 'ルミナスメイズの森'],
};
const SERIES = { SM: 'SM（サン&ムーン）', S: 'S（ソード&シールド）', SV: 'SV（スカーレット&バイオレット）', M: 'M（メガ）' };

function series(setCode) {
  const s = String(setCode || '');
  if (/^SV/.test(s)) return 'SV';
  if (/^SM/.test(s)) return 'SM';
  if (/^S[0-9P]/.test(s)) return 'S';
  if (/^M[0-9CP]/.test(s)) return 'M';
  return null;
}
const parts = key => { const [set, num, name, rarity] = String(key || '').split('|'); return { set, num, name: name || '', rarity: rarity || '' }; };
function kindFromType(type) {
  if (POKEMON_TYPES.has(type)) return ['pokemon', 'ポケモン'];
  if (TRAINER_TYPES[type]) return ['trainer', TRAINER_TYPES[type]];
  return null; // energy and anything unexpected
}

// Kind lookup from the saved shop catalog: by card id first, then by the same card name.
function context(root) {
  const byId = new Map(), byName = new Map(), conflict = new Set();
  const file = path.join(root, 'work/hareruya2_catalog.json');
  const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const rows = Array.isArray(raw) ? raw : Object.values(raw.products || raw.cards || raw);
  for (const row of rows) {
    const m = String(row?.name || '').match(/^(.+?)\(([^)]*)\)\{([^}]*)\}/);
    const kind = m && kindFromType(m[3]);
    if (!kind) continue;
    if (row.cardId) byId.set(row.cardId, kind);
    const name = m[1];
    if (byName.has(name) && byName.get(name)[0] !== kind[0]) conflict.add(name);
    else byName.set(name, kind);
  }
  for (const name of conflict) byName.delete(name);
  for (const [sub, names] of Object.entries(HAND_TRAINERS)) for (const name of names) if (!byName.has(name)) byName.set(name, ['trainer', sub]);
  return { byId, byName };
}

function classify(card, ctx) {
  const { set, name, rarity } = parts(card.identityKey);
  const se = series(set);
  if (!se || !name) return null;
  if (/エネルギー$/.test(name)) return null; // energy cards are neither kind (some shops tag basic energy with its type)
  const kind = ctx.byId.get(card.id) || ctx.byName.get(name);
  return kind ? { series: se, kind: kind[0], sub: kind[1], rarity } : null;
}

const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = x => Math.round(x * 1000) / 1000;

function build(root = path.join(__dirname, '..')) {
  const summaryFile = path.join(root, 'data/gemrate-reference-summary.json');
  if (!fs.existsSync(summaryFile)) return null;
  const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'data/pokemon-cards.json'), 'utf8'));
  const ctx = context(root);
  const groups = new Map();
  const add = (key, ten, total) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push([ten, total]); };
  let used = 0, asOf = '';
  for (const [id, row] of Object.entries(summary.cards || {})) {
    const [identityKey, ten, total, date] = row;
    if (!(total > 0) || !(ten >= 0) || ten > total) continue;
    const c = classify({ id, identityKey }, ctx);
    if (!c) continue;
    used++; if (date > asOf) asOf = date;
    add(`${c.series}|${c.kind}|${c.rarity}`, ten, total);
    add(`${c.series}|${c.kind}|`, ten, total);
    add(`|${c.kind}|`, ten, total);
  }
  const stats = {};
  for (const [key, list] of [...groups.entries()].sort()) {
    if (list.length < MIN_CARDS) continue;
    const ten = list.reduce((a, r) => a + r[0], 0), total = list.reduce((a, r) => a + r[1], 0);
    stats[key] = [list.length, round(median(list.map(r => r[0] / r[1]))), round(ten / total), total];
  }
  const keys = Object.keys(stats), cards = {};
  for (const card of catalog) {
    const c = classify(card, ctx);
    if (!c) continue;
    const exact = `${c.series}|${c.kind}|${c.rarity}`, broad = `${c.series}|${c.kind}|`;
    const key = stats[exact] ? exact : stats[broad] ? broad : null;
    if (key) (cards[keys.indexOf(key)] = cards[keys.indexOf(key)] || []).push(card.id);
  }
  for (const k of Object.keys(cards)) cards[k] = cards[k].sort().join(',');
  return { version: 1, asOf, source: 'GemRate（保存済みの集計・新しい取得なし）', grader: 'PSA', usedCards: used,
    kindSource: '晴れる屋2の保存済みカタログのカード種類＋手で確認した名前', minCards: MIN_CARDS, lowMedian: LOW_MEDIAN, series: SERIES,
    fields: ['cards', 'median', 'pooled', 'graded'], groups: stats, groupKeys: keys, cards,
    rule: '表示のみの参考。計算・上限・GO・検索条件には使わない。種類が確かでないカードは表示しない。' };
}

function write(root = path.join(__dirname, '..')) {
  const value = build(root);
  if (!value) return null;
  const text = JSON.stringify(value), target = path.join(root, FILE);
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== text) { fs.writeFileSync(target + '.tmp', text); fs.renameSync(target + '.tmp', target); }
  return value;
}

// One card's group in a built reference: {label, cards, median, pooled, low}.
function lookup(ref, id) {
  if (!ref?.cards || !ref.groupKeys || !ref.groups) return null;
  for (const [index, ids] of Object.entries(ref.cards)) {
    if (!ids.split(',').includes(id)) continue;
    const key = ref.groupKeys[index], group = ref.groups[key];
    if (!group) return null;
    const [se, kind, rarity] = key.split('|'), [cards, med, pooled] = group;
    const label = [se, kind === 'trainer' ? 'トレーナーズ' : 'ポケモン', rarity].filter(Boolean).join('・');
    return { key, label, cards, median: med, pooled, low: med < ref.lowMedian };
  }
  return null;
}

module.exports = { FILE, MIN_CARDS, LOW_MEDIAN, series, classify, context, kindFromType, build, write, lookup };

if (require.main === module) {
  const v = write();
  console.log(v ? `psa10-rate-reference: ${v.usedCards} cards, ${v.groupKeys.length} groups` : 'no GemRate summary');
}
