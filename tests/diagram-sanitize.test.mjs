import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('');
globalThis.window = dom.window;
const { sanitizeDiagram } = await import('../src/lib/sanitizeDiagram.mjs');
after(() => dom.window.close());

test('linked Mermaid nodes keep their wrapper transforms and local deep links', () => {
  const fragment = sanitizeDiagram('<svg><a transform="translate(200,100)" xlink:href="#publish" target="_blank"><g class="node"><text>Publish</text><rect width="100" height="50"/></g></a></svg>');
  const node = fragment.querySelector('.node');
  assert.equal(node.parentElement.getAttribute('transform'), 'translate(200,100)');
  assert.equal(node.parentElement.dataset.diagramLink, 'publish');
  assert.equal(node.parentElement.getAttribute('role'), 'link');
  assert.equal(fragment.querySelector('a'), null);
  assert.equal(fragment.querySelector('[href], [target]'), null);
});
test('unsafe or external navigation and event handlers are removed without losing layout', () => {
  for (const href of ['javascript:alert(1)', 'https://example.com', '//example.com', '#bad/slash']) {
    const fragment = sanitizeDiagram(`<svg><script>alert(1)</script><foreignObject><div>HTML</div></foreignObject><a href="${href}" transform="translate(30,40)" onclick="alert(1)"><g class="node"><rect onload="alert(1)" /></g></a></svg>`);
    assert.equal(fragment.querySelector('.node').parentElement.getAttribute('transform'), 'translate(30,40)');
    assert.equal(fragment.querySelector('[data-diagram-link], [onclick], [onload], script, foreignObject, a'), null);
  }
});
