import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createOverviewHandler, createSnapshotCoordinator, liveOrBackup, valkeyJsonStore, valkeySnapshotStore } from '../src/lib/server/monitoringSnapshot.mjs';

const payload = (extra = {}) => ({ updatedAt: '2026-12-01T00:00:00.000Z', services: [{ job: 'a', up: true }], ...extra });

// A stand-in for Valkey shared by several coordinators ("function instances"), on a clock the test moves.
function sharedStore(clock) {
  const data = new Map();
  const live = name => { const item = data.get(name); if (item && item.until > clock.now) return item.value; data.delete(name); return undefined; };
  const put = (name, value, ttlMs) => data.set(name, { value, until: clock.now + ttlMs });
  const store = { reads: 0, down: false,
    async read(key) { if (store.down) return undefined; store.reads++; return { entry: live(key) ?? null, cooling: Boolean(live(`${key}:cooldown`)) }; },
    async write(key, entry, ttlMs) { if (!store.down) put(key, structuredClone(entry), ttlMs); },
    async acquire(key, token, ttlMs) { if (store.down) return undefined; if (live(`${key}:lock`)) return false; put(`${key}:lock`, token, ttlMs); return true; },
    async release(key, token) { if (live(`${key}:lock`) === token) data.delete(`${key}:lock`); },
    async cool(key, ttlMs) { if (!store.down) put(`${key}:cooldown`, '1', ttlMs); },
  };
  return store;
}
// sleep() only yields: a waiting request polls again right away, and gives up after its fixed number of polls.
const instance = (clock, store, options = {}) => createSnapshotCoordinator({ store, now: () => clock.now, deadlineMs: 25, background() {},
  sleep: () => new Promise(resolve => setImmediate(resolve)), ...options });
function slowLoad(clock, result = () => payload()) {
  const load = async () => { load.calls++; await new Promise(resolve => { load.finish = resolve; }); return result(); };
  load.calls = 0;
  return load;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a burst on an empty cache runs the Grafana queries once, across instances', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock), load = slowLoad(clock);
  const instances = Array.from({ length: 5 }, () => instance(clock, store));
  const requests = instances.flatMap(coordinator => Array.from({ length: 10 }, () => coordinator.get('rev1', load)));
  await settle(); await settle();
  assert.equal(load.calls, 1);
  load.finish();
  const results = await Promise.all(requests);
  assert.equal(load.calls, 1);
  assert.equal(results.filter(result => result.state === 'MISS').length, 10);
  assert.equal(results.filter(result => result.state === 'SHARED').length, 40);
});

test('a copy from the last 30 seconds is served without new queries, from memory or the shared store', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock);
  let calls = 0; const load = async () => { calls++; return payload(); };
  const first = instance(clock, store), second = instance(clock, store);
  assert.equal((await first.get('rev1', load)).state, 'MISS');
  assert.equal((await first.get('rev1', load)).state, 'HIT');
  assert.equal((await second.get('rev1', load)).state, 'SHARED');
  const reads = store.reads;
  assert.equal((await second.get('rev1', load)).state, 'HIT');
  assert.equal(store.reads, reads);
  assert.equal(calls, 1);
});

test('live data first: an older copy is replaced by a live answer when Grafana is quick', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock), coordinator = instance(clock, store);
  await coordinator.get('rev1', async () => payload({ n: 1 }));
  clock.now += 3_600_000; // an hour without visitors
  const live = await coordinator.get('rev1', async () => payload({ n: 2 }));
  assert.equal(live.state, 'MISS'); assert.equal(live.payload.n, 2);
});

test('when Grafana is slow the visitor gets the backup at the deadline and the live result replaces it', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock);
  const first = instance(clock, store), second = instance(clock, store);
  await first.get('rev1', async () => payload({ n: 1 }));
  clock.now += 3_600_000;
  const load = slowLoad(clock, () => payload({ n: 2 }));
  const started = Date.now();
  const answered = await first.get('rev1', load);
  assert.equal(answered.state, 'BACKUP'); assert.equal(answered.payload.n, 1);
  assert.ok(Date.now() - started < 500);
  // Meanwhile nobody starts a second query: same instance and another instance both get the backup.
  assert.equal((await first.get('rev1', load)).state, 'BACKUP');
  assert.equal((await second.get('rev1', load)).state, 'STALE');
  assert.equal(load.calls, 1);
  load.finish(); await settle(); await settle();
  const next = await second.get('rev1', load);
  assert.equal(next.payload.n, 2); assert.equal(next.state, 'SHARED');
  assert.equal(load.calls, 1);
});

