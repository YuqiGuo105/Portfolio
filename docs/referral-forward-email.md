# Forward Referrals to a Work Email

In `/admin/referrals`, expand a request and choose **Forward to work email**. Review the recipient, subject, full third-person introduction, roles and resume, then choose **Send to work email**. This explicitly forwards materials to the administrator's chosen inbox; it neither marks the request Referred nor sends the applicant a status notification. Existing screening emails are unchanged.

- Candidate introduction stays verbatim. All requested roles, posting URLs and candidate contact details are included. AI screening, owner notes, status tokens and private storage paths are excluded.
- Subject, recipient and body are editable. `Save address` explicitly remembers only the work email in this browser, separately for each company. A new employer does not inherit the previous address. `Forget saved work email` clears that preference. Draft bodies are not persisted in browser storage.
- Copy works with any mail application. `Open email app` is available only when the entire mailto URL fits the conservative length limit; it does not attach files. Downloaded `.eml` drafts contain the checked PDF attachment when selected. Mail-client support for opening `.eml` as an editable draft varies; copy and the existing resume download remain available.
- `/api/admin/referrals` action `email_draft` requires the existing server-verified ADMIN role. It validates bounded fields and reads only the stored resume path for that request. It rechecks expiry, PDF safety and the stored hash, then builds MIME with Nodemailer's existing MailComposer. No remote URL or filesystem attachment access is enabled, and responses are private/no-store.
- Sending uses the existing configured no-reply mailbox; replies go to the applicant. No new service, model call or paid infrastructure is added. Existing mail-provider limits still apply. Company preferences are device-local, not synced between devices.

## Queue and Delivery

Apply `supabase/migrations/20261204193814_referral_work_email.sql` before releasing this code. It adds a private RLS-protected `referral_forward_mail` table and service-role-only queue functions. It creates no status triggers and queues no historical messages. The frozen payload contains the approved recipient and body plus a private attachment reference/hash, not a second PDF. Deleting the referral cascades its queued payload and receipt; existing referral retention still applies.

`POST /api/admin/referrals` with `action: email_send` requires the existing verified ADMIN role and an identified administrator. Bounded input permits one recipient, not CC/BCC or header injection. It queues the message, wakes the existing referral worker and returns a receipt. The existing scheduler and opening the admin list also recover pending work. No new cron is added. The list exposes only the latest recipient, time and delivery state, not queue internals.

A selected resume is attached as actual PDF bytes, never a public storage link. The server rechecks expiry, PDF safety and hash before queuing and before sending. Missing or changed files fail the send rather than silently omitting the attachment; the administrator can explicitly deselect it.

Duplicate sends of the same content, recipient and attachment by the same administrator return the existing receipt, including across refreshes. Changing recipient or body creates a new explicit send intent. Workers use `FOR UPDATE SKIP LOCKED`, a 90-second lease and a fencing token. Rate limits are 30 enqueue attempts per administrator per hour and 100 provider attempts per day globally, using the existing limiter.

Resend attempts use one stable idempotency key per queued message, with at most five attempts and bounded backoff. Automatic retries stop after 23 hours because [Resend keys expire after 24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys). Generic SMTP cannot deduplicate an ambiguous timeout or worker crash: those jobs stop with delivery unknown rather than risking a second email. A failed receipt does not silently generate a fresh send intent; check the destination inbox before sending different content.

**Queued** means persisted in the sending queue. **Accepted** means the mail provider accepted it, not that the inbox received it. There is no delivery webhook in this change. Real mailbox delivery remains a separate deployment acceptance check with an explicitly approved test recipient.

The result appears immediately below the main send button (and remains visible when the composer is closed). Pending receipts are checked through the admin-only `GET /api/admin/referrals?action=email_status&id=<request-id>&mailId=<mail-id>`. Each query reads only the matching receipt, without loading attachments, waking the worker or sending again. Checks run sequentially every three seconds for at most one minute, skip hidden tabs, abort after eight seconds, and stop on a terminal result or when the request is closed. A timeout or network failure preserves the last known state and offers **Check sending status**, never a false send-failure or delivery claim. No migration, new service or background schedule is needed for this feedback.

## Local Verification

```sh
npm run test:referral
# Run SQL/RLS/lease checks with a locally installed PGlite module:
REFERRAL_PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite/dist/index.js node --test tests/referral-forward-db.test.mjs
npm run test:security
npm run lint
npm run build
PORT=3184 npm run dev:talk
```

Open `http://127.0.0.1:3184/admin/referrals-preview`, expand a sample request, and select **Forward to work email**. The preview uses synthetic data, in-memory storage and a fake outbox; it never sends real email. The outbox shows the chosen destination and attachment metadata. To test attachments through the browser, submit a synthetic PDF on `/referral`; sample rows have no actual file. Never use real applicants for screenshots or fixtures.

Tests cover exact body/PDF preservation, admin authorization, recipient validation, duplicate requests, concurrent workers, frozen retries, attachment changes, leases, SQL permissions, deletion cascades and employer-specific saved addresses.

MIME generation uses the existing [Nodemailer MailComposer](https://nodemailer.com/extras/mailcomposer); no new dependency is added.
