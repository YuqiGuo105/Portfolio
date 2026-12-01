import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseDocument, DomUtils } from 'htmlparser2';
import { applyWorkflowDraft } from '../src/lib/articleWorkflowDraft.mjs';
import { parseArticleWorkflow } from '../src/lib/articleWorkflow.mjs';
import { sanitizeArticle } from '../src/lib/sanitizeHtml.js';
const [draft] = JSON.parse(readFileSync(new URL('../docs/content-drafts/platform-workflows.json', import.meta.url)));

test('Platform workflows are authored in article data and preserve unrelated diagrams', () => {
  const next = applyWorkflowDraft(draft.originalContent, draft);
  const doc = parseDocument(next);
  const sanitized = parseDocument(sanitizeArticle(next));
  const figures = DomUtils.findAll(n => Boolean(n.attribs?.['data-workflow']), sanitized.children);
  assert.equal(figures.length, 6);
  for (const figure of figures) {
    const source = DomUtils.textContent(figure.children.find(n => n.name === 'div'));
    const config = parseArticleWorkflow(figure.attribs['data-workflow'], source);
    assert.ok(config?.paths?.length);
    if (config.kind === 'sequence') {
      const count = source.split('\n').filter(line => /^\s*\w+\s*(?:--?>[>x)]|--?\))/.test(line)).length;
      for (const path of config.paths) for (const step of path.steps) assert.ok(step.messages.every(index => index < count));
    }
  }
  for (const name of ['classDiagram', 'stateDiagram-v2']) assert.equal(next.split(name).length, draft.originalContent.split(name).length);
  const docBefore = parseDocument(draft.originalContent);
  const blocks = document => DomUtils.findAll(n => n.attribs?.class === 'mermaid', document.children);
  const before = blocks(docBefore), after = blocks(doc);
  assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i++) {
    if (!draft.diagrams.some(item => item.index === i)) assert.equal(DomUtils.textContent(after[i]), DomUtils.textContent(before[i]));
  }
  assert.throws(() => applyWorkflowDraft(draft.originalContent + '<p>New edit</p>', draft), /Article changed/);
  const bad = structuredClone(draft); bad.diagrams[1].originalSource = 'changed';
  assert.throws(() => applyWorkflowDraft(draft.originalContent, bad), /source changed/);
});
