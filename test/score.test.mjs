import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler, matchFromPath, parseIntent, toUpdateParams } from '../infra/lambda/index.mjs';
import { memoryStore } from '../infra/dev-server.mjs';

const env = { API_TOKEN: 'k', ORIGIN_SECRET: 'o' };
function client(e = env) {
  const h = makeHandler(memoryStore(), e);
  return async (method, body, headers = {}, path = '/live/api/score/main') => {
    const r = await h({ rawPath: path, requestContext: { http: { method } },
      headers: { 'x-origin-secret': 'o', 'x-api-key': 'k', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.statusCode, cache: r.headers['cache-control'], ...JSON.parse(r.body) };
  };
}
const add = (team, delta) => ({ action: 'add', team, delta });

test('concurrent scorekeepers do not lose points', async () => {
  const c = client();
  await Promise.all(Array.from({ length: 50 }, (_, i) => c('POST', add(i % 2 ? 'home' : 'away', 1))));
  const s = await c('GET');
  assert.deepEqual([s.home, s.away, s.version], [25, 25, 50]);
});
test('score never goes below zero', async () => {
  const c = client();
  assert.equal((await c('POST', add('home', -1))).status, 409);
  await c('POST', add('home', 2));
  assert.equal((await c('POST', add('home', -3))).status, 409);
  assert.equal((await c('POST', add('home', -2))).home, 0);
});
test('reset keeps names and race and still bumps version', async () => {
  const c = client();
  await c('POST', { action: 'set', homeName: ' Åbo ', homeClub: 'Piljardikerho', info: '9-ball' });
  const before = await c('POST', add('home', 1));
  const s = await c('POST', { action: 'reset' });
  assert.deepEqual([s.home, s.homeName, s.homeClub, s.info, s.version], [0, 'Åbo', 'Piljardikerho', '9-ball', before.version + 1]);
});
test('team score counts separately and survives a rack reset', async () => {
  const c = client();
  assert.equal((await c('POST', add('homeWins', -1))).status, 409);
  await c('POST', add('home', 5));
  await c('POST', add('homeWins', 1));
  let s = await c('POST', { action: 'reset' });
  assert.deepEqual([s.home, s.homeWins, s.awayWins], [0, 1, 0]);
  s = await c('POST', { action: 'set', home: 0, away: 0, homeWins: 0, awayWins: 0 });
  assert.deepEqual([s.homeWins, s.awayWins], [0, 0]);
});
test('auth: reads need only CloudFront, writes need the key, unset secrets fail closed', async () => {
  const c = client();
  assert.equal((await c('GET', null, { 'x-api-key': '' })).status, 200);
  assert.equal((await c('POST', add('home', 1), { 'x-api-key': 'bad' })).status, 401);
  assert.equal((await c('GET', null, { 'x-origin-secret': 'bad' })).status, 403);
  assert.equal((await client({ API_TOKEN: 'k' })('GET')).status, 403);
  assert.equal((await client({ ORIGIN_SECRET: 'o' })('POST', add('home', 1), { 'x-api-key': '' })).status, 401);
});
test('only successful reads are cacheable', async () => {
  const c = client();
  assert.equal((await c('GET')).cache, 'public, max-age=1');
  assert.equal((await c('POST', add('home', 1))).cache, 'no-store');
});
test('match ids', () => {
  assert.equal(matchFromPath('/live/api/score/api-cup'), 'api-cup');
  assert.equal(matchFromPath('/score/main'), 'main');
  for (const p of ['/live/api/score/', '/live/api/score/A%20B', '/live/api/other/main']) assert.equal(matchFromPath(p), null);
});
test('bad intents are rejected', () => {
  for (const x of [null, [], {}, { action: 'add', team: 'x', delta: 1 }, add('home', 0), add('home', 1.5), add('home', '1'),
    { action: 'set' }, { action: 'set', home: -1 }, { action: 'set', homeName: 5 }]) assert.ok(parseIntent(x).error, JSON.stringify(x));
});
test('DynamoDB update is an atomic ADD with a floor', () => {
  const p = toUpdateParams('t', 'm', parseIntent(add('home', -1)), 'now');
  assert.equal(p.UpdateExpression, 'SET #updatedAt = :updatedAt ADD #home :home, #version :version');
  assert.equal(p.ConditionExpression, '#home >= :min');
  assert.deepEqual(p.ExpressionAttributeValues, { ':updatedAt': 'now', ':home': -1, ':version': 1, ':min': 1 });
});
