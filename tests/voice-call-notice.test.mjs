// The call window says who processes a call before the microphone opens, once per browser.
// LiveVoiceCall is rendered in jsdom with its session, audio and scene modules replaced.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, beforeEach, afterEach, after } from 'node:test';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
globalThis.window = dom.window; globalThis.document = dom.window.document;
for (const key of ['navigator', 'localStorage', 'HTMLElement', 'requestAnimationFrame']) {
  Object.defineProperty(globalThis, key, { value: key === 'requestAnimationFrame' ? fn => setTimeout(fn, 0) : dom.window[key], configurable: true });
}
dom.window.matchMedia = () => ({ matches: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, Simulate } = require('react-dom/test-utils');
const { transform } = require('next/dist/build/swc');

const sessions = [];
class FakeSession {
  constructor(options) { this.options = options; this.closed = false; sessions.push(this); }
  start() { this.started = true; this.options.onState({ status: 'listening', error: '' }); }
  close() { this.closed = true; }
  mute() {}
  pageChanged() {}
  isNavigationCurrent() { return false; }
}
const classNames = new Proxy({}, { get: (_target, key) => String(key) });
const modules = {
  './VoiceCallStage': { __esModule: true, default: () => React.createElement('div', { 'data-stage': '' }) },
  '../lib/voice/googleLive.mjs': { GoogleLiveSession: FakeSession },
  '../lib/voice/qwenLive.mjs': { QwenLiveSession: FakeSession },
  '../lib/voice/pageContext.mjs': { readVoicePage: () => ({}) },
  '../lib/voice/protocol.mjs': { VOICE_TARGETS: {} },
  '../lib/voice/browserAudio.mjs': { BrowserVoiceAudio: class {} },
  '../lib/voice/audioActivation.mjs': { releaseVoiceAudio: () => {} },
  './LiveVoiceCall.module.css': { __esModule: true, default: classNames },
  'next/router': { useRouter: () => ({ events: { on() {}, off() {} }, push: async () => {} }) },
};
const file = path.join(root, 'src/components/LiveVoiceCall.js');
const { code } = await transform(readFileSync(file, 'utf8'), { filename: file,
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } }, target: 'es2020' }, module: { type: 'commonjs' } });
const exported = {};
new Function('require', 'exports', code)(name => modules[name] || require(name), exported);
const LiveVoiceCall = exported.default;

const nativeFetch = globalThis.fetch;
let mount, session;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
const dialog = () => document.querySelector('[role="dialog"]');
const button = name => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === name);
async function open() {
  await act(async () => { mount.render(React.createElement(LiveVoiceCall, { onClose() {} })); });
  await settle();
}

beforeEach(() => {
  sessions.length = 0;
  window.localStorage.clear();
  document.body.innerHTML = '<div id="root"></div>';
  mount = createRoot(document.getElementById('root'));
  session = { configured: true, provider: 'Qwen' };
  globalThis.fetch = async () => ({ ok: true, json: async () => session });
});
afterEach(async () => { await act(async () => { mount.unmount(); }); globalThis.fetch = nativeFetch; });
after(() => dom.window.close());

test('a first call names who processes it and opens no session until the visitor starts it', async () => {
  await open();
  const notice = dialog().querySelector('[data-voice-notice]');
  assert.ok(notice, 'the notice is shown');
  assert.match(notice.textContent, /sent live to Alibaba Cloud \(Qwen\)/);
  assert.match(notice.textContent, /No audio is saved; a text transcript is kept privately/);
  assert.equal(notice.querySelector('a').getAttribute('href'), '/privacy');
  assert.match(dialog().querySelector('[role="status"]').textContent, /Ready when you are/);
  assert.equal(sessions.length, 0, 'no session, so no microphone, before the visitor agrees');

  await act(async () => { Simulate.click(button('Start the call')); });
  await settle();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].started, true);
  assert.equal(window.localStorage.getItem('yuqi_voice_notice_v1'), '1');
  assert.equal(dialog().querySelector('[data-voice-notice]'), null);
  assert.match(dialog().querySelector('[role="status"]').textContent, /Listening/);
});

test('after the notice has been read once, a call starts as soon as it opens', async () => {
  window.localStorage.setItem('yuqi_voice_notice_v1', '1');
  await open();
  assert.equal(sessions.length, 1);
  assert.equal(dialog().querySelector('[data-voice-notice]'), null);
  assert.equal(button('Start the call'), undefined);
});

test('the notice names Google when the relay uses it', async () => {
  session = { configured: true, provider: 'Google' };
  await open();
  assert.match(dialog().querySelector('[data-voice-notice]').textContent, /sent live to Google \(Gemini\)/);
});

test('voice that is not available shows its reason and no notice', async () => {
  session = { configured: false, reason: 'busy' };
  await open();
  assert.equal(dialog().querySelector('[data-voice-notice]'), null);
  assert.match(dialog().textContent, /Mr. Pot is on another call/);
  assert.equal(sessions.length, 0);
});
