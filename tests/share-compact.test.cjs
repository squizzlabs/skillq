const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const slice = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
const source = [
  fs.readFileSync(path.join(root, 'js/share-skill-index.js'), 'utf8'),
  fs.readFileSync(path.join(root, 'js/share-implant-index.js'), 'utf8'),
  fs.readFileSync(path.join(root, 'js/codec.js'), 'utf8'),
  slice('function bytesToBase64Url(', 'async function encodeShareJumpClonesPayload('),
  slice('function encodeCompactSharePayload(', 'async function createCompactShareSignature('),
  slice('function getShareSkillInfo(', '// Compact share payload'),
  'function _getDogmaValue(typeInfo, attributeId) { const e = (typeInfo?.dogma_attributes || []).find((a) => Number(a.attribute_id) === Number(attributeId)); return e ? Number(e.value) : null; }',
  slice('const SHARE_STREAM_MARKER', 'const SHARE_LINK_MAX_AGE_SECONDS'),
  'this.ShareSnapshotCodec = ShareSnapshotCodec; this.SHARE_SKILL_INDEX = SHARE_SKILL_INDEX; this.SHARE_IMPLANT_SLOTS = SHARE_IMPLANT_SLOTS;'
].join('\n');

const types = JSON.parse(fs.readFileSync(path.join(root, 'data/types.json'), 'utf8'));
function context() {
  const window = {
    fflate: {
      deflateSync: (bytes) => new Uint8Array(zlib.deflateRawSync(bytes, { level: 9 })),
      inflateSync: (bytes) => new Uint8Array(zlib.inflateRawSync(bytes))
    }
  };
  const ctx = vm.createContext({ Buffer, Blob, Response, TextEncoder, TextDecoder, console, window,
    CompressionStream, DecompressionStream, SHARE_EMPTY_SKILLS_TOKEN: 'none',
    localTypeInfoCache: new Map(Object.entries(types)) });
  vm.runInContext(source, ctx);
  return ctx;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

test('skill and implant indexes have no duplicates', () => {
  const { SHARE_SKILL_INDEX, SHARE_IMPLANT_SLOTS } = context();
  assert.equal(new Set(SHARE_SKILL_INDEX).size, SHARE_SKILL_INDEX.length);
  assert.ok(SHARE_SKILL_INDEX.length > 500);
  const implants = SHARE_IMPLANT_SLOTS.lists.flat();
  assert.equal(new Set(implants).size, implants.length);
  assert.ok(implants.length > 800);
  for (let slot = 1; slot <= 10; slot += 1) {
    assert.ok(SHARE_IMPLANT_SLOTS.lists[slot].length <= 2 ** SHARE_IMPLANT_SLOTS.bits[slot], `slot ${slot} over capacity`);
  }
});

test('round trips every section', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const snapshot = {
    characterId: 1633218082,
    snapshotUnix: 1797000000,
    totalSP: 262123456,
    balanceCents: 987654321012,
    skills: [{ type_id: index[0], level: 5 }, { type_id: index[10], level: 0 }, { type_id: 99999999, level: 3 }],
    queue: [
      { type_id: index[3], level: 4, training_start: 1797000100, training_end: 1797100000 },
      { type_id: 99999999, level: 4, training_start: 0, training_end: 1797300000 },
      { type_id: index[3], level: 5, training_start: 0, training_end: 0 }
    ],
    clones: [
      { name: 'Jump Clone 1', locationId: 60003760, locationType: 'station', locationLabel: 'Jita', implantTypeIds: [10216, 99999998, 9899, 0] },
      { name: 'Hauler ✈', locationId: 1028750993915, locationType: 'structure', locationLabel: 'x', implantTypeIds: [] },
      { name: 'Jump Clone 3', locationLabel: 'Legacy cached label', implantTypeIds: [27191] }
    ],
    notes: 'Fly safe o7 — ünïcode'
  };
  const decoded = plain(ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload(snapshot)));
  assert.equal(decoded.characterId, snapshot.characterId);
  assert.equal(decoded.snapshotUnix, snapshot.snapshotUnix);
  assert.equal(decoded.totalSP, snapshot.totalSP);
  assert.equal(decoded.balanceCents, snapshot.balanceCents);
  assert.deepEqual(decoded.skills.sort((a, b) => a.type_id - b.type_id), plain(snapshot.skills).sort((a, b) => a.type_id - b.type_id));
  assert.deepEqual(decoded.queue, [
    { type_id: index[3], level: 4, training_start: 1797000100, training_end: 1797100000 },
    { type_id: 99999999, level: 4, training_start: 1797100000, training_end: 1797300000 },
    { type_id: index[3], level: 5, training_start: 1797300000, training_end: 0 }
  ]);
  assert.deepEqual(decoded.clones, [
    { name: 'Jump Clone 1', locationId: 60003760, locationType: 'station', implantTypeIds: [10216, 9899, 99999998] },
    { name: 'Hauler ✈', locationId: 1028750993915, locationType: 'structure', implantTypeIds: [] },
    { name: 'Jump Clone 3', locationLabel: 'Legacy cached label', implantTypeIds: [27191] }
  ]);
  assert.equal(decoded.notes, snapshot.notes);
});

