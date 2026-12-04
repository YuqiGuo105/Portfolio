import { randomUUID } from 'node:crypto';

const receipt = row => row ? ({ id: row.id, requestId: row.request_id, to: row.payload.to, state: row.state, at: row.sent_at || row.created_at, error: row.error_code || null }) : null;
const failure = () => { throw new Error('Work email queue unavailable'); };

export function supabaseForwardQueue(client) {
  const table = () => client.from('referral_forward_mail');
  return {
    async get(requestId, mailId) {
      const result = await table().select('id,request_id,payload,state,sent_at,created_at,error_code').eq('request_id', requestId).eq('id', mailId).maybeSingle();
      if (result.error) return failure();
      return receipt(result.data);
    },
    async enqueue(input) {
      const result = await table().insert(input).select('*').single();
      if (!result.error) return result.data;
      if (result.error.code !== '23505') return failure();
      const previous = await table().select('*').eq('request_id', input.request_id).eq('actor_id', input.actor_id).eq('fingerprint', input.fingerprint).single();
      if (previous.error) return failure();
      return previous.data;
    },
    async claim(retryAmbiguous) {
      const result = await client.rpc('claim_referral_forward_mail', { retry_ambiguous: retryAmbiguous });
      if (result.error) return failure();
      return result.data?.[0] || null;
    },
    async finish(job, accepted, retryable, code = null) {
      const result = await client.rpc('finish_referral_forward_mail', { mail_id: job.id, token: job.lease_token, accepted, retryable, failure_code: code });
      if (result.error) return failure();
      return result.data;
    },
    async latest(ids) {
      if (!ids.length) return [];
      const result = await client.rpc('latest_referral_forward_mail', { request_ids: ids });
      if (result.error) return failure();
      return result.data || [];
    },
  };
}

export function memoryForwardQueue({ now = Date.now, exists = async () => true } = {}) {
  const jobs = new Map();
  const iso = value => new Date(value).toISOString();
  return {
    async get(requestId, mailId) {
      const job = jobs.get(mailId);
      return job?.request_id === requestId && await exists(requestId) ? receipt(job) : null;
    },
    async enqueue(input) {
      const old = [...jobs.values()].find(row => row.request_id === input.request_id && row.actor_id === input.actor_id && row.fingerprint === input.fingerprint);
      if (old) return structuredClone(old);
      const row = { ...structuredClone(input), id: randomUUID(), state: 'queued', created_at: iso(now()), next_attempt_at: iso(now()),
        first_attempt_at: null, attempts: 0, lease_token: null, lease_until: null, sent_at: null, error_code: null };
      jobs.set(row.id, row); return structuredClone(row);
    },
    async claim(retryAmbiguous = true) {
      for (const [id, job] of jobs) {
        if (!await exists(job.request_id)) { jobs.delete(id); continue; }
        if (!['queued', 'sending'].includes(job.state) || (job.lease_until && Date.parse(job.lease_until) >= now())) continue;
        if (job.attempts >= 5 || (job.first_attempt_at && Date.parse(job.first_attempt_at) < now() - 23 * 3600000) || (!retryAmbiguous && job.state === 'sending')) {
          Object.assign(job, { state: 'failed', error_code: 'delivery_unknown' }); continue;
        }
        if (Date.parse(job.next_attempt_at) > now()) continue;
        Object.assign(job, { state: 'sending', lease_token: randomUUID(), lease_until: iso(now() + 90000), attempts: job.attempts + 1, first_attempt_at: job.first_attempt_at || iso(now()) });
        return structuredClone(job);
      }
      return null;
    },
    async finish(job, accepted, retryable, code = null) {
      const saved = jobs.get(job.id);
      if (!saved || saved.state !== 'sending' || saved.lease_token !== job.lease_token || Date.parse(saved.lease_until) <= now()) return false;
      Object.assign(saved, { state: accepted ? 'accepted' : retryable && saved.attempts < 5 ? 'queued' : 'failed', error_code: accepted ? null : code,
        sent_at: accepted ? iso(now()) : null, next_attempt_at: iso(now() + Math.min(3600, 60 * saved.attempts ** 2) * 1000), lease_token: null, lease_until: null });
      return true;
    },
    async latest(ids) {
      const latest = new Map();
      for (const job of jobs.values()) if (ids.includes(job.request_id)) latest.set(job.request_id, receipt(job));
      return [...latest.values()];
    },
  };
}

export { receipt as forwardReceipt };
