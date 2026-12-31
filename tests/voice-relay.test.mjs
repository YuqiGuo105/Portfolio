import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, request } from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { createVoiceRelay, signTicket, verifyTicket, createBudgetStore } from '../services/voice/relay.mjs';
import { createVoiceProxy } from '../src/lib/voice/productionProxy.mjs';
import { QWEN_MODEL } from '../src/lib/voice/qwenProtocol.mjs';
import { BUILT_IN_GUIDE, VOICE_NOTICE_PREFIX } from '../src/lib/voice/protocol.mjs';

const secret = 'test-only-voice-secret-'.repeat(3);
const origin = 'https://www.yuqi.site';
const page = { path: '/', text: 'Public page' };
const profile = { status: 'EVIDENCE_FOUND', facts: ['Syracuse University; University of Liverpool.'] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const qwenEnv = { VOICE_PROVIDER: 'qwen', QWEN_LIVE_API_KEY: 'qwen-test-only-private', QWEN_LIVE_WORKSPACE_ID: 'test-workspace' };
const recordingEnv = { VOICE_RECORD_TRANSCRIPTS: 'true', SUPABASE_URL: 'https://history.test', SUPABASE_SERVICE_ROLE_KEY: 'history-test-only-private' };
const emit = (provider, event) => provider.emit('message', Buffer.from(JSON.stringify(event)));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function waitFor(check) {
  for (let i = 0; i < 200; i++) { if (check()) return; await pause(5); }
  assert.fail('Expected condition did not become true');
}

// The allowance as db/voice-budget.sql keeps it: one line, the newest caller has it, and an attempt
// that never connected is continued by the next one instead of being counted again.
function store() {
  let calls = 0, active = null, claimed = false;
  return async (action, ticket) => {
    if (action === 'claim') {
      if (ticket !== active || claimed) return { allowed: false, remainingCalls: 5 - calls };
      claimed = true;
    }
    if (action === 'release' && active === ticket) { active = null; claimed = false; }
    if (action === 'reserve') {
      const retry = active !== null && !claimed;
      if (!retry && calls >= 5) return { allowed: false, reason: 'daily_limit', remainingCalls: 0 };
      if (!retry) calls++;
      active = ticket; claimed = false;
    }
    return { allowed: true, remainingCalls: 5 - calls, expiresAt: new Date(Date.now() + 120000).toISOString(),
      ...(ticket ? { holds: ticket === active } : {}) };
  };
}

async function fixture(options = {}) {
  const { env: overrides, fetchImpl, autoSetup = true, ...relayOptions } = options;
  const providers = [], requests = [], connections = []; let tokens = 0;
  const env = { NODE_ENV: 'production', VOICE_PROVIDER: 'google', VOICE_ENABLED: 'true', VOICE_GATEWAY_TOKEN: secret, GEMINI_API_KEY: 'never-browser',
    VOICE_PUBLIC_URL: 'https://relay.example', VOICE_RECORD_TRANSCRIPTS: 'false', ...overrides };
  // The site guide is read over MCP in production; here it is this build's own copy unless a test says otherwise.
  const relay = createVoiceRelay({ env, budget: store(), loadProfile: async () => profile, loadGuide: async () => BUILT_IN_GUIDE,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (url !== 'https://generativelanguage.googleapis.com/v1beta/auth_tokens') {
        assert.ok(fetchImpl, 'Unexpected network request'); return fetchImpl(url, init);
      }
      tokens++;
      const setup = JSON.parse(init.body).bidiGenerateContentSetup;
      assert.equal(setup.model, 'models/gemini-3.8-live');
      assert.equal(setup.generationConfig.maxOutputTokens, 512);
      return { ok: true, json: async () => ({ name: 'auth_tokens/private' }) };
    },
    connect: (url, options) => {
      connections.push({ url, options });
      const remote = new EventEmitter(); remote.readyState = 1; remote.bufferedAmount = 0; remote.messages = [];
      remote.send = raw => {
        const msg = JSON.parse(raw); remote.messages.push(msg);
        if (autoSetup && msg.setup) queueMicrotask(() => emit(remote, { setupComplete: {} }));
        if (autoSetup && msg.type === 'session.update') queueMicrotask(() => emit(remote, { type: 'session.updated' }));
      };
      remote.terminate = () => { if (remote.readyState === 3) return; remote.readyState = 3; remote.emit('close'); };
      providers.push(remote); queueMicrotask(() => {
        remote.emit('open');
        if (env.VOICE_PROVIDER === 'qwen') emit(remote, { type: 'session.created' });
      }); return remote;
    }, ...relayOptions });
  const server = createServer(relay.http); server.on('upgrade', relay.upgrade); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, relay, providers, requests, connections, tokens: () => tokens,
    reserve: async () => {
      const res = await fetch(`${base}/session`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, body: JSON.stringify({ page, origin }) });
      return { status: res.status, data: await res.json() };
    },
    close: async () => { await relay.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
    open: async (ticket, { waitReady = true } = {}) => {
      const client = new WebSocket(base.replace('http:', 'ws:') + '/voice', { origin });
      const events = []; client.on('message', raw => events.push(JSON.parse(raw.toString())));
      const closed = once(client, 'close');
      await once(client, 'open'); client.send(JSON.stringify({ type: 'connect', ticket }));
      if (waitReady) await waitFor(() => events.some(e => e.setupComplete) || client.readyState === 3);
      return { client, events, closed };
    },
  };
}

