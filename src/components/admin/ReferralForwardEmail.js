import { useEffect, useRef, useState } from "react";
import { ChevronDown, Copy, Download, Mail, Paperclip, Save, Send, Trash2 } from "lucide-react";
import { sameCompany } from "../../lib/currentRole.mjs";
import { FORWARD_SUBJECT_MAX, FORWARD_TEXT_MAX, forwardDraftError, referralForwardDraft, referralMailto, workEmail, workEmailKey } from "../../lib/referral/forwardDraft.mjs";
import styles from "./ReferralInbox.module.css";

export default function ReferralForwardEmail({ request, currentCompany, onDownload, onSend, disabled }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => referralForwardDraft(request));
  const hasResume = request.state === "ready" && Boolean(request.resume_path)
    && (!request.resume_expires_at || Date.parse(request.resume_expires_at) > Date.now());
  const [attachResume, setAttachResume] = useState(hasResume);
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState(request.work_email || null);
  const sending = useRef(false);
  const key = workEmailKey(request.company);
  const formerEmployer = Boolean(currentCompany && request.company && !sameCompany(currentCompany, request.company));
  const id = `forward-${request.id}`;

  useEffect(() => {
    // Never carry an old employer's address over to a new company or persist applicant text.
    try {
      const email = key ? workEmail(window.localStorage.getItem(key)) : "";
      setSaved(email);
      if (email && sameCompany(currentCompany, request.company)) setDraft(value => ({ ...value, to: email }));
    } catch { /* A blocked preference store must not block composing. */ }
  }, [key, currentCompany, request.company]);
  useEffect(() => { if (!hasResume) setAttachResume(false); }, [hasResume]);
  useEffect(() => { setReceipt(request.work_email || null); }, [request.work_email]);

  function edit(field, value) {
    setDraft(previous => ({ ...previous, [field]: value }));
    setError(""); setMessage("");
  }
  function remember(remove = false) {
    setError(""); setMessage("");
    if (!key) { setError("This request has no company. Enter the recipient for this draft only."); return; }
    const email = workEmail(draft.to);
    if (!remove && !email) { setError("Enter one valid work email address."); return; }
    try {
      if (remove) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, email);
      setSaved(remove ? "" : email);
      setMessage(remove ? "Saved address removed from this browser." : `Work email saved on this browser for ${request.company}.`);
    } catch { setError("This browser could not save the address. You can still prepare this email."); }
  }
  async function copy() {
    setError(""); setMessage("");
    try {
      await navigator.clipboard.writeText(`To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.text}`);
      setMessage("Email copied. Attach the resume separately before sending.");
    } catch { setError("Clipboard access was blocked. Select and copy the subject and message below."); }
  }
  async function download() {
    const payload = { ...draft, attachResume: hasResume && attachResume };
    const invalid = forwardDraftError(payload);
    setError(invalid); setMessage("");
    if (invalid || busy) return;
    setBusy(true);
    try {
      const result = await onDownload(payload);
      const bytes = Uint8Array.from(atob(result.content), value => value.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "message/rfc822" }));
      const link = document.createElement("a");
      link.href = url; link.download = result.filename; link.style.display = "none";
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setMessage(`Email draft downloaded${result.attached ? " with the resume attached" : " without an attachment"}. Nothing has been sent.`);
    } catch (err) { setError(err.message || "The draft could not be downloaded. Nothing has been sent."); }
    finally { setBusy(false); }
  }

  async function send() {
    const payload = { ...draft, attachResume: hasResume && attachResume };
    const invalid = forwardDraftError(payload);
    setError(invalid); setMessage("");
    if (invalid || busy || disabled || sending.current) return;
    sending.current = true; setBusy(true);
    try { setReceipt(await onSend(payload)); }
    catch (err) { setError(err.message || "Forwarding could not be confirmed. Retry with the same recipient and message to check without creating a duplicate."); }
    finally { sending.current = false; setBusy(false); }
  }

  const mailto = referralMailto(draft);
  return (
    <section className={styles.forward} aria-labelledby={`${id}-title`}>
      <div className={styles.forwardHeader}>
        <div><h4 id={`${id}-title`} className={styles.forwardTitle}><Mail size={17} aria-hidden="true" />Referral email</h4>
          <p className={styles.forwardMeta}>{request.company || "Referral request"} <span aria-hidden="true">/</span> {receipt ? "Work email" : "Not sent"}</p></div>
        <button type="button" className={styles.action} aria-expanded={open} aria-controls={`${id}-composer`} onClick={() => setOpen(value => !value)}>
          <ChevronDown size={15} aria-hidden="true" style={{ transform: open ? "rotate(180deg)" : undefined }} />{open ? "Close email" : "Forward to work email"}
        </button>
      </div>
      {receipt && <p className={styles.forwardMeta} role="status">
        {receipt.state === "accepted" ? `Accepted by the email provider for ${receipt.to}. Check your work inbox; delivery is not yet confirmed.`
          : receipt.state === "failed" ? `Forwarding to ${receipt.to} needs attention. Check your inbox before sending another copy.`
            : `Queued for ${receipt.to}. Refresh to check the sending result.`}
      </p>}
      {open && <div id={`${id}-composer`} className={styles.forwardComposer}>
        {formerEmployer && <p className={styles.forwardWarning}>This request is for {request.company}, not your current employer, {currentCompany}. Check the recipient before forwarding.</p>}
        <div className={styles.forwardRecipient}>
          <label className={styles.forwardField} htmlFor={`${id}-to`}><span>To / Your work email</span>
            <input id={`${id}-to`} type="email" autoComplete="off" spellCheck={false} disabled={busy} value={draft.to} maxLength={254} placeholder="you@company.com" onChange={event => edit("to", event.target.value)} />
          </label>
          <div className={styles.forwardAddressActions}>
            <button type="button" className={styles.action} disabled={!key || !workEmail(draft.to) || saved === draft.to.trim()} onClick={() => remember()}><Save size={14} aria-hidden="true" />Save address</button>
            {saved && <button type="button" className={styles.action} onClick={() => remember(true)} title="Forget saved work email" aria-label="Forget saved work email"><Trash2 size={14} aria-hidden="true" /></button>}
          </div>
        </div>
        <label className={styles.forwardField} htmlFor={`${id}-subject`}><span>Subject</span>
          <input id={`${id}-subject`} disabled={busy} value={draft.subject} maxLength={FORWARD_SUBJECT_MAX} onChange={event => edit("subject", event.target.value)} />
        </label>
        <label className={styles.forwardField} htmlFor={`${id}-body`}><span>Message</span>
          <textarea id={`${id}-body`} disabled={busy} value={draft.text} maxLength={FORWARD_TEXT_MAX} rows={15} onChange={event => edit("text", event.target.value)} />
        </label>
        <label className={styles.forwardAttachment}>
          <input type="checkbox" checked={hasResume && attachResume} disabled={busy || !hasResume} onChange={event => { setAttachResume(event.target.checked); setMessage(""); }} />
          <Paperclip size={15} aria-hidden="true" /><span>{hasResume ? request.resume_filename || "Resume.pdf" : "Resume unavailable"}</span>
        </label>
        <p className={styles.forwardMeta}>AI screening and private notes excluded. Forwarding does not mark this request as Referred or notify the applicant.</p>
        <div className={styles.buttons}>
          <button type="button" className={`${styles.action} ${styles.forwardPrimary}`} disabled={busy || disabled} onClick={send}><Send size={15} aria-hidden="true" />{sending.current ? "Sending..." : "Send to work email"}</button>
          <button type="button" className={styles.action} disabled={busy || disabled} onClick={download}><Download size={15} aria-hidden="true" />Download email (.eml)</button>
          <button type="button" className={styles.action} onClick={copy}><Copy size={14} aria-hidden="true" />Copy email</button>
          {mailto && <a className={styles.action} href={mailto} onClick={() => setMessage("Email app opened. Attach the resume separately; nothing was sent by this site.")}><Mail size={14} aria-hidden="true" />Open email app</a>}
        </div>
        {error && <p className={styles.forwardError} role="alert">{error}</p>}
        {message && <p className={styles.forwardMeta} role="status">{message}</p>}
      </div>}
    </section>
  );
}
