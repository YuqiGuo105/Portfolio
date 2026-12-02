import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
const require = createRequire(import.meta.url);
const dom = new JSDOM('<body></body>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window; globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react'), { createRoot } = require('react-dom/client'), { act, Simulate } = require('react-dom/test-utils');
const { transform } = require('next/dist/build/swc');
const filename = new URL('../src/components/ContentEngagement.js', import.meta.url).pathname;
const { code } = await transform(readFileSync(filename, 'utf8'), { filename, jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } }, target: 'es2020' }, module: { type: 'commonjs' } });
const exports = {};
new Function('require', 'exports', code)(name => name.endsWith('.css') ? { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) } : require(name), exports);
const Component = exports.default;
let container, root, observers, calls, response, saved;
const payload = () => ({ counts: { like: 2, love: 0, insightful: 3, smile: 1 }, mine: [], commentCount: 0, comments: [], nextCursor: null });
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'; container = document.getElementById('root'); root = createRoot(container);
  observers = []; calls = []; saved = [];
  globalThis.IntersectionObserver = class { constructor(callback) { this.callback = callback; observers.push(this); } observe() {} disconnect() {} };
  response = async (_url, options) => options.method === 'POST' ? { status: 'pending' } : payload();
  globalThis.fetch = async (url, options = {}) => { calls.push({ url, options }); const value = await response(url, options); return { ok: !value.error, json: async () => value }; };
});
afterEach(async () => { await act(async () => root.unmount()); }); after(() => dom.window.close());
const mount = id => act(async () => root.render(React.createElement(Component, { contentType: 'PROJECT', contentId: id || '8edf9020-39b6-4db4-83b3-43c459bef1cf' })));
const show = () => act(async () => observers.at(-1).callback([{ isIntersecting: true }]));
const click = label => act(async () => Simulate.click(container.querySelector(`button[aria-label="${label}"]`)));
async function draft() {
  await act(async () => { Simulate.change(container.querySelector('textarea'), { target: { value: 'A useful article' } }); Simulate.change(container.querySelector('input[autocomplete="name"]'), { target: { value: 'Reader' } }); });
}
const submit = () => act(async () => Simulate.submit(container.querySelector('form')));
test('loads only near viewport, exposes four real controls and no email field', async () => {
  await mount(); assert.equal(calls.length, 0); assert.equal(container.querySelectorAll('.reaction').length, 4);
  assert.ok([...container.querySelectorAll('.reaction')].every(b => b.disabled));
  await show(); assert.equal(calls.length, 1); assert.match(container.textContent, /No comments yet/);
  assert.equal(container.querySelector('input[type="email"]'), null);
  assert.equal(container.querySelector('button[aria-label="Like"]').textContent.startsWith('2'), true);
});
test('like, cancel and failures use confirmed totals rather than inventing a successful count', async () => {
  await mount(); await show();
  response = async (_url, options) => { const body = JSON.parse(options.body); saved.push(body); return { counts: { ...payload().counts, like: body.active ? 3 : 2 }, mine: body.active ? ['like'] : [], commentCount: 0 }; };
  await click('Like'); assert.equal(container.querySelector('[aria-label="Like"]').getAttribute('aria-pressed'), 'true');
  await click('Like'); assert.deepEqual(saved, [{ reaction: 'like', active: true }, { reaction: 'like', active: false }]);
  response = async () => ({ error: 'rate_limited' }); await click('Like');
  assert.equal(container.querySelector('[aria-label="Like"]').getAttribute('aria-pressed'), 'false');
  assert.match(container.querySelector('[role="alert"]').textContent, /minute/);
});
test('failed load is not an empty result; retry restores the form', async () => {
  response = async () => ({ error: 'unavailable' }); await mount(); await show();
  assert.doesNotMatch(container.textContent, /No comments yet/); assert.ok(container.querySelector('[type="submit"]').disabled);
  response = async () => payload(); await act(async () => Simulate.click(container.querySelector('.error button')));
  assert.equal(container.querySelector('[type="submit"]').disabled, false);
});
test('comment stays private pending review, retries keep the same id and do not discard input', async () => {
  await mount(); await show(); await draft();
  response = async (_url, options) => { saved.push(JSON.parse(options.body)); return saved.length === 1 ? { error: 'unavailable' } : { status: 'pending' }; };
  await submit(); assert.equal(container.querySelector('textarea').value, 'A useful article');
  await submit(); assert.equal(saved[0].requestId, saved[1].requestId); assert.equal(container.querySelector('textarea').value, '');
  assert.match(container.textContent, /waiting for review/); assert.equal(container.querySelectorAll('.comments li').length, 0);
});
test('approved comments are text, pagination appends without duplicates', async () => {
  const comment = { id: 'a', author_name: '<script>reader</script>', body: '<img src=x onerror=alert(1)>', created_at: '2026-12-01T10:00:00Z' };
  response = async () => ({ ...payload(), commentCount: 2, comments: [comment], nextCursor: 'next' });
  await mount(); await show(); assert.equal(container.querySelector('.comments script, .comments img'), null);
  response = async () => ({ ...payload(), commentCount: 2, comments: [comment, { ...comment, id: 'b' }], nextCursor: null });
  await act(async () => Simulate.click(container.querySelector('.more')));
  assert.equal(container.querySelectorAll('.comments li').length, 2); assert.equal(container.querySelector('.more'), null);
});
test('changing article resets draft and old in-flight responses cannot populate the new article', async () => {
  await mount(); await show(); await draft();
  await mount('c049c604-50bd-4265-9318-866fd5f1a69e'); assert.equal(container.querySelector('textarea').value, '');
  assert.equal(container.querySelector('[aria-label="Like"]').disabled, true); await show();
  assert.ok(calls.at(-1).url.includes('c049c604'));
});
test('both detail routes mount the shared component without changing Life comments', () => {
  for (const [path, type] of [['pages/blog-single/[id].js', 'BLOG'], ['pages/work-single/[id].js', 'PROJECT']]) {
    const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
    assert.match(source, new RegExp(`ContentEngagement contentId=.*contentType="${type}"`));
  }
  assert.match(readFileSync(new URL('../pages/life-blog/[id].js', import.meta.url), 'utf8'), /<BlogComments/);
  const css = readFileSync(new URL('../src/components/ContentEngagement.module.css', import.meta.url), 'utf8');
  assert.match(css, /dark-skin/); assert.match(css, /height: 44px/); assert.match(css, /font-size: 16px/);
});
