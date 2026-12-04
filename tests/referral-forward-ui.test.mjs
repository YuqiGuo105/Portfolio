import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test, beforeEach, afterEach, after } from 'node:test';
import { JSDOM } from 'jsdom';
import * as draftTools from '../src/lib/referral/forwardDraft.mjs';
import * as currentRole from '../src/lib/currentRole.mjs';
import * as watchTools from '../src/lib/referral/forwardWatch.mjs';
import { INTRO } from './referral-fixtures.mjs';

const require = createRequire(import.meta.url);
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/admin/referrals' });
globalThis.window = dom.window; globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, Simulate } = require('react-dom/test-utils');
const { transform } = require('next/dist/build/swc');
const file = new URL('../src/components/admin/ReferralForwardEmail.js', import.meta.url);
const { code } = await transform(readFileSync(file, 'utf8'), { filename: file.pathname,
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } }, target: 'es2020' }, module: { type: 'commonjs' } });
const exports = {};
new Function('require', 'exports', code)(name => name.endsWith('.css') ? { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) }
  : name.endsWith('forwardDraft.mjs') ? draftTools : name.endsWith('forwardWatch.mjs') ? watchTools : name.endsWith('currentRole.mjs') ? currentRole : require(name), exports);
const Composer = exports.default;
let mount, host, copies, downloads;
const row = { id: 'test', company: 'Northwind Labs', name: 'Alex Chen', email: 'alex@example.com', intro: INTRO,
  state: 'ready', status: 'reviewing', role_title: 'Backend Engineer', job_url: 'https://careers.example.com/123', resume_path: null };
const button = text => [...host.querySelectorAll('button')].find(item => item.textContent === text);
const render = async (props = {}) => act(async () => mount.render(React.createElement(Composer, { request: row, currentCompany: row.company,
  onDownload: async draft => { downloads.push(draft); throw new Error('Simulated storage outage'); }, ...props })));
const click = async element => act(async () => Simulate.click(element));
const type = async (suffix, value) => act(async () => Simulate.change(host.querySelector(`[id$="-${suffix}"]`), { target: { value } }));
beforeEach(() => {
  window.localStorage.clear(); copies = []; downloads = [];
  navigator.clipboard = { writeText: async text => copies.push(text) };
  host = document.createElement('div'); document.body.appendChild(host); mount = createRoot(host);
});
afterEach(async () => { await act(async () => mount.unmount()); host.remove(); });
after(() => dom.window.close());

test('composer is opt-in, editable, and copying includes no private applicant assessment', async () => {
  await render({ request: { ...row, owner_note: 'PRIVATE_OWNER', screening: { summary: 'PRIVATE_AI' } } });
  assert.equal(host.querySelector('textarea'), null);
  await click(button('Forward to work email'));
  assert.ok(host.querySelector('textarea').value.includes(INTRO));
  await type('to', 'work@example.com'); await type('subject', 'Referral - Alex');
  await click(button('Copy email'));
  assert.equal(copies.length, 1); assert.match(copies[0], /To: work@example.com\nSubject: Referral - Alex/);
  assert.doesNotMatch(copies[0], /PRIVATE_OWNER|PRIVATE_AI/);
  assert.equal(downloads.length, 0); assert.match(host.textContent, /Attach the resume separately/);
});

test('addresses save only explicitly, load for the same employer, and can be forgotten', async () => {
  await render(); await click(button('Forward to work email'));
  await type('to', 'work@example.com');
  assert.equal(window.localStorage.length, 0);
  await click(button('Save address'));
  const key = draftTools.workEmailKey(row.company);
  assert.equal(window.localStorage.getItem(key), 'work@example.com');
  assert.equal(window.localStorage.length, 1);
  await render({ key: 'next-request', request: { ...row, id: 'another' } });
  await click(button('Forward to work email'));
  assert.equal(host.querySelector('input[type="email"]').value, 'work@example.com');
  await click(host.querySelector('[aria-label="Forget saved work email"]'));
  assert.equal(window.localStorage.getItem(key), null);
});

test('old employer addresses do not silently prefill after changing jobs', async () => {
  window.localStorage.setItem(draftTools.workEmailKey(row.company), 'old-job@example.com');
  await render({ currentCompany: 'New Employer' }); await click(button('Forward to work email'));
  assert.equal(host.querySelector('input[type="email"]').value, '');
  assert.match(host.textContent, /not your current employer, New Employer/);
  await render({ key: 'new-company', currentCompany: 'New Employer', request: { ...row, company: 'New Employer' } });
  await click(button('Forward to work email'));
  assert.equal(host.querySelector('input[type="email"]').value, '');
});

test('invalid drafts are blocked; storage errors preserve edits and do not report sent', async () => {
  await render(); await click(button('Forward to work email'));
  await click(button('Download email (.eml)'));
  assert.match(host.querySelector('[role="alert"]').textContent, /valid work email/);
  assert.equal(downloads.length, 0);
  await type('to', 'work@example.com'); await type('body', 'My edited introduction.');
  await click(button('Download email (.eml)'));
  assert.equal(downloads.length, 1); assert.equal(downloads[0].attachResume, false);
  assert.equal(host.querySelector('textarea').value, 'My edited introduction.');
  assert.match(host.querySelector('[role="alert"]').textContent, /Simulated storage outage/);
  assert.match(host.textContent, /Not sent/);
});