test('queue durations survive any attributes, even wrong ones', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const queue = [
    { type_id: index[1], level: 3, training_start: 1797000000, training_end: 1797000500 },
    { type_id: index[2], level: 5, training_end: 1798000000 },
    { type_id: 99999999, level: 2, training_end: 1798000600 }
  ];
  for (const attributes of [undefined, [17, 17, 17, 17, 17], [40, 40, 40, 40, 40]]) {
    const snapshot = { characterId: 1, snapshotUnix: 1797000000, queue, attributes };
    const decoded = ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload(snapshot, ctx.getShareSkillInfo), ctx.getShareSkillInfo);
    assert.deepEqual(plain(decoded.queue.map((r) => r.training_end)), plain(queue.map((r) => r.training_end)));
  }
});

test('paused queue rows stay queue rows, not trained skills', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const snapshot = {
    characterId: 1,
    snapshotUnix: 1797000000,
    attributes: [20, 25, 25, 26, 30],
    skills: [{ type_id: index[4], level: 3 }],
    queue: [
      { type_id: index[4], level: 4, training_start: 0, training_end: 0 },
      { type_id: index[4], level: 5, training_start: 0, training_end: 0 }
    ]
  };
  const decoded = plain(ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload(snapshot, ctx.getShareSkillInfo), ctx.getShareSkillInfo));
  assert.deepEqual(decoded.skills, [{ type_id: index[4], level: 3 }]);
  assert.deepEqual(decoded.queue, [
    { type_id: index[4], level: 4, training_end: 0 },
    { type_id: index[4], level: 5, training_end: 0 }
  ]);
  // The shared page splits trained skills from queue rows on these properties.
  for (const row of decoded.queue) assert.ok(Object.prototype.hasOwnProperty.call(row, 'training_end'));
});

test('missing skill data never silently changes queue times', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const queue = [
    { type_id: index[1], level: 3, training_start: 1797000000, training_end: 1797000500 },
    { type_id: index[2], level: 5, training_end: 1797421990 }
  ];
  const snapshot = { characterId: 1, snapshotUnix: 1797000000, attributes: [20, 25, 25, 26, 30], queue };
  // Viewer could not load skill data: refuse rather than show wrong times.
  const predicted = ctx.encodeCompactSharePayload(snapshot, ctx.getShareSkillInfo);
  assert.throws(() => ctx.decodeCompactSharePayload(predicted, null), /Skill data/);
  assert.throws(() => ctx.decodeCompactSharePayload(predicted, () => null), /Skill data/);
  // Sharer could not load skill data: exact durations are stored instead.
  const exact = ctx.encodeCompactSharePayload(snapshot, () => null);
  for (const skillInfo of [null, ctx.getShareSkillInfo]) {
    const decoded = ctx.decodeCompactSharePayload(exact, skillInfo);
    assert.equal(decoded.attributes, undefined);
    assert.deepEqual(plain(decoded.queue.map((r) => r.training_end)), [1797000500, 1797421990]);
  }
});

test('queue rows round trip through every level case', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const skills = [{ type_id: index[0], level: 5 }, { type_id: index[1], level: 2 }, { type_id: index[2], level: 4 }];
  const queue = [
    { type_id: index[1], level: 4, training_start: 1797000000, training_end: 1797000100 }, // skips a level
    { type_id: index[1], level: 3, training_end: 1797000200 }, // goes back down
    { type_id: index[0], level: 5, training_end: 1797000300 }, // already at V
    { type_id: index[2], level: 5, training_end: 1797000400 }, // the usual +1
    { type_id: index[400], level: 1, training_end: 1797000500 }, // not injected
    { type_id: 99999999, level: 2, training_end: 1797000600 } // not in the list
  ];
  for (const withSkills of [true, false]) {
    const snapshot = { characterId: 1, snapshotUnix: 1797000000, queue, ...(withSkills ? { skills } : {}) };
    const decoded = plain(ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload(snapshot)));
    assert.deepEqual(decoded.queue.map((r) => [r.type_id, r.level, r.training_end]), queue.map((r) => [r.type_id, r.level, r.training_end]));
  }
});

