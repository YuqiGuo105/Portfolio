import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { readLibrary } from '../src/lib/media/videoLibrary.mjs';
import {
  keepPublishedPage, loadMediaCatalog, mediaRevalidate,
  MEDIA_RETRY_SECONDS, REBUILD_READ_TIMEOUTS_MS, REQUEST_READ_TIMEOUTS_MS,
} from '../src/lib/media/publishedCatalog.mjs';

const env = { NODE_ENV: 'production', NEXT_PUBLIC_MEDIA_BASE_URL: 'https://media.example' };
const intro = { placement_key: 'yuqi-intro', manifest: {}, presentation: {
  id: 'yuqi-intro', seconds: 60, src: 'media/intro/v6/full.mp4', poster: 'media/intro/v6/poster.jpg',
} };
const demo = { placement_key: 'talknest', manifest: {}, presentation: {
  id: 'talknest', seconds: 12, src: 'media/talknest/full.mp4', poster: 'media/talknest/poster.jpg',
  href: '/work-single/0a1b2c3d', contentId: 'project:0a1b2c3d',
} };

// Each call to from() answers with the next scripted result; a function result is called with the abort signal.
function client(...results) {
  const db = { reads: 0, from(name) {
    assert.equal(name, 'media_demo_catalog');
    const result = results[Math.min(db.reads++, results.length - 1)];
    let signal;
    const query = { select: () => query, order: () => query, limit: () => query,
      abortSignal(value) { signal = value; return query; },
      then: (yes, no) => Promise.resolve(typeof result === 'function' ? result(signal) : result).then(yes, no) };
    return query;
  } };
  return db;
}
const quiet = { warn() {} };

test('the video library retries transient reads once and still requires publication checks', async () => {
  const counts = {};
  const visibleProject = { ...demo, presentation: { ...demo.presentation,
    qualities: [{ height: 144, src: 'media/talknest/144.mp4' }] } };
  let projectStatus = 200;
  const db = { from(table) {
    counts[table] = (counts[table] || 0) + 1;
    let published = false;
    return {
      select() { return this; }, order() { return this; }, limit() { return this; },
      eq(key, value) { published = key === 'publication_status' && value === 'PUBLISHED'; return this; },
      async abortSignal() {
        if (counts[table] === 1) return { status: 503, error: { message: 'temporary' } };
        if (table === 'media_demo_catalog') return { data: [intro, visibleProject] };
        if (table === 'Blogs') return { data: [] };
        if (projectStatus !== 200) return { status: projectStatus, error: { message: 'unavailable' } };
        return { data: published ? [{ id: '0a1b2c3d' }] : [] };
      },
    };
  } };
  assert.deepEqual((await readLibrary(db, env)).map(v => v.id), ['talknest']);
  assert.deepEqual(counts, { media_demo_catalog: 2, Projects: 2, Blogs: 2 });
  projectStatus = 403;
  await assert.rejects(readLibrary(db, env), /Publication lookup/);
  assert.equal(counts.Projects, 3);
  projectStatus = 503;
  await assert.rejects(readLibrary(db, env), /Publication lookup/);
  assert.equal(counts.Projects, 5);
});

test('a read that fails once is tried again and the page keeps its button and videos', async () => {
  const db = client({ data: null, error: { message: 'AbortError: This operation was aborted' }, status: 0 }, { data: [demo, intro], status: 200 });
  const media = await loadMediaCatalog(db, env, quiet);
  assert.equal(db.reads, 2);
  assert.equal(media.intro.id, 'yuqi-intro');
  assert.equal(media.introStatus, 'ready');
  assert.deepEqual(media.demos.map(item => item.id), ['talknest']);
  assert.equal('degraded' in media, false);
});

test('a read that keeps failing is reported as degraded, not as "no videos", and is logged once', async () => {
  for (const failure of [{ data: null, error: { message: 'fetch failed' }, status: 0 }, { data: null, error: { message: 'upstream' }, status: 503 },
    { data: null, error: { message: 'slow down' }, status: 429 }, () => { throw new Error('socket hang up'); }]) {
    const warnings = [];
    const db = client(failure);
    const media = await loadMediaCatalog(db, env, { warn: line => warnings.push(line) });
    assert.deepEqual(media, { demos: [], intro: null, introStatus: 'unavailable', degraded: true });
    assert.equal(db.reads, REBUILD_READ_TIMEOUTS_MS.length);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^\[media\] catalog could not be read \(temporary, retried\): /);
  }
});

