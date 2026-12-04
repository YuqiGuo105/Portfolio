import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { referralForwardDraft, forwardDraftError, referralMailto, workEmail, workEmailKey } from '../src/lib/referral/forwardDraft.mjs';
import { referralEmailFile } from '../src/lib/referral/forwardEmail.mjs';
import { createReferralAdminHandler } from '../src/lib/referral/handler.mjs';
import { memoryReferralStore } from '../src/lib/referral/store.mjs';
import { inspectResume } from '../src/lib/referral/resume.mjs';
import { ADDITIONAL_ROLES, INTRO, openFor, pdf, response } from './referral-fixtures.mjs';

const sample = () => ({
  id: randomUUID(), reference: 'R-EXAMPLE', company: 'Northwind Labs', name: 'Alex Chen', email: 'alex@example.com',
  role_title: 'Backend Engineer', job_url: 'https://careers.example.com/jobs/123', additional_roles: ADDITIONAL_ROLES,
  profile_url: 'https://www.linkedin.com/in/alex-example', intro: INTRO, current_title: 'Backend Engineer', years_experience: 5,
  state: 'ready', status: 'reviewing', resume_path: 'private/example.pdf', resume_filename: 'Alex Resume.pdf',
  resume_sha256: inspectResume(pdf()).sha256, owner_note: 'OWNER_SECRET', screening: { summary: 'AI_SECRET', score: 99 }, status_token: 'STATUS_SECRET',
});
const draft = row => ({ ...referralForwardDraft(row), to: 'yuqi+referrals@example.com', attachResume: true });

test('forward draft preserves the full introduction and every role without internal assessment', () => {
  const row = sample(), email = referralForwardDraft(row);
  assert.ok(email.text.includes(INTRO));
  for (const value of [row.job_url, row.email, row.profile_url, ...ADDITIONAL_ROLES.map(role => role.jobUrl)]) assert.ok(email.text.includes(value));
  assert.ok(email.subject.includes('Northwind Labs'));
  for (const secret of ['OWNER_SECRET', 'AI_SECRET', 'STATUS_SECRET', row.resume_path, '99/100']) assert.equal(JSON.stringify(email).includes(secret), false);
  assert.equal(email.to, '');
});

test('work addresses are single recipients; subjects cannot inject mail headers', () => {
  for (const value of ['a@example.com,b@example.com', 'A <a@example.com>', 'a@example.com\r\nBcc: b@example.com', 'a@example.com; b@example.com', null, {}, 'no-at-sign']) assert.equal(workEmail(value), '');
  assert.equal(workEmail(' yuqi+work@example.co.uk '), 'yuqi+work@example.co.uk');
  for (const patch of [{ to: 'no-at-sign' }, { subject: 'Hi\r\nBcc: stranger@example.com' }, { subject: 'x'.repeat(181) }, { text: 'x'.repeat(20001) }, { text: { path: '/etc/passwd' } }, { attachResume: 'yes' }]) assert.ok(forwardDraftError({ ...draft(sample()), ...patch }));
});

test('company-specific address keys do not carry over between employers; long mailto is not truncated', () => {
  assert.equal(workEmailKey(' Northwind   Labs '), workEmailKey('northwind labs'));
  assert.notEqual(workEmailKey('Northwind Labs'), workEmailKey('New Employer'));
  assert.equal(workEmailKey(''), null);
  const email = { ...draft(sample()), text: 'Hello & thank you' };
  assert.match(referralMailto(email), /Hello%20%26%20thank%20you/);
  assert.equal(referralMailto({ ...email, text: 'x'.repeat(2000) }), '');
});

test('MIME draft includes edited text and actual checked PDF, with no sender spoofing or signed URL', async () => {
  const row = sample(), email = { ...draft(row), text: 'Edited introduction, fully preserved.', subject: 'Edited subject', path: 'https://evil.example/file' };
  const paths = [];
  const result = await referralEmailFile(row, email, { download: async path => { paths.push(path); return pdf(); } });
  const mime = Buffer.from(result.content, 'base64').toString();
  assert.equal(result.filename, 'referral-R-EXAMPLE.eml'); assert.equal(result.attached, true);
  assert.deepEqual(paths, [row.resume_path]);
  assert.match(mime, /To: yuqi\+referrals@example.com/); assert.match(mime, /X-Unsent: 1/);
  assert.match(mime, /Subject: Edited subject/); assert.match(mime, /Edited introduction, fully preserved\./);
  assert.match(mime, /Content-Type: application\/pdf/); assert.match(mime, /filename="?Alex Resume.pdf/);
  assert.ok(mime.replace(/\r\n/g, '').includes(pdf().toString('base64')));
  assert.doesNotMatch(mime, /^(From|Cc|Bcc|Reply-To):/m);
  for (const secret of ['OWNER_SECRET', 'AI_SECRET', 'STATUS_SECRET', row.resume_path, 'evil.example']) assert.equal(mime.includes(secret), false);
});

test('missing, expired, unchecked, changed and unsafe resumes fail instead of silently omitting the attachment', async () => {
  const row = sample();
  const cases = [
    [{ ...row, resume_path: null }, pdf()], [{ ...row, state: 'queued' }, pdf()],
    [{ ...row, resume_expires_at: '2000-01-01' }, pdf()], [row, null], [row, pdf('/JavaScript (bad)')], [row, pdf('modified')],
  ];
  for (const [record, bytes] of cases) await assert.rejects(referralEmailFile(record, draft(row), { download: async () => bytes }), error => error.status === 409);
  const result = await referralEmailFile({ ...row, resume_path: null }, { ...draft(row), attachResume: false }, { download: () => { throw new Error('must not read'); } });
  assert.equal(result.attached, false);
  assert.doesNotMatch(Buffer.from(result.content, 'base64').toString(), /Content-Type: application\/pdf/);
});

test('draft endpoint requires admin authorization, returns private data only, and never mutates the request', async () => {
  const row = sample(), store = memoryReferralStore([row]);
  let user = null, reads = 0;
  const admin = createReferralAdminHandler({ store, availability: openFor(), storage: { download: async () => { reads++; return pdf(); } },
    authorize: async (_req, res) => { if (!user) res.status(403).json({ error: 'forbidden' }); return user; } });
  const call = async (body = {}) => { const res = response(); await admin({ method: 'POST', body: { id: row.id, action: 'email_draft', draft: draft(row), ...body } }, res); return res; };
  assert.equal((await call()).statusCode, 403); assert.equal(reads, 0);
  user = { userId: 'admin' };
  const before = await store.get(row.id);
  const first = await call(), second = await call();
  assert.equal(first.statusCode, 200); assert.equal(second.statusCode, 200);
  assert.equal(first.headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(await store.get(row.id), before);
  assert.equal((await call({ id: randomUUID() })).statusCode, 404);
  assert.equal((await call({ draft: { ...draft(row), subject: 'bad\nsubject' } })).statusCode, 400);
  assert.equal(reads, 2);
});
