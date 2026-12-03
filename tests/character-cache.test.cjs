const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync(require('node:path').join(__dirname, '../js/app.js'), 'utf8');
const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
const source = between('async function loadCharacterSummariesFromCache(', 'function initBackgroundRefresh(')
  + between('function pickCurrentOrNextOverviewQueueEntry(', 'async function fetchWalletRows(')
  + between('function shouldRerenderCurrentRouteForKey(', 'function scheduleRouteRerender(')
  + between('async function fetchCharacterCommonData(', 'async function fetchSkillsOverview(')
  + between('async function refreshCharacterPageInBackground(', 'async function initLayoutMode(');
const now = Date.now();
const row = (name, start, end) => ({ typeName: name, level: 5,
  startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString(), hasTrainingBooster: true });
function context(queue) {
  const records = {
    'summary:1': { training: { typeName: 'Old summary' } },
    'common:1': { character: { character_id: '1', name: 'Pilot', balance: 123 },
      training: { typeName: 'Old common' }, updatedAt: now },
    'overview:1': { queue, skills: [], totalSP: 456, updatedAt: now }
  };
  const reads = [];
  const ctx = vm.createContext({ Date, console, ESI_BASE: 'https://example.test',
    window: { esi: { whoami: { name: 'Pilot' } }, location: { pathname: '/' } },
    LAST_BACKGROUND_REFRESH_KEY: 'meta', parseRoute: () => ({ name: 'home' }),
    cacheGetCharacterData: async key => { reads.push(key); return structuredClone(records[key]); } });
  vm.runInContext(source, ctx);
  return { ctx, reads };
}
for (const queue of [
  [row('Sovereignty', now - 1000, now + 100000)],
  [row('Finished', now - 10000, now - 5000), row('Next', now - 5000, now + 100000)],
  [],
  [{ typeName: 'Paused', level: 5, startDate: null, endDate: null }]
]) {
  test(`dashboard and character share training for ${queue[0]?.typeName || 'empty'} queue`, async () => {
    const { ctx, reads } = context(queue);
    const [summary] = await ctx.loadCharacterSummariesFromCache([{ character_id: 1, name: 'Pilot' }]);
    for (const tab of ['overview', 'wallet']) {
      const page = await ctx.loadCharacterPageDataFromCache('1', tab);
      assert.equal(JSON.stringify(summary.training), JSON.stringify(page.training));
      assert.equal(summary.character.balance, page.character.balance);
    }
    assert.equal(summary.character.skillPoints, 456);
    assert.ok(!reads.includes('summary:1'));
    if (!queue.length || queue[0].typeName === 'Paused') assert.equal(summary.training.typeName, null);
  });
}
test('shared cache changes redraw the dashboard', () => {
  const { ctx } = context([]);
  assert.equal(ctx.shouldRerenderCurrentRouteForKey('overview:1'), true);
  assert.equal(ctx.shouldRerenderCurrentRouteForKey('common:1'), true);
  assert.equal(ctx.shouldRerenderCurrentRouteForKey('wallet:1'), false);
});
test('character details do not fetch or store another copy of skill data', async () => {
  const { ctx } = context([]);
  const urls = [];
  ctx.fetchLatestCharacterAuthJson = async url => { urls.push(url); return url.endsWith('/wallet') ? 123 : { name: 'Pilot' }; };
  ctx.fetchLatestCharacterJson = async () => [];
  ctx.findCurrentCorporationHistoryEntry = () => null;
  const common = await ctx.fetchCharacterCommonData('1');
  assert.deepEqual(urls, ['https://example.test/characters/1', 'https://example.test/characters/1/wallet']);
  assert.equal(Object.hasOwn(common, 'training'), false);
});

test('refreshes each shared record once and only fetches the requested tab data', async () => {
  for (const tab of [undefined, 'overview', 'wallet', 'train', 'clones']) {
    const { ctx } = context([]);
    const fetched = [];
    const written = [];
    ctx.getTrainCacheKey = id => `train:${id}`;
    ctx.shouldRefreshCharacterData = async () => true;
    ctx.cacheSetCharacterData = async key => { written.push(key); return true; };
    ctx.handleCharacterRefreshTokenError = async () => false;
    for (const [fn, key] of [['fetchCharacterCommonData', 'common'], ['fetchSkillsOverview', 'overview'],
      ['fetchWalletRows', 'wallet'], ['fetchTrainingSuggestions', 'train']]) {
      ctx[fn] = async () => { fetched.push(key); return key === 'wallet' ? [] : {}; };
    }
    await ctx.refreshCharacterPageInBackground('1', tab);
    const expected = ['common', 'overview'];
    if (tab == null || tab === 'wallet') expected.push('wallet');
    if (tab == null || tab === 'train' || tab === 'clones') expected.push('train');
    assert.deepEqual(fetched.sort(), expected.sort());
    assert.deepEqual(written.sort(), expected.map(key => `${key}:1`).sort());
    fetched.length = 0;
    ctx.shouldRefreshCharacterData = async () => false;
    await ctx.refreshCharacterPageInBackground('1', tab);
    assert.deepEqual(fetched, []);
  }
});
