import { storedRoles } from './roles.mjs';

export const FORWARD_SUBJECT_MAX = 180;
export const FORWARD_TEXT_MAX = 20000;
const oneLine = value => String(value || '').replace(/[\r\n]+/g, ' ').trim();

export function workEmail(value) {
  if (typeof value !== 'string' || /[\s\r\n,;<>]/.test(value.trim()) || value.length > 254) return '';
  const email = value.trim();
  return /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(email) ? email : '';
}

// Only applicant-provided referral details belong in a forward, never screening or owner notes.
export function referralForwardDraft(row) {
  const name = oneLine(row.name), company = oneLine(row.company);
  const roles = storedRoles(row);
  const details = [
    ['Name', name], ['Email', row.email], ['Profile', row.profile_url], ['Current role', row.current_title],
    ['Experience', row.years_experience == null ? '' : `${row.years_experience} years`],
  ].filter(([, value]) => value !== '' && value != null);
  return {
    to: '',
    subject: `Referral consideration: ${name}${company ? ` | ${company}` : ''}`.slice(0, FORWARD_SUBJECT_MAX),
    text: [
      'Hi,', '', `Please find ${name}'s profile below for referral consideration${company ? ` at ${company}` : ''}.`, '',
      'Introduction', row.intro || '', '', 'Roles',
      ...roles.flatMap((role, index) => [
        `${index + 1}. ${oneLine(role.roleTitle)}`,
        ...(role.jobId ? [`Job ID: ${oneLine(role.jobId)}`] : []),
        ...(role.location ? [`Location: ${oneLine(role.location)}`] : []),
        ...(role.jobUrl ? [String(role.jobUrl)] : []), '',
      ]),
      'Candidate details', ...details.map(([label, value]) => `${label}: ${oneLine(value)}`),
      ...(row.why_role ? ['', 'Interest in the roles (as submitted)', row.why_role] : []),
      '', 'Thanks,', 'Yuqi',
    ].join('\n'),
  };
}

export function forwardDraftError(draft) {
  if (!workEmail(draft?.to)) return 'Enter one valid work email address.';
  if (typeof draft?.subject !== 'string' || !draft.subject.trim() || draft.subject.length > FORWARD_SUBJECT_MAX || /[\x00-\x1f\x7f]/.test(draft.subject)) return 'Enter a subject of 180 characters or fewer, without line breaks.';
  if (typeof draft?.text !== 'string' || !draft.text.trim() || draft.text.length > FORWARD_TEXT_MAX || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(draft.text)) return 'Enter a message of 20,000 characters or fewer.';
  if (typeof draft?.attachResume !== 'boolean') return 'Choose whether to attach the resume.';
  return '';
}

export function referralMailto(draft) {
  if (forwardDraftError({ ...draft, attachResume: false })) return '';
  const url = `mailto:${encodeURIComponent(workEmail(draft.to))}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.text)}`;
  // Mail apps impose different URL limits. Never silently truncate an applicant's introduction.
  return url.length <= 1800 ? url : '';
}

export function workEmailKey(company) {
  const key = oneLine(company).replace(/\s+/g, ' ').toLowerCase();
  return key ? `referral:work-email:v1:${encodeURIComponent(key)}` : null;
}
