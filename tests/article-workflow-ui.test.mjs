import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test, beforeEach, afterEach, after } from 'node:test';
import { JSDOM } from 'jsdom';
import * as workflow from '../src/lib/articleWorkflow.mjs';
import * as viewport from '../src/lib/workflowViewport.mjs';
import * as nodeShape from '../src/lib/workflowNodeShape.mjs';
const require = createRequire(import.meta.url);
const dom = new JSDOM('<body></body>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.MutationObserver = dom.window.MutationObserver;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.SVGElement.prototype.getBBox = function () {
  return { x: Number(this.getAttribute('x') || 0), y: Number(this.getAttribute('y') || 0),
    width: Number(this.getAttribute('width') || 20), height: Number(this.getAttribute('height') || 20) };
};
const observers = [];
globalThis.IntersectionObserver = class {
  constructor(callback, options) { this.callback = callback; this.options = options; observers.push(this); }
  observe() { this.callback([{ isIntersecting: true }]); }
  disconnect() {}
};
const React = require('react'), { createRoot } = require('react-dom/client'), { act, Simulate } = require('react-dom/test-utils');
const { transform } = require('next/dist/build/swc');
const sanitization = await import('../src/lib/sanitizeDiagram.mjs');
const css = new Proxy({}, { get: (_, key) => key });
async function component(file, imports = {}) {
  const filename = new URL('../' + file, import.meta.url).pathname;
  const { code } = await transform(readFileSync(filename, 'utf8'), { filename, jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } }, target: 'es2020' }, module: { type: 'commonjs' } });
  const exports = {};
  new Function('require', 'exports', code)(name => name.endsWith('.css') ? { __esModule: true, default: css } : imports[name] || require(name), exports);
  return exports.default;
}
const svg = '<svg viewBox="0 0 200 100"><g id="flowchart-A-0" class="node"><rect width="20" height="20"/></g><g id="flowchart-B-1" class="node"><rect width="20" height="20"/></g><path class="flowchart-link LS-A LE-B"/></svg>';
let renders = 0, fail = false, renderedSvg = svg;
const DiagramIcon = await component('src/components/DiagramIcon.js');
const Diagram = await component('src/components/WorkflowDiagram.js', {
  '../lib/articleWorkflow.mjs': workflow,
  '../lib/workflowViewport.mjs': viewport,
  '../lib/workflowNodeShape.mjs': nodeShape,
  '../lib/sanitizeDiagram.mjs': sanitization,
  './DiagramIcon': { __esModule: true, default: DiagramIcon },
  '../lib/mermaidRenderer.mjs': { renderArticleDiagram: async () => { renders++; if (fail) throw Error('offline'); return renderedSvg; } },
});
const ArticleDiagrams = await component('src/components/ArticleDiagrams.js', {
  '../lib/articleWorkflow.mjs': workflow,
  'next/dynamic': { __esModule: true, default: () => Diagram },
});
const Editor = await component('src/components/admin/RichTextEditor.js', {
  '../../supabase/supabaseClient': { supabase: {} },
  '../../lib/writerApi': { writerApi: {} },
  '../../lib/media/markup.mjs': {},
  '../../lib/media/upload.mjs': {},
  'next/dynamic': { __esModule: true, default: () => () => React.createElement('div', { 'data-rich-editor': true }) },
});
const raw = { version: 1, title: 'Workflow', components: [{ id: 'A', kind: 'client' }, { id: 'B', kind: 'stream' }], paths: [{ id: 'main', label: 'Main', steps: [
  { title: 'First', description: 'Save the content.', nodes: ['A'] },
  { title: 'Second', description: 'Commit the transaction.', nodes: ['B'], edges: [{ from: 'A', to: 'B' }] },
] }, { id: 'alternate', label: 'Alternate', steps: [{ title: 'Other path', description: 'Another authored path.', nodes: ['B'] }] }] };
const config = workflow.parseArticleWorkflow(JSON.stringify(raw), 'flowchart LR\n A-->B');
let container, root;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; document.body.className = ''; container = document.getElementById('root'); root = createRoot(container); renders = 0; fail = false; renderedSvg = svg; observers.length = 0; });
afterEach(async () => { await act(async () => root.unmount()); });
after(() => dom.window.close());
const mount = props => act(async () => root.render(React.createElement(Diagram, { source: 'flowchart LR\n A-->B', workflow: config, ...props })));
const button = name => container.querySelector(`button[aria-label="${name}"]`);
const click = name => act(async () => Simulate.click(button(name)));
const choose = value => act(async () => { const select = container.querySelector('select'); select.value = value; Simulate.change(select); });

