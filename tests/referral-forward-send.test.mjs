import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createReferralForwarder } from '../src/lib/referral/forwarder.mjs';
import { memoryForwardQueue } from '../src/lib/referral/forwardQueue.mjs';
import { memoryReferralStore } from '../src/lib/referral/store.mjs';
import { createReferralAdminHandler } from '../src/lib/referral/handler.mjs';
import { referralForwardDraft } from '../src/lib/referral/forwardDraft.mjs';
import { inspectResume } from '../src/lib/referral/resume.mjs';
import { sendNoReplyMail } from '../src/lib/referral/mail.mjs';
import { ADDITIONAL_ROLES, INTRO, openFor, pdf, response } from './referral-fixtures.mjs';

function fixture(options = {}) {
  let at = Date.now(); let file = pdf();
  const row = { id: randomUUID(), reference: 'R-FORWARD', state: 'ready', status: 'reviewing', name: 'Alex Chen', email: 'applicant@example.com',
    company: 'Example Company', role_title: 'Backend Engineer', job_url: 'https://example.com/jobs/1', additional_roles: ADDITIONAL_ROLES, intro: INTRO,
    resume_path: 'private/resume.pdf', resume_filename: 'Alex Resume.pdf', resume_sha256: inspectResume(file).sha256,
    resume_expires_at: new Date(at + 86400000).toISOString(), screening: { summary: 'PRIVATE_AI' }, owner_note: 'PRIVATE_OWNER' };
  const store = memoryReferralStore([row], () => at);
  const queue = memoryForwardQueue({ now: () => at, exists: id => store.get(id).then(Boolean) });
  const storage = { download: async path => { assert.equal(path, row.resume_path); return file; } };
  const sent = [];
  const mailer = { enabled: () => options.enabled !== false, retryAmbiguous: options.retryAmbiguous !== false,
    send: async mail => { sent.push(mail); await options.send?.(mail); } };
  const forwarder = createReferralForwarder({ store, storage, queue, mailer, now: () => at });
  const draft = { ...referralForwardDraft(row), to: 'yuqi-work@example.com', attachResume: true };
  return { row, store, queue, storage, forwarder, sent, draft, advance: ms => { at += ms; }, file: value => { file = value; } };
}

test('direct forward sends the complete introduction, three roles and checked PDF only to the work email', async () => {
  const f = fixture(); const before = await f.store.get(f.row.id);
  const receipt = await f.forwarder.enqueue(f.row.id, f.draft, 'admin');
  assert.equal(receipt.state, 'queued'); assert.equal(receipt.to, 'yuqi-work@example.com'); assert.equal(f.sent.length, 0);
  assert.equal(await f.forwarder.drain(), 1);
  const [mail] = f.sent; assert.equal(mail.to, 'yuqi-work@example.com'); assert.equal(mail.replyTo, 'applicant@example.com');
  assert.equal(mail.text, f.draft.text); assert.ok(mail.text.includes(INTRO));
  for (const url of [f.row.job_url, ...ADDITIONAL_ROLES.map(role => role.jobUrl)]) assert.ok(mail.text.includes(url));
  assert.deepEqual(mail.attachments[0].content, pdf()); assert.equal(mail.attachments[0].filename, 'Alex Resume.pdf');
  assert.doesNotMatch(JSON.stringify(mail), /PRIVATE_AI|PRIVATE_OWNER|private\/resume/);
  assert.deepEqual(await f.store.get(f.row.id), before, 'forwarding is not a status change');
  const [decorated] = await f.forwarder.decorate([before]); assert.equal(decorated.work_email.state, 'accepted');
});