test('blocked browser storage and clipboard show errors without losing the draft', async () => {
  const proto = Object.getPrototypeOf(window.localStorage), native = proto.setItem;
  proto.setItem = () => { throw new Error('Blocked'); };
  navigator.clipboard.writeText = async () => { throw new Error('Blocked'); };
  try {
    await render(); await click(button('Forward to work email')); await type('to', 'work@example.com');
    await click(button('Save address')); assert.match(host.textContent, /could not save the address/);
    await click(button('Copy email')); assert.match(host.textContent, /Clipboard access was blocked/);
    assert.ok(host.querySelector('textarea').value.includes(INTRO));
  } finally { proto.setItem = native; }
});

test('direct send uses the custom recipient and edited body, with no download or applicant notification', async () => {
  const sent = [];
  await render({ onSend: async payload => { sent.push(payload); return { to: payload.to, state: 'queued' }; } });
  await click(button('Forward to work email'));
  await click(button('Send to work email')); assert.equal(sent.length, 0);
  assert.match(host.textContent, /valid work email/);
  await type('to', 'my-work@example.com'); await type('body', 'The complete third-person introduction.');
  await click(button('Send to work email'));
  assert.equal(sent.length, 1); assert.equal(sent[0].to, 'my-work@example.com');
  assert.equal(sent[0].text, 'The complete third-person introduction.'); assert.equal(sent[0].attachResume, false);
  assert.equal(downloads.length, 0); assert.match(host.textContent, /Queued for my-work@example.com/);
  const panel = host.querySelector('.forwardReceipt');
  assert.ok(host.querySelector('.forwardComposer').contains(panel), 'receipt stays next to the send controls, below the long draft');
  assert.match(panel.textContent, /Email queued/);
  assert.match(host.textContent, /does not mark this request as Referred or notify the applicant/);
});

test('sending locks double clicks and changing fields; accepted receipt does not claim inbox delivery', async () => {
  let resolve, calls = 0;
  await render({ request: { ...row, resume_path: 'private/test.pdf', resume_filename: 'Resume.pdf' }, onSend: async payload => {
    calls++; assert.equal(payload.attachResume, true);
    return new Promise(done => { resolve = done; });
  } });
  await click(button('Forward to work email')); await type('to', 'my-work@example.com');
  await act(async () => { Simulate.click(button('Send to work email')); Simulate.click(button('Send to work email')); });
  assert.equal(calls, 1); assert.equal(host.querySelector('input[type="email"]').disabled, true);
  assert.match(host.querySelector('.forwardReceipt').textContent, /Submitting email/);
  await act(async () => resolve({ state: 'accepted', to: 'my-work@example.com' }));
  assert.match(host.textContent, /Accepted by the email provider/); assert.match(host.textContent, /delivery is not yet confirmed/);
  assert.equal(host.querySelector('input[type="email"]').disabled, false);
});

test('send failures preserve the draft and a saved receipt remains visible after reopening', async () => {
  await render({ onSend: async () => { throw new Error('Sending is temporarily unavailable'); } });
  await click(button('Forward to work email')); await type('to', 'my-work@example.com'); await type('body', 'Keep this introduction.');
  await click(button('Send to work email'));
  assert.match(host.textContent, /Sending is temporarily unavailable/);
  assert.equal(host.querySelector('textarea').value, 'Keep this introduction.');
  await render({ request: { ...row, work_email: { to: 'my-work@example.com', state: 'accepted' } } });
  assert.match(host.textContent, /Accepted by the email provider for my-work@example.com/);
});

test('terminal failure and ambiguous delivery are distinct and visible with the composer closed', async () => {
  await render({ request: { ...row, work_email: { state: 'failed', to: 'work@example.com', error: 'attachment_unavailable' } } });
  assert.match(host.querySelector('.forwardReceipt').textContent, /Sending failed/);
  assert.match(host.textContent, /resume is unavailable/);
  assert.equal(host.querySelector('textarea'), null);
  await render({ request: { ...row, work_email: { state: 'failed', to: 'work@example.com', error: 'delivery_unknown' } } });
  assert.match(host.textContent, /Sending result unknown/);
  assert.doesNotMatch(host.textContent, /Sending failed/);
});

test('queued receipts auto-refresh without resending and report completion to the inbox', async () => {
  const nativeSet = globalThis.setTimeout, nativeClear = globalThis.clearTimeout;
  const timers = new Map(); let count = 0, reads = 0, sends = 0; const receipts = [];
  globalThis.setTimeout = (fn, ms) => { timers.set(++count, { fn, ms }); return count; };
  globalThis.clearTimeout = id => timers.delete(id);
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  try {
    await render({ onSend: async () => { sends++; return { id: 'mail', state: 'queued', to: 'work@example.com' }; },
      onCheck: async id => { reads++; assert.equal(id, 'mail'); return { id, state: 'accepted', to: 'work@example.com' }; },
      onReceipt: receipt => receipts.push(receipt),
    });
    await click(button('Forward to work email')); await type('to', 'work@example.com');
    await click(button('Send to work email'));
    assert.match(host.textContent, /Checking status/);
    await act(async () => { const [id, timer] = [...timers].find(([, timer]) => timer.ms === 1200); timers.delete(id); await timer.fn(); });
    assert.equal(reads, 1); assert.equal(sends, 1);
    assert.equal(receipts.at(-1).state, 'accepted');
    assert.match(host.querySelector('.forwardReceipt').textContent, /Sent to email provider/);
    assert.equal(timers.size, 0);
    await click(button('Close email'));
    assert.match(host.querySelector('.forwardReceipt').textContent, /Sent to email provider/);
  } finally { globalThis.setTimeout = nativeSet; globalThis.clearTimeout = nativeClear; }
});