test('work that outlives the answer is handed to the platform so it can finish', async () => {
  const clock = { now: 1_000_000 }, kept = [];
  const coordinator = createSnapshotCoordinator({ now: () => clock.now, deadlineMs: 25, background: promise => kept.push(promise) });
  await coordinator.get('rev1', async () => payload());
  assert.equal(kept.length, 1); assert.equal(typeof kept[0].then, 'function');
});

test('a failed query answers with the backup however old, and nobody re-queries for a while', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock);
  const first = instance(clock, store), second = instance(clock, store);
  await first.get('rev1', async () => payload());
  clock.now += 86_400_000; // a day later
  let calls = 0; const failing = async () => { calls++; throw new Error('Grafana Cloud returned no availability samples'); };
  assert.equal((await first.get('rev1', failing)).state, 'STALE-ON-ERROR');
  const reads = store.reads;
  assert.equal((await first.get('rev1', failing)).state, 'STALE-ON-ERROR');
  assert.equal(store.reads, reads); // during the quiet time this instance does not even ask the store
  assert.equal((await second.get('rev1', failing)).state, 'STALE-ON-ERROR'); // the quiet time is shared
  assert.equal(calls, 1);
  clock.now += 15_001;
  await first.get('rev1', failing);
  assert.equal(calls, 2);
});

test('with nothing to show, a failure is reported and then answered quickly instead of re-queried', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock);
  let calls = 0; const failing = async () => { calls++; throw new Error('boom'); };
  const first = instance(clock, store), second = instance(clock, store);
  await assert.rejects(first.get('rev1', failing), /boom/);
  await assert.rejects(first.get('rev1', failing), error => error.retryAfter === 15);
  await assert.rejects(second.get('rev1', failing), error => error.retryAfter === 15);
  assert.equal(calls, 1);
});

test('with nothing to show, a request waiting on another instance reports "busy" and starts no queries', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock);
  const load = slowLoad(clock);
  const first = instance(clock, store), second = instance(clock, store);
  const querying = first.get('rev1', load);
  await settle();
  await assert.rejects(second.get('rev1', load), error => error.busy === true && error.retryAfter === 2);
  assert.equal(load.calls, 1);
  load.finish(); await querying;
});

test('a lock left behind by an instance that died expires, and the next request queries', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock);
  await store.acquire('rev1', 'dead-instance', 20_000);
  clock.now += 20_001;
  let calls = 0;
  assert.equal((await instance(clock, store).get('rev1', async () => { calls++; return payload(); })).state, 'MISS');
  assert.equal(calls, 1);
});

test('a result with gaps is replaced sooner and does not replace a complete recent copy', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock), coordinator = instance(clock, store);
  await coordinator.get('rev1', async () => payload({ n: 1 }));
  clock.now += 31_000;
  const kept = await coordinator.get('rev1', async () => payload({ n: 2, partial: true }));
  assert.equal(kept.state, 'STALE-ON-ERROR'); assert.equal(kept.payload.n, 1);
  // Once the complete copy is old, some live data is better than none.
  clock.now += 600_000;
  const used = await coordinator.get('rev1', async () => payload({ n: 3, partial: true }));
  assert.equal(used.state, 'MISS'); assert.equal(used.payload.n, 3);
  let calls = 0; const partial = async () => { calls++; return payload({ partial: true }); };
  clock.now += 9_000; await coordinator.get('rev1', partial); assert.equal(calls, 0);
  clock.now += 2_000; await coordinator.get('rev1', partial); assert.equal(calls, 1);
});

test('without the shared store each instance still queries one request at a time and keeps its own backup', async () => {
  for (const store of [null, Object.assign(sharedStore({ now: 0 }), { down: true })]) {
    const clock = { now: 1_000_000 }, coordinator = instance(clock, store), load = slowLoad(clock);
    const requests = Array.from({ length: 20 }, () => coordinator.get('rev1', load));
    await settle(); await settle();
    assert.equal(load.calls, 1);
    load.finish();
    assert.equal((await Promise.all(requests)).length, 20);
    assert.equal((await coordinator.get('rev1', load)).state, 'HIT');
    clock.now += 3_600_000;
    assert.equal((await coordinator.get('rev1', async () => { throw new Error('down'); })).state, 'STALE-ON-ERROR');
  }
});

test('a new registry revision does not reuse the copy made for the previous one', async () => {
  const clock = { now: 1_000_000 }, store = sharedStore(clock), coordinator = instance(clock, store);
  let calls = 0; const load = async () => { calls++; return payload(); };
  await coordinator.get('rev1', load); await coordinator.get('rev2', load);
  assert.equal(calls, 2);
  assert.equal((await coordinator.get('rev2', load)).state, 'HIT');
});