test('only a durable log wakes the Agent with a scoped workload token and no conversation data', async t => {
  const { createVoiceModelLog } = await import('../services/voice/modelLog.mjs');
  const endpoint = 'https://portfolio-agent-service-y45c2mnbja-uc.a.run.app/internal/model-logs/dispatch';
  const warnings = [];
  t.mock.method(console, 'warn', entry => warnings.push(JSON.parse(entry).event));
  let calls, mode;
  t.mock.method(https, 'request', (url, init) => {
    calls.push({ url, init });
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = () => {
      if (mode === 'network') return req.emit('error', new Error('private'));
      req.emit('finish');
      if (mode === 'dropped') return req.emit('error', new Error('private'));
      req.emit('response', { statusCode: mode === 'unavailable' ? 503 : 204, resume() {} });
    };
    return req;
  });
  for (mode of ['ok','disabled','not_saved','unavailable','network','dropped']) {
    calls = [];
    const log = createVoiceModelLog({
      env: { ...recordingEnv, VOICE_MODEL_LOGS: 'true', VOICE_LOG_DISPATCH: String(mode !== 'disabled') },
      model: 'qwen', provider: 'Qwen', conversationId: 'private-id', now: Date.now,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.startsWith(recordingEnv.SUPABASE_URL)) return { ok: mode !== 'not_saved', status: 400 };
        if (url.startsWith('http://metadata.google.internal/')) return { ok: true, text: async () => 'test-identity' };
        assert.fail('unexpected fetch');
      },
    });
    await log.close('client_hangup', true);
    if (mode === 'disabled' || mode === 'not_saved') { assert.equal(calls.length, 1); continue; }
    assert.equal(calls.length, 3);
    assert.equal(new URL(calls[1].url).searchParams.get('audience'), endpoint);
    assert.equal(calls[1].init.headers['Metadata-Flavor'], 'Google');
    assert.equal(calls[2].url, endpoint);
    assert.equal(calls[2].init.method, 'POST');
    assert.deepEqual(calls[2].init.headers, { 'X-Model-Log-Identity': 'test-identity' });
    assert.equal(calls[2].init.agent, false);
    assert.equal(calls[2].init.body, undefined);
  }
  assert.deepEqual(warnings, ['voice_model_log_not_saved','voice_dispatch_rejected',
    'voice_dispatch_deferred','voice_dispatch_unconfirmed']);
});

test('a stalled identity lookup cannot delay the end signal or duplicate the stored summary', { timeout: 5000 }, async t => {
  const rows = [], warnings = [];
  t.mock.method(console, 'warn', entry => warnings.push(JSON.parse(entry)));
  const f = await fixture({
    env: { ...qwenEnv, ...recordingEnv, VOICE_MODEL_LOGS: 'true', VOICE_LOG_DISPATCH: 'true' },
    fetchImpl: async (url, init) => {
      if (url.includes('/outbox_event?')) rows.push(JSON.parse(init.body).id);
      if (url.startsWith('http://metadata.google.internal/')) {
        await once(init.signal, 'abort');
        throw init.signal.reason;
      }
      return { ok: true };
    },
  });
  try {
    const call = await f.open((await f.reserve()).data.ticket);
    call.client.send(JSON.stringify({ type: 'hangup' }));
    await waitFor(() => call.events.some(e => e.type === 'relay.ended'));
    assert.equal(f.providers[0].readyState, 3);
    assert.deepEqual(warnings, []);
    await call.closed;
    assert.equal(rows.length, 1);
    assert.deepEqual(warnings, [{ event: 'voice_dispatch_deferred', id: rows[0] }]);
  } finally { await f.close(); }
});

test('a slow Agent cannot hold the call, next connection or socket open', { timeout: 12000 }, async t => {
  const db = deferred(), release = deferred(), warnings = [], summaries = [];
  let requests = 0;
  t.mock.method(console, 'warn', entry => warnings.push(JSON.parse(entry).event));
  const agent = createServer(async (req, res) => {
    requests++;
    assert.equal(req.headers['x-model-log-identity'], 'test-identity');
    assert.equal(req.method, 'POST');
    for await (const chunk of req) assert.equal(chunk.length, 0);
    await release.promise;
    res.writeHead(204).end();
  });
  agent.listen(0, '127.0.0.1');
  await once(agent, 'listening');
  let received = 0;
  t.mock.method(https, 'request', (_url, init) => {
    const outgoing = request('http://127.0.0.1:' + agent.address().port, init);
    outgoing.once('response', () => { received++; });
    return outgoing;
  });
  const f = await fixture({
    env: { ...qwenEnv, ...recordingEnv, VOICE_MODEL_LOGS: 'true', VOICE_LOG_DISPATCH: 'true' },
    fetchImpl: async (url, init) => {
      if (url.includes('/outbox_event?')) {
        summaries.push(JSON.parse(init.body).id);
        await db.promise;
      }
      if (url.startsWith('http://metadata.google.internal/')) return { ok: true, text: async () => 'test-identity' };
      return { ok: true };
    },
  });
  try {
    const first = await f.open((await f.reserve()).data.ticket);
    first.client.send(JSON.stringify({ type: 'hangup' }));
    await waitFor(() => first.events.some(e => e.type === 'relay.ended'));
    assert.equal(f.providers[0].readyState, 3);
    assert.equal(requests, 0, 'never signal an uncommitted row');
    const second = await f.open((await f.reserve()).data.ticket);
    assert.ok(second.events.some(e => e.setupComplete));
    db.resolve();
    second.client.send(JSON.stringify({ type: 'hangup' }));
    await waitFor(() => first.client.readyState === 3 && second.client.readyState === 3 && requests === 2);
    assert.equal(new Set(summaries).size, 2);
    for (const call of [first, second]) {
      assert.deepEqual(call.events.filter(e => e.type?.startsWith('relay.')).map(e => e.type),
        ['relay.ended', 'relay.closed']);
    }
    await pause(4600);
    assert.equal(received, 0);
    release.resolve();
    await waitFor(() => received === 2);
    assert.deepEqual(warnings, []);
  } finally {
    db.resolve(); release.resolve();
    await f.close();
    agent.closeAllConnections(); agent.close();
  }
});

for (const scenario of ['complete', 'interrupted', 'google']) {
  test('voice model logs: private, idempotent summary for ' + scenario, async () => {
    const rows = [];
    let conversationId;
    const f = await fixture({
      env: { ...qwenEnv, ...recordingEnv, VOICE_PROVIDER: scenario === 'google' ? 'google' : 'qwen', VOICE_MODEL_LOGS: 'true' },
      fetchImpl: async (url, init) => {
        if (url.includes('/conversation?on_conflict')) conversationId = JSON.parse(init.body).id;
        if (url.includes('/outbox_event?on_conflict=id')) {
          rows.push(JSON.parse(init.body));
          if (rows.length === 1) return { ok: false, status: 503 };
        }
        return { ok: true };
      },
    });
    try {
      const call = await f.open((await f.reserve()).data.ticket);
      const provider = f.providers[0];
      if (scenario === 'google') emit(provider, { usageMetadata: { totalTokenCount: 99 }, error: {} });
      else {
        for (const id of ['a', 'b']) {
          emit(provider, { type: 'response.created', response: { id } });
          emit(provider, { type: 'response.audio_transcript.delta', response_id: id, delta: 'PRIVATE_TEST' });
          if (scenario === 'interrupted' && id === 'b') break;
          const event = { type: 'response.done', response: { id, status: 'completed',
            usage: { input_tokens: 7, output_tokens: 6, total_tokens: 13 } } };
          emit(provider, event);
          emit(provider, event);
        }
        call.client.send(JSON.stringify({ type: 'hangup' }));
      }
      await call.closed;
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0], rows[1]);
      assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_TEST|Public page|history-test-only/);
      const summary = rows[0].payload_json;
      assert.ok(conversationId);
      assert.equal(summary.runId, conversationId);
      assert.equal(summary.status, scenario === 'google' ? 'failed' : 'success');
      assert.equal(summary.payload.operation, 'voice_live');
      assert.deepEqual(summary.payload.usage, scenario === 'complete' ? { inputTokens: 14, outputTokens: 12 } : {});
    } finally { await f.close(); }
  });
}

