import { parseDocument, DomUtils } from 'htmlparser2';
import { workflowFigure } from './articleWorkflow.mjs';

export function applyWorkflowDraft(article, draft) {
  if (article !== draft.originalContent) throw new Error('Article changed since this draft was prepared. Refresh the draft before publishing.');
  const document = parseDocument(article, { withStartIndices: true, withEndIndices: true });
  const diagrams = DomUtils.findAll(node => ['div', 'pre'].includes(node.name)
    && (node.attribs?.class || '').split(/\s+/).includes('mermaid'), document.children);
  const first = diagrams[0];
  if (!first) throw new Error('Article diagram not found');
  const replacement = workflowFigure(DomUtils.textContent(first).trim(), draft.workflow);
  return article.slice(0, first.startIndex) + replacement + article.slice(first.endIndex + 1);
}