// A minimal node-redis look-alike.
function fakeRedis() {
  const data = new Map();
  return { data, calls: [],
    async mGet(keys) { this.calls.push(['mGet', keys]); return keys.map(key => data.get(key) ?? null); },
    async set(key, value, options = {}) { this.calls.push(['set', key, options]); if (options.NX && data.has(key)) return null; data.set(key, value); return 'OK'; },
    async eval(_script, { keys, arguments: args }) { if (data.get(keys[0]) === args[0]) { data.delete(keys[0]); return 1; } return 0; } };
}

test('Valkey adapter: namespaced keys, expiry on every write, and only the owner releases a lock', async () => {
  const redis = fakeRedis(), store = valkeySnapshotStore(async () => redis);
  assert.deepEqual(await store.read('rev1'), { entry: null, cooling: false });
  await store.write('rev1', { payload: payload(), at: 5 }, 300_000);
  assert.equal((await store.read('rev1')).entry.at, 5);
  assert.equal(await store.acquire('rev1', 'me', 20_000), true);
  assert.equal(await store.acquire('rev1', 'other', 20_000), false);
  await store.release('rev1', 'other');
  assert.equal(await store.acquire('rev1', 'other', 20_000), false);
  await store.release('rev1', 'me');
  assert.equal(await store.acquire('rev1', 'other', 20_000), true);
  await store.cool('rev1', 15_000);
  assert.equal((await store.read('rev1')).cooling, true);
  assert.ok([...redis.data.keys()].every(key => key.startsWith('monitoring:overview:v2:rev1')));
  for (const [command, , options] of redis.calls.filter(([name]) => name === 'set')) assert.ok(options.PX > 0, command);
});

test('Valkey adapter: not configured, failing, slow or corrupt all mean "no shared copy", never an error', async () => {
  const none = valkeySnapshotStore(async () => null);
  assert.equal(await none.read('k'), undefined);
  assert.equal(await none.acquire('k', 't', 1000), undefined);
  const failing = valkeySnapshotStore(async () => ({ mGet: async () => { throw new Error('ClientClosedError'); }, set: async () => { throw new Error('closed'); } }));
  assert.equal(await failing.read('k'), undefined);
  assert.equal(await failing.write('k', { payload: payload(), at: 1 }, 1000), undefined);
  const slow = valkeySnapshotStore(async () => ({ mGet: () => new Promise(() => {}) }), { commandTimeoutMs: 10 });
  assert.equal(await slow.read('k'), undefined);
  // After a failure the store is left alone for a while, then tried again.
  let time = 0, connects = 0, up = false; const redisLater = fakeRedis();
  const flaky = valkeySnapshotStore(async () => { connects++; return up ? redisLater : null; }, { now: () => time });
  assert.equal(await flaky.read('k'), undefined); assert.equal(await flaky.acquire('k', 't', 1000), undefined);
  assert.equal(connects, 1);
  up = true; time += 14_999; assert.equal(await flaky.read('k'), undefined); assert.equal(connects, 1);
  time += 2; assert.deepEqual(await flaky.read('k'), { entry: null, cooling: false }); assert.equal(connects, 2);
  const redis = fakeRedis();
  redis.data.set('monitoring:overview:v2:k', '{not json');
  assert.deepEqual(await valkeySnapshotStore(async () => redis).read('k'), { entry: null, cooling: false });
  redis.data.set('monitoring:overview:v2:k', JSON.stringify({ at: 'x', payload: {} }));
  assert.equal((await valkeySnapshotStore(async () => redis).read('k')).entry, null);
});

function invoke(handler, method = 'GET') {
  const out = { headers: {} };
  const res = { setHeader(name, value) { out.headers[name] = value; }, status(code) { out.status = code; return res; },
    json(body) { out.body = body; return res; }, end() { return res; } };
  return Promise.resolve(handler({ method }, res)).then(() => out);
}