test('signed one-use ticket rejects altered payloads, foreign origins, expiry and private context', () => {
  const now = Date.now();
  const payload = { nonce: 'a'.repeat(64), origin, exp: now + 29000, page };
  const ticket = signTicket(payload, secret);
  assert.equal(verifyTicket(ticket, secret, origin, now).page.path, '/');
  for (const args of [[ticket + 'x', secret, origin, now], [ticket, secret, 'https://evil.test', now], [ticket, secret, origin, now + 30000], [signTicket({ ...payload, page: { path: '/admin/visitors' } }, secret), secret, origin, now]]) {
    assert.throws(() => verifyTicket(...args));
  }
});

test('two relay instances share one line and one allowance; status and refresh do not spend or renew it', async () => {
  const budget = store(); const a = await fixture({ budget }), b = await fixture({ budget });
  try {
    const attempts = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).reserve()));
    assert.equal(attempts.filter(x => x.status === 200).length, 12, 'nobody is turned away while the line is only reserved');
    assert.equal(a.tokens() + b.tokens(), 0);
    // Twelve attempts that never connected are one call, and only the newest ticket has the line.
    const first = await a.reserve();
    assert.equal(first.data.ticket === attempts[0].data.ticket, false);
    assert.equal(JSON.stringify(first.data).includes('never-browser'), false);
    assert.equal((await b.open(attempts[0].data.ticket)).client.readyState, 3, 'a ticket that lost the line starts nothing');
    assert.equal(a.tokens() + b.tokens(), 0);
    const { client, events } = await a.open(first.data.ticket);
    assert.ok(events.some(x => x.setupComplete)); client.close(); await once(client, 'close'); await pause(10);
    for (let i = 0; i < 4; i++) {
      const ticket = await b.reserve(); assert.equal(ticket.status, 200);
      const call = await b.open(ticket.data.ticket); call.client.close(); await once(call.client, 'close'); await pause(10);
    }
    assert.equal((await a.reserve()).status, 429);
    assert.equal((await b.reserve()).status, 429);
    assert.equal(a.tokens() + b.tokens(), 5);
    const status = await (await fetch(`${a.base}/session`, { headers: { Authorization: `Bearer ${secret}` } })).json();
    assert.equal(status.dailyLimit, 5); assert.equal(status.remainingCalls, 0);
  } finally { await a.close(); await b.close(); }
});

test('relay relays only PCM, supplies truthful tools server-side, blocks setup injection and ticket replay', async () => {
  const f = await fixture();
  try {
    const reservation = await f.reserve(); const { client, events } = await f.open(reservation.data.ticket);
    assert.ok(events.some(x => x.setupComplete));
    assert.equal(f.providers[0].messages.filter(x => x.clientContent).length, 1);
    assert.match(f.providers[0].messages.find(x => x.clientContent).clientContent.turns[0].parts[0].text, /Mr\. Pot/);
    f.providers[0].emit('message', Buffer.from('{"setupComplete":{}}'));
    assert.equal(f.providers[0].messages.filter(x => x.clientContent).length, 1, 'greeting is sent only once');
    client.send(JSON.stringify({ realtimeInput: { audio: { data: Buffer.alloc(3200).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
    await pause(10); assert.ok(f.providers[0].messages.some(x => x.realtimeInput));
    f.providers[0].emit('message', Buffer.from(JSON.stringify({ toolCall: { functionCalls: [{ id: 'p', name: 'get_profile', args: {} }] } })));
    assert.deepEqual(f.providers[0].messages.at(-1).toolResponse.functionResponses[0].response, profile);
    client.send(JSON.stringify({ setup: { model: 'expensive-other-model' } }));
    await once(client, 'close');
    assert.equal(f.providers[0].readyState, 3);
    const replay = await f.open(reservation.data.ticket);
    assert.equal(replay.client.readyState, 3);
    assert.equal(f.tokens(), 1);
  } finally { await f.close(); }
});

test('server enforces usage cutoff even when the browser ignores the client timer', async () => {
  const f = await fixture();
  try {
    const reservation = await f.reserve(); const call = await f.open(reservation.data.ticket);
    f.providers[0].emit('message', Buffer.from(JSON.stringify({ usageMetadata: { totalTokenCount: 17000 } })));
    await once(call.client, 'close');
    assert.ok(call.events.some(e => e.reason === 'usage_limit'));
    assert.equal(f.providers[0].readyState, 3);
  } finally { await f.close(); }
});

test('database outages, missing profile and unauthenticated requests never reach Google', async () => {
  for (const options of [{ budget: async () => { throw new Error('DB down'); } }, { loadProfile: async () => ({ status: 'UNAVAILABLE' }) }]) {
    const f = await fixture(options);
    try {
      assert.equal((await fetch(`${f.base}/session`)).status, 401);
      const reservation = await f.reserve();
      if (reservation.status === 200) { const c = await f.open(reservation.data.ticket); assert.equal(c.client.readyState, 3); }
      else assert.equal(reservation.status, 503);
      assert.equal(f.tokens(), 0);
    } finally { await f.close(); }
  }
});

test('profile preflight failures never reserve a daily call or contact a model', async () => {
  const actions = [];
  let ready = false;
  const budget = store();
  const f = await fixture({ env: qwenEnv,
    budget: (...args) => { actions.push(args[0]); return budget(...args); },
    loadProfile: async () => ready ? profile : { status: 'UNAVAILABLE' },
  });
  try {
    const unavailable = await f.reserve();
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.data.reason, 'profile_unavailable');
    assert.deepEqual(actions, []);
    assert.equal(f.providers.length, 0);
    ready = true;
    const available = await f.reserve();
    assert.equal(available.status, 200);
    assert.deepEqual(actions, ['reserve']);
  } finally { await f.close(); }
});

test('the server deadline ends the provider independently of browser timers', async () => {
  const base = store();
  const budget = async (...args) => ({ ...await base(...args), expiresAt: new Date(Date.now() + 140).toISOString() });
  const f = await fixture({ budget });
  try {
    const reservation = await f.reserve(); const call = await f.open(reservation.data.ticket);
    assert.ok(call.events.some(e => e.setupComplete));
    await once(call.client, 'close');
    assert.ok(call.events.some(e => e.reason === 'time_limit'));
    assert.equal(f.providers[0].readyState, 3);
  } finally { await f.close(); }
});

test('output and message flood limits disconnect the upstream', async () => {
  for (const kind of ['output', 'flood']) {
    const f = await fixture();
    try {
      const reservation = await f.reserve(); const call = await f.open(reservation.data.ticket);
      const closed = once(call.client, 'close');
      if (kind === 'output') {
        for (let i = 0; i < 61; i++) {
          f.providers[0].emit('message', Buffer.from(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(48000).toString('base64') } }] } } })));
          await pause(2);
        }
      } else for (let i = 0; i < 30; i++) call.client.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      await closed;
      assert.equal(f.providers[0].readyState, 3);
      assert.ok(call.events.some(e => e.reason === (kind === 'output' ? 'output_limit' : 'invalid_request')));
      assert.equal(f.tokens(), 1);
    } finally { await f.close(); }
  }
});

