const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function links(cards) {
  const byId = new Map();
  for (const { id, cardrushUrl } of cards) {
    if (!id || byId.has(id)) throw new Error('Missing or duplicate card ID');
    byId.set(id, cardrushUrl || null);
  }
  return byId;
}

function countLinkChanges(beforeCards, publishedCards) {
  const before = links(beforeCards);
  const published = links(publishedCards);
  const counts = { added: 0, removed: 0, replaced: 0 };
  for (const [id, url] of published) {
    if (!url) continue;
    const previous = before.get(id);
    if (!previous) counts.added++;
    else if (previous !== url) counts.replaced++;
  }
  for (const [id, url] of before) if (url && !published.get(id)) counts.removed++;
  return counts;
}

function report(cwd, pushOutput, publishedCommit, summaryFile = process.env.GITHUB_STEP_SUMMARY) {
  const git = args => execFileSync('git', args, {cwd, encoding:'utf8', maxBuffer:64*1024*1024}).trim();
  // The successful push reports the actual previous main, which may be a
  // merge's second parent or an ancestor that is neither immediate parent.
  const update = /^ \tHEAD:refs\/heads\/main\t([a-f0-9]+)\.\.([a-f0-9]+)\r?$/m.exec(pushOutput);
  const upToDate = /^=\tHEAD:refs\/heads\/main\t\[up to date\]\r?$/m.test(pushOutput);
  if (!upToDate && (!update || !publishedCommit.startsWith(update[2]))) {
    throw new Error('Successful push did not identify the previous main');
  }
  const previousMain = upToDate ? publishedCommit : git(['rev-parse', '--verify', `${update[1]}^{commit}`]);
  const read = sha => JSON.parse(git(['show', `${sha}:data/pokemon-cards.json`]));
  const counts = countLinkChanges(read(previousMain), read(publishedCommit));
  if (summaryFile) {
    fs.appendFileSync(summaryFile, `### カードラッシュのリンク差分（main への保存確定）\n\n新規 **${counts.added}** 件、削除 **${counts.removed}** 件、差し替え **${counts.replaced}** 件。\n\n比較した版 \`${previousMain}\` → \`${publishedCommit}\`\n`);
  }
  console.log(JSON.stringify({cardrushPublication:{previousMain,publishedCommit,...counts}}));
}

module.exports = {countLinkChanges, report};