test('article HTML and Markdown code blocks share the renderer without duplicate mounts', async () => {
  const article = document.createElement('article');
  article.innerHTML = workflow.workflowFigure('flowchart LR\n A-->B', raw)
    + '<pre class="mermaid"><code class="language-mermaid">flowchart LR\n A-->B</code></pre>';
  document.body.appendChild(article);
  const articleRef = { current: article };
  await act(async () => root.render(React.createElement(ArticleDiagrams, { articleRef, contentKey: 'article-1' })));
  assert.equal(article.querySelectorAll('[data-article-diagram]').length, 2);
  assert.equal(article.querySelector('pre').hidden, true);
  assert.equal(article.querySelector('figure > .mermaid').hidden, true);
  assert.ok(article.querySelector('figure > .mermaid').previousElementSibling.querySelector('[data-article-diagram]'));
  assert.equal(renders, 2);
  await act(async () => root.render(null));
  assert.equal(article.querySelectorAll('[data-article-diagram]').length, 0);
  assert.equal(article.querySelector('pre').hidden, false);
  assert.equal(article.querySelector('figure > .mermaid').hidden, false);
});

test('next, previous, reset, branch and zoom update existing SVG without rerender', async () => {
  await mount(); const element = container.querySelector('.diagram > svg');
  const overviewView = element.getAttribute('viewBox');
  assert.ok(container.querySelector('[data-workflow-ready]'));
  assert.ok(button('Next step'));
  await choose('main');
  assert.equal(button('Previous step').disabled, true);
  await click('Next step'); assert.match(container.textContent, /2 \/ 2/); assert.equal(button('Next step').disabled, true);
  assert.equal(container.querySelector('.flowchart-link').getAttribute('data-step-active'), 'true');
  await click('Previous step');
  assert.match(container.textContent, /1 \/ 2/);
  const initialView = element.getAttribute('viewBox');
  await click('Zoom in'); assert.notEqual(element.getAttribute('viewBox'), initialView);
  await click('Fit diagram'); assert.equal(element.getAttribute('viewBox'), overviewView);
  assert.equal(container.querySelector('select').value, '');
  await choose('alternate');
  assert.match(container.textContent, /Other path/); assert.match(container.textContent, /1 \/ 1/);
  assert.equal(renders, 1); assert.equal(container.querySelector('.diagram > svg'), element);
});
test('initial overview fits the viewport and zoom changes by 25% without growing the canvas', async () => {
  await mount();
  const stage = container.querySelector('.diagram'), element = stage.querySelector('svg');
  const overview = element.getAttribute('viewBox'), height = stage.style.height;
  assert.equal(stage.dataset.view, 'overview');
  assert.equal(container.querySelector('output').textContent, '100%');
  assert.equal(button('Zoom out').disabled, true);
  assert.ok(parseInt(height, 10) <= window.innerHeight - 240);
  await click('Zoom in');
  assert.equal(container.querySelector('output').textContent, '125%');
  assert.equal(stage.style.height, height);
  assert.equal(Number(element.getAttribute('viewBox').split(' ')[2]), Number(overview.split(' ')[2]) / 1.25);
  await click('Zoom out'); assert.equal(element.getAttribute('viewBox'), overview);
  await choose('main'); await click('Play workflow');
  await click('Fit diagram');
  assert.equal(container.querySelector('select').value, '');
  assert.equal(container.querySelector('[data-step-active]'), null);
  assert.equal(button('Pause workflow'), null);
  assert.equal(stage.style.height, height);
  assert.equal(element.getAttribute('viewBox'), overview);
  assert.equal(renders, 1);
});
test('step buttons and playback are available directly from the initial overview', async () => {
  await mount();
  assert.equal(container.querySelector('.diagram').dataset.view, 'overview');
  await click('Step 2: Second');
  assert.equal(container.querySelector('select').value, 'main');
  assert.match(container.querySelector('.stepDetail').textContent, /Second/);
  await click('Fit diagram'); await click('Next step');
  assert.match(container.querySelector('.stepDetail').textContent, /First/);
  await click('Fit diagram'); await click('Play workflow');
  assert.ok(button('Pause workflow'));
  assert.equal(container.querySelector('.diagram').dataset.view, 'step');
});
test('an authored default path controls direct steps without leaving Overview initially', async () => {
  await mount({ workflow: { ...config, defaultPath: 'alternate' } });
  assert.equal(container.querySelector('.diagram').dataset.view, 'overview');
  await click('Step 1: Other path');
  assert.equal(container.querySelector('select').value, 'alternate');
});
test('legacy local links keep positions and work by pointer or keyboard without external navigation', async () => {
  renderedSvg = '<svg viewBox="0 0 200 100"><a transform="translate(100,50)" href="#local-section"><g class="node"><text>Section</text></g></a></svg>';
  const target = document.createElement('h2'); target.id = 'local-section'; document.body.appendChild(target);
  let scrolls = 0; target.scrollIntoView = () => { scrolls++; };
  await mount({ workflow: null });
  const link = container.querySelector('[data-diagram-link]');
  assert.equal(link.getAttribute('transform'), 'translate(100,50)');
  await act(async () => link.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
  await act(async () => link.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  assert.equal(scrolls, 2);
  assert.equal(container.querySelector('a'), null);
});
test('direct step selection is article-authored, pauses playback and returns to overview', async () => {
  await mount(); await choose('main'); await click('Play workflow');
  assert.equal(container.querySelector('.diagram').dataset.playing, 'true');
  await click('Step 2: Second');
  assert.match(container.querySelector('.stepDetail').textContent, /Second/);
  assert.equal(container.querySelector('.diagram').dataset.playing, undefined);
  assert.ok(button('Play workflow'));
  await click('Fit diagram');
  assert.ok(button('Step 2: Second'));
  assert.equal(container.querySelector('.diagram').dataset.view, 'overview');
  assert.equal(renders, 1);
});
test('zoom preserves a panned viewport and Fit restores the original full diagram', async () => {
  await mount();
  const svg = container.querySelector('.diagram > svg'), initial = svg.getAttribute('viewBox');
  svg.setAttribute('viewBox', '200 300 800 400');
  await click('Zoom in'); assert.equal(svg.getAttribute('viewBox'), '280 340 640 320');
  await click('Zoom out'); assert.equal(svg.getAttribute('viewBox'), '200 300 800 400');
  await click('Fit diagram'); assert.equal(svg.getAttribute('viewBox'), initial);
});
test('pointer drag pauses playback and cannot accidentally select a component', async () => {
  await mount(); await choose('main'); await click('Play workflow');
  const stage = container.querySelector('.diagram'), svg = stage.querySelector('svg');
  svg.getScreenCTM = () => ({ a: 2, d: 2 });
  const view = svg.getAttribute('viewBox').split(' ').map(Number);
  await act(async () => Simulate.pointerDown(stage, { button: 0, pointerId: 1, clientX: 50, clientY: 50 }));
  await act(async () => Simulate.pointerMove(stage, { buttons: 1, pointerId: 1, clientX: 90, clientY: 70 }));
  await act(async () => Simulate.pointerUp(stage, { pointerId: 1 }));
  assert.deepEqual(svg.getAttribute('viewBox').split(' ').map(Number), [view[0] - 20, view[1] - 10, view[2], view[3]]);
  assert.ok(button('Play workflow'));
  const node = container.querySelector('[data-node-id="B"]');
  await act(async () => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
  assert.equal(node.getAttribute('aria-pressed'), 'false');
  await act(async () => Simulate.pointerDown(stage, { button: 0, pointerId: 2, clientX: 50, clientY: 50 }));
  await act(async () => Simulate.pointerUp(stage, { pointerId: 2 }));
  await act(async () => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
  assert.equal(node.getAttribute('aria-pressed'), 'true');
});
test('play advances, then pauses when the diagram leaves the viewport', async () => {
  await mount(); await choose('main'); await click('Play workflow'); assert.ok(button('Pause workflow'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 2250)); });
  assert.match(container.textContent, /2 \/ 2/); assert.ok(button('Play workflow'));
  await click('Replay from start');
  await act(async () => observers.find(observer => !observer.options).callback([{ isIntersecting: false }]));
  assert.ok(button('Play workflow'));
});
test('load error can retry and missing authored references retain a static diagram', async () => {
  const callbacks = []; fail = true;
  await mount({ onRendered: success => callbacks.push(success) });
  assert.ok(button('Retry diagram')); assert.deepEqual(callbacks, [false]);
  fail = false; await click('Retry diagram'); assert.ok(container.querySelector('[data-workflow-ready]'));
  const broken = structuredClone(config); broken.paths[0].steps[0].nodes = ['Absent'];
  await mount({ workflow: broken });
  assert.match(container.textContent, /references need updating/); assert.ok(container.querySelector('svg')); assert.equal(button('Next step'), null);
});
test('dark theme rerenders once and preserves step selection', async () => {
  await mount(); await choose('main'); await click('Next step');
  await act(async () => { document.body.classList.add('dark-skin'); await new Promise(resolve => setTimeout(resolve, 0)); });
  assert.equal(renders, 2); assert.match(container.textContent, /2 \/ 2/);
  assert.equal(container.querySelector('.flowchart-link').getAttribute('data-step-active'), 'true');
});
test('overview keeps the whole topology visible and clears step highlights', async () => {
  await mount();
  const svg = container.querySelector('.diagram > svg');
  await choose('main'); await click('Next step'); await choose('');
  assert.equal(container.querySelector('.diagram').dataset.view, 'overview');
  assert.equal(container.querySelector('[data-step-active]'), null);
  assert.ok(button('Next step'));
  await act(async () => container.querySelector('[data-node-id="B"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
  assert.match(container.textContent, /Commit the transaction/);
  assert.equal(container.querySelector('[data-node-id="B"]').getAttribute('aria-pressed'), 'true');
  await click('Clear selection');
  assert.equal(container.querySelector('.diagram > svg'), svg);
  assert.equal(renders, 1);
});
test('v2 horizontal shapes, keyboard details and connection navigation use authored data', async () => {
  const structured = workflow.parseArticleWorkflow(JSON.stringify({
    version: 2, title: 'Events', summary: 'Authored overview.',
    components: [
      { id: 'A', kind: 'database', label: 'Store', description: 'Durable records.' },
      { id: 'B', kind: 'stream', label: 'Event bus', description: 'Committed events.' },
    ], connections: [{ from: 'A', to: 'B' }], paths: raw.paths,
  }));
  await mount({ workflow: structured });
  const stream = container.querySelector('[data-node-id="B"]');
  assert.ok(stream.querySelector('[data-shape="horizontal-cylinder"]'));
  assert.equal(container.querySelector('[data-node-id="A"] [data-shape="horizontal-cylinder"]'), null);
  await act(async () => stream.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  assert.match(container.textContent, /Committed events/);
  assert.equal(stream.getAttribute('aria-pressed'), 'true');
  await act(async () => Simulate.click(container.querySelector('.connections button')));
  assert.match(container.querySelector('.detail').textContent, /Durable records/);
  await choose('main'); await click('Next step');
  assert.ok(stream.hasAttribute('data-step-active'));
  assert.equal(renders, 1);
});
test('reduced motion and hidden documents stop playback but retain manual steps', async () => {
  let motionChanged;
  const motion = { matches: true, addEventListener: (_, listener) => { motionChanged = listener; }, removeEventListener() {} };
  window.matchMedia = () => motion;
  try {
    await mount(); await choose('main'); await click('Play workflow');
    assert.equal(button('Play workflow').disabled, true); assert.match(container.textContent, /1 \/ 2/);
    await click('Next step'); assert.match(container.textContent, /2 \/ 2/);
    await act(async () => { motion.matches = false; motionChanged(); });
    assert.equal(button('Play workflow').disabled, false);
    await click('Replay from start'); assert.ok(button('Pause workflow'));
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
    assert.ok(button('Play workflow'));
  } finally { delete window.matchMedia; delete document.hidden; }
});
test('structured article editor does not mount Quill or lose workflow metadata', async () => {
  const html = workflow.workflowFigure('flowchart LR\n A-->B', raw); let changed;
  await act(async () => root.render(React.createElement(Editor, { value: html, onChange: value => { changed = value; } })));
  assert.equal(container.querySelector('[data-rich-editor]'), null);
  const input = container.querySelector('textarea'); assert.equal(input.value, html);
  await act(async () => { input.value = html + '<p>New paragraph</p>'; Simulate.change(input); });
  assert.equal(changed, html + '<p>New paragraph</p>');
});
