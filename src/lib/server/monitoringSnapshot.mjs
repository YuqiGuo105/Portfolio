// Live monitoring data first, a shared backup when live data is slow or unavailable.
//
// Before this, each function instance kept its own 30-second copy and every request that found it
// expired ran all twenty Grafana queries itself. A burst of visitors multiplied that (N requests,
// 20 x N queries), a Grafana outage was re-queried by every poll, a result with gaps was cached
// like a complete one, and the first visitor after a quiet period waited for Grafana.
//
// Now a request is answered, in this order, with:
//   1. a copy made in the last 30 seconds (this instance's, or another instance's through Valkey);
//   2. live data, when Grafana answers within the deadline (1.5 s);
//   3. the backup: the last complete result kept in Valkey, marked stale with its time. The live
//      query keeps running and replaces the backup, so the browser's follow-up gets live data.
// A short lock lets exactly one request query Grafana at a time, across instances. After a failed
// query nobody asks Grafana again for a few seconds. Without Valkey (local work, or Valkey down)
// each instance still queries one request at a time and keeps its own backup.

import { randomUUID } from 'node:crypto';

const RELEASE = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

// Small JSON store over a node-redis client (`getClient` resolves to one, or to null when Valkey is
// not configured or unreachable). No call throws: `undefined` means "no shared store right now".
// After a failure the store is left alone for a while, so a Valkey outage costs one short wait
// instead of one on every request.
export function valkeyJsonStore(getClient, { prefix, commandTimeoutMs = 400, pauseMs = 15_000, now = Date.now } = {}) {
  let pausedUntil = 0;
  const run = async work => {
    if (now() < pausedUntil) return undefined;
    let timer;
    try {
      const client = await getClient(); // bounded by the connection's own connect timeout
      if (!client) throw new Error('no shared store');
      return await Promise.race([work(client), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('shared store timed out')), commandTimeoutMs);
      })]);
    } catch { pausedUntil = now() + pauseMs; return undefined; } finally { clearTimeout(timer); }
  };
  const name = key => `${prefix}:${key}`;
  const parse = raw => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } }; // unreadable = absent
  return {
    run, name,
    // The parsed values for `keys`, in order (null where absent), or undefined without a store.
    async getMany(keys) {
      const values = await run(client => client.mGet(keys.map(name)));
      return Array.isArray(values) ? values.map(parse) : undefined;
    },
    set: (key, value, ttlMs) => run(client => client.set(name(key), JSON.stringify(value), { PX: ttlMs })),
  };
}

const validEntry = entry => entry && Number.isFinite(entry.at) && entry.payload && Array.isArray(entry.payload.services);

// The monitoring overview's view of that store: one copy, one lock and one cooldown per key.
export function valkeySnapshotStore(getClient, options = {}) {
  const json = valkeyJsonStore(getClient, { prefix: 'monitoring:overview:v2', ...options });
  return {
    // { entry, cooling } in one round trip, or undefined without a shared store.
    async read(key) {
      const values = await json.getMany([key, `${key}:cooldown`]);
      if (!values) return undefined;
      return { entry: validEntry(values[0]) ? values[0] : null, cooling: Boolean(values[1]) };
    },
    write: (key, entry, ttlMs) => json.set(key, entry, ttlMs),
    // true: this request queries Grafana; false: another request already is; undefined: no shared store.
    async acquire(key, token, ttlMs) {
      const reply = await json.run(client => client.set(json.name(`${key}:lock`), token, { NX: true, PX: ttlMs }));
      return reply === undefined ? undefined : reply === 'OK';
    },
    release: (key, token) => json.run(client => client.eval(RELEASE, { keys: [json.name(`${key}:lock`)], arguments: [token] })),
    cool: (key, ttlMs) => json.set(`${key}:cooldown`, 1, ttlMs),
  };
}

