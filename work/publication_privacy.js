const fs = require('node:fs');

// Match both literal paths and Windows backslashes escaped in JSON.
const localPath = /(?:[a-z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)/i;
const ownerMail = /(?<![\w.%+-])(?:polaris_ursa_minor7|polar|(?:\d+\+)?urm759)(?:@|%40)[a-z0-9.-]+\.[a-z]{2,}\b/i;

function privateContent(text) {
  if (localPath.test(text)) return 'local absolute path';
  if (ownerMail.test(text)) return 'owner email address';
  return null;
}

function redact(text) {
  return text
    .replace(new RegExp(localPath.source + '[^\\r\\n)"<>]*', 'gi'), '[local path]')
    .replace(new RegExp(ownerMail.source, 'gi'), '[local account]');
}

function scrubJson(text) {
  if (!privateContent(text)) return text;
  return text.replace(/"(?:[^"\\]|\\.)*"/g, token => {
    const value = JSON.parse(token);
    return privateContent(value) ? JSON.stringify(redact(value)) : token;
  });
}

const publicJson = value => scrubJson(JSON.stringify(value));

if (require.main === module) {
  const file = process.argv[2];
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  fs.writeFileSync(file, scrubJson(text), 'utf8');
}

module.exports = { privateContent, redact, publicJson };