test('double clicks, refresh and concurrent workers deduplicate the same recipient and content', async () => {
  const f = fixture();
  const receipts = await Promise.all(Array.from({ length: 20 }, () => f.forwarder.enqueue(f.row.id, f.draft, 'admin')));
  assert.equal(new Set(receipts.map(row => row.id)).size, 1);
  await Promise.all(Array.from({ length: 5 }, () => f.forwarder.drain())); assert.equal(f.sent.length, 1);
  assert.equal((await f.forwarder.enqueue(f.row.id, f.draft, 'admin')).state, 'accepted');
  await f.forwarder.drain(); assert.equal(f.sent.length, 1);
  await f.forwarder.enqueue(f.row.id, { ...f.draft, to: 'yuqi-new-work@example.com' }, 'admin');
  await f.forwarder.drain(); assert.equal(f.sent.length, 2); assert.equal(f.sent[1].to, 'yuqi-new-work@example.com');
});

test('unavailable or changed attachments never silently become attachment-free emails', async () => {
  const f = fixture();
  f.file(null); await assert.rejects(f.forwarder.enqueue(f.row.id, f.draft, 'admin'), error => error.status === 409);
  assert.deepEqual(await f.queue.latest([f.row.id]), []);
  f.file(pdf()); await f.forwarder.enqueue(f.row.id, f.draft, 'admin');
  f.file(pdf('changed')); await f.forwarder.drain();
  assert.equal(f.sent.length, 0); assert.equal((await f.queue.latest([f.row.id]))[0].state, 'failed');
  await f.forwarder.enqueue(f.row.id, { ...f.draft, attachResume: false }, 'admin');
  await f.forwarder.drain(); assert.equal(f.sent.length, 1); assert.equal(f.sent[0].attachments.length, 0);
});

test('bounded retries reuse frozen content and idempotency key without mailing the applicant', async () => {
  let failed = true;
  const f = fixture({ send: async () => { if (failed) throw new Error('provider unavailable'); } });
  await f.forwarder.enqueue(f.row.id, f.draft, 'admin'); await f.forwarder.drain();
  assert.equal(f.sent.length, 1); await f.forwarder.drain(); assert.equal(f.sent.length, 1);
  failed = false; f.advance(61000); await f.forwarder.drain();
  assert.deepEqual(f.sent[0], f.sent[1]); assert.equal((await f.queue.latest([f.row.id]))[0].state, 'accepted');
});

test('leases fence old workers; ambiguous SMTP or expired provider keys are not resent', async () => {
  const f = fixture(); await f.forwarder.enqueue(f.row.id, f.draft, 'admin');
  const old = await f.queue.claim(true); f.advance(91000); const fresh = await f.queue.claim(true);
  assert.equal(await f.queue.finish(old, true, false), false); assert.equal(await f.queue.finish(fresh, true, false), true);
  const smtp = fixture(); await smtp.forwarder.enqueue(smtp.row.id, smtp.draft, 'admin'); await smtp.queue.claim(false); smtp.advance(91000);
  assert.equal(await smtp.queue.claim(false), null); assert.equal((await smtp.queue.latest([smtp.row.id]))[0].state, 'failed');
  const stale = fixture(); await stale.forwarder.enqueue(stale.row.id, stale.draft, 'admin'); await stale.queue.claim(true); stale.advance(24 * 3600000);
  assert.equal(await stale.queue.claim(true), null);
});

test('missing configuration, deleted requests and absent admin identity cannot send', async () => {
  const disabled = fixture({ enabled: false }); await assert.rejects(disabled.forwarder.enqueue(disabled.row.id, disabled.draft, 'admin'), error => error.status === 503);
  const f = fixture(); await assert.rejects(f.forwarder.enqueue(f.row.id, f.draft, ''), error => error.status === 403);
  await f.forwarder.enqueue(f.row.id, f.draft, 'admin'); await f.store.remove(f.row.id); await f.forwarder.drain();
  assert.equal(f.sent.length, 0); assert.deepEqual(await f.queue.latest([f.row.id]), []);
});