test('overview endpoint: only live data is cached at the CDN; a backup is marked stale and never cached', async () => {
  const clock = { now: 1_000_000 };
  let build = async ({ token, catalog, revision, now }) => { assert.equal(token, 'secret'); assert.deepEqual(catalog, { a: {} }); return payload({ registryRevision: revision, builtAt: now }); };
  const handler = createOverviewHandler({ getToken: () => 'secret', loadRegistry: async () => ({ catalog: { a: {} }, revision: 'rev1' }),
    build: input => build(input), snapshots: createSnapshotCoordinator({ now: () => clock.now, deadlineMs: 25, background() {} }), now: () => clock.now });

  let out = await invoke(handler);
  assert.equal(out.status, 200); assert.equal(out.headers['X-Cache'], 'MISS');
  assert.equal(out.headers['Cache-Control'], 'public, s-maxage=30, stale-while-revalidate=30');
  assert.equal(out.body.registryRevision, 'rev1'); assert.equal('stale' in out.body, false);

  clock.now += 20_000;
  out = await invoke(handler);
  assert.equal(out.headers['X-Cache'], 'HIT');
  assert.equal(out.headers['Cache-Control'], 'public, s-maxage=10, stale-while-revalidate=30');

  clock.now += 3_600_000; build = async () => { throw new Error('Grafana Cloud returned no availability samples'); };
  out = await invoke(handler);
  assert.equal(out.status, 200); assert.equal(out.headers['X-Cache'], 'STALE-ON-ERROR');
  assert.equal(out.headers['Cache-Control'], 'no-store'); assert.equal(out.body.stale, true);

  clock.now += 20_000; build = () => new Promise(() => {}); // Grafana does not answer in time
  out = await invoke(handler);
  assert.equal(out.status, 200); assert.equal(out.headers['X-Cache'], 'BACKUP');
  assert.equal(out.headers['Cache-Control'], 'no-store'); assert.equal(out.body.stale, true);

  assert.equal((await invoke(handler, 'POST')).status, 405);
  assert.equal((await invoke(createOverviewHandler({ getToken: () => '', loadRegistry: async () => ({}), build, snapshots: {} }))).status, 503);
  assert.equal((await invoke(createOverviewHandler({ getToken: () => 'x', loadRegistry: async () => { throw new Error('down'); }, build, snapshots: {} }))).status, 503);
  const failing = createOverviewHandler({ getToken: () => 'x', loadRegistry: async () => ({ catalog: {}, revision: 'r' }), build,
    snapshots: { get: async () => { throw Object.assign(new Error('no samples'), { retryAfter: 15 }); } } });
  out = await invoke(failing);
  assert.equal(out.status, 502); assert.equal(out.headers['Retry-After'], '15'); assert.equal(out.headers['Cache-Control'], 'no-store');
  const busy = createOverviewHandler({ getToken: () => 'x', loadRegistry: async () => ({ catalog: {}, revision: 'r' }), build,
    snapshots: { get: async () => { throw Object.assign(new Error('busy'), { busy: true, retryAfter: 2 }); } } });
  out = await invoke(busy);
  assert.equal(out.status, 503); assert.equal(out.headers['Retry-After'], '2');
});

test('liveOrBackup: live answer within the deadline, otherwise the last good one, which the live call then replaces', async () => {
  const redis = fakeRedis(), store = valkeyJsonStore(async () => redis, { prefix: 'analytics:visits:v1' });
  const none = { background() {} };
  assert.deepEqual(await liveOrBackup({ key: 'a', store, load: async () => 'one', ...none }), { value: 'one', source: 'live' });
  // Slow: the backup is returned at the deadline, and the late live value is stored when it arrives.
  let finish; const slow = () => new Promise(resolve => { finish = resolve; });
  const late = await liveOrBackup({ key: 'a', store, load: slow, deadlineMs: 20, ...none });
  assert.equal(late.value, 'one'); assert.equal(late.source, 'backup'); assert.ok(late.at > 0);
  finish('two'); await settle(); await settle();
  assert.equal(JSON.parse(redis.data.get('analytics:visits:v1:a')).value, 'two');
  // Failing: backup if there is one, the error if not.
  assert.equal((await liveOrBackup({ key: 'a', store, load: async () => { throw new Error('down'); }, ...none })).value, 'two');
  await assert.rejects(liveOrBackup({ key: 'b', store, load: async () => { throw new Error('down'); }, ...none }), /down/);
  // Nothing kept yet and slow: wait for the live answer instead of failing.
  assert.deepEqual(await liveOrBackup({ key: 'c', store, load: async () => { await settle(); await new Promise(r => setTimeout(r, 40)); return 'x'; }, deadlineMs: 10, ...none }), { value: 'x', source: 'live' });
  // No store at all: live only.
  assert.deepEqual(await liveOrBackup({ key: 'a', store: null, load: async () => 'solo', ...none }), { value: 'solo', source: 'live' });
});

test('the route uses the shared connection and marks incomplete results', () => {
  const source = readFileSync(new URL('../pages/api/metrics.js', import.meta.url), 'utf8');
  assert.match(source, /valkeySnapshotStore\(valkeyClient\)/);
  assert.match(source, /stats\.failed > 0 \? \{ partial: true \} : \{\}/);
  assert.doesNotMatch(source, /let cache = /);
});
