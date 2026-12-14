import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test, beforeEach, afterEach, after } from 'node:test';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, Simulate } = require('react-dom/test-utils');
const { transform } = require('next/dist/build/swc');
const { code } = await transform(readFileSync(new URL('../src/components/SearchOverlay.js', import.meta.url), 'utf8'), {
  filename: 'SearchOverlay.js', jsc: { parser: { syntax: 'ecmascript', jsx: true },
    transform: { react: { runtime: 'automatic' } }, target: 'es2020' }, module: { type: 'commonjs' },
});
const exports = {}, widgetEvents = [];
new Function('require', 'exports', code)(name => {
  if (name.endsWith('.css')) return { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) };
  if (name.includes('behaviorAnalytics')) return { trackBehavior() {} };
  if (name.includes('widgetTelemetry')) return { trackWidget: (...args) => widgetEvents.push(args) };
  return require(name);
}, exports);
const SearchOverlay = exports.default;
const fixture = { id: 'BLOG:1', source: 'Blog', title: 'Kubernetes guide', url: 'https://www.yuqi.site/blog-single/1',
  description: 'Container orchestration', sourceRequiresLogin: false };
const nativeFetch = globalThis.fetch;
let root, requests, opener;
const input = () => document.querySelector('input');
const tab = name => [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent === name);
const button = name => [...document.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') || el.textContent) === name);
const render = open => act(() => root.render(React.createElement(SearchOverlay, { isOpen: open, onClose: () => render(false) })));
const type = value => act(() => Simulate.change(input(), { target: { value } }));
const click = el => act(() => Simulate.click(el));
const advance = async (t, ms = 250) => act(async () => { t.mock.timers.tick(ms); });
const respond = async (index, results = [fixture], ok = true) => act(async () => {
  requests[index].resolve({ ok, json: async () => ({ results, total: results.length }) });
});

beforeEach(t => {
  document.body.innerHTML = '<button id="opener">Open</button><div id="root"></div>';
  opener = document.getElementById('opener'); opener.focus();
  root = createRoot(document.getElementById('root'));
  requests = [];
  widgetEvents.length = 0;
  globalThis.fetch = (url, options) => new Promise(resolve => requests.push({ url, ...options, resolve }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  render(true);
});
afterEach(t => {
  act(() => root.unmount());
  t.mock.timers.reset();
  globalThis.fetch = nativeFetch;
});
after(() => dom.window.close());

function enableDiscovery(t) {
  const previous = process.env.NEXT_PUBLIC_DISCOVERY_ENABLED;
  process.env.NEXT_PUBLIC_DISCOVERY_ENABLED = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_DISCOVERY_ENABLED;
    else process.env.NEXT_PUBLIC_DISCOVERY_ENABLED = previous;
  });
}

test('legacy hints fall back to ranked results; submitted search uses the full response once', async t => {
  enableDiscovery(t);
  type('k8s'); await advance(t);
  assert.match(requests[0].url, /^\/api\/discovery\/suggest\?/);
  await act(async () => requests[0].resolve(Response.json({ suggestions: [{ kind: 'query', text: 'Kubernetes' }] })));
  assert.doesNotMatch(document.body.textContent, /No matches/);
  assert.equal(requests[1].url, '/api/search?q=k8s&limit=20');
  await respond(1);
  assert.match(document.body.textContent, /Kubernetes guide/);
  act(() => Simulate.keyDown(input(), { key: 'Enter' }));
  await advance(t);
  assert.match(requests[2].url, /discovery\/search.*semantic=1/);
  await respond(2);
  assert.equal(requests.length, 3);
  assert.match(document.body.textContent, /Kubernetes guide/);
});

test('composed Chinese can reach Life, obsolete lookups cannot overwrite a filtered search', async t => {
  enableDiscovery(t);
  type('盐'); await advance(t);
  assert.doesNotMatch(document.body.textContent, /No matches/);
  act(() => Simulate.compositionStart(input())); type('盐湖'); await advance(t);
  assert.equal(requests.length, 0);
  type('盐湖城'); act(() => Simulate.compositionEnd(input())); await advance(t);
  await act(async () => requests[0].resolve(Response.json({ suggestions: [] })));
  assert.equal(new URL(requests[1].url, 'http://localhost').searchParams.get('q'), '盐湖城');
  await respond(1, [{ ...fixture, title:'Travel journal', source:'Life', sourceRequiresLogin:true }]);
  assert.match(document.body.textContent, /Sign in to read/);
  click(tab('Projects')); await advance(t); await respond(2, [], false);
  assert.match(requests[3].url, /source=project/);
  click(tab('Articles')); await advance(t);
  assert.ok(requests[3].signal.aborted);
  await respond(4); await respond(3, []);
  assert.match(document.body.textContent, /Kubernetes guide/);
  assert.equal(requests.length, 5);
});

test('mixed results survive title suggestions, and a complete empty lookup or 429 never triggers a second request', async t => {
  enableDiscovery(t);
  type('kafka'); await advance(t);
  await act(async () => requests[0].resolve(Response.json({
    suggestions: [{ kind: 'blog', id: '1', text: 'Kafka', url: fixture.url }],
    results: [{ ...fixture, title: 'Kafka' }, { ...fixture, source: 'Resume', title: 'Distributed systems engineer' }], total: 2,
  })));
  assert.equal(requests.length, 1);
  assert.equal(document.querySelectorAll('[data-testid="search-result"]').length, 2);
  assert.equal(document.querySelector('[data-testid="search-result"] h3').textContent, 'Kafka');
  type('nonesuch'); await advance(t); await respond(1, []);
  assert.match(document.body.textContent, /No matches/);
  type('k8s'); await advance(t);
  await act(async () => requests[2].resolve(new Response(null,{status:429})));
  assert.equal(requests.length, 3);
  assert.ok(button('Try again'));
});

test('records a search open once, not each input change', () => {
  type('kafka'); type('kafka pipeline');
  assert.deepEqual(widgetEvents, [['search']]);
});

test('a topic runs the real search, highlights once and lets the keyboard return to the input', async t => {
  enableDiscovery(t);
  click(button('Kubernetes')); await advance(t);
  assert.equal(input().value, 'Kubernetes');
  assert.match(requests[0].url, /suggest\?q=Kubernetes/);
  await respond(0, [{ ...fixture, tags: 'Kubernetes, Docker', description: 'Kubernetes in production' }, { ...fixture, id: '2' }]);
  const rows = document.querySelectorAll('[data-testid="search-result"]');
  assert.equal(rows[0].querySelectorAll('mark').length, 1);
  assert.equal(rows[0].querySelector('h3 mark').textContent, 'Kubernetes');
  for (const [key, target] of [['ArrowDown', rows[0]], ['ArrowDown', rows[1]], ['ArrowUp', rows[0]], ['ArrowUp', input()]]) {
    act(() => Simulate.keyDown(document.activeElement, { key }));
    assert.equal(document.activeElement, target);
  }
});

test('search highlighting handles full-width abbreviations and treats punctuation literally', async t => {
  type('Ｋ８Ｓ'); await advance(t); await respond(0);
  assert.equal(document.querySelector('h3 mark').textContent, 'Kubernetes');
  type('C++'); await advance(t); await respond(1, [{ ...fixture, title: 'C++ notes' }]);
  assert.equal(document.querySelector('h3 mark').textContent, 'C++');
});

test('submitting the current query keeps usable matches while detailed results load', async t => {
  enableDiscovery(t);
  type('docker'); await advance(t); await respond(0);
  click(button('Search all content')); await advance(t);
  assert.equal(document.querySelector('[role="tabpanel"]').getAttribute('aria-busy'), 'true');
  assert.ok(document.querySelector('[data-testid="search-result"]'));
  await respond(1, [{ ...fixture, title: 'Docker article' }]);
  assert.equal(document.querySelector('h3').textContent, 'Docker article');
});

test('debounces, aborts obsolete requests and ignores late responses', async t => {
  type('old'); await advance(t);
  type('k8s'); assert.equal(requests[0].signal.aborted, true);
  await advance(t); await respond(1);
  await respond(0, [{ ...fixture, title: 'Obsolete result' }]);
  assert.match(document.body.textContent, /Kubernetes guide/);
  assert.doesNotMatch(document.body.textContent, /Obsolete result/);
});

test('IME composition sends only the completed query', async t => {
  act(() => Simulate.compositionStart(input())); type('盐'); await advance(t, 500);
  assert.equal(requests.length, 0);
  type('盐湖城'); act(() => Simulate.compositionEnd(input())); await advance(t);
  assert.equal(new URL(requests[0].url, 'http://localhost').searchParams.get('q'), '盐湖城');
});

test('failed requests offer retry and retain the original query', async t => {
  type('k8s'); await advance(t); await respond(0, [], false);
  assert.match(document.body.textContent, /Search temporarily unavailable/);
  click(button('Try again')); await advance(t); await respond(1);
  assert.equal(input().value, 'k8s');
  assert.match(document.body.textContent, /Kubernetes guide/);
});

test('deadline exits loading and aborts a stalled request', async t => {
  type('k8s'); await advance(t); await advance(t, 18000);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(document.querySelector('[role="tabpanel"]').getAttribute('aria-busy'), 'false');
  assert.ok(button('Try again'));
});

test('empty category can search all content and reopening resets the filter', async t => {
  type('k8s'); click(tab('Life')); await advance(t); await respond(0, []);
  assert.match(document.body.textContent, /No matches in Life/);
  click(button('Search all content')); await advance(t); await respond(1);
  assert.equal(new URL(requests[1].url, 'http://localhost').searchParams.has('source'), false);
  click(tab('Projects')); render(false); render(true);
  assert.equal(tab('All').getAttribute('aria-selected'), 'true');
  assert.equal(input().value, '');
});

test('focus is trapped and restored, scroll lock is released on close', () => {
  assert.equal(document.activeElement, input());
  assert.equal(document.body.style.overflow, 'hidden');
  act(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true })));
  assert.equal(document.activeElement.getAttribute('href'), '/cv');
  act(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })));
  assert.equal(document.querySelector('[role="dialog"]'), null);
  assert.equal(document.activeElement, opener);
  assert.equal(document.body.style.overflow, '');
});

test('restricted sources display a sign-in label without changing their canonical link', async t => {
  type('盐湖城'); await advance(t); await respond(0, [{ ...fixture, source: 'Life', sourceRequiresLogin: true,
    title: 'Travel journal', url: 'https://www.yuqi.site/life-blog/2' }]);
  const result = document.querySelector('[data-testid="search-result"]');
  assert.match(result.textContent, /Sign in to read/);
  assert.equal(result.href, 'https://www.yuqi.site/life-blog/2');
});
