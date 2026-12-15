const fs = require('node:fs');
const path = require('node:path');

function updateShareSkillIndex(typesFile, indexFile) {
  const types = JSON.parse(fs.readFileSync(typesFile, 'utf8'));
  const source = fs.readFileSync(indexFile, 'utf8');
  const pattern = /(const SHARE_SKILL_INDEX = Object\.freeze\(\[)([\s\d,]*)(\]\);)/;
  const match = source.match(pattern);
  if (!match) throw new Error('Cannot parse SHARE_SKILL_INDEX; refusing to rewrite it');
  const existing = JSON.parse(`[${match[2]}]`);
  const validId = (id) => Number.isSafeInteger(id) && id > 0;
  if (!existing.every(validId) || new Set(existing).size !== existing.length) {
    throw new Error('Invalid or duplicate existing skill IDs');
  }
  // types.json is the SDE skill catalog, including unpublished skills.
  const ids = Object.values(types).map((type) => type.type_id);
  if (!ids.length || !ids.every(validId)) throw new Error('Invalid or empty skill catalog');
  const known = new Set(existing);
  const additions = [...new Set(ids)].filter((id) => !known.has(id)).sort((a, b) => a - b);
  if (!additions.length) return 0;
  const rows = [];
  for (let i = 0; i < additions.length; i += 12) {
    rows.push(`\t${additions.slice(i, i + 12).join(', ')}`);
  }
  // Preserve the entire existing prefix, even if skills disappear from the SDE.
  const body = `${match[2].trimEnd()}${existing.length ? ',' : ''}\n${rows.join(',\n')}\n`;
  fs.writeFileSync(indexFile, source.replace(pattern, (_, start, old, end) => start + body + end));
  return additions.length;
}

if (require.main === module) {
  const count = updateShareSkillIndex(
    path.join(__dirname, 'types.json'),
    path.join(__dirname, '../js/share-skill-index.js')
  );
  console.log(`Appended ${count} skill IDs to the share index.`);
}

module.exports = { updateShareSkillIndex };
