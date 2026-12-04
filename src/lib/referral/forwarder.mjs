import { createHash } from 'node:crypto';
import { referralForwardMessage } from './forwardEmail.mjs';
import { forwardReceipt } from './forwardQueue.mjs';

const problem = (status, message) => Object.assign(new Error(message), { status, code: 'forward_unavailable' });
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function createReferralForwarder({ store, storage, queue, mailer, isRateLimited = async () => false, now = Date.now }) {
  return {
    status(id, mailId) { return queue.get(id, mailId); },
    async enqueue(id, draft, actorId) {
      if (!actorId) throw problem(403, 'An identified administrator is required.');
      if (!mailer.enabled()) throw problem(503, 'Work-email sending is not configured. Nothing was sent.');
      if (await isRateLimited(actorId, 'referral-forward-request', { limit: 30, windowMs: 3600000 })) throw problem(429, 'Too many forwarding requests. Try again later.');
      const row = await store.get(id);
      const message = await referralForwardMessage(row, draft, storage);
      const attachment = message.attachments[0];
      const payload = { to: message.to, subject: message.subject, text: message.text, replyTo: row.email,
        resume: attachment ? { path: row.resume_path, sha256: sha256(attachment.content), filename: attachment.filename, expiresAt: row.resume_expires_at || null } : null };
      const job = await queue.enqueue({ request_id: id, actor_id: actorId, fingerprint: sha256(JSON.stringify(payload)), payload });
      return forwardReceipt(job);
    },
    async decorate(rows) {
      if (!rows?.length) return rows;
      const receipts = await queue.latest(rows.map(row => row.id));
      const byRequest = new Map(receipts.map(item => [item.requestId, item]));
      return rows.map(row => ({ ...row, work_email: byRequest.get(row.id) || null }));
    },
    async drain({ budgetMs = 20000 } = {}) {
      if (!mailer.enabled()) return 0;
      const started = now(); let sent = 0;
      for (let n = 0; n < 10 && now() - started < budgetMs - 15000; n += 1) {
        const job = await queue.claim(mailer.retryAmbiguous !== false);
        if (!job) break;
        if (await isRateLimited('all', 'referral-forward-mail', { limit: 100, windowMs: 86400000 })) {
          await queue.finish(job, false, true, 'provider_error'); break;
        }
        let providerStarted = false;
        try {
          const row = await store.get(job.request_id);
          if (!row) throw problem(404, 'Request removed.');
          const { resume, ...payload } = job.payload;
          if (resume && (row.resume_path !== resume.path || (resume.expiresAt && Date.parse(resume.expiresAt) <= now()))) throw problem(409, 'Resume unavailable.');
          const message = await referralForwardMessage(resume ? { ...row, resume_sha256: resume.sha256, resume_filename: resume.filename } : row,
            { ...payload, attachResume: Boolean(resume) }, storage);
          providerStarted = true;
          await mailer.send({ ...message, replyTo: payload.replyTo, idempotencyKey: `referral-forward/${job.id}` });
          if (await queue.finish(job, true, false)) sent += 1;
        } catch (error) {
          const ambiguousSmtp = providerStarted && mailer.retryAmbiguous === false;
          const retryable = providerStarted ? !ambiguousSmtp && error?.retryable !== false : ![400, 404, 409].includes(error?.status);
          await queue.finish(job, false, retryable, ambiguousSmtp ? 'delivery_unknown' : providerStarted ? 'provider_error' : 'attachment_unavailable').catch(() => {});
        }
      }
      return sent;
    },
  };
}