test('an error that a retry cannot fix is not retried and does not hold back the page', async () => {
  const warnings = [];
  const db = client({ data: null, error: { message: 'relation "media_demo_catalog" does not exist' }, status: 404 });
  const media = await loadMediaCatalog(db, env, { warn: line => warnings.push(line) });
  assert.equal(db.reads, 1);
  assert.deepEqual(media, { demos: [], intro: null, introStatus: 'unavailable' });
  assert.match(warnings[0], /not retried/);
  assert.doesNotThrow(() => keepPublishedPage(media, env));
});

test('each try ends at its deadline even when the client ignores the abort', async () => {
  let aborted = 0;
  const db = client(signal => { signal.addEventListener('abort', () => { aborted += 1; }); return new Promise(() => {}); });
  const started = Date.now();
  const media = await loadMediaCatalog(db, env, { timeouts: [15, 25], ...quiet });
  assert.equal(media.degraded, true);
  assert.equal(db.reads, 2);
  assert.equal(aborted, 2);
  assert.ok(Date.now() - started < 1000);
});

test('a successful read with no videos is a fact about the catalog, not a failure', async () => {
  const media = await loadMediaCatalog(client({ data: [], status: 200 }), env, quiet);
  assert.deepEqual(media, { demos: [], intro: null, introStatus: 'absent' });
  assert.doesNotThrow(() => keepPublishedPage(media, env));
  assert.equal(mediaRevalidate(media, 300), 300);
});

test('a background rebuild without the catalog is dropped; the build and local work are never blocked', () => {
  const degraded = { demos: [], intro: null, introStatus: 'unavailable', degraded: true };
  assert.throws(() => keepPublishedPage(degraded, { NODE_ENV: 'production' }), /keeping the page that is already published/);
  assert.throws(() => keepPublishedPage(degraded, { NODE_ENV: 'production', NEXT_PHASE: 'phase-production-server' }));
  assert.equal(keepPublishedPage(degraded, { NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' }), degraded);
  assert.equal(keepPublishedPage(degraded, { NODE_ENV: 'development' }), degraded);
  // A page the build had to publish without videos asks to be rebuilt early.
  assert.equal(mediaRevalidate(degraded, 300), MEDIA_RETRY_SECONDS);
  assert.ok(MEDIA_RETRY_SECONDS < 60);
});

test('time limits: rebuilds get what the other reads get, waiting visitors get less', () => {
  const total = list => list.reduce((sum, ms) => sum + ms, 0);
  assert.equal(total(REBUILD_READ_TIMEOUTS_MS), 8000);
  assert.ok(REBUILD_READ_TIMEOUTS_MS.length >= 2 && REQUEST_READ_TIMEOUTS_MS.length >= 2);
  assert.ok(total(REQUEST_READ_TIMEOUTS_MS) <= 3000);
});

test('every page that shows catalog videos handles a failed read', () => {
  const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  // Built at deploy time: drop the rebuild, keep the published page.
  for (const page of ['pages/index.js', 'pages/works-list.js', 'pages/blogs.js']) {
    assert.match(source(page), /keepPublishedPage\(/, page);
    assert.match(source(page), /revalidate: mediaRevalidate\(media, LIST_REVALIDATE_SECONDS\)/, page);
  }
  // The home variants reuse the home page's props, so they inherit the same rule.
  assert.match(source('pages/home/[variant].js'), /const result = await homeProps\(\);/);
  // Rendered per request: short time limit, and the CDN keeps a copy without its video only briefly.
  for (const page of ['pages/work-single/[id].js', 'pages/blog-single/[id].js']) {
    assert.match(source(page), /timeouts: REQUEST_READ_TIMEOUTS_MS/, page);
    assert.match(source(page), /media\.degraded\s*\? `public, s-maxage=\$\{MEDIA_RETRY_SECONDS\}`/, page);
  }
  assert.match(source('pages/demos.js'), /if \(degraded\) throw/);
});
