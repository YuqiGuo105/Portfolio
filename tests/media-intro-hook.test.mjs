import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test, beforeEach, afterEach, after } from 'node:test';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = require('react-dom/test-utils');
const { transform } = require('next/dist/build/swc');
const { code } = await transform(readFileSync(new URL('../src/components/media/useIntroPresentation.js', import.meta.url), 'utf8'), {
  filename: 'useIntroPresentation.js', jsc: { parser: { syntax: 'ecmascript' }, target: 'es2020' }, module: { type: 'commonjs' },
});
const exports = {};
new Function('require', 'exports', code)(require, exports);
const useIntroPresentation = exports.default;
const intro = { id: 'yuqi-intro', src: '/demos/yuqi-intro.mp4', seconds: 60 };
let root, state, requests;
const originalFetch = globalThis.fetch;
function Probe({ seed = null, status = 'unavailable' }) {
  state = useIntroPresentation(seed, status);
  return React.createElement('output', null, state.status);
}
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  window.localStorage.clear();
  requests = [];
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
    const request = { url, options, resolve, reject }; requests.push(request);
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  root = createRoot(document.getElementById('root'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  globalThis.fetch = originalFetch;
});
after(() => dom.window.close());
async function render(props = {}, strict = false) {
  await act(async () => root.render(strict ? React.createElement(React.StrictMode, null, React.createElement(Probe, props)) : React.createElement(Probe, props)));
}
async function finish(result, ok = true) {
  await act(async () => requests.at(-1).resolve({ ok, json: async () => result }));
}

test('cookie-free first visit recovers missing static intro with one credential-free read', async () => {
  assert.equal(document.cookie, '');
  await render();
  assert.equal(state.status, 'loading');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/media/intro');
  assert.equal(requests[0].options.credentials, 'omit');
  await finish({ intro, introStatus: 'ready' });
  assert.deepEqual(state.intro, intro);
  assert.equal(state.status, 'ready');
  await render();
  assert.equal(requests.length, 1, 'no polling after recovery');
  assert.equal(document.cookie, '');
  assert.equal(window.localStorage.length, 0);
});

test('healthy static page and deliberately removed presentation need no extra request', async () => {
  await render({ seed: intro, status: 'ready' });
  assert.equal(state.status, 'ready');
  assert.equal(requests.length, 0);
  await render({ status: 'absent' });
  assert.equal(state.status, 'absent');
  assert.equal(requests.length, 0);
});

test('temporary API failure leaves a retryable state and does not poll', async () => {
  await render();
  await finish({}, false);
  assert.equal(state.status, 'unavailable');
  assert.equal(requests.length, 1);
  act(() => { state.refresh(); state.refresh(); });
  assert.equal(requests.length, 2, 'repeated retry clicks coalesce');
  await finish({ intro, introStatus: 'ready' });
  assert.equal(state.status, 'ready');
});

test('confirmed missing intro hides the entry after recovery, invalid payload does not', async () => {
  await render();
  await finish({ intro, introStatus: 'bad' });
  assert.equal(state.status, 'unavailable');
  act(() => { state.refresh(); });
  await finish({ intro: null, introStatus: 'absent' });
  assert.equal(state.status, 'absent');
});

test('strict effect cleanup cancels the old request without overwriting the new result', async () => {
  await render({}, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.signal.aborted, true);
  await finish({ intro, introStatus: 'ready' });
  assert.equal(state.status, 'ready');
});

test('navigation to a healthy variant aborts old recovery and preserves the new intro', async () => {
  await render();
  const old = requests[0];
  await render({ seed: intro, status: 'ready' });
  assert.equal(old.options.signal.aborted, true);
  await act(async () => old.resolve({ ok: true, json: async () => ({ intro: null, introStatus: 'absent' }) }));
  assert.equal(state.status, 'ready');
  assert.equal(state.intro, intro);
});
