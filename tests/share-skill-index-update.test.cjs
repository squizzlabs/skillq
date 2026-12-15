const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { updateShareSkillIndex } = require('../data/update_share_skill_index.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'share-index-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const types = path.join(dir, 'types.json');
  const index = path.join(dir, 'index.js');
  fs.writeFileSync(index, '// Keep this comment\nconst SHARE_SKILL_INDEX = Object.freeze([\n\t30, 10, 99\n]);\n');
  return { types, index };
}

test('appends new skills in deterministic order, retaining old positions and removed skills', (t) => {
  const { types, index } = fixture(t);
  fs.writeFileSync(types, JSON.stringify({
    30: { type_id: 30 }, 20: { type_id: 20, published: false }, 5: { type_id: 5 }
  }));
  assert.equal(updateShareSkillIndex(types, index), 2);
  const source = fs.readFileSync(index, 'utf8');
  assert.ok(source.startsWith('// Keep this comment\n'));
  assert.deepEqual(Array.from(vm.runInNewContext(source + '\nSHARE_SKILL_INDEX')), [30, 10, 99, 5, 20]);
  assert.equal(updateShareSkillIndex(types, index), 0);
  assert.equal(fs.readFileSync(index, 'utf8'), source);
});

test('rejects invalid catalogs without modifying the index', (t) => {
  const { types, index } = fixture(t);
  const source = fs.readFileSync(index, 'utf8');
  for (const catalog of [{}, { bad: { type_id: '5' } }, { bad: { type_id: -1 } }]) {
    fs.writeFileSync(types, JSON.stringify(catalog));
    assert.throws(() => updateShareSkillIndex(types, index), /skill catalog/);
    assert.equal(fs.readFileSync(index, 'utf8'), source);
  }
});

test('rejects malformed or duplicate existing indexes without rewriting them', (t) => {
  const { types, index } = fixture(t);
  fs.writeFileSync(types, JSON.stringify({ 5: { type_id: 5 } }));
  for (const source of ['unexpected format', 'const SHARE_SKILL_INDEX = Object.freeze([10, 10]);']) {
    fs.writeFileSync(index, source);
    assert.throws(() => updateShareSkillIndex(types, index));
    assert.equal(fs.readFileSync(index, 'utf8'), source);
  }
});

test('SDE updater only appends skills when the SDE version changes', (t) => {
  const { types, index } = fixture(t);
  const root = path.dirname(types);
  const data = path.join(root, 'data');
  fs.mkdirSync(path.join(data, 'type-shards'), { recursive: true });
  fs.mkdirSync(path.join(root, 'js'));
  for (const file of ['update_sde_jsonl.sh', 'update_share_skill_index.cjs']) {
    fs.copyFileSync(path.join(__dirname, '../data', file), path.join(data, file));
  }
  const output = path.join(root, 'js/share-skill-index.js');
  fs.copyFileSync(index, output);
  fs.writeFileSync(path.join(data, 'latest.json'), '{"buildNumber":1}\n');
  fs.writeFileSync(path.join(data, 'groups.json'), '{"1":{"category_id":16}}');
  fs.writeFileSync(path.join(data, 'types.json'), '{"5":{"type_id":5}}');
  for (const file of ['items.json', 'masteries.json', ...Array.from({ length: 16 }, (_, i) => `type-shards/${i}.json`)]) {
    fs.writeFileSync(path.join(data, file), '{}');
  }
  const env = { ...process.env, FORCE_REBUILD: '0',
    REMOTE_LATEST_URL: `file://${data}/latest.json`, SDE_ZIP_URL: 'file:///nonexistent-sde-test.zip' };
  const run = () => execFileSync('bash', [path.join(data, 'update_sde_jsonl.sh')], { env, encoding: 'utf8' });
  const original = fs.readFileSync(output, 'utf8');
  assert.match(run(), /no update required/);
  assert.equal(fs.readFileSync(output, 'utf8'), original);

  const archive = path.join(root, 'archive');
  fs.mkdirSync(archive);
  fs.writeFileSync(path.join(archive, 'groups.jsonl'), '{"_key":1,"categoryID":16,"name":{"en":"Skills"}}\n');
  fs.writeFileSync(path.join(archive, 'types.jsonl'), '{"_key":5,"groupID":1,"published":true,"name":{"en":"New skill"}}\n');
  fs.writeFileSync(path.join(archive, 'certificates.jsonl'), '');
  fs.writeFileSync(path.join(archive, 'typeDogma.jsonl'), '');
  const zipFile = path.join(root, 'sde.zip');
  execFileSync('zip', ['-q', zipFile, 'groups.jsonl', 'types.jsonl', 'certificates.jsonl', 'typeDogma.jsonl'], { cwd: archive });
  env.SDE_ZIP_URL = `file://${zipFile}`;
  env.FORCE_REBUILD = '1';
  assert.doesNotMatch(run(), /Appended/);
  assert.equal(fs.readFileSync(output, 'utf8'), original);

  const remote = path.join(root, 'remote.json');
  fs.writeFileSync(remote, '{"buildNumber":2}\n');
  env.REMOTE_LATEST_URL = `file://${remote}`;
  env.FORCE_REBUILD = '0';
  assert.match(run(), /Appended 1 skill IDs/);
  assert.deepEqual(Array.from(vm.runInNewContext(fs.readFileSync(output, 'utf8') + '\nSHARE_SKILL_INDEX')), [30, 10, 99, 5]);
  assert.match(run(), /no update required/);
});