test('budget REST client rejects bad storage responses without fallback', async () => {
  for (const response of [{ ok: false }, { ok: true, json: async () => ({}) }]) {
    const budget = createBudgetStore({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'secret' }, async () => response);
    await assert.rejects(budget('reserve', 'a'.repeat(64)));
  }
});

test('production proxy rejects other origins and private pages before making network calls', async () => {
  let calls = 0;
  const handler = createVoiceProxy({ env: { NODE_ENV: 'production', VOICE_ENABLED: 'true', VOICE_RELAY_URL: 'https://relay.test', VOICE_GATEWAY_TOKEN: secret }, fetchImpl: async () => { calls++; throw new Error('unexpected'); } });
  for (const [site, body, expected] of [['https://evil.test', { page }, 403], [origin, { page: { path: '/admin/visitors' } }, 400]]) {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
    await handler({ method: 'POST', headers: { origin: site, 'content-type': 'application/json' }, body }, res);
    assert.equal(res.code, expected);
  }
  assert.equal(calls, 0);
});

test('Qwen uses the shared five-per-day allowance, normalized setup, fixed greeting and server tools', async () => {
  const budget = store();
  const options = { env: { ...qwenEnv, GEMINI_API_KEY: undefined }, budget };
  const a = await fixture(options), b = await fixture(options);
  try {
    const status = await (await fetch(`${a.base}/session`, { headers: { Authorization: `Bearer ${secret}` } })).json();
    assert.equal(status.provider, 'Qwen'); assert.equal(status.model, QWEN_MODEL);
    assert.equal(status.dailyLimit, 5); assert.equal(status.maxSeconds, 120); assert.equal(status.remainingCalls, 5);
    const attempts = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).reserve()));
    assert.equal(attempts.filter(result => result.status === 200).length, 8);
    for (let i = 0; i < 5; i++) {
      const f = i % 2 ? a : b;
      // The first of these continues the eight attempts above, which never connected: one call.
      const reservation = await f.reserve();
      assert.equal(reservation.status, 200); assert.equal(reservation.data.provider, 'Qwen'); assert.equal(reservation.data.maxSeconds, 120);
      const call = await f.open(reservation.data.ticket), provider = f.providers.at(-1);
      assert.equal(call.events.filter(event => event.setupComplete).length, 1);
      emit(provider, { type: 'session.created' }); emit(provider, { type: 'session.updated' });
      assert.equal(provider.messages.filter(event => event.type === 'session.update').length, 1);
      assert.equal(provider.messages.filter(event => event.type === 'response.create').length, 1);
      const setup = provider.messages.find(event => event.type === 'session.update');
      assert.equal(setup.session.max_tokens, 512); assert.equal(setup.session.audio.input.format.sample_rate, 16000);
      assert.match(provider.messages.find(event => event.item?.type === 'message').item.content[0].text, /Mr\. Pot/);
      if (i === 0) {
        call.client.send(JSON.stringify({ realtimeInput: { audio: { data: 'AAA=', mimeType: 'audio/pcm;rate=16000' } } }));
        call.client.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        await waitFor(() => provider.messages.some(event => event.type === 'input_audio_buffer.clear'));
        assert.equal(provider.messages.find(event => event.type === 'input_audio_buffer.append').audio, 'AAA=');
        emit(provider, { type: 'response.created', response: { id: 'tools' } });
        const tool = { type: 'response.function_call_arguments.done', response_id: 'tools', call_id: 'profile', name: 'get_profile', arguments: '{}' };
        emit(provider, tool); emit(provider, tool);
        assert.deepEqual(JSON.parse(provider.messages.find(event => event.item?.type === 'function_call_output').item.output), profile);
        emit(provider, { type: 'response.done', response: { id: 'tools', status: 'completed' } });
        assert.equal(provider.messages.filter(event => event.type === 'response.create').length, 2);
      }
      call.client.send(JSON.stringify({ type: 'hangup' })); await call.closed;
      assert.equal(provider.readyState, 3); assert.ok(call.events.some(event => event.reason === 'client_hangup'));
    }
    assert.equal((await a.reserve()).status, 429); assert.equal((await b.reserve()).status, 429);
    assert.equal(a.tokens() + b.tokens(), 0); assert.equal(a.providers.length + b.providers.length, 5);
    for (const { url, options } of [...a.connections, ...b.connections]) {
      assert.equal(url, `wss://test-workspace.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime?model=${QWEN_MODEL}`);
      assert.equal(options.headers.Authorization, `Bearer ${qwenEnv.QWEN_LIVE_API_KEY}`);
      assert.equal(options.handshakeTimeout, 10000); assert.equal(options.maxPayload, 1024 * 1024);
      assert.equal(options.followRedirects, false); assert.equal(options.perMessageDeflate, false);
    }
  } finally { await a.close(); await b.close(); }
});

