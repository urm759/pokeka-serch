const assert = require("assert");
const fs = require("fs");
const path = require("path");

// Keep the site out of search engines. robots.txt would not work here (the site is not at the domain root),
// so each top-level page carries a robots meta tag in its <head>.
const root = path.join(__dirname, "..");
for (const page of ["index.html", "digest.html", "psa-market-trial.html", "docs/prototypes/search-settings.html"]) {
  const html = fs.readFileSync(path.join(root, page), "utf8");
  const head = html.slice(0, html.search(/<\/head>/i));
  assert.match(head, /<meta name="robots" content="noindex, nofollow" \/>/, page);
}
console.log("noindex pages tests passed");