// Lets work that outlives the response finish on Vercel (the hook @vercel/functions' waitUntil uses).
export function keepAlive(promise) {
  try { globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(promise); } catch { /* not on Vercel */ }
}

export function createSnapshotCoordinator({
  store = null, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  background = keepAlive,
  freshMs = 30_000,          // a copy this recent is served as it is
  partialFreshMs = 10_000,   // a copy with gaps is replaced sooner
  deadlineMs = 1_500,        // how long a visitor waits for live data when a backup exists
  backupTtlMs = 7 * 86_400_000, // the backup is kept this long without being renewed
  preferCompleteMs = 300_000,   // a result with gaps does not replace a complete copy newer than this
  lockMs = 20_000,           // longer than one query round can take (two rounds of 8-second queries)
  cooldownMs = 15_000,       // quiet time after a failed query
  waitMs = 3_000, pollMs = 200,
} = {}) {
  const local = new Map(), inflight = new Map(), cooldowns = new Map();
  const fresh = entry => Boolean(entry) && now() - entry.at < (entry.payload.partial ? partialFreshMs : freshMs);
  const keep = (key, entry) => {
    // Keys carry the registry revision; a new revision retires everything kept for the old one.
    for (const map of [local, cooldowns]) for (const other of map.keys()) if (other !== key) map.delete(other);
    local.set(key, entry);
    return entry;
  };
  const unavailable = (message, retryAfter, busy = false) => Object.assign(new Error(message), { retryAfter, busy });
  const TIMED_OUT = Symbol('deadline');

  // Another request holds the lock. Its live result is worth a short wait: up to the deadline when
  // there is a backup to fall back on, longer when there is nothing else to show.
  async function waitForOtherQuery(key, backup) {
    for (let waited = 0; waited < (backup ? deadlineMs : waitMs); waited += pollMs) {
      await sleep(pollMs);
      const shared = await store.read(key);
      if (fresh(shared?.entry)) return { ...keep(key, shared.entry), state: 'SHARED' };
      if (shared?.cooling) break;
    }
    if (backup) return { ...backup, state: 'STALE' };
    throw unavailable('Monitoring data is being refreshed', 2, true);
  }

  // Queries Grafana once (if this request gets the lock) and settles with what a caller without a
  // deadline should be given.
  async function query(key, load, backup) {
    const token = randomUUID();
    const acquired = await store?.acquire(key, token, lockMs);
    if (acquired === false) return waitForOtherQuery(key, backup);
    try {
      const payload = await load();
      if (payload.partial && backup && !backup.payload.partial && now() - backup.at < preferCompleteMs) {
        throw new Error('Partial monitoring result');
      }
      const entry = keep(key, { payload, at: now() });
      await store?.write(key, entry, backupTtlMs);
      return { ...entry, state: 'MISS' };
    } catch (error) {
      cooldowns.set(key, now() + cooldownMs);
      await store?.cool(key, cooldownMs);
      if (backup) return { ...backup, state: 'STALE-ON-ERROR' };
      throw unavailable(error?.message || 'Monitoring data unavailable', Math.ceil(cooldownMs / 1000));
    } finally {
      if (acquired) await store.release(key, token);
    }
  }

  // Resolves to { payload, at, state } or rejects with an error carrying `retryAfter` (seconds) and
  // `busy` (true when another request is already querying and there is nothing to show yet).
  // state: HIT / SHARED (a copy from the last 30 seconds), MISS (queried now), BACKUP (live data
  // missed the deadline), STALE (another request is querying), STALE-ON-ERROR (the query failed).
  async function get(key, load) {
    let entry = local.get(key);
    if (fresh(entry)) return { ...entry, state: 'HIT' };
    // While this instance knows Grafana just failed, it answers from what it has without a round trip.
    if ((cooldowns.get(key) || 0) > now() && entry) return { ...entry, state: 'STALE-ON-ERROR' };
    const shared = await store?.read(key);
    if (shared?.entry && (!entry || shared.entry.at > entry.at)) entry = keep(key, shared.entry);
    if (fresh(entry)) return { ...entry, state: 'SHARED' };
    const backup = entry || null;
    if ((cooldowns.get(key) || 0) > now() || shared?.cooling) {
      if (backup) return { ...backup, state: 'STALE-ON-ERROR' };
      throw unavailable('Monitoring data unavailable', Math.ceil(cooldownMs / 1000));
    }
    // No await between this check and the set: one query per instance at a time.
    let running = inflight.get(key);
    if (!running) {
      running = query(key, load, backup).finally(() => inflight.delete(key));
      inflight.set(key, running);
      running.catch(() => {}); // a caller that left at the deadline must not leave it unhandled
      background(running.catch(() => {}));
    }
    if (!backup) return running;
    let timer;
    const first = await Promise.race([running, new Promise(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), deadlineMs); })])
      .finally(() => clearTimeout(timer));
    return first === TIMED_OUT ? { ...backup, state: 'BACKUP' } : first;
  }

  return { get };
}