test('provider selection fails closed and Google is only a configured rollback, never a Qwen fallback', async () => {
  for (const env of [{ ...qwenEnv, QWEN_LIVE_API_KEY: '' }, { ...qwenEnv, QWEN_LIVE_MODEL: 'unapproved' }, { VOICE_PROVIDER: 'unknown' }]) {
    const f = await fixture({ env });
    try { assert.equal((await f.reserve()).status, 503); assert.equal(f.tokens(), 0); assert.equal(f.providers.length, 0); }
    finally { await f.close(); }
  }
  const qwen = await fixture({ env: qwenEnv });
  try {
    const call = await qwen.open((await qwen.reserve()).data.ticket);
    emit(qwen.providers[0], { code: 'AccessDenied.Unpurchased', message: 'PRIVATE_PROVIDER_ERROR' }); await call.closed;
    assert.ok(call.events.some(event => event.reason === 'provider_unavailable'));
    assert.equal(qwen.tokens(), 0); assert.equal(qwen.providers.length, 1); assert.equal(JSON.stringify(call.events).includes('PRIVATE'), false);
  } finally { await qwen.close(); }
  const google = await fixture({ env: { ...qwenEnv, VOICE_PROVIDER: 'google' } });
  try {
    const reservation = await google.reserve(); assert.equal(reservation.data.provider, 'Google');
    const call = await google.open(reservation.data.ticket); assert.equal(google.tokens(), 1);
    assert.match(google.connections[0].url, /^wss:\/\/generativelanguage\.googleapis\.com\//);
    call.client.send(JSON.stringify({ type: 'hangup' })); await call.closed;
  } finally { await google.close(); }
});

test('Qwen retains the relay usage, audio output, turn, tool and client-input limits', async () => {
  for (const kind of ['usage', 'output', 'turns', 'tools', 'flood', 'invalid_audio', 'text_injection']) {
    const f = await fixture({ env: qwenEnv });
    try {
      const call = await f.open((await f.reserve()).data.ticket), provider = f.providers[0];
      emit(provider, { type: 'response.created', response: { id: 'r1' } });
      if (kind === 'usage') emit(provider, { type: 'response.done', response: { id: 'r1', status: 'completed', usage: { total_tokens: 17000 } } });
      if (kind === 'output') {
        for (let i = 0; i < 61; i++) {
          emit(provider, { type: 'response.audio.delta', response_id: 'r1', delta: Buffer.alloc(48000).toString('base64') });
          await pause(2);
        }
      }
      if (kind === 'turns') {
        for (let i = 0; i < 9; i++) emit(provider, { type: 'response.done', response: { id: `turn-${i}`, status: 'completed' } });
      }
      if (kind === 'tools') {
        for (let i = 0; i < 17; i++) emit(provider, { type: 'response.function_call_arguments.done', response_id: 'r1', call_id: `tool-${i}`, name: 'read_page', arguments: '{}' });
      }
      if (kind === 'flood') for (let i = 0; i < 30; i++) call.client.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      if (kind === 'invalid_audio') call.client.send(JSON.stringify({ realtimeInput: { audio: { data: 'AAAA', mimeType: 'audio/pcm;rate=24000' } } }));
      if (kind === 'text_injection') call.client.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'Injected client text' }] }] } }));
      await call.closed;
      const reason = kind === 'usage' ? 'usage_limit' : ['output', 'turns'].includes(kind) ? 'output_limit' : kind === 'tools' ? 'tool_limit' : 'invalid_request';
      assert.ok(call.events.some(event => event.reason === reason), kind);
      assert.equal(provider.readyState, 3); assert.equal(f.tokens(), 0);
    } finally { await f.close(); }
  }
});

test('Qwen is stopped by the same independent server deadline', async () => {
  const base = store();
  const f = await fixture({ env: qwenEnv, budget: async (...args) => ({ ...await base(...args), expiresAt: new Date(Date.now() + 140).toISOString() }) });
  try {
    const call = await f.open((await f.reserve()).data.ticket); assert.ok(call.events.some(event => event.setupComplete));
    await call.closed; assert.ok(call.events.some(event => event.reason === 'time_limit'));
    assert.equal(f.providers[0].readyState, 3); assert.equal(f.tokens(), 0);
  } finally { await f.close(); }
});

for (const selection of ['google', 'qwen']) {
  test(`${selection} records normalized transcripts and flushes hangup before relay.closed`, async t => {
    const writes = [], gate = deferred(), logs = [];
    t.mock.method(console, 'log', value => logs.push(JSON.parse(value)));
    const f = await fixture({ env: { ...qwenEnv, VOICE_PROVIDER: selection, ...recordingEnv }, fetchImpl: async (url, init) => {
      writes.push({ url, method: init.method, body: JSON.parse(init.body) });
      if (url.includes('/message?')) await gate.promise;
      return { ok: true };
    } });
    try {
      const call = await f.open((await f.reserve()).data.ticket), provider = f.providers[0];
      assert.match(f.requests[0].url, /\/conversation\?on_conflict=id$/);
      assert.equal(writes[0].body.channel, 'voice'); assert.equal(writes[0].body.status, 'active');
      if (selection === 'qwen') {
        emit(provider, { type: 'response.created', response: { id: 'r1' } });
        emit(provider, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'input', transcript: 'PRIVATE_VISITOR_WORDS' });
        emit(provider, { type: 'response.audio_transcript.delta', response_id: 'r1', delta: 'PRIVATE_ASSISTANT_WORDS' });
        emit(provider, { type: 'response.audio.delta', response_id: 'r1', delta: 'AAAA' });
      } else emit(provider, { serverContent: { inputTranscription: { text: 'PRIVATE_VISITOR_WORDS' },
        outputTranscription: { text: 'PRIVATE_ASSISTANT_WORDS' }, modelTurn: { parts: [{ inlineData: { data: 'AAAA', mimeType: 'audio/pcm;rate=24000' } }] } } });
      call.client.send(JSON.stringify({ type: 'hangup' }));
      await waitFor(() => writes.some(write => write.url.includes('/message?')));
      assert.equal(provider.readyState, 3, 'provider stops before storage finishes');
      assert.equal(call.client.readyState, WebSocket.OPEN, 'request stays open while storage flushes');
      assert.equal(call.events.some(event => event.type === 'relay.closed'), false);
      const sent = provider.messages.length;
      call.client.send(JSON.stringify({ realtimeInput: { audio: { data: 'AAAA', mimeType: 'audio/pcm;rate=16000' } } }));
      call.client.send(JSON.stringify({ type: 'hangup' }));
      emit(provider, selection === 'qwen' ? { type: 'response.audio_transcript.delta', response_id: 'r1', delta: 'LATE_WORDS' }
        : { serverContent: { outputTranscription: { text: 'LATE_WORDS' } } });
      await pause(20); assert.equal(provider.messages.length, sent);
      gate.resolve(); await call.closed;
      const end = call.events.find(event => event.type === 'relay.closed');
      assert.equal(end.reason, 'client_hangup'); assert.equal(end.conversationId, writes[0].body.id);
      assert.equal(call.events.filter(event => event.type === 'relay.closed').length, 1);
      const rows = writes.filter(write => write.url.includes('/message?')).flatMap(write => write.body);
      assert.deepEqual(rows.map(row => [row.role, row.content]), [['user', 'PRIVATE_VISITOR_WORDS'], ['assistant', 'PRIVATE_ASSISTANT_WORDS']]);
      assert.ok(rows.every(row => row.conversation_id === end.conversationId && row.metadata_json.provider === (selection === 'qwen' ? 'Qwen' : 'Google')));
      assert.ok(rows.every(row => row.metadata_json.model === (selection === 'qwen' ? QWEN_MODEL : 'gemini-3.8-live')));
      assert.equal(JSON.stringify(writes).includes('AAAA'), false); assert.equal(JSON.stringify(writes).includes('LATE_WORDS'), false);
      assert.equal(writes.at(-1).method, 'PATCH'); assert.equal(writes.at(-1).body.status, 'completed');
      assert.equal(logs.length, 1); assert.equal(logs[0].conversationId, end.conversationId);
      assert.equal(JSON.stringify(logs).includes('PRIVATE_'), false);
      assert.equal(JSON.stringify(call.events).includes(recordingEnv.SUPABASE_SERVICE_ROLE_KEY), false);
    } finally { gate.resolve(); await f.close(); }
  });
}

