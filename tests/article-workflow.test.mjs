import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { parseArticleWorkflow, workflowFigure, workflowTargets, overviewSource } from '../src/lib/articleWorkflow.mjs';
import { horizontalCylinderPath } from '../src/lib/workflowNodeShape.mjs';
import { applyWorkflowDraft } from '../src/lib/articleWorkflowDraft.mjs';
import { sanitizeArticle } from '../src/lib/sanitizeHtml.js';
import { workflowBounds, frameWorkflow, workflowStageHeight, zoomWorkflow } from '../src/lib/workflowViewport.mjs';

const source = 'flowchart LR\n A[Admin] --> B[(Database)]';
const config = { version: 1, title: 'Publish & retrieve', paths: [{ id: 'publish', label: 'Publish', steps: [
  { title: 'Save', description: 'Persist the content.', nodes: ['A'], edges: [] },
  { title: 'Commit', description: 'Commit the transaction.', nodes: ['B'], edges: [{ from: 'A', to: 'B' }] },
] }] };
const drafts = JSON.parse(readFileSync(new URL('../docs/content-drafts/article-workflows.json', import.meta.url)));
const overviews = JSON.parse(readFileSync(new URL('../docs/content-drafts/article-overviews.json', import.meta.url)));

test('overview data authors shapes, labels, topology and optional playback without project routing', () => {
  for (const draft of overviews) {
    const paths = drafts.find(item => item.sourceId === draft.sourceId).workflow.paths;
    const config = { ...draft.workflow, paths };
    const parsed = parseArticleWorkflow(JSON.stringify(config));
    assert.ok(parsed);
    assert.ok(parsed.components.filter(node => node.kind === 'stream').every(node => node.shape === 'horizontal-cylinder'));
    assert.ok(parsed.components.filter(node => node.kind === 'database').every(node => node.shape === 'cylinder'));
    let html = workflowFigure('', config);
    for (let i = 0; i < 3; i++) html = sanitizeArticle(html);
    const figure = new JSDOM(html).window.document.querySelector('figure');
    assert.deepEqual(parseArticleWorkflow(figure.dataset.workflow, figure.querySelector('.mermaid').textContent), parsed);
    assert.equal(figure.querySelector('.mermaid').textContent, overviewSource(parsed));
    assert.equal(parsed.paths.length, 2);
  }
});
test('overview rejects dangling edges, invalid shapes and unauthored steps', () => {
  const base = structuredClone(overviews[0].workflow);
  for (const mutate of [v => v.components.push(v.components[0]), v => v.components[0].shape = 'url(evil)',
    v => v.connections[0].to = 'absent', v => v.connections.push(v.connections[0]),
    v => v.paths = [{ id: 'bad', label: 'Bad', steps: [{ title: 'Bad', description: 'Bad', nodes: ['Absent'] }] }]]) {
    const value = structuredClone(base); mutate(value);
    assert.equal(parseArticleWorkflow(JSON.stringify(value)), null);
  }
  base.components[0].label = 'Label "]\nclick A "https://bad.example" <script>';
  const parsed = parseArticleWorkflow(JSON.stringify(base));
  assert.ok(parsed); assert.doesNotMatch(overviewSource(parsed), /<script>|\nclick A/);
});
test('horizontal stream silhouette stays within the original layout bounds', () => {
  const path = horizontalCylinderPath({ x: -70, y: -30, width: 140, height: 60 });
  assert.match(path, /^M -60 -30 H 60 A 10 30/);
  assert.match(path, /Z M -60 -30 A 10 30 0 0 1 -60 30$/);
});

