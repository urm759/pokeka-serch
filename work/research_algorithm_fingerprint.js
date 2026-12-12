const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Storage-only adapters are spelled out so any other change still invalidates
// the existing shadow research algorithm fingerprint.
const HISTORY_IMPORT = "const { readHistory } = require('./history_partitions');\n";
const FINGERPRINT = "  const algorithmHash=require('./research_algorithm_fingerprint').at(__dirname);";
const ORIGINAL_FINGERPRINT = [
  "  const algorithmHash=crypto.createHash('sha256').update([__filename,path.join(__dirname,'research_evidence_gate.js')]",
  "    .map(f=>fs.readFileSync(f,'utf8').replace(/\\r\\n/g,'\\n')).join('\\n')).digest('hex');"
].join('\n');

function at(dir) {
  const source = file => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const model = source('supply_demand_validation.js').replace(HISTORY_IMPORT,'')
    .replace("readHistory(root, 'work/buyback-price-observations.json')","read(root,'work/buyback-price-observations.json')")
    .replace(FINGERPRINT, ORIGINAL_FINGERPRINT);
  const gate = source('research_evidence_gate.js').replace(HISTORY_IMPORT,'')
    .replace("readHistory(root, 'work/buyback-price-observations.json')","read(root, 'work/buyback-price-observations.json')");
  return createHash('sha256').update(model + '\n' + gate).digest('hex');
}
module.exports = {at};