test('recording starts before a paid connection and a hangup during start closes the inserted row', async () => {
  const gate = deferred(), writes = [];
  const f = await fixture({ env: { ...qwenEnv, ...recordingEnv }, fetchImpl: async (url, init) => {
    writes.push({ url, method: init.method, body: JSON.parse(init.body) });
    if (init.method === 'POST') await gate.promise;
    return { ok: true };
  } });
  try {
    const call = await f.open((await f.reserve()).data.ticket, { waitReady: false });
    await waitFor(() => writes.length === 1); assert.equal(f.providers.length, 0); assert.equal(f.tokens(), 0);
    call.client.send(JSON.stringify({ type: 'hangup' })); await pause(20);
    assert.equal(call.client.readyState, WebSocket.OPEN); assert.equal(call.events.some(event => event.type === 'relay.closed'), false);
    gate.resolve(); await call.closed;
    assert.equal(f.providers.length, 0); assert.equal(writes.at(-1).method, 'PATCH'); assert.equal(writes.at(-1).body.status, 'completed');
    assert.ok(call.events.some(event => event.reason === 'client_hangup' && event.conversationId === writes[0].body.id));
  } finally { gate.resolve(); await f.close(); }
});

test('recording setup failures stop both providers before any paid request', async () => {
  for (const selection of ['google', 'qwen']) {
    for (const missingKey of [false, true]) {
      const f = await fixture({ env: { ...qwenEnv, VOICE_PROVIDER: selection, ...recordingEnv, ...(missingKey ? { SUPABASE_SERVICE_ROLE_KEY: '' } : {}) },
        fetchImpl: async () => ({ ok: false, status: 403, body: { cancel: async () => {} }, private: 'PRIVATE_DATABASE_ERROR' }) });
      try {
        const call = await f.open((await f.reserve()).data.ticket);
        assert.equal(call.client.readyState, 3); assert.ok(call.events.some(event => event.reason === 'history_unavailable'));
        assert.equal(f.tokens(), 0); assert.equal(f.providers.length, 0); assert.equal(JSON.stringify(call.events).includes('PRIVATE'), false);
      } finally { await f.close(); }
    }
  }
});

test('hangup is accepted while a claim, profile load or provider setup is still pending', async () => {
  for (const stage of ['claim', 'profile', 'provider']) {
    const gate = deferred(), base = store(); let entered = false, releases = 0, profileReads = 0;
    const f = await fixture({ env: qwenEnv, autoSetup: stage !== 'provider',
      budget: async (...args) => {
        if (args[0] === 'claim' && stage === 'claim') { entered = true; await gate.promise; }
        if (args[0] === 'release') releases++;
        return base(...args);
      },
      loadProfile: async () => { if (++profileReads > 1 && stage === 'profile') { entered = true; await gate.promise; } return profile; },
    });
    try {
      const call = await f.open((await f.reserve()).data.ticket, { waitReady: false });
      await waitFor(() => stage === 'provider' ? f.providers.length === 1 : entered);
      call.client.send(JSON.stringify({ type: 'hangup' })); await call.closed;
      assert.ok(call.events.some(event => event.reason === 'client_hangup')); assert.equal(call.events.some(event => event.setupComplete), false);
      gate.resolve(); await waitFor(() => releases === 1);
      assert.equal(f.providers.length, stage === 'provider' ? 1 : 0);
      if (stage === 'provider') assert.equal(f.providers[0].readyState, 3);
      assert.equal(f.tokens(), 0);
    } finally { gate.resolve(); await f.close(); }
  }
});

test('a disconnected client still finalizes checkpointed history best effort', async () => {
  const writes = [];
  const f = await fixture({ env: recordingEnv, fetchImpl: async (url, init) => {
    writes.push({ url, method: init.method, body: JSON.parse(init.body) }); return { ok: true };
  } });
  try {
    const call = await f.open((await f.reserve()).data.ticket);
    emit(f.providers[0], { serverContent: { inputTranscription: { text: 'Visitor checkpoint' }, outputTranscription: { text: 'Assistant checkpoint' }, turnComplete: true } });
    await waitFor(() => writes.some(write => write.url.includes('/message?')));
    call.client.terminate(); await call.closed;
    await waitFor(() => writes.some(write => write.method === 'PATCH'));
    assert.equal(writes.at(-1).body.status, 'interrupted'); assert.equal(f.providers[0].readyState, 3);
    assert.equal(writes.filter(write => write.url.includes('/message?')).flatMap(write => write.body).length, 2);
  } finally { await f.close(); }
});