test('workflow metadata and source survive repeated server sanitization', () => {
  let html = workflowFigure(source, config);
  for (let i = 0; i < 3; i++) {
    html = sanitizeArticle(html);
    const document = new JSDOM(html).window.document;
    assert.equal(document.querySelector('.mermaid').textContent, source);
    const parsed = parseArticleWorkflow(document.querySelector('figure').getAttribute('data-workflow'), source);
    assert.equal(parsed.title, config.title); assert.equal(parsed.paths[0].steps.length, 2);
  }
});
test('sanitizer preserves legacy syntax and removes active HTML', () => {
  const html = sanitizeArticle('<p onclick="bad()">Hi</p><script>bad()</script><div class="mermaid">sequenceDiagram\n A-->>B: &lt;request&gt; &amp; reply</div>');
  const document = new JSDOM(html).window.document;
  assert.equal(document.querySelector('.mermaid').textContent, 'sequenceDiagram\n A-->>B: <request> & reply');
  assert.equal(document.querySelector('script,[onclick]'), null);
});
test('config validation fails closed without interpreting article code', () => {
  for (const value of ['bad', '{}', JSON.stringify({ ...config, version: 2 }), JSON.stringify({ ...config, defaultPath: 'absent' }),
    JSON.stringify({ ...config, paths: [{ ...config.paths[0], steps: [{ title: 'Bad', description: 'Bad', nodes: ['A] click evil'] }] }] })]) {
    assert.equal(parseArticleWorkflow(value, source), null);
  }
  assert.equal(parseArticleWorkflow(JSON.stringify(config), '%%{init: {securityLevel: "loose"}}%%\n' + source), null);
  assert.equal(parseArticleWorkflow(JSON.stringify(config), source + '\nclick A "https://example.com"'), null);
  assert.equal(parseArticleWorkflow('x'.repeat(24001), source), null);
});
test('component icons are bounded article metadata and survive sanitization', () => {
  const withIcons = { ...config, components: [{ id: 'A', kind: 'client' }, { id: 'B', kind: 'database' }] };
  const document = new JSDOM(sanitizeArticle(workflowFigure(source, withIcons))).window.document;
  assert.deepEqual(parseArticleWorkflow(document.querySelector('figure').dataset.workflow, source).components, withIcons.components);
  for (const components of [[{ id: 'A', kind: 'https://untrusted/icon.svg' }], [{ id: 'A', kind: 'client' }, { id: 'A', kind: 'ai' }], new Array(81).fill({ id: 'A', kind: 'client' })]) {
    assert.equal(parseArticleWorkflow(JSON.stringify({ ...config, components }), source), null);
  }
});
test('step viewport contains all transformed targets, not just the first node', () => {
  const svg = { getCTM: () => ({ inverse: () => ({ multiply: value => value }) }) };
  const node = x => ({ getCTM: () => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: 0 }), getBBox: () => ({ x: -50, y: -30, width: 100, height: 60 }) });
  const bounds = workflowBounds(svg, [node(100), node(700)]);
  assert.deepEqual(bounds, { x: 50, y: -30, width: 700, height: 60 });
  const [x, y, width, height] = frameWorkflow(bounds, { width: 390, height: 300 }).split(' ').map(Number);
  assert.ok(x < bounds.x && x + width > bounds.x + bounds.width);
  assert.ok(y < bounds.y && y + height > bounds.y + bounds.height);
});
test('overview fits tall and wide authored diagrams inside desktop and mobile canvases', () => {
  for (const viewport of [{ width: 1024, height: 900 }, { width: 627, height: 725 }, { width: 358, height: 844 }, { width: 288, height: 568 }]) {
    const height = workflowStageHeight(viewport.width, viewport.height);
    assert.ok(height >= 240 && height <= 560);
    assert.ok(height <= viewport.height - 240);
    for (const bounds of [{ x: -8, y: -8, width: 550, height: 1065 }, { x: 0, y: 0, width: 2000, height: 240 }]) {
      const [x, y, w, h] = frameWorkflow(bounds, { width: viewport.width, height }).split(' ').map(Number);
      assert.ok(x <= bounds.x && y <= bounds.y);
      assert.ok(x + w >= bounds.x + bounds.width && y + h >= bounds.y + bounds.height);
    }
  }
});
test('workflow targets reference actual SVG nodes and edges, never guessed steps', () => {
  const svg = new JSDOM('<svg><g id="flowchart-A-0" class="node"/><g id="flowchart-B-1" class="node"/><path class="flowchart-link LS-A LE-B"/></svg>').window.document.querySelector('svg');
  const workflow = parseArticleWorkflow(JSON.stringify(config), source);
  assert.equal(workflowTargets(svg, workflow).get('publish')[1].length, 2);
  svg.querySelector('path').remove();
  assert.throws(() => workflowTargets(svg, workflow), /Edge not found/);
});
test('similar node IDs never bind to the wrong component or silently accept a missing one', () => {
  const document = new JSDOM('<svg><g id="flowchart-A-Worker-0" class="node"/><g id="flowchart-A-12" class="node"/><g id="flowchart-B-2" class="node"/><path class="flowchart-link LS-A LE-B"/></svg>').window.document;
  const svg = document.querySelector('svg');
  const parsed = parseArticleWorkflow(JSON.stringify(config), source);
  assert.equal(workflowTargets(svg, parsed).get('publish')[0][0].id, 'flowchart-A-12');
  document.getElementById('flowchart-A-12').remove();
  assert.throws(() => workflowTargets(svg, parsed), /Node not found/);
});
test('zoom preserves the center after a user pans the diagram', () => {
  const start = '200 300 800 400';
  assert.equal(zoomWorkflow(start, 1, 1.25), '280 340 640 320');
  assert.equal(zoomWorkflow(zoomWorkflow(start, 1, 1.25), 1.25, 1), start);
});
test('sequence workflow targets messages and labels', () => {
  const workflow = parseArticleWorkflow(JSON.stringify({ ...config, paths: [{ id: 'request', label: 'Request', steps: [{ title: 'Call', description: 'A calls B', messages: [0] }] }] }), 'sequenceDiagram\n A->>B: Call');
  const svg = new JSDOM('<svg><line class="messageLine0"/><text class="messageText">Call</text></svg>').window.document.querySelector('svg');
  assert.equal(workflowTargets(svg, workflow).get('request')[0].length, 2);
});
test('real article drafts only replace the intended figure and reject stale articles', () => {
  for (const draft of drafts) {
    const html = applyWorkflowDraft(draft.originalContent, draft);
    const document = new JSDOM(sanitizeArticle(html)).window.document;
    const figure = document.querySelector('figure[data-workflow]');
    assert.ok(parseArticleWorkflow(figure.getAttribute('data-workflow'), figure.querySelector('.mermaid').textContent));
    assert.equal(document.querySelectorAll('.mermaid').length, 2);
    assert.ok(html.endsWith('</article>'));
    assert.throws(() => applyWorkflowDraft(draft.originalContent + 'changed', draft), /Article changed/);
  }
});