test('jump clones with shared, unknown and overflow implants round trip', () => {
  const ctx = context();
  const slots = ctx.SHARE_IMPLANT_SLOTS;
  const s = (slot, i) => slots.lists[slot][i];
  const clones = [
    { name: 'Jump Clone 1', locationId: 60003760, locationType: 'station', implantTypeIds: [s(1, 0), s(6, 170), s(10, 5)] },
    { name: 'Jump Clone 2', locationId: 60003760, locationType: 'station', implantTypeIds: [s(1, 0), s(6, 3), s(10, 5)] }, // repeats
    { name: 'PvP', locationId: 60003793, locationType: 'station', implantTypeIds: [s(1, 1), 99999998, s(1, 2)] }, // unknown + 2 in one slot
    { name: 'Jump Clone 4', locationId: 60003793, locationType: 'station', implantTypeIds: [] }
  ];
  const decoded = plain(ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload({ characterId: 1, snapshotUnix: 1797000000, clones })));
  const sort = (ids) => [...ids].sort((a, b) => a - b);
  assert.deepEqual(decoded.clones.map((c) => c.name), clones.map((c) => c.name));
  assert.deepEqual(decoded.clones.map((c) => c.locationId), clones.map((c) => c.locationId));
  assert.deepEqual(decoded.clones.map((c) => sort(c.implantTypeIds)), clones.map((c) => sort(c.implantTypeIds)));
  // Without the slot lists every implant is stored by raw type ID.
  const raw = ctx.ShareSnapshotCodec.encode({ characterId: 1, snapshotUnix: 1797000000, clones }, ctx.SHARE_SKILL_INDEX, null, null);
  const back = plain(ctx.ShareSnapshotCodec.decode(raw, ctx.SHARE_SKILL_INDEX, null, slots));
  assert.deepEqual(back.clones.map((c) => sort(c.implantTypeIds)), clones.map((c) => sort(c.implantTypeIds)));
});

test('omitted sections stay omitted', () => {
  const ctx = context();
  const decoded = plain(ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload({ characterId: 7, snapshotUnix: 1797000000, totalSP: 5 })));
  assert.deepEqual(decoded, { characterId: 7, snapshotUnix: 1797000000, totalSP: 5 });
});

test('works without fflate and rejects garbage', () => {
  const ctx = context();
  ctx.window.fflate = undefined;
  const payload = ctx.encodeCompactSharePayload({ characterId: 7, snapshotUnix: 1797000000, skills: [{ type_id: ctx.SHARE_SKILL_INDEX[5], level: 2 }] });
  assert.equal(payload[0], '4');
  assert.equal(plain(ctx.decodeCompactSharePayload(payload)).skills[0].level, 2);
  assert.throws(() => ctx.decodeCompactSharePayload('rAAAA'));
  assert.throws(() => ctx.decodeCompactSharePayload('xAAAA'), /invalid/);
  // Format 4 has no end marker; the link's signature catches altered payloads.
});

test('real share is far shorter than the old format', async () => {
  const ctx = context();
  const original = fs.readFileSync(path.join(__dirname, 'fixtures/share-skills.txt'), 'utf8').trim();
  const records = await ctx.decodeShareSkillsPayload(original);
  const oldPayload = await ctx.encodeShareSkillsPayload(records);
  const timed = records.filter((r) => r.training_end != null);
  let boundary = timed[0]?.training_start || 0;
  const queue = timed.map((r, i) => {
    const end = i === 0 ? r.training_start + r.training_end : boundary + r.training_end;
    boundary = end;
    return { ...r, training_end: end };
  });
  const snapshot = {
    characterId: 1633218082,
    snapshotUnix: 1797000000,
    skills: records.filter((r) => r.training_end == null),
    queue
  };
  const noAttributes = ctx.encodeCompactSharePayload(snapshot);
  const decoded = ctx.decodeCompactSharePayload(noAttributes);
  assert.equal(decoded.skills.length + decoded.queue.length, records.length);
  assert.deepEqual(plain(decoded.queue.map((r) => r.training_end)), plain(queue.map((r) => r.training_end)));
  // Attributes that fit this queue's training rates.
  snapshot.attributes = [20, 25, 25, 26, 30];
  const payload = ctx.encodeCompactSharePayload(snapshot, ctx.getShareSkillInfo);
  const predicted = ctx.decodeCompactSharePayload(payload, ctx.getShareSkillInfo);
  assert.deepEqual(plain(predicted.queue.map((r) => r.training_end)), plain(queue.map((r) => r.training_end)));
  assert.ok(payload.length < noAttributes.length, `${payload.length} vs ${noAttributes.length}`);
  assert.ok(payload.length < oldPayload.length * 0.5, `${payload.length} vs ${oldPayload.length}`);
  console.log(`Skills+queue payload: ${oldPayload.length} -> ${payload.length} characters`);
});

