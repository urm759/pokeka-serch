'use strict';
// 12-17 利用者「全体相場を出たページで作ってグラフで推移を」→ market.html。
// 日報からのリンクで公開に含まれ、読むのは data/market-trend.json だけ（外への通信なし）であることを確かめる。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'market.html'), 'utf8');
const digest = fs.readFileSync(path.join(root, 'digest.html'), 'utf8');

assert.match(digest, /<a href="\.\/market\.html">推移のグラフを見る →<\/a>/);
assert.match(page, /<meta name="robots" content="noindex, nofollow" \/>/);
assert.match(page, /<a href="\.\/digest\.html">← 日報に戻る<\/a>/);
const fetches = [...page.matchAll(/fetch\(\s*'([^']+)'/g)].map(m => m[1]);
assert.deepEqual(fetches, ['./data/market-trend.json?ts=']);
assert.doesNotMatch(page, /https?:\/\//, 'no external requests');
assert.doesNotMatch(page, /--loss|#b3261e/, 'red is for loss warnings only');

const files = require('./build_pages_site.js').collectFiles(root);
const list = files instanceof Set ? [...files] : Array.isArray(files) ? files : Object.keys(files);
assert(list.includes('market.html'), 'market.html is published through the digest link');
assert(list.includes('data/market-trend.json'), 'its data file is published');

// 描き方が頼る記録の形（days[].periods[].groups.all.updatedMedianPct など）が今のデータにある。
const trend = JSON.parse(fs.readFileSync(path.join(root, 'data/market-trend.json'), 'utf8').replace(/^﻿/, ''));
const last = trend.days.at(-1);
assert(Number.isFinite(last.periods[0].groups.all.updatedMedianPct));
assert(Number.isFinite(last.periods[0].groups.all.upPct));
console.log('PASS market history page: linked from the digest, published, reads only market-trend.json');
