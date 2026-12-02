import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { targetOf, commentOf, cursorOf, createEngagementHandler, createCommentsAdminHandler, visitorIdentity } from '../src/lib/contentEngagement.mjs';
import { createEngagementDatabase, PROJECT, BLOG } from './helpers/engagementDatabase.mjs';
import { createEngagementLimiter } from '../src/lib/contentEngagementLimiter.mjs';
import { memoryStore } from '../src/lib/discovery/store.mjs';

const secret = 'local-test-secret-not-for-production-1234';
const request = (overrides = {}) => ({ method: 'GET', query: { type: 'PROJECT', id: PROJECT }, headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, ...overrides });
const response = () => ({ headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } });
async function invoke(handler, req = request()) { const res = response(); await handler(req, res); return res; }
test('strict target, comment, honeypot, HTML-as-text and cursor validation', () => {
  assert.deepEqual(targetOf({ type: 'PROJECT', id: PROJECT }), { type: 'PROJECT', id: PROJECT });
  for (const query of [{ type: 'LIFE', id: PROJECT }, { type: ['BLOG'], id: BLOG }, { type: 'BLOG', id: "1' or true" }]) assert.throws(() => targetOf(query));
  const input = { name: ' Reader ', body: '<script>alert(1)</script>', requestId: randomUUID() };
  assert.equal(commentOf(input).body, input.body);
  for (const body of [{ ...input, website: 'bot' }, { ...input, status: 'approved' }, { ...input, name: ' ' }, { ...input, body: 'a'.repeat(4001) }, { ...input, requestId: '' }]) assert.throws(() => commentOf(body));
  assert.throws(() => cursorOf('invalid')); assert.equal(cursorOf(undefined), null);
});
test('signed HttpOnly identity is stable, expires and rejects a forged cookie', () => {
  const a = response(), first = visitorIdentity(request(), a, secret);
  assert.match(a.headers['set-cookie'], /HttpOnly; SameSite=Lax/);
  const cookie = a.headers['set-cookie'].split(';')[0];
  assert.equal(visitorIdentity(request({ headers: { cookie } }), response(), secret), first);
  assert.notEqual(visitorIdentity(request({ headers: { cookie: cookie + 'x' } }), response(), secret), first);
  assert.notEqual(visitorIdentity(request({ headers: { cookie } }), response(), secret, Date.now() + 366 * 86400000), first);
  assert.throws(() => visitorIdentity(request(), response(), ''));
});
test('API rejects cross-origin, oversized invalid payloads, excessive requests and missing content', async () => {
  let reads = 0;
  const store = { exists: async () => { reads++; return false; } };
  const handler = createEngagementHandler({ store, limited: async () => false, secret: () => secret });
  assert.equal((await invoke(handler, request({ method: 'DELETE' }))).statusCode, 405);
  assert.equal((await invoke(handler, request({ method: 'PUT', headers: { host: 'localhost', origin: 'https://bad.example', 'content-type': 'application/json' } }))).statusCode, 403);
  assert.equal(reads, 0);
  assert.equal((await invoke(handler, request({ method: 'POST', headers: { 'content-type': 'text/plain' } }))).statusCode, 415);
  const limited = createEngagementHandler({ store, limited: async () => true, secret: () => secret });
  assert.equal((await invoke(limited)).statusCode, 429); assert.equal(reads, 0);
  assert.equal((await invoke(handler)).statusCode, 404);
  const broken = createEngagementHandler({ store: { exists: async () => { throw Error('secret failure'); } }, limited: async () => false, secret: () => secret });
  assert.deepEqual((await invoke(broken)).body, { error: 'unavailable' });
});
test('unauthenticated admin cannot read or approve comments', async () => {
  let calls = 0;
  const handler = createCommentsAdminHandler({ store: { reviewList: () => calls++ }, authorize: async (_req, res) => { res.status(401).json({ error: 'unauthorized' }); return null; } });
  assert.equal((await invoke(handler)).statusCode, 401); assert.equal(calls, 0);
});
test('shared abuse limits span callers, reset next minute and fail closed for writes', async () => {
  let now = 60_000;
  const store = memoryStore(() => now);
  const options = { getStore: () => store, now: () => now };
  const a = createEngagementLimiter(options), b = createEngagementLimiter(options);
  assert.equal(await a('visitor', 'comment'), false);
  assert.equal(await b('visitor', 'comment'), false);
  assert.equal(await a('visitor', 'comment'), false);
  assert.equal(await b('visitor', 'comment'), true);
  assert.equal(await b('visitor', 'reaction'), false);
  now += 60_000; assert.equal(await b('visitor', 'comment'), false);
  for (let i = 0; i < 599; i++) assert.equal(await a(`other-${i}`, 'reaction'), false);
  assert.equal(await b('last', 'reaction'), true);
  const broken = createEngagementLimiter({ getStore: () => { throw Error('Offline'); }, readFallback: async () => false });
  assert.equal(await broken('visitor', 'read'), false);
  await assert.rejects(broken('visitor', 'comment'), /Offline/);
  await assert.rejects(broken('visitor', 'reaction'), /Offline/);
});
test('migration also works without a legacy comments table, matching production', { skip: !process.env.PGLITE_MODULE }, async () => {
  const { db, store } = await createEngagementDatabase({ legacy: false });
  try {
    assert.equal(await store.exists({ type: 'BLOG', id: BLOG }), true);
    assert.deepEqual(await store.comments({ type: 'BLOG', id: BLOG }), { comments: [], nextCursor: null });
    assert.deepEqual(await store.reviewList('pending'), { comments: [], nextCursor: null });
  } finally { await db.close(); }
});
test('PostgreSQL + handlers: durable reactions, moderation, retries, pagination and permissions', { skip: !process.env.PGLITE_MODULE }, async () => {
  const { db, store } = await createEngagementDatabase();
  try {
    const handler = createEngagementHandler({ store, limited: async () => false, secret: () => secret });
    let result = await invoke(handler);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body.counts, { like: 0, love: 0, insightful: 0, smile: 0 });
    const cookie = result.headers['set-cookie'].split(';')[0];
    const req = (method, body, query) => request({ method, body, query: query || { type: 'PROJECT', id: PROJECT }, headers: { ...request().headers, cookie } });
    for (let i = 0; i < 3; i++) result = await invoke(handler, req('PUT', { reaction: 'love', active: true }));
    assert.equal(result.body.counts.love, 1); assert.deepEqual(result.body.mine, ['love']);
    assert.equal((await invoke(handler, req('GET'))).body.counts.love, 1);
    result = await invoke(handler, req('PUT', { reaction: 'love', active: false })); assert.equal(result.body.counts.love, 0);
    assert.equal((await invoke(handler, req('PUT', { reaction: 'hack', active: true }))).statusCode, 400);
    const comment = { name: 'Reader', body: '<img onerror=alert(1)> useful article', requestId: randomUUID() };
    const posted = await invoke(handler, req('POST', comment));
    assert.equal(posted.statusCode, 201); assert.equal(posted.body.status, 'pending');
    assert.deepEqual((await invoke(handler, req('POST', comment))).body, posted.body);
    assert.equal((await invoke(handler, req('POST', { ...comment, body: 'Changed' }))).statusCode, 409);
    assert.equal((await invoke(handler, req('GET'))).body.commentCount, 0);
    const admin = createCommentsAdminHandler({ store, authorize: async () => ({ userId: 'admin-user', roles: 'ADMIN' }) });
    assert.equal((await invoke(admin, request({ query: { status: 'pending' } }))).body.comments.length, 1);
    const approved = await invoke(admin, req('POST', { id: posted.body.id, status: 'approved', expected: 'pending' }));
    assert.equal(approved.statusCode, 200);
    assert.equal((await db.query('select reviewed_by from content_comments where id = $1', [posted.body.id])).rows[0].reviewed_by, 'admin-user');
    assert.equal((await invoke(admin, req('POST', { id: posted.body.id, status: 'rejected', expected: 'pending' }))).statusCode, 409);
    result = await invoke(handler, req('GET'));
    assert.equal(result.body.commentCount, 1); assert.equal(result.body.comments[0].body, comment.body);
    assert.deepEqual(Object.keys(result.body.comments[0]).sort(), ['author_name', 'body', 'created_at', 'id']);
    const imported = await invoke(handler, req('GET', null, { type: 'BLOG', id: BLOG }));
    assert.equal(imported.body.comments[0].author_name, 'Previous reader');
    assert.ok(!JSON.stringify(imported.body).includes('private@example'));
    for (let i = 0; i < 23; i++) await db.query(`insert into content_comments(content_type,content_id,visitor_hash,request_id,author_name,body,status,created_at) values ('PROJECT',$1,repeat('a',64),gen_random_uuid(),'Name',$2,'approved','2026-12-01T10:00:00Z')`, [PROJECT, `Comment ${i}`]);
    const page1 = await invoke(handler, req('GET'));
    const page2 = await invoke(handler, req('GET', null, { type: 'PROJECT', id: PROJECT, cursor: page1.body.nextCursor }));
    assert.equal(page1.body.comments.length, 20); assert.equal(page2.body.comments.length, 4);
    assert.equal(new Set([...page1.body.comments, ...page2.body.comments].map(c => c.id)).size, 24);
    for (let i = 0; i < 55; i++) await db.query(`insert into content_comments(content_type,content_id,visitor_hash,request_id,author_name,body,created_at) values ('PROJECT',$1,repeat('b',64),gen_random_uuid(),'Reviewer test',$2,'2026-12-01T11:00:00Z')`, [PROJECT, `Pending ${i}`]);
    const review1 = await invoke(admin, request({ query: { status: 'pending' } }));
    const review2 = await invoke(admin, request({ query: { status: 'pending', cursor: review1.body.nextCursor } }));
    assert.equal(review1.body.comments.length, 50); assert.equal(review2.body.comments.length, 5);
    assert.equal(new Set([...review1.body.comments, ...review2.body.comments].map(c => c.id)).size, 55);
    const hidden = await invoke(admin, req('POST', { id: posted.body.id, status: 'rejected', expected: 'approved' }));
    assert.equal(hidden.statusCode, 200);
    assert.equal((await invoke(handler, req('GET'))).body.commentCount, 23);
    for (const reaction of ['like', 'love', 'insightful', 'smile']) {
      await invoke(handler, req('PUT', { reaction, active: true }));
      const another = await invoke(handler, request({ method: 'PUT', body: { reaction, active: true } }));
      assert.equal(another.body.counts[reaction], 2);
      const removed = await invoke(handler, req('PUT', { reaction, active: false }));
      assert.equal(removed.body.counts[reaction], 1);
    }
    await db.exec('reset role');
    await assert.rejects(db.query("insert into public.blog_comments(id,blog_type) values (2,'technical')"), /Reload this article/);
    await db.query("insert into public.blog_comments(id,blog_type,content) values (3,'life','Life comment still works')");
    assert.equal((await db.query("select count(*)::int n from public.blog_comments where blog_type = 'life'")).rows[0].n, 1);
    await db.query('update public."Projects" set publication_status = $1 where id = $2', ['DRAFT', PROJECT]);
    assert.equal((await invoke(handler, req('GET'))).statusCode, 404);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.content_comments'), /permission denied/);
      await assert.rejects(db.query('select public.content_engagement_summary($1,$2,$3)', ['PROJECT', PROJECT, 'a'.repeat(64)]), /permission denied/);
      await db.exec('reset role');
    }
    assert.equal((await db.query("select count(*)::int n from pg_class where relname in ('content_comments','content_reactions') and relrowsecurity")).rows[0].n, 2);
    assert.equal((await db.query("select count(*)::int n from pg_proc where proname like 'content_engagement_%' and prosecdef")).rows[0].n, 0);
  } finally { await db.close(); }
});