test('old links still decode after skills are appended to the list', () => {
  const ctx = context();
  const full = [...ctx.SHARE_SKILL_INDEX];
  const encodeWith = (list, snapshot) => {
    const raw = ctx.ShareSnapshotCodec.encode(snapshot, list, null, null);
    return plain(ctx.ShareSnapshotCodec.decode(raw, full, null, null));
  };
  const queue = (rows) => rows.map(([type_id, level], i) => ({ type_id, level, training_start: i ? 0 : 1797000000, training_end: 1797000100 + i * 100 }));
  const cases = [
    // A skill the sharer's list did not have yet (raw-ID escape).
    { list: full.slice(0, full.length - 1), rows: [[full[full.length - 1], 1], [full[3], 2]], skills: [{ type_id: full[3], level: 1 }] },
    // Queue-only share crossing the 255-candidate boundary (1-byte vs 2-byte rows).
    { list: full.slice(0, 255), rows: [[full[10], 1], [full[200], 1]] },
    { list: full.slice(0, 254), rows: [[full[10], 1], [full[200], 1]] }
  ];
  for (const { list, rows, skills } of cases) {
    const snapshot = { characterId: 1, snapshotUnix: 1797000000, queue: queue(rows), ...(skills ? { skills } : {}) };
    const decoded = encodeWith(list, snapshot);
    assert.deepEqual(decoded.queue.map((r) => [r.type_id, r.level, r.training_end]), snapshot.queue.map((r) => [r.type_id, r.level, r.training_end]));
  }
  // A link made with a longer list than the viewer has asks for a reload.
  const longer = [...full, 99999990];
  const raw = ctx.ShareSnapshotCodec.encode({ characterId: 1, snapshotUnix: 1797000000, queue: queue([[full[1], 1]]) }, longer, null, null);
  assert.throws(() => ctx.ShareSnapshotCodec.decode(raw, full, null, null), /newer skill list/);
});

test('links made with the first compact format (version 2) still decode', () => {
  const ctx = context();
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/share-v2.json'), 'utf8'));
  const bytes = new Uint8Array(Buffer.from(fixture.bytes, 'base64'));
  assert.equal(bytes[0], 2);
  const decoded = plain(ctx.ShareSnapshotCodec.decode(bytes, ctx.SHARE_SKILL_INDEX, ctx.getShareSkillInfo, ctx.SHARE_IMPLANT_SLOTS));
  assert.deepEqual(decoded, fixture.decoded);
});

test('links made with format 3 still decode', () => {
  const ctx = context();
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/share-v3.json'), 'utf8'));
  const bytes = new Uint8Array(Buffer.from(fixture.bytes, 'base64'));
  assert.equal(bytes[0], 3);
  const decoded = plain(ctx.ShareSnapshotCodec.decode(bytes, ctx.SHARE_SKILL_INDEX, ctx.getShareSkillInfo, ctx.SHARE_IMPLANT_SLOTS));
  assert.deepEqual(decoded, fixture.decoded);
  // Format 3 links were 'r' (raw) payloads.
  const viaApp = plain(ctx.decodeCompactSharePayload(`r${ctx.bytesToBase64Url(bytes)}`, ctx.getShareSkillInfo));
  assert.deepEqual(viaApp, fixture.decoded);
});