test('only the admin email_send action forwards; changing status never enqueues a work email', async () => {
  const f = fixture(); let authorized = false, kicks = 0;
  const handler = createReferralAdminHandler({ ...f, availability: openFor(), kick: async () => kicks++, authorize: async (_req, res) => {
    if (!authorized) { res.status(403).json({ error: 'forbidden' }); return null; } return { userId: 'admin' };
  } });
  const call = async body => { const res = response(); await handler({ method: 'POST', body: { id: f.row.id, ...body } }, res); return res; };
  assert.equal((await call({ action: 'email_send', draft: f.draft })).statusCode, 403);
  authorized = true;
  assert.equal((await call({ action: 'email_send', draft: { ...f.draft, to: 'a@example.com,b@example.com' } })).statusCode, 400);
  assert.equal((await call({ action: 'status', status: 'referred' })).statusCode, 200);
  assert.deepEqual(await f.queue.latest([f.row.id]), []);
  const result = await call({ action: 'email_send', draft: f.draft }); assert.equal(result.statusCode, 202); assert.equal(kicks, 1);
  assert.equal(f.sent.length, 0); await f.forwarder.drain(); assert.equal(f.sent.length, 1);
  assert.equal((await call({ action: 'email_send', draft: f.draft })).statusCode, 200);
});

test('SMTP is not retried when the provider accepted mail but persisting the receipt failed', async () => {
  const f = fixture({ retryAmbiguous: false });
  const finish = f.queue.finish;
  f.queue.finish = async (job, accepted, ...rest) => {
    if (accepted) throw new Error('database unavailable after send');
    return finish(job, accepted, ...rest);
  };
  await f.forwarder.enqueue(f.row.id, f.draft, 'admin');
  await f.forwarder.drain(); f.advance(91000); await f.forwarder.drain();
  assert.equal(f.sent.length, 1);
  assert.equal((await f.queue.latest([f.row.id]))[0].error, 'delivery_unknown');
});

test('status checks are admin-only, request-scoped, read-only and return a small receipt', async () => {
  const f = fixture(); let authorized = false, kicks = 0;
  const mail = await f.forwarder.enqueue(f.row.id, f.draft, 'admin');
  const handler = createReferralAdminHandler({ ...f, availability: openFor(), kick: async () => kicks++, authorize: async (_req, res) => {
    if (!authorized) { res.status(403).json({ error: 'forbidden' }); return null; } return { userId: 'admin' };
  } });
  const call = async query => { const res = response(); await handler({ method: 'GET', query: { action: 'email_status', id: f.row.id, mailId: mail.id, ...query } }, res); return res; };
  assert.equal((await call()).statusCode, 403); authorized = true;
  assert.equal((await call({ mailId: 'invalid' })).statusCode, 400);
  assert.equal((await call({ id: '00000000-0000-4000-8000-000000000001' })).statusCode, 404);
  const pending = await call(); assert.equal(pending.statusCode, 200); assert.equal(pending.body.state, 'queued');
  assert.deepEqual(Object.keys(pending.body).sort(), ['at', 'error', 'id', 'requestId', 'state', 'to']);
  await f.forwarder.drain(); const accepted = await call(); assert.equal(accepted.body.state, 'accepted');
  assert.equal(f.sent.length, 1); assert.equal(kicks, 0, 'read checks do not enqueue, send or wake a worker');
  await f.store.remove(f.row.id); assert.equal((await call()).statusCode, 404);
});

test('Resend receives actual PDF bytes and a single recipient, never a public resume URL', async () => {
  const f = fixture(); await f.forwarder.enqueue(f.row.id, f.draft, 'admin'); await f.forwarder.drain();
  let request;
  await sendNoReplyMail(f.sent[0], { env: { RESEND_API_KEY: 'test-only' }, fetchImpl: async (_url, options) => { request = options; return { ok: true }; } });
  const body = JSON.parse(request.body);
  assert.deepEqual(body.to, ['yuqi-work@example.com']); assert.equal(body.reply_to, 'applicant@example.com');
  assert.equal(body.cc, undefined); assert.equal(body.bcc, undefined);
  assert.deepEqual(Buffer.from(body.attachments[0].content, 'base64'), pdf()); assert.equal(body.attachments[0].path, undefined);
  assert.equal(request.headers['Idempotency-Key'], f.sent[0].idempotencyKey);
});