test('workflow sanitization preserves media references, captions and existing article integrations', () => {
  const media = '<figure class="media-asset" data-media-id="11111111-1111-4111-8111-111111111111" data-media-kind="VIDEO"><figcaption>Demo</figcaption></figure>';
  const video = '<video controls playsinline preload="metadata"><source src="https://example.com/demo.mp4" type="video/mp4"><track kind="captions" src="https://example.com/demo.vtt" srclang="en" label="English" default></video>';
  const timeMachine = '<figure class="time-machine"><a href="/architecture#evolution/first">History</a></figure>';
  const html = sanitizeArticle(media + workflowFigure(source, config) + video + timeMachine);
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelector('figure[data-media-id]').dataset.mediaKind, 'VIDEO');
  assert.equal(doc.querySelector('figcaption').textContent, 'Demo');
  assert.ok(doc.querySelector('video[playsinline][preload="metadata"] track[default]'));
  assert.ok(doc.querySelector('figure.time-machine a'));
  assert.ok(parseArticleWorkflow(doc.querySelector('figure[data-workflow]').dataset.workflow, source));
});
test('project and blog pages compose workflow rendering with the existing media pipeline', () => {
  for (const page of ['pages/blog-single/[id].js', 'pages/work-single/[id].js']) {
    const code = readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.match(code, /renderMedia\(sanitizeArticle\(/);
    assert.match(code, /<ArticleDiagrams articleRef=\{articleRef\}/);
    assert.match(code, /<MediaEnhancer/);
    assert.doesNotMatch(code, /__mermaid_cdn|content-drafts/);
  }
});