test('format 4 round trips the real share exactly, far shorter than format 3', () => {
  const ctx = context();
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/share-v3.json'), 'utf8'));
  const snapshot = fixture.decoded;
  const payload = ctx.encodeCompactSharePayload(snapshot, ctx.getShareSkillInfo);
  const decoded = plain(ctx.decodeCompactSharePayload(payload, ctx.getShareSkillInfo));
  const sortClones = (clones) => clones.map((c) => ({ ...c, implantTypeIds: [...c.implantTypeIds].sort((a, b) => a - b) }));
  assert.deepEqual({ ...decoded, clones: sortClones(decoded.clones) }, { ...snapshot, clones: sortClones(snapshot.clones) });
  const v3Length = Math.ceil((Buffer.from(fixture.bytes, 'base64').length * 4) / 3) + 1;
  assert.ok(payload.length < v3Length * 0.8, `${payload.length} vs ${v3Length}`);
  console.log(`Real share payload: ${v3Length} -> ${payload.length} characters`);
});

test('format 4 keeps unusual values exactly', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const slots = ctx.SHARE_IMPLANT_SLOTS;
  const snapshot = {
    characterId: 2147483647,
    snapshotUnix: 1767225600,
    attributes: [5, 255, 41, 42, 10],
    totalSP: 0,
    balanceCents: 2 ** 53 - 1,
    skills: [{ type_id: index[0], level: 0 }, { type_id: index[index.length - 1], level: 5 }, { type_id: 99999999, level: 0 }, { type_id: 100000005, level: 5 }],
    queue: [
      // Repeat of the same skill, a level that skips ahead, an escape and a paused row.
      { type_id: index[0], level: 1, training_start: 1767225000, training_end: 1767226000 },
      { type_id: index[0], level: 2, training_end: 1767300000 },
      { type_id: index[0], level: 5, training_end: 1767400000 },
      { type_id: index[index.length - 1], level: 5, training_end: 1767500000 },
      { type_id: 123, level: 3, training_end: 0 }
    ],
    clones: [
      { name: 'Jump Clone 1', locationId: 1050000000000, locationType: 'structure', implantTypeIds: slots.lists.slice(1).map((list) => list[list.length - 1]) },
      { name: '', locationId: 1029000000000, locationType: 'structure', implantTypeIds: slots.lists.slice(1).map((list) => list[0]) },
      { name: 'Clone 3 🚀', locationId: 61000000, locationType: 'station', implantTypeIds: slots.lists.slice(1).map((list) => list[list.length - 1]) },
      { name: 'Jump Clone 4', locationLabel: 'Unknown location', implantTypeIds: [99999998, 99999997] }
    ],
    notes: ''
  };
  const raw = ctx.ShareSnapshotCodec.encode(snapshot, index, ctx.getShareSkillInfo, slots);
  const decoded = plain(ctx.ShareSnapshotCodec.decode(raw, index, ctx.getShareSkillInfo, slots));
  assert.equal(decoded.characterId, snapshot.characterId);
  assert.equal(decoded.balanceCents, snapshot.balanceCents);
  assert.equal(decoded.totalSP, 0);
  assert.equal(decoded.notes, '');
  assert.deepEqual(decoded.skills.sort((a, b) => a.type_id - b.type_id), plain(snapshot.skills).sort((a, b) => a.type_id - b.type_id));
  assert.deepEqual(decoded.queue.map((r) => [r.type_id, r.level, r.training_end]), snapshot.queue.map((r) => [r.type_id, r.level, r.training_end]));
  assert.deepEqual(decoded.clones.map((c) => c.name), ['Jump Clone 1', 'Jump Clone 2', 'Clone 3 🚀', 'Jump Clone 4']);
  assert.deepEqual(decoded.clones.map((c) => c.locationId ?? c.locationLabel), [1050000000000, 1029000000000, 61000000, 'Unknown location']);
  const sort = (ids) => [...ids].sort((a, b) => a - b);
  assert.deepEqual(decoded.clones.map((c) => sort(c.implantTypeIds)), snapshot.clones.map((c) => sort(c.implantTypeIds)));
});

test('format 4 clones read the same after the implant lists grow', () => {
  const ctx = context();
  const slots = ctx.SHARE_IMPLANT_SLOTS;
  const clones = [
    { name: 'Jump Clone 1', locationId: 60003760, locationType: 'station', implantTypeIds: [slots.lists[1][3], slots.lists[2][3], slots.lists[6][40]] },
    { name: 'Jump Clone 2', locationId: 60003760, locationType: 'station', implantTypeIds: [slots.lists[1][3], slots.lists[2][4]] }
  ];
  const raw = ctx.ShareSnapshotCodec.encode({ characterId: 1, snapshotUnix: 1797000000, clones }, ctx.SHARE_SKILL_INDEX, null, slots);
  // New implants appended to every slot, with type IDs right next to the old ones.
  const lists = slots.lists.map((list, slot) => (slot === 0 ? list : [...list, ...list.map((id) => id + 1)]));
  const grown = { bits: slots.bits, lists, versions: [...slots.versions, lists.map((list) => list.length)] };
  const decoded = plain(ctx.ShareSnapshotCodec.decode(raw, ctx.SHARE_SKILL_INDEX, null, grown));
  assert.deepEqual(decoded.clones.map((c) => c.implantTypeIds), clones.map((c) => c.implantTypeIds));
  // A link from a newer list than the viewer has asks for a reload.
  const newer = ctx.ShareSnapshotCodec.encode({ characterId: 1, snapshotUnix: 1797000000, clones }, ctx.SHARE_SKILL_INDEX, null, grown);
  assert.throws(() => ctx.ShareSnapshotCodec.decode(newer, ctx.SHARE_SKILL_INDEX, null, slots), /newer implant list/);
});

