import { randomUUID } from 'node:crypto';

// Exactly one call summary, never a copy of the ticket, audio, page, or transcript.
export function createVoiceModelLog({ env, fetchImpl, now, model, provider, conversationId }) {
  if (env.VOICE_MODEL_LOGS !== 'true') return null;
  const start = now(), id = randomUUID();
  let responses = 0, input = 0, output = 0, missing = false;
  const pending = new Set();
  return {
    started(responseId) { pending.add(responseId); },
    // Qwen emits one terminal receipt per response. The transport already excludes replays.
    done(responseId, usage) {
      pending.delete(responseId);
      responses++;
      const a = usage?.input_tokens, b = usage?.output_tokens;
      if (![a, b].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000)
          || (usage.total_tokens != null && usage.total_tokens !== a + b)) { missing = true; return; }
      input += a;
      output += b;
    },
    async close(reason, ready) {
      const status = ready && ['ended', 'client_hangup', 'time_limit'].includes(reason) ? 'success'
        : ['client_closed', 'client_hangup', 'replaced', 'shutdown', 'client_error'].includes(reason) ? 'cancelled' : 'failed';
      const end = now();
      // Google live receipts may repeat cumulative counters. Do not sum or price them.
      const usage = responses && !missing && !pending.size ? { inputTokens: input, outputTokens: output } : {};
      const row = { id, event_type: 'model_call', payload_json: {
        eventId: id, eventType: 'model_call.completed', timestamp: new Date(end).toISOString(),
        service: 'portfolio-voice-relay', runId: conversationId || null, status,
        latencyMs: Math.max(0, end - start),
        payload: { operation: 'voice_live', provider: provider.toLowerCase(), model, usage,
          ...(status === 'success' ? {} : { errorType: reason }) },
      } };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const endpoint = new URL('/rest/v1/outbox_event?on_conflict=id', env.SUPABASE_URL);
          const key = env.SUPABASE_SERVICE_ROLE_KEY;
          if (endpoint.protocol !== 'https:' || !key) break;
          const res = await fetchImpl(endpoint.href, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1200),
            headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
              Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: JSON.stringify(row),
          });
          if (res.ok) return;
          await res.body?.cancel();
          if (res.status < 500 && res.status !== 429) break;
        } catch { /* The same primary key makes retry after timeout safe. */ }
      }
      console.warn(JSON.stringify({ event: 'voice_model_log_not_saved', id }));
    },
  };
}
