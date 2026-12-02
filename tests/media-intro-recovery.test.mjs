import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { loadMediaCatalog, loadIntroPresentation } from '../src/lib/media/publishedCatalog.mjs';
import { createIntroHandler } from '../src/lib/media/introHandler.mjs';

const env = { NODE_ENV: 'production', NEXT_PUBLIC_MEDIA_BASE_URL: 'https://media.example' };
const row = { placement_key: 'yuqi-intro', manifest: {}, presentation: {
  id: 'yuqi-intro', seconds: 60, src: 'media/intro/v6/full.mp4', poster: 'media/intro/v6/poster.jpg',
} };
function client(result) {
  const calls = [];
  const query = Object.fromEntries(['select', 'eq', 'order', 'limit', 'abortSignal'].map(key => [key, (...args) => {
    calls.push([key, ...args]); return query;
  }]));
  query.then = (yes, no) => Promise.resolve(result).then(yes, no);
  query.maybeSingle = () => Promise.resolve(result);
  return { calls, from(name) { assert.equal(name, 'media_demo_catalog'); return query; } };
}

test('failed ISR media lookup remains recoverable instead of marking intro removed', async () => {
  const result = await loadMediaCatalog(client({ data: null, error: { message: 'timeout' } }), env);
  assert.equal(result.introStatus, 'unavailable');
  assert.equal(result.intro, null);
});

test('successful catalog distinguishes published, absent, and invalid introductions', async () => {
  assert.equal((await loadMediaCatalog(client({ data: [row] }), env)).introStatus, 'ready');
  assert.equal((await loadMediaCatalog(client({ data: [] }), env)).introStatus, 'absent');
  const invalid = { ...row, presentation: { ...row.presentation, src: '../original.mp4' } };
  assert.equal((await loadMediaCatalog(client({ data: [invalid] }), env)).introStatus, 'unavailable');
});

test('a full catalog page cannot incorrectly declare the last placement absent', async () => {
  const result = await loadMediaCatalog(client({ data: Array.from({ length: 50 }, (_, i) => ({ placement_key: `demo-${i}` })) }), env);
  assert.equal(result.introStatus, 'unavailable');
});

test('anonymous recovery targets the intro placement and only returns public processed fields', async () => {
  const db = client({ data: { ...row, private_original: 'secret', manifest: { sourceKey: 'secret' } } });
  const result = await loadIntroPresentation(db, env);
  assert.equal(result.introStatus, 'ready');
  assert.equal(result.intro.src, 'https://media.example/media/intro/v6/full.mp4');
  assert.ok(db.calls.some(([key, field, value]) => key === 'eq' && field === 'placement_key' && value === 'yuqi-intro'));
  assert.doesNotMatch(JSON.stringify(result), /secret|sourceKey|private_original/);
});

test('targeted lookup distinguishes missing placement from failed or invalid media', async () => {
  assert.equal((await loadIntroPresentation(client({ data: null }), env)).introStatus, 'absent');
  assert.equal((await loadIntroPresentation(client({ data: null, error: {} }), env)).introStatus, 'unavailable');
  assert.equal((await loadIntroPresentation(client({ data: { ...row, manifest: null } }), env)).introStatus, 'unavailable');
});

test('targeted lookup aborts within its deadline', async () => {
  let signal;
  const db = client({ data: row });
  const query = db.from('media_demo_catalog');
  query.abortSignal = value => { signal = value; return query; };
  query.maybeSingle = () => new Promise(resolve => signal.addEventListener('abort', () => resolve({ error: {} })));
  const result = await loadIntroPresentation(db, env, 5);
  assert.equal(signal.aborted, true);
  assert.equal(result.introStatus, 'unavailable');
});

function response() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}
test('public recovery endpoint behaves identically without cookies or with login/consent cookies', async () => {
  const handler = createIntroHandler(() => loadIntroPresentation(client({ data: row }), env));
  for (const cookie of ['', 'yuqi_home=github.engineering', 'sb-session=expired; yuqi_analytics_optout=1']) {
    const res = response();
    await handler({ method: 'GET', headers: { cookie } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.intro.id, 'yuqi-intro');
    assert.equal(res.headers['Cache-Control'], 'public, max-age=0, s-maxage=60');
    assert.equal(res.headers['Set-Cookie'], undefined);
  }
});

test('recovery errors and explicit removal are never CDN cached', async () => {
  for (const result of [{ intro: null, introStatus: 'absent' }, { intro: null, introStatus: 'unavailable' }]) {
    const res = response();
    await createIntroHandler(async () => result)({ method: 'GET' }, res);
    assert.equal(res.code, result.introStatus === 'absent' ? 200 : 503);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  }
  const res = response();
  await createIntroHandler(() => { throw Error('private details'); })({ method: 'GET' }, res);
  assert.equal(res.code, 503);
  assert.doesNotMatch(JSON.stringify(res.body), /private details/);
});

test('recovery endpoint is read-only and does not perform a query for writes', async () => {
  const res = response();
  await createIntroHandler(() => assert.fail('must not load'))({ method: 'POST' }, res);
  assert.equal(res.code, 405);
  assert.equal(res.headers.Allow, 'GET');
});

test('all home variants share the same recovery props and component', () => {
  const home = readFileSync(new URL('../pages/index.js', import.meta.url), 'utf8');
  const variants = readFileSync(new URL('../pages/home/[variant].js', import.meta.url), 'utf8');
  assert.match(home, /introStatus: media.introStatus/);
  assert.match(home, /status !== 'absent' && <HeroIntroButton/);
  assert.match(variants, /export default Index/);
  assert.match(variants, /await homeProps\(\)/);
});
