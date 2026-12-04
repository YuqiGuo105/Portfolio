import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchForwardReceipt } from '../src/lib/referral/forwardWatch.mjs';

function harness(options = {}) {
  const timers = new Map(), receipts = []; let key = 0, reads = 0, errors = 0, stops = 0;
  const stop = watchForwardReceipt({ id: 'mail', read: async () => { reads++; return { id: 'mail', state: 'queued' }; },
    onReceipt: value => receipts.push(value), onError: () => errors++, onStop: () => stops++, visible: () => true,
    schedule: (fn, ms) => { timers.set(++key, { fn, ms }); return key; }, cancel: id => timers.delete(id), ...options });
  const tick = async ms => { const entry = [...timers].find(([, value]) => value.ms === ms); assert.ok(entry, `timer ${ms}`); timers.delete(entry[0]); await entry[1].fn(); };
  return { timers, receipts, stop, tick, counts: () => ({ reads, errors, stops }) };
}

test('receipt polling is sequential, bounded to one minute, and never sends email', async () => {
  const h = harness(); await h.tick(1200); await h.tick(3000);
  assert.equal(h.counts().reads, 2); assert.equal(h.receipts.length, 2);
  await h.tick(60000); assert.equal(h.counts().stops, 1); assert.equal(h.timers.size, 0);
});

test('accepted and failed receipts end polling; mismatched receipts are not displayed', async () => {
  for (const state of ['accepted', 'failed']) {
    const h = harness({ read: async () => ({ id: 'mail', state }) });
    await h.tick(1200); assert.equal(h.receipts[0].state, state); assert.equal(h.timers.size, 0);
  }
  const h = harness({ read: async () => ({ id: 'another-email', state: 'accepted' }) });
  await h.tick(1200); assert.equal(h.counts().errors, 1); assert.equal(h.receipts.length, 0);
});

test('network failures keep sending state unknown, not failed; hidden tabs do not query', async () => {
  const h = harness({ read: async () => { throw new Error('offline'); } });
  await h.tick(1200); assert.equal(h.counts().errors, 1); assert.equal(h.receipts.length, 0); assert.equal(h.timers.size, 0);
  const hidden = harness({ visible: () => false }); await hidden.tick(1200); await hidden.tick(3000);
  assert.equal(hidden.counts().reads, 0); hidden.stop(); assert.equal(hidden.timers.size, 0);
});

test('closing the request cancels an in-flight check and ignores a late response', async () => {
  let resolve, signal;
  const h = harness({ read: (_id, options) => { signal = options.signal; return new Promise(done => { resolve = done; }); } });
  const work = h.tick(1200); h.stop(); assert.equal(signal.aborted, true);
  resolve({ id: 'mail', state: 'accepted' }); await work;
  assert.equal(h.receipts.length, 0); assert.equal(h.timers.size, 0);
});

test('a hung status check times out without claiming the email failed', async () => {
  let signal;
  const h = harness({ read: (_id, options) => { signal = options.signal; return new Promise(() => {}); } });
  const work = h.tick(1200); await h.tick(8000); await work;
  assert.equal(signal.aborted, true); assert.equal(h.counts().errors, 1); assert.equal(h.receipts.length, 0); assert.equal(h.timers.size, 0);
});
