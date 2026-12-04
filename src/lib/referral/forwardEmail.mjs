import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { forwardDraftError, workEmail } from './forwardDraft.mjs';
import { inspectResume, safeFilename } from './resume.mjs';

const problem = (status, message) => Object.assign(new Error(message), { status, code: 'email_draft_unavailable' });

// Both the direct send and downloadable draft use the same server-owned PDF safety checks.
export async function referralForwardMessage(row, draft, storage) {
  const invalid = forwardDraftError(draft);
  if (invalid) throw problem(400, invalid);
  if (!row) throw problem(404, 'That request no longer exists.');
  const attachments = [];
  if (draft.attachResume) {
    if (row.state !== 'ready' || !row.resume_path || (row.resume_expires_at && Date.parse(row.resume_expires_at) <= Date.now())) {
      throw problem(409, 'The resume is no longer available. Refresh the request or explicitly choose to send without it.');
    }
    const bytes = await storage.download(row.resume_path);
    if (!bytes) throw problem(409, 'The resume file could not be found. Nothing was sent.');
    let checked;
    try { checked = inspectResume(bytes); } catch { throw problem(409, 'The resume did not pass the PDF safety check. Nothing was sent.'); }
    if (row.resume_sha256 && checked.sha256 !== row.resume_sha256) throw problem(409, 'The resume changed since screening. Screen the request again first.');
    attachments.push({ filename: safeFilename(row.resume_filename), content: bytes, contentType: 'application/pdf' });
  }
  return { to: workEmail(draft.to), subject: draft.subject.trim(), text: draft.text, attachments };
}

// Build an unsent MIME draft only. No mail transport or sending credentials are used here.
export async function referralEmailFile(row, draft, storage) {
  const message = await referralForwardMessage(row, draft, storage);
  const bytes = await new MailComposer({
    ...message, headers: { 'X-Unsent': '1' },
    disableFileAccess: true, disableUrlAccess: true, newline: '\r\n',
  }).compile().build();
  const reference = String(row.reference || row.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return { filename: `referral-${reference}.eml`, content: bytes.toString('base64'), contentType: 'message/rfc822', attached: message.attachments.length === 1 };
}