test('history write failures stop a live provider without recursive close or raw errors', async () => {
  const f = await fixture({ env: { ...qwenEnv, ...recordingEnv }, fetchImpl: async url =>
    url.includes('/message?') ? { ok: false, status: 403, body: { cancel: async () => {} } } : { ok: true } });
  try {
    const call = await f.open((await f.reserve()).data.ticket), provider = f.providers[0];
    emit(provider, { type: 'response.created', response: { id: 'r1' } });
    emit(provider, { type: 'response.audio_transcript.delta', response_id: 'r1', delta: 'A reply' });
    emit(provider, { type: 'response.done', response: { id: 'r1', status: 'completed' } });
    await call.closed;
    assert.equal(provider.readyState, 3); assert.equal(call.events.filter(event => event.type === 'relay.closed').length, 1);
    assert.ok(call.events.some(event => event.reason === 'history_unavailable')); assert.equal(f.tokens(), 0);
  } finally { await f.close(); }
});

test('history flush can hold the request socket for no more than six seconds', { timeout: 10000 }, async () => {
  const gate = deferred(); let patchStarted = false;
  const f = await fixture({ env: recordingEnv, fetchImpl: async (_url, init) => {
    if (init.method === 'PATCH') { patchStarted = true; await gate.promise; }
    return { ok: true };
  } });
  try {
    const call = await f.open((await f.reserve()).data.ticket), startedAt = Date.now();
    call.client.send(JSON.stringify({ type: 'hangup' }));
    await waitFor(() => patchStarted); assert.equal(f.providers[0].readyState, 3); assert.equal(call.client.readyState, WebSocket.OPEN);
    await call.closed;
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed >= 5900 && elapsed < 7500, `flush deadline took ${elapsed}ms`);
    assert.ok(call.events.some(event => event.reason === 'client_hangup' && event.conversationId));
  } finally { gate.resolve(); await f.close(); }
});

test('on the home page the relay shows a section and says so, elsewhere it only offers it; the guide decides which exist', async () => {
  const guide = { source: 'MCP', sections: BUILT_IN_GUIDE.sections.filter(section => section.target !== 'contact')
    .map(section => (section.target === 'background' ? { ...section, covers: 'Degrees and employers, from the tool.' } : section)) };
  const f = await fixture({ loadGuide: async () => guide });
  const tool = (provider, id, target) => emit(provider, { toolCall: { functionCalls: [{ id, name: 'navigate_section', args: { target } }] } });
  const answer = provider => provider.messages.at(-1).toolResponse.functionResponses[0].response;
  try {
    const home = await f.reserve(); const call = await f.open(home.data.ticket);
    const setup = f.providers[0].messages.find(message => message.setup).setup;
    assert.deepEqual(setup.tools[0].functionDeclarations[2].parameters.properties.target.enum, ['about', 'background', 'projects', 'articles', 'dashboard']);
    assert.match(setup.systemInstruction.parts[0].text, /Degrees and employers, from the tool\./);
    tool(f.providers[0], 'show', 'background');
    assert.deepEqual(answer(f.providers[0]), { status: 'shown', label: 'My Background', covers: 'Degrees and employers, from the tool.' }, 'the result carries what the section holds, for the introduction');
    await waitFor(() => call.events.some(event => event.toolCall));
    assert.deepEqual(call.events.find(event => event.toolCall).toolCall.functionCalls, [{ id: 'show', name: 'navigate_section', args: { target: 'background', mode: 'show' } }]);
    tool(f.providers[0], 'gone', 'contact');
    assert.deepEqual(answer(f.providers[0]), { error: 'Tool not allowed.' }, 'a section the guide no longer lists cannot be shown');
    tool(f.providers[0], 'made-up', 'admin');
    assert.deepEqual(answer(f.providers[0]), { error: 'Tool not allowed.' });
    await pause(20);
    assert.equal(call.events.filter(event => event.toolCall).length, 1);
    call.client.close(); await once(call.client, 'close'); await pause(10);

    const reserved = await fetch(`${f.base}/session`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ page: { path: '/blogs', text: 'Articles' }, origin }) });
    const other = await f.open((await reserved.json()).ticket);
    tool(f.providers[1], 'offer', 'projects');
    assert.deepEqual(answer(f.providers[1]), { status: 'offered_waiting_for_user', label: 'Projects', covers: BUILT_IN_GUIDE.sections.find(section => section.target === 'projects').covers });
    await waitFor(() => other.events.some(event => event.toolCall));
    assert.deepEqual(other.events.find(event => event.toolCall).toolCall.functionCalls[0].args, { target: 'projects' });
  } finally { await f.close(); }
});

// The real call of 29 Nov 2026: asked for a tour, the model answered "好的，那我们先看看他的项目部分。"
// twice, never called navigate_section, and the page stayed where it was.
test('a section Mr. Pot only announces is shown for him, and he is told so that he introduces it', async t => {
  const logs = []; t.mock.method(console, 'log', value => logs.push(JSON.parse(value)));
  const f = await fixture();
  const says = (provider, text) => { emit(provider, { serverContent: { outputTranscription: { text } } }); emit(provider, { serverContent: { turnComplete: true } }); };
  const shown = call => call.events.flatMap(event => event.toolCall?.functionCalls || []);
  const notices = provider => provider.messages.filter(message => message.clientContent).slice(1).map(message => message.clientContent.turns[0].parts[0].text);
  try {
    const home = await f.reserve(); const call = await f.open(home.data.ticket); const model = f.providers[0];
    // An offer and a question move nothing.
    says(model, '你好，我是 Mr. Pot。我有点紧张，不过我可以带你看看郭育奇的项目和背景。');
    says(model, '你想先了解学历还是项目？');
    await pause(20);
    assert.deepEqual([shown(call).length, notices(model).length], [0, 0]);

    // The announcement, in two pieces as the transcript arrives.
    emit(model, { serverContent: { outputTranscription: { text: '好的，那我们先看看' } } });
    says(model, '他的项目部分。');
    await waitFor(() => shown(call).length === 1);
    assert.deepEqual(shown(call)[0], { id: 'auto-1', name: 'navigate_section', args: { target: 'projects', mode: 'show' } });
    assert.equal(notices(model).length, 1);
    assert.ok(notices(model)[0].startsWith(VOICE_NOTICE_PREFIX));
    assert.match(notices(model)[0], /The page has just moved to the section "Projects"\. It holds: Selected projects with their stack, each linking to its case study\. /);
    assert.match(notices(model)[0], /introduce this section in one or two short sentences, then ask whether to go on/);
    assert.equal(model.messages.some(message => message.toolResponse), false, 'no tool was called, so no tool result is invented');

    // His introduction is the answer the notice asked for: it is not searched for another section.
    says(model, '这里是项目部分，我们来看看他的博客文章也行。');
    await pause(20);
    assert.equal(shown(call).length, 1);

    // When he does call the tool himself, what he says with it moves nothing a second time.
    emit(model, { toolCall: { functionCalls: [{ id: 'own', name: 'navigate_section', args: { target: 'background' } }] } });
    says(model, '好，我们来看看他的教育背景。');
    await waitFor(() => shown(call).length === 2);
    await pause(20);
    assert.deepEqual([shown(call).map(item => item.id), notices(model).length], [['auto-1', 'own'], 1]);

    // Asked again later, the same section is shown again; an interrupted sentence is not acted on.
    emit(model, { serverContent: { outputTranscription: { text: '好，那我带你看看' } } });
    emit(model, { serverContent: { interrupted: true } });
    says(model, '项目部分。');
    await pause(20);
    assert.equal(shown(call).length, 2, 'half a sentence left over from an interrupted turn is dropped');
    says(model, 'Sure, let me show you his projects.');
    await waitFor(() => shown(call).length === 3);
    assert.deepEqual(shown(call)[2], { id: 'auto-2', name: 'navigate_section', args: { target: 'projects', mode: 'show' } });
    call.client.send(JSON.stringify({ type: 'hangup' })); await call.closed;
    assert.deepEqual([logs[0].tools, logs[0].shown, logs[0].rescued], [1, 3, 2]);

    // Away from the home page nothing can be shown in place: the button is offered and he is told that.
    const reserved = await fetch(`${f.base}/session`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ page: { path: '/blogs', text: 'Articles' }, origin }) });
    const other = await f.open((await reserved.json()).ticket);
    says(f.providers[1], "Let's head to the contact section.");
    await waitFor(() => shown(other).length === 1);
    assert.deepEqual(shown(other)[0], { id: 'auto-1', name: 'navigate_section', args: { target: 'contact' } });
    assert.match(notices(f.providers[1])[0], /A button to open the section "Contact" was offered; the page has not moved\./);
  } finally { await f.close(); }
});

