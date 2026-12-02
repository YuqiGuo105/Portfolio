import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMetricsPoller } from '../src/lib/monitoringPoller.mjs';

// Hand-driven timers, a document whose visibility the test flips, and scripted responses.
function harness({ hidden = false, responses = [] } = {}) {
  const h = { clock: 1_000_000, timeouts: [], intervals: [], fetches: 0, data: [], settled: 0, errors: 0, listeners: {} };
  h.doc = { hidden, addEventListener: (name, fn) => { h.listeners[name] = fn; }, removeEventListener: name => { delete h.listeners[name]; } };
  const timers = {
    setTimeout: (fn, ms) => { const timer = { fn, ms, live: true }; h.timeouts.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.live = false; },
    setInterval: (fn, ms) => { const timer = { fn, ms, live: true }; h.intervals.push(timer); return timer; },
    clearInterval: timer => { if (timer) timer.live = false; },
  };
  const ok = (ageMs = 0) => ({ ok: true, json: async () => ({ services: [{}], updatedAt: new Date(h.clock - ageMs).toISOString() }) });
  const fail = (status, retryAfter) => ({ ok: false, status, headers: { get: name => (name === 'Retry-After' ? retryAfter ?? null : null) } });
  h.ok = ok; h.fail = fail;
  h.poller = createMetricsPoller({ doc: h.doc, timers, now: () => h.clock, random: () => 0.5,
    fetchImpl: async url => { assert.equal(url, '/api/metrics'); const next = responses[Math.min(h.fetches++, responses.length - 1)]; return typeof next === 'function' ? next(h) : next; },
    onData: json => h.data.push(json), onSettled: () => { h.settled++; }, onError: () => { h.errors++; } });
  h.flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  h.pending = () => h.timeouts.filter(timer => timer.live);
  h.fire = async timer => { timer.live = false; h.clock += timer.ms; timer.fn(); await h.flush(); };
  h.tick = async () => { h.clock += 30000; h.intervals[0].fn(); await h.flush(); };
  return h;
}

test('a visible page loads at once and then every 30 seconds', async () => {
  const h = harness({ responses: [h => h.ok()] });
  h.poller.start(); await h.flush();
  assert.equal(h.fetches, 1); assert.equal(h.data.length, 1); assert.equal(h.settled, 1);
  assert.equal(h.intervals[0].ms, 30000); assert.equal(h.pending().length, 0);
  await h.tick(); assert.equal(h.fetches, 2);
});

test('a page that loads in a background tab fetches the moment the tab is shown, not at the next tick', async () => {
  const h = harness({ hidden: true, responses: [h => h.ok()] });
  h.poller.start(); await h.flush();
  assert.equal(h.fetches, 0); assert.equal(h.settled, 0); // still showing placeholders
  await h.tick(); assert.equal(h.fetches, 0);              // hidden tabs do not poll
  h.clock += 4000; h.doc.hidden = false; h.listeners.visibilitychange(); await h.flush();
  assert.equal(h.fetches, 1); assert.equal(h.data.length, 1); assert.equal(h.settled, 1);
  // Coming back to a tab that loaded recently does not add a request.
  h.doc.hidden = true; h.listeners.visibilitychange(); h.clock += 5000; h.doc.hidden = false; h.listeners.visibilitychange(); await h.flush();
  assert.equal(h.fetches, 1);
  h.clock += 30000; h.listeners.visibilitychange(); await h.flush();
  assert.equal(h.fetches, 2);
});

test('a failed load is retried after about 2 and 5 seconds while the placeholders stay', async () => {
  const h = harness({ responses: [h => h.fail(502), h => h.fail(502), h => h.ok()] });
  h.poller.start(); await h.flush();
  assert.equal(h.settled, 0); assert.deepEqual(h.pending().map(timer => timer.ms), [2500]);
  await h.fire(h.pending()[0]);
  assert.equal(h.settled, 0); assert.deepEqual(h.pending().map(timer => timer.ms), [5500]);
  await h.fire(h.pending()[0]);
  assert.equal(h.fetches, 3); assert.equal(h.data.length, 1); assert.equal(h.settled, 1); assert.equal(h.errors, 0);
});

test('the server\'s Retry-After is followed, up to ten seconds', async () => {
  const h = harness({ responses: [h => h.fail(503, '2'), h => h.fail(502, '15'), h => h.ok()] });
  h.poller.start(); await h.flush();
  assert.deepEqual(h.pending().map(timer => timer.ms), [2500]);
  await h.fire(h.pending()[0]);
  assert.deepEqual(h.pending().map(timer => timer.ms), [10500]);
});

test('after the quick retries it settles and goes back to the 30-second rhythm without extra requests', async () => {
  const h = harness({ responses: [h => h.fail(502)] });
  h.poller.start(); await h.flush();
  await h.fire(h.pending()[0]); await h.fire(h.pending()[0]);
  assert.equal(h.fetches, 3); assert.equal(h.settled, 1); assert.equal(h.errors, 1); assert.equal(h.pending().length, 0);
  await h.tick(); await h.tick();
  assert.equal(h.fetches, 5); assert.equal(h.pending().length, 0); // one request per tick while the outage lasts
});

test('an old copy from the CDN is followed by a quick second request, at most twice in a row', async () => {
  const h = harness({ responses: [h => h.ok(240_000), h => h.ok(240_000), h => h.ok(240_000), h => h.ok(2_000)] });
  h.poller.start(); await h.flush();
  assert.equal(h.data.length, 1); assert.deepEqual(h.pending().map(timer => timer.ms), [3000]);
  await h.fire(h.pending()[0]); await h.fire(h.pending()[0]);
  assert.equal(h.fetches, 3); assert.equal(h.pending().length, 0);
  await h.tick();
  assert.equal(h.fetches, 4); assert.equal(h.pending().length, 0);
});

test('overlapping triggers share one request, and nothing happens after the card is removed', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const h = harness({ responses: [async h => { await gate; return h.ok(); }] });
  h.poller.start(); await h.flush();
  h.intervals[0].fn(); h.listeners.visibilitychange(); await h.flush();
  assert.equal(h.fetches, 1);
  h.poller.stop(); release(); await h.flush();
  assert.equal(h.data.length, 0); assert.equal(h.settled, 0);
  assert.equal(h.intervals[0].live, false); assert.equal(h.listeners.visibilitychange, undefined);
});

test('the card uses this loop and keeps its 30-second refresh', () => {
  const component = readFileSync(new URL('../src/components/DashboardPanels.js', import.meta.url), 'utf8');
  assert.match(component, /createMetricsPoller\(\{\s*intervalMs: 30000,/);
  assert.doesNotMatch(component, /fetch\("\/api\/metrics"\)/);
});