// The HTTP side: status codes and cache headers for each outcome. `build` runs the Grafana queries.
export function createOverviewHandler({
  getToken, loadRegistry, build, snapshots, now = Date.now,
  freshSeconds = 30, // the CDN serves live data this long, and that much again while it fetches anew
} = {}) {
  return async function handler(req, res) {
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end(); }
    const token = getToken();
    if (!token) return res.status(503).json({ error: 'GRAFANA_RENDER_TOKEN not configured' });
    let registry;
    try { registry = await loadRegistry(); }
    catch { return res.status(503).json({ error: 'Monitoring registry unavailable' }); }
    const { catalog, revision } = registry;
    try {
      const { payload, at, state } = await snapshots.get(revision, () => build({ token, catalog, revision, now: now() }));
      const ageSeconds = Math.max(0, Math.floor((now() - at) / 1000));
      const live = ['HIT', 'SHARED', 'MISS'].includes(state) && !payload.partial;
      // Only live data is kept at the CDN; a backup must not get in the way of the next live answer.
      res.setHeader('Cache-Control', live
        ? `public, s-maxage=${Math.max(1, freshSeconds - ageSeconds)}, stale-while-revalidate=${freshSeconds}`
        : 'no-store');
      res.setHeader('X-Cache', state);
      return res.status(200).json(live ? payload : { ...payload, stale: true });
    } catch (error) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', String(error?.retryAfter || 15));
      // 503: another request is already fetching the data. 502: Grafana could not be queried.
      if (error?.busy) return res.status(503).json({ error: 'Monitoring data is being refreshed' });
      return res.status(502).json({ error: 'Failed to query metrics', message: error?.message });
    }
  };
}

// Live data first for any other upstream: the answer within `deadlineMs`, otherwise the last good
// answer kept under `key` (while the live call finishes and replaces it). Used for visitor numbers.
export async function liveOrBackup({ key, load, store, deadlineMs = 2_000, ttlMs = 7 * 86_400_000, background = keepAlive }) {
  const running = (async () => {
    const value = await load();
    await store?.set(key, { value, at: Date.now() }, ttlMs);
    return value;
  })();
  running.catch(() => {});
  background(running.catch(() => {}));
  let timer;
  const TIMED_OUT = Symbol('deadline');
  let first, failure;
  try {
    first = await Promise.race([running, new Promise(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), deadlineMs); })]);
  } catch (error) { failure = error; } finally { clearTimeout(timer); }
  if (!failure && first !== TIMED_OUT) return { value: first, source: 'live' };
  const saved = (await store?.getMany([key]))?.[0];
  if (saved && 'value' in saved) return { value: saved.value, source: 'backup', at: saved.at };
  if (failure) throw failure;
  return { value: await running, source: 'live' }; // nothing kept yet: wait for the live answer
}
