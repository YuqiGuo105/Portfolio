import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const modulePath = process.env.REFERRAL_PGLITE_MODULE;
test('forward queue migration enforces private access, deduplication, leases, retries and deletion', { skip: !modulePath && 'Set REFERRAL_PGLITE_MODULE to run PostgreSQL engine checks' }, async t => {
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const db = new PGlite(); t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
  for (const name of ['20261116090000_referral_requests.sql', '20261117045112_referral_additional_roles.sql', '20261125020000_referral_outcomes.sql', '20261204193814_referral_work_email.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'));
  }
  const id = randomUUID();
  await db.query(`insert into public.referral_requests(id,idempotency_key,reference,name,email,company,role_title,job_url,relationship,intro)
    values ($1,$2,'R-TEST','Synthetic Candidate','candidate@example.com','Example','Engineer','https://example.com/jobs/1','not_yet','Third person introduction')`, [id, randomUUID()]);
  const input = [id, 'a'.repeat(64), JSON.stringify({ to: 'work@example.com', text: 'Private introduction' })];
  await db.exec('set role service_role');
  const [{ id: jobId }] = (await db.query(`insert into public.referral_forward_mail(request_id,actor_id,fingerprint,payload) values($1,'admin',$2,$3) returning id`, input)).rows;
  await assert.rejects(db.query(`insert into public.referral_forward_mail(request_id,actor_id,fingerprint,payload) values($1,'admin',$2,$3)`, input), /unique/i);
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`reset role; set role ${role}`);
    await assert.rejects(db.query('select * from public.referral_forward_mail'), /permission denied/i);
    await assert.rejects(db.query('select * from public.claim_referral_forward_mail(true)'), /permission denied/i);
    await assert.rejects(db.query('select * from public.latest_referral_forward_mail($1)', [[id]]), /permission denied/i);
  }
  await db.exec('reset role; set role service_role');
  const [first] = (await db.query('select * from public.claim_referral_forward_mail(true)')).rows;
  assert.equal(first.id, jobId); assert.equal(first.attempts, 1);
  assert.equal((await db.query('select * from public.claim_referral_forward_mail(true)')).rows.length, 0);
  await db.query(`update public.referral_forward_mail set lease_until=now()-interval '1 second' where id=$1`, [jobId]);
  const [second] = (await db.query('select * from public.claim_referral_forward_mail(true)')).rows;
  assert.notEqual(first.lease_token, second.lease_token);
  const finish = async (token, accepted, retryable, code) => (await db.query('select public.finish_referral_forward_mail($1,$2,$3,$4,$5) as ok', [jobId, token, accepted, retryable, code])).rows[0].ok;
  assert.equal(await finish(first.lease_token, true, false, null), false);
  assert.equal(await finish(second.lease_token, false, true, 'provider_error'), true);
  assert.equal((await db.query('select * from public.claim_referral_forward_mail(true)')).rows.length, 0, 'retry observes backoff');
  await db.query(`update public.referral_forward_mail set next_attempt_at=now()-interval '1 second' where id=$1`, [jobId]);
  const [third] = (await db.query('select * from public.claim_referral_forward_mail(true)')).rows;
  assert.equal(await finish(third.lease_token, true, false, null), true);
  const [receipt] = (await db.query('select * from public.latest_referral_forward_mail($1)', [[id]])).rows;
  assert.equal(receipt.to, 'work@example.com'); assert.equal(receipt.requestId, id); assert.equal(receipt.state, 'accepted');
  assert.equal(receipt.payload, undefined); assert.equal(receipt.error, null);
  const addJob = async marker => (await db.query(`insert into public.referral_forward_mail(request_id,actor_id,fingerprint,payload) values($1,'admin',$2,$3) returning id`, [id, marker.repeat(64), input[2]])).rows[0].id;
  const smtpId = await addJob('b'); await db.query('select * from public.claim_referral_forward_mail(false)');
  await db.query(`update public.referral_forward_mail set lease_until=now()-interval '1 second' where id=$1`, [smtpId]);
  assert.equal((await db.query('select * from public.claim_referral_forward_mail(false)')).rows.length, 0);
  assert.equal((await db.query('select state,error_code from public.referral_forward_mail where id=$1', [smtpId])).rows[0].error_code, 'delivery_unknown');
  const oldId = await addJob('c');
  await db.query(`update public.referral_forward_mail set first_attempt_at=now()-interval '24 hours' where id=$1`, [oldId]);
  assert.equal((await db.query('select * from public.claim_referral_forward_mail(true)')).rows.length, 0);
  await db.query('delete from public.referral_requests where id=$1', [id]);
  assert.equal((await db.query('select * from public.referral_forward_mail')).rows.length, 0);
});