test('showing sections for him neither shortens a call nor lets it run on', async () => {
  const f = await fixture();
  const says = (provider, text) => { emit(provider, { serverContent: { outputTranscription: { text } } }); emit(provider, { serverContent: { turnComplete: true } }); };
  try {
    const home = await f.reserve(); const call = await f.open(home.data.ticket); const model = f.providers[0];
    const shown = () => call.events.flatMap(event => event.toolCall?.functionCalls || []).length;
    // Eight answers, each announcing a section and each followed by its introduction: sixteen
    // spoken turns. Only the eight answers count, and only six sections are shown without a tool call.
    for (let i = 0; i < 8; i++) {
      says(model, i % 2 ? '好，我们来看看他的教育背景。' : '好，那我带你看看项目部分。');
      await pause(5);
      if (i < 6) says(model, '这里就是这个部分。');
      await pause(5);
    }
    assert.equal(call.client.readyState, WebSocket.OPEN, 'the call is still up after its eight answers');
    assert.equal(shown(), 6);
    says(model, 'One answer too many.');
    await call.closed;
    assert.ok(call.events.some(event => event.reason === 'output_limit'));
  } finally { await f.close(); }
});

test('a call starts with this build\'s guide when the guide tool cannot be read', async () => {
  const f = await fixture({ loadGuide: async () => { throw new Error('get_site_guide is not published yet'); } });
  try {
    const reservation = await f.reserve(); assert.equal(reservation.status, 200);
    const call = await f.open(reservation.data.ticket);
    assert.ok(call.events.some(event => event.setupComplete));
    const setup = f.providers[0].messages.find(message => message.setup).setup;
    assert.deepEqual(setup.tools[0].functionDeclarations[2].parameters.properties.target.enum, BUILT_IN_GUIDE.sections.map(section => section.target));
    emit(f.providers[0], { toolCall: { functionCalls: [{ id: 'show', name: 'navigate_section', args: { target: 'contact' } }] } });
    assert.deepEqual(f.providers[0].messages.at(-1).toolResponse.functionResponses[0].response, { status: 'shown', label: 'Contact', covers: BUILT_IN_GUIDE.sections.find(section => section.target === 'contact').covers });
  } finally { await f.close(); }
});

test('a newer caller takes the line: the call it replaces ends at once, and an attempt that never connected keeps nobody out', async () => {
  const f = await fixture();
  const headers = { Authorization: `Bearer ${secret}` };
  try {
    const abandoned = await f.reserve(); assert.equal(abandoned.status, 200);
    const first = await f.reserve();
    assert.equal(first.status, 200, 'an attempt that never connected is not "another call"');
    const one = await f.open(first.data.ticket);
    assert.ok(one.events.some(event => event.setupComplete));
    assert.equal((await (await fetch(`${f.base}/session`, { headers })).json()).configured, true, 'the line is never reported busy');
    const second = await f.reserve(); assert.equal(second.status, 200);
    const two = await f.open(second.data.ticket);
    await one.closed;
    assert.ok(one.events.some(event => event.type === 'relay.closed' && event.reason === 'replaced'));
    assert.equal(f.providers[0].readyState, 3, 'the replaced call stops costing anything');
    assert.ok(two.events.some(event => event.setupComplete)); assert.equal(two.client.readyState, 1);
    await pause(30);
    assert.equal(two.client.readyState, 1, 'the ended call does not take the line back with it');
    assert.equal((await (await fetch(`${f.base}/session`, { headers })).json()).remainingCalls, 3, 'two calls were made, not three');
    two.client.send(JSON.stringify({ type: 'hangup' })); await two.closed;
  } finally { await f.close(); }
});

test('a call on another instance ends at its next check once its line is taken; one that still has it goes on', async () => {
  const budget = store();
  const a = await fixture({ budget, lineCheckMs: 20 }), b = await fixture({ budget, lineCheckMs: 20 });
  // An allowance function from before this rule says nothing about who holds the line: calls go on.
  const older = store();
  const c = await fixture({ lineCheckMs: 20, budget: async (...args) => { const { holds, ...rest } = await older(...args); return rest; } });
  try {
    const one = await a.open((await a.reserve()).data.ticket);
    const kept = await c.open((await c.reserve()).data.ticket);
    await pause(90);
    assert.equal(one.client.readyState, 1); assert.equal(kept.client.readyState, 1);
    const two = await b.open((await b.reserve()).data.ticket);
    await one.closed;
    assert.ok(one.events.some(event => event.type === 'relay.closed' && event.reason === 'replaced'));
    await pause(90);
    assert.equal(two.client.readyState, 1); assert.equal(kept.client.readyState, 1);
  } finally { await a.close(); await b.close(); await c.close(); }
});