test('implant list versions match the lists', () => {
  const { SHARE_IMPLANT_SLOTS } = context();
  const { versions, lists } = SHARE_IMPLANT_SLOTS;
  assert.deepEqual(plain(versions[versions.length - 1]), plain(lists.map((list) => list.length)));
  for (let v = 1; v < versions.length; v += 1) {
    versions[v].forEach((length, slot) => assert.ok(length >= versions[v - 1][slot]));
  }
});

test('format 4 refuses to show queue times if skill ranks changed since the link was made', () => {
  const ctx = context();
  const index = ctx.SHARE_SKILL_INDEX;
  const queue = [
    { type_id: index[1], level: 3, training_start: 1797000000, training_end: 1797000500 },
    { type_id: index[2], level: 5, training_end: 1797421990 }
  ];
  const snapshot = { characterId: 1, snapshotUnix: 1797000000, attributes: [20, 25, 25, 26, 30], queue };
  const payload = ctx.encodeCompactSharePayload(snapshot, ctx.getShareSkillInfo);
  const changed = (typeId) => {
    const info = ctx.getShareSkillInfo(typeId);
    return Number(typeId) === index[2] ? { ...info, rank: info.rank + 1 } : info;
  };
  assert.throws(() => ctx.decodeCompactSharePayload(payload, changed), /older skill data/);
  assert.deepEqual(plain(ctx.decodeCompactSharePayload(payload, ctx.getShareSkillInfo).queue.map((r) => r.training_end)), [1797000500, 1797421990]);
});

test('format 4 never cuts text silently', () => {
  const ctx = context();
  const clones = [{ name: 'Jump Clone 1', locationLabel: '🚀'.repeat(200), implantTypeIds: [] }];
  const decoded = plain(ctx.decodeCompactSharePayload(ctx.encodeCompactSharePayload({ characterId: 1, snapshotUnix: 1797000000, clones, notes: 'ü'.repeat(10000) })));
  assert.equal(decoded.clones[0].locationLabel, '🚀'.repeat(200));
  assert.equal(decoded.notes, 'ü'.repeat(10000));
});

test('format 4 links open from the home page; other home page hashes do not', () => {
  const ctx = vm.createContext({});
  vm.runInContext(`${slice('const SHARE_STREAM_MARKER', 'const SHARE_LINK_MAX_AGE_SECONDS')}\n${slice('function isHomeShareLink(', 'function parseRoute(')}\nthis.isHomeShareLink = isHomeShareLink;`, ctx);
  assert.equal(ctx.isHomeShareLink('/', '#47iFzNp2aoAWMD-5ikIGQVz4UQs'), true);
  for (const [path, hash] of [['/', ''], ['/', '#abc'], ['/', '#4short'], ['/', '#rAAAAAAAAAAAA'], ['/s', '#47iFzNp2aoAWMD-5ik'], ['/', '#47iFzNp2ao AWMD']]) {
    assert.equal(ctx.isHomeShareLink(path, hash), false, `${path}${hash}`);
  }
});

test('forum links show only the character name', () => {
  const ctx = vm.createContext({});
  vm.runInContext(`${slice('function formatShareLinkForForums(', 'let toastHideTimer')}\nthis.f = formatShareLinkForForums;`, ctx);
  assert.equal(ctx.f('Megan Pilot', 'https://skillq.net#4abc'), '[Megan Pilot – SkillQ](https://skillq.net#4abc)');
  assert.equal(ctx.f('', 'https://skillq.net#4abc'), '[Character – SkillQ](https://skillq.net#4abc)');
  assert.equal(ctx.f('a[b]', 'u'), '[a\\[b\\] – SkillQ](u)');
});
